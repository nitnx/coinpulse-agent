/**
 * CoinPulseAgent — deterministic market-signal engine.
 *
 * Pipeline per token
 *   observe → measure (6 factors) → detect (volume anomaly) → overlay (structural adjustments)
 *   → weigh (signal, risk, risk-adjusted score) → decide (action + sizing + invalidation)
 *
 * Every step is recorded as a structured reasoning-trace entry, so the "AI agent" output is fully
 * auditable. There is no randomness and no wall-clock access: identical input ⇒ identical report.
 *
 * Factors (all 0-100, higher = more favourable for risk-adjusted participation)
 *   liquidity   log-scaled liquidity ÷ FDV
 *   flow        24h volume z-score (own 14d history, or cohort turnover when history is unavailable)
 *   volatility  calmness of the current volatility regime
 *   onchain     Solana RPC telemetry (slot cadence / latency / health) + mint-authority posture
 *   float       circulating share of FDV (unlock overhang)
 *   momentum    7d return ÷ weekly volatility (a Sharpe-like trend quality)
 */
import { fmtBps, fmtMultiple, fmtPct, fmtPrice, fmtRatioPct, fmtUsd, fmtZ, fmtInt, isoDate } from './format'
import { parseMintAccount } from './solana'
import { clamp, clamp01, fnv1a, logReturns, mean, median, robustZScore, round, sampleStdDev, zScore } from './stats'
import type {
  ActionBrief,
  ActionKind,
  AgentInput,
  AgentReport,
  AnomalyDirection,
  AnomalySeverity,
  CohortSummary,
  FactorKey,
  Flag,
  MarketTone,
  Overlay,
  ParsedMint,
  PortfolioBrief,
  SolanaTelemetry,
  TokenAssessment,
  TokenSnapshot,
  Tone,
  TraceStep,
  VolatilityProfile,
  VolRegime,
  VolumeAnomaly,
  ZMethod,
} from './types'

export const AGENT_NAME = 'CoinPulseAgent'
export const AGENT_VERSION = '1.0.0'
export const REPORT_SCHEMA = 'coinpulse.agent.report/v1' as const

export const DISCLAIMER =
  'Research tooling only — outputs are rule-based signals on public market data, not financial advice. ' +
  'Long-tail tokens can lose most of their value without warning; never size positions beyond what you can afford to lose.'

export const FACTOR_KEYS: readonly FactorKey[] = ['liquidity', 'flow', 'volatility', 'onchain', 'float', 'momentum']

export const FACTOR_LABELS: Record<FactorKey, string> = {
  liquidity: 'Liquidity depth',
  flow: 'Volume flow',
  volatility: 'Volatility calm',
  onchain: 'On-chain integrity',
  float: 'Float quality',
  momentum: 'Momentum',
}

export const FACTOR_SHORT: Record<FactorKey, string> = {
  liquidity: 'LIQ / FDV',
  flow: 'VOLUME Z',
  volatility: 'VOL REGIME',
  onchain: 'SOLANA',
  float: 'FLOAT',
  momentum: 'MOMENTUM',
}

export const ACTIONS: readonly ActionKind[] = ['ACCUMULATE', 'WATCHLIST', 'NEUTRAL', 'REDUCE', 'AVOID']

/** All tunable constants live here so the README / exports can document them verbatim. */
export const SCORING = {
  signalWeights: { liquidity: 0.24, flow: 0.18, volatility: 0.14, onchain: 0.16, float: 0.12, momentum: 0.16 } as Record<
    FactorKey,
    number
  >,
  riskWeights: { illiquidity: 0.34, volatility: 0.24, onchain: 0.2, float: 0.12, pumpOnThinBook: 0.1 },
  /** Risk haircut applied to the signal: riskAdjusted = signal × (1 − riskHaircut × risk/100). */
  riskHaircut: 0.6,
  liquidity: { floorRatio: 0.0005, ceilRatio: 0.1, thinRatio: 0.005, healthyRatio: 0.015 },
  anomaly: {
    spikeZ: 2,
    strongZ: 3,
    extremeZ: 4.5,
    dryUpZ: -1.5,
    minHistory: 7,
    minCohort: 5,
    minLogStd: 0.15,
    minLogMad: 0.12,
  },
  volatility: {
    turbulentDailyPct: 18,
    expandingDailyPct: 10,
    turbulentRatio: 2.5,
    expandingRatio: 1.5,
    compressedRatio: 0.6,
    compressedDailyPct: 6,
  },
  onchain: {
    mintAuthorityPenalty: 38,
    freezeAuthorityPenalty: 18,
    holderConcentrationPct: 60,
    chainWeight: 0.35,
    congestionScore: 60,
  },
  float: { overhangRatio: 0.3, severeOverhangRatio: 0.2 },
  wash: { turnover: 1.5, maxLiqToFdv: 0.01 },
  action: { avoidRisk: 72, reduceRisk: 50, accumulateScore: 56, watchScore: 44, catalystZ: 1.5, catalystMomentum: 65 },
  sizing: { riskBudgetPct: 0.5, stopVolMultiple: 1.5, minStopPct: 4, maxStopPct: 45, maxSizePct: 8 },
} as const

/* ------------------------------------------------------------------ */
/* Factor scoring                                                      */
/* ------------------------------------------------------------------ */

export function liquidityToFdv(t: Pick<TokenSnapshot, 'liquidityUsd' | 'fdvUsd' | 'marketCapUsd'>): number {
  const denom = t.fdvUsd && t.fdvUsd > 0 ? t.fdvUsd : t.marketCapUsd
  return denom > 0 ? Math.max(0, t.liquidityUsd) / denom : 0
}

/** Log-scaled: ≤ 0.05 % of FDV → 0, ≥ 10 % → 100. */
export function scoreLiquidity(ratio: number): number {
  const { floorRatio, ceilRatio } = SCORING.liquidity
  if (!(ratio > 0)) return 0
  return round(100 * clamp01(Math.log(ratio / floorRatio) / Math.log(ceilRatio / floorRatio)), 1)
}

/** 50 = normal volume, → 100 on large spikes, → 0 on deep dry-ups. */
export function scoreFlow(z: number): number {
  return round(50 + 50 * Math.tanh(z / 2.5), 1)
}

export function classifySeverity(z: number): AnomalySeverity {
  const a = SCORING.anomaly
  const mag = z >= 0 ? z : Math.abs(z) * (a.spikeZ / Math.abs(a.dryUpZ))
  if (mag >= a.extremeZ) return 'extreme'
  if (mag >= a.strongZ) return 'strong'
  if (mag >= a.spikeZ) return 'moderate'
  return 'none'
}

