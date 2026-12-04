import type { ReactNode } from 'react'
import { fmtInt, shortAddress } from '../engine/format'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../engine/solana'
import type { SolanaTelemetry } from '../engine/types'
import { Panel, scoreColor } from './ui'

const RING_R = 32
const RING_C = 2 * Math.PI * RING_R

const PROGRAM_NAME: Record<string, string> = {
  [TOKEN_PROGRAM_ID]: 'SPL Token',
  [TOKEN_2022_PROGRAM_ID]: 'Token-2022',
}

const ORIGIN_LABEL = { live: 'live RPC', snapshot: 'snapshot', fallback: 'fallback snapshot' } as const

export function TelemetryPanel({ t }: { t: SolanaTelemetry }): ReactNode {
  const probe = t.probe
  const pct = Math.min(100, Math.max(0, t.epochProgressPct))
  return (
    <Panel
      eyebrow={`Solana ${t.cluster} · ${ORIGIN_LABEL[t.origin]}`}
      title="Solana RPC telemetry"
      sub={`Endpoint ${t.endpoint} · observed ${t.observedAt.slice(0, 19).replace('T', ' ')} UTC`}
    >
      <div className="tele">
        <div className="tele__slot">
          <div>
            <span className="eyebrow">Current slot</span>
            <b className="num">{fmtInt(t.slot)}</b>
            <span className="kpi__note">
              epoch {fmtInt(t.epoch)} · {pct.toFixed(1)}% complete
            </span>
          </div>
          <div className="ringwrap" role="img" aria-label={`Epoch ${pct.toFixed(1)} percent complete`}>
            <svg viewBox="0 0 80 80">
              <circle cx="40" cy="40" r={RING_R} fill="none" stroke="rgba(255,255,255,.09)" strokeWidth="7" />
              <circle
                cx="40"
                cy="40"
                r={RING_R}
                fill="none"
                stroke="url(#epoch-grad)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={`${(RING_C * pct) / 100} ${RING_C}`}
              />
              <defs>
                <linearGradient id="epoch-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop stopColor="#9945ff" />
                  <stop offset="1" stopColor="#14f195" />
                </linearGradient>
              </defs>
            </svg>
            <span className="num">{Math.round(pct)}%</span>
          </div>
        </div>

        <div className="kpi">
          <span className="kpi__label">Execution score</span>
          <span className="kpi__value num" style={{ color: scoreColor(t.chainScore) }}>
            {t.chainScore}
            <small>/100</small>
          </span>
          <span className="kpi__note">cadence · latency · health</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Slot time</span>
          <span className="kpi__value num">
            {t.slotTimeMs}
            <small>ms</small>
          </span>
          <span className="kpi__note">target ≤ 450 ms</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Throughput</span>
          <span className="kpi__value num">
            {fmtInt(t.tps)}
            <small>TPS</small>
          </span>
          <span className="kpi__note">{fmtInt(t.nonVoteTps)} non-vote</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">RPC latency</span>
          <span className="kpi__value num">
            {t.rpcLatencyMs}
            <small>ms</small>
          </span>
          <span className="kpi__note">{t.healthy ? 'node healthy' : 'node behind'}</span>
        </div>
      </div>

      {probe ? (
        <div className="probe">
          <h4>Account telemetry · getAccountInfo</h4>
          <dl className="kv">
            <dt>Account</dt>
            <dd title={probe.address}>{shortAddress(probe.address, 6, 6)}</dd>
            <dt>Exists</dt>
            <dd>{probe.exists ? 'yes' : 'no'}</dd>
            {probe.owner ? (
              <>
                <dt>Owner program</dt>
                <dd>{PROGRAM_NAME[probe.owner] ?? shortAddress(probe.owner, 5, 5)}</dd>
              </>
            ) : null}
            {probe.space !== null ? (
              <>
                <dt>Data size</dt>
                <dd>{probe.space} bytes</dd>
              </>
            ) : null}
            {probe.mint ? (
              <>
                <dt>Mint decimals</dt>
                <dd>{probe.mint.decimals}</dd>
                <dt>Mint authority</dt>
                <dd>{probe.mint.mintAuthority ? shortAddress(probe.mint.mintAuthority) : 'revoked'}</dd>
                <dt>Freeze authority</dt>
                <dd>{probe.mint.freezeAuthority ? shortAddress(probe.mint.freezeAuthority) : 'revoked'}</dd>
                <dt>Supply (raw)</dt>
                <dd>{probe.mint.supplyRaw}</dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
    </Panel>
  )
}
