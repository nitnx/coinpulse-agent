import { useEffect, useRef, useState } from 'react'
import { easeOutCubic } from '../lib/chartMath'

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Smoothly interpolates a numeric vector toward `target` (used to morph the radar polygon between tokens).
 * Jumps immediately when the user prefers reduced motion or `requestAnimationFrame` is unavailable.
 */
export function useTween(target: readonly number[], duration = 520): number[] {
  const [value, setValue] = useState<number[]>([...target])
  const current = useRef<number[]>([...target])
  const key = target.join('|')

  useEffect(() => {
    const goal = key.length ? key.split('|').map(Number) : []
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function' || goal.length !== current.current.length) {
      current.current = goal
      setValue(goal)
      return
    }
    const from = [...current.current]
    const start = performance.now()
    let raf = 0
    const tick = (t: number): void => {
      const p = Math.min(1, (t - start) / duration)
      const e = easeOutCubic(p)
      const next = goal.map((v, i) => (from[i] ?? v) + (v - (from[i] ?? v)) * e)
      current.current = next
      setValue(next)
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [key, duration])

  return value
}
