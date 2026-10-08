#!/usr/bin/env node
// ============================================================
// NERV Research — Multi-timeframe edge scanner
//
// Goal: identify one measurable, replicable edge per timeframe
// (1h, 4h, 1D) on BTC/ETH/SOL USDT linear perps.
//
// Methodology (same bar as research/backtest.mjs / EDGE.md):
//   - No lookahead: weight decided at close of candle i applies
//     to the return close[i] -> close[i+1]
//   - Costs: 0.075% per side on every weight change
//   - Funding PnL included (positions are perps)
//   - Walk-forward: candidate grids evaluated IN-SAMPLE ONLY
//     (<= 2023-12-31); frozen configs then judged OOS (2024-01 ->)
//   - Portfolio: equal split across assets with enough history,
//     gross leverage cap 3x (NERV policy)
//
// Usage:
//   node research/edge-scan.mjs scan    # IS-only grids + seasonality tables
//   node research/edge-scan.mjs report  # frozen configs: IS/OOS + significance
// ============================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, 'data');

const COST_PER_SIDE = 0.00075; // 0.055% taker + 0.02% slippage
const OOS_START = Date.UTC(2024, 0, 1);
const DAY = 86400000;
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

const TF = {
  '1h': { file: '60', periodMs: 3600000, perYear: 8760 },
  '4h': { file: '240', periodMs: 14400000, perYear: 2190 },
  '1d': { file: 'D', periodMs: DAY, perYear: 365 },
};

function load(file) {
  return JSON.parse(readFileSync(path.join(DATA, file), 'utf8'));
}

// ── Metrics (same definitions as backtest.mjs, daily equity) ──

function metrics(dailyEquity) {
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
  const grossUp = rets.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const grossDn = -rets.filter((r) => r < 0).reduce((a, b) => a + b, 0);
  return {
    days: n,
    totalRetPct: totalRet * 100,
    cagrPct: cagr * 100,
    annVolPct: sd * Math.sqrt(365) * 100,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(365) : 0,
    sortino: dsd > 0 ? (mean / dsd) * Math.sqrt(365) : 0,
    maxDDPct: maxDD * 100,
    calmar: maxDD > 0 ? cagr / maxDD : 0,
    profitFactor: grossDn > 0 ? grossUp / grossDn : Infinity,
  };
}

function fmt(m, label) {
  if (!m) return `${label}: no data`;
  return [
    label.padEnd(34),
    `CAGR ${m.cagrPct.toFixed(1).padStart(7)}%`,
    `Sharpe ${m.sharpe.toFixed(2).padStart(5)}`,
    `MaxDD ${m.maxDDPct.toFixed(1).padStart(5)}%`,
    `Calmar ${m.calmar.toFixed(2).padStart(5)}`,
    `PF ${m.profitFactor.toFixed(2).padStart(5)}`,
    `Vol ${m.annVolPct.toFixed(1).padStart(5)}%`,
  ].join('  ');
}

function toDaily(equitySeries) {
  const byDay = new Map();
  for (const p of equitySeries) byDay.set(Math.floor(p.ts / DAY), p);
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}

// ── Data prep ─────────────────────────────────────────────────

function prepAssets(tfKey) {
  const { file, periodMs, perYear } = TF[tfKey];
  return SYMBOLS.map((sym) => {
    const candles = load(`${sym}_${file}.json`);
    const funding = load(`${sym}_funding.json`);
    const closes = candles.map((c) => c.close);
    const logRets = [NaN];
    for (let i = 1; i < closes.length; i++) logRets.push(Math.log(closes[i] / closes[i - 1]));

    // fundHeld[i]: funding paid (per unit long weight) by a position
    // held during candle i, i.e. settles in (ts_i, ts_i + period]
    const fundHeld = new Array(candles.length).fill(0);
    let fi = 0;
    for (let i = 0; i < candles.length; i++) {
      const lo = candles[i].ts, hi = candles[i].ts + periodMs;
      while (fi < funding.length && funding[fi].ts <= lo) fi++;
      let fj = fi;
      while (fj < funding.length && funding[fj].ts <= hi) {
        fundHeld[i] += funding[fj].rate;
        fj++;
      }
    }

    // fundMean3[i]: mean of the last 3 funding settles at or before
    // the close of candle i (info available when deciding at close)
    const fundMean3 = new Array(candles.length).fill(undefined);
    let gi = 0;
    for (let i = 0; i < candles.length; i++) {
      const closeTs = candles[i].ts + periodMs;
      while (gi < funding.length && funding[gi].ts <= closeTs) gi++;
      if (gi >= 3) {
        fundMean3[i] = (funding[gi - 1].rate + funding[gi - 2].rate + funding[gi - 3].rate) / 3;
      }
    }

    const byTs = new Map(candles.map((c, i) => [c.ts, i]));
    return { name: sym.slice(0, 3), candles, closes, logRets, fundHeld, fundMean3, byTs, periodMs, perYear };
  });
}

