import { describe, expect, it, vi } from 'vitest'
import {
  base58Decode,
  base58Encode,
  buildTelemetry,
  deriveSlotTimeMs,
  deriveThroughput,
  encodeMintAccount,
  fetchSolanaTelemetry,
  inferCluster,
  parseAccountInfo,
  parseEpochInfo,
  parseHealth,
  parseMintAccount,
  parsePerformanceSamples,
  parseSlot,
  parseTokenLargestAccounts,
  sanitizeEndpoint,
  scoreChain,
  SolanaRpcError,
  toProbeAccount,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  topHolderShare,
  WSOL_MINT,
} from './solana'
import {
  jsonResponse,
  RPC_ACCOUNT_MISSING,
  RPC_EPOCH_INFO,
  RPC_HEALTH_BEHIND,
  RPC_HEALTH_OK,
  RPC_PERF_SAMPLES,
  RPC_SLOT,
  RPC_WSOL_ACCOUNT,
} from './test-fixtures'

describe('Solana RPC payload parsing (real devnet payloads)', () => {
  it('parses getSlot and getEpochInfo', () => {
    expect(parseSlot(RPC_SLOT)).toBe(528720312)
    const e = parseEpochInfo(RPC_EPOCH_INFO)
    expect(e).toMatchObject({ epoch: 1223, slotIndex: 384469, slotsInEpoch: 432000, absoluteSlot: 528720469 })
    expect(e.blockHeight).toBe(515785982)
  })

  it('derives slot cadence and throughput from performance samples', () => {
    const samples = parsePerformanceSamples(RPC_PERF_SAMPLES)
    expect(samples).toHaveLength(3)
    // 180 s / 747 slots ≈ 240.96 ms per slot
    expect(deriveSlotTimeMs(samples)).toBeCloseTo(180_000 / 747, 6)
    const { tps, nonVoteTps } = deriveThroughput(samples)
    expect(tps).toBeCloseTo((6311 + 6195 + 5273) / 180, 6)
    expect(nonVoteTps).toBeCloseTo(tps, 6)
  })

  it('decodes the real wrapped-SOL mint account and its authorities', () => {
    const account = parseAccountInfo(RPC_WSOL_ACCOUNT)
    expect(account).not.toBeNull()
    expect(account?.owner).toBe(TOKEN_PROGRAM_ID)
    expect(account?.space).toBe(82)
    const mint = parseMintAccount(account!.owner, account!.data)
    expect(mint).toMatchObject({
      program: 'spl-token',
      decimals: 9,
      isInitialized: true,
      mintAuthority: null,
      freezeAuthority: null,
      supplyRaw: '0',
    })
  })

  it('round-trips mint fixtures (base58 authorities, u64 supply, Token-2022 owner)', () => {
    const authority = base58Encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256))
    const freeze = base58Encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256))
    const data = encodeMintAccount({
      mintAuthority: authority,
      freezeAuthority: freeze,
      supplyRaw: 18_446_744_073_709_551_615n, // u64::MAX — must survive without float rounding
      decimals: 6,
    })
    const mint = parseMintAccount(TOKEN_2022_PROGRAM_ID, data)
    expect(mint.program).toBe('token-2022')
    expect(mint.mintAuthority).toBe(authority)
    expect(mint.freezeAuthority).toBe(freeze)
    expect(mint.supplyRaw).toBe('18446744073709551615')
    expect(base58Decode(authority)).toHaveLength(32)
  })

  it('surfaces RPC errors, malformed envelopes and unhealthy nodes distinctly', () => {
    expect(() => parseSlot({ jsonrpc: '2.0', error: { code: -32602, message: 'Invalid params' }, id: 1 })).toThrow(
      /Invalid params/,
    )
    expect(() => parseSlot({ jsonrpc: '2.0', result: 'nope', id: 1 })).toThrow(SolanaRpcError)
    expect(() => parseSlot('garbage')).toThrow(/not an object/)
    expect(() => parsePerformanceSamples({ jsonrpc: '2.0', result: [{ numSlots: 0 }], id: 1 })).toThrow(/No usable/)
    expect(parseHealth(RPC_HEALTH_OK)).toBe(true)
    expect(parseHealth(RPC_HEALTH_BEHIND)).toBe(false) // -32005 means "behind", not "broken"
    expect(parseAccountInfo(RPC_ACCOUNT_MISSING)).toBeNull()
    expect(toProbeAccount(WSOL_MINT, null).exists).toBe(false)
  })

  it('rejects non-base64 account encodings and truncated mints', () => {
    const jsonParsed = {
      jsonrpc: '2.0',
      result: { context: { slot: 1 }, value: { data: { program: 'spl-token' }, owner: TOKEN_PROGRAM_ID, lamports: 1 } },
      id: 1,
    }
    expect(() => parseAccountInfo(jsonParsed)).toThrow(/base64/)
    expect(() => parseMintAccount(TOKEN_PROGRAM_ID, btoa('too short'))).toThrow(/too short/)
  })

  it('computes top-holder concentration in exact integer arithmetic', () => {
    const payload = {
      jsonrpc: '2.0',
      result: {
        context: { slot: 1 },
        value: [
          { address: 'a', amount: '4000', decimals: 6, uiAmount: 0.004 },
          { address: 'b', amount: '2500', decimals: 6, uiAmount: 0.0025 },
          { address: 'c', amount: '500', decimals: 6, uiAmount: 0.0005 },
        ],
      },
      id: 1,
    }
    const accounts = parseTokenLargestAccounts(payload)
    expect(topHolderShare(accounts, '10000', 2)).toBe(65)
    expect(topHolderShare(accounts, '10000', 10)).toBe(70)
    expect(topHolderShare(accounts, '0')).toBe(0)
  })
})

