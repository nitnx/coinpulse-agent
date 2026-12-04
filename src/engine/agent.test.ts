import { describe, expect, it } from 'vitest'
import {
  analyzeOnchain,
  analyzeVolatility,
  computeYieldZ,
  detectVolumeAnomaly,
  liquidityToFdv,
  lstOverlay,
  runAgent,
  scoreFlow,
  scoreLiquidity,
  scoreMomentum,
  scoreVolatility,
  SCORING,
} from './agent'
import { getPreset, presetToInput } from './presets'
import { encodeMintAccount, TOKEN_PROGRAM_ID } from './solana'
import type { AgentInput, TokenAssessment, TokenSnapshot } from './types'

const find = (symbol: string, list: TokenAssessment[]): TokenAssessment => {
  const hit = list.find((a) => a.symbol === symbol)
  if (!hit) throw new Error(`${symbol} not in report`)
  return hit
}

const report = (id: string) => runAgent(presetToInput(getPreset(id)))

describe('agent — signal scoring', () => {
  it('liquidity/FDV score is log-scaled between 0.05 % and 10 %', () => {
    expect(scoreLiquidity(0)).toBe(0)
    expect(scoreLiquidity(0.0005)).toBe(0)
    expect(scoreLiquidity(0.1)).toBe(100)
    expect(scoreLiquidity(0.5)).toBe(100)
    // geometric midpoint of the band (0.0005 → 0.1) sits at exactly 50
    expect(scoreLiquidity(Math.sqrt(0.0005 * 0.1))).toBeCloseTo(50, 0)
    expect(scoreLiquidity(0.01)).toBeGreaterThan(scoreLiquidity(0.005))
    expect(liquidityToFdv({ liquidityUsd: 1e6, fdvUsd: 100e6, marketCapUsd: 40e6 })).toBeCloseTo(0.01, 12)
    expect(liquidityToFdv({ liquidityUsd: 1e6, fdvUsd: null, marketCapUsd: 40e6 })).toBeCloseTo(0.025, 12)
  })

  it('flow score is neutral at z = 0 and saturates toward 100 / 0', () => {
    expect(scoreFlow(0)).toBe(50)
    expect(scoreFlow(3)).toBeGreaterThan(85)
    expect(scoreFlow(-3)).toBeLessThan(15)
    expect(scoreFlow(2)).toBeGreaterThan(scoreFlow(1))
  })

  it('volatility regime is read from hourly returns: calm vs expanding vs turbulent', () => {
    const path = (hourly: (i: number) => number): number[] => {
      const out = [100]
      for (let i = 1; i < 168; i++) out.push((out[i - 1] ?? 100) * (1 + hourly(i)))
      return out
    }
    // alternating ±0.2 % noise all week → calm / normal
    const calm = analyzeVolatility({ sparkline7d: path((i) => (i % 2 ? 0.002 : -0.002)), priceUsd: 100, high24hUsd: null, low24hUsd: null })
    // quiet week then violent last day → regime break
    const broke = analyzeVolatility({
      sparkline7d: path((i) => (i < 144 ? (i % 2 ? 0.002 : -0.002) : i % 2 ? 0.03 : -0.03)),
      priceUsd: 100,
      high24hUsd: null,
      low24hUsd: null,
    })
    expect(calm.regime).toBe('normal')
    expect(calm.ratio).toBeCloseTo(1, 1)
    expect(broke.regime).toBe('turbulent')
    expect(broke.ratio).toBeGreaterThan(SCORING.volatility.turbulentRatio)
    expect(scoreVolatility(broke)).toBeLessThan(scoreVolatility(calm))
  })

  it('falls back to the Parkinson high-low estimator when no sparkline is available', () => {
    const v = analyzeVolatility({ sparkline7d: [], priceUsd: 100, high24hUsd: 112, low24hUsd: 96 })
    expect(v.estimator).toBe('parkinson-range')
    expect(v.dailyVolPct).toBeCloseTo((Math.log(112 / 96) / (2 * Math.sqrt(Math.LN2))) * 100, 1)
    expect(analyzeVolatility({ sparkline7d: [], priceUsd: 1, high24hUsd: null, low24hUsd: null }).estimator).toBe('none')
  })

  it('momentum is volatility-adjusted: the same +20 % is worth less on a wilder token', () => {
    expect(scoreMomentum(20, 3).score).toBeGreaterThan(scoreMomentum(20, 20).score)
    expect(scoreMomentum(0, 5).score).toBe(50)
    expect(scoreMomentum(-30, 5).score).toBeLessThan(10)
  })
})

