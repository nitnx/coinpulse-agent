import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { SCORING } from '../engine/agent'
import { fmtRatioPct, fmtUsd, fmtZ } from '../engine/format'
import type { ActionKind, AgentReport, TokenAssessment } from '../engine/types'
import { bubbleRadius, linearScale, logScale, placeLabels, zoneOf } from '../lib/chartMath'
import { ACTION_COLOR, Panel } from './ui'

const W = 680
const H = 448
const M = { l: 60, r: 22, t: 22, b: 60 }
const PW = W - M.l - M.r
const PH = H - M.t - M.b
const X_DOMAIN: [number, number] = [0.0003, 0.16]
const Y_DOMAIN: [number, number] = [-4.5, 9.5]
const X_TICKS: [number, string][] = [
  [0.0005, '0.05%'],
  [0.001, '0.1%'],
  [0.005, '0.5%'],
  [0.01, '1%'],
  [0.05, '5%'],
  [0.1, '10%'],
]
const Y_TICKS = [-4, -2, 0, 2, 4, 6, 8]
const TIP_W = 172
const TIP_H = 84

const xs = logScale(X_DOMAIN, [0, PW])
const ys = linearScale(Y_DOMAIN, [PH, 0])

interface Bubble {
  a: TokenAssessment
  x: number
  y: number
  r: number
}

interface ScatterProps {
  report: AgentReport
  selectedId: string
  onSelect: (id: string) => void
}

export function ScatterChart({ report, selectedId, onSelect }: ScatterProps): ReactNode {
  const [hover, setHover] = useState<string | null>(null)

  const { bubbles, labels } = useMemo(() => {
    const maxCap = Math.max(...report.assessments.map((a) => a.marketCapUsd), 1)
    const list: Bubble[] = report.assessments.map((a) => ({
      a,
      x: xs(a.metrics.liqToFdv),
      y: ys(a.metrics.volumeZ),
      r: bubbleRadius(a.marketCapUsd, maxCap),
    }))
    const placed = placeLabels(
      list.map((b) => ({ id: b.a.id, x: b.x, y: b.y, r: b.r, w: b.a.symbol.length * 6.8 + 4, h: 13 })),
      { x: 0, y: 0, w: PW, h: PH },
    )
    return { bubbles: [...list].sort((p, q) => q.r - p.r), labels: placed }
  }, [report.assessments])

  const thinX = xs(SCORING.liquidity.thinRatio)
  const healthyX = xs(SCORING.liquidity.healthyRatio)
  const spikeY = ys(SCORING.anomaly.spikeZ)
  const dormantY = ys(SCORING.anomaly.dryUpZ)

  const tipTarget = bubbles.find((b) => b.a.id === hover)
  const onKey = (e: KeyboardEvent, id: string): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect(id)
    }
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        style={{ minWidth: 500 }}
        role="group"
        aria-label="Volume–liquidity scatter chart. Each bubble is a token; use Tab to move between tokens and Enter to select."
      >
        <g transform={`translate(${M.l},${M.t})`}>
          {/* zones */}
          <rect x={0} y={0} width={thinX} height={spikeY} fill="#ff5c7a" opacity={0.085} />
          <rect x={healthyX} y={0} width={PW - healthyX} height={ys(1.5)} fill="#14f195" opacity={0.065} />
          <rect x={0} y={dormantY} width={PW} height={PH - dormantY} fill="#5ab0ff" opacity={0.05} />
          <text className="scatter__zone" x={10} y={17} style={{ fill: '#ff8fa5' }}>
            THIN-BOOK TRAP
          </text>
          <text className="scatter__zone" x={PW - 10} y={17} textAnchor="end" style={{ fill: '#5df5b4' }}>
            DEPTH-BACKED SPIKE
          </text>
          <text className="scatter__zone" x={10} y={PH - 9} style={{ fill: '#8cc4ff' }}>
            DORMANT
          </text>

          {/* grid */}
          {X_TICKS.map(([v, label]) => (
            <g key={label}>
              <line className="scatter__grid" x1={xs(v)} x2={xs(v)} y1={0} y2={PH} />
              <text className="scatter__tick" x={xs(v)} y={PH + 18} textAnchor="middle">
                {label}
              </text>
            </g>
          ))}
          {Y_TICKS.map((v) => (
            <g key={v}>
              <line className="scatter__grid" x1={0} x2={PW} y1={ys(v)} y2={ys(v)} />
              <text className="scatter__tick" x={-10} y={ys(v) + 3.5} textAnchor="end">
                {v > 0 ? `+${v}` : v}σ
              </text>
            </g>
          ))}

          {/* thresholds */}
          <line x1={0} x2={PW} y1={spikeY} y2={spikeY} stroke="#ffb547" strokeDasharray="5 5" opacity={0.7} />
          <text className="scatter__tick" x={6} y={spikeY + 13} style={{ fill: '#ffb547' }}>
            spike z = +{SCORING.anomaly.spikeZ}σ
          </text>
          <line x1={thinX} x2={thinX} y1={0} y2={PH} stroke="#ff5c7a" strokeDasharray="5 5" opacity={0.55} />
          <text className="scatter__tick" x={thinX + 6} y={14} style={{ fill: '#ff8fa5' }}>
            thin book &lt; 0.5%
          </text>

          <line className="scatter__axis" x1={0} x2={PW} y1={PH} y2={PH} />
          <line className="scatter__axis" x1={0} x2={0} y1={0} y2={PH} />
          <text className="scatter__title" x={PW / 2} y={PH + 44} textAnchor="middle">
            LIQUIDITY ÷ FDV  (log scale, deeper →)
          </text>
          <text className="scatter__title" transform={`translate(${-44},${PH / 2}) rotate(-90)`} textAnchor="middle">
            24H VOLUME Z-SCORE  (spike ↑)
          </text>

          {/* bubbles */}
          {bubbles.map(({ a, x, y, r }) => {
            const color = ACTION_COLOR[a.action]
            const selected = a.id === selectedId
            const label = labels.get(a.id)
            return (
              <g
                key={a.id}
                className="bubble"
                tabIndex={0}
                role="button"
                aria-pressed={selected}
                aria-label={`${a.symbol}: ${a.action}, liquidity to FDV ${fmtRatioPct(a.metrics.liqToFdv)}, volume z-score ${fmtZ(a.metrics.volumeZ)}`}
                onClick={() => onSelect(a.id)}
                onKeyDown={(e) => onKey(e, a.id)}
                onMouseEnter={() => setHover(a.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(a.id)}
                onBlur={() => setHover(null)}
              >
                {selected ? <circle cx={x} cy={y} r={r + 7} fill="none" stroke="#fff" strokeOpacity={0.55} strokeWidth={1.4} strokeDasharray="3 3" /> : null}
                <circle className="fill" cx={x} cy={y} r={r} fill={color} fillOpacity={selected ? 0.5 : 0.3} stroke={color} strokeWidth={selected ? 2.4 : 1.6} />
                <circle className="focus" cx={x} cy={y} r={r + 4} />
                {label ? (
                  <text x={label.x} y={label.y} textAnchor={label.anchor} dominantBaseline="central">
                    {a.symbol}
                  </text>
                ) : null}
              </g>
            )
          })}

          {/* tooltip */}
          {tipTarget ? (
            <Tooltip b={tipTarget} />
          ) : null}
        </g>
      </svg>
    </div>
  )
}

