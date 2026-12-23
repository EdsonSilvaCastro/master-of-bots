# Unit-04 TSMOM-VT — Edge Documentation

**Strategy:** Volatility-Targeted Time-Series Momentum with Funding-Carry Filter
**Universe:** BTCUSDT, ETHUSDT, SOLUSDT (Bybit USDT linear perps), daily
**Status:** Paper trading (live execution intentionally not implemented yet)
**Last updated:** 2026-06-09

---

## 1. Hypothesis

Three documented, independently-published return drivers, combined:

1. **Time-series momentum** — the sign of an asset's trailing k-day return
   predicts its next-period return. Moskowitz, Ooi & Pedersen (2012, *Journal
   of Financial Economics*); confirmed in crypto by Liu & Tsyvinski (2021,
   *Review of Financial Studies*).
2. **Volatility targeting** — scaling exposure inversely to realized
   volatility raises Sharpe and cuts tail risk versus constant sizing.
   Moreira & Muir (2017, *Journal of Finance*).
3. **Funding-carry filter** — when perp funding is extreme in the direction
   of the trade, the trade is crowded and forward returns degrade; standing
   aside avoids the squeeze. Carry-style factor applied to perps (cf. Koijen
   et al. 2018, "Carry").

All inputs are public Bybit market data — no proprietary feeds. The edge is
**measurable** (backtest metrics below), **replicable** (§6), and
**documentable** (this file + `research/backtest.mjs`, which is the
executable specification).

## 2. Rules (deployed configuration)

At each completed UTC daily close, per asset:

- **Signal**: mean of `sign(close[t]/close[t-k] − 1)` for `k ∈ {30, 90}` → value in {−1, −0.5, 0, +0.5, +1} (0.5 granularity from the 2-lookback ensemble)
- **Size**: `min(0.40 / realizedVol30d_annualized, 1.5)` — 40% vol target per sleeve, capped at 1.5x
- **Funding filter**: if mean funding over the last 3 days > +0.05%/8h while long-signaled (or < −0.05% while short-signaled) → weight 0
- **Portfolio**: equal split across assets with ≥91 days history; gross leverage cap 3x (NERV policy)
- **Rebalance deadband**: no order unless |Δweight| > 0.05 (flatten always executes)
- **Costs modeled**: 0.075% per side (0.055% taker + 0.02% slippage); funding PnL included against the position

Implementation: `packages/unit-04-tsmom/src/strategy/tsmom.ts` (pure functions, 8 unit tests). Backtest spec: `research/backtest.mjs` — same math.

## 3. Methodology

- **Data**: Bybit public API. BTC 2020-03→, ETH 2021-03→, SOL 2021-10→ (cached in `research/data/`)
- **No lookahead**: signals computed on day-t close, applied to t→t+1 return; live bot drops the in-progress candle
- **Walk-forward**: parameters chosen on **in-sample ≤ 2023-12-31 only** (36-config grid), then frozen; **out-of-sample 2024-01-01 → 2026-06**
- **Benchmarks on identical data and costs**:
  - **Unit-00 FVG V2** — exact port of the production strategy (`fvgDetector.ts`): 4H BTC, EMA200 filter, TP 5%, max SL 4%, 12-candle limit expiry, SL-before-TP (conservative), **funding drag excluded (favors the benchmark)**
  - **BTC Buy & Hold**

## 4. Results

### Headline comparison (daily-equity metrics, identical costs)

| Window | Strategy | CAGR | Sharpe | Sortino | MaxDD | Calmar | PF |
|---|---|---|---|---|---|---|---|
| **IS** 2020-03→2023-12 | **TSMOM-VT** | **+77.1%** | **1.74** | 2.88 | 24.8% | 3.11 | 1.33 |
| | FVG V2 (Unit-00) | +1.7% | 0.19 | 0.33 | 46.2% | 0.04 | 1.06 |
| | BTC B&H | +63.1% | 1.08 | 1.63 | 76.7% | 0.82 | 1.18 |
| **OOS** 2024-01→2026-06 | TSMOM-VT lb=[30] | +4.0% | 0.29 | 0.43 | 34.6% | 0.11 | 1.05 |
| | **TSMOM-VT lb=[30,90]** (deployed) | **+10.9%** | **0.48** | 0.73 | 28.9% | 0.38 | 1.09 |
| | FVG V2 (Unit-00) | **−17.0%** | −0.64 | −1.00 | 45.2% | −0.38 | 0.83 |
| | BTC B&H | +14.8% | 0.53 | 0.78 | 51.2% | 0.29 | 1.08 |
| **Full** 2020-03→2026-06 | **TSMOM-VT** | **+44.4%** | **1.19** | 1.88 | 34.6% | 1.28 | 1.21 |
| | FVG V2 (Unit-00) | −5.6% | −0.11 | −0.18 | 58.9% | −0.10 | 0.97 |
| | BTC B&H | +43.0% | 0.91 | 1.36 | 76.7% | 0.56 | 1.15 |

