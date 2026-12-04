/**
 * CoinGecko API adapter (public / Demo tier friendly).
 *
 * Endpoints used
 *   GET /coins/markets?category=…&sparkline=true&price_change_percentage=1h,24h,7d
 *       → price, market cap, FDV, 24h volume, high/low, 168-point hourly sparkline.
 *   GET /coins/{id}/market_chart?days=14&interval=daily
 *       → daily volume history used as the baseline for the volume-spike z-score.
 *
 * Design notes
 *   • Every failure mode maps to a `CoinGeckoError` with a stable `kind`, so the pipeline can
 *     degrade to the deterministic snapshot with a precise, human-readable reason.
 *   • Responses are cached in-memory for a short TTL — the public tier allows only a handful of
 *     calls per minute, and toggling presets must not burn through that budget.
 *   • `fetchImpl` is injectable, which keeps every code path unit-testable offline.
 */
import { fetchWithTimeout, HttpAbortError, HttpTimeoutError, type FetchLike } from './http'
import { clamp, median, robustZScore } from './stats'
import type { TokenSnapshot } from './types'

export const COINGECKO_API_BASE = 'https://api.coingecko.com/api/v3'

/** Text attribution per https://brand.coingecko.com/resources/attribution-guide */
export const COINGECKO_ATTRIBUTION = {
  text: 'Powered by CoinGecko API',
  url: 'https://www.coingecko.com/en/api?utm_source=coinpulse-agent&utm_medium=referral',
} as const

/** Cache TTL for live responses (ms). */
export const CACHE_TTL_MS = 120_000

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type CoinGeckoErrorKind = 'rate_limited' | 'http' | 'network' | 'timeout' | 'parse' | 'empty'

export class CoinGeckoError extends Error {
  readonly kind: CoinGeckoErrorKind
  readonly status: number | undefined

  constructor(kind: CoinGeckoErrorKind, message: string, status?: number) {
    super(message)
    this.name = 'CoinGeckoError'
    this.kind = kind
    this.status = status
  }
}

export function describeCoinGeckoFailure(err: unknown): string {
  if (err instanceof CoinGeckoError) {
    switch (err.kind) {
      case 'rate_limited':
        return 'CoinGecko rate limit reached (HTTP 429) — add a free Demo key via VITE_COINGECKO_API_KEY'
      case 'timeout':
        return 'CoinGecko did not answer in time'
      case 'network':
        return 'CoinGecko is unreachable from this network'
      case 'parse':
        return 'CoinGecko returned an unexpected payload'
      case 'empty':
        return 'CoinGecko returned too few long-tail tokens for this lens'
      default:
        return `CoinGecko answered HTTP ${err.status ?? '?'}`
    }
  }
  return err instanceof Error ? err.message : 'CoinGecko request failed'
}

/* ------------------------------------------------------------------ */
/* Cache                                                               */
/* ------------------------------------------------------------------ */

export interface JsonCache {
  get(key: string): unknown | undefined
  set(key: string, value: unknown): void
  clear(): void
}

export function createCache(ttlMs = CACHE_TTL_MS, clock: () => number = Date.now): JsonCache {
  const store = new Map<string, { at: number; value: unknown }>()
  return {
    get(key) {
      const hit = store.get(key)
      if (!hit) return undefined
      if (clock() - hit.at > ttlMs) {
        store.delete(key)
        return undefined
      }
      return hit.value
    },
    set(key, value) {
      store.set(key, { at: clock(), value })
    },
    clear() {
      store.clear()
    },
  }
}

export const sharedCache: JsonCache = createCache()

/* ------------------------------------------------------------------ */
/* URLs + headers                                                      */
/* ------------------------------------------------------------------ */

export function buildMarketsUrl(category: string, perPage = 250, page = 1): string {
  const q = new URLSearchParams({
    vs_currency: 'usd',
    category,
    order: 'market_cap_desc',
    per_page: String(perPage),
    page: String(page),
    sparkline: 'true',
    price_change_percentage: '1h,24h,7d',
  })
  return `${COINGECKO_API_BASE}/coins/markets?${q.toString()}`
}

