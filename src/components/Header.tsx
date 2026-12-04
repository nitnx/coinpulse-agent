import type { ReactNode } from 'react'
import { COINGECKO_ATTRIBUTION } from '../engine/coingecko'
import { fmtInt } from '../engine/format'
import type { AgentReport } from '../engine/types'
import { Icon, LogoMark } from './ui'

export function AttributionBadge({ live }: { live: boolean }): ReactNode {
  return (
    <a
      className="cg-badge"
      href={COINGECKO_ATTRIBUTION.url}
      target="_blank"
      rel="noopener noreferrer"
      title={
        live
          ? 'Market data in this view is served by the CoinGecko API.'
          : 'Showing an offline synthetic snapshot. Enable Live data to use the CoinGecko API.'
      }
    >
      <span className="cg-badge__icon">
        <Icon name="gecko" size={15} />
      </span>
      <span>
        <span className="long">Powered by </span>
        <strong>CoinGecko API</strong>
      </span>
      <em className={live ? 'is-live' : ''}>{live ? 'LIVE' : 'SNAPSHOT'}</em>
    </a>
  )
}

export function Header({ report, loading }: { report: AgentReport; loading: boolean }): ReactNode {
  const t = report.telemetry
  const marketLive = report.source.market.origin === 'live'
  const chainColor = t.origin === 'live' ? '#14f195' : t.origin === 'fallback' ? '#ffb547' : '#5ab0ff'
  return (
    <header className="topbar">
      <div className="shell topbar__inner">
        <div className="brand">
          <LogoMark />
          <div style={{ minWidth: 0 }}>
            <p className="brand__name">
              CoinPulse<b>Agent</b>
            </p>
            <span className="brand__sub">Autonomous Solana long-tail liquidity &amp; anomaly agent</span>
          </div>
        </div>
        <div className="topbar__right">
          <span className="chip chip--net" title={`Solana ${t.cluster} · ${t.endpoint} · ${t.origin}`}>
            <span className="dot dot--pulse" style={{ ['--c' as string]: chainColor }} aria-hidden="true" />
            <span>
              Solana <b>{t.cluster}</b> · slot <b className="num">{fmtInt(t.slot)}</b>
            </span>
          </span>
          <AttributionBadge live={marketLive} />
        </div>
      </div>
      <div className={`loadbar ${loading ? 'is-on' : ''}`} role="progressbar" aria-hidden={!loading} aria-label="Fetching live data" />
    </header>
  )
}
