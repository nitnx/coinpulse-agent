import type { CSSProperties, ReactNode } from 'react'
import type { TokenAssessment } from '../engine/types'
import { Panel } from './ui'

export function TraceTimeline({ a }: { a: TokenAssessment }): ReactNode {
  return (
    <Panel
      eyebrow="Agent reasoning"
      title={`Reasoning trace · ${a.symbol}`}
      sub="Every step the deterministic agent took — observe, measure, detect, weigh, decide — with the evidence behind it."
    >
      {/* keyed by token so the staggered reveal replays when the selection changes */}
      <ol className="trace" key={a.id} aria-label={`Reasoning trace for ${a.name}`}>
        {a.trace.map((s, i) => (
          <li key={s.id} className={`step step--${s.tone}`} style={{ ['--i' as string]: i } as CSSProperties}>
            <span className="step__node" aria-hidden="true">
              {i + 1}
            </span>
            <div className="step__top">
              <span className="step__stage">{s.stage}</span>
              <h3 className="step__title">{s.title}</h3>
            </div>
            <p className="step__detail">{s.detail}</p>
            <div className="step__chips">
              {s.chips.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  )
}
