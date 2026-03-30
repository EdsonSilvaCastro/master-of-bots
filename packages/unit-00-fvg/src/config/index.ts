import { config } from 'dotenv';
import type { FVGConfig } from '../types/index.js';

config(); // load .env if present

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

export function loadConfig(): FVGConfig {
  return {
    exchange: {
      apiKey: required('BYBIT_API_KEY'),
      apiSecret: required('BYBIT_API_SECRET'),
      demo: optional('BYBIT_DEMO', 'true').toLowerCase() === 'true',
      testnet: optional('BYBIT_TESTNET', 'false').toLowerCase() === 'true',
    },
    trading: {
      symbol: optional('SYMBOL', 'BTCUSDT'),
      interval: optional('INTERVAL', '240'),
      category: 'linear',
      leverage: parseInt(optional('LEVERAGE', '3'), 10),
      marginMode: 'ISOLATED',
      positionSizePct: parseFloat(optional('POSITION_SIZE_PCT', '0.02')),
      maxPositions: 1,
    },
    strategy: {
      name: 'V2: FVG + Trend (EMA200)',
      tpPct: parseFloat(optional('TP_PCT', '0.05')),
      minFvgPct: parseFloat(optional('MIN_FVG_PCT', '0.003')),
      maxSlPct: parseFloat(optional('MAX_SL_PCT', '0.04')),
      impulseBodyRatio: 0.5,
      emaTrendPeriod: 200,
      fillLookbackCandles: 12,
      useTrendFilter: optional('USE_TREND_FILTER', 'true').toLowerCase() === 'true',
      useVolumeFilter: false,
      useRsiFilter: false,
      volThreshold: 1.3,
    },
    risk: {
      maxDailyLossPct: 0.05,
      maxDrawdownPct: 0.15,
      killSwitchLossPct: 0.20,
    },
    notifications: {
      enabled: optional('TELEGRAM_ENABLED', 'false').toLowerCase() === 'true',
      telegramToken: optional('TELEGRAM_TOKEN', ''),
      telegramChatId: optional('TELEGRAM_CHAT_ID', ''),
    },
  };
}