describe('Solana telemetry scoring', () => {
  it('scores chain health monotonically in slot time, latency and health', () => {
    const best = scoreChain({ slotTimeMs: 241, rpcLatencyMs: 120, healthy: true })
    const slow = scoreChain({ slotTimeMs: 700, rpcLatencyMs: 120, healthy: true })
    const laggy = scoreChain({ slotTimeMs: 241, rpcLatencyMs: 1800, healthy: true })
    const sick = scoreChain({ slotTimeMs: 241, rpcLatencyMs: 120, healthy: false })
    expect(best).toBe(100)
    expect(slow).toBeLessThan(best)
    expect(laggy).toBeLessThan(best)
    expect(sick).toBe(75)
    expect(scoreChain({ slotTimeMs: 5000, rpcLatencyMs: 9000, healthy: false })).toBe(0)
  })

  it('never leaks API keys embedded in RPC URLs', () => {
    expect(sanitizeEndpoint('https://mainnet.helius-rpc.com/?api-key=SECRET123')).toBe('mainnet.helius-rpc.com')
    expect(sanitizeEndpoint('not a url')).toBe('invalid-url')
    expect(inferCluster('https://api.devnet.solana.com')).toBe('devnet')
    expect(inferCluster('https://api.mainnet-beta.solana.com')).toBe('mainnet-beta')
    expect(inferCluster('https://rpc.example.com')).toBe('custom')
    const t = buildTelemetry({
      rpcUrl: 'https://mainnet.helius-rpc.com/?api-key=SECRET123',
      observedAt: '2026-12-02T00:00:00.000Z',
      origin: 'live',
      slot: 1,
      epoch: parseEpochInfo(RPC_EPOCH_INFO),
      samples: parsePerformanceSamples(RPC_PERF_SAMPLES),
      healthy: true,
      rpcLatencyMs: 90,
      probe: null,
    })
    expect(JSON.stringify(t)).not.toContain('SECRET123')
  })

  it('fetches live telemetry through an injected fetch and tolerates a failing health probe', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string }
      switch (method) {
        case 'getSlot':
          return jsonResponse(RPC_SLOT)
        case 'getEpochInfo':
          return jsonResponse(RPC_EPOCH_INFO)
        case 'getRecentPerformanceSamples':
          return jsonResponse(RPC_PERF_SAMPLES)
        case 'getAccountInfo':
          return jsonResponse(RPC_WSOL_ACCOUNT)
        default: // getHealth unsupported by this provider
          return jsonResponse({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id: 1 })
      }
    })
    const t = await fetchSolanaTelemetry({ fetchImpl, observedAt: '2026-12-02T00:00:00.000Z' })
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    expect(t).toMatchObject({ cluster: 'devnet', origin: 'live', slot: 528720312, epoch: 1223, healthy: true })
    expect(t.probe?.mint?.decimals).toBe(9)
    expect(t.slotTimeMs).toBe(241)
    expect(t.chainScore).toBeGreaterThan(95)
  })

  it('fails loudly when a core RPC call fails (so the pipeline can fall back)', async () => {
    const fetchImpl = vi.fn(async () => new Response('Too Many Requests', { status: 429 }))
    await expect(fetchSolanaTelemetry({ fetchImpl })).rejects.toMatchObject({ kind: 'http', code: 429 })
  })
})
