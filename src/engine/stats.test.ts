import { describe, expect, it } from 'vitest'
import { fnv1a, logReturns, median, medianAbsDeviation, robustZScore, round, sampleStdDev, zScore } from './stats'

describe('stats — z-score anomaly primitives', () => {
  it('computes the classic z-score with the sample standard deviation', () => {
    // baseline mean = 5, sample variance = 32/7 → sd ≈ 2.138
    const baseline = [2, 4, 4, 4, 5, 5, 7, 9]
    expect(sampleStdDev(baseline)).toBeCloseTo(Math.sqrt(32 / 7), 10)
    expect(zScore(9, baseline)).toBeCloseTo(4 / Math.sqrt(32 / 7), 10)
    expect(zScore(5, baseline)).toBeCloseTo(0, 10)
    expect(zScore(1, baseline)).toBeLessThan(0)
  })

  it('floors the dispersion so a flat baseline cannot explode the z-score', () => {
    const flat = [10, 10, 10, 10, 10, 10, 10]
    expect(zScore(11, flat, 0.5)).toBeCloseTo(2, 10) // (11 − 10) / max(0, 0.5)
    expect(Number.isFinite(zScore(11, flat))).toBe(true)
  })

  it('returns 0 (not NaN) for degenerate baselines', () => {
    expect(zScore(5, [])).toBe(0)
    expect(zScore(5, [3])).toBe(0)
    expect(robustZScore(5, [1, 2])).toBe(0)
    expect(median([])).toBe(0)
  })

  it('robust z-score is not dragged around by the outlier it is hunting', () => {
    const cohort = [1.0, 1.1, 0.9, 1.05, 0.95, 1.0, 9.0]
    expect(median(cohort)).toBe(1.0)
    expect(medianAbsDeviation(cohort)).toBeCloseTo(0.05, 10)
    const z = robustZScore(9.0, cohort, 0.01)
    expect(z).toBeGreaterThan(50) // the outlier is unmistakable…
    expect(robustZScore(1.05, cohort, 0.01)).toBeLessThan(1.5) // …while ordinary members stay ordinary
  })

  it('log returns skip non-positive prices and match ln(b/a)', () => {
    const r = logReturns([100, 110, 0, 121, 133.1])
    expect(r).toHaveLength(2)
    expect(r[0]).toBeCloseTo(Math.log(1.1), 12)
    expect(r[1]).toBeCloseTo(Math.log(133.1 / 121), 12)
  })

  it('rounds half-up without producing negative zero and fingerprints deterministically', () => {
    expect(round(1.005, 2)).toBe(1.01)
    expect(round(-0.0001, 2)).toBe(0)
    expect(Object.is(round(-0.0001, 2), -0)).toBe(false)
    expect(fnv1a('coinpulse')).toBe(fnv1a('coinpulse'))
    expect(fnv1a('coinpulse')).not.toBe(fnv1a('coinpulsf'))
    expect(fnv1a('coinpulse')).toMatch(/^[0-9a-f]{8}$/)
  })
})
