// ============================================================
// Bybit public market data — 4H candles (no auth required)
// Same retry/backoff pattern as unit-04's marketData.ts.
// ============================================================

import axios from 'axios';

const BASE = 'https://api.bybit.com';
const MAX_RETRIES = 3;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
 * Fetch the last `limit` COMPLETED 4H candles (ascending).
 * Bybit returns the in-progress candle first; it is dropped so the
 * strategy only ever sees fully closed candles.
 * Bybit interval code for 4H = '240' (minutes).
 */
export async function get4hCloses(symbol: string, limit: number): Promise<number[]> {
  const url = `${BASE}/v5/market/kline?category=linear&symbol=${symbol}&interval=240&limit=${Math.min(limit + 1, 1000)}`;
  const data = await getJson<KlineResponse>(url, `Bybit 4h kline ${symbol}`);
  const rows = data.result.list; // newest first

  const candles = rows
    .map((r) => ({ ts: Number(r[0]), close: Number(r[4]) }))
    .sort((a, b) => a.ts - b.ts);

  // Drop the still-open current 4H candle
  const now = Date.now();
  const fourHourMs = 4 * 60 * 60 * 1000;
  const currentPeriodStart = Math.floor(now / fourHourMs) * fourHourMs;
  const closed = candles.filter((c) => c.ts < currentPeriodStart);

  return closed.slice(-limit).map((c) => c.close);
}

/** Funding rates for the last `days` days (ascending, ~3 per day at 8h intervals). */
export async function getRecentFunding(symbol: string, days: number): Promise<number[]> {
  const limit = days * 3 + 2;
  const url = `${BASE}/v5/market/funding/history?category=linear&symbol=${symbol}&limit=${limit}`;
  const data = await getJson<FundingResponse>(url, `Bybit funding ${symbol}`);
  const cutoff = Date.now() - days * 86_400_000;
  return data.result.list
    .filter((r) => Number(r.fundingRateTimestamp) >= cutoff)
    .sort((a, b) => Number(a.fundingRateTimestamp) - Number(b.fundingRateTimestamp))
    .map((r) => Number(r.fundingRate));
}

export async function getLastPrice(symbol: string): Promise<number> {
  const url = `${BASE}/v5/market/tickers?category=linear&symbol=${symbol}`;
  const data = await getJson<TickerResponse>(url, `Bybit ticker ${symbol}`);
  const p = Number(data.result.list[0]?.lastPrice);
  if (!(p > 0)) throw new Error(`Bybit ticker ${symbol}: bad price`);
  return p;
}
