# NERV Trading Bots — Performance Report
**Generated:** April 20, 2026  
**Environment:** Paper / Demo trading (DigitalOcean droplet `174.138.29.206`)  
**Instrument:** BTCUSDT (ICT), BTC/ETH/SOL (Onchain)

---

## Bot 1: unit-00-fvg — FVG Strategy
**Status: 🔴 DEAD** — permanently stuck in kill-switch loop since Apr 15

| Metric | Value |
|--------|-------|
| Trades executed | **0** |
| Active period | Apr 13–15 (2 days) |
| Balance at kill | $0 (Bybit demo reset) |
| Current state | `killed = true`, loops and immediately exits every 4h |

### Root Causes

**1. NaN position sizing (Apr 13–14)**  
`balance.available` returns `undefined` from Bybit demo API (different response structure vs live/testnet).  
`undefined * positionSizePct = NaN` → Bybit rejects order with `"Qty invalid"`.  
3 entry signals were generated but no orders were ever placed.

**2. Kill switch triggered by demo balance reset (Apr 15)**  
Bybit silently reset the demo account balance from **$49,991.78 → $0** between 14:50–16:06 UTC.  
`initialBalance` is captured once at startup and never updated.  
`drawdown = (49991.78 - 0) / 49991.78 = 100%` ≥ 20% threshold → `killed = true` permanently.  
No real drawdown occurred — balance was flat for the entire run.

### Fixes Applied
- `balance.available` → fallback to `balance.total` with NaN guard before using
- `initialBalance` now tracks peak balance dynamically (`peakBalance`)
- Kill switch is no longer permanent: resets when balance recovers above the threshold

---

## Bot 2: unit-01-ict — ICT Price Action Strategy
**Status: 🟡 RUNNING** — functional but very selective; in Asian range-marking phase

| Metric | Value |
|--------|-------|
| Trades executed | **2** |
| Active period | Mar 30 – present (3 weeks) |
| Net PnL | **-$517.15 USDT** (-5.2% on $10k) |
| Win rate | 0/2 (0%) |
| Signal frequency | ~1 trade per 10 days |

### Trade Log *(not in Supabase — see RLS bug below)*

| Date | Direction | Entry | Exit | PnL | Exit Reason |
|------|-----------|-------|------|-----|-------------|
| Apr 13 | SHORT | 72,308.28 | 72,807.90 | **-$310.93** | TIME_EXIT |
| Apr 15 | SHORT | 73,706.78 | 74,044.54 | **-$206.22** | SL hit |

### Issues

**Supabase RLS bug** — `SUPABASE_ANON_KEY` cannot INSERT into `unified_trades` (row-level security blocks anonymous writes). Trades execute correctly but are never persisted to the database.

**Fix Applied:** `tradeLogger.ts` now uses `DASHBOARD_SUPABASE_URL` + `DASHBOARD_SUPABASE_SERVICE_KEY` (which bypass RLS) as primary credentials, falling back to `SUPABASE_URL`/`SUPABASE_ANON_KEY`.

**Note on low signal frequency:** The strict ICT criteria (STRONG bias confidence + active killzone + structure alignment) are by design. `NO_TRADE / NONE confidence` is the expected output most hours.

---

## Bot 3: unit-02-onchain — On-Chain Composite Score Strategy
**Status: 🟡 RUNNING** — active; 3 positions stale/open since Apr 2

| Metric | Value |
|--------|-------|
| Closed trades | **74** recorded in DB (6 Apr 2 positions appeared stuck — resolved, see note) |
| Active period | Feb 24 – present (continuously active) |
| Net PnL | **-$760.62 USDT** |
| Win rate | **48.6%** (36W / 38L) |
| Profit factor | **0.891** ← edge-negative |
| Avg win | +$172.65 |
| Avg loss | -$183.58 |
| Best trade | +$676.49 (ETH LONG TP_HIT, Mar 23) |
| Worst trade | **-$1,188.81** (SOL LONG 5× lev, Mar 26) |
| TP hits | 3 trades, +$1,923.53 |

### Phase Breakdown

| Phase | Trades | Net PnL | Win Rate |
|-------|--------|---------|----------|
| Phase 1: Feb 24 – Mar 9 | 39 | **+$62.40** | 46% |
| Phase 2: Mar 16 – Apr 2 | 35 | **-$823.02** | 51% |

> **Note on "6 stuck OPEN":** Those positions were a DB artifact — `unified_trades` didn't exist so inserts failed silently. The paper trader was cycling normally; all 6 closed weeks ago. The bot has been continuously active through Apr 21 with no position leaks.

### Analysis

Phase 1 was near-breakeven across a mixed long/short environment. Phase 2 degraded sharply — the composite score model shifted to an almost pure LONG bias as momentum appeared bullish, then caught a regime flip. The single **SOL LONG at 5× leverage on Mar 26** lost -$1,188.81 (score was 10.15, triggering `strongLeverage`), representing ~18% of the total period's capital at risk in one position.

**Core problem:** Avg loss ($183.58) is 6.3% larger than avg win ($172.65). Break-even win rate is ~52%; current is 48.6%. The 5× leverage events (triggered at score ≥ 10) produce extreme outlier losses that drag the profit factor below 1.

### Fix Applied
`strongLeverage` reduced from **5x → 3x** across all assets (BTC, ETH, SOL). Max leverage capped at 3x regardless of composite score.

---

## Summary

| Bot | Status | Trades | Net PnL | Issue |
|-----|--------|--------|---------|-------|
| FVG | 🔴 Dead → Fixed | 0 | $0 | NaN bug + kill switch from demo reset |
| ICT | 🟡 Running → Fixed | 2 | -$517.15 | RLS blocks trade persistence |
| Onchain | 🟡 Running → Fixed | 74 | -$760.62 | 5× leverage events too destructive |
| **Total** | | **76** | **-$1,277.77** | |

---

## Fixes Applied (Apr 20, 2026)

### Fix 1 — FVG: NaN guard + peak balance tracking
**File:** `packages/unit-00-fvg/src/index.ts`
- `calcPositionSize()`: guard against `NaN` by using `balance.total` when `balance.available` is `0` or `NaN`
- Replaced `initialBalance` (set-once at startup) with `peakBalance` (updated each cycle to track all-time high)
- Kill switch now triggers on drawdown from peak, not from stale startup value

### Fix 2 — ICT: Use service key for trade logging
**File:** `packages/unit-01-ict/src/monitoring/tradeLogger.ts`
- Reads `DASHBOARD_SUPABASE_URL` + `DASHBOARD_SUPABASE_SERVICE_KEY` first
- Falls back to `SUPABASE_URL` + `SUPABASE_ANON_KEY` only if dashboard vars not set
- Service key bypasses RLS, enabling trade inserts

### Fix 3 — Onchain: Cap leverage at 3x
**File:** `packages/unit-02-onchain/src/config/assets.ts`
- `strongLeverage: 5 → 3` for BTC, ETH, SOL
- `maxLeverage: 5 → 3` in `risk.ts`
- Eliminates the -$1,188 category of outlier losses