/**
 * Volume anomaly detector.
 *
 * Preferred method — **history**: z-score of ln(24h volume) against the token's own prior daily volumes
 * (needs ≥ 7 days). Falls back to **cohort**: robust (median/MAD) z-score of ln(volume ÷ market cap)
 * against the peer set, which flags tokens trading far more actively than their size implies.
 */
export function detectVolumeAnomaly(
  t: Pick<TokenSnapshot, 'volume24hUsd' | 'marketCapUsd' | 'volumeHistoryUsd'>,
  cohortLogTurnover: readonly number[],
): VolumeAnomaly {
  const cfg = SCORING.anomaly
  const logVol = Math.log(Math.max(t.volume24hUsd, 1))
  const history = t.volumeHistoryUsd.filter((v) => v > 0)

  let z = 0
  let method: ZMethod = 'none'
  let multiple = 1
  let baselineDays = 0

  if (history.length >= cfg.minHistory) {
    const logs = history.map((v) => Math.log(v))
    z = zScore(logVol, logs, cfg.minLogStd)
    method = 'history'
    multiple = Math.exp(logVol - mean(logs))
    baselineDays = history.length
  } else if (cohortLogTurnover.length >= cfg.minCohort) {
    const logTurnover = logVol - Math.log(Math.max(t.marketCapUsd, 1))
    z = robustZScore(logTurnover, cohortLogTurnover, cfg.minLogMad)
    method = 'cohort'
    multiple = Math.exp(logTurnover - median(cohortLogTurnover))
  }

  z = round(clamp(z, -8, 12), 2)
  const direction: AnomalyDirection = z >= cfg.spikeZ ? 'spike' : z <= cfg.dryUpZ ? 'dry-up' : 'normal'
  return {
    z,
    method,
    direction,
    severity: direction === 'normal' ? 'none' : classifySeverity(z),
    multiple: round(multiple, 2),
    baselineDays,
  }
}

export function analyzeVolatility(
  t: Pick<TokenSnapshot, 'sparkline7d' | 'priceUsd' | 'high24hUsd' | 'low24hUsd'>,
): VolatilityProfile {
  const cfg = SCORING.volatility
  const rets = logReturns(t.sparkline7d)

  let dailyVolPct = 0
  let recentVolPct = 0
  let baselineVolPct = 0
  let ratio = 1
  let estimator: VolatilityProfile['estimator'] = 'none'

  if (rets.length >= 48) {
    const recent = sampleStdDev(rets.slice(-24))
    const baseline = Math.max(sampleStdDev(rets.slice(0, -24)), 1e-4)
    dailyVolPct = recent * Math.sqrt(24) * 100
    recentVolPct = recent * 100
    baselineVolPct = baseline * 100
    ratio = recent / baseline
    estimator = 'hourly-returns'
  } else if (t.high24hUsd && t.low24hUsd && t.high24hUsd > t.low24hUsd && t.low24hUsd > 0) {
    // Parkinson high-low estimator: σ = ln(H/L) / (2·√ln2)
    dailyVolPct = (Math.log(t.high24hUsd / t.low24hUsd) / (2 * Math.sqrt(Math.LN2))) * 100
    recentVolPct = baselineVolPct = dailyVolPct / Math.sqrt(24)
    estimator = 'parkinson-range'
  }

  let regime: VolRegime = 'normal'
  if (estimator !== 'none') {
    if (dailyVolPct >= cfg.turbulentDailyPct || ratio >= cfg.turbulentRatio) regime = 'turbulent'
    else if (ratio >= cfg.expandingRatio || dailyVolPct >= cfg.expandingDailyPct) regime = 'expanding'
    else if (ratio <= cfg.compressedRatio && dailyVolPct < cfg.compressedDailyPct) regime = 'compressed'
  }

  return {
    dailyVolPct: round(dailyVolPct, 1),
    recentVolPct: round(recentVolPct, 3),
    baselineVolPct: round(baselineVolPct, 3),
    ratio: round(ratio, 2),
    regime,
    estimator,
  }
}

export function scoreVolatility(p: VolatilityProfile): number {
  if (p.estimator === 'none') return 50
  const stress = 0.6 * clamp01(p.dailyVolPct / 20) + 0.4 * clamp01((p.ratio - 1) / 2)
  return round(100 * (1 - stress), 1)
}

export function scoreFloat(circulatingRatio: number): number {
  return round(100 * clamp01((circulatingRatio - 0.15) / 0.85), 1)
}

export function scoreMomentum(change7dPct: number, dailyVolPct: number): { score: number; ratio: number } {
  const weeklyVol = Math.max(dailyVolPct * Math.sqrt(7), 2)
  const ratio = change7dPct / weeklyVol
  return { score: round(50 + 50 * Math.tanh(ratio / 1.2), 1), ratio: round(ratio, 2) }
}

interface OnchainAssessment {
  score: number
  tokenScore: number | null
  mint: ParsedMint | null
  top10: number | null
  verified: boolean
}

export function analyzeOnchain(
  onchain: TokenSnapshot['onchain'],
  telemetry: Pick<SolanaTelemetry, 'chainScore'>,
): OnchainAssessment {
  const cfg = SCORING.onchain
  let mint: ParsedMint | null = null
  let top10: number | null = null
  let tokenScore: number | null = null

  if (onchain) {
    try {
      mint = parseMintAccount(onchain.owner, onchain.accountData)
    } catch {
      mint = null
    }
    top10 = onchain.top10HolderPct
  }
  if (mint) {
    let s = 100
    if (!mint.isInitialized) s = 0
    if (mint.mintAuthority) s -= cfg.mintAuthorityPenalty
    if (mint.freezeAuthority) s -= cfg.freezeAuthorityPenalty
    if (top10 !== null && top10 > cfg.holderConcentrationPct) {
      s -= Math.min(30, (top10 - cfg.holderConcentrationPct) * 0.75)
    }
    tokenScore = clamp(s, 0, 100)
  }
  const base = tokenScore ?? 50
  return {
    score: round((1 - cfg.chainWeight) * base + cfg.chainWeight * telemetry.chainScore, 1),
    tokenScore: tokenScore === null ? null : round(tokenScore, 1),
    mint,
    top10,
    verified: mint !== null,
  }
}

/* ------------------------------------------------------------------ */
/* Overlays                                                            */
/* ------------------------------------------------------------------ */

/** Cross-sectional z-score of staking APY among liquid-staking tokens (needs ≥ 4 LSTs). */
export function computeYieldZ(tokens: readonly TokenSnapshot[]): Map<string, number> {
  const lst = tokens.filter((t) => t.lst)
  const out = new Map<string, number>()
  if (lst.length < 4) return out
  const apys = lst.map((t) => t.lst?.apyPct ?? 0)
  for (const t of lst) out.set(t.id, zScore(t.lst?.apyPct ?? 0, apys, 0.15))
  return out
}

