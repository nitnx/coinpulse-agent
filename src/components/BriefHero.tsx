import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ACTIONS } from '../engine/agent'
import { exportFilename, MIME, toJson, toMarkdown } from '../engine/exporters'
import { fmtInt } from '../engine/format'
import type { AgentReport } from '../engine/types'
import { copyText, downloadText } from '../lib/download'
import { ACTION_COLOR, ActionPill, Icon, scoreColor } from './ui'

const TONE_LABEL: Record<string, string> = {
  'risk-on': 'Risk-on',
  balanced: 'Balanced',
  'risk-off': 'Risk-off',
  overheated: 'Overheated',
}
const TONE_COLOR: Record<string, string> = {
  'risk-on': '#14f195',
  balanced: '#5ab0ff',
  'risk-off': '#ffb547',
  overheated: '#ff5c7a',
}

/** Renders a token headline with its ticker emphasised, e.g. "Stay out of **WLRS**". */
function Headline({ text, symbol }: { text: string; symbol: string }): ReactNode {
  const at = text.indexOf(symbol)
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <b>{symbol}</b>
      {text.slice(at + symbol.length)}
    </>
  )
}

export function BriefHero({ report }: { report: AgentReport }): ReactNode {
  const { brief, cohort, telemetry, dataset } = report
  const [status, setStatus] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])
  const flash = (msg: string): void => {
    setStatus(msg)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus(''), 4200)
  }

  const exportAs = (format: 'json' | 'md'): void => {
    const name = exportFilename(report, format)
    downloadText(name, format === 'json' ? toJson(report) : toMarkdown(report), MIME[format])
    flash(`Saved ${name}`)
  }
  const copy = async (): Promise<void> => {
    flash((await copyText(toMarkdown(report))) ? 'Markdown brief copied to clipboard' : 'Clipboard unavailable — use Export Markdown')
  }

  const toneColor = TONE_COLOR[cohort.tone] ?? '#5ab0ff'
  const actionable = ACTIONS.filter((a) => cohort.actionCounts[a] > 0)

  return (
    <section className="panel hero" aria-labelledby="brief-title">
      <div className="hero__main">
        <p className="eyebrow">
          Agent brief · {dataset.label} · as of {dataset.asOf.slice(0, 10)} · digest <span className="num">{dataset.digest}</span>
        </p>
        <h2 className="hero__title" id="brief-title">
          {brief.headline}
        </h2>
        <p className="hero__summary">{brief.summary}</p>

        <ul className="actions" aria-label="Key actions">
          {report.assessments
            .filter((a) => a.action !== 'NEUTRAL')
            .slice(0, 5)
            .map((a) => (
              <li key={a.id}>
                <ActionPill action={a.action} />
                <span>
                  <Headline text={a.brief.headline} symbol={a.symbol} />
                  <span className="dim num">
                    {' '}
                    · {a.brief.sizePctOfSleeve > 0 ? `≤${a.brief.sizePctOfSleeve}% sleeve · ` : ''}stop −{a.brief.stopPct}% · RA {a.riskAdjustedScore}
                  </span>
                </span>
              </li>
            ))}
        </ul>

        <div className="hero__export">
          <button type="button" className="btn btn--primary" onClick={() => exportAs('json')}>
            <Icon name="download" size={16} /> Export JSON
          </button>
          <button type="button" className="btn btn--primary" onClick={() => exportAs('md')}>
            <Icon name="download" size={16} /> Export Markdown
          </button>
          <button type="button" className="btn" onClick={() => void copy()}>
            <Icon name="copy" size={16} /> Copy brief
          </button>
          <span className="hero__status" role="status" aria-live="polite">
            {status ? (
              <>
                <Icon name="check" size={14} /> {status}
              </>
            ) : null}
          </span>
        </div>
      </div>

      <aside className="hero__side" aria-label="Cohort key metrics">
        <div className="kpi">
          <span className="kpi__label">Chain score</span>
          <span className="kpi__value num" style={{ color: scoreColor(telemetry.chainScore) }}>
            {telemetry.chainScore}
            <small>/100</small>
          </span>
          <span className="kpi__note">
            {telemetry.slotTimeMs} ms/slot · {fmtInt(telemetry.nonVoteTps)} TPS
          </span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Market tone</span>
          <span className="kpi__value" style={{ color: toneColor, fontSize: 21 }}>
            {TONE_LABEL[cohort.tone]}
          </span>
          <span className="kpi__note">median 24h {cohort.medianChange24hPct > 0 ? '+' : ''}{cohort.medianChange24hPct}%</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Volume spikes</span>
          <span className="kpi__value num">
            {cohort.spikeCount}
            <small>/ {cohort.tokenCount}</small>
          </span>
          <span className="kpi__note">median z {cohort.medianVolumeZ > 0 ? '+' : ''}{cohort.medianVolumeZ}σ</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Turbulent</span>
          <span className="kpi__value num">
            {cohort.regimeCounts.turbulent}
            <small>regimes</small>
          </span>
          <span className="kpi__note">{cohort.regimeCounts.expanding} expanding</span>
        </div>
        <div className="kpi kpi--wide">
          <span className="kpi__label">Action mix</span>
          <div className="mix" role="img" aria-label={actionable.map((a) => `${cohort.actionCounts[a]} ${a}`).join(', ')}>
            {actionable.map((a) => (
              <i key={a} title={`${a}: ${cohort.actionCounts[a]}`} style={{ flex: cohort.actionCounts[a], ['--c' as string]: ACTION_COLOR[a] }} />
            ))}
          </div>
          <span className="kpi__note">{actionable.map((a) => `${cohort.actionCounts[a]} ${a.toLowerCase()}`).join(' · ')}</span>
        </div>
      </aside>
    </section>
  )
}
