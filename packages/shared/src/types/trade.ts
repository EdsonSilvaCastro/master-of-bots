export type TradeDirection = 'LONG' | 'SHORT';
export type TradeStatus = 'OPEN' | 'CLOSED' | 'STOPPED' | 'TP_HIT' | 'TRAILING' | 'MANUAL';
export type BiasConfidence = 'FULL' | 'REDUCED';
export type Killzone = 'asian' | 'london' | 'ny_open' | 'ny_pm' | 'off_session';
export type BotName = 'fvg' | 'ict' | 'onchain' | 'tsmom';

export interface TradeRecord {
  id?: string;
  bot_name: BotName;
  symbol: string;
  direction: TradeDirection;
  entry_price: number;
  exit_price: number | null;
  stop_loss: number;
  take_profit: number;
  size_usdt: number;
  leverage: number;
  pnl_usdt: number | null;
  pnl_pct: number | null;
  rr_achieved: number | null;
  status: TradeStatus;
  mae_pct: number | null;
  mfe_pct: number | null;
  killzone: Killzone;
  day_of_week: string;
  hour_utc: number;
  signal_metadata: Record<string, unknown>;
  confidence: BiasConfidence;
  opened_at: string;
  closed_at: string | null;
  is_paper: boolean;
}
