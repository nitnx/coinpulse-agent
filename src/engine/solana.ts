/**
 * Solana JSON-RPC adapter.
 *
 * - Thin `rpcCall` transport (timeout + abort aware, injectable fetch for tests).
 * - Strict payload parsers for the RPC methods the agent consumes:
 *     getSlot · getEpochInfo · getRecentPerformanceSamples · getHealth ·
 *     getAccountInfo (base64) · getTokenLargestAccounts
 * - SPL Token / Token-2022 mint account decoder (and encoder, used for deterministic fixtures).
 * - Telemetry derivation + a 0-100 network execution-quality score.
 */
import { fetchWithTimeout, HttpAbortError, HttpTimeoutError, now, type FetchLike } from './http'
import { clamp01, round } from './stats'
import type {
  AccountInfoValue,
  EpochInfo,
  ParsedMint,
  PerformanceSample,
  ProbeAccount,
  SolanaCluster,
  SolanaTelemetry,
} from './types'

export const DEFAULT_RPC_URL = 'https://api.devnet.solana.com'
/** Wrapped SOL mint — exists on every cluster, so it is a safe account-telemetry probe. */
export const WSOL_MINT = 'So11111111111111111111111111111111111111112'
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const MINT_ACCOUNT_SIZE = 82
export const NOMINAL_SLOT_MS = 400

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type SolanaRpcErrorKind = 'network' | 'timeout' | 'http' | 'rpc' | 'parse'

export class SolanaRpcError extends Error {
  readonly kind: SolanaRpcErrorKind
  readonly code: number | undefined

  constructor(kind: SolanaRpcErrorKind, message: string, code?: number) {
    super(message)
    this.name = 'SolanaRpcError'
    this.kind = kind
    this.code = code
  }
}

/* ------------------------------------------------------------------ */
/* Binary helpers                                                      */
/* ------------------------------------------------------------------ */

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++
  const digits: number[] = []
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i] ?? 0
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] ?? 0) << 8
      digits[j] = carry % 58
      carry = Math.floor(carry / 58)
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = Math.floor(carry / 58)
    }
  }
  let out = '1'.repeat(zeros)
  for (let k = digits.length - 1; k >= 0; k--) out += B58.charAt(digits[k] ?? 0)
  return out
}

export function base58Decode(input: string): Uint8Array {
  let zeros = 0
  while (zeros < input.length && input[zeros] === '1') zeros++
  const bytes: number[] = []
  for (let i = zeros; i < input.length; i++) {
    const value = B58.indexOf(input.charAt(i))
    if (value < 0) throw new SolanaRpcError('parse', `Invalid base58 character "${input.charAt(i)}"`)
    let carry = value
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] ?? 0) * 58
      bytes[j] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      bytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  const out = new Uint8Array(zeros + bytes.length)
  for (let k = 0; k < bytes.length; k++) out[zeros + k] = bytes[bytes.length - 1 - k] ?? 0
  return out
}