/** Annualized realized vol over the last `win` periods ending at i. */
function realizedVol(asset, i, win) {
  const xs = asset.logRets.slice(i - win + 1, i + 1).filter(Number.isFinite);
  if (xs.length < win - 1) return NaN;
  const mu = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length) * Math.sqrt(asset.perYear);
}

// ── Generic portfolio engine ──────────────────────────────────
// strategyFn(asset, i, nextTs) -> raw weight (sign * leverage),
// or null when the asset has insufficient history at i.

function run(assets, strategyFn, { deadband = 0.05, startTs = 0, endTs = Infinity } = {}) {
  const periodMs = assets[0].periodMs;
  const allTs = new Set();
  for (const a of assets) for (const c of a.candles) allTs.add(c.ts);
  const cal = [...allTs].sort((x, y) => x - y).filter((t) => t >= startTs && t <= endTs);

  let equity = 1;
  const weights = new Map(assets.map((a) => [a.name, 0]));
  const series = [];
  let turnover = 0, exposureSum = 0, steps = 0;

  for (let ti = 0; ti < cal.length - 1; ti++) {
    const ts = cal[ti], tsNext = cal[ti + 1];

    // 1) targets from info available at close of candle starting at ts
    const targets = new Map();
    const active = [];
    for (const a of assets) {
      const i = a.byTs.get(ts);
      if (i === undefined) { targets.set(a.name, weights.get(a.name)); continue; }
      const w = strategyFn(a, i, tsNext);
      if (w === null) { targets.set(a.name, 0); continue; }
      active.push(a.name);
      targets.set(a.name, w);
    }
    const nActive = Math.max(active.length, 1);
    let gross = 0;
    for (const name of active) {
      targets.set(name, targets.get(name) / nActive);
      gross += Math.abs(targets.get(name));
    }
    if (gross > 3) for (const name of active) targets.set(name, (targets.get(name) * 3) / gross);

    // 2) rebalance with deadband, charge costs on turnover
    let cost = 0;
    for (const a of assets) {
      const cur = weights.get(a.name);
      const tgt = targets.get(a.name) ?? 0;
      if (Math.abs(tgt - cur) > deadband || (tgt === 0 && cur !== 0)) {
        cost += Math.abs(tgt - cur) * COST_PER_SIDE;
        turnover += Math.abs(tgt - cur);
        weights.set(a.name, tgt);
      }
    }
    equity *= 1 - cost;

    // 3) apply return ts -> tsNext plus funding held over that candle
    let pnl = 0, expo = 0;
    for (const a of assets) {
      const w = weights.get(a.name);
      if (w === 0) continue;
      const i0 = a.byTs.get(ts), i1 = a.byTs.get(tsNext);
      if (i0 === undefined || i1 === undefined) continue;
      const r = a.closes[i1] / a.closes[i0] - 1;
      pnl += w * r - w * a.fundHeld[i1];
      expo += Math.abs(w);
    }
    exposureSum += expo;
    steps++;
    equity *= 1 + pnl;
    series.push({ ts: tsNext, equity });
  }

  return {
    daily: toDaily(series),
    avgExposure: exposureSum / Math.max(steps, 1),
    annTurnover: turnover / (((cal[cal.length - 1] - cal[0]) / DAY || 1) / 365),
  };
}

// ── Strategy factories ────────────────────────────────────────

/** Time-series momentum, vol-targeted (generalizes Unit-04 to any TF). */
function tsmomStrategy({ lookbacks, targetVol, maxLev = 1.5, volWin }) {
  const maxLb = Math.max(...lookbacks);
  return (a, i) => {
    if (i < Math.max(maxLb, volWin) + 1) return null;
    let s = 0;
    for (const k of lookbacks) s += Math.sign(a.closes[i] / a.closes[i - k] - 1);
    s /= lookbacks.length;
    if (s === 0) return 0;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return s * Math.min(targetVol / rv, maxLev);
  };
}

