# NERV Trading Bots — Performance Report
**Generated:** October 8, 2026
**Environment:** Paper / Demo trading (DigitalOcean droplet `174.138.29.206`)
**Method:** Read-only queries against `unified_trades`, `bot_heartbeats` and `composite_scores` in Supabase; price data from Bybit public API; backtests via `research/backtest.mjs` and `research/onchain-bt.mjs`.
**Context:** Consolidation of 2026-08-03/04 (see `DECISION-CRITERIA.md`). This is a read-only checkpoint, not a verdict.

---

## Summary

| Bot | Status | Closed trades | Realized PnL | Win rate | PF | Open |
|-----|--------|---------------|--------------|----------|----|------|
| onchain | 🔴 no edge (Criterio 3 fails) | 139 | +$3,138 | 46% | 1.39 | 0 |
| tsmom | 🟢 tracks its backtest | 17 | -$1,403 (all-time, paper resets at 08-04) | 29% | 0.07 | 3 longs |
| fvg | ⚫ disabled 2026-08-03 | 5 | +$168 | 40% | 2.26 | 0 |
| ict | ⚫ disabled 2026-08-03 | 0 | — | — | — | 0 |

---

## unit-02 onchain — composite score has no predictive edge

PnL by period (the strategy changed on 2026-08-04: netflow weight 2.5→0 / sentiment 1.0, TP 2:1→3:1):

| Period | Trades | PnL | PF | Win rate |
|---|---|---|---|---|
| before 2026-08-04 | 98 | +$3,883 | 1.62 | 48% |
| 2026-08-04 → 09-11 | 26 | +$89 | 1.12 | 50% |
| since 2026-09-11 | 15 | **-$833** | **0.14** | 27% |

Shorts lose in all three assets (PF 0.2–0.3). The pre-08-04 profit comes from a few large longs (before the 3x leverage cap) and does not repeat.

**Backtest (Criterio 3)** — `research/onchain-bt.mjs`, 4,185 archived scores, 2026-02-19 → 2026-10-08:

| Test | Result |
|---|---|
| Spearman IC score vs 24h return | -0.05 (t -1.4); never positive in any era |
| Per-component IC | none positive and significant; `network_activity` most negative |
| Sim: enter \|score\|≥5, hold 24h, 0.15% round-trip | **-0.27% per trade net** (413 trades, t -1.96) |

Verdict per `DECISION-CRITERIA.md`: Criterio 3 fails → shut down `nerv-onchain`.

## unit-04 tsmom — replicates its backtest

- Backtest 2026-08-03 → 10-08: **+2.12%**; paper: **+1.5%** (equity $10,150, peak $11,085, DD 8.4%). Criterio 1 provisionally passes (±8 pp) and the weekly curves overlap.
- BTC buy & hold over the same window: **+28%**, MaxDD 6.9% vs tsmom 7.8%. Criterio 2 is provisionally unfavourable; it is a 12-month criterion and a strong-rally regime is the worst case for it.
- Since the 06-10 deploy the backtest gives -7% vs +32% B&H: shorts lost through the summer rally. Expected for slow trend-following.
- 3 longs (ETH 08-20, SOL 08-21, BTC 08-22) open; no restart-orphans since the 08-04 reconciliation.
- **Bug fixed (uncommitted before 10-08):** the graduation tracker counted hourly cycles as daily rebalances (`661/20`) and reset its 90-day clock on every restart. It now counts only the 00:xx UTC cycle and persists start/count/MaxDD in the heartbeat metadata.

## unit-00 fvg / unit-01 ict

Disabled on 2026-08-03; code intact. The 4H TSMOM rewrite of unit-00 stays parked (not deployed).

## Open items

1. Shut down `nerv-onchain` (`systemctl stop && disable`) after `ACTIVE_BOTS` in `scripts/reconcile-positions.mjs` drops `onchain` (otherwise hourly false stale-heartbeat alerts).
2. Deploy the graduation-counter fix to the VPS and restart `nerv-tsmom`.
3. Migration 004 (partial unique index) must be applied by hand in the Supabase SQL editor; not verifiable from here.
4. Next checkpoint: 2026-11-03.
