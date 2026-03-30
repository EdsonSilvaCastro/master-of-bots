// ============================================================
// Telegram Adapter — wraps @nerv/shared TelegramNotifier
// Maintains same exported API as the original telegramBot.ts
// so positionManager.ts and index.ts need zero changes.
// ============================================================

import { TelegramNotifier } from '@nerv/shared';
import type { DailyBias, Swing, LiquidityLevel, Timeframe, Trade } from '../types/index.js';
import type { PaperPosition } from '../execution/paperTrader.js';
import type { RiskState } from '../execution/riskManager.js';

let notifier: TelegramNotifier | null = null;

// --------------- Shared Bot State (kept for /status-style replies) ---------------

interface BotState {
  bias: DailyBias | null;
  activeFVGsCount: number;
  liquidityLevels: LiquidityLevel[];
  swingCache: Partial<Record<Timeframe, Swing[]>>;
  openPositions: PaperPosition[];
  tradeHistory: Trade[];
  riskState: RiskState | null;
  accountBalance: number;
}

let botState: BotState = {
  bias: null,
  activeFVGsCount: 0,
  liquidityLevels: [],
  swingCache: {},
  openPositions: [],
  tradeHistory: [],
  riskState: null,
  accountBalance: 0,
};

let manualKillSwitch = false;
export function isManualKillSwitchActive(): boolean { return manualKillSwitch; }

export function setBotState(state: BotState): void {
  botState = state;
}

// --------------- Initialization ---------------

export function initTelegramBot(): void {
  const token = process.env['TELEGRAM_BOT_TOKEN'];
  const chatId = process.env['TELEGRAM_CHAT_ID'];

  if (!token || !chatId) {
    console.info('[Telegram] TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set — alerts disabled');
    return;
  }

  notifier = new TelegramNotifier(token, chatId, 'ict');
  console.info('[Telegram] Notifier initialized');
}

// --------------- Core Send ---------------

export async function sendAlert(message: string): Promise<void> {
  if (!notifier) return;
  await notifier.send(message);
}

// --------------- Daily Bias Summary ---------------

export async function sendDailyBias(bias: DailyBias): Promise<void> {
  const date = bias.date.toISOString().split('T')[0];
  const msg =
    `<b>📅 Daily Bias — ${date}</b>\n` +
    `Direction: <b>${bias.bias}</b> | TFs agree: ${bias.bothTFAgree ? '✅' : '⚠️'}\n` +
    `AMD Phase: ${bias.amdPhase}\n` +
    `Framework: ${bias.b1Framework}\n` +
    `Draw Level: ${bias.b2DrawLevel > 0 ? bias.b2DrawLevel.toFixed(2) : 'n/a'} (${bias.b2DrawType})\n` +
    `Zone: ${bias.b3Zone} (${(bias.b3Depth * 100).toFixed(1)}% deep)\n` +
    `Risk multiplier: ${bias.riskMultiplier}x`;
  await sendAlert(msg);
}