describe('agent — volume z-score anomaly detection', () => {
  const history = [1.0, 1.1, 0.9, 1.05, 0.95, 1.0, 1.02, 0.98].map((m) => m * 1e6)
  const base = { marketCapUsd: 50e6, volumeHistoryUsd: history }

  it('flags a spike against the token’s own history', () => {
    const a = detectVolumeAnomaly({ ...base, volume24hUsd: 3e6 }, [])
    expect(a.method).toBe('history')
    expect(a.direction).toBe('spike')
    expect(a.z).toBeGreaterThan(SCORING.anomaly.extremeZ)
    expect(a.multiple).toBeGreaterThan(2.9)
    expect(a.baselineDays).toBe(8)
  })

  it('treats ordinary variation as normal and a collapse as a dry-up', () => {
    expect(detectVolumeAnomaly({ ...base, volume24hUsd: 1.04e6 }, []).direction).toBe('normal')
    const dry = detectVolumeAnomaly({ ...base, volume24hUsd: 0.2e6 }, [])
    expect(dry.direction).toBe('dry-up')
    expect(dry.z).toBeLessThan(SCORING.anomaly.dryUpZ)
  })

  it('uses a robust cohort z-score when there is no history, and says so', () => {
    const cohort = [0.04, 0.05, 0.045, 0.05, 0.055, 0.048].map((x) => Math.log(x))
    const hot = detectVolumeAnomaly({ volume24hUsd: 20e6, marketCapUsd: 50e6, volumeHistoryUsd: [] }, cohort) // 40 % turnover
    expect(hot.method).toBe('cohort')
    expect(hot.direction).toBe('spike')
    const none = detectVolumeAnomaly({ volume24hUsd: 20e6, marketCapUsd: 50e6, volumeHistoryUsd: [] }, cohort.slice(0, 2))
    expect(none).toMatchObject({ method: 'none', z: 0, direction: 'normal' })
  })
})

describe('agent — on-chain / Solana factor', () => {
  const mk = (mintAuth: string | null, freeze: string | null, top10: number | null) => ({
    mintAddress: 'M',
    owner: TOKEN_PROGRAM_ID,
    accountData: encodeMintAccount({ mintAuthority: mint(mintAuth), freezeAuthority: mint(freeze), supplyRaw: 1000n, decimals: 6 }),
    top10HolderPct: top10,
  })
  // any valid base58 32-byte key works as a stand-in authority
  const mint = (v: string | null): string | null => (v ? 'So11111111111111111111111111111111111111112' : null)

  it('penalises active authorities and concentrated holders, and blends in chain health', () => {
    const chain = { chainScore: 100 }
    const clean = analyzeOnchain(mk(null, null, 20), chain)
    const risky = analyzeOnchain(mk('x', 'x', 80), chain)
    expect(clean.tokenScore).toBe(100)
    expect(clean.score).toBe(100)
    expect(risky.mint?.mintAuthority).not.toBeNull()
    expect(risky.tokenScore).toBeLessThan(clean.tokenScore! - 55)
    expect(analyzeOnchain(mk(null, null, 20), { chainScore: 40 }).score).toBeLessThan(clean.score)
  })

  it('stays neutral — not punitive — when no mint is available', () => {
    const r = analyzeOnchain(undefined, { chainScore: 100 })
    expect(r.verified).toBe(false)
    expect(r.tokenScore).toBeNull()
    expect(r.score).toBeCloseTo(0.65 * 50 + 0.35 * 100, 5)
  })
})

