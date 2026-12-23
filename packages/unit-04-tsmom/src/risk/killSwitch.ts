// ============================================================
// Drawdown kill switch
//
// Rule (DECISION-CRITERIA.md, 2026-12-23): when equity falls `limit`
// below its peak, flatten and stay in cash until the next UTC daily
// close, then resume with the peak restarted at current equity. The
// rule is automatic so research/backtest.mjs can replicate it.
//
// The all-time peak is tracked separately: MaxDD is always measured
// from it, so a trigger never hides losses.
// ============================================================

const DAY_MS = 86_400_000;

export type KillSwitchStatus = 'OK' | 'TRIGGERED' | 'HALTED' | 'RESUMED';

export interface KillSwitchState {
  peak_equity: number;
  all_time_peak: number;
  max_dd: number;
  kill_count: number;
  /** ms timestamp at which trading resumes; null when not halted. */
  kill_halt_until: number | null;
}

export class KillSwitch {
  private peak: number;
  private allTimePeak: number;
  private maxDD = 0;
  private count = 0;
  private haltUntil: number | null = null;

  constructor(private readonly limit: number, initialEquity: number) {
    this.peak = initialEquity;
    this.allTimePeak = initialEquity;
  }

  /** Restore persisted state. Heartbeats older than this module lack the newer fields. */
  restore(s: Partial<KillSwitchState>, equity: number): void {
    this.peak = Math.max(s.peak_equity ?? equity, equity);
    this.allTimePeak = Math.max(s.all_time_peak ?? this.peak, this.peak);
    this.maxDD = s.max_dd ?? 0;
    this.count = s.kill_count ?? 0;
    this.haltUntil = s.kill_halt_until ?? null;
  }

  /** Evaluate once per cycle, after mark-to-market and funding. */
  update(equity: number, nowMs: number): KillSwitchStatus {
    this.allTimePeak = Math.max(this.allTimePeak, equity);
    this.maxDD = Math.max(this.maxDD, 1 - equity / this.allTimePeak);

    if (this.haltUntil !== null) {
      if (nowMs < this.haltUntil) return 'HALTED';
      this.haltUntil = null;
      this.peak = equity;
      return 'RESUMED';
    }

    this.peak = Math.max(this.peak, equity);
    if (this.drawdown(equity) >= this.limit) {
      this.haltUntil = (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
      this.count++;
      return 'TRIGGERED';
    }
    return 'OK';
  }

  /** Drawdown from the kill switch's own peak (restarts after a trigger). */
  drawdown(equity: number): number {
    return 1 - equity / this.peak;
  }

  getMaxDD(): number { return this.maxDD; }
  getCount(): number { return this.count; }
  getPeak(): number { return this.peak; }

  getState(): KillSwitchState {
    return {
      peak_equity: +this.peak.toFixed(2),
      all_time_peak: +this.allTimePeak.toFixed(2),
      max_dd: +this.maxDD.toFixed(4),
      kill_count: this.count,
      kill_halt_until: this.haltUntil,
    };
  }
}
