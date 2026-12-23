#!/usr/bin/env node
// ============================================================
// NERV Research — Backtest harness
//
// Strategies:
//   1. FVG V2 (Unit-00 production port)  — benchmark
//   2. Buy & Hold BTC                    — benchmark
//   3. TSMOM-VT (Unit-04 candidate)      — vol-targeted time-series
//      momentum + funding-carry filter, BTC/ETH/SOL daily
//
// Methodology:
//   - No lookahead: signals from data <= t, returns t -> t+1
//   - Identical costs for all strategies: 0.075% per side
//     (0.055% taker fee + 0.02% slippage)
//   - TSMOM includes funding PnL (it holds perp positions);
//     FVG benchmark EXCLUDES funding drag (favors the benchmark)
//   - Walk-forward: in-sample <= 2023-12-31 for parameter
//     selection, out-of-sample 2024-01-01 -> present
//
// Usage:
//   node research/backtest.mjs grid    # in-sample grid search
//   node research/backtest.mjs report  # final IS+OOS comparison
//   node research/backtest.mjs forward [start] [end]  # Criterio 1 window,
//                    deployed params, with and without the kill switch
// ============================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, 'data');

const COST_PER_SIDE = 0.00075; // 0.055% taker + 0.02% slippage
const OOS_START = Date.UTC(2024, 0, 1);
const DAY = 86400000;
const HOUR = 3600000;

// ── Data loading ─────────────────────────────────────────────

function load(file) {
  return JSON.parse(readFileSync(path.join(DATA, file), 'utf8'));
}

// ── Metrics ──────────────────────────────────────────────────

function metrics(dailyEquity) {
  // dailyEquity: [{ts, equity}]
  const rets = [];
  for (let i = 1; i < dailyEquity.length; i++) {
    rets.push(dailyEquity[i].equity / dailyEquity[i - 1].equity - 1);
  }
  const n = rets.length;
  if (n === 0) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / n);
  const downside = rets.filter((r) => r < 0);
  const dsd = Math.sqrt(downside.reduce((s, r) => s + r * r, 0) / n);
  const years = n / 365;
  const totalRet = dailyEquity[n].equity / dailyEquity[0].equity - 1;
  const cagr = Math.pow(1 + totalRet, 1 / years) - 1;
  let peak = -Infinity, maxDD = 0;
  for (const { equity } of dailyEquity) {
    if (equity > peak) peak = equity;
    const dd = 1 - equity / peak;
    if (dd > maxDD) maxDD = dd;
  }
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(365) : 0;
  const sortino = dsd > 0 ? (mean / dsd) * Math.sqrt(365) : 0;
  const grossUp = rets.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const grossDn = -rets.filter((r) => r < 0).reduce((a, b) => a + b, 0);
  return {
    days: n,
    totalRetPct: totalRet * 100,
    cagrPct: cagr * 100,
    annVolPct: sd * Math.sqrt(365) * 100,
    sharpe,
    sortino,
    maxDDPct: maxDD * 100,
    calmar: maxDD > 0 ? cagr / maxDD : 0,
    profitFactor: grossDn > 0 ? grossUp / grossDn : Infinity,
    dailyWinPct: (rets.filter((r) => r > 0).length / n) * 100,
  };
}

function fmt(m, label) {
  if (!m) return `${label}: no data`;
  return [
    label.padEnd(28),
    `CAGR ${m.cagrPct.toFixed(1).padStart(7)}%`,
    `Sharpe ${m.sharpe.toFixed(2).padStart(5)}`,
    `Sortino ${m.sortino.toFixed(2).padStart(5)}`,
    `MaxDD ${m.maxDDPct.toFixed(1).padStart(5)}%`,
    `Calmar ${m.calmar.toFixed(2).padStart(5)}`,
    `PF ${m.profitFactor.toFixed(2).padStart(5)}`,
    `Vol ${m.annVolPct.toFixed(1).padStart(5)}%`,
  ].join('  ');
}