export function base64ToBytes(b64: string): Uint8Array {
  let bin: string
  try {
    bin = atob(b64)
  } catch {
    throw new SolanaRpcError('parse', 'Account data is not valid base64')
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

/* ------------------------------------------------------------------ */
/* Envelope + payload parsers                                          */
/* ------------------------------------------------------------------ */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function num(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new SolanaRpcError('parse', `Expected numeric "${field}" in RPC payload`)
  }
  return v
}

function optNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** Validates a JSON-RPC 2.0 envelope and returns `result`, or throws on `error`. */
export function unwrapResult(payload: unknown): unknown {
  if (!isRecord(payload)) throw new SolanaRpcError('parse', 'RPC payload is not an object')
  if (isRecord(payload.error)) {
    const code = optNum(payload.error.code) ?? undefined
    const message = typeof payload.error.message === 'string' ? payload.error.message : 'Unknown RPC error'
    throw new SolanaRpcError('rpc', message, code)
  }
  if (!('result' in payload)) throw new SolanaRpcError('parse', 'RPC payload has no "result"')
  return payload.result
}

/** Unwraps `{ context, value }` results (getAccountInfo, getTokenLargestAccounts…). */
function unwrapContextValue(payload: unknown): { slot: number | null; value: unknown } {
  const result = unwrapResult(payload)
  if (!isRecord(result) || !('value' in result)) {
    throw new SolanaRpcError('parse', 'RPC result is missing "value"')
  }
  const slot = isRecord(result.context) ? optNum(result.context.slot) : null
  return { slot, value: result.value }
}

export function parseSlot(payload: unknown): number {
  return num(unwrapResult(payload), 'slot')
}

export function parseEpochInfo(payload: unknown): EpochInfo {
  const r = unwrapResult(payload)
  if (!isRecord(r)) throw new SolanaRpcError('parse', 'getEpochInfo result is not an object')
  return {
    epoch: num(r.epoch, 'epoch'),
    slotIndex: num(r.slotIndex, 'slotIndex'),
    slotsInEpoch: num(r.slotsInEpoch, 'slotsInEpoch'),
    absoluteSlot: num(r.absoluteSlot, 'absoluteSlot'),
    blockHeight: optNum(r.blockHeight),
    transactionCount: optNum(r.transactionCount),
  }
}

export function parsePerformanceSamples(payload: unknown): PerformanceSample[] {
  const r = unwrapResult(payload)
  if (!Array.isArray(r)) throw new SolanaRpcError('parse', 'getRecentPerformanceSamples result is not an array')
  const out: PerformanceSample[] = []
  for (const item of r) {
    if (!isRecord(item)) continue
    const numSlots = optNum(item.numSlots)
    const period = optNum(item.samplePeriodSecs)
    const tx = optNum(item.numTransactions)
    if (numSlots === null || period === null || tx === null || numSlots <= 0 || period <= 0) continue
    out.push({
      slot: optNum(item.slot) ?? 0,
      numSlots,
      numTransactions: tx,
      numNonVoteTransactions: optNum(item.numNonVoteTransactions) ?? tx,
      samplePeriodSecs: period,
    })
  }
  if (out.length === 0) throw new SolanaRpcError('parse', 'No usable performance samples in payload')
  return out
}

/** `getHealth` answers "ok" or fails with -32005 ("Node is unhealthy"). */
export function parseHealth(payload: unknown): boolean {
  try {
    return unwrapResult(payload) === 'ok'
  } catch (err) {
    if (err instanceof SolanaRpcError && err.kind === 'rpc' && err.code === -32005) return false
    throw err
  }
}

/** Parses a base64 `getAccountInfo` response. Returns `null` when the account does not exist. */
export function parseAccountInfo(payload: unknown): AccountInfoValue | null {
  const { value } = unwrapContextValue(payload)
  if (value === null) return null
  if (!isRecord(value)) throw new SolanaRpcError('parse', 'getAccountInfo value is not an object')
  const data = value.data
  if (!Array.isArray(data) || typeof data[0] !== 'string' || data[1] !== 'base64') {
    throw new SolanaRpcError('parse', 'getAccountInfo data must be requested with base64 encoding')
  }
  if (typeof value.owner !== 'string') throw new SolanaRpcError('parse', 'Account owner missing')
  return {
    lamports: num(value.lamports, 'lamports'),
    owner: value.owner,
    executable: value.executable === true,
    rentEpoch: optNum(value.rentEpoch),
    space: optNum(value.space) ?? base64ToBytes(data[0]).length,
    data: data[0],
  }
}

/** Decodes the first 82 bytes of an SPL Token / Token-2022 mint. */
export function decodeMintData(bytes: Uint8Array): Omit<ParsedMint, 'program'> {
  if (bytes.length < MINT_ACCOUNT_SIZE) {
    throw new SolanaRpcError('parse', `Mint account too short: ${bytes.length} < ${MINT_ACCOUNT_SIZE} bytes`)
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const supply = dv.getBigUint64(36, true)
  const decimals = bytes[44] ?? 0
  return {
    mintAuthority: dv.getUint32(0, true) === 1 ? base58Encode(bytes.subarray(4, 36)) : null,
    supplyRaw: supply.toString(),
    supplyUi: Number(supply) / 10 ** decimals,
    decimals,
    isInitialized: bytes[45] === 1,
    freezeAuthority: dv.getUint32(46, true) === 1 ? base58Encode(bytes.subarray(50, 82)) : null,
  }
}

export function parseMintAccount(owner: string, base64Data: string): ParsedMint {
  const program =
    owner === TOKEN_PROGRAM_ID ? 'spl-token' : owner === TOKEN_2022_PROGRAM_ID ? 'token-2022' : 'unknown'
  return { program, ...decodeMintData(base64ToBytes(base64Data)) }
}

export interface MintFixture {
  mintAuthority: string | null
  freezeAuthority: string | null
  supplyRaw: bigint | number | string
  decimals: number
  isInitialized?: boolean
}

/** Encodes an SPL mint account (base64) — used to build deterministic offline fixtures. */
export function encodeMintAccount(fx: MintFixture): string {
  const bytes = new Uint8Array(MINT_ACCOUNT_SIZE)
  const dv = new DataView(bytes.buffer)
  if (fx.mintAuthority) {
    dv.setUint32(0, 1, true)
    bytes.set(base58Decode(fx.mintAuthority), 4)
  }
  dv.setBigUint64(36, BigInt(fx.supplyRaw), true)
  bytes[44] = fx.decimals
  bytes[45] = fx.isInitialized === false ? 0 : 1
  if (fx.freezeAuthority) {
    dv.setUint32(46, 1, true)
    bytes.set(base58Decode(fx.freezeAuthority), 50)
  }
  return bytesToBase64(bytes)
}

export interface LargestAccount {
  address: string
  amountRaw: string
}

export function parseTokenLargestAccounts(payload: unknown): LargestAccount[] {
  const { value } = unwrapContextValue(payload)
  if (!Array.isArray(value)) throw new SolanaRpcError('parse', 'getTokenLargestAccounts value is not an array')
  const out: LargestAccount[] = []
  for (const item of value) {
    if (isRecord(item) && typeof item.address === 'string' && typeof item.amount === 'string') {
      out.push({ address: item.address, amountRaw: item.amount })
    }
  }
  return out
}

/** Share (0-100) of `supplyRaw` held by the `n` largest accounts. */
export function topHolderShare(accounts: readonly LargestAccount[], supplyRaw: string, n = 10): number {
  const supply = BigInt(supplyRaw)
  if (supply <= 0n) return 0
  const top = [...accounts]
    .map((a) => BigInt(a.amountRaw))
    .sort((a, b) => (a === b ? 0 : a > b ? -1 : 1))
    .slice(0, n)
    .reduce((acc, v) => acc + v, 0n)
  // basis-point precision without floating point on the u64 values
  return Number((top * 10000n) / supply) / 100
}

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */

export interface RpcOptions {
  fetchImpl?: FetchLike
  signal?: AbortSignal
  timeoutMs?: number
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init)

export async function rpcCall(
  url: string,
  method: string,
  params: unknown[] = [],
  opts: RpcOptions = {},
): Promise<unknown> {
  let res: Response
  try {
    res = await fetchWithTimeout(
      opts.fetchImpl ?? defaultFetch,
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      },
      opts.timeoutMs ?? 6000,
      opts.signal,
    )
  } catch (err) {
    if (err instanceof HttpAbortError) throw err
    if (err instanceof HttpTimeoutError) throw new SolanaRpcError('timeout', err.message)
    throw new SolanaRpcError('network', err instanceof Error ? err.message : 'Network error')
  }
  if (!res.ok) throw new SolanaRpcError('http', `RPC endpoint answered HTTP ${res.status}`, res.status)
  try {
    return await res.json()
  } catch {
    throw new SolanaRpcError('parse', 'RPC endpoint returned a non-JSON body')
  }
}

/* ------------------------------------------------------------------ */
/* Telemetry                                                           */
/* ------------------------------------------------------------------ */

export function inferCluster(url: string): SolanaCluster {
  const host = sanitizeEndpoint(url).toLowerCase()
  if (host.includes('devnet')) return 'devnet'
  if (host.includes('testnet')) return 'testnet'
  if (host.includes('mainnet')) return 'mainnet-beta'
  return 'custom'
}

/** Reduces an RPC URL to its host so API keys in paths / query strings never reach the UI or exports. */
export function sanitizeEndpoint(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'invalid-url'
  }
}

