import type { ReactNode } from 'react'
import { PRESETS, type PresetId } from '../engine/presets'
import type { AgentSession } from '../hooks/useAgentSession'
import type { SourceStatus } from '../engine/types'
import { Icon, type IconName } from './ui'

const GLYPH: Record<string, IconName> = { depin: 'depin', lst: 'lst', meme: 'meme' }

function SourcePill({ name, status }: { name: string; status: SourceStatus }): ReactNode {
  const label = status.origin === 'live' ? 'LIVE' : status.origin === 'fallback' ? 'FALLBACK' : 'SNAPSHOT'
  return (
    <span className={`src src--${status.origin}`}>
      {name}
      <b>{label}</b>
      {status.origin === 'live' && status.latencyMs !== undefined ? <span className="num dim">{status.latencyMs} ms</span> : null}
    </span>
  )
}

export function ControlDeck({ s }: { s: AgentSession }): ReactNode {
  const { report, preset } = s
  const { market, chain } = report.source
  const fallbacks = [market, chain].filter((x) => x.origin === 'fallback')

  return (
    <section className="deck" aria-label="Scenario controls">
      <div className="deck__row">
        <div className="presets" role="radiogroup" aria-label="Scenario preset">
          {PRESETS.map((p) => (
            <label key={p.id} className={`preset ${p.id === s.presetId ? 'is-active' : ''}`}>
              <input type="radio" name="preset" value={p.id} checked={p.id === s.presetId} onChange={() => s.setPresetId(p.id as PresetId)} />
              <span className="preset__icon">
                <Icon name={GLYPH[p.glyph] ?? 'bolt'} size={21} />
              </span>
              <span className="preset__name">{p.label}</span>
              <span className="preset__tag">{p.tagline}</span>
            </label>
          ))}
        </div>

        <div className="livebox">
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={s.live}
              onChange={(e) => s.setLive(e.target.checked)}
              aria-describedby="live-desc"
            />
            <span className="switch__track" aria-hidden="true" />
            <span className="switch__label">
              <strong>Live data</strong>
              <small id="live-desc">CoinGecko API + Solana RPC</small>
            </span>
          </label>
          <button type="button" className="btn" onClick={s.refresh} disabled={!s.live || s.loading} aria-label="Refresh live data">
            {s.loading ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" size={15} />}
            Refresh
          </button>
        </div>
      </div>

      <div className="prov" aria-live="polite">
        <SourcePill name="Market" status={market} />
        <SourcePill name="Solana" status={chain} />
        {s.loading ? (
          <span className="src src--live" style={{ ['--c' as string]: '#19d3ff' }}>
            <span className="spinner" aria-hidden="true" />
            Fetching CoinGecko + Solana RPC — snapshot shown meanwhile
          </span>
        ) : null}
        {market.origin !== 'live' ? <span style={{ flexBasis: '100%', fontSize: 12 }}>{preset.disclosure}</span> : null}
      </div>

      {fallbacks.length > 0 ? (
        <div className="notice notice--warn" role="status">
          <Icon name="bolt" size={16} />
          <div>
            <strong>Live request degraded — deterministic snapshot in use.</strong>{' '}
            {fallbacks.map((f, i) => (
              <span key={i}>
                {f.reason}
                {i < fallbacks.length - 1 ? ' · ' : '.'}
              </span>
            ))}{' '}
            Results below remain fully valid for the snapshot dataset.
          </div>
        </div>
      ) : null}
    </section>
  )
}