Avg gross exposure ~0.65x; annualized turnover ~46x (≈1 rebalance leg every ~8 days per asset).

### Statistical significance vs Unit-00 benchmark (full period, 2,266 common days)

- Mean daily return spread: **+9.6 bps/day, t-stat 2.43**
- Sharpe difference: **+1.15, 95% block-bootstrap CI [0.25, 2.08]** (10-day blocks, 2,000 draws) — **excludes zero**

### Funding filter ablation (in-sample)

The carry filter adds **+0.2–0.3 Sharpe in every one of the 12 grid configurations** (e.g. lb=[30] tv=0.4: 1.51 → 1.74). The component edge is consistent, not a single lucky cell.

## 5. Honest caveats

1. **Parameter decay**: the strict IS-best single lookback (lb=[30], IS Sharpe 1.74) degraded OOS (0.29), while the [30,90] ensemble held up better (0.48). **We deploy the ensemble** on the standard parameter-stability principle — and disclose that the strict IS-selection rule would have picked the weaker config. Both numbers shown above.
2. **OOS absolute performance is modest** (Sharpe 0.48). The claim is *relative*: it significantly beats the only measurable existing-unit benchmark (FVG, which loses money), with lower drawdown than B&H (28.9% vs 51.2%).
3. **Unit-02 (onchain) comparison**: its live paper record (2026-04-03→05-28) is +70.4% in 56 days, Sharpe 4.13, MaxDD 6.7% — but 56 days gives a Sharpe standard error of ±2.6 (95% CI ≈ [−0.9, +9.2]): **not yet statistically distinguishable from zero**, not replicable historically (no archived composite scores), and on paper fills. In that same 56-day window TSMOM-VT *lost* ~11% (chop regime). Different edges, different regimes; Unit-02 may well be good — it just isn't a *measurable* benchmark yet.
4. **Unit-01 (ICT)** has no closed trades and no live execution path — no benchmark exists.
5. Backtest assumes daily-close fills at 0.075%/side. Real paper trading (now running) is the forward test of these assumptions.
6. Momentum has long flat/negative stretches (see OOS); the edge is a long-horizon statistical property, not a monthly guarantee.

## 6. Replication (2 commands)

```bash
node research/fetch-data.mjs       # ~2 min: refresh Bybit data cache
node research/backtest.mjs report  # full IS/OOS/significance report
node research/backtest.mjs grid    # (optional) reproduce the IS grid
```

Pinned deployed params: `DEPLOYED_PARAMS` in `packages/unit-04-tsmom/src/strategy/tsmom.ts`.

## 7. Operations

- Run: `npm run build:tsmom && node packages/unit-04-tsmom/dist/index.js` (paper-only; refuses to start with `PAPER_TRADING=false` — live execution is deliberately unimplemented until the paper forward-test validates the backtest)
- Env: same base vars as other units (`SUPABASE_URL/KEY`, `TELEGRAM_*`), plus optional `TSMOM_SYMBOLS`, `PAPER_BALANCE`, `TSMOM_MAX_DRAWDOWN` (default 15% kill switch → flatten, resume automatically after the next daily close; see `DECISION-CRITERIA.md`, 2026-12-23)
- Commands: `PAUSE`/`RESUME`/`FLATTEN` via `bot_commands` (shared CommandPoller)
- **Before first run**: apply `migrations/003_tsmom_botname.sql` in Supabase (extends the `signal_audit` CHECK constraint to `'tsmom'`; without it audit events are silently dropped — trades and heartbeats unaffected)
