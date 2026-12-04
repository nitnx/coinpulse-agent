import type { ReactNode } from 'react'
import { COINGECKO_ATTRIBUTION } from '../engine/coingecko'
import type { AgentReport } from '../engine/types'

const REPO = 'https://github.com/nitnx/coinpulse-agent'

export function Footer({ report }: { report: AgentReport }): ReactNode {
  const live = report.source.market.origin === 'live'
  return (
    <footer className="footer">
      <div className="shell footer__grid">
        <div>
          <h4>Data &amp; attribution</h4>
          <p>
            {live ? 'Market data in this view: ' : 'Live mode market data: '}
            <a href={COINGECKO_ATTRIBUTION.url} target="_blank" rel="noopener noreferrer">
              {COINGECKO_ATTRIBUTION.text}
            </a>
            . Solana telemetry via public JSON-RPC.
          </p>
          <p>
            {live
              ? 'Figures shown are live CoinGecko data.'
              : 'Figures shown are an offline deterministic snapshot — synthetic, and not sourced from CoinGecko.'}
          </p>
        </div>
        <div>
          <h4>Project</h4>
          <p>
            <a href={REPO} target="_blank" rel="noopener noreferrer">
              github.com/nitnx/coinpulse-agent
            </a>
          </p>
          <p>MIT licensed · TypeScript · Vite · React · Vitest</p>
          <p className="num dim">
            agent v{report.agent.version} · digest {report.dataset.digest}
          </p>
        </div>
        <div>
          <h4>Disclaimer</h4>
          <p>{report.disclaimer}</p>
        </div>
      </div>
    </footer>
  )
}
