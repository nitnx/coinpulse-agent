/** Pure geometry helpers for the hand-built SVG charts (kept DOM-free so they are unit-testable). */

export interface Point {
  x: number
  y: number
}

export const TAU = Math.PI * 2

/** Angle (radians) of spoke `i` of `n`, starting at 12 o'clock and running clockwise. */
export const radarAngle = (i: number, n: number): number => (TAU * i) / n

export function polar(cx: number, cy: number, r: number, angle: number): Point {
  return { x: cx + r * Math.sin(angle), y: cy - r * Math.cos(angle) }
}

/** Point on spoke `i` for a 0-100 value. */
export function radarPoint(cx: number, cy: number, radius: number, i: number, n: number, value: number): Point {
  const v = Math.min(100, Math.max(0, value))
  return polar(cx, cy, (radius * v) / 100, radarAngle(i, n))
}

export const pointsAttr = (pts: readonly Point[]): string => pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')

export function linearScale(domain: readonly [number, number], range: readonly [number, number]): (v: number) => number {
  const [d0, d1] = domain
  const [r0, r1] = range
  const span = d1 - d0 || 1
  return (v) => r0 + ((Math.min(Math.max(v, Math.min(d0, d1)), Math.max(d0, d1)) - d0) / span) * (r1 - r0)
}

/** Log10 scale for strictly positive domains. Inputs are clamped to the domain. */
export function logScale(domain: readonly [number, number], range: readonly [number, number]): (v: number) => number {
  const lin = linearScale([Math.log10(domain[0]), Math.log10(domain[1])], range)
  return (v) => lin(Math.log10(Math.max(v, Number.MIN_VALUE)))
}

export function bubbleRadius(marketCap: number, maxMarketCap: number, min = 7, max = 21): number {
  if (!(maxMarketCap > 0) || !(marketCap > 0)) return min
  return min + (max - min) * Math.sqrt(Math.min(1, marketCap / maxMarketCap))
}

export type Zone = 'trap' | 'depth' | 'dormant' | 'open'

/** Semantic region of the volume–liquidity map a token falls in. */
export function zoneOf(liqToFdv: number, z: number, thinRatio = 0.005, healthyRatio = 0.015, spikeZ = 2): Zone {
  if (z >= spikeZ && liqToFdv < thinRatio) return 'trap'
  if (z >= spikeZ - 0.5 && liqToFdv >= healthyRatio) return 'depth'
  if (z <= -1.5) return 'dormant'
  return 'open'
}

export interface LabelItem {
  id: string
  x: number
  y: number
  r: number
  w: number
  h: number
}
export interface PlacedLabel {
  x: number
  y: number
  anchor: 'start' | 'end' | 'middle'
}
interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/**
 * Greedy collision-aware label placement: tries right, left, above, below of each bubble and
 * keeps the first spot that stays inside the plot and avoids earlier labels and every bubble.
 */
export function placeLabels(items: readonly LabelItem[], bounds: Rect): Map<string, PlacedLabel> {
  const placed = new Map<string, PlacedLabel>()
  const taken: Rect[] = items.map((i) => ({ x: i.x - i.r, y: i.y - i.r, w: i.r * 2, h: i.r * 2 }))
  const inside = (r: Rect): boolean =>
    r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h

  // larger bubbles first so small ones route around them
  for (const it of [...items].sort((a, b) => b.r - a.r || a.id.localeCompare(b.id))) {
    const gap = 5
    const candidates: { rect: Rect; label: PlacedLabel }[] = [
      { rect: { x: it.x + it.r + gap, y: it.y - it.h / 2, w: it.w, h: it.h }, label: { x: it.x + it.r + gap, y: it.y, anchor: 'start' } },
      { rect: { x: it.x - it.r - gap - it.w, y: it.y - it.h / 2, w: it.w, h: it.h }, label: { x: it.x - it.r - gap, y: it.y, anchor: 'end' } },
      { rect: { x: it.x - it.w / 2, y: it.y - it.r - gap - it.h, w: it.w, h: it.h }, label: { x: it.x, y: it.y - it.r - gap - it.h / 2, anchor: 'middle' } },
      { rect: { x: it.x - it.w / 2, y: it.y + it.r + gap, w: it.w, h: it.h }, label: { x: it.x, y: it.y + it.r + gap + it.h / 2, anchor: 'middle' } },
    ]
    const own = taken[items.indexOf(it)]
    const free = candidates.find((c) => inside(c.rect) && !taken.some((t) => t !== own && overlaps(c.rect, t)))
    const choice = free ?? candidates[0]
    if (choice) {
      placed.set(it.id, choice.label)
      taken.push(choice.rect)
    }
  }
  return placed
}

export function easeOutCubic(t: number): number {
  const p = 1 - Math.min(1, Math.max(0, t))
  return 1 - p * p * p
}
