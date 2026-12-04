/**
 * Deterministic offline presets.
 *
 * Each preset is a *scenario lab*: a compact spec per token is expanded with a seeded PRNG into a full
 * `TokenSnapshot` (168 hourly price points, 14 days of volume history, on-chain mint fixtures…).
 * The same spec always yields byte-identical data, which is what powers the instant offline fallback.
 *
 * Disclosure: figures are synthetic and shaped on typical long-tail Solana market structure. DePIN and
 * LST presets reuse real project names for recognisability; the memecoin preset uses fictional tokens
 * so that no real asset is ever implicated by an invented risk attribute.
 */
import { gaussian, hashSeed, mulberry32, randomBytes32 } from './prng'
import {
  base58Encode,
  buildTelemetry,
  DEFAULT_RPC_URL,
  encodeMintAccount,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  toProbeAccount,
  WSOL_MINT,
} from './solana'
import { round, roundSig } from './stats'
import type { LiveQuery } from './coingecko'
import type { AgentInput, LstProfile, PerformanceSample, SolanaTelemetry, TokenSnapshot } from './types'

export type PresetId = 'solana-depin-long-tail' | 'lst-yield-divergence' | 'memecoin-volatility-trap'
export type PresetGlyph = 'depin' | 'lst' | 'meme'

export interface Preset {
  id: PresetId
  label: string
  tagline: string
  thesis: string
  glyph: PresetGlyph
  /** Fixed snapshot timestamp — the engine never reads the wall clock. */
  asOf: string
  telemetry: SolanaTelemetry
  tokens: TokenSnapshot[]
  /** How the *live* CoinGecko lens for this preset is assembled. */
  live: LiveQuery & { description: string }
  disclosure: string
}

const HOURS = 168

/* ------------------------------------------------------------------ */
/* Spec → snapshot expansion                                           */
/* ------------------------------------------------------------------ */

interface PathSpec {
  /** Approximate fractional drift over the 7-day window (0.1 = +10 %). */
  drift: number
  /** Idiosyncratic hourly volatility (fraction). */
  hourlyVol: number
  /** Multiplier on idiosyncratic volatility during the final 24 hours (regime shift). */
  recentMult: number
  /** One-off return injected at hour `at` (pump / dump). */
  shock?: { at: number; size: number }
  /** Shared market factor (e.g. SOL) the token co-moves with. */
  factor?: { seed: string; vol: number; weight: number }
}

interface OnchainSpec {
  mintAuthority: boolean
  freezeAuthority: boolean
  top10: number
  decimals: number
  supplyUi: number
  token2022?: boolean
}

interface TokenSpec {
  id: string
  symbol: string
  name: string
  category: string
  rank: number | null
  price: number
  mcapM: number
  fdvM: number
  liqM: number
  volM: number
  volBaseM: number
  volNoise: number
  path: PathSpec
  onchain?: OnchainSpec
  lst?: LstProfile
}

function factorSeries(seed: string, vol: number): number[] {
  const rng = mulberry32(hashSeed(`factor:${seed}`))
  return Array.from({ length: HOURS }, () => vol * gaussian(rng))
}

function buildPath(spec: TokenSpec, presetId: string): number[] {
  const rng = mulberry32(hashSeed(`${presetId}:${spec.id}:path`))
  const p = spec.path
  const factor = p.factor ? factorSeries(p.factor.seed, p.factor.vol) : null
  const raw: number[] = [1]
  for (let i = 1; i < HOURS; i++) {
    const recent = i >= HOURS - 24
    const sigma = p.hourlyVol * (recent ? p.recentMult : 1)
    let r = p.drift / HOURS + sigma * gaussian(rng)
    if (factor && p.factor) r += p.factor.weight * (factor[i] ?? 0)
    if (p.shock && i === p.shock.at) r += p.shock.size
    raw.push((raw[i - 1] ?? 1) * (1 + Math.max(r, -0.9)))
  }
  // Brownian-bridge style correction: pin the 7-day return to `drift` exactly (unless the token is
  // driven by a shared factor), so each scenario tells the story it was written to tell.
  let series = raw
  if (!p.factor) {
    const target = Math.max(1 + p.drift, 0.05)
    const c = Math.pow(target / (raw[HOURS - 1] ?? 1), 1 / (HOURS - 1))
    series = raw.map((v, i) => v * Math.pow(c, i))
  }
  const scale = spec.price / (series[HOURS - 1] ?? 1)
  return series.map((v) => roundSig(v * scale, 6))
}

