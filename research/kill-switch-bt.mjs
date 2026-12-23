#!/usr/bin/env node
// ============================================================
// NERV Research — Unit-04 kill switch study
//
// Hourly simulation of the deployed TSMOM-VT bot (same signals, costs
// and funding as backtest.mjs) plus the drawdown kill switch, which
// backtest.mjs does not model. The bot checks drawdown hourly, so daily
// closes alone would miss triggers.
//
// Usage: node research/fetch-data.mjs && node research/kill-switch-bt.mjs
//        NERV_DATA_DIR=<dir> overrides research/data
// ============================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = process.env.NERV_DATA_DIR
  ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const load = (f) => JSON.parse(readFileSync(path.join(DATA, f), 'utf8'));

const HOUR = 3600000, DAY = 24 * HOUR, COST = 0.00075;
const P = { lookbacks: [30, 90], targetVol: 0.4, maxAssetLev: 1.5, fundThresh: 0.0005, fundDays: 3, deadband: 0.05, volWin: 30 };
const SYMS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
const pct = (x) => `${(100 * x).toFixed(1)}%`;

const assets = SYMS.map((s) => {
  const d = load(`${s}_D.json`), h = load(`${s}_60.json`), f = load(`${s}_funding.json`);
  const fundDay = new Map(), fundHour = new Map();
  for (const { ts, rate } of f) {
    const k = Math.floor(ts / DAY);
    fundDay.set(k, (fundDay.get(k) ?? 0) + rate);
    const hk = Math.floor(ts / HOUR);
    fundHour.set(hk, (fundHour.get(hk) ?? 0) + rate);
  }
  return {
    closes: d.map((c) => c.close), dayIdx: new Map(d.map((c, i) => [Math.floor(c.ts / DAY), i])),
    hour: new Map(h.map((c) => [Math.floor(c.ts / HOUR), c.close])), fundDay, fundHour,
  };
});

/** Target weights from data up to the close of UTC day d (does not depend on equity). */
function targetsFor(d) {
  let n = 0;
  const raw = assets.map((a) => {
    const i = a.dayIdx.get(d);
    if (i === undefined || i < Math.max(...P.lookbacks, P.volWin) + 1) return 0;
    n++;
    const sig = P.lookbacks.reduce((s, k) => s + Math.sign(a.closes[i] / a.closes[i - k] - 1), 0) / P.lookbacks.length;
    if (sig === 0) return 0;
    const rets = [];
    for (let j = i - P.volWin + 1; j <= i; j++) rets.push(Math.log(a.closes[j] / a.closes[j - 1]));
    const mu = rets.reduce((s, x) => s + x, 0) / rets.length;
    const rv = Math.sqrt(rets.reduce((s, x) => s + (x - mu) ** 2, 0) / rets.length * 365);
    let fs = 0, fn = 0;
    for (let k = 0; k < P.fundDays; k++) { const f = a.fundDay.get(d - k); if (f !== undefined) { fs += f; fn++; } }
    const fAvg = fn ? fs / (fn * 3) : 0;
    if (Math.sign(sig) * fAvg > P.fundThresh) return 0;
    return sig * Math.min(P.targetVol / rv, P.maxAssetLev);
  });
  const w = raw.map((x) => x / Math.max(n, 1));
  const gross = w.reduce((s, x) => s + Math.abs(x), 0);
  return gross > 3 ? w.map((x) => x * 3 / gross) : w;
}

const lastHour = Math.min(...assets.map((a) => Math.max(...a.hour.keys())));
const firstDay = Math.floor(Date.UTC(2020, 6, 1) / DAY); // BTC has 90d history
const TARGETS = new Map();
for (let d = firstDay - 1; d <= Math.floor(lastHour / 24); d++) TARGETS.set(d, targetsFor(d));

/**
 * kill: drawdown limit (null = no kill switch)
 * cooldown: whole days in cash after a trigger (Infinity = never resumes);
 *   on resume the peak restarts at current equity.
 * startDD: drawdown already accumulated at the start.
 */
