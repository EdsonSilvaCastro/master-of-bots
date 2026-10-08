export interface PerformanceAlert {
  shouldPause: boolean;
  pauseReason?: string;
  shouldAlert: boolean;
  alertMessage?: string;
}

export interface PerformanceSummary {
  tradeCount: number;
  rollingWinRate20: number | null;  // null until 20 trades
  rollingPF30: number | null;       // null until 30 trades
  drawdownFromPeak: number;         // 0–1
}

/**
 * Rolling performance circuit breaker for unit-02-onchain.
 *
 * Pause conditions (evaluated after every closed trade):
 *   - Drawdown from peak equity ≥ 10% (pre-kill-switch warning)
 *   - Rolling 30-trade profit factor < 0.90 (structural negative edge)
 *
 * Alert condition (no pause):
 *   - Rolling 20-trade win rate < 45% (WR below break-even threshold)
 */
export class PerformanceTracker {
  private readonly pnls: number[] = [];
  private peakEquity: number;

  constructor(initialEquity: number) {
    this.peakEquity = initialEquity;
  }

  /** Call after every trade close. Returns an alert/pause decision. */
  recordClose(pnlUsdt: number, currentEquity: number): PerformanceAlert {
    this.pnls.push(pnlUsdt);
    if (currentEquity > this.peakEquity) {
      this.peakEquity = currentEquity;
    }
    return this.evaluate(currentEquity);
  }

  getSummary(currentEquity: number): PerformanceSummary {
    return {
      tradeCount: this.pnls.length,
      rollingWinRate20: this.rollingWinRate(20),
      rollingPF30: this.rollingPF(30),
      drawdownFromPeak: this.drawdown(currentEquity),
    };
  }

  private evaluate(currentEquity: number): PerformanceAlert {
    const dd = this.drawdown(currentEquity);
    const pf = this.rollingPF(30);
    const wr = this.rollingWinRate(20);

    const pauseReasons: string[] = [];
    const alertLines: string[] = [];

    if (dd >= 0.10) {
      pauseReasons.push(`drawdown ${(dd * 100).toFixed(1)}% ≥ 10%`);
    }
    if (pf !== null && pf < 0.90) {
      pauseReasons.push(`rolling-30 PF ${pf.toFixed(3)} < 0.90`);
    }
    if (wr !== null && wr < 0.45) {
      alertLines.push(`rolling-20 WR ${(wr * 100).toFixed(1)}% < 45%`);
    }

    const shouldPause = pauseReasons.length > 0;
    const allLines = [...pauseReasons.map((r) => `PAUSE: ${r}`), ...alertLines];

    return {
      shouldPause,
      pauseReason: shouldPause ? pauseReasons.join('; ') : undefined,
      shouldAlert: allLines.length > 0,
      alertMessage: allLines.length > 0 ? allLines.join('\n') : undefined,
    };
  }

  private drawdown(currentEquity: number): number {
    return this.peakEquity > 0 ? Math.max(0, 1 - currentEquity / this.peakEquity) : 0;
  }

  private rollingWinRate(n: number): number | null {
    const window = this.pnls.slice(-n);
    if (window.length < n) return null;
    return window.filter((p) => p > 0).length / window.length;
  }

  private rollingPF(n: number): number | null {
    const window = this.pnls.slice(-n);
    if (window.length < n) return null;
    const grossWin = window.filter((p) => p > 0).reduce((s, p) => s + p, 0);
    const grossLoss = Math.abs(window.filter((p) => p < 0).reduce((s, p) => s + p, 0));
    if (grossLoss === 0) return grossWin > 0 ? Infinity : 1;
    return grossWin / grossLoss;
  }
}