function buildVolumeHistory(spec: TokenSpec, presetId: string): number[] {
  const rng = mulberry32(hashSeed(`${presetId}:${spec.id}:volume`))
  return Array.from({ length: 14 }, () =>
    roundSig(spec.volBaseM * 1e6 * Math.max(0.35, 1 + spec.volNoise * gaussian(rng)), 4),
  )
}

function synthAddress(seed: string): string {
  return base58Encode(randomBytes32(mulberry32(hashSeed(seed))))
}

function buildOnchain(spec: TokenSpec, presetId: string): TokenSnapshot['onchain'] | undefined {
  const o = spec.onchain
  if (!o) return undefined
  const key = `${presetId}:${spec.id}`
  return {
    mintAddress: synthAddress(`${key}:mint`),
    owner: o.token2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID,
    accountData: encodeMintAccount({
      mintAuthority: o.mintAuthority ? synthAddress(`${key}:mint-authority`) : null,
      freezeAuthority: o.freezeAuthority ? synthAddress(`${key}:freeze-authority`) : null,
      supplyRaw: BigInt(Math.round(o.supplyUi)) * 10n ** BigInt(o.decimals),
      decimals: o.decimals,
    }),
    top10HolderPct: o.top10,
  }
}

export function buildToken(spec: TokenSpec, presetId: string): TokenSnapshot {
  const path = buildPath(spec, presetId)
  const last = path[HOURS - 1] ?? spec.price
  const pct = (a: number, b: number): number => round((a / b - 1) * 100, 2)
  const day = path.slice(-24)
  const onchain = buildOnchain(spec, presetId)
  return {
    id: spec.id,
    symbol: spec.symbol,
    name: spec.name,
    category: spec.category,
    rank: spec.rank,
    priceUsd: last,
    marketCapUsd: Math.round(spec.mcapM * 1e6),
    fdvUsd: Math.round(spec.fdvM * 1e6),
    volume24hUsd: Math.round(spec.volM * 1e6),
    liquidityUsd: Math.round(spec.liqM * 1e6),
    liquiditySource: 'pool-reserves',
    change1hPct: pct(last, path[HOURS - 2] ?? last),
    change24hPct: pct(last, path[HOURS - 25] ?? last),
    change7dPct: pct(last, path[0] ?? last),
    high24hUsd: Math.max(...day),
    low24hUsd: Math.min(...day),
    sparkline7d: path,
    volumeHistoryUsd: buildVolumeHistory(spec, presetId),
    ...(onchain ? { onchain } : {}),
    ...(spec.lst ? { lst: spec.lst } : {}),
  }
}

/* ------------------------------------------------------------------ */
/* Telemetry snapshots                                                 */
/* ------------------------------------------------------------------ */

function samples(slot: number, numSlots: number, tx: number, nonVote: number): PerformanceSample[] {
  return [0, 1, 2, 3].map((i) => ({
    slot: slot - 250 * i,
    numSlots: numSlots + (i % 2),
    numTransactions: tx + i * 37,
    numNonVoteTransactions: nonVote + i * 31,
    samplePeriodSecs: 60,
  }))
}

interface TelemetrySpec {
  slot: number
  epoch: number
  slotIndex: number
  blockHeight: number
  numSlots: number
  tx: number
  nonVote: number
  latencyMs: number
  healthy: boolean
}

function snapshotTelemetry(asOf: string, t: TelemetrySpec): SolanaTelemetry {
  const probe = toProbeAccount(WSOL_MINT, {
    lamports: 1_512_418_951_450,
    owner: TOKEN_PROGRAM_ID,
    executable: false,
    rentEpoch: null,
    space: 82,
    data: encodeMintAccount({ mintAuthority: null, freezeAuthority: null, supplyRaw: 0, decimals: 9 }),
  })
  return buildTelemetry({
    rpcUrl: DEFAULT_RPC_URL,
    observedAt: asOf,
    origin: 'snapshot',
    slot: t.slot,
    epoch: {
      epoch: t.epoch,
      slotIndex: t.slotIndex,
      slotsInEpoch: 432_000,
      absoluteSlot: t.slot,
      blockHeight: t.blockHeight,
      transactionCount: null,
    },
    samples: samples(t.slot, t.numSlots, t.tx, t.nonVote),
    healthy: t.healthy,
    rpcLatencyMs: t.latencyMs,
    probe,
  })
}

