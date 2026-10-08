import { SupabaseClient } from '@supabase/supabase-js';
import { BotName } from '../types/trade.js';

export class HeartbeatReporter {
  private supabase: SupabaseClient;
  private botName: BotName;
  private paused: boolean = false;

  constructor(supabase: SupabaseClient, botName: BotName) {
    this.supabase = supabase;
    this.botName = botName;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  async send(
    cycleDurationMs: number,
    activePositions: number,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    try {
      const mem = process.memoryUsage();
      await this.supabase.from('bot_heartbeats').insert({
        bot_name: this.botName,
        status: this.paused ? 'PAUSED' : 'OK',
        mem_mb: Math.round(mem.rss / 1024 / 1024),
        cycle_duration_ms: cycleDurationMs,
        active_positions: activePositions,
        ...(metadata !== undefined ? { metadata } : {}),
      });
    } catch (err) {
      console.warn(`Heartbeat failed: ${(err as Error).message}`);
    }
  }
}
