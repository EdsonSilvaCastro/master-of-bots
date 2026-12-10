# NERV Trading Bots — Performance Report
**Generated:** December 10, 2026
**Environment:** Paper / Demo trading (DigitalOcean droplet `174.138.29.206`)
**Method:** Read-only queries against `unified_trades` and `bot_heartbeats` in Supabase; price data from Bybit public API; backtest via `research/backtest.mjs` (deployed params, fresh data fetched 2026-12-10).
**Context:** Consolidation of 2026-08-03/04 (see `DECISION-CRITERIA.md`). This is a read-only checkpoint, not a verdict. (The 2026-11-03 checkpoint was skipped; this one covers it.)

---

## Summary

| Bot | Status | Closed trades | Realized PnL | Win rate | PF | Open |
|-----|--------|---------------|--------------|----------|----|------|
| tsmom | 🟢 tracks its backtest, beats B&H | 20 | -$661 (all-time, paper resets at 08-04) — equity is the real metric: **+17.9% since 08-03** | 40% | 0.62 | 3 shorts |
| onchain | ⚫ disabled 2026-12-10 (Criterio 3) | 147 | +$1,434 (all-time) | 45% | 1.15 | 0 |
| fvg | ⚫ disabled 2026-08-03 | 5 | +$168 | 40% | 2.26 | 0 |
| ict | ⚫ disabled 2026-08-03 | 0 | — | — | — | 0 |

Market over the forward-test window (2026-08-03 → 12-10): BTC $63,504 → $47,099 (**-25.8%**), peak $86,580 in October, **MaxDD 50.3%**. ETH -22.1%, SOL -21.2%.

---

## unit-04 tsmom — replicates its backtest, Criterio 2 provisionally passes

| 2026-08-03 → 12-10 | Paper | Backtest (same window, deployed params) | BTC buy & hold |
|---|---|---|---|
| Return | **+17.9%** (equity $11,794) | +17.86% | -25.8% |
| MaxDD | 11.2% | 11.4% | 50.3% |

- **Criterio 1:** the paper curve matches the backtest week by week to within a few dollars (e.g. 12-08: paper $11,797 vs backtest $11,792). Fills/costs/state assumptions hold.
- **Criterio 2 (provisional):** MaxDD 11.2% ≤ 0.6 × 50.3% = 30.2%, and return is ~44 pp above B&H. The 10-08 reading was unfavourable (rally); the October–December crash reversed it.
- Flat in cash 10-27 → 11-10 — the backtest does the same (signals/funding filter), not a bug. Shorts on ETH/SOL (11-15) and BTC (11-18, $64.8k) entered after the top: the 30/90-day lookbacks are slow by design. Parameters stay frozen.
- Restarts on 11-14 and 12-09 (~06:2x UTC) were `unattended-upgrades`/needrestart; boot reconciliation restored equity, peak and holdings correctly both times.
- **Graduation-counter fix deployed 2026-12-10** (it had been committed but the VPS still ran the 08-04 build: log showed `days=0.7/90 | rebalances=19/20`). Now `days=128.1/90 | rebalances=128/20`, persisted in heartbeat metadata. Caveat: the one-time fallback seeds `max_dd` from the current drawdown (7.8%), not the true historical 11.2%; both are far below the 35% limit.
- `unified_trades` only records position open/close, not daily resizes — realized PnL understates performance; use heartbeat equity.

## unit-02 onchain — shut down 2026-12-10

The 2026-10-08 verdict (Criterio 3 fails → shut down) was not executed until today; the bot kept trading for two more months:

| Period | Trades | PnL | PF |
|---|---|---|---|
| 2026-08-03 → 10-08 | 41 | -$745 | — |
| 2026-11 | 6 | **-$1,441** | 0.05 |
| 2026-12 (incl. manual close) | 2 | -$263 | — |
| **Total since 08-03** | 49 | **-$2,449** | ~0.3 |

- The 3:1 TP was never hit (0/48). Score bucket 6–7 lost -$2,296 (PF 0.11).
- Shutdown: `onchain` removed from `ACTIVE_BOTS` in `scripts/reconcile-positions.mjs`, `nerv-onchain` stopped + disabled, open SOL LONG (entry $60.96) closed as `MANUAL` at $58.02 (-$289.37, same PnL formula as the bot). Reconciliation check passes.

## unit-00 fvg / unit-01 ict

Disabled on 2026-08-03; code intact. The 4H TSMOM rewrite of unit-00 stays parked (not deployed).

## Open items

1. **Live execution for unit-04 does not exist** (`index.ts` refuses `PAPER_TRADING=false`). Any go-live after the 2027-08-03 verdict needs a Bybit executor built and shadow-tested first.
2. Migration 004 (partial unique index) must be applied by hand in the Supabase SQL editor; not verifiable from here.
3. Next checkpoint: 2027-02-03.
