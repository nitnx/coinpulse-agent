# CoinPulseAgent

Autonomous Solana Long-Tail Token & Liquidity Anomaly AI Agent (powered by CoinGecko API + Solana Devnet RPC).

## How CoinGecko API is Used
Fetches Solana long-tail token price, 24h volume, FDV, and market-cap telemetry via CoinGecko `/api/v3` (with optional `VITE_COINGECKO_API_KEY` in `.env.example` and deterministic offline snapshot fallback).

## How Solana is Used
Queries Solana Devnet RPC (`https://api.devnet.solana.com`) for live slot/account telemetry and scores Solana DePIN, LST, and memecoin liquidity regimes.

## Setup
```bash
cp .env.example .env
npm install
npm test
npm run dev
```

Data provided by CoinGecko.
