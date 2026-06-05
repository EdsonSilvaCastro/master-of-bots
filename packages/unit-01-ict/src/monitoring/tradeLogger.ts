// ============================================================
// Trade Logger Adapter — bridges ICT Trade type → unified_trades
// Replaces the old CSV + bot-specific Supabase write
// ============================================================

import { createSupabaseClient } from '@nerv/shared';
import type { Trade } from '../types/index.js';

// Map ICT trade statuses → unified schema statuses
const STATUS_MAP: Record<string, string> = {
  TP2_HIT: 'TP_HIT',
  TP1_HIT: 'TP_HIT',
  STOPPED: 'STOPPED',
  KILLED: 'STOPPED',
  MANUAL: 'MANUAL',
  STRUCTURAL: 'CLOSED',
  TIME_EXIT: 'CLOSED',
  OPEN: 'OPEN',
  PENDING: 'OPEN',
};

/**
 * Log a completed trade to unified_trades.
 * Maintains the same signature as the old tradeLogger so positionManager.ts is unchanged.
 */
export async function logTrade(trade: Trade): Promise<void> {
  // Prefer the dashboard service key (bypasses RLS) over the bot-scoped anon key
  const url = process.env['DASHBOARD_SUPABASE_URL'] ?? process.env['SUPABASE_URL'];
  const key = process.env['DASHBOARD_SUPABASE_SERVICE_KEY']
    ?? process.env['SUPABASE_SERVICE_KEY']
    ?? process.env['SUPABASE_ANON_KEY'];

  if (!url || !key) {
    console.warn('[TradeLogger] Supabase not configured — trade not persisted');
    return;
  }

  const supabase = createSupabaseClient(url, key);
  const symbol = process.env['SYMBOL'] ?? 'BTCUSDT';

  const { error } = await supabase.from('unified_trades').insert({
    bot_name: 'ict',
    symbol,
    direction: trade.direction,
    entry_price: trade.entryPrice,
    exit_price: trade.exitPrice ?? null,
    stop_loss: trade.stopLoss,
    take_profit: trade.tp2Level,
    size_usdt: trade.sizeUsdt,
    leverage: trade.leverage,
    pnl_usdt: trade.pnlUsdt ?? null,
    pnl_pct: trade.pnlPct ?? null,
    rr_achieved: trade.rrAchieved ?? null,
    status: STATUS_MAP[trade.status] ?? 'CLOSED',
    mae_pct: trade.mae ?? 0,
    mfe_pct: trade.mfe ?? 0,
    killzone: trade.killzone ?? null,
    day_of_week: trade.dayOfWeek ?? null,
    hour_utc: trade.timestamp.getUTCHours(),
    signal_metadata: {
      tp1Level: trade.tp1Level,
      tp2Level: trade.tp2Level,
      tp1Hit: trade.tp1Hit,
      displacementScore: trade.displacementScore,
      sweepId: trade.sweepId ?? null,
      fvgId: trade.fvgId ?? null,
    },
    confidence: 'FULL',
    opened_at: trade.timestamp.toISOString(),
    closed_at: new Date().toISOString(),
    is_paper: trade.isPaper,
  });

  if (error) {
    console.error(`[TradeLogger] Failed to persist trade ${trade.id}: ${error.message}`);
  }
}
