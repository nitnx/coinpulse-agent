/**
 * Build-time configuration (Vite inlines `VITE_*` variables).
 * Both are optional: without them the app uses the keyless public CoinGecko API and Solana devnet.
 */
import { DEFAULT_RPC_URL } from '../engine/solana'

export interface AppEnv {
  coingeckoApiKey: string
  solanaRpcUrl: string
}

export function readEnv(env: Record<string, unknown> = import.meta.env): AppEnv {
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  return {
    coingeckoApiKey: str(env.VITE_COINGECKO_API_KEY),
    solanaRpcUrl: str(env.VITE_SOLANA_RPC_URL) || DEFAULT_RPC_URL,
  }
}
