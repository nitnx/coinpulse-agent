import { useCallback, useEffect, useMemo, useState } from 'react'
import { runAgent } from '../engine/agent'
import { resolveInput } from '../engine/pipeline'
import { DEFAULT_PRESET_ID, getPreset, isPresetId, presetToInput, type Preset, type PresetId } from '../engine/presets'
import type { AgentInput, AgentReport, TokenAssessment } from '../engine/types'
import { readEnv } from '../lib/env'

export interface AgentSession {
  preset: Preset
  presetId: PresetId
  setPresetId: (id: PresetId) => void
  live: boolean
  setLive: (v: boolean) => void
  /** Re-fetches live data (no-op when live is off). */
  refresh: () => void
  loading: boolean
  report: AgentReport
  selected: TokenAssessment | undefined
  select: (id: string) => void
}

function initialPresetId(): PresetId {
  if (typeof window === 'undefined') return DEFAULT_PRESET_ID
  const q = new URLSearchParams(window.location.search).get('preset')
  return isPresetId(q) ? q : DEFAULT_PRESET_ID
}

interface LiveResult {
  presetId: PresetId
  input: AgentInput
}

/**
 * Owns the data lifecycle:
 *  1. the deterministic snapshot is derived *synchronously* from the preset — nothing ever blocks on the network;
 *  2. when Live is on, CoinGecko + Solana RPC are fetched in the background and swapped in on success;
 *  3. failures were already resolved to the snapshot by the pipeline, so the UI only has to show the provenance.
 */
export function useAgentSession(): AgentSession {
  const [presetId, setPresetIdState] = useState<PresetId>(initialPresetId)
  const [live, setLiveState] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [loading, setLoading] = useState(false)
  const [liveResult, setLiveResult] = useState<LiveResult | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const preset = getPreset(presetId)
  const snapshotInput = useMemo(() => presetToInput(preset), [preset])
  const input = live && liveResult?.presetId === presetId ? liveResult.input : snapshotInput

  useEffect(() => {
    if (!live) {
      setLiveResult(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const env = readEnv()
    setLoading(true)
    resolveInput(getPreset(presetId), {
      live: true,
      apiKey: env.coingeckoApiKey,
      rpcUrl: env.solanaRpcUrl,
      signal: controller.signal,
    })
      .then((next) => {
        if (controller.signal.aborted) return
        setLiveResult({ presetId, input: next })
        setLoading(false)
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [presetId, live, nonce])

  const setPresetId = useCallback((id: PresetId) => {
    setPresetIdState(id)
    setSelectedId(null)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('preset', id)
      window.history.replaceState(null, '', url)
    }
  }, [])

  const setLive = useCallback((v: boolean) => {
    setLiveState(v)
    setSelectedId(null)
  }, [])

  const report = useMemo(() => runAgent(input), [input])
  const selected = report.assessments.find((a) => a.id === selectedId) ?? report.assessments[0]

  return {
    preset,
    presetId,
    setPresetId,
    live,
    setLive,
    refresh: useCallback(() => setNonce((n) => n + 1), []),
    loading,
    report,
    selected,
    select: setSelectedId,
  }
}
