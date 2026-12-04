/**
 * Domain types shared by the engine, data adapters, exporters and UI.
 * Everything here is plain JSON-serialisable data so reports can be exported verbatim.
 */

export type DataOrigin = 'snapshot' | 'live' | 'fallback'

export interface SourceStatus {
  origin: DataOrigin
  /** Human readable explanation when a live request degraded to the snapshot. */
  reason?: string
  /** Round-trip time of the live request, when one was made. */
  latencyMs?: number
}

/* ------------------------------------------------------------------ */
/* Solana                                                              */
/* ------------------------------------------------------------------ */

export type SolanaCluster = 'devnet' | 'testnet' | 'mainnet-beta' | 'custom'

export interface EpochInfo {
  epoch: number
  slotIndex: number
  slotsInEpoch: number
  absoluteSlot: number
  blockHeight: number | null
  transactionCount: number | null
}

export interface PerformanceSample {
  slot: number
  numSlots: number
  numTransactions: number
  numNonVoteTransactions: number
  samplePeriodSecs: number
}

/** Raw `value` object of a `getAccountInfo` response (base64 encoding). */
export interface AccountInfoValue {
  lamports: number
  owner: string
  executable: boolean
  rentEpoch: number | null
  space: number
  /** Base64 account data. */
  data: string
}

export interface ParsedMint {
  program: 'spl-token' | 'token-2022' | 'unknown'
  mintAuthority: string | null
  freezeAuthority: string | null
  /** u64 supply as a decimal string (JSON-safe). */
  supplyRaw: string
  supplyUi: number
  decimals: number
  isInitialized: boolean
}

export interface ProbeAccount {
  address: string
  exists: boolean
  owner: string | null
  lamports: number | null
  space: number | null
  mint: ParsedMint | null
}

export interface SolanaTelemetry {
  cluster: SolanaCluster
  /** Host only — query strings (API keys) are never retained. */
  endpoint: string
  origin: DataOrigin
  observedAt: string
  slot: number
  epoch: number
  slotIndex: number
  slotsInEpoch: number
  epochProgressPct: number
  blockHeight: number | null
  /** Mean milliseconds per slot over the sampled window. */
  slotTimeMs: number
  tps: number
  nonVoteTps: number
  healthy: boolean
  rpcLatencyMs: number
  probe: ProbeAccount | null
  /** 0-100 network execution-quality score. */
  chainScore: number
}

/* ------------------------------------------------------------------ */
/* Market data                                                         */
/* ------------------------------------------------------------------ */

export type LiquiditySource = 'pool-reserves' | 'depth-proxy'

export interface TokenOnchainProfile {
  mintAddress: string
  /** Program that owns the mint account. */
  owner: string
  /** Base64 mint account data — parsed by the agent with the same decoder used for live RPC data. */
  accountData: string
  /** Share of supply held by the 10 largest accounts (0-100), from getTokenLargestAccounts. */
  top10HolderPct: number | null
}

export interface LstProfile {
  /** Trailing staking yield, percent per year. */
  apyPct: number
  /** Market price premium (+) / discount (−) to net-asset value in basis points. */
  navPremiumBps: number
}

export interface TokenSnapshot {
  id: string
  symbol: string
  name: string
  category: string
  /** CoinGecko market-cap rank (null when unranked). */
  rank: number | null
  priceUsd: number
  marketCapUsd: number
  fdvUsd: number | null
  volume24hUsd: number
  /** DEX liquidity in USD — pool reserves in snapshots, a documented proxy for live CoinGecko rows. */
  liquidityUsd: number
  liquiditySource: LiquiditySource
  change1hPct: number | null
  change24hPct: number | null
  change7dPct: number | null
  high24hUsd: number | null
  low24hUsd: number | null
  /** Hourly price points, oldest → newest (CoinGecko `sparkline_in_7d`, 168 points). */
  sparkline7d: number[]
  /** Prior daily USD volumes, oldest → newest (excludes the current 24h window). */
  volumeHistoryUsd: number[]
  onchain?: TokenOnchainProfile
  lst?: LstProfile
  imageUrl?: string
}

export interface AgentInput {
  datasetId: string
  datasetLabel: string
  asOf: string
  tokens: TokenSnapshot[]
  telemetry: SolanaTelemetry
  source: { market: SourceStatus; chain: SourceStatus }
}

/* ------------------------------------------------------------------ */
/* Agent output                                                        */
/* ------------------------------------------------------------------ */

