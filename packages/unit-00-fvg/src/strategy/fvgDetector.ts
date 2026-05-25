// ============================================================
// FVG STRATEGY ENGINE — V2: FVG + Trend (EMA200)
// Pure TypeScript port of strategy.py
// ============================================================

import { ema, sma } from '@nerv/shared';
import type { SignalAuditor } from '@nerv/shared';
import type {
  Candle,
  CandleWithIndicators,
  FVGSignal,
  TradeResult,
  StrategyStats,
} from '../types/index.js';

export interface StrategyConfig {
  tpPct: number;
  minFvgPct: number;
  maxSlPct: number;
  impulseBodyRatio: number;
  emaTrendPeriod: number;
  fillLookbackCandles: number;
  useTrendFilter: boolean;
  useVolumeFilter: boolean;
  volThreshold: number;
}

export class FVGStrategyEngine {
  private readonly config: StrategyConfig;
  private readonly auditor?: SignalAuditor;
  private readonly symbolName: string;
  private activeSignals: FVGSignal[] = [];
  private completedTrades: TradeResult[] = [];

  constructor(config: StrategyConfig, auditor?: SignalAuditor, symbolName?: string) {
    this.config = config;
    this.auditor = auditor;
    this.symbolName = symbolName ?? 'UNKNOWN';
  }

  // ── Public API ───────────────────────────────────────────────

  /** Process latest candles. Returns a new signal if an FVG is detected. */
  updateCandles(candles: Candle[]): FVGSignal | null {
    const minNeeded = this.config.emaTrendPeriod + 10;
    if (candles.length < minNeeded) return null;

    const enriched = this.addIndicators(candles);
    return this.checkFvg(enriched);
  }

  /** Simulate fill checks for limit orders (price polling). */
  checkPendingFills(currentPrice: number, currentTime: Date): FVGSignal | null {
    for (const signal of this.activeSignals) {
      if (signal.status !== 'pending') continue;
      const reached =
        (signal.direction === 'LONG' && currentPrice <= signal.entryPrice) ||
        (signal.direction === 'SHORT' && currentPrice >= signal.entryPrice);
      if (reached) {
        signal.status = 'filled';
        signal.filledAt = currentPrice;
        signal.filledTime = currentTime;
        return signal;
      }
    }
    return null;
  }

  /** Expire pending signals older than fillLookbackCandles candles. */
  cancelExpiredSignals(currentCandleIdx: number): void {
    for (const signal of this.activeSignals) {
      if (
        signal.status === 'pending' &&
        currentCandleIdx - signal.candleIdx > this.config.fillLookbackCandles
      ) {
        signal.status = 'expired';
      }
    }
  }

  getActivePosition(): FVGSignal | null {
    return this.activeSignals.find((s) => s.status === 'filled') ?? null;
  }

  getPendingSignals(): FVGSignal[] {
    return this.activeSignals.filter((s) => s.status === 'pending');
  }

  addCompletedTrade(trade: TradeResult): void {
    this.completedTrades.push(trade);
    trade.signal.status = 'closed';
  }

  getStats(): StrategyStats {
    if (this.completedTrades.length === 0) {
      return {
        trades: 0, wins: 0, losses: 0, winRate: 0, totalPnlPct: 0,
        avgWin: 0, avgLoss: 0, bestTrade: 0, worstTrade: 0,
        pendingSignals: this.getPendingSignals().length,
        activePosition: this.getActivePosition() !== null,
      };
    }

    const wins = this.completedTrades.filter((t) => t.pnlPct > 0);
    const losses = this.completedTrades.filter((t) => t.pnlPct <= 0);
    const totalPnlPct = this.completedTrades.reduce((s, t) => s + t.pnlPct * 100, 0);
    const allPnl = this.completedTrades.map((t) => t.pnlPct * 100);

    return {
      trades: this.completedTrades.length,
      wins: wins.length,
      losses: losses.length,
      winRate: (wins.length / this.completedTrades.length) * 100,
      totalPnlPct,
      avgWin: wins.length > 0 ? wins.reduce((s, t) => s + t.pnlPct * 100, 0) / wins.length : 0,
      avgLoss: losses.length > 0 ? losses.reduce((s, t) => s + t.pnlPct * 100, 0) / losses.length : 0,
      bestTrade: Math.max(...allPnl),
      worstTrade: Math.min(...allPnl),
      pendingSignals: this.getPendingSignals().length,
      activePosition: this.getActivePosition() !== null,
    };
  }

  // ── Private helpers ──────────────────────────────────────────

