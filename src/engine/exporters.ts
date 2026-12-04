/**
 * Report exporters. Pure string builders — the browser download glue lives in `src/lib/download.ts`.
 */
import { FACTOR_KEYS, FACTOR_LABELS } from './agent'
import { COINGECKO_ATTRIBUTION } from './coingecko'
import { fmtInt, fmtMultiple, fmtPct, fmtPrice, fmtRatioPct, fmtUsd, fmtZ, isoDate } from './format'
import type { AgentReport, SourceStatus, TokenAssessment } from './types'

export type ExportFormat = 'json' | 'md'

export const MIME: Record<ExportFormat, string> = {
  json: 'application/json;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
}

/** Stable, pretty JSON (2-space indent, trailing newline). */
export function toJson(report: AgentReport): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

export function exportFilename(report: AgentReport, format: ExportFormat): string {
  const origin = report.source.market.origin
  const tag = origin === 'live' ? '-live' : ''
  return `coinpulse-${report.dataset.id}${tag}-${isoDate(report.dataset.asOf)}.${format}`
}

/** Escapes characters that would break a Markdown table cell. */
export function mdEscape(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function describeSource(name: string, s: SourceStatus): string {
  switch (s.origin) {
    case 'live':
      return `live${s.latencyMs !== undefined ? ` (${Math.round(s.latencyMs)} ms)` : ''}`
    case 'fallback':
      return `fallback to deterministic snapshot — ${s.reason ?? `${name} unavailable`}`
    default:
      return 'deterministic snapshot (offline)'
  }
}

function attributionLine(report: AgentReport): string {
  const link = `[${COINGECKO_ATTRIBUTION.text}](${COINGECKO_ATTRIBUTION.url})`
  return report.source.market.origin === 'live'
    ? `Market data: ${link}. Solana telemetry via JSON-RPC (\`${report.telemetry.endpoint}\`).`
    : `Market figures in this brief come from an offline deterministic snapshot (synthetic). Live mode uses the ${link}.`
}

function tokenSection(a: TokenAssessment): string[] {
  const lines: string[] = []
  lines.push(`### ${a.rank}. ${mdEscape(a.symbol)} — ${a.action}`, '')
  lines.push(`**${mdEscape(a.brief.headline)}.** ${a.brief.summary}`, '')
  lines.push(
    `- Scores: signal **${a.signalScore}** · risk **${a.riskScore}** · risk-adjusted **${a.riskAdjustedScore}** · confidence **${Math.round(a.confidence * 100)}%**`,
    `- Sizing: ${a.brief.sizePctOfSleeve > 0 ? `≤ **${a.brief.sizePctOfSleeve}%** of the long-tail sleeve` : 'no new exposure'} · stop **−${a.brief.stopPct}%** · horizon ${a.brief.horizon}`,
    `- Factors: ${FACTOR_KEYS.map((k) => `${FACTOR_LABELS[k]} ${a.factors[k]}`).join(' · ')}`,
  )
  if (a.flags.some((f) => f.severity !== 'info')) {
    lines.push(`- Flags: ${a.flags.filter((f) => f.severity !== 'info').map((f) => `\`${f.code}\``).join(', ')}`)
  }
  if (a.brief.triggers.length) {
    lines.push('- Triggers:', ...a.brief.triggers.map((t) => `  - ${t}`))
  }
  if (a.brief.invalidations.length) {
    lines.push('- Invalidation:', ...a.brief.invalidations.map((t) => `  - ${t}`))
  }
  lines.push('', '<details><summary>Reasoning trace</summary>', '')
  a.trace.forEach((s, i) => lines.push(`${i + 1}. **${s.stage}** · ${s.title} — ${s.detail}`))
  lines.push('', '</details>', '')
  return lines
}

export function toMarkdown(report: AgentReport): string {
  const { dataset, telemetry, cohort, brief } = report
  const L: string[] = []

  L.push(`# CoinPulseAgent brief — ${mdEscape(dataset.label)}`, '')
  L.push(`> **${mdEscape(brief.headline)}**`, '')
  L.push('| Field | Value |', '| --- | --- |')
  L.push(`| Dataset | ${mdEscape(dataset.label)} (\`${dataset.id}\`) |`)
  L.push(`| As of | ${dataset.asOf} |`)
  L.push(`| Market data | ${mdEscape(describeSource('CoinGecko', report.source.market))} |`)
  L.push(
    `| Solana | ${telemetry.cluster} · ${telemetry.endpoint} · ${describeSource('Solana RPC', report.source.chain)} · slot ${fmtInt(telemetry.slot)} · ${telemetry.slotTimeMs} ms/slot · ${fmtInt(telemetry.nonVoteTps)} non-vote TPS · chain score ${telemetry.chainScore}/100 |`,
  )
  L.push(`| Market tone | ${cohort.tone} |`)
  L.push(`| Dataset digest | \`${dataset.digest}\` |`)
  L.push(`| Agent | ${report.agent.name} v${report.agent.version} (${report.agent.engine}) |`, '')

  L.push('## Summary', '', brief.summary, '')
  L.push('## Key actions', '', ...brief.keyActions.map((a) => `- ${a}`), '')
  L.push('## Risks', '', ...brief.risks.map((r) => `- ${r}`), '')

  L.push('## Ranked assessments', '')
  L.push('| # | Token | Action | Risk-adj | Signal | Risk | Conf | Liq/FDV | Vol z | Regime | 24h |')
  L.push('| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |')
  for (const a of report.assessments) {
    L.push(
      `| ${a.rank} | **${mdEscape(a.symbol)}** ${mdEscape(a.name)} | ${a.action} | ${a.riskAdjustedScore} | ${a.signalScore} | ${a.riskScore} | ${Math.round(a.confidence * 100)}% | ${fmtRatioPct(a.metrics.liqToFdv)} | ${fmtZ(a.metrics.volumeZ)} | ${a.volatility.regime} | ${fmtPct(a.change24hPct, 1, true)} |`,
    )
  }
  L.push('')

  L.push('## Token briefs', '')
  for (const a of report.assessments) L.push(...tokenSection(a))

  L.push('## Market snapshot', '')
  L.push('| Token | Price | Mkt cap | FDV | 24h volume | Liquidity | Vol multiple | Mint authority |')
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
  for (const a of report.assessments) {
    const mint = a.mint ? (a.mint.mintAuthority ? 'ACTIVE' : 'revoked') : 'n/a'
    L.push(
      `| ${mdEscape(a.symbol)} | ${fmtPrice(a.priceUsd)} | ${fmtUsd(a.marketCapUsd)} | ${fmtUsd(a.fdvUsd)} | ${fmtUsd(a.volume24hUsd)} | ${fmtUsd(a.liquidityUsd)} (${a.liquiditySource === 'pool-reserves' ? 'pools' : 'proxy'}) | ${fmtMultiple(a.metrics.volumeMultiple)} | ${mint} |`,
    )
  }
  L.push('')

  L.push('## Methodology', '')
  L.push(
    'Six factors are scored 0-100 (higher = more favourable) and blended with fixed weights; risk is a separate weighted composite; ' +
      'the action ladder is deterministic — identical input always yields an identical report.',
    '',
  )
  L.push('| Factor | Signal weight |', '| --- | ---: |')
  for (const k of FACTOR_KEYS) L.push(`| ${FACTOR_LABELS[k]} | ${report.methodology.signalWeights[k]} |`)
  L.push('', '| Threshold | Value |', '| --- | ---: |')
  for (const [k, v] of Object.entries(report.methodology.thresholds)) L.push(`| ${k} | ${v} |`)
  L.push('')

  L.push('---', '', attributionLine(report), '', `_${report.disclaimer}_`, '')

  return L.join('\n').replace(/\n{3,}/g, '\n\n')
}