function Tooltip({ b }: { b: Bubble }): ReactNode {
  const { a, x, y, r } = b
  const flip = x + r + 12 + TIP_W > PW
  const tx = flip ? x - r - 12 - TIP_W : x + r + 12
  const ty = Math.min(Math.max(y - TIP_H / 2, 2), PH - TIP_H - 2)
  const zone = zoneOf(a.metrics.liqToFdv, a.metrics.volumeZ)
  const zoneLabel = { trap: 'Thin-book trap zone', depth: 'Depth-backed spike', dormant: 'Dormant', open: 'Open field' }[zone]
  return (
    <g className="tip" transform={`translate(${tx},${ty})`} pointerEvents="none">
      <rect width={TIP_W} height={TIP_H} />
      <text className="t" x={12} y={20}>
        {a.symbol} <tspan style={{ fill: ACTION_COLOR[a.action], fontSize: 10 }}>{a.action}</tspan>
      </text>
      <text x={12} y={38}>
        Liq/FDV {fmtRatioPct(a.metrics.liqToFdv)} · z {fmtZ(a.metrics.volumeZ)}
      </text>
      <text x={12} y={54}>
        MCap {fmtUsd(a.marketCapUsd)} · risk {a.riskScore}
      </text>
      <text x={12} y={70} style={{ fill: '#8f8daa' }}>
        {zoneLabel}
      </text>
    </g>
  )
}

const LEGEND: ActionKind[] = ['ACCUMULATE', 'WATCHLIST', 'NEUTRAL', 'REDUCE', 'AVOID']

export function ScatterPanel({ report, selected, onSelect }: { report: AgentReport; selected: TokenAssessment; onSelect: (id: string) => void }): ReactNode {
  return (
    <Panel
      eyebrow="Anomaly map"
      title="Volume–Liquidity Scatter"
      sub="Where volume is surging relative to depth. Spikes on thin books (top-left) are traps; spikes backed by depth (top-right) are the setups the agent hunts."
    >
      <p className="scatter__hint">Swipe the chart sideways to see the full range →</p>
      <ScatterChart report={report} selectedId={selected.id} onSelect={onSelect} />
      <div className="legend" style={{ marginTop: 6 }}>
        {LEGEND.map((a) => (
          <span key={a}>
            <i className="dotc" style={{ ['--c' as string]: ACTION_COLOR[a] }} /> {a.toLowerCase()}
          </span>
        ))}
        <span className="dim">bubble area ∝ market cap</span>
      </div>
      <div className="zones">
        <div className="zone" style={{ ['--c' as string]: '#ff8fa5' }}>
          <b>THIN-BOOK TRAP</b>
          Volume spikes but depth is under 0.5% of FDV — price impact is brutal on the way in and worse on the way out.
        </div>
        <div className="zone" style={{ ['--c' as string]: '#5df5b4' }}>
          <b>DEPTH-BACKED SPIKE</b>
          Volume expansion that liquidity can absorb. The only zone the agent will build positions from.
        </div>
        <div className="zone" style={{ ['--c' as string]: '#8cc4ff' }}>
          <b>DORMANT</b>
          Volume well below its own baseline. On a thin book this is an exit problem, not an opportunity.
        </div>
      </div>
    </Panel>
  )
}