const AS_OF = '2026-12-02T12:00:00.000Z'

/* ------------------------------------------------------------------ */
/* Preset 1 — Solana DePIN Long-Tail                                   */
/* ------------------------------------------------------------------ */

const DEPIN_SPECS: TokenSpec[] = [
  {
    id: 'hivemapper', symbol: 'HONEY', name: 'Hivemapper', category: 'DePIN', rank: 612,
    price: 0.0092, mcapM: 38, fdvM: 66, liqM: 0.95, volM: 3.9, volBaseM: 1.25, volNoise: 0.38,
    path: { drift: 0.14, hourlyVol: 0.0075, recentMult: 1.2 },
  },
  {
    id: 'nosana', symbol: 'NOS', name: 'Nosana', category: 'DePIN', rank: 748,
    price: 0.31, mcapM: 31, fdvM: 31, liqM: 0.9, volM: 0.82, volBaseM: 0.55, volNoise: 0.35,
    path: { drift: 0.06, hourlyVol: 0.006, recentMult: 1.0 },
  },
  {
    id: 'grass', symbol: 'GRASS', name: 'Grass', category: 'DePIN', rank: 331,
    price: 0.52, mcapM: 270, fdvM: 520, liqM: 6.2, volM: 21, volBaseM: 14, volNoise: 0.3,
    path: { drift: 0.04, hourlyVol: 0.009, recentMult: 1.0 },
  },
  {
    id: 'io', symbol: 'IO', name: 'io.net', category: 'DePIN', rank: 702,
    price: 0.19, mcapM: 42, fdvM: 188, liqM: 0.85, volM: 1.3, volBaseM: 1.1, volNoise: 0.4,
    path: { drift: -0.05, hourlyVol: 0.008, recentMult: 1.1 },
  },
  {
    id: 'helium-mobile', symbol: 'MOBILE', name: 'Helium Mobile', category: 'DePIN', rank: 905,
    price: 0.00043, mcapM: 24, fdvM: 41, liqM: 0.5, volM: 0.12, volBaseM: 0.35, volNoise: 0.3,
    path: { drift: -0.04, hourlyVol: 0.005, recentMult: 0.55 },
  },
  {
    id: 'helium-iot', symbol: 'IOT', name: 'Helium IOT', category: 'DePIN', rank: 1180,
    price: 0.00012, mcapM: 17, fdvM: 17, liqM: 0.05, volM: 0.09, volBaseM: 0.2, volNoise: 0.35,
    path: { drift: -0.02, hourlyVol: 0.006, recentMult: 0.6 },
  },
  {
    id: 'shadow-token', symbol: 'SHDW', name: 'Shadow', category: 'DePIN', rank: 1330,
    price: 0.062, mcapM: 12, fdvM: 24.5, liqM: 0.09, volM: 1.6, volBaseM: 0.18, volNoise: 0.45,
    path: { drift: 0.35, hourlyVol: 0.014, recentMult: 2.2, shock: { at: 148, size: 0.15 } },
  },
  {
    id: 'natix-network', symbol: 'NATIX', name: 'NATIX Network', category: 'DePIN', rank: 540,
    price: 0.0021, mcapM: 54, fdvM: 90, liqM: 1.9, volM: 3.1, volBaseM: 1.6, volNoise: 0.33,
    path: { drift: 0.09, hourlyVol: 0.008, recentMult: 1.15 },
  },
]

/* ------------------------------------------------------------------ */
/* Preset 2 — LST Yield Divergence                                     */
/* ------------------------------------------------------------------ */

const SOL_FACTOR = { seed: 'sol-usd-2026-12', vol: 0.0042, weight: 1 }
const SOL_PX = 142.8
const lstPath = (drift: number, idio: number): PathSpec => ({ drift, hourlyVol: idio, recentMult: 1, factor: SOL_FACTOR })

