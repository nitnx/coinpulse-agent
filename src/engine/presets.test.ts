import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PRESET_ID, getPreset, isPresetId, PRESETS } from './presets'
import { hashSeed, mulberry32 } from './prng'
import { parseMintAccount } from './solana'

describe('presets & deterministic data generation', () => {
  it('ships the three required scenarios with stable ids', () => {
    expect(PRESETS.map((p) => p.label)).toEqual([
      'Solana DePIN Long-Tail',
      'LST Yield Divergence',
      'Memecoin Volatility Trap',
    ])
    expect(isPresetId(DEFAULT_PRESET_ID)).toBe(true)
    expect(isPresetId('nope')).toBe(false)
    expect(getPreset('nope').id).toBe(PRESETS[0]!.id) // unknown id → safe default
  })

  it('expands specs into CoinGecko-shaped snapshots (168 hourly points, 14 days of volume)', () => {
    for (const p of PRESETS) {
      expect(p.tokens.length).toBeGreaterThanOrEqual(8)
      for (const t of p.tokens) {
        expect(t.sparkline7d).toHaveLength(168)
        expect(t.volumeHistoryUsd).toHaveLength(14)
        expect(t.sparkline7d.every((x) => x > 0)).toBe(true)
        expect(t.priceUsd).toBe(t.sparkline7d[167])
        expect(t.liquidityUsd).toBeLessThan(t.marketCapUsd)
        expect(t.high24hUsd).toBeGreaterThanOrEqual(t.priceUsd)
        expect(t.low24hUsd).toBeLessThanOrEqual(t.priceUsd)
      }
    }
  })

  it('is deterministic: PRNG streams and a freshly re-evaluated registry repeat exactly', async () => {
    const a = mulberry32(hashSeed('seed'))
    const b = mulberry32(hashSeed('seed'))
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
    expect(mulberry32(hashSeed('seed'))()).not.toBe(mulberry32(hashSeed('seed2'))())

    vi.resetModules()
    const again = await import('./presets') // regenerates every path, volume series and mint fixture from scratch
    expect(JSON.stringify(again.PRESETS)).toBe(JSON.stringify(PRESETS))
    expect(PRESETS.every((p) => p.asOf === '2026-12-02T12:00:00.000Z')).toBe(true)
  })

  it('pins 7-day returns to the scenario (bridge) while LSTs co-move through a shared SOL factor', () => {
    const honey = getPreset('solana-depin-long-tail').tokens.find((t) => t.symbol === 'HONEY')!
    expect(honey.change7dPct).toBeCloseTo(14, 0)
    const lst = getPreset('lst-yield-divergence').tokens
    const changes = lst.map((t) => t.change7dPct ?? 0)
    expect(Math.max(...changes) - Math.min(...changes)).toBeLessThan(3) // same underlying → similar weekly move
  })

  it('embeds mint fixtures that decode through the real SPL parser (memecoin preset)', () => {
    const memes = getPreset('memecoin-volatility-trap').tokens
    const goat = memes.find((t) => t.symbol === 'GIGAGOAT')!
    const mint = parseMintAccount(goat.onchain!.owner, goat.onchain!.accountData)
    expect(mint.mintAuthority).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
    expect(mint.freezeAuthority).not.toBeNull()
    expect(mint.decimals).toBe(6)
    const clean = memes.find((t) => t.symbol === 'NOODL')!
    expect(parseMintAccount(clean.onchain!.owner, clean.onchain!.accountData).mintAuthority).toBeNull()
    expect(memes.every((t) => t.rank === null || t.rank > 1000)).toBe(true)
  })

  it('discloses that snapshot figures are synthetic and ships a congested-chain scenario', () => {
    for (const p of PRESETS) expect(p.disclosure.toLowerCase()).toMatch(/synthetic|illustrative/)
    expect(getPreset('memecoin-volatility-trap').telemetry.chainScore).toBeLessThan(60)
    expect(getPreset('solana-depin-long-tail').telemetry.chainScore).toBeGreaterThan(95)
    expect(getPreset('solana-depin-long-tail').telemetry.probe?.mint?.decimals).toBe(9)
  })
})
