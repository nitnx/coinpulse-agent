# CoinPulseAgent

**Autonomous Solana long-tail token & liquidity anomaly agent — powered by the CoinGecko API and Solana JSON-RPC.**

[**Live demo →**](https://nitnx.github.io/coinpulse-agent/) · [Submission notes](./SUBMISSION.md) · MIT licensed

Built for *Long Tail: A Solana Hackathon — AI Agents with CoinGecko Data* (Superteam Earn).

CoinPulseAgent scans Solana long-tail tokens and answers one question: **is this volume spike real demand, or a trap?**
For every token it scores liquidity depth against FDV, detects 24h volume anomalies with z-scores, classifies the
volatility regime, folds in Solana RPC telemetry, and produces an auditable **reasoning trace** and a
**risk-adjusted action brief** (action, position cap, volatility stop, triggers, invalidation levels).

> **About the "AI agent".** The engine is a deterministic, rule-based agent: an observe → measure → detect → weigh → decide
> loop with a full trace, **no LLM calls and no randomness**. Identical input always yields a byte-identical report, which is
> what makes it testable, exportable and safe to run with zero API keys.

## Features

- **Deterministic agent engine** (`src/engine/agent.ts`) — six factor scores, a separate risk composite, a catalyst gate and a congestion gate.
- **Long-Tail Signal Radar** — interactive SVG radar of the six factors, with the cohort median overlaid and animated token-to-token morphing.
- **Volume–Liquidity Scatter** — log-scaled liquidity/FDV against volume z-score, with *thin-book trap* and *depth-backed spike* zones, collision-aware labels, tooltips and full keyboard support.
- **Three presets** — *Solana DePIN Long-Tail*, *LST Yield Divergence*, *Memecoin Volatility Trap*.
- **Live toggle with instant deterministic fallback** — the snapshot renders immediately; live CoinGecko + Solana RPC data swaps in on success, and each source degrades independently with an explicit reason (rate limit, timeout, offline…).
- **Exports** — JSON (full structured report) and Markdown brief (tables, per-token briefs, reasoning traces, methodology), plus copy-to-clipboard.
- **CoinGecko attribution** in the header badge, the footer and every Markdown export.
- Accessible by design: skip link, labelled landmarks, radio-group presets, keyboard-operable chart bubbles, `prefers-reduced-motion` respected.

## Quick start

```bash
git clone https://github.com/nitnx/coinpulse-agent.git
cd coinpulse-agent
cp .env.example .env     # optional — the app works with no keys at all
npm install
npm run dev              # http://localhost:5173/coinpulse-agent/
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm test` | Vitest — 77 tests across engine, adapters, exports and UI |
| `npm run build` | `tsc --noEmit` type-check, then a production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm run deploy` | Publish `dist/` to GitHub Pages (`npx gh-pages -d dist`) |

### Configuration (`.env`, all optional)

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_COINGECKO_API_KEY` | *(empty)* | A free CoinGecko **Demo** key. Sent as `x-cg-demo-api-key` to lift the keyless public rate limit. |
| `VITE_SOLANA_RPC_URL` | `https://api.devnet.solana.com` | JSON-RPC endpoint for slot / epoch / throughput / account telemetry. Only the host is ever displayed or exported. |

> `VITE_*` variables are inlined into the client bundle. **Only put a free Demo key here — never a paid or private key.**

## How the CoinGecko API is used

All CoinGecko access lives in [`src/engine/coingecko.ts`](./src/engine/coingecko.ts) (public `api.coingecko.com/api/v3`, optional Demo key header).

| Endpoint | Used for |
| --- | --- |
| `GET /coins/markets?category=…&sparkline=true&price_change_percentage=1h,24h,7d` | Price, market cap, **FDV**, 24h volume, 24h high/low, 1h/24h/7d change and the **168-point hourly sparkline** (realised volatility and regime detection). |
| `GET /coins/{id}/market_chart?days=14&interval=daily` | **14 days of daily volume** — the baseline for the volume-spike z-score (current day dropped so "today" never pollutes its own baseline). |

Each preset maps to a CoinGecko *lens*: **DePIN** ∩ **Solana Ecosystem**, **Liquid Staking Tokens** ∩ **Solana Ecosystem**, and **Solana Meme** categories. Rows are filtered to the long tail ($2M–$2B market cap, ≥$50K volume, no pegged assets) and the 14 most-traded are scored.

Engineering for the free tier (which really does return HTTP 429 after only a handful of calls):

- 2-minute in-memory response cache, so toggling presets does not burn the budget.
- A strict history budget — at most 3 extra `market_chart` calls, sequential, abandoned after the first 429.
- Tolerant parsing — malformed rows are skipped, never fatal.
- Every failure maps to a typed error and then to a human-readable reason shown in the UI; the app falls back to the snapshot and keeps working.

**Live-mode liquidity is a proxy.** `/coins/markets` does not expose DEX pool reserves, so live rows use a documented depth proxy: 25 % of the market-cap-capped volume, haircut by the 24h high/low range (and re-based on the *baseline* volume when history is available, so a spike cannot inflate its own liquidity estimate). Such tokens carry a `LIQUIDITY_PROXY` flag and a confidence penalty. Snapshots use pool-reserve-style values.

## How Solana is used

All Solana access lives in [`src/engine/solana.ts`](./src/engine/solana.ts) (plain JSON-RPC over `fetch`, no SDK).

| RPC method | Used for |
| --- | --- |
| `getSlot`, `getEpochInfo` | Current slot, epoch, epoch progress, block height. |
| `getRecentPerformanceSamples` | **Slot cadence** (Σ seconds ÷ Σ slots) and **TPS / non-vote TPS**. |
| `getHealth` | Node health (`-32005` is parsed as "behind", not "broken"). |
| `getAccountInfo` (base64) | **Account telemetry**: the wrapped-SOL mint is decoded with a hand-written **SPL Token / Token-2022 mint decoder** (mint authority, freeze authority, supply as an exact u64, decimals). |
| `getTokenLargestAccounts` *(parser)* | Top-10 holder concentration, computed in exact integer arithmetic. |

These feed an **execution-quality score (0–100)**: 55 % slot cadence, 20 % RPC latency, 25 % node health. It becomes part of the on-chain factor (35 % chain, 65 % token-level authority posture) and **gates entries**: below 60 the agent will not issue `ACCUMULATE`. The memecoin preset ships a congested-chain snapshot to demonstrate exactly this.

The mint decoder is exercised end to end: preset tokens embed base64 mint accounts that the agent parses with the *same code path* as live RPC data — so an active mint authority or freeze authority is detected from decoded bytes, not from a hard-coded boolean. Tests use **real payloads captured from devnet**.

Not done (and flagged as such in the UI): per-token mint checks for *live* CoinGecko rows, because `/coins/markets` carries no mint addresses and the default endpoint is devnet. Those rows get an `ONCHAIN_UNVERIFIED` flag and a neutral prior.

## How the agent scores

Six factors, each 0–100 (higher = more favourable), blended with fixed weights:

| Factor | Weight | Definition |
| --- | ---: | --- |
| Liquidity depth | 0.24 | log-scaled liquidity ÷ FDV: ≤ 0.05 % → 0, ≥ 10 % → 100 |
| Volume flow | 0.18 | 50 + 50·tanh(z / 2.5) of the 24h volume z-score |
| Volatility calm | 0.14 | 24 h realised vol and its ratio to the prior-week baseline |
| On-chain integrity | 0.16 | 35 % Solana execution score + 65 % mint-authority / freeze / top-10-holder posture |
| Float quality | 0.12 | circulating share of FDV (unlock overhang) |
| Momentum | 0.16 | 7 d return ÷ weekly volatility, via tanh |

**Volume anomaly (z-score).** Against the token's *own* ≥ 7-day history: `z = (ln V − mean ln Hist) / max(σ, 0.15)`. Without history, a robust median/MAD z-score of `ln(volume ÷ market cap)` against the cohort. `z ≥ 2` = spike, `z ≤ −1.5` = dry-up; the method used is shown on every token.

**Risk** (0–100) = 0.34·illiquidity + 0.24·volatility + 0.20·on-chain + 0.12·float + 0.10·pump-on-thin-book (+ wash-trade penalty, + overlay deltas).
**Risk-adjusted score** = `signal × (1 − 0.6 × risk / 100)`.

**Action ladder:** `AVOID` if risk ≥ 72, or an active mint authority on a thin (< 0.5 % of FDV) book · `REDUCE` if risk ≥ 50 · `ACCUMULATE` if risk-adjusted ≥ 56 **and a catalyst exists** (volume z ≥ 1.5, a positive overlay, or momentum ≥ 65) **and the chain is healthy** · `WATCHLIST` for spikes or solid-but-uncatalysed setups · else `NEUTRAL`.
**Sizing** = 0.5 % sleeve risk budget ÷ (1.5 × daily volatility stop), scaled by confidence and (1 − risk), capped at 8 % of the long-tail sleeve.

**LST overlay.** Cross-sectional APY z-scores combined with NAV premium/discount (bps) produce *yield divergence (+)*, *rich vs carry (−)* and *NAV dislocation* overlays.

All constants live in one `SCORING` object and are written into every export under `methodology`.

## Presets and data honesty

| Preset | Story |
| --- | --- |
| **Solana DePIN Long-Tail** | Healthy volume expansion on real depth (HONEY, NATIX) vs a thin-book spike (SHDW), an unlock overhang (IO) and dormant books (MOBILE, IOT). |
| **LST Yield Divergence** | Same underlying, different carry: INF and laineSOL show positive yield divergence; pSOL is rich vs its yield; vSOL has a NAV dislocation. |
| **Memecoin Volatility Trap** | Parabolic volume on empty books with open mint keys and concentrated holders, on a congested chain — nothing is allowed to `ACCUMULATE`. |

**The preset figures are synthetic.** Each token is a compact spec expanded by a seeded PRNG into a full CoinGecko-shaped snapshot (168 hourly prices, 14 days of volume, mint fixtures). DePIN and LST presets reuse real project *names* for recognisability with illustrative numbers; the **memecoin preset uses fictional tokens** so that no real asset is ever implicated by an invented risk attribute. The UI and every export say so, and snapshot data is never presented as CoinGecko data.

## Architecture

```
src/
  engine/            pure, framework-free, fully unit-tested
    agent.ts         scoring, anomaly detection, overlays, action briefs, reasoning traces
    coingecko.ts     markets / market_chart adapter, long-tail filter, depth proxy, cache, enrichment
    solana.ts        JSON-RPC transport, payload parsers, SPL mint decoder/encoder, telemetry + scoring
    pipeline.ts      live-or-fallback orchestration (sources degrade independently)
    presets.ts       the three deterministic scenarios (seeded generation)
    exporters.ts     JSON + Markdown briefs
    stats.ts prng.ts format.ts http.ts types.ts
  components/        Header, ControlDeck, BriefHero, RadarPanel, ScatterPanel, Leaderboard, ActionCard, TraceTimeline, TelemetryPanel, Footer
  hooks/             useAgentSession (data lifecycle), useTween (radar morphing)
  lib/               chart geometry, download/clipboard, env
```

## Testing

```bash
npm test
```

77 Vitest tests in 9 files: z-score / robust-z maths, signal scoring and decision ladder per preset, volume-anomaly detection (history, cohort and no-baseline paths), Solana payload parsing against real devnet responses, SPL mint round-trips (including `u64::MAX` supply), CoinGecko parsing / rate-limit / cache / enrichment, **fallback behaviour** (429, partial outage, total outage, timeout, abort), JSON and Markdown exports, determinism, chart geometry and UI smoke tests (preset switching, keyboard selection, live-failure degradation, export downloads).

## Deployment

The site is built with `base: '/coinpulse-agent/'` and published to GitHub Pages from the `gh-pages` branch:

```bash
npm run build && npx --yes gh-pages -d dist
```

## Attribution

Market data in Live mode is **[Powered by CoinGecko API](https://www.coingecko.com/en/api?utm_source=coinpulse-agent&utm_medium=referral)**.
The attribution is displayed in the app header (with a LIVE / SNAPSHOT state so snapshot figures are never attributed to CoinGecko), in the footer, and in every exported Markdown brief.
This project is independent: it is **not** affiliated with, endorsed by, or an official partner of CoinGecko.

## Disclaimer

Research tooling only. Outputs are rule-based signals on public data, not financial advice. Long-tail tokens can lose most of their value without warning.

## License

[MIT](./LICENSE) © 2026 nitnx