/** Reduce an intraday equity series to daily (last value per UTC day). */
function toDaily(equitySeries) {
  const byDay = new Map();
  for (const p of equitySeries) {
    byDay.set(Math.floor(p.ts / DAY), p);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}

// ── Benchmark 1: FVG V2 port (Unit-00 production logic) ──────
// Exact port of packages/unit-00-fvg/src/strategy/fvgDetector.ts
// with production config: 4H BTC, TP 5%, minFVG 0.3%, maxSL 4%,
// impulse body ratio 0.5, EMA200 trend filter, 12-candle expiry.

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

function backtestFVG(candles, { startTs = 0, endTs = Infinity } = {}) {
  const cfg = {
    tpPct: 0.05, minFvgPct: 0.003, maxSlPct: 0.04,
    impulseBodyRatio: 0.5, emaTrendPeriod: 200, fillLookbackCandles: 12,
  };
  const closes = candles.map((c) => c.close);
  const ema200 = emaSeries(closes, cfg.emaTrendPeriod);

  let equity = 1;
  let pending = null;   // { dir, entry, sl, tp, createdIdx }
  let pos = null;       // { dir, entry, sl, tp }
  const equitySeries = [];
  const trades = [];

  for (let i = 2; i < candles.length; i++) {
    const c = candles[i];
    if (c.ts < startTs || c.ts > endTs) continue;

    // 1) manage open position (SL checked before TP: conservative)
    if (pos) {
      let exit = null;
      if (pos.dir === 1) {
        if (c.low <= pos.sl) exit = pos.sl;
        else if (c.high >= pos.tp) exit = pos.tp;
      } else {
        if (c.high >= pos.sl) exit = pos.sl;
        else if (c.low <= pos.tp) exit = pos.tp;
      }
      if (exit !== null) {
        const gross = pos.dir * (exit / pos.entry - 1);
        const net = gross - 2 * COST_PER_SIDE;
        equity *= 1 + net;
        trades.push({ ts: c.ts, dir: pos.dir, entry: pos.entry, exit, netPct: net * 100 });
        pos = null;
      }
    }

    // 2) check pending limit fill
    if (!pos && pending) {
      if (i - pending.createdIdx > cfg.fillLookbackCandles) {
        pending = null;
      } else if (
        (pending.dir === 1 && c.low <= pending.entry) ||
        (pending.dir === -1 && c.high >= pending.entry)
      ) {
        pos = pending;
        pending = null;
      }
    }

    // 3) detect new FVG on candle close (only when flat & no pending)
    if (!pos && !pending && i >= cfg.emaTrendPeriod + 10) {
      const c1 = candles[i - 2], c2 = candles[i - 1], c3 = candles[i];
      const body = c2.close - c2.open;
      const range = c2.high - c2.low;
      if (range > 0 && Math.abs(body) / range >= cfg.impulseBodyRatio) {
        if (body > 0 && c3.low > c1.high) {
          const sizePct = (c3.low - c1.high) / c1.high;
          const entry = c3.low, sl = c1.low;
          const slPct = (entry - sl) / entry;
          if (sizePct >= cfg.minFvgPct && slPct > 0 && slPct <= cfg.maxSlPct &&
              c3.close >= ema200[i]) {
            pending = { dir: 1, entry, sl, tp: entry * (1 + cfg.tpPct), createdIdx: i };
          }
        } else if (body < 0 && c1.low > c3.high) {
          const sizePct = (c1.low - c3.high) / c3.high;
          const entry = c3.high, sl = c1.high;
          const slPct = (sl - entry) / entry;
          if (sizePct >= cfg.minFvgPct && slPct > 0 && slPct <= cfg.maxSlPct &&
              c3.close <= ema200[i]) {
            pending = { dir: -1, entry, sl, tp: entry * (1 - cfg.tpPct), createdIdx: i };
          }
        }
      }
    }

    equitySeries.push({ ts: c.ts, equity });
  }

  return { daily: toDaily(equitySeries), trades };
}

// ── Benchmark 2: Buy & Hold ──────────────────────────────────

function backtestHold(candles, { startTs = 0, endTs = Infinity } = {}) {
  const inRange = candles.filter((c) => c.ts >= startTs && c.ts <= endTs);
  const base = inRange[0].close;
  return { daily: inRange.map((c) => ({ ts: c.ts, equity: c.close / base })), trades: [] };
}

// ── Unit-04 candidate: TSMOM-VT ──────────────────────────────
//
// Daily, multi-asset (BTC/ETH/SOL USDT perps).
// Signal(t): ensemble of sign(close[t]/close[t-k] - 1) for k in lookbacks.
// Size(t):   targetVol / realizedVol30, capped at maxAssetLev, split
//            equally across active assets.
// Funding filter: if mean funding over last `fundDays` days is extreme
//            in the direction of the trade (crowded), stand aside.
// Rebalance: at close t, applied to return t -> t+1. Deadband on
//            weight changes to limit turnover. Funding PnL included.

function dailyLogRets(closes) {
  const out = [NaN];
  for (let i = 1; i < closes.length; i++) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}

// Kill switch (optional, params.killDD): same rule as unit-04's
// killSwitch.ts — checked hourly, flatten at the limit, cash until the
// next daily close, then resume with the peak restarted. Needs `hourly`
// candles on each asset. Without killDD the results are unchanged.
function backtestTSMOM(assets, params, { startTs = 0, endTs = Infinity } = {}) {
  const {
    lookbacks, targetVol, maxAssetLev, fundThresh, fundDays, deadband, volWin,
    killDD = null,
  } = params;

  // Index candles & funding by UTC day for each asset
  const prepped = assets.map(({ name, candles, funding, hourly }) => {
    const byDay = new Map();
    candles.forEach((c, i) => byDay.set(Math.floor(c.ts / DAY), i));
    const fundByDay = new Map(); // sum of funding rates settled that day
    for (const f of funding) {
      const d = Math.floor(f.ts / DAY);
      fundByDay.set(d, (fundByDay.get(d) ?? 0) + f.rate);
    }
    let hourClose = null, fundByHour = null;
    if (killDD !== null) {
      if (!hourly) throw new Error(`killDD needs hourly candles (${name})`);
      hourClose = new Map(hourly.map((c) => [Math.floor(c.ts / HOUR), c.close]));
      fundByHour = new Map(funding.map((f) => [Math.floor(f.ts / HOUR), f.rate]));
    }
    return { hourClose, fundByHour, name, candles, byDay, fundByDay, logRets: dailyLogRets(candles.map((c) => c.close)) };
  });

  // Master calendar = union of days
  const allDays = new Set();
  for (const a of prepped) for (const d of a.byDay.keys()) allDays.add(d);
  const days = [...allDays].sort((x, y) => x - y)
    .filter((d) => d * DAY >= startTs && d * DAY <= endTs);

  let equity = 1;
  let killPeak = 1;
  const kills = [];
  const weights = new Map(prepped.map((a) => [a.name, 0]));
  const daily = [];
  let turnover = 0;
  let exposureSum = 0;

  const maxLb = Math.max(...lookbacks);

  for (let di = 0; di < days.length - 1; di++) {
    const d = days[di], dNext = days[di + 1];

    // 1) compute target weights from data up to day d close
    const active = [];
    const targets = new Map();
    for (const a of prepped) {
      const i = a.byDay.get(d);
      if (i === undefined || i < Math.max(maxLb, volWin) + 1) { targets.set(a.name, 0); continue; }
      active.push(a.name);

      // momentum ensemble
      let sigSum = 0;
      for (const k of lookbacks) {
        const r = a.candles[i].close / a.candles[i - k].close - 1;
        sigSum += Math.sign(r);
      }
      const sig = sigSum / lookbacks.length; // in [-1, 1]
      if (sig === 0) { targets.set(a.name, 0); continue; }

      // realized vol (annualized) over volWin days
      const win = a.logRets.slice(i - volWin + 1, i + 1).filter(Number.isFinite);
      const mu = win.reduce((s, x) => s + x, 0) / win.length;
      const rv = Math.sqrt(win.reduce((s, x) => s + (x - mu) ** 2, 0) / win.length) * Math.sqrt(365);
      if (!(rv > 0)) { targets.set(a.name, 0); continue; }

      // funding filter: crowded-trade standdown
      if (fundThresh > 0) {
        let fSum = 0, fN = 0;
        for (let dd = 0; dd < fundDays; dd++) {
          const f = a.fundByDay.get(d - dd);
          if (f !== undefined) { fSum += f; fN++; }
        }
        const fAvgPer8h = fN > 0 ? fSum / (fN * 3) : 0;
        if (sig > 0 && fAvgPer8h > fundThresh) { targets.set(a.name, 0); continue; }
        if (sig < 0 && fAvgPer8h < -fundThresh) { targets.set(a.name, 0); continue; }
      }

      const lev = Math.min(targetVol / rv, maxAssetLev);
      targets.set(a.name, sig * lev);
    }

    // equal split across assets with history; portfolio lev cap 3 (NERV policy)
    const nActive = Math.max(active.length, 1);
    let gross = 0;
    for (const name of active) {
      targets.set(name, targets.get(name) / nActive);
      gross += Math.abs(targets.get(name));
    }
    if (gross > 3) for (const name of active) targets.set(name, targets.get(name) * 3 / gross);

    // 2) rebalance with deadband; charge costs on turnover
    let cost = 0;
    for (const a of prepped) {
      const cur = weights.get(a.name);
      const tgt = targets.get(a.name) ?? 0;
      if (Math.abs(tgt - cur) > deadband || (tgt === 0 && cur !== 0)) {
        cost += Math.abs(tgt - cur) * COST_PER_SIDE;
        turnover += Math.abs(tgt - cur);
        weights.set(a.name, tgt);
      }
    }
    equity *= 1 - cost;

    // 3) apply return d -> dNext plus funding accrued on dNext
    // 3a) kill switch: walk the day hour by hour
    if (killDD !== null) {
      const held = prepped.filter((a) => weights.get(a.name) !== 0 && a.byDay.has(d) && a.byDay.has(dNext));
      const fundAcc = new Map(held.map((a) => [a.name, 0]));
      let killed = false;
      for (let h = dNext * 24; h < dNext * 24 + 24; h++) {
        let pnl = 0;
        for (const a of held) {
          const w = weights.get(a.name);
          fundAcc.set(a.name, fundAcc.get(a.name) + (a.fundByHour.get(h) ?? 0));
          const c = a.hourClose.get(h);
          if (c === undefined) throw new Error(`missing hourly candle ${a.name} ${new Date(h * HOUR).toISOString()}`);
          pnl += w * (c / a.candles[a.byDay.get(d)].close - 1) - w * fundAcc.get(a.name);
        }
        const eq = equity * (1 + pnl);
        killPeak = Math.max(killPeak, eq);
        if (1 - eq / killPeak >= killDD) {
          const gross = held.reduce((s, a) => s + Math.abs(weights.get(a.name)), 0);
          equity = eq * (1 - gross * COST_PER_SIDE);
          turnover += gross;
          exposureSum += gross;
          for (const a of prepped) weights.set(a.name, 0);
          killPeak = equity;
          kills.push(h * HOUR);
          killed = true;
          break;
        }
      }
      if (killed) { daily.push({ ts: dNext * DAY, equity }); continue; }
    }

    let dayPnl = 0, expo = 0;
    for (const a of prepped) {
      const w = weights.get(a.name);
      if (w === 0) continue;
      const i0 = a.byDay.get(d), i1 = a.byDay.get(dNext);
      if (i0 === undefined || i1 === undefined) continue;
      const r = a.candles[i1].close / a.candles[i0].close - 1;
      const fund = a.fundByDay.get(dNext) ?? 0; // longs pay positive funding
      dayPnl += w * r - w * fund;
      expo += Math.abs(w);
    }
    exposureSum += expo;
    equity *= 1 + dayPnl;
    daily.push({ ts: dNext * DAY, equity });
  }

  return {
    daily,
    kills,
    trades: [],
    avgExposure: exposureSum / Math.max(days.length - 1, 1),
    annTurnover: turnover / ((days.length - 1) / 365),
  };
}

// ── Runners ──────────────────────────────────────────────────

function loadAssets() {
  return [
    { name: 'BTC', candles: load('BTCUSDT_D.json'), funding: load('BTCUSDT_funding.json') },
    { name: 'ETH', candles: load('ETHUSDT_D.json'), funding: load('ETHUSDT_funding.json') },
    { name: 'SOL', candles: load('SOLUSDT_D.json'), funding: load('SOLUSDT_funding.json') },
  ];
}

function gridSearch() {
  const assets = loadAssets();
  const isEnd = OOS_START - 1;
  const grids = {
    lookbacks: [[30], [90], [30, 90], [20, 60, 120]],
    targetVol: [0.3, 0.4, 0.5],
    fundThresh: [0, 0.0003, 0.0005],
  };
  const fixed = { maxAssetLev: 1.5, fundDays: 3, deadband: 0.05, volWin: 30 };
  const rows = [];
  for (const lookbacks of grids.lookbacks)
    for (const targetVol of grids.targetVol)
      for (const fundThresh of grids.fundThresh) {
        const params = { ...fixed, lookbacks, targetVol, fundThresh };
        const res = backtestTSMOM(assets, params, { endTs: isEnd });
        const m = metrics(res.daily);
        rows.push({ params, m });
      }
  rows.sort((a, b) => b.m.sharpe - a.m.sharpe);
  console.log('IN-SAMPLE GRID (2020-03 → 2023-12), sorted by Sharpe:\n');
  for (const { params, m } of rows) {
    console.log(
      `lb=[${params.lookbacks}]`.padEnd(18),
      `tv=${params.targetVol}`,
      `ft=${params.fundThresh}`,
      '|', fmt(m, '').trim(),
    );
  }
}

function report(chosen) {
  const assets = loadAssets();
  const btc4h = load('BTCUSDT_240.json');
  const btcD = load('BTCUSDT_D.json');

  const windows = [
    ['IN-SAMPLE  (2020-03 → 2023-12)', { endTs: OOS_START - 1 }],
    ['OUT-OF-SAMPLE (2024-01 → now) ', { startTs: OOS_START }],
    ['FULL PERIOD                    ', {}],
  ];

  for (const [label, range] of windows) {
    console.log(`\n═══ ${label} ═══`);
    const tsmom = backtestTSMOM(assets, chosen, range);
    const fvg = backtestFVG(btc4h, range);
    const hold = backtestHold(btcD, range);
    console.log(fmt(metrics(tsmom.daily), 'Unit-04 TSMOM-VT'));
    console.log(fmt(metrics(fvg.daily), 'Unit-00 FVG V2 (benchmark)'));
    console.log(fmt(metrics(hold.daily), 'BTC Buy & Hold (benchmark)'));
    console.log(`  TSMOM avg gross exposure: ${tsmom.avgExposure.toFixed(2)}x, ann. turnover: ${tsmom.annTurnover.toFixed(0)}x`);
    const w = fvg.trades.filter((t) => t.netPct > 0).length;
    console.log(`  FVG trades: ${fvg.trades.length} (win rate ${(fvg.trades.length ? (100 * w / fvg.trades.length) : 0).toFixed(0)}%)`);
  }
}

// ── Statistical significance ─────────────────────────────────

/** Align two daily equity curves on common days, return paired returns. */
function pairedDailyReturns(a, b) {
  const mapB = new Map(b.map((p) => [Math.floor(p.ts / DAY), p.equity]));
  const pairs = [];
  let prevA = null, prevB = null;
  for (const p of a) {
    const d = Math.floor(p.ts / DAY);
    const eqB = mapB.get(d);
    if (eqB === undefined) continue;
    if (prevA !== null) pairs.push([p.equity / prevA - 1, eqB / prevB - 1]);
    prevA = p.equity; prevB = eqB;
  }
  return pairs;
}

function significance(daily1, daily2, label1, label2) {
  const pairs = pairedDailyReturns(daily1, daily2);
  const diffs = pairs.map(([r1, r2]) => r1 - r2);
  const n = diffs.length;
  const mean = diffs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(diffs.reduce((s, d) => s + (d - mean) ** 2, 0) / (n - 1));
  const t = mean / (sd / Math.sqrt(n));
  // block bootstrap (10-day blocks) for Sharpe-difference CI
  const block = 10;
  const sharpeDiff = (rets) => {
    const s = (xs) => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      const v = Math.sqrt(xs.reduce((q, x) => q + (x - m) ** 2, 0) / xs.length);
      return v > 0 ? (m / v) * Math.sqrt(365) : 0;
    };
    return s(rets.map((p) => p[0])) - s(rets.map((p) => p[1]));
  };
  const obs = sharpeDiff(pairs);
  const boots = [];
  for (let b = 0; b < 2000; b++) {
    const sample = [];
    while (sample.length < n) {
      const start = Math.floor(Math.random() * (n - block));
      sample.push(...pairs.slice(start, start + block));
    }
    boots.push(sharpeDiff(sample.slice(0, n)));
  }
  boots.sort((a, b) => a - b);
  const lo = boots[Math.floor(0.025 * boots.length)];
  const hi = boots[Math.floor(0.975 * boots.length)];
  console.log(`\nSignificance — ${label1} vs ${label2} (${n} common days):`);
  console.log(`  Mean daily return spread: ${(mean * 10000).toFixed(2)} bps/day, t-stat ${t.toFixed(2)}`);
  console.log(`  Sharpe difference: ${obs.toFixed(2)}, 95% block-bootstrap CI [${lo.toFixed(2)}, ${hi.toFixed(2)}]`);
}