  private addIndicators(candles: Candle[]): CandleWithIndicators[] {
    const closes = candles.map((c) => c.close);
    const volumes = candles.map((c) => c.volume);

    // EMA-200 trend (same alpha as Python ewm(span=period, adjust=False))
    const emaTrend = ema(closes, this.config.emaTrendPeriod);

    // Volume SMA-20
    const volSma = sma(volumes, 20);

    // RSI-14
    const rsiValues = this.calcRsi(closes, 14);

    return candles.map((c, i) => ({
      ...c,
      emaTrend: emaTrend[i] ?? NaN,
      volSma: volSma[i] ?? NaN,
      rsi: rsiValues[i] ?? NaN,
    }));
  }

  /** Wilder RSI (matches Python's ewm(alpha=1/14, min_periods=14)). */
  private calcRsi(closes: number[], period: number): number[] {
    const result: number[] = new Array(closes.length).fill(NaN);
    if (closes.length < period + 1) return result;

    const gains: number[] = [0];
    const losses: number[] = [0];
    for (let i = 1; i < closes.length; i++) {
      const diff = closes[i]! - closes[i - 1]!;
      gains.push(Math.max(diff, 0));
      losses.push(Math.max(-diff, 0));
    }

    // Wilder smoothing (alpha = 1/period) — matches Python ewm(alpha=1/14)
    const alpha = 1 / period;
    const avgGains: number[] = [gains[0]!];
    const avgLosses: number[] = [losses[0]!];
    for (let i = 1; i < gains.length; i++) {
      avgGains.push(gains[i]! * alpha + avgGains[i - 1]! * (1 - alpha));
      avgLosses.push(losses[i]! * alpha + avgLosses[i - 1]! * (1 - alpha));
    }

    for (let i = period; i < closes.length; i++) {
      const ag = avgGains[i] ?? 0;
      const al = avgLosses[i] ?? 0;
      result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }

    return result;
  }

