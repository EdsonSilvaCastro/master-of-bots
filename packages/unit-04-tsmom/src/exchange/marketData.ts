// ============================================================
// Bybit public market data (no auth required)
// ============================================================

import axios from 'axios';

const BASE = 'https://api.bybit.com';
const MAX_RETRIES = 3;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * GET with retry + exponential backoff (1s/2s/4s), same pattern as
 * Unit-01's candleCollector. The Bybit per-IP rate limit is shared with
 * the other units on the VPS, so transient "Too many visits" rejections
 * are expected and must not abort the whole rebalance cycle.
 */
async function getJson<T extends { retCode: number; retMsg: string }>(
  url: string,
  label: string,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { data } = await axios.get<T>(url, { timeout: 15000 });
      if (data.retCode !== 0) throw new Error(`${label}: ${data.retMsg}`);
      return data;
    } catch (err) {
      if (attempt >= MAX_RETRIES) throw err;
      await sleep(Math.pow(2, attempt - 1) * 1000);
    }
  }
}

export interface DailyCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface KlineResponse {
  retCode: number;
  retMsg: string;
  result: { list: string[][] };
}

interface FundingResponse {
  retCode: number;
  retMsg: string;
  result: { list: Array<{ fundingRate: string; fundingRateTimestamp: string }> };
}

interface TickerResponse {
  retCode: number;
  retMsg: string;
  result: { list: Array<{ lastPrice: string }> };
}

/**
 * Fetch the last `limit` COMPLETED daily candles (ascending).
 * Bybit returns the in-progress candle first; it is dropped so the
 * strategy only ever sees closed days (no lookahead in live mode).
 */
export async function getDailyCloses(symbol: string, limit: number): Promise<DailyCandle[]> {
  const url = `${BASE}/v5/market/kline?category=linear&symbol=${symbol}&interval=D&limit=${Math.min(limit + 1, 1000)}`;
  const data = await getJson<KlineResponse>(url, `Bybit kline ${symbol}`);
  const rows = data.result.list; // newest first
  const candles = rows.map((r) => ({
    ts: Number(r[0]),
    open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
    volume: Number(r[5]),
  })).sort((a, b) => a.ts - b.ts);
  // Drop the still-open current UTC day
  const todayStart = Math.floor(Date.now() / 86400000) * 86400000;
  return candles.filter((c) => c.ts < todayStart).slice(-limit);
}

/** Funding rates for the last `days` days (ascending, ~3 per day). */
export async function getRecentFunding(symbol: string, days: number): Promise<number[]> {
  const limit = days * 3 + 2;
  const url = `${BASE}/v5/market/funding/history?category=linear&symbol=${symbol}&limit=${limit}`;
  const data = await getJson<FundingResponse>(url, `Bybit funding ${symbol}`);
  const cutoff = Date.now() - days * 86400000;
  return data.result.list
    .filter((r) => Number(r.fundingRateTimestamp) >= cutoff)
    .sort((a, b) => Number(a.fundingRateTimestamp) - Number(b.fundingRateTimestamp))
    .map((r) => Number(r.fundingRate));
}

/**
 * Most recent funding settlements with their timestamps (up to 200,
 * ~66 days at 3/day) — enough to cover any restart gap.
 */
export async function getFundingSettlements(symbol: string): Promise<Array<{ ts: number; rate: number }>> {
  const url = `${BASE}/v5/market/funding/history?category=linear&symbol=${symbol}&limit=200`;
  const data = await getJson<FundingResponse>(url, `Bybit funding ${symbol}`);
  return data.result.list
    .map((r) => ({ ts: Number(r.fundingRateTimestamp), rate: Number(r.fundingRate) }))
    .sort((a, b) => a.ts - b.ts);
}

export async function getLastPrice(symbol: string): Promise<number> {
  const url = `${BASE}/v5/market/tickers?category=linear&symbol=${symbol}`;
  const data = await getJson<TickerResponse>(url, `Bybit ticker ${symbol}`);
  const p = Number(data.result.list[0]?.lastPrice);
  if (!(p > 0)) throw new Error(`Bybit ticker ${symbol}: bad price`);
  return p;
}