const LST_SPECS: TokenSpec[] = [
  {
    id: 'msol', symbol: 'mSOL', name: 'Marinade Staked SOL', category: 'LST', rank: 188,
    price: SOL_PX * 1.37, mcapM: 160, fdvM: 160, liqM: 11.5, volM: 3.1, volBaseM: 2.8, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 7.1, navPremiumBps: 4 },
  },
  {
    id: 'bsol', symbol: 'bSOL', name: 'BlazeStake Staked SOL', category: 'LST', rank: 421,
    price: SOL_PX * 1.28, mcapM: 74, fdvM: 74, liqM: 0.55, volM: 0.9, volBaseM: 1.1, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 7.0, navPremiumBps: -6 },
  },
  {
    id: 'jupsol', symbol: 'JupSOL', name: 'Jupiter Staked SOL', category: 'LST', rank: 262,
    price: SOL_PX * 1.12, mcapM: 190, fdvM: 190, liqM: 12, volM: 5.4, volBaseM: 3.9, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 7.9, navPremiumBps: 2 },
  },
  {
    id: 'sanctum-infinity', symbol: 'INF', name: 'Sanctum Infinity', category: 'LST', rank: 310,
    price: SOL_PX * 1.4, mcapM: 135, fdvM: 135, liqM: 7.4, volM: 6.9, volBaseM: 2.5, volNoise: 0.32,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 8.4, navPremiumBps: -14 },
  },
  {
    id: 'drift-staked-sol', symbol: 'dSOL', name: 'Drift Staked SOL', category: 'LST', rank: 395,
    price: SOL_PX * 1.17, mcapM: 88, fdvM: 88, liqM: 0.62, volM: 1.0, volBaseM: 0.9, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 7.4, navPremiumBps: 1 },
  },
  {
    id: 'helius-staked-sol', symbol: 'hSOL', name: 'Helius Staked SOL', category: 'LST', rank: 520,
    price: SOL_PX * 1.19, mcapM: 52, fdvM: 52, liqM: 1.2, volM: 0.55, volBaseM: 0.5, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 7.7, navPremiumBps: -3 },
  },
  {
    id: 'the-vault-staked-sol', symbol: 'vSOL', name: 'The Vault Staked SOL', category: 'LST', rank: 760,
    price: SOL_PX * 1.1, mcapM: 33, fdvM: 33, liqM: 0.3, volM: 0.28, volBaseM: 0.22, volNoise: 0.3,
    path: lstPath(0.0, 0.0012), lst: { apyPct: 7.2, navPremiumBps: 72 },
  },
  {
    id: 'laine-stake-staked-sol', symbol: 'laineSOL', name: 'Laine Stake Staked SOL', category: 'LST', rank: 980,
    price: SOL_PX * 1.09, mcapM: 21, fdvM: 21, liqM: 0.5, volM: 0.75, volBaseM: 0.3, volNoise: 0.3,
    path: lstPath(0.0, 0.0006), lst: { apyPct: 8.8, navPremiumBps: -5 },
  },
  {
    id: 'phantom-staked-sol', symbol: 'pSOL', name: 'Phantom Staked SOL', category: 'LST', rank: 640,
    price: SOL_PX * 1.06, mcapM: 46, fdvM: 46, liqM: 0.2, volM: 0.13, volBaseM: 0.4, volNoise: 0.3,
    path: lstPath(0.0, 0.0005), lst: { apyPct: 6.2, navPremiumBps: 34 },
  },
]

/* ------------------------------------------------------------------ */
/* Preset 3 — Memecoin Volatility Trap (fictional tokens)              */
/* ------------------------------------------------------------------ */

