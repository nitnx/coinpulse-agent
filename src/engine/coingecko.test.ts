import { describe, expect, it, vi } from 'vitest'
import {
  applyVolumeHistory,
  buildChartUrl,
  buildHeaders,
  buildMarketsUrl,
  CoinGeckoError,
  COINGECKO_ATTRIBUTION,
  createCache,
  enrichWithVolumeHistory,
  estimateDepthProxy,
  fetchLensRows,
  fetchMarkets,
  parseMarketsPayload,
  parseVolumeHistory,
  selectLongTail,
  toTokenSnapshot,
} from './coingecko'
import { chartPayload, jsonResponse, marketRow, marketsPayload } from './test-fixtures'

describe('CoinGecko adapter', () => {
  it('builds the documented markets URL and only sends the key when one is configured', () => {
    const url = new URL(buildMarketsUrl('solana-meme-coins'))
    expect(url.origin + url.pathname).toBe('https://api.coingecko.com/api/v3/coins/markets')
    expect(url.searchParams.get('category')).toBe('solana-meme-coins')
    expect(url.searchParams.get('sparkline')).toBe('true')
    expect(url.searchParams.get('price_change_percentage')).toBe('1h,24h,7d')
    expect(buildChartUrl('nosana')).toContain('/coins/nosana/market_chart')
    expect(buildHeaders()).toEqual({ accept: 'application/json' })
    expect(buildHeaders('  CG-demo  ')).toMatchObject({ 'x-cg-demo-api-key': 'CG-demo' })
  })

  it('normalises payloads and skips malformed rows instead of failing the batch', () => {
    const rows = parseMarketsPayload([
      marketRow('good', { mcap: 30e6 }),
      { id: 'no-price', symbol: 'x', name: 'x', market_cap: 5, total_volume: 1 },
      null,
      { ...marketRow('null-fdv', { fdv: null }) },
    ])
    expect(rows.map((r) => r.id)).toEqual(['good', 'null-fdv'])
    expect(rows[0]?.symbol).toBe('GOOD')
    expect(rows[0]?.sparkline7d).toHaveLength(168)
    expect(rows[1]?.fdvUsd).toBeNull()
    expect(() => parseMarketsPayload({ status: { error_code: 429 } })).toThrow(CoinGeckoError)
  })

  it('selects the long tail: size band, minimum volume, no stablecoins, volume-ranked', () => {
    const rows = parseMarketsPayload([
      marketRow('whale', { mcap: 9e9, vol: 9e8 }),
      marketRow('dust', { mcap: 5e5, vol: 9e4 }),
      marketRow('quiet', { mcap: 40e6, vol: 1e4 }),
      { ...marketRow('stable', { mcap: 80e6, vol: 5e6, price: 1.0001, change7d: 0.1 }), high_24h: 1.0004, low_24h: 0.9998 },
      marketRow('alpha', { mcap: 30e6, vol: 2e6 }),
      marketRow('beta', { mcap: 60e6, vol: 6e6 }),
    ])
    const picked = selectLongTail(rows).map((r) => r.id)
    expect(picked).toEqual(['beta', 'alpha'])
  })

  it('estimates liquidity depth conservatively: wide ranges and tiny caps shrink the proxy', () => {
    expect(estimateDepthProxy(1_000_000, 50_000_000, 0)).toBe(250_000)
    expect(estimateDepthProxy(1_000_000, 50_000_000, 10)).toBe(125_000) // 10 % range halves depth
    expect(estimateDepthProxy(9_000_000, 1_000_000, 0)).toBe(250_000) // volume is capped at market cap
    const snap = toTokenSnapshot(parseMarketsPayload([marketRow('alpha')])[0]!, 'DePIN')
    expect(snap.liquiditySource).toBe('depth-proxy')
    expect(snap.volumeHistoryUsd).toEqual([])
  })

  it('drops the in-progress day from volume history and re-bases depth on the baseline', () => {
    const history = parseVolumeHistory(chartPayload(1_000_000))
    expect(history).toHaveLength(14)
    expect(() => parseVolumeHistory({})).toThrow(CoinGeckoError)

    const base = toTokenSnapshot(parseMarketsPayload([marketRow('alpha', { vol: 9_000_000, mcap: 50e6 })])[0]!, 'DePIN')
    const rebased = applyVolumeHistory(base, history)
    expect(rebased.volumeHistoryUsd).toHaveLength(14)
    expect(rebased.liquidityUsd).toBeLessThan(base.liquidityUsd) // a spike cannot inflate its own liquidity
  })

  it('maps HTTP 429 to a rate_limited error and caches successful responses', async () => {
    const limited = vi.fn(async () => new Response('slow down', { status: 429 }))
    await expect(fetchMarkets('depin', { fetchImpl: limited, cache: null })).rejects.toMatchObject({
      kind: 'rate_limited',
      status: 429,
    })

    const ok = vi.fn(async () => jsonResponse(marketsPayload(5)))
    const cache = createCache(60_000)
    await fetchMarkets('depin', { fetchImpl: ok, cache })
    await fetchMarkets('depin', { fetchImpl: ok, cache })
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('expires cache entries after the TTL', async () => {
    let t = 0
    const cache = createCache(1000, () => t)
    cache.set('k', 1)
    t = 999
    expect(cache.get('k')).toBe(1)
    t = 1001
    expect(cache.get('k')).toBeUndefined()
  })

  it('intersects two category lenses (e.g. DePIN ∩ Solana ecosystem)', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      jsonResponse(url.includes('category=depin') ? marketsPayload(6) : marketsPayload(3)),
    )
    const rows = await fetchLensRows({ category: 'depin', intersectWith: 'solana-ecosystem' }, { fetchImpl, cache: null })
    expect(rows.map((r) => r.id)).toEqual(['token0', 'token1', 'token2'])
  })

  it('enriches only a bounded number of tokens and stops spending budget after a 429', async () => {
    const tokens = parseMarketsPayload(marketsPayload(6)).map((r) => toTokenSnapshot(r, 'DePIN'))
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls++
      return calls === 1 ? jsonResponse(chartPayload()) : new Response('', { status: 429 })
    })
    const res = await enrichWithVolumeHistory(tokens, { fetchImpl, cache: null }, 4)
    expect(fetchImpl).toHaveBeenCalledTimes(2) // 1 success, 1 rate-limit, then it stops
    expect(res.enriched).toHaveLength(1)
    expect(res.failed).toBe(1)
    expect(res.tokens.filter((t) => t.volumeHistoryUsd.length >= 7)).toHaveLength(1)
  })

  it('exposes a compliant text attribution that links to the CoinGecko API page', () => {
    expect(COINGECKO_ATTRIBUTION.text).toBe('Powered by CoinGecko API')
    expect(COINGECKO_ATTRIBUTION.url.startsWith('https://www.coingecko.com/en/api')).toBe(true)
  })
})
