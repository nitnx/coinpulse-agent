import { describe, expect, it } from 'vitest'
import { runAgent } from './agent'
import { exportFilename, mdEscape, MIME, toJson, toMarkdown } from './exporters'
import { getPreset, PRESETS, presetToInput } from './presets'
import type { AgentReport } from './types'

const build = (id: string): AgentReport => runAgent(presetToInput(getPreset(id)))

describe('exports', () => {
  it('JSON export is valid, lossless and schema-tagged', () => {
    const report = build('solana-depin-long-tail')
    const text = toJson(report)
    expect(text.endsWith('\n')).toBe(true)
    const parsed = JSON.parse(text) as AgentReport
    expect(parsed.schema).toBe('coinpulse.agent.report/v1')
    expect(parsed).toEqual(report)
    expect(parsed.assessments[0]?.trace.length).toBeGreaterThan(5)
    expect(MIME.json).toContain('application/json')
  })

  it('Markdown brief contains headline, ranked table, per-token briefs, methodology and disclaimer', () => {
    const report = build('memecoin-volatility-trap')
    const md = toMarkdown(report)
    expect(md.startsWith('# CoinPulseAgent brief — Memecoin Volatility Trap')).toBe(true)
    expect(md).toContain(`> **${report.brief.headline}**`)
    expect(md).toContain('## Ranked assessments')
    expect(md).toContain('## Methodology')
    expect(md).toContain('`MINT_AUTHORITY_ACTIVE`')
    expect(md).toContain('<details><summary>Reasoning trace</summary>')
    expect(md).toContain(report.disclaimer)
    for (const a of report.assessments) expect(md).toContain(`### ${a.rank}. ${a.symbol} — ${a.action}`)
    // every ranked-table row has the same number of columns as the header
    const rows = md.split('\n').filter((l) => /^\| \d+ \|/.test(l))
    expect(rows).toHaveLength(report.assessments.length)
    expect(md).not.toMatch(/\n{3,}/)
    expect(MIME.md).toContain('markdown')
  })

  it('attributes CoinGecko only for live data and labels snapshots as synthetic', () => {
    const snapshot = toMarkdown(build('lst-yield-divergence'))
    expect(snapshot).toContain('offline deterministic snapshot')
    expect(snapshot).toContain('synthetic')

    const live: AgentReport = {
      ...build('lst-yield-divergence'),
      source: { market: { origin: 'live', latencyMs: 412 }, chain: { origin: 'live' } },
    }
    const md = toMarkdown(live)
    expect(md).toContain('[Powered by CoinGecko API](https://www.coingecko.com/en/api')
    expect(md).toContain('live (412 ms)')

    const fb: AgentReport = {
      ...live,
      source: { market: { origin: 'fallback', reason: 'CoinGecko rate limit reached (HTTP 429)' }, chain: { origin: 'live' } },
    }
    expect(toMarkdown(fb)).toContain('fallback to deterministic snapshot — CoinGecko rate limit reached (HTTP 429)')
  })

  it('escapes table-breaking characters and derives safe, descriptive filenames', () => {
    expect(mdEscape('a|b\nc')).toBe('a\\|b c')
    const report = build('solana-depin-long-tail')
    expect(exportFilename(report, 'json')).toBe('coinpulse-solana-depin-long-tail-2026-12-02.json')
    expect(exportFilename(report, 'md')).toBe('coinpulse-solana-depin-long-tail-2026-12-02.md')
    const live = { ...report, source: { ...report.source, market: { origin: 'live' as const } } }
    expect(exportFilename(live, 'md')).toBe('coinpulse-solana-depin-long-tail-live-2026-12-02.md')
  })

  it('exports are reproducible across all presets', () => {
    for (const p of PRESETS) {
      expect(toMarkdown(runAgent(presetToInput(p)))).toBe(toMarkdown(runAgent(presetToInput(p))))
      expect(toJson(runAgent(presetToInput(p)))).toBe(toJson(runAgent(presetToInput(p))))
    }
  })
})