export function buildChartUrl(id: string, days = 14): string {
  const q = new URLSearchParams({ vs_currency: 'usd', days: String(days), interval: 'daily' })
  return `${COINGECKO_API_BASE}/coins/${encodeURIComponent(id)}/market_chart?${q.toString()}`
}

export function buildHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' }
  const key = apiKey?.trim()
  if (key) headers['x-cg-demo-api-key'] = key
  return headers
}

/* ------------------------------------------------------------------ */
/* Payload parsing                                                     */
/* ------------------------------------------------------------------ */

export interface MarketRow {
  id: string
  symbol: string
  name: string
  imageUrl?: string
  rank: number | null
  priceUsd: number
  marketCapUsd: number
  fdvUsd: number | null
  volume24hUsd: number
  high24hUsd: number | null
  low24hUsd: number | null
  change1hPct: number | null
  change24hPct: number | null
  change7dPct: number | null
  sparkline7d: number[]
}

function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * Normalises a `/coins/markets` payload. Malformed rows are skipped rather than failing the
 * whole response — CoinGecko occasionally returns `null` market caps for brand-new listings.
 */
export function parseMarketsPayload(payload: unknown): MarketRow[] {
  if (!Array.isArray(payload)) throw new CoinGeckoError('parse', 'Markets payload is not an array')
  const rows: MarketRow[] = []
  for (const raw of payload) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    const price = asNum(r.current_price)
    const mcap = asNum(r.market_cap)
    const vol = asNum(r.total_volume)
    if (typeof r.id !== 'string' || typeof r.symbol !== 'string' || price === null || mcap === null || vol === null) {
      continue
    }
    const spark = (r.sparkline_in_7d as { price?: unknown } | null | undefined)?.price
    rows.push({
      id: r.id,
      symbol: r.symbol.toUpperCase(),
      name: typeof r.name === 'string' ? r.name : r.symbol.toUpperCase(),
      ...(typeof r.image === 'string' ? { imageUrl: r.image } : {}),
      rank: asNum(r.market_cap_rank),
      priceUsd: price,
      marketCapUsd: mcap,
      fdvUsd: asNum(r.fully_diluted_valuation),
      volume24hUsd: vol,
      high24hUsd: asNum(r.high_24h),
      low24hUsd: asNum(r.low_24h),
      change1hPct: asNum(r.price_change_percentage_1h_in_currency),
      change24hPct: asNum(r.price_change_percentage_24h_in_currency) ?? asNum(r.price_change_percentage_24h),
      change7dPct: asNum(r.price_change_percentage_7d_in_currency),
      sparkline7d: Array.isArray(spark) ? spark.filter((p): p is number => typeof p === 'number' && p > 0) : [],
    })
  }
  return rows
}

/**
 * `/market_chart?interval=daily` → prior daily volumes (oldest → newest).
 * The final point is the in-progress window and is dropped so the baseline excludes "today".
 */
export function parseVolumeHistory(payload: unknown): number[] {
  const series = (payload as { total_volumes?: unknown } | null)?.total_volumes
  if (!Array.isArray(series)) throw new CoinGeckoError('parse', 'market_chart payload has no total_volumes')
  const values: number[] = []
  for (const point of series) {
    const v = Array.isArray(point) ? asNum(point[1]) : null
    if (v !== null && v > 0) values.push(v)
  }
  return values.slice(0, -1)
}

/* ------------------------------------------------------------------ */
/* Long-tail selection + depth proxy                                   */
/* ------------------------------------------------------------------ */

export interface LongTailFilter {
  minMarketCapUsd: number
  maxMarketCapUsd: number
  minVolumeUsd: number
  limit: number
}

export const DEFAULT_LONG_TAIL: LongTailFilter = {
  minMarketCapUsd: 2_000_000,
  maxMarketCapUsd: 2_000_000_000,
  minVolumeUsd: 50_000,
  limit: 14,
}