// ── Forward test (Criterio 1) ────────────────────────────────

const DEPLOYED = {
  lookbacks: [30, 90], targetVol: 0.4, maxAssetLev: 1.5,
  fundThresh: 0.0005, fundDays: 3, deadband: 0.05, volWin: 30,
};

function forward(start = '2026-08-03', end) {
  const assets = loadAssets().map((a) => ({ ...a, hourly: load(`${a.name}USDT_60.json`) }));
  // Skip the last cached day: its candle may still have been open when fetched
  const lastFull = Math.min(...assets.map((a) => a.hourly.at(-1).ts)) - 23 * HOUR;
  const range = { startTs: Date.parse(start), endTs: Math.min(end ? Date.parse(end) : Infinity, lastFull) };
  for (const [label, killDD] of [['with 15% kill switch', 0.15], ['without kill switch', null]]) {
    const r = backtestTSMOM(assets, { ...DEPLOYED, killDD }, range);
    const m = metrics([{ ts: range.startTs, equity: 1 }, ...r.daily]);
    console.log(
      `${label.padEnd(22)} return ${m.totalRetPct.toFixed(2)}%  CAGR ${m.cagrPct.toFixed(1)}%  MaxDD ${m.maxDDPct.toFixed(1)}%  ` +
      `(${start} → ${new Date(r.daily.at(-1).ts).toISOString().slice(0, 10)})  triggers ${r.kills.length} ` +
      r.kills.map((t) => new Date(t).toISOString().slice(0, 10)).join(' '),
    );
  }
}

