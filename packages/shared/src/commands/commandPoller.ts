import { SupabaseClient } from '@supabase/supabase-js';
import { BotName } from '../types/trade.js';

export type CommandType = 'PAUSE' | 'RESUME' | 'FLATTEN';
export type CommandHandler = (command: CommandType) => Promise<void>;

interface BotCommandRow {
  id: string;
  bot_name: string;
  command: string;
  status: string;
  created_at: string;
  executed_at: string | null;
}

export class CommandPoller {
  private supabase: SupabaseClient;
  private botName: BotName;
  private handler: CommandHandler;
  private intervalId: NodeJS.Timeout | null = null;

  constructor(supabase: SupabaseClient, botName: BotName, handler: CommandHandler) {
    this.supabase = supabase;
    this.botName = botName;
    this.handler = handler;
  }

  start(intervalMs: number = 10000): void {
    this.intervalId = setInterval(() => void this.poll(), intervalMs);
    console.log(`CommandPoller started for ${this.botName} (every ${intervalMs}ms)`);
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async poll(): Promise<void> {
    try {
      const { data: commands } = await this.supabase
        .from('bot_commands')
        .select('*')
        .eq('bot_name', this.botName)
        .eq('status', 'PENDING')
        .order('created_at', { ascending: true })
        .limit(5);

      if (!commands || (commands as BotCommandRow[]).length === 0) return;

      for (const cmd of commands as BotCommandRow[]) {
        try {
          await this.handler(cmd.command as CommandType);
          await this.supabase
            .from('bot_commands')
            .update({ status: 'EXECUTED', executed_at: new Date().toISOString() })
            .eq('id', cmd.id);
          console.log(`Command executed: ${cmd.command}`);
        } catch (err) {
          await this.supabase
            .from('bot_commands')
            .update({ status: 'FAILED' })
            .eq('id', cmd.id);
          console.error(`Command failed: ${cmd.command} — ${(err as Error).message}`);
        }
      }
    } catch {
      // Non-fatal — will retry next interval
    }
  }
}