export function rangePct24h(row: Pick<MarketRow, 'priceUsd' | 'high24hUsd' | 'low24hUsd' | 'sparkline7d'>): number {
  if (row.high24hUsd !== null && row.low24hUsd !== null && row.priceUsd > 0) {
    return Math.max(0, ((row.high24hUsd - row.low24hUsd) / row.priceUsd) * 100)
  }
  const tail = row.sparkline7d.slice(-24)
  if (tail.length >= 2) {
    const hi = Math.max(...tail)
    const lo = Math.min(...tail)
    return lo > 0 ? ((hi - lo) / lo) * 100 : 0
  }
  return 0
}

/** Pegged assets (stablecoins, yield-bearing dollars) carry no long-tail anomaly signal. */
export function isStablecoinLike(row: MarketRow): boolean {
  const pegged = Math.abs(row.priceUsd - 1) <= 0.04
  const flat = rangePct24h(row) < 1.2 && Math.abs(row.change7dPct ?? 0) < 2
  return pegged && flat
}

export function selectLongTail(rows: readonly MarketRow[], filter: Partial<LongTailFilter> = {}): MarketRow[] {
  const f = { ...DEFAULT_LONG_TAIL, ...filter }
  return rows
    .filter(
      (r) =>
        r.priceUsd > 0 &&
        r.marketCapUsd >= f.minMarketCapUsd &&
        r.marketCapUsd <= f.maxMarketCapUsd &&
        r.volume24hUsd >= f.minVolumeUsd &&
        !isStablecoinLike(r),
    )
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .slice(0, f.limit)
}

/** Share of the (market-cap-capped) volume credited as resting depth in the live proxy. */
export const DEPTH_PROXY_FACTOR = 0.25

/**
 * Live-mode liquidity estimate. CoinGecko's markets endpoint does not expose pool reserves, so depth is
 * approximated as 25 % of the market-cap-capped volume, haircut by the 24h high/low range:
 * a wide range on modest volume means a thin book. Snapshots use pool-reserve style values instead.
 */
export function estimateDepthProxy(volumeUsd: number, marketCapUsd: number, rangePct: number): number {
  const credited = Math.min(volumeUsd, marketCapUsd)
  return (DEPTH_PROXY_FACTOR * credited) / (1 + rangePct / 10)
}

export function toTokenSnapshot(row: MarketRow, category: string): TokenSnapshot {
  const range = rangePct24h(row)
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name,
    category,
    rank: row.rank,
    priceUsd: row.priceUsd,
    marketCapUsd: row.marketCapUsd,
    fdvUsd: row.fdvUsd,
    volume24hUsd: row.volume24hUsd,
    liquidityUsd: estimateDepthProxy(row.volume24hUsd, row.marketCapUsd, range),
    liquiditySource: 'depth-proxy',
    change1hPct: row.change1hPct,
    change24hPct: row.change24hPct,
    change7dPct: row.change7dPct,
    high24hUsd: row.high24hUsd,
    low24hUsd: row.low24hUsd,
    sparkline7d: row.sparkline7d,
    volumeHistoryUsd: [],
    ...(row.imageUrl ? { imageUrl: row.imageUrl } : {}),
  }
}

/**
 * Attaches a daily-volume baseline and re-derives the depth proxy from the *baseline* volume, so a
 * volume spike cannot inflate its own liquidity estimate.
 */
export function applyVolumeHistory(token: TokenSnapshot, history: readonly number[]): TokenSnapshot {
  if (history.length === 0) return token
  const range =
    token.high24hUsd !== null && token.low24hUsd !== null && token.priceUsd > 0
      ? ((token.high24hUsd - token.low24hUsd) / token.priceUsd) * 100
      : 0
  return {
    ...token,
    volumeHistoryUsd: [...history],
    liquidityUsd: estimateDepthProxy(median(history), token.marketCapUsd, clamp(range, 0, 400)),
  }
}

/* ------------------------------------------------------------------ */
/* Network                                                             */
/* ------------------------------------------------------------------ */

export interface CoinGeckoClientOptions {
  apiKey?: string
  fetchImpl?: FetchLike
  signal?: AbortSignal
  timeoutMs?: number
  /** `null` disables caching entirely. Defaults to the shared in-memory cache. */
  cache?: JsonCache | null
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init)

