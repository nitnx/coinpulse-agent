import type { ReactNode } from 'react'
import { ActionCard } from './components/ActionCard'
import { BriefHero } from './components/BriefHero'
import { ControlDeck } from './components/ControlDeck'
import { Footer } from './components/Footer'
import { Header } from './components/Header'
import { Leaderboard } from './components/Leaderboard'
import { RadarPanel } from './components/RadarPanel'
import { ScatterPanel } from './components/ScatterPanel'
import { TelemetryPanel } from './components/TelemetryPanel'
import { TraceTimeline } from './components/TraceTimeline'
import { useAgentSession } from './hooks/useAgentSession'

export default function App(): ReactNode {
  const s = useAgentSession()
  const { report, selected } = s

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header report={report} loading={s.loading} />

      <main id="main" className={`shell ${s.loading ? 'is-loading' : ''}`} aria-busy={s.loading}>
        <h1 className="sr-only">CoinPulseAgent — autonomous Solana long-tail token and liquidity anomaly agent</h1>

        <ControlDeck s={s} />
        <BriefHero report={report} />

        {selected ? (
          <>
            <div className="grid grid--radar">
              <RadarPanel report={report} selected={selected} onSelect={s.select} />
              <ScatterPanel report={report} selected={selected} onSelect={s.select} />
            </div>

            <div className="grid grid--main">
              <div className="stack">
                <Leaderboard report={report} selectedId={selected.id} onSelect={s.select} />
                <TraceTimeline a={selected} />
              </div>
              <div className="stack">
                <ActionCard a={selected} />
                <TelemetryPanel t={report.telemetry} />
              </div>
            </div>
          </>
        ) : (
          <p className="notice" role="status" style={{ marginTop: 20 }}>
            No usable tokens in this dataset.
          </p>
        )}
      </main>

      <Footer report={report} />
    </>
  )
}