// ── Main ─────────────────────────────────────────────────────

const mode = process.argv[2] ?? 'report';
if (mode === 'grid') {
  gridSearch();
} else if (mode === 'forward') {
  forward(process.argv[3], process.argv[4]);
} else {
  // Frozen parameters — chosen on in-sample grid only (see EDGE.md).
  // Selection rule: highest IS Sharpe at targetVol=0.4 → lb=[30], ft=0.0005.
  const chosen = {
    lookbacks: [30], targetVol: 0.4, maxAssetLev: 1.5,
    fundThresh: 0.0005, fundDays: 3, deadband: 0.05, volWin: 30,
  };
  report(chosen);
  // Robustness check: ensemble variant (deployment config — see EDGE.md)
  console.log('\n═══ ROBUSTNESS: lb=[30,90] ensemble, OOS only ═══');
  const assets = loadAssets();
  const ens = { ...chosen, lookbacks: [30, 90] };
  const alt = backtestTSMOM(assets, ens, { startTs: OOS_START });
  console.log(fmt(metrics(alt.daily), 'TSMOM-VT lb=[30,90]'));

  // Statistical significance: ensemble vs FVG benchmark, full period
  const btc4h = load('BTCUSDT_240.json');
  const fvgFull = backtestFVG(btc4h);
  const tsmomFull = backtestTSMOM(assets, ens);
  significance(tsmomFull.daily, fvgFull.daily, 'TSMOM-VT[30,90]', 'FVG V2');

  // Same-window comparison vs Unit-02 live record (2026-04-03 → 2026-05-28)
  const w = { startTs: Date.UTC(2026, 3, 3), endTs: Date.UTC(2026, 4, 28) };
  const sameWin = backtestTSMOM(assets, ens, w);
  console.log('\n═══ Unit-02 LIVE WINDOW (2026-04-03 → 2026-05-28) ═══');
  console.log(fmt(metrics(sameWin.daily), 'TSMOM-VT lb=[30,90]'));
  console.log('Unit-02 live paper (from unified_trades): +70.4% in 56d, Sharpe 4.13, MaxDD 6.7%');
  console.log('  (56-day Sharpe SE ≈ ±2.6 → 95% CI [−0.9, +9.2]: not yet statistically meaningful)');
}