/** Mean slot duration over a set of samples (Σ seconds ÷ Σ slots). */
export function deriveSlotTimeMs(samples: readonly PerformanceSample[]): number {
  let secs = 0
  let slots = 0
  for (const s of samples) {
    secs += s.samplePeriodSecs
    slots += s.numSlots
  }
  return slots > 0 ? (secs * 1000) / slots : NOMINAL_SLOT_MS
}

export function deriveThroughput(samples: readonly PerformanceSample[]): { tps: number; nonVoteTps: number } {
  let secs = 0
  let tx = 0
  let nonVote = 0
  for (const s of samples) {
    secs += s.samplePeriodSecs
    tx += s.numTransactions
    nonVote += s.numNonVoteTransactions
  }
  return secs > 0 ? { tps: tx / secs, nonVoteTps: nonVote / secs } : { tps: 0, nonVoteTps: 0 }
}

/**
 * Network execution-quality score (0-100).
 *   55%  slot cadence  — full marks up to 450 ms/slot, linear decay to 0 at 1 000 ms
 *   20%  RPC latency   — full marks up to 400 ms, linear decay to 0 at 2 500 ms
 *   25%  node health   — getHealth == "ok"
 */
export function scoreChain(input: { slotTimeMs: number; rpcLatencyMs: number; healthy: boolean }): number {
  const slot = input.slotTimeMs <= 450 ? 1 : 1 - clamp01((input.slotTimeMs - 450) / 550)
  const latency = input.rpcLatencyMs <= 400 ? 1 : 1 - clamp01((input.rpcLatencyMs - 400) / 2100)
  const health = input.healthy ? 1 : 0
  return round(100 * (0.55 * slot + 0.2 * latency + 0.25 * health), 1)
}

