/** Locale-independent number formatting (always en-US) so exports and UI match byte for byte. */

const INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function fmtInt(n: number): string {
  return Number.isFinite(n) ? INT.format(Math.round(n)) : '—'
}

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(abs >= 1e8 ? 0 : abs >= 1e7 ? 1 : 2)}M`
  if (abs >= 1e3) return `$${(n / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}K`
  return `$${n.toFixed(0)}`
}

export function fmtPrice(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs >= 100) return `$${n.toFixed(2)}`
  if (abs >= 1) return `$${n.toFixed(3)}`
  if (abs >= 0.01) return `$${n.toFixed(4)}`
  if (abs >= 0.0001) return `$${n.toFixed(6)}`
  return `$${n.toPrecision(3)}`
}

export function fmtPct(n: number | null | undefined, dp = 1, signed = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  const s = n.toFixed(dp)
  return `${signed && n > 0 ? '+' : ''}${s}%`
}

/** Ratio (0.0123) rendered as a percentage with adaptive precision (1.23%, 0.12%, 12.3%). */
export function fmtRatioPct(ratio: number): string {
  if (!Number.isFinite(ratio)) return '—'
  const p = ratio * 100
  const abs = Math.abs(p)
  return `${p.toFixed(abs >= 10 ? 1 : abs >= 1 ? 2 : 3)}%`
}

export function fmtZ(z: number): string {
  if (!Number.isFinite(z)) return '—'
  return `${z > 0 ? '+' : ''}${z.toFixed(2)}σ`
}

export function fmtMultiple(x: number): string {
  if (!Number.isFinite(x)) return '—'
  return `${x >= 10 ? x.toFixed(0) : x.toFixed(1)}×`
}

export function fmtBps(bps: number): string {
  return `${bps > 0 ? '+' : ''}${bps.toFixed(0)} bps`
}

export function shortAddress(addr: string, head = 4, tail = 4): string {
  return addr.length <= head + tail + 1 ? addr : `${addr.slice(0, head)}…${addr.slice(-tail)}`
}

export function isoDate(iso: string): string {
  return iso.slice(0, 10)
}
