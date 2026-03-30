// ============================================================
// BYBIT CONNECTOR — FVG Bot
// Bybit V5 REST API client (mirrors Python BybitConnector)
// ============================================================

import crypto from 'crypto';
import axios, { AxiosInstance } from 'axios';
import type {
  BalanceInfo,
  PositionInfo,
  TickerInfo,
  InstrumentInfo,
  OrderResult,
  Candle,
} from '../types/index.js';

const RECV_WINDOW = '5000';

type BybitResponse<T = unknown> = {
  retCode: number;
  retMsg: string;
  result: T;
};

export class BybitConnector {
  private readonly http: AxiosInstance;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  readonly testnet: boolean;
  readonly demo: boolean;

  constructor(apiKey: string, apiSecret: string, testnet: boolean, demo: boolean) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.testnet = testnet;
    this.demo = demo;

    // Demo trading uses the same mainnet host with demo credentials
    const baseURL = demo
      ? 'https://api-demo.bybit.com'
      : testnet
        ? 'https://api-testnet.bybit.com'
        : 'https://api.bybit.com';

    this.http = axios.create({ baseURL, timeout: 15_000 });
  }

  // ── HMAC helpers ────────────────────────────────────────────

  private sign(timestamp: string, payload: string): string {
    const raw = `${timestamp}${this.apiKey}${RECV_WINDOW}${payload}`;
    return crypto.createHmac('sha256', this.apiSecret).update(raw).digest('hex');
  }

  private authHeaders(ts: string, signature: string): Record<string, string> {
    return {
      'X-BAPI-API-KEY': this.apiKey,
      'X-BAPI-TIMESTAMP': ts,
      'X-BAPI-SIGN': signature,
      'X-BAPI-RECV-WINDOW': RECV_WINDOW,
    };
  }

  private async signedGet<T>(path: string, params: Record<string, string> = {}): Promise<BybitResponse<T>> {
    const ts = Date.now().toString();
    const query = new URLSearchParams(params).toString();
    const headers = this.authHeaders(ts, this.sign(ts, query));
    const url = query ? `${path}?${query}` : path;
    const res = await this.http.get<BybitResponse<T>>(url, { headers });
    return res.data;
  }

  private async signedPost<T>(path: string, body: Record<string, unknown>): Promise<BybitResponse<T>> {
    const ts = Date.now().toString();
    const payload = JSON.stringify(body);
    const headers = {
      ...this.authHeaders(ts, this.sign(ts, payload)),
      'Content-Type': 'application/json',
    };
    const res = await this.http.post<BybitResponse<T>>(path, body, { headers });
    return res.data;
  }

  // ── Account ─────────────────────────────────────────────────

  async getBalance(): Promise<BalanceInfo> {
    try {
      const data = await this.signedGet<{ list: Array<{ coin: Array<{ coin: string; walletBalance: string; availableToWithdraw: string; unrealisedPnl: string }> }> }>(
        '/v5/account/wallet-balance',
        { accountType: 'UNIFIED', coin: 'USDT' },
      );
      const accounts = data.result.list ?? [];
      if (accounts.length > 0) {
        const coins = accounts[0]!.coin ?? [];
        const usdtCoin = coins.find((c) => c.coin === 'USDT');
        if (usdtCoin) {
          return {
            total: parseFloat(usdtCoin.walletBalance ?? '0'),
            available: parseFloat(usdtCoin.availableToWithdraw ?? '0'),
            unrealizedPnl: parseFloat(usdtCoin.unrealisedPnl ?? '0'),
          };
        }
      }
      return { total: 0, available: 0, unrealizedPnl: 0 };
    } catch {
      return { total: 0, available: 0, unrealizedPnl: 0 };
    }
  }

  // ── Market data ──────────────────────────────────────────────

  async getKlines(symbol: string, interval: string, limit = 220): Promise<Candle[]> {
    try {
      const res = await this.http.get<BybitResponse<{ list: string[][] }>>(
        '/v5/market/kline',
        { params: { category: 'linear', symbol, interval, limit } },
      );
      if (res.data.retCode !== 0) return [];

      const rows = res.data.result.list ?? [];
      const candles: Candle[] = rows.map((row) => ({
        timestamp: new Date(parseInt(row[0]!, 10)),
        open: parseFloat(row[1]!),
        high: parseFloat(row[2]!),
        low: parseFloat(row[3]!),
        close: parseFloat(row[4]!),
        volume: parseFloat(row[5]!),
      }));

      // Bybit returns newest first — sort ascending
      candles.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      return candles;
    } catch {
      return [];
    }
  }

  async getTicker(symbol: string): Promise<TickerInfo | null> {
    try {
      const res = await this.http.get<BybitResponse<{ list: Array<{ lastPrice: string; markPrice: string; volume24h: string; fundingRate: string }> }>>(
        '/v5/market/tickers',
        { params: { category: 'linear', symbol } },
      );
      const list = res.data.result.list ?? [];
      if (list.length === 0) return null;
      const t = list[0]!;
      return {
        lastPrice: parseFloat(t.lastPrice),
        markPrice: parseFloat(t.markPrice),
        volume24h: parseFloat(t.volume24h),
        fundingRate: parseFloat(t.fundingRate ?? '0'),
      };
    } catch {
      return null;
    }
  }

  async getInstrumentInfo(symbol: string): Promise<InstrumentInfo | null> {
    try {
      const res = await this.http.get<BybitResponse<{ list: Array<{ symbol: string; lotSizeFilter: Record<string, string>; priceFilter: Record<string, string>; leverageFilter: Record<string, string> }> }>>(
        '/v5/market/instruments-info',
        { params: { category: 'linear', symbol } },
      );
      const list = res.data.result.list ?? [];
      if (list.length === 0) return null;
      const inst = list[0]!;
      return {
        symbol: inst.symbol,
        minQty: parseFloat(inst.lotSizeFilter.minOrderQty ?? '0.001'),
        maxQty: parseFloat(inst.lotSizeFilter.maxOrderQty ?? '100'),
        qtyStep: parseFloat(inst.lotSizeFilter.qtyStep ?? '0.001'),
        tickSize: parseFloat(inst.priceFilter.tickSize ?? '0.01'),
        maxLeverage: parseFloat(inst.leverageFilter.maxLeverage ?? '100'),
      };
    } catch {
      return null;
    }
  }

  // ── Trading config ───────────────────────────────────────────

  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      const data = await this.signedPost('/v5/position/set-leverage', {
        category: 'linear',
        symbol,
        buyLeverage: String(leverage),
        sellLeverage: String(leverage),
      });
      // retCode 110043 = "leverage not modified" — not an error
      if (data.retCode !== 0 && data.retCode !== 110043) {
        console.warn(`setLeverage(${symbol}, ${leverage}x): ${data.retMsg}`);
      }
    } catch (err) {
      console.warn(`setLeverage failed: ${(err as Error).message}`);
    }
  }

  async setMarginMode(symbol: string, mode: 'ISOLATED' | 'CROSS', leverage: number): Promise<void> {
    try {
      const tradeMode = mode === 'ISOLATED' ? 1 : 0;
      const data = await this.signedPost('/v5/position/switch-isolated', {
        category: 'linear',
        symbol,
        tradeMode,
        buyLeverage: String(leverage),
        sellLeverage: String(leverage),
      });
      if (data.retCode !== 0 && !data.retMsg.toLowerCase().includes('not modified')) {
        console.warn(`setMarginMode(${symbol}, ${mode}): ${data.retMsg}`);
      }
    } catch (err) {
      console.warn(`setMarginMode failed: ${(err as Error).message}`);
    }
  }

  // ── Orders ───────────────────────────────────────────────────

  async placeLimitOrder(
    symbol: string,
    side: 'Buy' | 'Sell',
    qty: number,
    price: number,
    sl: number,
    tp: number,
  ): Promise<OrderResult> {
    try {
      const data = await this.signedPost<{ orderId: string }>('/v5/order/create', {
        category: 'linear',
        symbol,
        side,
        orderType: 'Limit',
        qty: String(qty),
        price: String(price),
        stopLoss: String(sl),
        takeProfit: String(tp),
        slTriggerBy: 'MarkPrice',
        tpTriggerBy: 'MarkPrice',
        timeInForce: 'GTC',
      });
      if (data.retCode !== 0) {
        return { orderId: '', success: false, message: data.retMsg };
      }
      return { orderId: data.result.orderId, success: true, message: 'OK' };
    } catch (err) {
      return { orderId: '', success: false, message: (err as Error).message };
    }
  }

  async placeMarketOrder(
    symbol: string,
    side: 'Buy' | 'Sell',
    qty: number,
    reduceOnly = false,
  ): Promise<OrderResult> {
    try {
      const data = await this.signedPost<{ orderId: string }>('/v5/order/create', {
        category: 'linear',
        symbol,
        side,
        orderType: 'Market',
        qty: String(qty),
        timeInForce: 'GTC',
        reduceOnly,
      });
      if (data.retCode !== 0) {
        return { orderId: '', success: false, message: data.retMsg };
      }
      return { orderId: data.result.orderId, success: true, message: 'OK' };
    } catch (err) {
      return { orderId: '', success: false, message: (err as Error).message };
    }
  }

  async cancelOrder(symbol: string, orderId: string): Promise<boolean> {
    try {
      const data = await this.signedPost('/v5/order/cancel', {
        category: 'linear',
        symbol,
        orderId,
      });
      return data.retCode === 0;
    } catch {
      return false;
    }
  }

  async cancelAllOrders(symbol: string): Promise<boolean> {
    try {
      const data = await this.signedPost('/v5/order/cancel-all', {
        category: 'linear',
        symbol,
      });
      return data.retCode === 0;
    } catch {
      return false;
    }
  }

  async getOpenOrders(symbol: string): Promise<Array<{ orderId: string; orderStatus: string }>> {
    try {
      const data = await this.signedGet<{ list: Array<{ orderId: string; orderStatus: string }> }>(
        '/v5/order/realtime',
        { category: 'linear', symbol, limit: '50' },
      );
      return data.result.list ?? [];
    } catch {
      return [];
    }
  }

  async getOrderStatus(symbol: string, orderId: string): Promise<{ status: string; avgPrice: number } | null> {
    try {
      const data = await this.signedGet<{ list: Array<{ orderStatus: string; avgPrice: string }> }>(
        '/v5/order/history',
        { category: 'linear', symbol, orderId },
      );
      const list = data.result.list ?? [];
      if (list.length === 0) return null;
      return {
        status: list[0]!.orderStatus,
        avgPrice: parseFloat(list[0]!.avgPrice ?? '0'),
      };
    } catch {
      return null;
    }
  }

  // ── Positions ────────────────────────────────────────────────

  async getPosition(symbol: string): Promise<PositionInfo | null> {
    try {
      const data = await this.signedGet<{
        list: Array<{
          symbol: string;
          side: string;
          size: string;
          avgPrice: string;
          markPrice: string;
          unrealisedPnl: string;
          leverage: string;
          liqPrice: string;
          stopLoss: string;
          takeProfit: string;
        }>;
      }>('/v5/position/list', { category: 'linear', symbol });

      const list = data.result.list ?? [];
      for (const pos of list) {
        const size = parseFloat(pos.size);
        if (size > 0) {
          return {
            symbol: pos.symbol,
            side: pos.side as 'Buy' | 'Sell',
            size,
            entryPrice: parseFloat(pos.avgPrice),
            markPrice: parseFloat(pos.markPrice),
            unrealizedPnl: parseFloat(pos.unrealisedPnl),
            leverage: parseFloat(pos.leverage),
            liqPrice: parseFloat(pos.liqPrice ?? '0'),
            stopLoss: parseFloat(pos.stopLoss ?? '0'),
            takeProfit: parseFloat(pos.takeProfit ?? '0'),
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async closePosition(symbol: string, side: 'Buy' | 'Sell', qty: number): Promise<OrderResult> {
    const closeSide = side === 'Buy' ? 'Sell' : 'Buy';
    return this.placeMarketOrder(symbol, closeSide, qty, true);
  }

  // ── Rounding helpers ─────────────────────────────────────────

  roundQty(qty: number, qtyStep: number): number {
    if (qtyStep <= 0) return qty;
    return Math.round(qty / qtyStep) * qtyStep;
  }

  roundPrice(price: number, tickSize: number): number {
    if (tickSize <= 0) return price;
    return Math.round(price / tickSize) * tickSize;
  }
}
