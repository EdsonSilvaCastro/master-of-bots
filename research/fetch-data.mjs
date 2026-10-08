#!/usr/bin/env node
// ============================================================
// NERV Research — Historical data fetcher (Bybit public API)
// Fetches daily + 4H klines and funding-rate history for
// BTC/ETH/SOL USDT linear perps. Caches to research/data/*.json
// so backtests are replicable offline.
//
// Usage: node research/fetch-data.mjs
// ============================================================

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const BASE = 'https://api.bybit.com';
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url);
      const body = await res.json();
      if (body.retCode !== 0) throw new Error(`retCode ${body.retCode}: ${body.retMsg}`);
      return body.result;
    } catch (err) {
      if (attempt === 4) throw err;
      await sleep(500 * (attempt + 1));
    }
  }
}

/** Paginate klines backwards from now. Bybit returns newest-first, max 1000. */
async function fetchKlines(symbol, interval) {
  const out = [];
  let end = Date.now();
  for (;;) {
    const url = `${BASE}/v5/market/kline?category=linear&symbol=${symbol}&interval=${interval}&limit=1000&end=${end}`;
    const result = await getJson(url);
    const rows = result.list; // newest first: [start, open, high, low, close, volume, turnover]
    if (!rows || rows.length === 0) break;
    out.push(...rows);
    const oldest = Number(rows[rows.length - 1][0]);
    if (rows.length < 1000) break;
    end = oldest - 1;
    await sleep(150);
  }
  // dedupe + sort ascending
  const seen = new Set();
  const candles = [];
  for (const r of out) {
    const ts = Number(r[0]);
    if (seen.has(ts)) continue;
    seen.add(ts);
    candles.push({
      ts,
      open: +r[1], high: +r[2], low: +r[3], close: +r[4],
      volume: +r[5],
    });
  }
  candles.sort((a, b) => a.ts - b.ts);
  return candles;
}

/** Paginate funding history backwards. Max 200 per page. */
async function fetchFunding(symbol) {
  const out = [];
  let end = Date.now();
  for (;;) {
    const url = `${BASE}/v5/market/funding/history?category=linear&symbol=${symbol}&limit=200&endTime=${end}`;
    const result = await getJson(url);
    const rows = result.list; // newest first: { fundingRate, fundingRateTimestamp }
    if (!rows || rows.length === 0) break;
    out.push(...rows);
    const oldest = Number(rows[rows.length - 1].fundingRateTimestamp);
    if (rows.length < 200) break;
    end = oldest - 1;
    await sleep(150);
  }
  const seen = new Set();
  const funding = [];
  for (const r of out) {
    const ts = Number(r.fundingRateTimestamp);
    if (seen.has(ts)) continue;
    seen.add(ts);
    funding.push({ ts, rate: +r.fundingRate });
  }
  funding.sort((a, b) => a.ts - b.ts);
  return funding;
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  for (const symbol of SYMBOLS) {
    for (const interval of ['D', '240', '60']) {
      process.stdout.write(`Fetching ${symbol} ${interval} klines... `);
      const candles = await fetchKlines(symbol, interval);
      const file = path.join(DATA_DIR, `${symbol}_${interval}.json`);
      await writeFile(file, JSON.stringify(candles));
      const first = new Date(candles[0].ts).toISOString().slice(0, 10);
      const last = new Date(candles[candles.length - 1].ts).toISOString().slice(0, 10);
      console.log(`${candles.length} candles (${first} → ${last})`);
    }
    process.stdout.write(`Fetching ${symbol} funding history... `);
    const funding = await fetchFunding(symbol);
    await writeFile(path.join(DATA_DIR, `${symbol}_funding.json`), JSON.stringify(funding));
    const first = new Date(funding[0].ts).toISOString().slice(0, 10);
    const last = new Date(funding[funding.length - 1].ts).toISOString().slice(0, 10);
    console.log(`${funding.length} records (${first} → ${last})`);
  }
  console.log('Done. Data cached in research/data/');
}

main().catch((err) => { console.error(err); process.exit(1); });