const MEME_SPECS: TokenSpec[] = [
  {
    id: 'gigachad-goat', symbol: 'GIGAGOAT', name: 'Gigachad Goat', category: 'Meme', rank: null,
    price: 0.0412, mcapM: 41, fdvM: 41, liqM: 0.12, volM: 34, volBaseM: 4.8, volNoise: 0.4,
    path: { drift: 0.9, hourlyVol: 0.02, recentMult: 2.6, shock: { at: 150, size: 0.22 } },
    onchain: { mintAuthority: true, freezeAuthority: true, top10: 71.5, decimals: 6, supplyUi: 1_000_000_000 },
  },
  {
    id: 'pump-pelican', symbol: 'PELI', name: 'Pump Pelican', category: 'Meme', rank: null,
    price: 0.0187, mcapM: 18.7, fdvM: 18.7, liqM: 0.06, volM: 21, volBaseM: 1.6, volNoise: 0.5,
    path: { drift: 1.6, hourlyVol: 0.026, recentMult: 2.9, shock: { at: 156, size: 0.3 } },
    onchain: { mintAuthority: true, freezeAuthority: false, top10: 82.1, decimals: 6, supplyUi: 1_000_000_000 },
  },
  {
    id: 'sol-noodle', symbol: 'NOODL', name: 'Sol Noodle', category: 'Meme', rank: 1450,
    price: 0.0061, mcapM: 61, fdvM: 61, liqM: 3.4, volM: 9.1, volBaseM: 4.4, volNoise: 0.3,
    path: { drift: 0.11, hourlyVol: 0.009, recentMult: 1.1 },
    onchain: { mintAuthority: false, freezeAuthority: false, top10: 34.2, decimals: 6, supplyUi: 10_000_000_000 },
  },
  {
    id: 'degen-dolphin', symbol: 'DOLPH', name: 'Degen Dolphin', category: 'Meme', rank: null,
    price: 0.0239, mcapM: 23.9, fdvM: 23.9, liqM: 0.14, volM: 14.8, volBaseM: 3.2, volNoise: 0.45,
    path: { drift: -0.3, hourlyVol: 0.022, recentMult: 2.4, shock: { at: 152, size: -0.26 } },
    onchain: { mintAuthority: false, freezeAuthority: true, top10: 63.4, decimals: 9, supplyUi: 1_000_000_000, token2022: true },
  },
  {
    id: 'bonkers-bean', symbol: 'BEAN', name: 'Bonkers Bean', category: 'Meme', rank: 2210,
    price: 0.00318, mcapM: 31.8, fdvM: 31.8, liqM: 1.9, volM: 2.6, volBaseM: 2.1, volNoise: 0.32,
    path: { drift: 0.03, hourlyVol: 0.007, recentMult: 1.0 },
    onchain: { mintAuthority: false, freezeAuthority: false, top10: 28.7, decimals: 6, supplyUi: 10_000_000_000 },
  },
  {
    id: 'moon-mole', symbol: 'MOLE', name: 'Moon Mole', category: 'Meme', rank: null,
    price: 0.00094, mcapM: 9.4, fdvM: 9.4, liqM: 0.04, volM: 8.8, volBaseM: 0.9, volNoise: 0.5,
    path: { drift: 2.4, hourlyVol: 0.03, recentMult: 3.1, shock: { at: 158, size: 0.35 } },
    onchain: { mintAuthority: true, freezeAuthority: true, top10: 88.3, decimals: 6, supplyUi: 10_000_000_000 },
  },
  {
    id: 'cope-cactus', symbol: 'CACT', name: 'Cope Cactus', category: 'Meme', rank: null,
    price: 0.0152, mcapM: 15.2, fdvM: 15.2, liqM: 0.35, volM: 1.1, volBaseM: 2.6, volNoise: 0.35,
    path: { drift: -0.22, hourlyVol: 0.012, recentMult: 0.8 },
    onchain: { mintAuthority: false, freezeAuthority: false, top10: 52.6, decimals: 6, supplyUi: 1_000_000_000 },
  },
  {
    id: 'vibes-viper', symbol: 'VIPR', name: 'Vibes Viper', category: 'Meme', rank: null,
    price: 0.0734, mcapM: 73.4, fdvM: 73.4, liqM: 0.95, volM: 17.5, volBaseM: 5.5, volNoise: 0.4,
    path: { drift: 0.52, hourlyVol: 0.016, recentMult: 2.2, shock: { at: 149, size: 0.12 } },
    onchain: { mintAuthority: false, freezeAuthority: false, top10: 57.9, decimals: 6, supplyUi: 1_000_000_000 },
  },
  {
    id: 'wen-walrus', symbol: 'WLRS', name: 'Wen Walrus', category: 'Meme', rank: null,
    price: 0.00527, mcapM: 5.3, fdvM: 5.3, liqM: 0.02, volM: 6.6, volBaseM: 0.5, volNoise: 0.45,
    path: { drift: 1.1, hourlyVol: 0.028, recentMult: 2.8, shock: { at: 155, size: 0.28 } },
    onchain: { mintAuthority: true, freezeAuthority: false, top10: 79.4, decimals: 6, supplyUi: 1_000_000_000 },
  },
]

