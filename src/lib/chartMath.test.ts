import { describe, expect, it } from 'vitest'
import { bubbleRadius, easeOutCubic, linearScale, logScale, placeLabels, polar, radarPoint, zoneOf } from './chartMath'

describe('chart math', () => {
  it('places radar vertices clockwise from 12 o’clock and clamps values to 0-100', () => {
    const top = radarPoint(100, 100, 50, 0, 6, 100)
    expect(top.x).toBeCloseTo(100, 9)
    expect(top.y).toBeCloseTo(50, 9)
    const right = polar(0, 0, 10, Math.PI / 2)
    expect(right.x).toBeCloseTo(10, 9)
    expect(right.y).toBeCloseTo(0, 9)
    expect(radarPoint(100, 100, 50, 0, 6, 250)).toEqual(radarPoint(100, 100, 50, 0, 6, 100))
    expect(radarPoint(100, 100, 50, 3, 6, 0)).toEqual({ x: 100, y: 100 })
  })

  it('log and linear scales map domain edges to range edges and clamp outliers', () => {
    const x = logScale([0.001, 0.1], [0, 200])
    expect(x(0.001)).toBeCloseTo(0, 9)
    expect(x(0.01)).toBeCloseTo(100, 9)
    expect(x(0.1)).toBeCloseTo(200, 9)
    expect(x(5)).toBeCloseTo(200, 9)
    const y = linearScale([-4, 8], [300, 0])
    expect(y(-4)).toBe(300)
    expect(y(8)).toBe(0)
    expect(y(100)).toBe(0)
  })

  it('sizes bubbles by area (√ market cap) within bounds', () => {
    expect(bubbleRadius(100, 100)).toBe(21)
    expect(bubbleRadius(25, 100)).toBeCloseTo(7 + 14 * 0.5, 9)
    expect(bubbleRadius(0, 100)).toBe(7)
  })

  it('classifies the trap / depth / dormant zones used by the scatter chart', () => {
    expect(zoneOf(0.002, 4)).toBe('trap')
    expect(zoneOf(0.03, 3)).toBe('depth')
    expect(zoneOf(0.01, -2)).toBe('dormant')
    expect(zoneOf(0.01, 0.4)).toBe('open')
  })

  it('keeps labels inside the plot and off other labels', () => {
    const items = [
      { id: 'a', x: 20, y: 20, r: 10, w: 40, h: 13 },
      { id: 'b', x: 36, y: 22, r: 8, w: 40, h: 13 },
      { id: 'c', x: 195, y: 100, r: 9, w: 40, h: 13 },
    ]
    const placed = placeLabels(items, { x: 0, y: 0, w: 200, h: 120 })
    expect(placed.size).toBe(3)
    // 'c' hugs the right edge, so its label must flip to the left side
    expect(placed.get('c')?.anchor).not.toBe('start')
  })

  it('eases monotonically from 0 to 1', () => {
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5)
    expect(easeOutCubic(2)).toBe(1)
  })
})
