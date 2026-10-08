// ============================================================
// Paper portfolio — weight-targeting execution simulator (4H)
//
// Identical logic to unit-04's paperPortfolio.ts; maintained
// separately to keep units independent.
// ============================================================

import { TradeLogger, TelegramNotifier } from '@nerv/shared';

const COST_PER_SIDE = 0.00075; // 0.055% taker + 0.02% slippage

interface Holding {
  weight: number;
  entryPrice: number;
  tradeId: string | null;
}

export class PaperPortfolio4h {
  private equity: number;
  private holdings = new Map<string, Holding>();
  private lastPrices = new Map<string, number>();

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

  getWeight(symbol: string): number {
    return this.holdings.get(symbol)?.weight ?? 0;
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

  /** Move a symbol to its target weight, charging costs on the traded delta. */
  async setWeight(symbol: string, target: number, price: number): Promise<void> {
    const h = this.holdings.get(symbol) ?? { weight: 0, entryPrice: 0, tradeId: null };
    const delta = target - h.weight;
    if (delta === 0) return;

    this.equity *= 1 - Math.abs(delta) * COST_PER_SIDE;

    const crossesFlat = h.weight !== 0 && (target === 0 || Math.sign(target) !== Math.sign(h.weight));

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

    if (target !== 0 && (h.weight === 0 || crossesFlat)) {
      const sizeUsdt = +(this.equity * Math.abs(target)).toFixed(2);
      h.tradeId = await this.tradeLogger.logOpen({
        symbol,
        direction: target > 0 ? 'LONG' : 'SHORT',
        entry_price: price,
        stop_loss: 0,
        take_profit: 0,
        size_usdt: sizeUsdt,
        leverage: 1,
        status: 'OPEN',
        signal_metadata: { strategy: 'TSMOM-VT-4H', targetWeight: target },
        confidence: 'FULL',
        opened_at: new Date().toISOString(),
        is_paper: true,
      });
      h.entryPrice = price;
      await this.telegram.send(
        `${target > 0 ? '🟢 LONG' : '🔴 SHORT'} ${symbol} @ ${price.toFixed(2)} | weight ${(target * 100).toFixed(0)}% | $${sizeUsdt}`,
      );
    }

    h.weight = target;
    this.lastPrices.set(symbol, price);
    this.holdings.set(symbol, h);
  }

  async flattenAll(prices: Map<string, number>): Promise<void> {
    for (const [symbol, h] of this.holdings) {
      if (h.weight === 0) continue;
      const price = prices.get(symbol) ?? this.lastPrices.get(symbol);
      if (price !== undefined) await this.setWeight(symbol, 0, price);
    }
  }
}