async function getJson(url: string, opts: CoinGeckoClientOptions): Promise<unknown> {
  const cache = opts.cache === undefined ? sharedCache : opts.cache
  const hit = cache?.get(url)
  if (hit !== undefined) return hit

  let res: Response
  try {
    res = await fetchWithTimeout(
      opts.fetchImpl ?? defaultFetch,
      url,
      { method: 'GET', headers: buildHeaders(opts.apiKey) },
      opts.timeoutMs ?? 7000,
      opts.signal,
    )
  } catch (err) {
    if (err instanceof HttpAbortError) throw err
    if (err instanceof HttpTimeoutError) throw new CoinGeckoError('timeout', err.message)
    throw new CoinGeckoError('network', err instanceof Error ? err.message : 'Network error')
  }
  if (res.status === 429) throw new CoinGeckoError('rate_limited', 'CoinGecko rate limit exceeded', 429)
  if (!res.ok) throw new CoinGeckoError('http', `CoinGecko answered HTTP ${res.status}`, res.status)

  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new CoinGeckoError('parse', 'CoinGecko returned a non-JSON body')
  }
  cache?.set(url, body)
  return body
}

export async function fetchMarkets(category: string, opts: CoinGeckoClientOptions = {}): Promise<MarketRow[]> {
  return parseMarketsPayload(await getJson(buildMarketsUrl(category), opts))
}

export async function fetchVolumeHistory(id: string, opts: CoinGeckoClientOptions = {}, days = 14): Promise<number[]> {
  return parseVolumeHistory(await getJson(buildChartUrl(id, days), opts))
}

export interface LiveQuery {
  /** CoinGecko category id, e.g. `solana-meme-coins`. */
  category: string
  /** Optional second category — only rows present in both are kept (e.g. DePIN ∩ Solana ecosystem). */
  intersectWith?: string
}

export async function fetchLensRows(query: LiveQuery, opts: CoinGeckoClientOptions = {}): Promise<MarketRow[]> {
  const primary = await fetchMarkets(query.category, opts)
  if (!query.intersectWith) return primary
  const secondary = await fetchMarkets(query.intersectWith, opts)
  const ids = new Set(secondary.map((r) => r.id))
  return primary.filter((r) => ids.has(r.id))
}

/**
 * Ranks tokens by how unusual their volume/market-cap turnover is versus the cohort (robust z on log
 * turnover). Used to decide which few tokens deserve the extra per-token history request.
 */
export function rankByTurnoverAnomaly(tokens: readonly TokenSnapshot[]): TokenSnapshot[] {
  const logs = tokens.map((t) => Math.log(Math.max(t.volume24hUsd, 1) / Math.max(t.marketCapUsd, 1)))
  const scored = tokens.map((t, i) => ({ t, z: robustZScore(logs[i] ?? 0, logs, 0.12) }))
  return scored.sort((a, b) => b.z - a.z).map((s) => s.t)
}

export interface EnrichResult {
  tokens: TokenSnapshot[]
  enriched: string[]
  failed: number
}

/**
 * Upgrades the highest-turnover tokens from a cohort z-score to a true "vs own 14-day history" z-score.
 * Strictly budgeted and sequential — failures are tolerated and simply leave the token on the cohort method.
 */
export async function enrichWithVolumeHistory(
  tokens: readonly TokenSnapshot[],
  opts: CoinGeckoClientOptions = {},
  budget = 3,
): Promise<EnrichResult> {
  const candidates = rankByTurnoverAnomaly(tokens).slice(0, budget)
  const histories = new Map<string, number[]>()
  let failed = 0
  for (const c of candidates) {
    try {
      const h = await fetchVolumeHistory(c.id, opts)
      if (h.length >= 7) histories.set(c.id, h)
      else failed++
    } catch (err) {
      if (err instanceof HttpAbortError) throw err
      failed++
      if (err instanceof CoinGeckoError && err.kind === 'rate_limited') break // stop burning the budget
    }
  }
  return {
    tokens: tokens.map((t) => {
      const h = histories.get(t.id)
      return h ? applyVolumeHistory(t, h) : t
    }),
    enriched: [...histories.keys()],
    failed,
  }
}