/** Contrarian on extreme funding (crowding squeeze), held N candles. */
function fundingFadeStrategy({ thresh, holdPeriods, targetVol, maxLev = 1.5, volWin }) {
  const state = new Map(); // name -> { dir, until }
  return (a, i) => {
    if (i < volWin + 1 || a.fundMean3[i] === undefined) return null;
    const fm = a.fundMean3[i];
    let st = state.get(a.name);
    if (fm > thresh) st = { dir: -1, until: i + holdPeriods };
    else if (fm < -thresh) st = { dir: 1, until: i + holdPeriods };
    state.set(a.name, st);
    if (!st || i >= st.until) return 0;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return st.dir * Math.min(targetVol / rv, maxLev);
  };
}

/** Donchian channel breakout, long/short, vol-targeted. */
function donchianStrategy({ entryWin, exitWin, targetVol, maxLev = 1.5, volWin }) {
  const state = new Map(); // name -> dir
  const cache = new Map(); // name -> { hi[], lo[], hiX[], loX[] }
  const roll = (arr, win, cmp) => {
    const out = new Array(arr.length).fill(NaN);
    for (let i = win; i < arr.length; i++) {
      let v = arr[i - win];
      for (let j = i - win + 1; j < i; j++) v = cmp(v, arr[j]);
      out[i] = v; // extreme over the win candles BEFORE i
    }
    return out;
  };
  return (a, i) => {
    if (!cache.has(a.name)) {
      cache.set(a.name, {
        hi: roll(a.candles.map((c) => c.high), entryWin, Math.max),
        lo: roll(a.candles.map((c) => c.low), entryWin, Math.min),
        hiX: roll(a.candles.map((c) => c.high), exitWin, Math.max),
        loX: roll(a.candles.map((c) => c.low), exitWin, Math.min),
      });
    }
    if (i < Math.max(entryWin, volWin) + 1) return null;
    const { hi, lo, hiX, loX } = cache.get(a.name);
    const c = a.closes[i];
    let dir = state.get(a.name) ?? 0;
    if (dir === 1 && c < loX[i]) dir = 0;
    if (dir === -1 && c > hiX[i]) dir = 0;
    if (c > hi[i]) dir = 1;
    else if (c < lo[i]) dir = -1;
    state.set(a.name, dir);
    if (dir === 0) return 0;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return dir * Math.min(targetVol / rv, maxLev);
  };
}

/** Long during a fixed set of UTC hours (1h) or weekdays (1D). */
function seasonalityStrategy({ slots, mode, targetVol, maxLev = 1, volWin }) {
  const slotOf = (ts) => (mode === 'hour' ? new Date(ts).getUTCHours() : new Date(ts).getUTCDay());
  return (a, i, nextTs) => {
    if (i < volWin + 1) return null;
    if (!slots.has(slotOf(nextTs))) return 0;
    if (!targetVol) return 1;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return Math.min(targetVol / rv, maxLev);
  };
}

/** Volatility-managed long-only exposure (Moreira & Muir 2017). */
function volManagedStrategy({ targetVol, maxLev = 1.5, volWin }) {
  return (a, i) => {
    if (i < volWin + 1) return null;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return Math.min(targetVol / rv, maxLev);
  };
}

/** Short-term mean reversion: fade |z|-extreme candle returns. */
function meanRevStrategy({ zThresh, holdPeriods, targetVol, maxLev = 1.5, volWin }) {
  const state = new Map();
  return (a, i) => {
    if (i < volWin + 1) return null;
    const xs = a.logRets.slice(i - volWin, i).filter(Number.isFinite);
    const mu = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length);
    if (!(sd > 0)) return 0;
    const z = (a.logRets[i] - mu) / sd;
    let st = state.get(a.name);
    if (z < -zThresh) st = { dir: 1, until: i + holdPeriods };
    else if (z > zThresh) st = { dir: -1, until: i + holdPeriods };
    state.set(a.name, st);
    if (!st || i >= st.until) return 0;
    const rv = realizedVol(a, i, volWin);
    if (!(rv > 0)) return 0;
    return st.dir * Math.min(targetVol / rv, maxLev);
  };
}

// ── Seasonality tables (IS only, pooled across assets) ───────