export function lstOverlay(t: TokenSnapshot, yieldZ: number | undefined): Overlay | null {
  if (!t.lst || yieldZ === undefined) return null
  const nav = t.lst.navPremiumBps
  const apy = `${t.lst.apyPct.toFixed(2)}% APY`
  if (Math.abs(nav) >= 60) {
    return {
      id: 'nav-dislocation',
      label: 'NAV dislocation',
      signalDelta: -6,
      riskDelta: 10,
      note: `Price trades ${fmtBps(nav)} from net-asset value (${apy}). Peg stress dominates carry — wait for convergence.`,
    }
  }
  if (yieldZ >= 1 && nav <= 10) {
    return {
      id: 'carry-dislocation',
      label: 'Yield divergence (+)',
      signalDelta: round(Math.min(8, 4 + 2 * (yieldZ - 1)), 1),
      riskDelta: 0,
      note: `${apy} is ${fmtZ(yieldZ)} above the LST cohort while the market premium is only ${fmtBps(nav)} — carry is not yet priced in.`,
    }
  }
  if (yieldZ <= -1 && nav >= 15) {
    return {
      id: 'rich-vs-carry',
      label: 'Rich vs carry (−)',
      signalDelta: -5,
      riskDelta: 3,
      note: `${apy} lags the cohort (${fmtZ(yieldZ)}) yet the token trades at ${fmtBps(nav)} premium — paying up for below-peer yield.`,
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Assessment                                                          */
/* ------------------------------------------------------------------ */

export interface AssessContext {
  telemetry: SolanaTelemetry
  cohortLogTurnover: readonly number[]
  yieldZ: ReadonlyMap<string, number>
  datasetLabel: string
}

const toneOfScore = (score: number): Tone =>
  score >= 60 ? 'positive' : score >= 40 ? 'neutral' : score >= 25 ? 'caution' : 'critical'

export function assessToken(t: TokenSnapshot, ctx: AssessContext): TokenAssessment {
  const cfg = SCORING
  const tel = ctx.telemetry

  /* ---- measure ---- */
  const liqToFdv = liquidityToFdv(t)
  const turnover = t.marketCapUsd > 0 ? t.volume24hUsd / t.marketCapUsd : 0
  const circulatingRatio = t.fdvUsd && t.fdvUsd > 0 ? clamp01(t.marketCapUsd / t.fdvUsd) : 1
  const anomaly = detectVolumeAnomaly(t, ctx.cohortLogTurnover)
  const vol = analyzeVolatility(t)
  const chain = analyzeOnchain(t.onchain, tel)

  const sparkChange7d =
    t.sparkline7d.length >= 2 && (t.sparkline7d[0] ?? 0) > 0
      ? ((t.sparkline7d[t.sparkline7d.length - 1] ?? 0) / (t.sparkline7d[0] ?? 1) - 1) * 100
      : 0
  const change7d = t.change7dPct ?? sparkChange7d
  const mom = scoreMomentum(change7d, vol.dailyVolPct)

  const factors: Record<FactorKey, number> = {
    liquidity: scoreLiquidity(liqToFdv),
    flow: scoreFlow(anomaly.z),
    volatility: scoreVolatility(vol),
    onchain: chain.score,
    float: scoreFloat(circulatingRatio),
    momentum: mom.score,
  }

  /* ---- flags ---- */
  const flags: Flag[] = []
  const thin = liqToFdv < cfg.liquidity.thinRatio
  if (anomaly.direction === 'spike' && thin) {
    flags.push({
      code: 'THIN_BOOK_SPIKE',
      label: 'Thin-book spike',
      severity: 'critical',
      detail: `Volume ${fmtZ(anomaly.z)} above baseline but liquidity covers only ${fmtRatioPct(liqToFdv)} of FDV — price impact will be severe on both entry and exit.`,
    })
  }
  if (turnover > cfg.wash.turnover && liqToFdv < cfg.wash.maxLiqToFdv) {
    flags.push({
      code: 'WASH_TRADE_SUSPECT',
      label: 'Turnover > depth',
      severity: turnover > 3 ? 'critical' : 'caution',
      detail: `24h volume is ${fmtMultiple(turnover)} market cap against a ${fmtRatioPct(liqToFdv)} liquidity/FDV book — consistent with churn or wash trading.`,
    })
  }
  if (vol.regime === 'turbulent') {
    flags.push({
      code: 'VOL_TURBULENT',
      label: 'Turbulent regime',
      severity: 'caution',
      detail: `Realised daily volatility ${vol.dailyVolPct}% (${fmtMultiple(vol.ratio)} the prior-week hourly baseline).`,
    })
  }
  if (anomaly.direction === 'dry-up' && factors.liquidity < 35) {
    flags.push({
      code: 'ILLIQUID_DORMANT',
      label: 'Dormant & illiquid',
      severity: 'caution',
      detail: `Volume ${fmtZ(anomaly.z)} below baseline on a thin book — exits may be hard to fill.`,
    })
  }
  if (chain.mint?.mintAuthority) {
    flags.push({
      code: 'MINT_AUTHORITY_ACTIVE',
      label: 'Mint authority active',
      severity: 'critical',
      detail: 'Supply can still be inflated by the mint authority — dilution / rug vector.',
    })
  }
  if (chain.mint?.freezeAuthority) {
    flags.push({
      code: 'FREEZE_AUTHORITY_ACTIVE',
      label: 'Freeze authority active',
      severity: 'caution',
      detail: 'Holder accounts can be frozen by the freeze authority.',
    })
  }
  if (chain.top10 !== null && chain.top10 > cfg.onchain.holderConcentrationPct) {
    flags.push({
      code: 'HOLDER_CONCENTRATION',
      label: 'Concentrated holders',
      severity: chain.top10 > 75 ? 'critical' : 'caution',
      detail: `Top-10 accounts control ${chain.top10.toFixed(1)}% of supply.`,
    })
  }
  if (circulatingRatio < cfg.float.overhangRatio) {
    flags.push({
      code: 'UNLOCK_OVERHANG',
      label: 'Unlock overhang',
      severity: circulatingRatio < cfg.float.severeOverhangRatio ? 'critical' : 'caution',
      detail: `Only ${fmtRatioPct(circulatingRatio)} of FDV is circulating — future unlocks can outweigh organic demand.`,
    })
  }
  if (tel.chainScore < cfg.onchain.congestionScore) {
    flags.push({
      code: 'CHAIN_CONGESTION',
      label: 'Network degraded',
      severity: tel.chainScore < 40 ? 'critical' : 'caution',
      detail: `Solana execution score ${tel.chainScore}/100 (${tel.slotTimeMs} ms/slot, ${tel.rpcLatencyMs} ms RPC) — expect slippage and failed landings.`,
    })
  }
  if (!chain.verified) {
    flags.push({
      code: 'ONCHAIN_UNVERIFIED',
      label: 'Mint unverified',
      severity: 'info',
      detail: 'No mint address available for this row, so authority and holder checks were skipped (neutral prior used).',
    })
  }
  if (t.liquiditySource === 'depth-proxy') {
    flags.push({
      code: 'LIQUIDITY_PROXY',
      label: 'Depth is a proxy',
      severity: 'info',
      detail: 'Pool reserves are not exposed by CoinGecko /coins/markets; liquidity is estimated from volume and range.',
    })
  }

  /* ---- overlays ---- */
  const overlays: Overlay[] = []
  const lstO = lstOverlay(t, ctx.yieldZ.get(t.id))
  if (lstO) {
    overlays.push(lstO)
    if (lstO.id === 'nav-dislocation') {
      flags.push({ code: 'PEG_STRESS', label: 'NAV dislocation', severity: 'caution', detail: lstO.note })
    }
  }
  const signalDelta = overlays.reduce((s, o) => s + o.signalDelta, 0)
  const riskDelta = overlays.reduce((s, o) => s + o.riskDelta, 0)

  /* ---- weigh ---- */
  let signal = 0
  for (const k of Object.keys(cfg.signalWeights) as FactorKey[]) signal += cfg.signalWeights[k] * factors[k]
  signal = clamp(signal + signalDelta, 0, 100)

  const flowRisk = 100 * clamp01(Math.max(anomaly.z, 0) / 4) * (1 - factors.liquidity / 100)
  const rw = cfg.riskWeights
  let risk =
    rw.illiquidity * (100 - factors.liquidity) +
    rw.volatility * (100 - factors.volatility) +
    rw.onchain * (100 - factors.onchain) +
    rw.float * (100 - factors.float) +
    rw.pumpOnThinBook * flowRisk
  if (flags.some((f) => f.code === 'WASH_TRADE_SUSPECT')) risk += 8
  risk = clamp(risk + riskDelta, 0, 100)

  const riskAdjusted = clamp(signal * (1 - (cfg.riskHaircut * risk) / 100), 0, 100)

  const congested = tel.chainScore < cfg.onchain.congestionScore
  let confidence = 0.92
  if (anomaly.method === 'cohort') confidence -= 0.12
  if (anomaly.method === 'none') confidence -= 0.2
  if (t.liquiditySource === 'depth-proxy') confidence -= 0.12
  if (!chain.verified) confidence -= 0.08
  if (vol.estimator === 'parkinson-range') confidence -= 0.05
  if (vol.estimator === 'none') confidence -= 0.12
  if (vol.regime === 'turbulent') confidence -= 0.06
  if (thin) confidence -= 0.04
  if (congested) confidence -= 0.1
  confidence = round(clamp(confidence, 0.3, 0.97), 2)

  /* ---- decide ---- */
  // Accumulation needs an *edge*, not just good health: a volume catalyst, a positive overlay or strong momentum.
  const catalyst =
    anomaly.z >= cfg.action.catalystZ ||
    overlays.some((o) => o.signalDelta > 0) ||
    factors.momentum >= cfg.action.catalystMomentum
  const hardBlock = thin && flags.some((f) => f.code === 'MINT_AUTHORITY_ACTIVE')
  let action: ActionKind
  if (hardBlock || risk >= cfg.action.avoidRisk) action = 'AVOID'
  else if (risk >= cfg.action.reduceRisk) action = 'REDUCE'
  else if (riskAdjusted >= cfg.action.accumulateScore && catalyst) action = congested ? 'WATCHLIST' : 'ACCUMULATE'
  else if (
    anomaly.direction === 'spike' ||
    (anomaly.direction !== 'dry-up' &&
      riskAdjusted >= cfg.action.watchScore &&
      (catalyst || riskAdjusted >= cfg.action.watchScore + 6))
  ) {
    action = 'WATCHLIST'
  } else action = 'NEUTRAL'

  const brief = buildActionBrief({
    t, action, anomaly, vol, factors, flags, liqToFdv, risk, riskAdjusted, confidence, chain, catalyst, congested,
    chainScore: tel.chainScore,
  })

  const trace = buildTrace({
    t,
    ctx,
    action,
    anomaly,
    vol,
    chain,
    factors,
    flags,
    overlays,
    liqToFdv,
    turnover,
    circulatingRatio,
    change7d,
    momentumRatio: mom.ratio,
    signal,
    risk,
    riskAdjusted,
    brief,
    catalyst,
  })

  return {
    rank: 0,
    id: t.id,
    symbol: t.symbol,
    name: t.name,
    category: t.category,
    ...(t.imageUrl ? { imageUrl: t.imageUrl } : {}),
    priceUsd: t.priceUsd,
    marketCapUsd: t.marketCapUsd,
    fdvUsd: t.fdvUsd,
    volume24hUsd: t.volume24hUsd,
    liquidityUsd: round(t.liquidityUsd, 0),
    liquiditySource: t.liquiditySource,
    change24hPct: t.change24hPct,
    change7dPct: t.change7dPct,
    metrics: {
      liqToFdv: round(liqToFdv, 5),
      turnover: round(turnover, 4),
      circulatingRatio: round(circulatingRatio, 3),
      volumeZ: anomaly.z,
      volumeMultiple: anomaly.multiple,
      dailyVolPct: vol.dailyVolPct,
      volRatio: vol.ratio,
      momentumRatio: mom.ratio,
    },
    anomaly,
    volatility: vol,
    mint: chain.mint,
    factors,
    signalScore: round(signal, 1),
    riskScore: round(risk, 1),
    riskAdjustedScore: round(riskAdjusted, 1),
    confidence,
    action,
    flags,
    overlays,
    brief,
    trace,
  }
}

/* ------------------------------------------------------------------ */
/* Action brief                                                        */
/* ------------------------------------------------------------------ */

interface BriefCtx {
  t: TokenSnapshot
  action: ActionKind
  anomaly: VolumeAnomaly
  vol: VolatilityProfile
  factors: Record<FactorKey, number>
  flags: Flag[]
  liqToFdv: number
  risk: number
  riskAdjusted: number
  confidence: number
  chain: OnchainAssessment
  catalyst: boolean
  congested: boolean
  chainScore: number
}

function topDrivers(factors: Record<FactorKey, number>): { up: FactorKey[]; down: FactorKey[] } {
  const sorted = [...FACTOR_KEYS].sort((a, b) => factors[b] - factors[a] || a.localeCompare(b))
  return {
    up: sorted.filter((k) => factors[k] >= 60).slice(0, 2),
    down: [...sorted].reverse().filter((k) => factors[k] <= 40).slice(0, 2),
  }
}

const names = (keys: FactorKey[]): string => keys.map((k) => FACTOR_LABELS[k].toLowerCase()).join(' and ')

export function buildActionBrief(c: BriefCtx): ActionBrief {
  const s = SCORING
  const stopPct = round(
    clamp(s.sizing.stopVolMultiple * c.vol.dailyVolPct, s.sizing.minStopPct, s.sizing.maxStopPct),
    1,
  )
  const rawSize = (s.sizing.riskBudgetPct / stopPct) * 100
  const fullSize = clamp(rawSize * c.confidence * (1 - c.risk / 100), 0, s.sizing.maxSizePct)
  const sizePctOfSleeve = c.action === 'ACCUMULATE' ? round(fullSize, 1) : c.action === 'WATCHLIST' ? round(fullSize * 0.5, 1) : 0

  const { up, down } = topDrivers(c.factors)
  const critical = c.flags.filter((f) => f.severity === 'critical').map((f) => f.label.toLowerCase())
  const sym = c.t.symbol
  const spike = c.anomaly.direction === 'spike'

  let headline: string
  let summary: string
  let horizon: string
  const triggers: string[] = []
  const invalidations: string[] = []

  switch (c.action) {
    case 'ACCUMULATE':
      headline = `Build a staged ${sym} position`
      summary =
        `${up.length ? `Strength in ${names(up)}` : 'Balanced factor profile'}` +
        `${spike ? `, with volume running ${fmtZ(c.anomaly.z)} above baseline` : ''}. ` +
        `Risk ${round(c.risk, 0)}/100 sits inside the ${s.action.reduceRisk} ceiling, so the agent allows up to ${sizePctOfSleeve}% of the long-tail sleeve ` +
        `(0.5% sleeve risk budget ÷ ${stopPct}% volatility stop, scaled by ${Math.round(c.confidence * 100)}% confidence).`
      horizon = spike ? 'Tactical · 1–5 days' : 'Swing · 1–3 weeks'
      triggers.push(
        'Scale in over 2–3 tranches rather than a single market order.',
        spike ? `Add only while volume z-score stays ≥ ${s.anomaly.spikeZ - 0.5}σ.` : 'Add on pullbacks that hold the liquidity floor.',
      )
      break
    case 'WATCHLIST': {
      const blockers: string[] = []
      if (c.congested && c.riskAdjusted >= s.action.accumulateScore && c.catalyst) {
        blockers.push(`Solana execution score ${c.chainScore}/100 is below ${s.onchain.congestionScore} — entries are gated until the network recovers`)
      } else if (!c.catalyst) {
        blockers.push(`healthy but no catalyst yet (volume ${fmtZ(c.anomaly.z)}, momentum ${c.factors.momentum}/100, no positive overlay)`)
      }
      if (c.risk >= s.action.reduceRisk - 10) blockers.push(`risk ${round(c.risk, 0)} is close to the ${s.action.reduceRisk} ceiling`)
      if (down.length) blockers.push(`weak ${names(down)}`)
      if (c.riskAdjusted < s.action.accumulateScore) {
        blockers.push(`risk-adjusted score ${round(c.riskAdjusted, 1)} < ${s.action.accumulateScore} entry bar`)
      }
      headline = spike ? `Anomaly on ${sym} — confirm before acting` : `Keep ${sym} on the radar`
      summary =
        `${spike ? `Volume is ${fmtZ(c.anomaly.z)} above baseline, but ` : 'Edge is not yet decisive: '}` +
        `${blockers.length ? blockers.join('; ') : 'confirmation is missing'}. ` +
        `A starter of ≤ ${sizePctOfSleeve}% of the sleeve is acceptable only after the triggers below fire.`
      horizon = 'Re-check in 24–48 h'
      if (c.congested) triggers.push(`Solana execution score ≥ ${s.onchain.congestionScore} (now ${c.chainScore}).`)
      if (!c.catalyst) triggers.push(`A catalyst: volume z ≥ ${s.action.catalystZ}σ, a positive yield overlay, or momentum ≥ ${s.action.catalystMomentum}.`)
      triggers.push(
        `Risk-adjusted score ≥ ${s.action.accumulateScore} (now ${round(c.riskAdjusted, 1)}).`,
        `Liquidity/FDV ≥ ${fmtRatioPct(s.liquidity.healthyRatio)} (now ${fmtRatioPct(c.liqToFdv)}).`,
      )
      break
    }
    case 'REDUCE':
      headline = `Trim ${sym} into strength`
      summary =
        `Risk ${round(c.risk, 0)}/100 breaches the ${s.action.reduceRisk} comfort ceiling` +
        `${down.length ? ` on ${names(down)}` : ''}. ` +
        `Existing exposure should be cut by 25–50% and trailed with a ${stopPct}% volatility stop; no fresh capital.`
      horizon = 'Trim over 24–72 h'
      triggers.push(`Re-enter only if risk falls below ${s.action.reduceRisk} and liquidity/FDV exceeds ${fmtRatioPct(s.liquidity.healthyRatio)}.`)
      break
    case 'AVOID':
      headline = `Stay out of ${sym}`
      summary =
        `${critical.length ? `Critical flags: ${critical.join(', ')}. ` : ''}` +
        `Risk ${round(c.risk, 0)}/100 ${c.risk >= s.action.avoidRisk ? `exceeds the ${s.action.avoidRisk} hard ceiling` : 'is compounded by an active mint authority on a thin book'} — ` +
        `the downside is not compensated by a ${round(c.riskAdjusted, 1)} risk-adjusted score. No new exposure.`
      horizon = 'Re-evaluate on next data refresh'
      triggers.push(
        c.chain.mint?.mintAuthority ? 'Mint authority revoked on-chain.' : `Risk score back under ${s.action.reduceRisk}.`,
        `Liquidity/FDV ≥ ${fmtRatioPct(s.liquidity.healthyRatio)} (now ${fmtRatioPct(c.liqToFdv)}).`,
        'Volatility regime returns to normal / compressed.',
      )
      break
    default:
      headline = `No edge on ${sym}`
      summary =
        `Risk-adjusted score ${round(c.riskAdjusted, 1)} is below the ${s.action.watchScore} watch bar and volume is ` +
        `${c.anomaly.direction === 'dry-up' ? 'drying up' : 'unremarkable'}. ` +
        `${down.length ? `Weakest inputs: ${names(down)}. ` : ''}Capital is better deployed elsewhere.`
      horizon = 'Passive — re-scan next session'
      triggers.push('Volume z-score ≥ 2σ with liquidity/FDV above 1%.')
  }

  if (c.action === 'ACCUMULATE' || c.action === 'WATCHLIST' || c.action === 'REDUCE') {
    invalidations.push(`Daily close ${stopPct}% below entry (1.5× current daily volatility).`)
    invalidations.push(
      `Liquidity/FDV drops below ${fmtRatioPct(Math.max(s.liquidity.thinRatio, c.liqToFdv * 0.6))} (now ${fmtRatioPct(c.liqToFdv)}).`,
    )
    if (spike) invalidations.push('Volume z-score decays under +0.5σ without price follow-through.')
    if (c.chain.verified) invalidations.push('Mint authority re-enabled, or top-10 holders exceed 60% of supply.')
    if (c.t.lst) invalidations.push('NAV premium/discount widens beyond ±60 bps.')
  }

  return {
    action: c.action,
    headline,
    summary,
    sizePctOfSleeve,
    stopPct,
    horizon,
    triggers,
    invalidations,
  }
}

/* ------------------------------------------------------------------ */
/* Reasoning trace                                                     */
/* ------------------------------------------------------------------ */

interface TraceCtx {
  t: TokenSnapshot
  ctx: AssessContext
  action: ActionKind
  anomaly: VolumeAnomaly
  vol: VolatilityProfile
  chain: OnchainAssessment
  factors: Record<FactorKey, number>
  flags: Flag[]
  overlays: Overlay[]
  liqToFdv: number
  turnover: number
  circulatingRatio: number
  change7d: number
  momentumRatio: number
  signal: number
  risk: number
  riskAdjusted: number
  brief: ActionBrief
  catalyst: boolean
}

export function buildTrace(c: TraceCtx): TraceStep[] {
  const { t, ctx, anomaly, vol, chain, factors } = c
  const tel = ctx.telemetry
  const steps: TraceStep[] = []
  const push = (s: TraceStep): void => {
    steps.push(s)
  }

  push({
    id: 'observe',
    stage: 'OBSERVE',
    title: 'Ingest market snapshot',
    detail:
      `${t.name} (${t.symbol}) quotes at ${fmtPrice(t.priceUsd)} with ${fmtUsd(t.marketCapUsd)} market cap` +
      `${t.fdvUsd ? `, ${fmtUsd(t.fdvUsd)} FDV` : ''} and ${fmtUsd(t.volume24hUsd)} traded in 24h. ` +
      `Dataset: ${ctx.datasetLabel}.`,
    chips: [`MCap ${fmtUsd(t.marketCapUsd)}`, `FDV ${fmtUsd(t.fdvUsd)}`, `Vol ${fmtUsd(t.volume24hUsd)}`, `Turnover ${fmtRatioPct(c.turnover)}`],
    tone: 'neutral',
  })

  push({
    id: 'liquidity',
    stage: 'MEASURE',
    title: 'Liquidity-to-FDV ratio',
    detail:
      `${fmtUsd(t.liquidityUsd)} of ${t.liquiditySource === 'pool-reserves' ? 'pool reserves' : 'estimated depth'} backs a ` +
      `${fmtUsd(t.fdvUsd ?? t.marketCapUsd)} ${t.fdvUsd ? 'FDV' : 'market cap'} → ${fmtRatioPct(c.liqToFdv)}. ` +
      `Log-scaled between 0.05% and 10% this scores ${factors.liquidity}/100` +
      `${c.liqToFdv < SCORING.liquidity.thinRatio ? ' — below the 0.5% thin-book line.' : '.'}`,
    chips: [`Liq/FDV ${fmtRatioPct(c.liqToFdv)}`, `Score ${factors.liquidity}`, t.liquiditySource === 'pool-reserves' ? 'pool reserves' : 'depth proxy'],
    tone: toneOfScore(factors.liquidity),
  })

  const zBasis =
    anomaly.method === 'history'
      ? `its own ${anomaly.baselineDays}-day volume history`
      : anomaly.method === 'cohort'
        ? 'the cohort turnover distribution (robust median/MAD z)'
        : 'no usable baseline'
  const thinSpike = c.flags.some((f) => f.code === 'THIN_BOOK_SPIKE')
  push({
    id: 'volume',
    stage: 'DETECT',
    title: 'Volume anomaly z-score',
    detail:
      `24h volume is ${fmtMultiple(anomaly.multiple)} the baseline from ${zBasis}: z = ${fmtZ(anomaly.z)} ` +
      `(${anomaly.direction === 'normal' ? 'within normal range' : `${anomaly.severity} ${anomaly.direction}`}).` +
      `${thinSpike ? ' The spike lands on a thin book — treated as a trap risk, not an opportunity.' : ''}`,
    chips: [`z ${fmtZ(anomaly.z)}`, `${fmtMultiple(anomaly.multiple)} baseline`, anomaly.method === 'history' ? 'own history' : anomaly.method === 'cohort' ? 'cohort' : 'no baseline'],
    tone: thinSpike ? 'critical' : anomaly.direction === 'spike' ? 'positive' : anomaly.direction === 'dry-up' ? 'caution' : 'neutral',
  })

  push({
    id: 'volatility',
    stage: 'MEASURE',
    title: 'Volatility regime',
    detail:
      vol.estimator === 'none'
        ? 'No price path available — neutral volatility prior applied.'
        : `Realised daily volatility ${vol.dailyVolPct}% (${vol.estimator === 'hourly-returns' ? 'last 24 hourly returns' : 'Parkinson high-low estimator'}), ` +
          `${fmtMultiple(vol.ratio)} the preceding-week baseline → regime "${vol.regime}". Calm score ${factors.volatility}/100.`,
    chips: [`σ₍d₎ ${vol.dailyVolPct}%`, `ratio ${fmtMultiple(vol.ratio)}`, vol.regime],
    tone: vol.regime === 'turbulent' ? 'critical' : vol.regime === 'expanding' ? 'caution' : vol.regime === 'compressed' ? 'positive' : 'neutral',
  })

  const mintLine = chain.mint
    ? `Mint ${chain.mint.mintAuthority ? 'authority ACTIVE' : 'authority revoked'}, freeze ${chain.mint.freezeAuthority ? 'ACTIVE' : 'revoked'}` +
      `${chain.top10 !== null ? `, top-10 holders ${chain.top10.toFixed(1)}%` : ''} (${chain.mint.program}).`
    : 'No mint address for this row — authority and holder checks skipped.'
  push({
    id: 'solana',
    stage: 'MEASURE',
    title: 'Solana RPC telemetry',
    detail:
      `${tel.cluster} slot ${fmtInt(tel.slot)} at ${tel.slotTimeMs} ms/slot, ${fmtInt(tel.nonVoteTps)} non-vote TPS, ${tel.rpcLatencyMs} ms RPC latency ` +
      `→ execution score ${tel.chainScore}/100. ${mintLine} Blended on-chain integrity ${factors.onchain}/100.`,
    chips: [`slot ${fmtInt(tel.slot)}`, `${tel.slotTimeMs} ms`, `chain ${tel.chainScore}`, chain.mint ? (chain.mint.mintAuthority ? 'mint ACTIVE' : 'mint revoked') : 'mint n/a'],
    tone: chain.mint?.mintAuthority ? 'critical' : toneOfScore(factors.onchain),
  })

  push({
    id: 'float',
    stage: 'MEASURE',
    title: 'Float quality',
    detail:
      `${fmtRatioPct(c.circulatingRatio)} of FDV is circulating → float score ${factors.float}/100` +
      `${c.circulatingRatio < SCORING.float.overhangRatio ? ' (unlock overhang).' : '.'}`,
    chips: [`Circ/FDV ${fmtRatioPct(c.circulatingRatio)}`, `Score ${factors.float}`],
    tone: toneOfScore(factors.float),
  })

  push({
    id: 'momentum',
    stage: 'MEASURE',
    title: 'Risk-adjusted momentum',
    detail:
      `7d return ${fmtPct(c.change7d, 1, true)} against ~${round(vol.dailyVolPct * Math.sqrt(7), 1)}% weekly volatility → ` +
      `trend quality ${c.momentumRatio >= 0 ? '+' : ''}${c.momentumRatio} → momentum score ${factors.momentum}/100.`,
    chips: [`7d ${fmtPct(c.change7d, 1, true)}`, `quality ${c.momentumRatio}`],
    tone: toneOfScore(factors.momentum),
  })

  for (const o of c.overlays) {
    push({
      id: `overlay-${o.id}`,
      stage: 'OVERLAY',
      title: o.label,
      detail: o.note,
      chips: [`signal ${o.signalDelta >= 0 ? '+' : ''}${o.signalDelta}`, `risk ${o.riskDelta >= 0 ? '+' : ''}${o.riskDelta}`],
      tone: o.signalDelta > 0 ? 'positive' : 'caution',
    })
  }

  const w = SCORING.signalWeights
  push({
    id: 'weigh',
    stage: 'WEIGH',
    title: 'Compose signal, risk & risk-adjusted score',
    detail:
      `Signal = ${FACTOR_KEYS.map((k) => `${w[k]}×${factors[k]}`).join(' + ')}` +
      `${c.overlays.length ? ` ${c.overlays.reduce((s, o) => s + o.signalDelta, 0) >= 0 ? '+' : '−'} overlays` : ''} = ${round(c.signal, 1)}. ` +
      `Risk (illiquidity, volatility, on-chain, float, pump-on-thin-book) = ${round(c.risk, 1)}. ` +
      `Risk-adjusted = ${round(c.signal, 1)} × (1 − ${SCORING.riskHaircut} × ${round(c.risk, 1)}/100) = ${round(c.riskAdjusted, 1)}.`,
    chips: [`signal ${round(c.signal, 1)}`, `risk ${round(c.risk, 1)}`, `adj ${round(c.riskAdjusted, 1)}`],
    tone: c.risk >= SCORING.action.reduceRisk ? 'critical' : c.risk >= 40 ? 'caution' : c.riskAdjusted >= SCORING.action.accumulateScore ? 'positive' : 'neutral',
  })

  const b = c.brief
  push({
    id: 'decide',
    stage: 'DECIDE',
    title: `Action → ${b.action}`,
    detail: b.summary,
    chips: [b.sizePctOfSleeve > 0 ? `≤ ${b.sizePctOfSleeve}% sleeve` : 'no new exposure', `stop −${b.stopPct}%`, c.catalyst ? 'catalyst ✓' : 'no catalyst', b.horizon],
    tone: b.action === 'ACCUMULATE' ? 'positive' : b.action === 'AVOID' || b.action === 'REDUCE' ? 'critical' : b.action === 'WATCHLIST' ? 'caution' : 'neutral',
  })

  return steps
}

/* ------------------------------------------------------------------ */
/* Cohort + portfolio brief                                            */
/* ------------------------------------------------------------------ */

function emptyCounts<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>
}

export function summarizeCohort(assessments: readonly TokenAssessment[], telemetry: SolanaTelemetry): CohortSummary {
  const n = assessments.length
  const regimeCounts = emptyCounts<VolRegime>(['compressed', 'normal', 'expanding', 'turbulent'])
  const actionCounts = emptyCounts<ActionKind>(ACTIONS)
  for (const a of assessments) {
    regimeCounts[a.volatility.regime]++
    actionCounts[a.action]++
  }
  const med24 = median(assessments.map((a) => a.change24hPct ?? 0))
  const turbulentShare = n ? regimeCounts.turbulent / n : 0

  let tone: MarketTone = 'balanced'
  if (turbulentShare >= 0.5 && med24 > 0) tone = 'overheated'
  else if (med24 <= -2 || turbulentShare >= 0.5 || telemetry.chainScore < SCORING.onchain.congestionScore) tone = 'risk-off'
  else if (med24 >= 2 && turbulentShare < 0.34) tone = 'risk-on'

  const medianFactors = Object.fromEntries(
    FACTOR_KEYS.map((k) => [k, round(median(assessments.map((a) => a.factors[k])), 1)]),
  ) as Record<FactorKey, number>

  return {
    tokenCount: n,
    tone,
    medianLiqToFdv: round(median(assessments.map((a) => a.metrics.liqToFdv)), 5),
    medianTurnover: round(median(assessments.map((a) => a.metrics.turnover)), 4),
    medianVolumeZ: round(median(assessments.map((a) => a.metrics.volumeZ)), 2),
    medianChange24hPct: round(med24, 1),
    spikeCount: assessments.filter((a) => a.anomaly.direction === 'spike').length,
    regimeCounts,
    actionCounts,
    medianFactors,
  }
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

export function buildPortfolioBrief(
  label: string,
  asOf: string,
  assessments: readonly TokenAssessment[],
  cohort: CohortSummary,
  telemetry: SolanaTelemetry,
): PortfolioBrief {
  const by = (k: ActionKind): TokenAssessment[] => assessments.filter((a) => a.action === k)
  const acc = by('ACCUMULATE')
  const watch = by('WATCHLIST')
  const avoid = by('AVOID')
  const reduce = by('REDUCE')
  const trapped = assessments.filter((a) => a.flags.some((f) => f.code === 'THIN_BOOK_SPIKE'))

  let headline: string
  if (acc.length > 0) {
    headline = `${plural(acc.length, 'accumulation setup')} led by ${acc[0]?.symbol ?? '—'}`
    // non-breaking space keeps the separator glued to the previous word when the headline wraps
    if (trapped.length) headline += `\u00a0· ${plural(trapped.length, 'thin-book trap')} flagged`
  } else if (assessments.length > 0 && avoid.length + reduce.length >= assessments.length / 2) {
    headline = `Defensive stance — ${avoid.length + reduce.length} of ${assessments.length} tokens breach the risk ceiling`
  } else if (telemetry.chainScore < SCORING.onchain.congestionScore && watch.length > 0) {
    headline = `Entries gated — Solana execution ${telemetry.chainScore}/100 · ${plural(watch.length, 'token')} on watch, ${avoid.length + reduce.length} flagged`
  } else if (watch.length > 0) {
    headline = `No clean entries — ${plural(watch.length, 'token')} on watch`
  } else {
    headline = `No actionable setups — quiet tape across ${plural(assessments.length, 'token')}`
  }

  const summary =
    `${label}: ${plural(cohort.tokenCount, 'token')} scanned as of ${isoDate(asOf)}. ` +
    `Cohort median liquidity/FDV is ${fmtRatioPct(cohort.medianLiqToFdv)} with median volume ${fmtZ(cohort.medianVolumeZ)}; ` +
    `${plural(cohort.spikeCount, 'volume spike')} and ${plural(cohort.regimeCounts.turbulent, 'turbulent regime')} detected. ` +
    `Solana ${telemetry.cluster} execution score is ${telemetry.chainScore}/100 (slot ${fmtInt(telemetry.slot)}, ${telemetry.slotTimeMs} ms/slot). ` +
    `Market tone: ${cohort.tone}.`

  const fmtAction = (a: TokenAssessment): string => {
    const sizing = a.brief.sizePctOfSleeve > 0 ? `≤ ${a.brief.sizePctOfSleeve}% of sleeve, ` : ''
    return `${a.action} ${a.symbol} — ${sizing}stop −${a.brief.stopPct}%, risk-adj ${a.riskAdjustedScore} (risk ${a.riskScore})`
  }
  const keyActions = [...acc.slice(0, 3), ...watch.slice(0, 2), ...reduce.slice(0, 1), ...avoid.slice(0, 2)].slice(0, 6).map(fmtAction)

  const risks: string[] = []
  if (telemetry.chainScore < SCORING.onchain.congestionScore) {
    risks.push(`Solana ${telemetry.cluster} is degraded (score ${telemetry.chainScore}/100) — widen slippage and expect failed landings.`)
  }
  if (trapped.length) {
    risks.push(`Thin-book spikes on ${trapped.map((a) => a.symbol).join(', ')}: volume is surging faster than liquidity can absorb it.`)
  }
  const minted = assessments.filter((a) => a.flags.some((f) => f.code === 'MINT_AUTHORITY_ACTIVE'))
  if (minted.length) risks.push(`Active mint authority on ${minted.map((a) => a.symbol).join(', ')} — supply can be inflated at will.`)
  if (cohort.tone === 'overheated') risks.push('Cohort is overheated: most tokens are in turbulent regimes while prices rise — late-cycle behaviour.')
  const overhang = assessments.filter((a) => a.flags.some((f) => f.code === 'UNLOCK_OVERHANG'))
  if (overhang.length) risks.push(`Unlock overhang on ${overhang.map((a) => a.symbol).join(', ')} (circulating share of FDV below 30%).`)
  if (assessments.some((a) => a.liquiditySource === 'depth-proxy')) {
    risks.push('Liquidity is estimated from CoinGecko volume/range (pool reserves unavailable) — confidence is reduced accordingly.')
  }
  if (risks.length === 0) risks.push('No cohort-wide risk flags beyond the per-token invalidation levels.')

  return { headline, summary, keyActions, risks }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

function isUsable(t: TokenSnapshot): boolean {
  return (
    t.priceUsd > 0 &&
    t.marketCapUsd > 0 &&
    Number.isFinite(t.volume24hUsd) &&
    t.volume24hUsd >= 0 &&
    Number.isFinite(t.liquidityUsd)
  )
}

export function runAgent(input: AgentInput): AgentReport {
  const tokens = input.tokens.filter(isUsable)
  const cohortLogTurnover = tokens.map((t) => Math.log(Math.max(t.volume24hUsd, 1) / Math.max(t.marketCapUsd, 1)))
  const yieldZ = computeYieldZ(tokens)
  const ctx: AssessContext = { telemetry: input.telemetry, cohortLogTurnover, yieldZ, datasetLabel: input.datasetLabel }

  const assessments = tokens
    .map((t) => assessToken(t, ctx))
    .sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore || a.id.localeCompare(b.id))
  assessments.forEach((a, i) => {
    a.rank = i + 1
  })

  const cohort = summarizeCohort(assessments, input.telemetry)
  const brief = buildPortfolioBrief(input.datasetLabel, input.asOf, assessments, cohort, input.telemetry)
  const digest = fnv1a(JSON.stringify({ asOf: input.asOf, tokens: input.tokens, telemetry: input.telemetry }))

  const thresholds: Record<string, number> = {
    spikeZ: SCORING.anomaly.spikeZ,
    strongZ: SCORING.anomaly.strongZ,
    extremeZ: SCORING.anomaly.extremeZ,
    thinLiqToFdv: SCORING.liquidity.thinRatio,
    healthyLiqToFdv: SCORING.liquidity.healthyRatio,
    avoidRisk: SCORING.action.avoidRisk,
    reduceRisk: SCORING.action.reduceRisk,
    accumulateScore: SCORING.action.accumulateScore,
    watchScore: SCORING.action.watchScore,
    catalystZ: SCORING.action.catalystZ,
    catalystMomentum: SCORING.action.catalystMomentum,
    riskHaircut: SCORING.riskHaircut,
    sleeveRiskBudgetPct: SCORING.sizing.riskBudgetPct,
    stopVolMultiple: SCORING.sizing.stopVolMultiple,
  }

  return {
    schema: REPORT_SCHEMA,
    agent: { name: AGENT_NAME, version: AGENT_VERSION, engine: 'deterministic-rules' },
    dataset: { id: input.datasetId, label: input.datasetLabel, asOf: input.asOf, digest, tokenCount: assessments.length },
    source: input.source,
    telemetry: input.telemetry,
    cohort,
    brief,
    assessments,
    methodology: {
      signalWeights: { ...SCORING.signalWeights },
      riskWeights: { ...SCORING.riskWeights },
      thresholds,
    },
    disclaimer: DISCLAIMER,
  }
}
