/**
 * Seeded pseudo-random utilities. Only integer maths and + − × ÷ are used (no transcendental
 * functions), so generated series are bit-identical in every JavaScript engine.
 */

/** FNV-1a → unsigned 32-bit seed. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32 — tiny, fast, good-enough 32-bit generator. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Approximately N(0,1) via the Irwin–Hall sum of 12 uniforms. */
export function gaussian(rng: () => number): number {
  let s = 0
  for (let i = 0; i < 12; i++) s += rng()
  return s - 6
}

/** Deterministic 32 random bytes — used for synthetic (fictional) mint / authority keys. */
export function randomBytes32(rng: () => number): Uint8Array {
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = Math.floor(rng() * 256)
  return out
}