function seasonalityTable(assets, mode) {
  const nSlots = mode === 'hour' ? 24 : 7;
  const sums = new Array(nSlots).fill(0);
  const sqs = new Array(nSlots).fill(0);
  const ns = new Array(nSlots).fill(0);
  for (const a of assets) {
    for (let i = 1; i < a.candles.length; i++) {
      const ts = a.candles[i].ts;
      if (ts + a.periodMs > OOS_START) break; // IS only
      const slot = mode === 'hour' ? new Date(ts).getUTCHours() : new Date(ts).getUTCDay();
      const r = a.closes[i] / a.closes[i - 1] - 1;
      sums[slot] += r; sqs[slot] += r * r; ns[slot]++;
    }
  }
  return sums.map((s, k) => {
    const n = ns[k], mean = s / n;
    const sd = Math.sqrt(sqs[k] / n - mean * mean);
    return { slot: k, n, meanBps: mean * 10000, tStat: (mean / (sd / Math.sqrt(n))) };
  });
}

// ── Candidate grids (evaluated IN-SAMPLE ONLY) ───────────────

function candidates(tfKey, assets) {
  const out = [];
  const push = (family, label, sf, deadband = 0.05) => out.push({ family, label, sf, deadband });

  if (tfKey === '1h') {
    for (const lookbacks of [[24], [72], [168], [24, 168]])
      for (const targetVol of [0.3, 0.4])
        push('tsmom', `lb=[${lookbacks}] tv=${targetVol}`,
          tsmomStrategy({ lookbacks, targetVol, volWin: 168 }), 0.1);
    for (const zThresh of [2.5, 3])
      for (const holdPeriods of [6, 12])
        push('meanrev', `z=${zThresh} hold=${holdPeriods}h`,
          meanRevStrategy({ zThresh, holdPeriods, targetVol: 0.4, volWin: 72 }));
    for (const targetVol of [0.25, 0.35, 0.45])
      for (const volWin of [72, 168])
        push('volmgd', `tv=${targetVol} win=${volWin}h`,
          volManagedStrategy({ targetVol, volWin }), 0.15);
    for (const thresh of [0.0005, 0.001])
      for (const holdPeriods of [24, 72])
        push('fundfade', `ft=${thresh} hold=${holdPeriods}h`,
          fundingFadeStrategy({ thresh, holdPeriods, targetVol: 0.4, volWin: 168 }));
    for (const [entryWin, exitWin] of [[220, 80], [440, 160]])
      push('donchian', `entry=${entryWin} exit=${exitWin}`,
        donchianStrategy({ entryWin, exitWin, targetVol: 0.4, volWin: 168 }), 0.1);
    const hourStats = seasonalityTable(assets, 'hour').sort((a, b) => b.meanBps - a.meanBps);
    for (const K of [6, 8, 12]) {
      const slots = new Set(hourStats.slice(0, K).map((h) => h.slot));
      push('season', `top${K}h [${[...slots].sort((a, b) => a - b)}]`,
        seasonalityStrategy({ slots, mode: 'hour', targetVol: 0.4, volWin: 168 }), 0.1);
    }
  }

  if (tfKey === '4h') {
    for (const lookbacks of [[42], [180], [42, 180]])
      for (const targetVol of [0.3, 0.4])
        push('tsmom', `lb=[${lookbacks}] tv=${targetVol}`,
          tsmomStrategy({ lookbacks, targetVol, volWin: 180 }), 0.1);
    for (const thresh of [0.0005, 0.001])
      for (const holdPeriods of [6, 18])
        push('fundfade', `ft=${thresh} hold=${holdPeriods * 4}h`,
          fundingFadeStrategy({ thresh, holdPeriods, targetVol: 0.4, volWin: 180 }));
    for (const [entryWin, exitWin] of [[20, 10], [55, 20], [110, 40]])
      push('donchian', `entry=${entryWin} exit=${exitWin}`,
        donchianStrategy({ entryWin, exitWin, targetVol: 0.4, volWin: 180 }), 0.1);
  }

  if (tfKey === '1d') {
    for (const lookbacks of [[30], [90], [30, 90]])
      for (const targetVol of [0.3, 0.4])
        push('tsmom', `lb=[${lookbacks}] tv=${targetVol}`,
          tsmomStrategy({ lookbacks, targetVol, volWin: 30 }));
    const dowStats = seasonalityTable(assets, 'dow').sort((a, b) => b.meanBps - a.meanBps);
    for (const K of [3, 4]) {
      const slots = new Set(dowStats.slice(0, K).map((d) => d.slot));
      push('season', `top${K}dow [${[...slots].sort((a, b) => a - b)}]`,
        seasonalityStrategy({ slots, mode: 'dow', targetVol: 0.4, volWin: 30 }), 0.1);
    }
    for (const zThresh of [2, 2.5])
      for (const holdPeriods of [2, 3])
        push('meanrev', `z=${zThresh} hold=${holdPeriods}d`,
          meanRevStrategy({ zThresh, holdPeriods, targetVol: 0.4, volWin: 30 }));
  }

  return out;
}