export type FactorKey = 'liquidity' | 'flow' | 'volatility' | 'onchain' | 'float' | 'momentum'
export type ActionKind = 'ACCUMULATE' | 'WATCHLIST' | 'NEUTRAL' | 'REDUCE' | 'AVOID'
export type VolRegime = 'compressed' | 'normal' | 'expanding' | 'turbulent'
export type Tone = 'positive' | 'neutral' | 'caution' | 'critical'
export type MarketTone = 'risk-on' | 'balanced' | 'risk-off' | 'overheated'
export type ZMethod = 'history' | 'cohort' | 'none'
export type AnomalySeverity = 'none' | 'moderate' | 'strong' | 'extreme'
export type AnomalyDirection = 'spike' | 'dry-up' | 'normal'

export type FlagCode =
  | 'THIN_BOOK_SPIKE'
  | 'WASH_TRADE_SUSPECT'
  | 'MINT_AUTHORITY_ACTIVE'
  | 'FREEZE_AUTHORITY_ACTIVE'
  | 'HOLDER_CONCENTRATION'
  | 'UNLOCK_OVERHANG'
  | 'VOL_TURBULENT'
  | 'ILLIQUID_DORMANT'
  | 'CHAIN_CONGESTION'
  | 'ONCHAIN_UNVERIFIED'
  | 'PEG_STRESS'
  | 'LIQUIDITY_PROXY'

export interface Flag {
  code: FlagCode
  label: string
  severity: 'info' | 'caution' | 'critical'
  detail: string
}

export interface VolumeAnomaly {
  z: number
  method: ZMethod
  direction: AnomalyDirection
  severity: AnomalySeverity
  /** Current 24h volume ÷ baseline (median of history, or cohort-implied for cohort method). */
  multiple: number
  baselineDays: number
}

export interface VolatilityProfile {
  dailyVolPct: number
  recentVolPct: number
  baselineVolPct: number
  /** recent ÷ baseline hourly volatility. */
  ratio: number
  regime: VolRegime
  estimator: 'hourly-returns' | 'parkinson-range' | 'none'
}

export interface Overlay {
  id: string
  label: string
  signalDelta: number
  riskDelta: number
  note: string
}

export type TraceStage = 'OBSERVE' | 'MEASURE' | 'DETECT' | 'OVERLAY' | 'WEIGH' | 'DECIDE'

export interface TraceStep {
  id: string
  stage: TraceStage
  title: string
  detail: string
  chips: string[]
  tone: Tone
}

export interface ActionBrief {
  action: ActionKind
  headline: string
  summary: string
  /** Suggested position cap as % of a dedicated long-tail risk sleeve (0 = no new exposure). */
  sizePctOfSleeve: number
  stopPct: number
  horizon: string
  triggers: string[]
  invalidations: string[]
}

export interface TokenMetrics {
  liqToFdv: number
  turnover: number
  circulatingRatio: number
  volumeZ: number
  volumeMultiple: number
  dailyVolPct: number
  volRatio: number
  momentumRatio: number
}

export interface TokenAssessment {
  rank: number
  id: string
  symbol: string
  name: string
  category: string
  imageUrl?: string
  priceUsd: number
  marketCapUsd: number
  fdvUsd: number | null
  volume24hUsd: number
  liquidityUsd: number
  liquiditySource: LiquiditySource
  change24hPct: number | null
  change7dPct: number | null
  metrics: TokenMetrics
  anomaly: VolumeAnomaly
  volatility: VolatilityProfile
  mint: ParsedMint | null
  factors: Record<FactorKey, number>
  signalScore: number
  riskScore: number
  riskAdjustedScore: number
  confidence: number
  action: ActionKind
  flags: Flag[]
  overlays: Overlay[]
  brief: ActionBrief
  trace: TraceStep[]
}

export interface CohortSummary {
  tokenCount: number
  tone: MarketTone
  medianLiqToFdv: number
  medianTurnover: number
  medianVolumeZ: number
  medianChange24hPct: number
  spikeCount: number
  regimeCounts: Record<VolRegime, number>
  actionCounts: Record<ActionKind, number>
  medianFactors: Record<FactorKey, number>
}

export interface PortfolioBrief {
  headline: string
  summary: string
  keyActions: string[]
  risks: string[]
}

export interface AgentReport {
  schema: 'coinpulse.agent.report/v1'
  agent: { name: string; version: string; engine: 'deterministic-rules' }
  dataset: { id: string; label: string; asOf: string; digest: string; tokenCount: number }
  source: { market: SourceStatus; chain: SourceStatus }
  telemetry: SolanaTelemetry
  cohort: CohortSummary
  brief: PortfolioBrief
  assessments: TokenAssessment[]
  methodology: {
    signalWeights: Record<FactorKey, number>
    riskWeights: Record<string, number>
    thresholds: Record<string, number>
  }
  disclaimer: string
}
