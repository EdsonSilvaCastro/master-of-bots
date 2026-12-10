// ============================================================
// Paper portfolio — weight-targeting execution simulator
//
// Holds signed weights per symbol against a USDT balance.
// Marks to market on every cycle; charges the same per-side
// cost as the backtest (0.075%) so live-paper results remain
// comparable to research/EDGE.md numbers.
// ============================================================

import { TradeLogger, TelegramNotifier } from '@nerv/shared';

const COST_PER_SIDE = 0.00075;

interface Holding {
  weight: number;        // signed, fraction of equity
  entryPrice: number;    // VWAP-ish reference for the open trade record
  tradeId: string | null;
  openedAt: string;
}

export interface FundingSettlement {
  ts: number;   // settlement time, ms
  rate: number; // per-settlement rate; longs pay when positive
}

export class PaperPortfolio {
  private equity: number;
  private holdings = new Map<string, Holding>();
  private lastPrices = new Map<string, number>();
  // Last funding settlement already applied, per symbol. Persisted in the
  // heartbeat so a restart never charges the same settlement twice.
  private fundingCursor = new Map<string, number>();
  private fundingPnl = 0;

  constructor(
    initialBalance: number,
    private readonly tradeLogger: TradeLogger,
    private readonly telegram: TelegramNotifier,
  ) {
    this.equity = initialBalance;
  }

  getEquity(): number {
    return this.equity;
  }

  /**
   * Restore state persisted before a restart (equity from the last
   * heartbeat, holdings from OPEN rows in unified_trades). Call once,
   * before the first markToMarket — lastPrices seeds on that first
   * cycle, so the mark between the pre-restart price and now is
   * skipped rather than double-counted.
   */
  restoreState(
    equity: number,
    holdings: Array<{ symbol: string; weight: number; entryPrice: number; tradeId: string; openedAt: string }>,
  ): void {
    this.equity = equity;
    for (const h of holdings) {
      this.holdings.set(h.symbol, {
        weight: h.weight,
        entryPrice: h.entryPrice,
        tradeId: h.tradeId,
        openedAt: h.openedAt,
      });
    }
  }

  /** Restore the funding cursor and cumulative funding PnL persisted before a restart. */
  restoreFunding(cursor: Record<string, number>, fundingPnl: number): void {
    for (const [s, ts] of Object.entries(cursor)) this.fundingCursor.set(s, ts);
    this.fundingPnl = fundingPnl;
  }

  getWeight(symbol: string): number {
    return this.holdings.get(symbol)?.weight ?? 0;
  }