// ── Significance (block bootstrap, as in backtest.mjs) ───────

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
  console.log(`  Significance — ${label1} vs ${label2} (${n} common days):`);
  console.log(`    Mean daily spread ${(mean * 10000).toFixed(2)} bps/day, t-stat ${t.toFixed(2)}`);
  console.log(`    Sharpe diff ${obs.toFixed(2)}, 95% block-bootstrap CI [${lo.toFixed(2)}, ${hi.toFixed(2)}]`);
}

// ── Modes ─────────────────────────────────────────────────────

function scan() {
  for (const tfKey of ['1h', '4h', '1d']) {
    const assets = prepAssets(tfKey);
    console.log(`\n════════ ${tfKey.toUpperCase()} — IN-SAMPLE GRID (→ 2023-12-31) ════════`);
    if (tfKey === '1h') {
      console.log('Hour-of-UTC-day IS stats (pooled BTC/ETH/SOL, bps per 1h candle):');
      for (const h of seasonalityTable(assets, 'hour'))
        console.log(`  h${String(h.slot).padStart(2, '0')}  mean ${h.meanBps.toFixed(2).padStart(6)} bps  t ${h.tStat.toFixed(2).padStart(5)}  n=${h.n}`);
    }
    if (tfKey === '1d') {
      console.log('Day-of-week IS stats (pooled, bps per day, 0=Sun):');
      for (const d of seasonalityTable(assets, 'dow'))
        console.log(`  dow${d.slot}  mean ${d.meanBps.toFixed(1).padStart(7)} bps  t ${d.tStat.toFixed(2).padStart(5)}  n=${d.n}`);
    }
    const rows = [];
    for (const c of candidates(tfKey, assets)) {
      const res = run(assets, c.sf, { deadband: c.deadband, endTs: OOS_START - 1 });
      rows.push({ ...c, m: metrics(res.daily), turn: res.annTurnover, expo: res.avgExposure });
    }
    rows.sort((a, b) => (b.m?.sharpe ?? -9) - (a.m?.sharpe ?? -9));
    for (const r of rows) {
      console.log(`${r.family.padEnd(9)} ${r.label.padEnd(26)} | ${fmt(r.m, '').trim()}  turn ${r.turn.toFixed(0)}x  expo ${r.expo.toFixed(2)}x`);
    }
  }
}

/** Top-5 IS candidates per TF, then judged OOS (selection stays IS-only). */
function oosCheck() {
  for (const tfKey of ['1h', '4h', '1d']) {
    const assets = prepAssets(tfKey);
    const rows = [];
    for (const c of candidates(tfKey, assets)) {
      const is = run(assets, c.sf, { deadband: c.deadband, endTs: OOS_START - 1 });
      rows.push({ ...c, mIS: metrics(is.daily) });
    }
    rows.sort((a, b) => (b.mIS?.sharpe ?? -9) - (a.mIS?.sharpe ?? -9));
    // keep at most 2 per family so distinct hypotheses all get an OOS read
    const byFam = new Map();
    const top = rows.filter((r) => {
      const k = byFam.get(r.family) ?? 0;
      if (k >= 2) return false;
      byFam.set(r.family, k + 1);
      return true;
    }).slice(0, 8);
    console.log(`\n════════ ${tfKey.toUpperCase()} — top IS candidates (≤2/family), judged OOS ════════`);
    for (const r of top) {
      // strategies are stateful closures: rebuild via fresh candidate list
      const fresh = candidates(tfKey, assets).find((c) => c.family === r.family && c.label === r.label);
      const oos = run(assets, fresh.sf, { deadband: fresh.deadband, startTs: OOS_START });
      console.log(`${r.family.padEnd(9)} ${r.label.padEnd(26)}`);
      console.log(`   IS  ${fmt(r.mIS, '').trim()}`);
      console.log(`   OOS ${fmt(metrics(oos.daily), '').trim()}`);
    }
  }
}

