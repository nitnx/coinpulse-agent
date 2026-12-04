import type { KeyboardEvent, ReactNode } from 'react'
import { fmtMultiple, fmtPct, fmtRatioPct, fmtZ } from '../engine/format'
import type { AgentReport, TokenAssessment } from '../engine/types'
import { ActionPill, Panel, riskColor, scoreColor, TokenGlyph } from './ui'

const SEVERITY_COLOR = { critical: '#ff5c7a', caution: '#ffb547' } as const

function Bar({ value, color }: { value: number; color: string }): ReactNode {
  return (
    <span className="bar">
      <span className="bar__track" aria-hidden="true">
        <span className="bar__fill" style={{ width: `${Math.max(2, Math.min(100, value))}%`, ['--c' as string]: color }} />
      </span>
      <span className="num" style={{ minWidth: 34, textAlign: 'right' }}>
        {value.toFixed(1)}
      </span>
    </span>
  )
}

function FlagDots({ a }: { a: TokenAssessment }): ReactNode {
  const flags = a.flags.filter((f) => f.severity !== 'info')
  if (flags.length === 0) return null
  return (
    <span className="flagdots" title={flags.map((f) => f.label).join(' · ')} aria-label={`${flags.length} risk flags: ${flags.map((f) => f.label).join(', ')}`}>
      {flags.slice(0, 5).map((f) => (
        <i key={f.code} style={{ ['--c' as string]: SEVERITY_COLOR[f.severity as 'critical' | 'caution'] }} />
      ))}
    </span>
  )
}

export function Leaderboard({ report, selectedId, onSelect }: { report: AgentReport; selectedId: string; onSelect: (id: string) => void }): ReactNode {
  const onKey = (e: KeyboardEvent, id: string): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect(id)
    }
  }
  return (
    <Panel
      eyebrow="Ranked output"
      title="Risk-adjusted leaderboard"
      sub="Signal × (1 − 0.6 × risk). Click a row to load its radar, brief and reasoning trace."
      bodyClassName="tablewrap"
    >
      <table className="board">
        <caption className="sr-only">Tokens ranked by risk-adjusted score</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Token</th>
            <th scope="col">Action</th>
            <th scope="col">Risk-adj</th>
            <th scope="col" className="r">Risk</th>
            <th scope="col" className="r">Liq/FDV</th>
            <th scope="col" className="r">Vol z</th>
            <th scope="col">Regime</th>
            <th scope="col" className="r">24h</th>
            <th scope="col" className="r">Conf</th>
          </tr>
        </thead>
        <tbody>
          {report.assessments.map((a) => (
            <tr key={a.id} className="row" aria-selected={a.id === selectedId} onClick={() => onSelect(a.id)}>
              <td className="num">{a.rank}</td>
              <td>
                <button type="button" className="rowbtn" onClick={(e) => { e.stopPropagation(); onSelect(a.id) }} onKeyDown={(e) => onKey(e, a.id)} aria-label={`Select ${a.name}`}>
                  <TokenGlyph symbol={a.symbol} imageUrl={a.imageUrl} size={28} />
                  <span>
                    <b>
                      {a.symbol}
                      <FlagDots a={a} />
                    </b>
                    <small>{a.name}</small>
                  </span>
                </button>
              </td>
              <td>
                <ActionPill action={a.action} />
              </td>
              <td>
                <Bar value={a.riskAdjustedScore} color={scoreColor(a.riskAdjustedScore)} />
              </td>
              <td className="r num" style={{ color: riskColor(a.riskScore) }}>
                {a.riskScore.toFixed(1)}
              </td>
              <td className="r num">{fmtRatioPct(a.metrics.liqToFdv)}</td>
              <td className={`r num ${a.anomaly.direction === 'spike' ? 'pos' : a.anomaly.direction === 'dry-up' ? 'neg' : ''}`} title={`${fmtMultiple(a.metrics.volumeMultiple)} baseline · ${a.anomaly.method}`}>
                {fmtZ(a.metrics.volumeZ)}
              </td>
              <td className="dim">{a.volatility.regime}</td>
              <td className={`r num ${(a.change24hPct ?? 0) >= 0 ? 'pos' : 'neg'}`}>{fmtPct(a.change24hPct, 1, true)}</td>
              <td className="r num dim">{Math.round(a.confidence * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  )
}
