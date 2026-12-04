import { describe, expect, it, vi } from 'vitest'
import { runAgent } from './agent'
import { chartPayload, jsonResponse, marketsPayload, RPC_ACCOUNT_MISSING, RPC_EPOCH_INFO, RPC_HEALTH_OK, RPC_PERF_SAMPLES, RPC_SLOT } from './test-fixtures'
import { resolveInput } from './pipeline'
import { getPreset, PRESETS, presetToInput } from './presets'
import { HttpAbortError } from './http'

const preset = getPreset('solana-depin-long-tail')
const RPC = 'https://api.devnet.solana.com'

/** Routes mocked network traffic by URL / JSON-RPC method. */
function router(opts: { markets?: () => Response; chart?: () => Response; rpc?: Record<string, () => Response> } = {}) {
  return vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.startsWith(RPC)) {
      const { method } = JSON.parse(String(init?.body)) as { method: string }
      const table: Record<string, () => Response> = {
        getSlot: () => jsonResponse(RPC_SLOT),
        getEpochInfo: () => jsonResponse(RPC_EPOCH_INFO),
        getRecentPerformanceSamples: () => jsonResponse(RPC_PERF_SAMPLES),
        getHealth: () => jsonResponse(RPC_HEALTH_OK),
        getAccountInfo: () => jsonResponse(RPC_ACCOUNT_MISSING),
        ...opts.rpc,
      }
      return (table[method] ?? (() => jsonResponse({ jsonrpc: '2.0', error: { code: -32601, message: 'nope' }, id: 1 })))()
    }
    if (url.includes('/market_chart')) return (opts.chart ?? (() => jsonResponse(chartPayload())))()
    return (opts.markets ?? (() => jsonResponse(marketsPayload(7))))()
  })
}

describe('pipeline — live toggle with deterministic fallback', () => {
  it('live = off returns the snapshot instantly and never touches the network', async () => {
    const fetchImpl = vi.fn()
    const input = await resolveInput(preset, { live: false, fetchImpl })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(input).toEqual(presetToInput(preset))
    expect(input.source).toEqual({ market: { origin: 'snapshot' }, chain: { origin: 'snapshot' } })
  })

  it('every preset renders a complete report with zero network access', () => {
    for (const p of PRESETS) {
      const r = runAgent(presetToInput(p))
      expect(r.assessments.length).toBeGreaterThanOrEqual(8)
      expect(r.source.market.origin).toBe('snapshot')
    }
  })

  it('live = on uses CoinGecko + Solana RPC when both answer', async () => {
    const fetchImpl = router()
    const input = await resolveInput(preset, { live: true, fetchImpl, cache: null, nowIso: () => '2026-12-03T10:00:00.000Z' })
    expect(input.source.market.origin).toBe('live')
    expect(input.source.chain.origin).toBe('live')
    expect(input.asOf).toBe('2026-12-03T10:00:00.000Z')
    expect(input.tokens.length).toBeGreaterThanOrEqual(4)
    expect(input.tokens.every((t) => t.liquiditySource === 'depth-proxy')).toBe(true)
    expect(input.tokens.filter((t) => t.volumeHistoryUsd.length >= 7)).toHaveLength(3) // history budget
    expect(input.telemetry.origin).toBe('live')
    expect(runAgent(input).assessments.length).toBe(input.tokens.length)
  })

  it('falls back to the snapshot with an explicit reason when CoinGecko is rate-limited (HTTP 429)', async () => {
    const fetchImpl = router({ markets: () => new Response('', { status: 429 }) })
    const input = await resolveInput(preset, { live: true, fetchImpl, cache: null })
    expect(input.source.market.origin).toBe('fallback')
    expect(input.source.market.reason).toMatch(/rate limit/i)
    expect(input.tokens).toEqual(preset.tokens) // identical to the deterministic snapshot
    expect(input.asOf).toBe(preset.asOf)
    expect(input.source.chain.origin).toBe('live') // sources degrade independently
  })

  it('falls back when Solana RPC is down but keeps live market data', async () => {
    const fetchImpl = router({ rpc: { getSlot: () => new Response('bad gateway', { status: 502 }) } })
    const input = await resolveInput(preset, { live: true, fetchImpl, cache: null })
    expect(input.source.market.origin).toBe('live')
    expect(input.source.chain.origin).toBe('fallback')
    expect(input.source.chain.reason).toMatch(/Solana RPC/)
    expect(input.telemetry).toEqual({ ...preset.telemetry, origin: 'fallback' })
  })

  it('falls back on total network failure, and the fallback report equals the offline report', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const input = await resolveInput(preset, { live: true, fetchImpl, cache: null })
    expect(input.source.market.origin).toBe('fallback')
    expect(input.source.chain.origin).toBe('fallback')
    const offline = runAgent(presetToInput(preset))
    const degraded = runAgent(input)
    expect(degraded.assessments.map((a) => [a.symbol, a.action, a.riskAdjustedScore])).toEqual(
      offline.assessments.map((a) => [a.symbol, a.action, a.riskAdjustedScore]),
    )
  })

  it('treats a too-thin live result as a fallback rather than rendering a near-empty chart', async () => {
    const fetchImpl = router({ markets: () => jsonResponse(marketsPayload(2)) })
    const input = await resolveInput(preset, { live: true, fetchImpl, cache: null })
    expect(input.source.market.origin).toBe('fallback')
    expect(input.source.market.reason).toMatch(/too few/i)
  })

  it('times out slow endpoints instead of hanging the UI', async () => {
    const hang = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const input = await resolveInput(preset, { live: true, fetchImpl: hang, cache: null, timeoutMs: 40 })
    expect(input.source.market.origin).toBe('fallback')
    expect(input.source.market.reason).toMatch(/did not answer in time/)
    expect(input.source.chain.reason).toMatch(/timed out/)
  })

  it('re-throws a caller abort so stale responses never overwrite newer state', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(resolveInput(preset, { live: true, fetchImpl: router(), signal: controller.signal, cache: null })).rejects.toBeInstanceOf(
      HttpAbortError,
    )
  })
})
