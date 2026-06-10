import type { SupabaseClient } from '@supabase/supabase-js';

export type BotName = 'fvg' | 'ict' | 'onchain' | 'tsmom';

export interface SignalAuditEvent {
  symbol: string;
  stage: string;
  outcome: 'PASS' | 'REJECT';
  rejectionReason?: string;
  metadata?: Record<string, unknown>;
}

export interface SignalAuditorOptions {
  enabled?: boolean;
  batchSize?: number;
  flushIntervalMs?: number;
  onError?: (err: Error) => void;
}

/**
 * Fire-and-forget pipeline event logger.
 *
 * Buffers events in memory and flushes batches to signal_audit table.
 * Never throws. Never blocks. If Supabase is down, events are dropped.
 *
 * Usage:
 *   const auditor = new SignalAuditor(supabase, 'fvg');
 *   auditor.log({ symbol: 'BTCUSDT', stage: 'MIN_SIZE_CHECK', outcome: 'REJECT',
 *                 rejectionReason: 'below_threshold',
 *                 metadata: { actual: 0.0021, threshold: 0.003 } });
 *   // bot continues immediately, write happens async
 */
export class SignalAuditor {
  private buffer: Array<SignalAuditEvent & { bot_name: BotName; timestamp: string }> = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private enabled: boolean;
  private batchSize: number;
  private flushIntervalMs: number;
  private onError: (err: Error) => void;

  constructor(
    private supabase: SupabaseClient | null,
    private botName: BotName,
    options: SignalAuditorOptions = {}
  ) {
    this.enabled = options.enabled !== false && supabase !== null;
    this.batchSize = options.batchSize ?? 50;
    this.flushIntervalMs = options.flushIntervalMs ?? 5000;
    this.onError = options.onError ?? ((err) => console.error('[signal_audit]', err.message));

    if (this.enabled) {
      this.startFlushTimer();
    }
  }

  /**
   * Log a pipeline event. Returns immediately. Write happens async.
   * Safe to call from anywhere — never throws.
   */
  log(event: SignalAuditEvent): void {
    if (!this.enabled) return;

    try {
      this.buffer.push({
        ...event,
        bot_name: this.botName,
        timestamp: new Date().toISOString(),
      });

      if (this.buffer.length >= this.batchSize) {
        this.flush().catch(this.onError);
      }
    } catch (err) {
      this.onError(err as Error);
    }
  }

  /**
   * Flush buffered events to Supabase.
   * Called automatically every flushIntervalMs and when buffer reaches batchSize.
   * Call manually before shutdown to avoid losing buffered events.
   */
  async flush(): Promise<void> {
    if (!this.enabled || this.buffer.length === 0 || !this.supabase) return;

    const batch = this.buffer.splice(0, this.buffer.length);

    try {
      const rows = batch.map(({ rejectionReason, ...rest }) => ({
        ...rest,
        rejection_reason: rejectionReason,
      }));
      const { error } = await this.supabase
        .from('signal_audit')
        .insert(rows);

      if (error) {
        this.onError(new Error(`Flush failed: ${error.message}`));
        // Note: dropped events. Do NOT re-buffer to prevent unbounded memory growth.
      }
    } catch (err) {
      this.onError(err as Error);
    }
  }

  /**
   * Stop the flush timer and flush remaining events.
   * Call in bot shutdown handler.
   */
  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      this.flush().catch(this.onError);
    }, this.flushIntervalMs);

    // Don't keep process alive just for the timer
    if (this.flushTimer.unref) this.flushTimer.unref();
  }
}
