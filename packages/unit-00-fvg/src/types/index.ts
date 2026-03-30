// ============================================================
// FVG BOT — TYPE DEFINITIONS
// ============================================================

export interface Candle {
  timestamp: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandleWithIndicators extends Candle {
  emaTrend: number;
  volSma: number;
  rsi: number;
}

// ── Signal ──────────────────────────────────────────────────

export type SignalDirection = 'LONG' | 'SHORT';
export type SignalStatus = 'pending' | 'filled' | 'closed' | 'cancelled' | 'expired';

export interface FVGSignal {
  signalType: 'bullish' | 'bearish';
  direction: SignalDirection;
  timestamp: Date;
  fvgTop: number;
  fvgBottom: number;
  fvgMid: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  slPct: number;
  tpPct: number;
  fvgSizePct: number;
  impulseBodyRatio: number;
  trendAligned: boolean;
  candleIdx: number;
  status: SignalStatus;
  orderId: string | null;
  filledAt: number | null;
  filledTime: Date | null;
}

// ── Trade result ─────────────────────────────────────────────

export type TradeResultType = 'TP' | 'SL' | 'MANUAL' | 'EXPIRED';

export interface TradeResult {
  signal: FVGSignal;
  exitPrice: number;
  exitTime: Date;
  pnlPct: number;
  pnlUsd: number;
  result: TradeResultType;
  durationMinutes: number;
}

// ── Exchange ─────────────────────────────────────────────────

export interface BalanceInfo {
  total: number;
  available: number;
  unrealizedPnl: number;
}

export interface PositionInfo {
  symbol: string;
  side: 'Buy' | 'Sell';
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealizedPnl: number;
  leverage: number;
  liqPrice: number;
  stopLoss: number;
  takeProfit: number;
}

export interface TickerInfo {
  lastPrice: number;
  markPrice: number;
  volume24h: number;
  fundingRate: number;
}

export interface InstrumentInfo {
  symbol: string;
  minQty: number;
  maxQty: number;
  qtyStep: number;
  tickSize: number;
  maxLeverage: number;
}

export interface OrderResult {
  orderId: string;
  success: boolean;
  message: string;
}

// ── Config ───────────────────────────────────────────────────

export interface FVGConfig {
  exchange: {
    apiKey: string;
    apiSecret: string;
    demo: boolean;
    testnet: boolean;
  };
  trading: {
    symbol: string;
    interval: string;
    category: string;
    leverage: number;
    marginMode: 'ISOLATED' | 'CROSS';
    positionSizePct: number;
    maxPositions: number;
  };
  strategy: {
    name: string;
    tpPct: number;
    minFvgPct: number;
    maxSlPct: number;
    impulseBodyRatio: number;
    emaTrendPeriod: number;
    fillLookbackCandles: number;
    useTrendFilter: boolean;
    useVolumeFilter: boolean;
    useRsiFilter: boolean;
    volThreshold: number;
  };
  risk: {
    maxDailyLossPct: number;
    maxDrawdownPct: number;
    killSwitchLossPct: number;
  };
  notifications: {
    enabled: boolean;
    telegramToken: string;
    telegramChatId: string;
  };
}

// ── Stats ─────────────────────────────────────────────────────

export interface StrategyStats {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnlPct: number;
  avgWin: number;
  avgLoss: number;
  bestTrade: number;
  worstTrade: number;
  pendingSignals: number;
  activePosition: boolean;
}
