# CoinPulseAgent — Submission

**Track:** Long Tail: A Solana Hackathon — AI Agents with CoinGecko Data (Superteam Earn)
**Builder:** [nitnx](https://github.com/nitnx)

| | |
| --- | --- |
| Live demo | https://nitnx.github.io/coinpulse-agent/ |
| Source (MIT) | https://github.com/nitnx/coinpulse-agent |
| Stack | TypeScript · Vite · React · Vitest |
| API keys required | **None** (optional free CoinGecko Demo key via `VITE_COINGECKO_API_KEY`) |

## One-liner

An autonomous agent that tells you whether a Solana long-tail volume spike is real demand or a liquidity trap — and shows its work.

## The problem

In the long tail, volume is the loudest signal and the least trustworthy one. A token trading 8× its normal volume on a book that
holds 0.3 % of its FDV looks like momentum on a chart and behaves like a trap when you try to exit. Most dashboards show the spike;
few cross-check it against depth, float, volatility regime, on-chain authority posture and the health of the chain you would be
executing on.

## What it does

For every token in a cohort the agent runs an **observe → measure → detect → overlay → weigh → decide** loop and records each
step as a structured reasoning-trace entry:

1. **Liquidity-to-FDV** — log-scaled depth score.
2. **24h volume z-score** — against the token's own 14-day history (fallback: robust cohort z-score), flagged as spike / dry-up.
3. **Volatility regime** — realised vol from the 168-point hourly sparkline and its ratio to the prior-week baseline: compressed / normal / expanding / turbulent.
4. **Solana RPC telemetry** — slot cadence, TPS, RPC latency, node health and a decoded SPL mint account → mint / freeze authority and holder concentration.
5. **Float quality and risk-adjusted momentum.**
6. **Overlays** — LST yield divergence (APY z-score × NAV premium).
7. **Decision** — `ACCUMULATE / WATCHLIST / NEUTRAL / REDUCE / AVOID` with a position cap, volatility stop, triggers that would change the call, and invalidation levels.

The UI exposes this as an interactive **Long-Tail Signal Radar**, a **Volume–Liquidity Scatter** with trap / depth-backed-spike
zones, a ranked leaderboard, the full reasoning trace for the selected token, live Solana telemetry, and **JSON / Markdown
brief export**.

## How it uses CoinGecko

- `/coins/markets` (category lenses: DePIN ∩ Solana, LSTs ∩ Solana, Solana Meme) for price, market cap, **FDV**, volume, high/low, 1h/24h/7d change and the **hourly 7-day sparkline**.
- `/coins/{id}/market_chart` for **daily volume history**, the baseline of the volume-spike z-score.
- Free-tier aware: response cache, a 3-call history budget, abort-on-429, typed errors → readable fallback reasons.
- Attribution per CoinGecko's guide: text credit linking to `coingecko.com/en/api` in the header, footer and every export — and snapshot figures are explicitly **not** attributed to CoinGecko.

## How it uses Solana

- JSON-RPC (`getSlot`, `getEpochInfo`, `getRecentPerformanceSamples`, `getHealth`, `getAccountInfo`) against devnet by default (configurable).
- A hand-written **SPL Token / Token-2022 mint decoder** (exact u64 supply, base58 authorities) used for both live probe accounts and the on-chain integrity factor.
- A 0–100 **execution-quality score** that gates new entries when the network is degraded.

## What makes it different

- **Trap-aware, not just anomaly-aware.** A spike only counts as an opportunity if depth, float, volatility and on-chain posture back it; otherwise it is flagged `THIN_BOOK_SPIKE` and can be hard-blocked.
- **Auditable.** Every score decomposes into a trace; the methodology and thresholds ship inside every export.
- **Deterministic & offline-first.** Identical input → byte-identical report (dataset digest included). The app renders instantly from a snapshot; Live mode upgrades it, and each data source degrades independently with an explicit reason.
- **Honest about data.** Presets are labelled synthetic, memecoin preset tokens are fictional, live liquidity is a flagged proxy, and unverifiable on-chain checks are flagged rather than guessed.

## Demo walkthrough (≈ 60 s)

1. Open the live demo — it renders instantly from the *Solana DePIN Long-Tail* snapshot.
2. In the scatter, find **SHDW** in the red *thin-book trap* zone (volume z ≈ +6σ on 0.37 % liquidity/FDV) and **HONEY** in the green zone; click each and read the reasoning trace.
3. Switch to **Memecoin Volatility Trap**: four tokens are hard-blocked for an active mint authority on a thin book, and nothing may `ACCUMULATE` while the chain is congested.
4. Switch to **LST Yield Divergence** and open **INF** / **pSOL** to see the yield overlays.
5. Toggle **Live data**: CoinGecko + Solana RPC are fetched in the background; if anything fails the snapshot stays on screen and the reason is shown.
6. **Export JSON / Markdown** from the brief panel.

## Engineering quality

- 77 Vitest tests (engine, adapters, fallback paths, exports, chart geometry, UI smoke), `tsc --strict` with `noUncheckedIndexedAccess`.
- Solana parsers tested against **real devnet payloads**; mutation-checked (changing thresholds fails the decision tests).
- Accessible UI: skip link, labelled landmarks, keyboard-operable charts, reduced-motion support.

## Known limitations

- The engine is a deterministic rule-based agent — **there is no LLM** in the loop (by design: reproducibility and auditability).
- Preset data is synthetic; DePIN / LST names are real but all figures are illustrative.
- Live liquidity is a depth *proxy* — `/coins/markets` does not expose pool reserves.
- Live rows have no mint addresses, so per-token authority checks apply to snapshot tokens only; live tokens are flagged `ONCHAIN_UNVERIFIED`.
- The keyless CoinGecko tier is aggressively rate-limited; the app degrades gracefully but a Demo key gives a smoother live experience.
- Default RPC is devnet, so network telemetry reflects devnet unless `VITE_SOLANA_RPC_URL` points at mainnet.

## Roadmap

- CoinGecko on-chain (pool-reserve) endpoints for true liquidity-to-FDV in live mode.
- Resolve Solana mint addresses for live tokens and run authority / holder checks via `getAccountInfo` + `getTokenLargestAccounts`.
- Optional LLM narrator layered *on top of* the deterministic trace (never replacing it).
- Scheduled scans with alerting on new `THIN_BOOK_SPIKE` / `ACCUMULATE` transitions.

## Disclaimer & independence

Research tooling only — not financial advice. This project is independent and is not affiliated with, endorsed by, or an official partner of CoinGecko or Solana Foundation.
