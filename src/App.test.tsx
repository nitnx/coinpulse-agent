// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

beforeEach(() => {
  window.history.replaceState(null, '', '/')
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App (UI smoke)', () => {
  it('renders instantly from the offline snapshot with every panel and a CoinGecko attribution link', () => {
    render(<App />)
    expect(screen.getByRole('heading', { level: 2, name: /accumulation setup/i })).toBeTruthy()
    for (const title of ['Long-Tail Signal Radar', 'Volume–Liquidity Scatter', 'Risk-adjusted leaderboard', 'Solana RPC telemetry']) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeTruthy()
    }
    // header badge (with its LIVE/SNAPSHOT state) + footer text credit — both must be well-formed, spaced names
    const links = screen.getAllByRole('link', { name: /powered by coingecko api/i })
    expect(links).toHaveLength(2)
    const badge = links.find((l) => l.classList.contains('cg-badge'))!
    expect(badge.getAttribute('href')).toMatch(/^https:\/\/www\.coingecko\.com\/en\/api/)
    expect(badge.getAttribute('rel')).toContain('noopener')
    expect(within(badge).getByText('SNAPSHOT')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Powered by CoinGecko API SNAPSHOT' })).toBe(badge)
    // all three presets are offered, DePIN is the default
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios).toHaveLength(3)
    expect(radios.find((r) => r.checked)?.value).toBe('solana-depin-long-tail')
  })

  it('switches presets and re-runs the agent (and keeps the URL shareable)', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('radio', { name: /Memecoin Volatility Trap/ }))
    expect(screen.getByRole('heading', { level: 2, name: /Defensive stance/ })).toBeTruthy()
    expect(window.location.search).toContain('preset=memecoin-volatility-trap')
    expect(screen.getAllByText('AVOID').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('radio', { name: /LST Yield Divergence/ }))
    expect(screen.getByRole('heading', { name: /Reasoning trace/ })).toBeTruthy()
    expect(screen.getAllByText(/Yield divergence/i).length).toBeGreaterThan(0)
  })

  it('selecting a token updates the radar, action brief and reasoning trace', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Select Shadow' }))
    expect(screen.getByRole('heading', { name: 'SHDW risk-adjusted brief' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Reasoning trace · SHDW/ })).toBeTruthy()
    expect(screen.getByRole('img', { name: /signal radar for SHDW/i })).toBeTruthy()
    expect(screen.getAllByText(/Thin-book spike/).length).toBeGreaterThan(0)
  })

  it('exposes scatter bubbles to the keyboard', () => {
    render(<App />)
    const bubble = screen.getByRole('button', { name: /^HONEY: ACCUMULATE/ })
    fireEvent.keyDown(bubble, { key: 'Enter' })
    expect(screen.getByRole('heading', { name: 'HONEY risk-adjusted brief' })).toBeTruthy()
    expect(bubble.getAttribute('aria-pressed')).toBe('true')
  })

  it('live toggle: network failure degrades instantly to the snapshot and says why', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    const before = screen.getAllByRole('row').length
    fireEvent.click(screen.getByRole('switch', { name: /live data/i }))

    await waitFor(() => expect(screen.getByText(/Live request degraded/)).toBeTruthy())
    expect(fetchMock).toHaveBeenCalled()
    expect(screen.getAllByText('FALLBACK').length).toBe(2) // market + chain both degraded
    expect(screen.getAllByRole('row').length).toBe(before) // same deterministic dataset still rendered
    expect(screen.getByRole('heading', { level: 2, name: /accumulation setup/i })).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: /live data/i })) // turning live off restores the clean snapshot state
    await waitFor(() => expect(screen.queryByText(/Live request degraded/)).toBeNull())
  })

  it('exports JSON and Markdown with descriptive filenames', async () => {
    const created: Blob[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined) // jsdom cannot navigate to blob: URLs
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (created.push(b), 'blob:mock'), revokeObjectURL: () => undefined }))
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/ }))
    await waitFor(() => expect(screen.getByText(/Saved coinpulse-solana-depin-long-tail-2026-12-02\.json/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Export Markdown/ }))
    await waitFor(() => expect(screen.getByText(/Saved coinpulse-solana-depin-long-tail-2026-12-02\.md/)).toBeTruthy())
    expect(created).toHaveLength(2)
    const json = JSON.parse(await created[0]!.text()) as { schema: string }
    expect(json.schema).toBe('coinpulse.agent.report/v1')
    expect(await created[1]!.text()).toContain('# CoinPulseAgent brief — Solana DePIN Long-Tail')
  })
})
