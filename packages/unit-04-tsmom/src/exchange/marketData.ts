// ============================================================
// Bybit public market data (no auth required)
// ============================================================

import axios from 'axios';

const BASE = 'https://api.bybit.com';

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
  const { data } = await axios.get<KlineResponse>(url, { timeout: 15000 });
  if (data.retCode !== 0) throw new Error(`Bybit kline ${symbol}: ${data.retMsg}`);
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
  const { data } = await axios.get<FundingResponse>(url, { timeout: 15000 });
  if (data.retCode !== 0) throw new Error(`Bybit funding ${symbol}: ${data.retMsg}`);
  const cutoff = Date.now() - days * 86400000;
  return data.result.list
    .filter((r) => Number(r.fundingRateTimestamp) >= cutoff)
    .sort((a, b) => Number(a.fundingRateTimestamp) - Number(b.fundingRateTimestamp))
    .map((r) => Number(r.fundingRate));
}

export async function getLastPrice(symbol: string): Promise<number> {
  const url = `${BASE}/v5/market/tickers?category=linear&symbol=${symbol}`;
  const { data } = await axios.get<TickerResponse>(url, { timeout: 15000 });
  if (data.retCode !== 0) throw new Error(`Bybit ticker ${symbol}: ${data.retMsg}`);
  const p = Number(data.result.list[0]?.lastPrice);
  if (!(p > 0)) throw new Error(`Bybit ticker ${symbol}: bad price`);
  return p;
}
