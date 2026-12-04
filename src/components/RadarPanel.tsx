import { useId, type CSSProperties, type ReactNode } from 'react'
import { FACTOR_KEYS, FACTOR_LABELS, FACTOR_SHORT } from '../engine/agent'
import type { AgentReport, FactorKey, TokenAssessment } from '../engine/types'
import { useTween } from '../hooks/useTween'
import { pointsAttr, polar, radarAngle, radarPoint } from '../lib/chartMath'
import { ACTION_COLOR, ActionPill, Panel, riskColor, scoreColor, TokenGlyph } from './ui'

const W = 460
const H = 412
const CX = 230
const CY = 206
const R = 130
const N = FACTOR_KEYS.length
const RINGS = [25, 50, 75, 100]

interface RadarChartProps {
  assessment: TokenAssessment
  cohort: Record<FactorKey, number>
}

export function RadarChart({ assessment, cohort }: RadarChartProps): ReactNode {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const values = useTween(FACTOR_KEYS.map((k) => assessment.factors[k]))
  const shape = FACTOR_KEYS.map((_, i) => radarPoint(CX, CY, R, i, N, values[i] ?? 0))
  const median = FACTOR_KEYS.map((k, i) => radarPoint(CX, CY, R, i, N, cohort[k] ?? 0, ))

  const summary = FACTOR_KEYS.map((k) => `${FACTOR_LABELS[k]} ${assessment.factors[k]}`).join(', ')

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${uid}t ${uid}d`}>
      <title id={`${uid}t`}>{`Long-tail signal radar for ${assessment.symbol}`}</title>
      <desc id={`${uid}d`}>{`Six factor scores out of 100 — ${summary}. Dashed outline is the cohort median.`}</desc>
      <defs>
        <linearGradient id={`${uid}f`} gradientUnits="userSpaceOnUse" x1={CX - R} y1={CY - R} x2={CX + R} y2={CY + R}>
          <stop offset="0" stopColor="#9945ff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#14f195" stopOpacity="0.32" />
        </linearGradient>
        <linearGradient id={`${uid}s`} gradientUnits="userSpaceOnUse" x1={CX - R} y1={CY - R} x2={CX + R} y2={CY + R}>
          <stop offset="0" stopColor="#b27bff" />
          <stop offset="1" stopColor="#14f195" />
        </linearGradient>
        <filter id={`${uid}g`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="5" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {RINGS.map((v) => (
        <polygon
          key={v}
          className={`radar__ring ${v === 100 ? 'radar__ring--outer' : ''}`}
          points={pointsAttr(FACTOR_KEYS.map((_, i) => radarPoint(CX, CY, R, i, N, v)))}
        />
      ))}
      {FACTOR_KEYS.map((k, i) => {
        const p = radarPoint(CX, CY, R, i, N, 100)
        return <line key={k} className="radar__spoke" x1={CX} y1={CY} x2={p.x} y2={p.y} />
      })}
      {[25, 50, 75].map((v) => (
        <text key={v} className="radar__tick" x={CX + 5} y={CY - (R * v) / 100 + 3}>
          {v}
        </text>
      ))}

      <polygon className="radar__cohort" points={pointsAttr(median)} />
      <polygon
        className="radar__shape"
        points={pointsAttr(shape)}
        fill={`url(#${uid}f)`}
        stroke={`url(#${uid}s)`}
        filter={`url(#${uid}g)`}
      />

      {FACTOR_KEYS.map((k, i) => {
        const p = shape[i]
        const v = assessment.factors[k]
        if (!p) return null
        return (
          <circle key={k} cx={p.x} cy={p.y} r={4.6} fill="#0b0b14" stroke={scoreColor(v)} strokeWidth={2.2}>
            <title>{`${FACTOR_LABELS[k]}: ${v}/100 (cohort median ${cohort[k]})`}</title>
          </circle>
        )
      })}

      {FACTOR_KEYS.map((k, i) => {
        const a = radarAngle(i, N)
        const p = polar(CX, CY, R + 26, a)
        const s = Math.sin(a)
        const c = Math.cos(a)
        const anchor = s > 0.3 ? 'start' : s < -0.3 ? 'end' : 'middle'
        const dy = c > 0.9 ? -16 : c < -0.9 ? 8 : -5
        const v = assessment.factors[k]
        return (
          <g key={k}>
            <text className="radar__axis" x={p.x} y={p.y + dy} textAnchor={anchor}>
              {FACTOR_SHORT[k]}
            </text>
            <text className="radar__val" x={p.x} y={p.y + dy + 17} textAnchor={anchor} style={{ fill: scoreColor(v) }}>
              {v.toFixed(0)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

interface PanelProps {
  report: AgentReport
  selected: TokenAssessment
  onSelect: (id: string) => void
}

export function RadarPanel({ report, selected, onSelect }: PanelProps): ReactNode {
  return (
    <Panel
      eyebrow="Factor radar"
      title="Long-Tail Signal Radar"
      sub="Six 0–100 factor scores for the selected token. Outward = more favourable; the dashed outline is the cohort median."
      aside={<ActionPill action={selected.action} />}
      bodyClassName="panel__body panel__body--flush"
    >
      <div className="picker" role="group" aria-label="Select token">
        {report.assessments.map((a) => (
          <button
            key={a.id}
            type="button"
            className="tok"
            aria-pressed={a.id === selected.id}
            style={{ ['--c' as string]: ACTION_COLOR[a.action] } as CSSProperties}
            onClick={() => onSelect(a.id)}
          >
            <TokenGlyph symbol={a.symbol} imageUrl={a.imageUrl} />
            {a.symbol}
          </button>
        ))}
      </div>
      <div className="panel__body">
        <RadarChart assessment={selected} cohort={report.cohort.medianFactors} />
        <div className="legend" style={{ marginTop: 4 }}>
          <span>
            <i style={{ ['--c' as string]: '#b27bff' }} /> {selected.symbol}
          </span>
          <span>
            <i className="dashed" style={{ ['--c' as string]: 'rgba(255,255,255,.55)' }} /> Cohort median
          </span>
          <span>
            <i className="dotc" style={{ ['--c' as string]: '#14f195' }} /> ≥ 60
          </span>
          <span>
            <i className="dotc" style={{ ['--c' as string]: '#ffb547' }} /> 40–60
          </span>
          <span>
            <i className="dotc" style={{ ['--c' as string]: '#ff5c7a' }} /> &lt; 40
          </span>
        </div>
        <div className="stats3">
          <div className="stat">
            <span>Signal</span>
            <b className="num">{selected.signalScore}</b>
          </div>
          <div className="stat">
            <span>Risk</span>
            <b className="num" style={{ color: riskColor(selected.riskScore) }}>
              {selected.riskScore}
            </b>
          </div>
          <div className="stat">
            <span>Risk-adjusted</span>
            <b className="num" style={{ color: scoreColor(selected.riskAdjustedScore) }}>
              {selected.riskAdjustedScore}
            </b>
          </div>
          <div className="stat">
            <span>Confidence</span>
            <b className="num">{Math.round(selected.confidence * 100)}%</b>
          </div>
        </div>
      </div>
    </Panel>
  )
}
