/**
 * Data pipeline: turns a preset (+ optional live toggle) into an `AgentInput`.
 *
 * Contract
 *   • live = false → returns the deterministic snapshot synchronously-fast, no network.
 *   • live = true  → fetches CoinGecko markets and Solana RPC telemetry *independently*.
 *                    Each source that fails degrades to the preset snapshot with a precise reason, so the
 *                    caller always receives a complete, renderable `AgentInput` — never an exception
 *                    (other than a cooperative abort, which is re-thrown).
 */
import {
  CoinGeckoError,
  describeCoinGeckoFailure,
  enrichWithVolumeHistory,
  fetchLensRows,
  selectLongTail,
  toTokenSnapshot,
  type CoinGeckoClientOptions,
} from './coingecko'
import { HttpAbortError, now, type FetchLike } from './http'
import { presetToInput, type Preset } from './presets'
import { describeRpcFailure, fetchSolanaTelemetry } from './solana'
import type { AgentInput, SolanaTelemetry, SourceStatus, TokenSnapshot } from './types'
import type { JsonCache } from './coingecko'

export interface ResolveOptions {
  live: boolean
  apiKey?: string
  rpcUrl?: string
  fetchImpl?: FetchLike
  signal?: AbortSignal
  timeoutMs?: number
  /** `null` disables caching; omitted = shared in-memory cache. */
  cache?: JsonCache | null
  nowIso?: () => string
  /** Max extra per-token history requests (rate-limit budget). */
  historyBudget?: number
}

const CATEGORY_LABEL: Record<Preset['glyph'], string> = { depin: 'DePIN', lst: 'LST', meme: 'Meme' }
export const MIN_LIVE_TOKENS = 4

interface MarketResult {
  tokens: TokenSnapshot[]
  status: SourceStatus
  asOf: string
  label: string
}

async function loadMarket(preset: Preset, o: ResolveOptions, nowIso: () => string): Promise<MarketResult> {
  const snapshot: MarketResult = {
    tokens: preset.tokens,
    status: { origin: 'snapshot' },
    asOf: preset.asOf,
    label: preset.label,
  }
  const cg: CoinGeckoClientOptions = {
    ...(o.apiKey ? { apiKey: o.apiKey } : {}),
    ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
    ...(o.signal ? { signal: o.signal } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    ...(o.cache !== undefined ? { cache: o.cache } : {}),
  }
  const t0 = now()
  try {
    const rows = await fetchLensRows(preset.live, cg)
    const picked = selectLongTail(rows)
    if (picked.length < MIN_LIVE_TOKENS) throw new CoinGeckoError('empty', `Only ${picked.length} long-tail rows`)
    const base = picked.map((r) => toTokenSnapshot(r, CATEGORY_LABEL[preset.glyph]))
    const enriched = await enrichWithVolumeHistory(base, cg, o.historyBudget ?? 3)
    return {
      tokens: enriched.tokens,
      status: { origin: 'live', latencyMs: Math.round(now() - t0) },
      asOf: nowIso(),
      label: `${preset.label} · live CoinGecko`,
    }
  } catch (err) {
    if (err instanceof HttpAbortError) throw err
    return { ...snapshot, status: { origin: 'fallback', reason: describeCoinGeckoFailure(err) } }
  }
}

async function loadChain(preset: Preset, o: ResolveOptions, nowIso: () => string): Promise<{
  telemetry: SolanaTelemetry
  status: SourceStatus
}> {
  try {
    const telemetry = await fetchSolanaTelemetry({
      ...(o.rpcUrl ? { rpcUrl: o.rpcUrl } : {}),
      ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
      observedAt: nowIso(),
    })
    return { telemetry, status: { origin: 'live', latencyMs: telemetry.rpcLatencyMs } }
  } catch (err) {
    if (err instanceof HttpAbortError) throw err
    return {
      telemetry: { ...preset.telemetry, origin: 'fallback' },
      status: { origin: 'fallback', reason: describeRpcFailure(err) },
    }
  }
}

export async function resolveInput(preset: Preset, o: ResolveOptions): Promise<AgentInput> {
  if (!o.live) return presetToInput(preset)
  const nowIso = o.nowIso ?? ((): string => new Date().toISOString())
  const [market, chain] = await Promise.all([loadMarket(preset, o, nowIso), loadChain(preset, o, nowIso)])
  return {
    datasetId: preset.id,
    datasetLabel: market.label,
    asOf: market.asOf,
    tokens: market.tokens,
    telemetry: chain.telemetry,
    source: { market: market.status, chain: chain.status },
  }
}
