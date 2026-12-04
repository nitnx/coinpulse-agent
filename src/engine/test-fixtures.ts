/**
 * Shared test fixtures. The Solana payloads below were captured verbatim from api.devnet.solana.com,
 * so the parsers are exercised against what the network really returns.
 */

export const RPC_SLOT = { jsonrpc: '2.0', result: 528720312, id: 1 }

export const RPC_EPOCH_INFO = {
  jsonrpc: '2.0',
  result: {
    absoluteSlot: 528720469,
    blockHeight: 515785982,
    epoch: 1223,
    slotIndex: 384469,
    slotsInEpoch: 432000,
    transactionCount: 20048451925,
  },
  id: 2,
}

export const RPC_PERF_SAMPLES = {
  jsonrpc: '2.0',
  result: [
    { numNonVoteTransactions: 6311, numSlots: 249, numTransactions: 6311, samplePeriodSecs: 60, slot: 528720258 },
    { numNonVoteTransactions: 6195, numSlots: 250, numTransactions: 6195, samplePeriodSecs: 60, slot: 528720009 },
    { numNonVoteTransactions: 5273, numSlots: 248, numTransactions: 5273, samplePeriodSecs: 60, slot: 528719759 },
  ],
  id: 3,
}

export const RPC_HEALTH_OK = { jsonrpc: '2.0', result: 'ok', id: 1 }
export const RPC_HEALTH_BEHIND = {
  jsonrpc: '2.0',
  error: { code: -32005, message: 'Node is unhealthy', data: { numSlotsBehind: 1500 } },
  id: 1,
}

/** Real `getAccountInfo` (base64) for the wrapped-SOL mint on devnet. */
export const RPC_WSOL_ACCOUNT = {
  jsonrpc: '2.0',
  result: {
    context: { apiVersion: '4.5.0-rc.1', slot: 528720473 },
    value: {
      data: [
        'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
        'base64',
      ],
      executable: false,
      lamports: 1512418951450,
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      rentEpoch: 18446744073709551615,
      space: 82,
    },
  },
  id: 4,
}

export const RPC_ACCOUNT_MISSING = {
  jsonrpc: '2.0',
  result: { context: { slot: 1 }, value: null },
  id: 4,
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** CoinGecko-shaped `/coins/markets` row with a synthetic but plausible 168-point sparkline. */
export function marketRow(
  id: string,
  opts: { mcap?: number; vol?: number; price?: number; fdv?: number | null; change7d?: number } = {},
): Record<string, unknown> {
  const price = opts.price ?? 0.5
  const spark = Array.from({ length: 168 }, (_, i) => price * (1 + 0.01 * Math.sin(i / 5) + i * 0.0001))
  return {
    id,
    symbol: id.slice(0, 4),
    name: id.toUpperCase(),
    image: `https://coin-images.coingecko.com/${id}.png`,
    current_price: price,
    market_cap: opts.mcap ?? 40_000_000,
    market_cap_rank: 500,
    fully_diluted_valuation: opts.fdv === undefined ? 60_000_000 : opts.fdv,
    total_volume: opts.vol ?? 2_000_000,
    high_24h: price * 1.04,
    low_24h: price * 0.96,
    price_change_percentage_24h: 1.2,
    price_change_percentage_1h_in_currency: 0.1,
    price_change_percentage_24h_in_currency: 1.2,
    price_change_percentage_7d_in_currency: opts.change7d ?? 4.5,
    sparkline_in_7d: { price: spark },
  }
}

export function marketsPayload(n = 7): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) =>
    marketRow(`token${i}`, { mcap: (20 + i * 6) * 1e6, vol: (1 + i * 0.4) * 1e6, price: 0.1 + i * 0.07 }),
  )
}

/** `/coins/{id}/market_chart` payload: 14 daily volume points + the in-progress window. */
export function chartPayload(base = 1_000_000): { total_volumes: [number, number][] } {
  return {
    total_volumes: Array.from({ length: 15 }, (_, i): [number, number] => [
      1_795_000_000_000 + i * 86_400_000,
      base * (1 + 0.15 * Math.sin(i)),
    ]),
  }
}
