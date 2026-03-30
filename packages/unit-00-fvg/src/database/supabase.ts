// ============================================================
// SUPABASE TRADE LOGGER ADAPTER — FVG Bot
// Wraps @nerv/shared TradeLogger for the FVG bot
// ============================================================

import { createSupabaseClient, TradeLogger } from '@nerv/shared';
import type { TradeRecord } from '@nerv/shared';

// Re-export a convenience type for the supabase client
type SupabaseClient = ReturnType<typeof createSupabaseClient>;

let tradeLogger: TradeLogger | null = null;
let supabase: SupabaseClient | null = null;

export function initSupabase(url: string, key: string): void {
  supabase = createSupabaseClient(url, key);
  tradeLogger = new TradeLogger(supabase, 'fvg');
}

export function getSupabaseClient(): SupabaseClient | null {
  return supabase;
}

export async function logTradeOpen(trade: Omit<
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
>): Promise<string | null> {
  if (!tradeLogger) return null;
  try {
    return await tradeLogger.logOpen(trade);
  } catch (err) {
    console.warn(`logTradeOpen failed: ${(err as Error).message}`);
    return null;
  }
}

export async function logTradeClose(
  tradeId: string,
  close: {
    exitPrice: number;
    pnlUsd: number;
    pnlPct: number;
    rrAchieved: number;
    status: TradeRecord['status'];
    maePct: number;
    mfePct: number;
  },
): Promise<void> {
  if (!tradeLogger || !tradeId) return;
  try {
    await tradeLogger.logClose(tradeId, {
      exit_price: close.exitPrice,
      pnl_usdt: close.pnlUsd,
      pnl_pct: close.pnlPct,
      rr_achieved: close.rrAchieved,
      status: close.status,
      mae_pct: close.maePct,
      mfe_pct: close.mfePct,
    });
  } catch (err) {
    console.warn(`logTradeClose failed: ${(err as Error).message}`);
  }
}
