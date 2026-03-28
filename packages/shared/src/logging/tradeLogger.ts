import { SupabaseClient } from '@supabase/supabase-js';
import { TradeRecord, BotName } from '../types/trade.js';
import { getCurrentKillzone } from '../utils/killzones.js';

type LogOpenInput = Omit<
  TradeRecord,
  | 'id'
  | 'bot_name'
  | 'exit_price'
  | 'pnl_usdt'
  | 'pnl_pct'
  | 'rr_achieved'
  | 'closed_at'
  | 'mae_pct'
  | 'mfe_pct'
  | 'killzone'
  | 'day_of_week'
  | 'hour_utc'
>;

type LogCloseInput = {
  exit_price: number;
  pnl_usdt: number;
  pnl_pct: number;
  rr_achieved: number;
  status: TradeRecord['status'];
  mae_pct: number;
  mfe_pct: number;
};

export class TradeLogger {
  private supabase: SupabaseClient;
  private botName: BotName;

  constructor(supabase: SupabaseClient, botName: BotName) {
    this.supabase = supabase;
    this.botName = botName;
  }

  async logOpen(trade: LogOpenInput): Promise<string | null> {
    const now = new Date();
    const record: Partial<TradeRecord> = {
      ...trade,
      bot_name: this.botName,
      exit_price: null,
      pnl_usdt: null,
      pnl_pct: null,
      rr_achieved: null,
      mae_pct: 0,
      mfe_pct: 0,
      killzone: getCurrentKillzone(now),
      day_of_week: now.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase(),
      hour_utc: now.getUTCHours(),
      closed_at: null,
    };

    const { data, error } = await this.supabase
      .from('unified_trades')
      .insert(record)
      .select('id')
      .single();

    if (error) {
      console.error(`TradeLogger.logOpen failed: ${error.message}`);
      return null;
    }
    return (data as { id: string } | null)?.id ?? null;
  }

  async logClose(tradeId: string, updates: LogCloseInput): Promise<void> {
    const { error } = await this.supabase
      .from('unified_trades')
      .update({ ...updates, closed_at: new Date().toISOString() })
      .eq('id', tradeId);

    if (error) {
      console.error(`TradeLogger.logClose failed: ${error.message}`);
    }
  }

  async updateMAEMFE(tradeId: string, mae: number, mfe: number): Promise<void> {
    const { error } = await this.supabase
      .from('unified_trades')
      .update({ mae_pct: mae, mfe_pct: mfe })
      .eq('id', tradeId);

    if (error) {
      console.error(`TradeLogger.updateMAEMFE failed: ${error.message}`);
    }
  }
}