  /** Check the last 3 candles for a valid FVG. */
  private checkFvg(candles: CandleWithIndicators[]): FVGSignal | null {
    const cfg = this.config;

    // Only one trade at a time
    if (this.getActivePosition() !== null) return null;
    if (this.getPendingSignals().length > 0) return null;

    const i = candles.length - 1;
    if (i < 2) return null;

    const c1 = candles[i - 2]!;
    const c2 = candles[i - 1]!;  // impulse candle
    const c3 = candles[i]!;

    const c2Body = c2.close - c2.open;
    const c2Range = c2.high - c2.low;
    if (c2Range === 0) return null;

    const bodyRatio = Math.abs(c2Body) / c2Range;
    if (bodyRatio < cfg.impulseBodyRatio) {
      this.auditor?.log({ symbol: this.symbolName, stage: 'BODY_RATIO_CHECK', outcome: 'REJECT', rejectionReason: `bodyRatio ${bodyRatio.toFixed(2)} < ${cfg.impulseBodyRatio}`, metadata: { bodyRatio } });
      return null;
    }

    // ── Bullish FVG ──────────────────────────────────────────
    if (c2Body > 0) {
      const fvgTop = c3.low;
      const fvgBottom = c1.high;

      if (fvgTop > fvgBottom) {
        const fvgSizePct = (fvgTop - fvgBottom) / fvgBottom;
        this.auditor?.log({ symbol: this.symbolName, stage: 'PATTERN_DETECTED', outcome: 'PASS', metadata: { direction: 'LONG', fvgSizePct: +fvgSizePct.toFixed(5) } });

        if (fvgSizePct >= cfg.minFvgPct) {
          const entryPrice = fvgTop;
          const slPrice = c1.low;
          const slPct = (entryPrice - slPrice) / entryPrice;

          if (slPct > 0 && slPct <= cfg.maxSlPct) {
            const tpPrice = entryPrice * (1 + cfg.tpPct);

            // Trend filter: close must be above EMA200
            if (cfg.useTrendFilter && isFinite(c3.emaTrend) && c3.close < c3.emaTrend) {
              this.auditor?.log({ symbol: this.symbolName, stage: 'EMA200_CHECK', outcome: 'REJECT', rejectionReason: `close ${c3.close.toFixed(2)} below EMA200 ${c3.emaTrend.toFixed(2)}`, metadata: { close: c3.close, ema200: c3.emaTrend } });
              return null;
            }

            // Volume filter (optional)
            if (
              cfg.useVolumeFilter &&
              isFinite(c2.volSma) &&
              c2.volSma > 0 &&
              c2.volume < c2.volSma * cfg.volThreshold
            ) {
              return null;
            }

            const signal = this.makeSignal('bullish', 'LONG', c3.timestamp, {
              fvgTop, fvgBottom, entryPrice, slPrice, tpPrice, slPct,
              tpPct: cfg.tpPct, fvgSizePct, bodyRatio, i,
              trendAligned: true,
            });
            this.auditor?.log({ symbol: this.symbolName, stage: 'SIGNAL_EMITTED', outcome: 'PASS', metadata: { direction: 'LONG', entryPrice, slPct: +slPct.toFixed(4), fvgSizePct: +fvgSizePct.toFixed(5) } });
            this.activeSignals.push(signal);
            return signal;
          }
        } else {
          this.auditor?.log({ symbol: this.symbolName, stage: 'MIN_SIZE_CHECK', outcome: 'REJECT', rejectionReason: `fvgSizePct ${(fvgSizePct * 100).toFixed(3)}% < min ${(cfg.minFvgPct * 100).toFixed(3)}%`, metadata: { direction: 'LONG', fvgSizePct: +fvgSizePct.toFixed(5) } });
        }
      }
    }

    // ── Bearish FVG ──────────────────────────────────────────
    if (c2Body < 0) {
      const fvgTop = c1.low;
      const fvgBottom = c3.high;

      if (fvgTop > fvgBottom) {
        const fvgSizePct = (fvgTop - fvgBottom) / fvgBottom;
        this.auditor?.log({ symbol: this.symbolName, stage: 'PATTERN_DETECTED', outcome: 'PASS', metadata: { direction: 'SHORT', fvgSizePct: +fvgSizePct.toFixed(5) } });

        if (fvgSizePct >= cfg.minFvgPct) {
          const entryPrice = fvgBottom;
          const slPrice = c1.high;
          const slPct = (slPrice - entryPrice) / entryPrice;

          if (slPct > 0 && slPct <= cfg.maxSlPct) {
            const tpPrice = entryPrice * (1 - cfg.tpPct);

            // Trend filter: close must be below EMA200
            if (cfg.useTrendFilter && isFinite(c3.emaTrend) && c3.close > c3.emaTrend) {
              this.auditor?.log({ symbol: this.symbolName, stage: 'EMA200_CHECK', outcome: 'REJECT', rejectionReason: `close ${c3.close.toFixed(2)} above EMA200 ${c3.emaTrend.toFixed(2)}`, metadata: { close: c3.close, ema200: c3.emaTrend } });
              return null;
            }

            if (
              cfg.useVolumeFilter &&
              isFinite(c2.volSma) &&
              c2.volSma > 0 &&
              c2.volume < c2.volSma * cfg.volThreshold
            ) {
              return null;
            }

            const signal = this.makeSignal('bearish', 'SHORT', c3.timestamp, {
              fvgTop, fvgBottom, entryPrice, slPrice, tpPrice, slPct,
              tpPct: cfg.tpPct, fvgSizePct, bodyRatio, i,
              trendAligned: true,
            });
            this.auditor?.log({ symbol: this.symbolName, stage: 'SIGNAL_EMITTED', outcome: 'PASS', metadata: { direction: 'SHORT', entryPrice, slPct: +slPct.toFixed(4), fvgSizePct: +fvgSizePct.toFixed(5) } });
            this.activeSignals.push(signal);
            return signal;
          }
        } else {
          this.auditor?.log({ symbol: this.symbolName, stage: 'MIN_SIZE_CHECK', outcome: 'REJECT', rejectionReason: `fvgSizePct ${(fvgSizePct * 100).toFixed(3)}% < min ${(cfg.minFvgPct * 100).toFixed(3)}%`, metadata: { direction: 'SHORT', fvgSizePct: +fvgSizePct.toFixed(5) } });
        }
      }
    }

    return null;
  }

  private makeSignal(
    signalType: 'bullish' | 'bearish',
    direction: 'LONG' | 'SHORT',
    timestamp: Date,
    p: {
      fvgTop: number; fvgBottom: number; entryPrice: number; slPrice: number;
      tpPrice: number; slPct: number; tpPct: number; fvgSizePct: number;
      bodyRatio: number; i: number; trendAligned: boolean;
    },
  ): FVGSignal {
    return {
      signalType,
      direction,
      timestamp,
      fvgTop: p.fvgTop,
      fvgBottom: p.fvgBottom,
      fvgMid: (p.fvgTop + p.fvgBottom) / 2,
      entryPrice: p.entryPrice,
      stopLoss: p.slPrice,
      takeProfit: p.tpPrice,
      slPct: p.slPct,
      tpPct: p.tpPct,
      fvgSizePct: p.fvgSizePct,
      impulseBodyRatio: p.bodyRatio,
      trendAligned: p.trendAligned,
      candleIdx: p.i,
      status: 'pending',
      orderId: null,
      filledAt: null,
      filledTime: null,
    };
  }
}