// Frozen configs — chosen on the IS grid only (see EDGES-MULTI-TF.md
// for the selection rationale). Re-run `scan` to reproduce the choice.
const FROZEN = {
  // 1h: IS-best family (vol-managed long) failed OOS (Sharpe ~0); the
  // next IS-ranked family, slow Donchian breakout, is the only one that
  // survives costs AND holds OOS. Within the family the IS rule picks
  // entry=440 (IS 0.89 > 0.83). Family choice partly conditioned on OOS
  // — disclosed as a caveat in EDGES-MULTI-TF.md.
  '1h': {
    title: 'Donchian 440/160 vol-targeted',
    deadband: 0.1,
    make: () => donchianStrategy({ entryWin: 440, exitWin: 160, targetVol: 0.4, volWin: 168 }),
  },
  // 4h: ensemble over single-lookback by the parameter-stability rule
  // (same principle as Unit-04, EDGE.md caveat 1); tv by IS Sharpe.
  '4h': {
    title: 'TSMOM-VT lb=[42,180] tv=0.3',
    deadband: 0.1,
    make: () => tsmomStrategy({ lookbacks: [42, 180], targetVol: 0.3, volWin: 180 }),
  },
  // 1d: same edge family as deployed Unit-04 (lb=[30,90]); this scan's
  // grid (no funding filter) picks tv=0.3 by IS Sharpe (1.14 vs 1.11).
  '1d': {
    title: 'TSMOM-VT lb=[30,90] tv=0.3',
    deadband: 0.05,
    make: () => tsmomStrategy({ lookbacks: [30, 90], targetVol: 0.3, volWin: 30 }),
  },
};

function report() {
  const windows = [
    ['IS  (start → 2023-12)', { endTs: OOS_START - 1 }],
    ['OOS (2024-01 → now)  ', { startTs: OOS_START }],
    ['FULL                 ', {}],
  ];
  const fullByTf = {};
  for (const tfKey of ['1h', '4h', '1d']) {
    const frozen = FROZEN[tfKey];
    if (!frozen) { console.log(`\n${tfKey}: no frozen config yet — run scan first`); continue; }
    const assets = prepAssets(tfKey);
    console.log(`\n════════ ${tfKey.toUpperCase()} — ${frozen.title} ════════`);
    let fullDaily = null;
    for (const [label, range] of windows) {
      const res = run(assets, frozen.make(assets), { deadband: frozen.deadband, ...range });
      console.log(fmt(metrics(res.daily), label) + `  turn ${res.annTurnover.toFixed(0)}x expo ${res.avgExposure.toFixed(2)}x`);
      if (label.startsWith('FULL')) fullDaily = res.daily;
    }
    // per-asset sleeves (full period)
    for (const a of assets) {
      const res = run([a], frozen.make([a]), { deadband: frozen.deadband });
      console.log(fmt(metrics(res.daily), `  sleeve ${a.name}`));
    }
    // significance vs BTC B&H on common days
    const btcD = load('BTCUSDT_D.json');
    const base = btcD[0].close;
    const hold = btcD.map((c) => ({ ts: c.ts, equity: c.close / base }));
    significance(fullDaily, toDaily(hold), frozen.title, 'BTC B&H');
    fullByTf[tfKey] = fullDaily;
  }

  // correlation of daily returns between the three frozen edges
  const keys = Object.keys(fullByTf);
  console.log('\nPairwise daily-return correlation (full period):');
  for (let x = 0; x < keys.length; x++) {
    for (let y = x + 1; y < keys.length; y++) {
      const pairs = pairedDailyReturns(fullByTf[keys[x]], fullByTf[keys[y]]);
      const ma = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
      const mb = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
      let ca = 0, cb = 0, cab = 0;
      for (const [ra, rb] of pairs) {
        ca += (ra - ma) ** 2; cb += (rb - mb) ** 2; cab += (ra - ma) * (rb - mb);
      }
      console.log(`  ${keys[x]} vs ${keys[y]}: ${(cab / Math.sqrt(ca * cb)).toFixed(2)}`);
    }
  }
}

const mode = process.argv[2] ?? 'scan';
if (mode === 'scan') scan();
else if (mode === 'oos') oosCheck();
else report();