/* ------------------------------------------------------------------ */
/* Registry                                                            */
/* ------------------------------------------------------------------ */

const DISCLOSURE =
  'Offline deterministic snapshot — figures are synthetic and shaped on typical long-tail Solana market structure, not live quotes.'

function make(
  meta: Omit<Preset, 'tokens' | 'telemetry' | 'asOf' | 'disclosure'>,
  specs: TokenSpec[],
  tel: TelemetrySpec,
  disclosure = DISCLOSURE,
): Preset {
  return {
    ...meta,
    asOf: AS_OF,
    telemetry: snapshotTelemetry(AS_OF, tel),
    tokens: specs.map((s) => buildToken(s, meta.id)),
    disclosure,
  }
}

export const PRESETS: readonly Preset[] = [
  make(
    {
      id: 'solana-depin-long-tail',
      label: 'Solana DePIN Long-Tail',
      tagline: 'Physical-infrastructure tokens where depth, not hype, decides who is tradeable',
      thesis:
        'DePIN tokens trade on thin books while their networks grow. The agent separates genuine volume expansion on healthy liquidity from spikes that land on empty order books and unlock-heavy float.',
      glyph: 'depin',
      live: {
        category: 'depin',
        intersectWith: 'solana-ecosystem',
        description: 'CoinGecko “DePIN” ∩ “Solana Ecosystem” categories',
      },
    },
    DEPIN_SPECS,
    { slot: 528_714_207, epoch: 1223, slotIndex: 378_364, blockHeight: 515_779_877, numSlots: 249, tx: 6311, nonVote: 6195, latencyMs: 142, healthy: true },
    `${DISCLOSURE} Project names are real; every number is illustrative.`,
  ),
  make(
    {
      id: 'lst-yield-divergence',
      label: 'LST Yield Divergence',
      tagline: 'Liquid-staking tokens priced against their own carry and NAV',
      thesis:
        'LSTs share one underlying (SOL) but pay different yields and trade at different NAV premia. The agent overlays cross-sectional APY z-scores on the liquidity and flow factors to find carry the market has not priced — and premia it has over-paid.',
      glyph: 'lst',
      live: {
        category: 'liquid-staking-tokens',
        intersectWith: 'solana-ecosystem',
        description: 'CoinGecko “Liquid Staking Tokens” ∩ “Solana Ecosystem” categories',
      },
    },
    LST_SPECS,
    { slot: 528_702_918, epoch: 1223, slotIndex: 367_075, blockHeight: 515_768_588, numSlots: 150, tx: 5894, nonVote: 5702, latencyMs: 196, healthy: true },
    `${DISCLOSURE} Project names are real; APY, NAV premia and every other number are illustrative.`,
  ),
  make(
    {
      id: 'memecoin-volatility-trap',
      label: 'Memecoin Volatility Trap',
      tagline: 'Parabolic volume on empty books, open mint keys and a congested chain',
      thesis:
        'The most dangerous long-tail setup is a volume spike that looks like demand. The agent cross-checks every spike against pool depth, mint / freeze authority and holder concentration — and degrades its own confidence while Solana is congested.',
      glyph: 'meme',
      live: {
        category: 'solana-meme-coins',
        description: 'CoinGecko “Solana Meme” category',
      },
    },
    MEME_SPECS,
    { slot: 528_731_550, epoch: 1223, slotIndex: 395_707, blockHeight: 515_797_220, numSlots: 76, tx: 31_240, nonVote: 12_906, latencyMs: 1_720, healthy: true },
    'Offline deterministic snapshot — every token here is FICTIONAL and every number synthetic. No real asset is being assessed.',
  ),
]

export const DEFAULT_PRESET_ID: PresetId = 'solana-depin-long-tail'

export function getPreset(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? (PRESETS[0] as Preset)
}

export function isPresetId(id: string | null | undefined): id is PresetId {
  return PRESETS.some((p) => p.id === id)
}

/** The instant, offline, fully deterministic agent input for a preset. */
export function presetToInput(preset: Preset): AgentInput {
  return {
    datasetId: preset.id,
    datasetLabel: preset.label,
    asOf: preset.asOf,
    tokens: preset.tokens,
    telemetry: preset.telemetry,
    source: { market: { origin: 'snapshot' }, chain: { origin: 'snapshot' } },
  }
}