export function toProbeAccount(address: string, account: AccountInfoValue | null): ProbeAccount {
  if (!account) {
    return { address, exists: false, owner: null, lamports: null, space: null, mint: null }
  }
  let mint: ParsedMint | null = null
  if (account.owner === TOKEN_PROGRAM_ID || account.owner === TOKEN_2022_PROGRAM_ID) {
    try {
      mint = parseMintAccount(account.owner, account.data)
    } catch {
      mint = null // owned by the token program but not a mint (e.g. a token account)
    }
  }
  return {
    address,
    exists: true,
    owner: account.owner,
    lamports: account.lamports,
    space: account.space,
    mint,
  }
}

export interface TelemetryParts {
  rpcUrl: string
  observedAt: string
  origin: SolanaTelemetry['origin']
  slot: number
  epoch: EpochInfo
  samples: readonly PerformanceSample[]
  healthy: boolean
  rpcLatencyMs: number
  probe: ProbeAccount | null
}

export function buildTelemetry(p: TelemetryParts): SolanaTelemetry {
  const slotTimeMs = deriveSlotTimeMs(p.samples)
  const { tps, nonVoteTps } = deriveThroughput(p.samples)
  return {
    cluster: inferCluster(p.rpcUrl),
    endpoint: sanitizeEndpoint(p.rpcUrl),
    origin: p.origin,
    observedAt: p.observedAt,
    slot: p.slot,
    epoch: p.epoch.epoch,
    slotIndex: p.epoch.slotIndex,
    slotsInEpoch: p.epoch.slotsInEpoch,
    epochProgressPct: round((p.epoch.slotIndex / Math.max(1, p.epoch.slotsInEpoch)) * 100, 1),
    blockHeight: p.epoch.blockHeight,
    slotTimeMs: round(slotTimeMs, 0),
    tps: round(tps, 0),
    nonVoteTps: round(nonVoteTps, 0),
    healthy: p.healthy,
    rpcLatencyMs: round(p.rpcLatencyMs, 0),
    probe: p.probe,
    chainScore: scoreChain({ slotTimeMs, rpcLatencyMs: p.rpcLatencyMs, healthy: p.healthy }),
  }
}

export interface FetchTelemetryOptions extends RpcOptions {
  rpcUrl?: string
  probeAddress?: string
  observedAt?: string
}

/**
 * Pulls slot, epoch, throughput, health and probe-account telemetry in parallel.
 * Throws a `SolanaRpcError` if the *core* calls (slot / epoch / samples) fail —
 * health and probe are best-effort and degrade gracefully.
 */
export async function fetchSolanaTelemetry(opts: FetchTelemetryOptions = {}): Promise<SolanaTelemetry> {
  const rpcUrl = opts.rpcUrl?.trim() || DEFAULT_RPC_URL
  const probeAddress = opts.probeAddress ?? WSOL_MINT
  const rpc = (method: string, params: unknown[]): Promise<unknown> => rpcCall(rpcUrl, method, params, opts)

  const t0 = now()
  const slotPromise = rpc('getSlot', [{ commitment: 'confirmed' }]).then((p) => ({
    slot: parseSlot(p),
    latencyMs: now() - t0,
  }))

  const [slotRes, epoch, samples, healthy, probe] = await Promise.all([
    slotPromise,
    rpc('getEpochInfo', [{ commitment: 'confirmed' }]).then(parseEpochInfo),
    rpc('getRecentPerformanceSamples', [4]).then(parsePerformanceSamples),
    rpc('getHealth', [])
      .then(parseHealth)
      .catch((err: unknown) => {
        if (err instanceof HttpAbortError) throw err
        return true // method unsupported by this provider — do not penalise
      }),
    rpc('getAccountInfo', [probeAddress, { encoding: 'base64', commitment: 'confirmed' }])
      .then((p) => toProbeAccount(probeAddress, parseAccountInfo(p)))
      .catch((err: unknown) => {
        if (err instanceof HttpAbortError) throw err
        return null
      }),
  ])

  return buildTelemetry({
    rpcUrl,
    observedAt: opts.observedAt ?? new Date().toISOString(),
    origin: 'live',
    slot: slotRes.slot,
    epoch,
    samples,
    healthy,
    rpcLatencyMs: slotRes.latencyMs,
    probe,
  })
}

/** One-line description of why an RPC failure happened, for UI / logs. */
export function describeRpcFailure(err: unknown): string {
  if (err instanceof SolanaRpcError) {
    switch (err.kind) {
      case 'timeout':
        return 'Solana RPC timed out'
      case 'http':
        return `Solana RPC rejected the request (${err.message})`
      case 'rpc':
        return `Solana RPC error: ${err.message}`
      case 'parse':
        return `Unexpected Solana RPC payload: ${err.message}`
      default:
        return 'Solana RPC unreachable'
    }
  }
  return err instanceof Error ? err.message : 'Solana RPC failed'
}