function simulate({ from, to = lastHour, kill = null, cooldown = Infinity, startDD = 0, stopAtKill = false }) {
  let eq = 1 - startDD, peak = 1, maxPeak = 1, maxDD = startDD, w = [0, 0, 0], resumeDay = -1;
  const kills = [], daily = [];
  for (let h = from; h <= to; h++) {
    const day = Math.floor(h / 24);
    // Settlement at the top of the hour is charged on the weight held through it
    assets.forEach((a, i) => { const f = a.fundHour.get(h); if (f !== undefined && w[i]) eq *= 1 - w[i] * f; });
    if (h % 24 === 0 || h === from) {
      if (resumeDay === day) { peak = eq; resumeDay = -1; }
      if (resumeDay === -1) {
        const t = TARGETS.get(day - 1);
        let cost = 0;
        t.forEach((x, i) => {
          if (Math.abs(x - w[i]) > P.deadband || (x === 0 && w[i] !== 0)) { cost += Math.abs(x - w[i]) * COST; w[i] = x; }
        });
        eq *= 1 - cost;
      }
    }
    let r = 0;
    assets.forEach((a, i) => {
      if (!w[i]) return;
      const c0 = a.hour.get(h - 1), c1 = a.hour.get(h);
      if (c0 !== undefined && c1 !== undefined) r += w[i] * (c1 / c0 - 1);
    });
    eq *= 1 + r;
    peak = Math.max(peak, eq); maxPeak = Math.max(maxPeak, eq);
    maxDD = Math.max(maxDD, 1 - eq / maxPeak);
    if (kill !== null && resumeDay === -1 && 1 - eq / peak >= kill) {
      eq *= 1 - w.reduce((s, x) => s + Math.abs(x), 0) * COST;
      w = [0, 0, 0];
      kills.push(h);
      if (stopAtKill) return { kills };
      resumeDay = cooldown === Infinity ? Infinity : day + 1 + cooldown;
    }
    if (h % 24 === 23 || h === to) daily.push(eq);
  }
  const rets = daily.map((e, i) => e / (i ? daily[i - 1] : 1 - startDD) - 1);
  const m = rets.reduce((s, x) => s + x, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((s, x) => s + (x - m) ** 2, 0) / rets.length);
  const total = eq / (1 - startDD);
  return { total: total - 1, cagr: total ** (365 / rets.length) - 1, sharpe: m / sd * Math.sqrt(365), maxDD, kills };
}

const H = (y, m, d) => Date.UTC(y, m - 1, d) / HOUR;
const iso = (h) => new Date(h * HOUR).toISOString().slice(0, 10);
console.log(`Data through ${new Date(lastHour * HOUR).toISOString()}\n`);

console.log('── Validation: forward-test window, no kill switch ──');
for (const [label, to] of [['2026-08-04 → 12-08', H(2026, 12, 9) - 1], ['2026-08-04 → now', lastHour]]) {
  const r = simulate({ from: H(2026, 8, 4), to });
  console.log(`${label}: return ${pct(r.total)}, MaxDD ${pct(r.maxDD)}`);
}

for (const [label, from] of [['OUT-OF-SAMPLE 2024-01 → now', H(2024, 1, 1)], ['FULL 2020-07 → now', H(2020, 7, 1)]]) {
  console.log(`\n── ${label} ──`);
  const rows = [['no kill switch', {}]];
  for (const c of [Infinity, 0, 7, 30, 90]) rows.push([`15%, ${c === Infinity ? 'never resumes' : `resume after ${c}d`}`, { kill: 0.15, cooldown: c }]);
  for (const k of [0.2, 0.25, 0.3, 0.35]) rows.push([`${k * 100}%, resume after 30d`, { kill: k, cooldown: 30 }]);
  for (const [name, o] of rows) {
    const r = simulate({ from, ...o });
    console.log(`${name.padEnd(26)} CAGR ${pct(r.cagr).padStart(7)}  Sharpe ${r.sharpe.toFixed(2).padStart(5)}  MaxDD ${pct(r.maxDD).padStart(6)}  triggers ${r.kills.length}${r.kills.length ? ` (${r.kills.slice(0, 8).map(iso).join(', ')}${r.kills.length > 8 ? ', …' : ''})` : ''}`);
  }
}

console.log('\n── How often a 15% trigger fires (overlapping historical windows, start every day) ──');
const daysLeft = Math.round((Date.UTC(2027, 7, 3) / HOUR - lastHour) / 24);
for (const [label, len, startDD] of [['12 months, starting at peak', 365, 0], [`${daysLeft} days (to verdict), starting 9.3% below peak`, daysLeft, 0.093]]) {
  for (const [era, first] of [['since 2020-07', H(2020, 7, 1)], ['since 2024-01', H(2024, 1, 1)]]) {
    let n = 0, k = 0;
    for (let s = first; s + len * 24 <= lastHour; s += 24) { n++; if (simulate({ from: s, to: s + len * 24, kill: 0.15, startDD, stopAtKill: true }).kills.length) k++; }
    console.log(`${label} [${era}]: ${k}/${n} = ${pct(k / n)} (~${((n + len) / len).toFixed(1)} independent windows)`);
  }
}
