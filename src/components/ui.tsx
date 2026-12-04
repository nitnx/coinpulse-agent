import { useState, type ReactNode } from 'react'
import type { ActionKind, Tone } from '../engine/types'

export const ACTION_COLOR: Record<ActionKind, string> = {
  ACCUMULATE: '#14f195',
  WATCHLIST: '#5ab0ff',
  NEUTRAL: '#a09eb8',
  REDUCE: '#ffb547',
  AVOID: '#ff5c7a',
}

export const TONE_COLOR: Record<Tone, string> = {
  positive: '#14f195',
  neutral: '#5ab0ff',
  caution: '#ffb547',
  critical: '#ff5c7a',
}

/** Colour for a 0-100 "higher is better" score. */
export const scoreColor = (v: number): string => (v >= 60 ? '#14f195' : v >= 40 ? '#ffb547' : '#ff5c7a')
/** Colour for a 0-100 risk score ("higher is worse"). */
export const riskColor = (v: number): string => (v < 35 ? '#14f195' : v < 55 ? '#ffb547' : '#ff5c7a')

export function ActionPill({ action }: { action: ActionKind }): ReactNode {
  return (
    <span className={`pill pill--${action.toLowerCase()}`}>
      <i aria-hidden="true" />
      {action}
    </span>
  )
}

interface PanelProps {
  eyebrow: string
  title: string
  sub?: string
  aside?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
  labelledBy?: string
}

export function Panel({ eyebrow, title, sub, aside, children, className = '', bodyClassName = 'panel__body', labelledBy }: PanelProps): ReactNode {
  const id = labelledBy ?? `h-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return (
    <section className={`panel ${className}`} aria-labelledby={id}>
      <header className="panel__head">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2 className="panel__title" id={id}>
            {title}
          </h2>
          {sub ? <p className="panel__sub">{sub}</p> : null}
        </div>
        {aside}
      </header>
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

function hueOf(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360
  return h
}

/** Token avatar: CoinGecko logo when available (live mode), otherwise a deterministic monogram. */
export function TokenGlyph({ symbol, imageUrl, size = 22 }: { symbol: string; imageUrl?: string | undefined; size?: number }): ReactNode {
  const [broken, setBroken] = useState(false)
  return (
    <span className="glyph" style={{ '--s': `${size}px`, '--h': hueOf(symbol) } as React.CSSProperties} aria-hidden="true">
      {symbol.slice(0, 2).toUpperCase()}
      {imageUrl && !broken ? (
        <img src={imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : null}
    </span>
  )
}

export type IconName = 'depin' | 'lst' | 'meme' | 'refresh' | 'download' | 'copy' | 'check' | 'external' | 'gecko' | 'bolt'

const PATHS: Record<IconName, ReactNode> = {
  depin: (
    <>
      <circle cx="12" cy="12" r="2.4" />
      <circle cx="4.5" cy="6" r="1.7" />
      <circle cx="19.5" cy="6" r="1.7" />
      <circle cx="5" cy="19" r="1.7" />
      <circle cx="19" cy="18.5" r="1.7" />
      <path d="M6 7l4.4 3.6M18 7l-4.4 3.6M6.4 17.7l4-3.6M17.6 17.3l-4-3.2" />
    </>
  ),
  lst: (
    <>
      <path d="M12 3.2c3.3 4 5.6 6.8 5.6 10a5.6 5.6 0 0 1-11.2 0c0-3.2 2.3-6 5.6-10z" />
      <path d="M9.2 14.2a2.8 2.8 0 0 0 2.8 2.6" />
    </>
  ),
  meme: (
    <>
      <path d="M12 3c.6 3.2-2.2 4.6-3.4 7.2-1 2.2-.3 4.1.9 5.2-.1-1.6.6-2.7 1.6-3.5.3 1.9 2.4 2.5 2.4 4.9 0 .8-.2 1.4-.5 1.9 2.2-.9 3.6-2.9 3.6-5.3C16.6 9 13.4 7 12 3z" />
      <path d="M8.2 18.6c1 1.7 2.4 2.4 3.8 2.4" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.2L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 14.3 4.2L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.5v11" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.2" />
      <path d="M15.5 8.5V6.7A2.2 2.2 0 0 0 13.3 4.5H6.7A2.2 2.2 0 0 0 4.5 6.7v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8" />
    </>
  ),
  check: <path d="M5 12.5l4.6 4.6L19 7.5" />,
  external: (
    <>
      <path d="M14 4.5h5.5V10" />
      <path d="M19.5 4.5L11 13" />
      <path d="M17 14v3.5a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2H10" />
    </>
  ),
  gecko: (
    <>
      <path d="M5 15.5c0-4 3-7.5 7-7.5 2.7 0 4.6 1.4 5.6 3.2 1 1.8 1.4 3.4 1.4 3.4" />
      <circle cx="14.2" cy="12.4" r="1" fill="currentColor" stroke="none" />
      <path d="M5 15.5c1.5 2.5 4.3 3.5 7.2 3.5 2.4 0 4.3-.8 5.8-2" />
    </>
  ),
  bolt: <path d="M13 3L5 13.5h5.5L10 21l8-10.5h-5.5L13 3z" />,
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}

export function LogoMark(): ReactNode {
  return (
    <svg className="brand__mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="lg-a" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop stopColor="#9945ff" />
          <stop offset=".55" stopColor="#5d8bff" />
          <stop offset="1" stopColor="#14f195" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="37" height="37" rx="11" fill="#0d0d18" stroke="url(#lg-a)" strokeWidth="1.6" />
      <path d="M6.5 22h6.2l3-9.5 5 17 3.7-11 1.8 3.5h7.3" fill="none" stroke="url(#lg-a)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