describe('agent — end-to-end decisions', () => {
  it('is fully deterministic: identical input ⇒ byte-identical report', () => {
    const a = JSON.stringify(report('memecoin-volatility-trap'))
    const b = JSON.stringify(report('memecoin-volatility-trap'))
    expect(a).toBe(b)
    expect(report('lst-yield-divergence').dataset.digest).toBe(report('lst-yield-divergence').dataset.digest)
    expect(report('lst-yield-divergence').dataset.digest).not.toBe(report('solana-depin-long-tail').dataset.digest)
  })

  it('never lets risk-adjusted exceed signal, keeps scores in range and ranks by risk-adjusted score', () => {
    for (const id of ['solana-depin-long-tail', 'lst-yield-divergence', 'memecoin-volatility-trap']) {
      const r = report(id)
      r.assessments.forEach((a, i) => {
        expect(a.riskAdjustedScore).toBeLessThanOrEqual(a.signalScore)
        for (const v of [a.signalScore, a.riskScore, a.riskAdjustedScore, ...Object.values(a.factors)]) {
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(100)
        }
        expect(a.rank).toBe(i + 1)
        if (i > 0) expect(a.riskAdjustedScore).toBeLessThanOrEqual(r.assessments[i - 1]!.riskAdjustedScore)
      })
    }
  })

  it('DePIN preset: promotes healthy volume expansion and demotes the thin-book spike', () => {
    const r = report('solana-depin-long-tail')
    const honey = find('HONEY', r.assessments)
    const shdw = find('SHDW', r.assessments)
    expect(honey.action).toBe('ACCUMULATE')
    expect(honey.anomaly.direction).toBe('spike')
    expect(honey.brief.sizePctOfSleeve).toBeGreaterThan(0)
    expect(shdw.flags.map((f) => f.code)).toContain('THIN_BOOK_SPIKE')
    expect(['REDUCE', 'AVOID']).toContain(shdw.action)
    expect(shdw.brief.sizePctOfSleeve).toBe(0)
    expect(find('IO', r.assessments).flags.map((f) => f.code)).toContain('UNLOCK_OVERHANG')
  })

  it('memecoin preset: open mint keys on thin books are hard-blocked; congestion gates entries', () => {
    const r = report('memecoin-volatility-trap')
    expect(r.telemetry.chainScore).toBeLessThan(SCORING.onchain.congestionScore)
    for (const sym of ['GIGAGOAT', 'PELI', 'MOLE', 'WLRS']) {
      const a = find(sym, r.assessments)
      expect(a.flags.map((f) => f.code)).toContain('MINT_AUTHORITY_ACTIVE')
      expect(a.action).toBe('AVOID')
      expect(a.mint?.mintAuthority).toBeTruthy() // came through the real mint decoder
    }
    // healthy tokens are not blanket-punished — but the congested chain keeps them off ACCUMULATE
    const noodl = find('NOODL', r.assessments)
    expect(noodl.riskScore).toBeLessThan(25)
    expect(noodl.action).toBe('WATCHLIST')
    expect(noodl.brief.triggers.join(' ')).toMatch(/execution score/)
    expect(r.assessments.some((a) => a.action === 'ACCUMULATE')).toBe(false)
    expect(r.brief.risks.join(' ')).toMatch(/degraded/)
  })

  it('LST preset: yield-divergence overlays fire and are reflected in the trace', () => {
    const r = report('lst-yield-divergence')
    const inf = find('INF', r.assessments)
    const psol = find('pSOL', r.assessments)
    const vsol = find('vSOL', r.assessments)
    expect(inf.overlays.map((o) => o.id)).toEqual(['carry-dislocation'])
    expect(inf.overlays[0]!.signalDelta).toBeGreaterThan(0)
    expect(inf.action).toBe('ACCUMULATE')
    expect(psol.overlays.map((o) => o.id)).toEqual(['rich-vs-carry'])
    expect(vsol.overlays.map((o) => o.id)).toEqual(['nav-dislocation'])
    expect(vsol.flags.map((f) => f.code)).toContain('PEG_STRESS')
    expect(inf.trace.some((s) => s.stage === 'OVERLAY')).toBe(true)
  })

  it('emits a complete, ordered reasoning trace for every token', () => {
    const r = report('solana-depin-long-tail')
    for (const a of r.assessments) {
      const stages = a.trace.map((s) => s.stage)
      expect(stages[0]).toBe('OBSERVE')
      expect(stages[stages.length - 2]).toBe('WEIGH')
      expect(stages[stages.length - 1]).toBe('DECIDE')
      expect(stages).toContain('DETECT')
      expect(a.trace.every((s) => s.detail.length > 20 && s.chips.length > 0)).toBe(true)
      expect(new Set(a.trace.map((s) => s.id)).size).toBe(a.trace.length)
    }
  })

  it('lowers confidence when evidence is weaker (proxy liquidity, cohort z, no mint)', () => {
    const preset = getPreset('solana-depin-long-tail')
    const strong = runAgent(presetToInput(preset)).assessments.find((a) => a.symbol === 'NOS')!
    const weakTokens: TokenSnapshot[] = preset.tokens.map((t) => ({ ...t, volumeHistoryUsd: [], liquiditySource: 'depth-proxy' }))
    const weakInput: AgentInput = { ...presetToInput(preset), tokens: weakTokens }
    const weak = runAgent(weakInput).assessments.find((a) => a.symbol === 'NOS')!
    expect(weak.anomaly.method).toBe('cohort')
    expect(weak.confidence).toBeLessThan(strong.confidence - 0.2)
    expect(weak.flags.map((f) => f.code)).toContain('LIQUIDITY_PROXY')
  })

  it('computes cross-sectional yield z-scores only when enough LSTs exist', () => {
    const lst = getPreset('lst-yield-divergence').tokens
    expect(computeYieldZ(lst).size).toBe(lst.length)
    expect(computeYieldZ(lst.slice(0, 3)).size).toBe(0)
    const z = computeYieldZ(lst)
    expect(lstOverlay(lst.find((t) => t.symbol === 'laineSOL')!, z.get('laine-stake-staked-sol'))?.id).toBe('carry-dislocation')
    expect(lstOverlay(lst[0]!, undefined)).toBeNull()
  })
})
