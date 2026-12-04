import type { ReactNode } from 'react'
import { FACTOR_KEYS, FACTOR_LABELS } from '../engine/agent'
import { fmtPct, fmtPrice, fmtRatioPct, fmtUsd } from '../engine/format'
import type { TokenAssessment } from '../engine/types'
import { ActionPill, Panel, riskColor, scoreColor, TokenGlyph } from './ui'

export function ActionCard({ a }: { a: TokenAssessment }): ReactNode {
  const b = a.brief
  const flags = [...a.flags].sort((x, y) => ({ critical: 0, caution: 1, info: 2 })[x.severity] - ({ critical: 0, caution: 1, info: 2 })[y.severity])
  return (
    <Panel eyebrow={`Action brief · rank #${a.rank}`} title={`${a.symbol} risk-adjusted brief`} bodyClassName="panel__body">
      <div className="tokhead">
        <TokenGlyph symbol={a.symbol} imageUrl={a.imageUrl} size={44} />
        <div>
          <h3>{a.name}</h3>
          <small className="num">
            {fmtPrice(a.priceUsd)} · {fmtPct(a.change24hPct, 1, true)} 24h · MCap {fmtUsd(a.marketCapUsd)}
          </small>
        </div>
        <ActionPill action={a.action} />
      </div>

      <p className="briefline">{b.headline}</p>
      <p className="briefsum">{b.summary}</p>

      <div className="trio">
        <div className="stat">
          <span>Signal</span>
          <b className="num">{a.signalScore}</b>
        </div>
        <div className="stat">
          <span>Risk</span>
          <b className="num" style={{ color: riskColor(a.riskScore) }}>
            {a.riskScore}
          </b>
        </div>
        <div className="stat">
          <span>Risk-adj</span>
          <b className="num" style={{ color: scoreColor(a.riskAdjustedScore) }}>
            {a.riskAdjustedScore}
          </b>
        </div>
      </div>

      <dl className="facts">
        <div>
          <dt>Max size</dt>
          <dd className="num">{b.sizePctOfSleeve > 0 ? `${b.sizePctOfSleeve}% of sleeve` : 'No new exposure'}</dd>
        </div>
        <div>
          <dt>Vol stop</dt>
          <dd className="num">−{b.stopPct}%</dd>
        </div>
        <div>
          <dt>Horizon</dt>
          <dd>{b.horizon}</dd>
        </div>
        <div>
          <dt>Depth</dt>
          <dd className="num">
            {fmtUsd(a.liquidityUsd)} · {fmtRatioPct(a.metrics.liqToFdv)} FDV
            <span className="dim"> ({a.liquiditySource === 'pool-reserves' ? 'pools' : 'proxy'})</span>
          </dd>
        </div>
        {a.mint ? (
          <div style={{ gridColumn: 'span 2' }}>
            <dt>On-chain mint ({a.mint.program})</dt>
            <dd>
              mint authority <b className={a.mint.mintAuthority ? 'neg' : 'pos'}>{a.mint.mintAuthority ? 'ACTIVE' : 'revoked'}</b> · freeze{' '}
              <b className={a.mint.freezeAuthority ? 'neg' : 'pos'}>{a.mint.freezeAuthority ? 'ACTIVE' : 'revoked'}</b> · {a.mint.decimals} decimals
            </dd>
          </div>
        ) : null}
      </dl>

      {flags.length > 0 ? (
        <div className="sublist">
          <h4>Flags</h4>
          <div className="flagrow">
            {flags.map((f) => (
              <span key={f.code} className={`flag flag--${f.severity}`} title={f.detail} tabIndex={0}>
                {f.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {b.triggers.length > 0 ? (
        <div className="sublist">
          <h4>{a.action === 'ACCUMULATE' ? 'Execution' : 'What would change the call'}</h4>
          <ul style={{ ['--c' as string]: '#14f195' }}>
            {b.triggers.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {b.invalidations.length > 0 ? (
        <div className="sublist">
          <h4>Invalidation</h4>
          <ul style={{ ['--c' as string]: '#ff5c7a' }}>
            {b.invalidations.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="sublist">
        <h4>Factor scores</h4>
        <div style={{ display: 'grid', gap: 7 }}>
          {FACTOR_KEYS.map((k) => (
            <div key={k} style={{ display: 'grid', gridTemplateColumns: '120px 1fr 32px', alignItems: 'center', gap: 10, fontSize: 12 }}>
              <span style={{ color: 'var(--muted)' }}>{FACTOR_LABELS[k]}</span>
              <span className="bar__track" aria-hidden="true">
                <span className="bar__fill" style={{ width: `${a.factors[k]}%`, ['--c' as string]: scoreColor(a.factors[k]) }} />
              </span>
              <span className="num" style={{ textAlign: 'right' }}>
                {a.factors[k].toFixed(0)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  )
}
