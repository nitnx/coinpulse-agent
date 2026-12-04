/**
 * Small, dependency-free statistics toolkit.
 * All functions are pure and total: empty / degenerate inputs return neutral values instead of NaN.
 */

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
export const clamp01 = (x: number): number => clamp(x, 0, 1)

export function round(x: number, dp = 2): number {
  if (!Number.isFinite(x)) return 0
  const f = 10 ** dp
  const r = Math.round((x + Number.EPSILON * Math.sign(x)) * f) / f
  return Object.is(r, -0) ? 0 : r
}

export function sum(xs: readonly number[]): number {
  let s = 0
  for (const x of xs) s += x
  return s
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : sum(xs) / xs.length
}

/** Sample standard deviation (n − 1). Returns 0 for fewer than two observations. */
export function sampleStdDev(xs: readonly number[]): number {
  if (xs.length < 2) return 0
  const m = mean(xs)
  let acc = 0
  for (const x of xs) acc += (x - m) ** 2
  return Math.sqrt(acc / (xs.length - 1))
}

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** Median absolute deviation (unscaled). */
export function medianAbsDeviation(xs: readonly number[]): number {
  if (xs.length === 0) return 0
  const m = median(xs)
  return median(xs.map((x) => Math.abs(x - m)))
}

/**
 * Classic z-score of `value` against `baseline` using the sample standard deviation.
 * `minStd` puts a floor under the dispersion so near-constant baselines cannot produce
 * absurd z-scores from rounding noise. Fewer than 2 baseline points → 0.
 */
export function zScore(value: number, baseline: readonly number[], minStd = 1e-9): number {
  if (baseline.length < 2) return 0
  const sd = Math.max(sampleStdDev(baseline), minStd)
  return (value - mean(baseline)) / sd
}

/**
 * Robust (median / MAD based) z-score: 0.6745·(x − median) / MAD.
 * Resistant to the very outliers we are trying to detect, which makes it the right tool
 * for cross-sectional comparisons inside a small cohort.
 */
export function robustZScore(value: number, baseline: readonly number[], minMad = 1e-9): number {
  if (baseline.length < 3) return 0
  const mad = Math.max(medianAbsDeviation(baseline), minMad)
  return (0.6745 * (value - median(baseline))) / mad
}

/** Natural-log returns, skipping non-positive prices. */
export function logReturns(prices: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1]
    const b = prices[i]
    if (a !== undefined && b !== undefined && a > 0 && b > 0) out.push(Math.log(b / a))
  }
  return out
}

/** 32-bit FNV-1a hash rendered as 8 hex chars — a cheap, stable fingerprint for datasets. */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Round to `sig` significant digits — keeps generated series identical across JS engines. */
export function roundSig(x: number, sig = 6): number {
  if (!Number.isFinite(x) || x === 0) return 0
  return Number(x.toPrecision(sig))
}