  /** Current signed weights, for persistence (resizes are not in unified_trades). */
  getWeights(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [s, h] of this.holdings) if (h.weight !== 0) out[s] = h.weight;
    return out;
  }

  getFundingCursor(): Record<string, number> {
    return Object.fromEntries(this.fundingCursor);
  }

  getFundingPnl(): number {
    return this.fundingPnl;
  }

  /**
   * Apply funding settlements newer than the symbol's cursor at the
   * current weight, same sign convention as research/backtest.mjs
   * (equity *= 1 - w * rate). Call BEFORE rebalancing, so a settlement
   * is charged on the position that was actually held through it.
   * With no cursor yet (first run) nothing is backfilled: the cursor
   * starts at `nowMs`.
   */
  accrueFunding(symbol: string, settlements: FundingSettlement[], nowMs: number): void {
    const cursor = this.fundingCursor.get(symbol);
    if (cursor === undefined) {
      this.fundingCursor.set(symbol, nowMs);
      return;
    }
    const w = this.getWeight(symbol);
    let latest = cursor;
    for (const { ts, rate } of [...settlements].sort((a, b) => a.ts - b.ts)) {
      if (ts <= cursor || ts > nowMs) continue;
      if (w !== 0) {
        const before = this.equity;
        this.equity *= 1 - w * rate;
        this.fundingPnl += this.equity - before;
      }
      latest = ts;
    }
    this.fundingCursor.set(symbol, latest);
  }

  openPositionCount(): number {
    return [...this.holdings.values()].filter((h) => h.weight !== 0).length;
  }

  /** Mark holdings to market using fresh prices. Call once per cycle BEFORE rebalancing. */
  markToMarket(prices: Map<string, number>): void {
    for (const [symbol, h] of this.holdings) {
      if (h.weight === 0) continue;
      const prev = this.lastPrices.get(symbol);
      const cur = prices.get(symbol);
      if (prev === undefined || cur === undefined) continue;
      const r = cur / prev - 1;
      this.equity *= 1 + h.weight * r;
    }
    for (const [s, p] of prices) this.lastPrices.set(s, p);
  }

  /**
   * Move a symbol to its target weight. Charges costs on the traded
   * delta, logs open/close to unified_trades, notifies Telegram.
   */
  async setWeight(symbol: string, target: number, price: number): Promise<void> {
    const h = this.holdings.get(symbol) ?? {
      weight: 0, entryPrice: 0, tradeId: null, openedAt: '',
    };
    const delta = target - h.weight;
    if (delta === 0) return;

    this.equity *= 1 - Math.abs(delta) * COST_PER_SIDE;

    const crossesFlat = h.weight !== 0 && (target === 0 || Math.sign(target) !== Math.sign(h.weight));

    // Close existing record when flattening or flipping direction
    if (crossesFlat && h.tradeId) {
      const dir = h.weight > 0 ? 1 : -1;
      const grossPct = dir * (price / h.entryPrice - 1) * 100;
      const pnlUsdt = this.equity * Math.abs(h.weight) * (grossPct / 100);
      await this.tradeLogger.logClose(h.tradeId, {
        exit_price: price,
        pnl_usdt: +pnlUsdt.toFixed(2),
        pnl_pct: +grossPct.toFixed(2),
        rr_achieved: 0,
        status: 'CLOSED',
        mae_pct: 0,
        mfe_pct: 0,
      });
      await this.telegram.send(
        `Closed ${h.weight > 0 ? 'LONG' : 'SHORT'} ${symbol} @ ${price.toFixed(2)} (${grossPct >= 0 ? '+' : ''}${grossPct.toFixed(2)}%)`,
      );
      h.tradeId = null;
    }

    // Open a new record when entering from flat (or after a flip)
    if (target !== 0 && (h.weight === 0 || crossesFlat)) {
      const sizeUsdt = +(this.equity * Math.abs(target)).toFixed(2);
      h.tradeId = await this.tradeLogger.logOpen({
        symbol,
        direction: target > 0 ? 'LONG' : 'SHORT',
        entry_price: price,
        stop_loss: 0,   // TSMOM exits via signal flip / vol resize, not fixed SL
        take_profit: 0,
        size_usdt: sizeUsdt,
        leverage: 1,
        status: 'OPEN',
        signal_metadata: { strategy: 'TSMOM-VT', targetWeight: target },
        confidence: 'FULL',
        opened_at: new Date().toISOString(),
        is_paper: true,
      });
      h.entryPrice = price;
      h.openedAt = new Date().toISOString();
      await this.telegram.send(
        `${target > 0 ? '🟢 LONG' : '🔴 SHORT'} ${symbol} @ ${price.toFixed(2)} | weight ${(target * 100).toFixed(0)}% | $${sizeUsdt}`,
      );
    }

    h.weight = target;
    this.lastPrices.set(symbol, price);
    this.holdings.set(symbol, h);
  }

  /** Flatten everything (kill switch / FLATTEN command). */
  async flattenAll(prices: Map<string, number>): Promise<void> {
    for (const [symbol, h] of this.holdings) {
      if (h.weight === 0) continue;
      const price = prices.get(symbol) ?? this.lastPrices.get(symbol);
      if (price !== undefined) await this.setWeight(symbol, 0, price);
    }
  }
}
