// ============================================================
// TELEGRAM ADAPTER — FVG Bot
// Wraps @nerv/shared TelegramNotifier with FVG-specific helpers
// ============================================================

import { TelegramNotifier } from '@nerv/shared';

let notifier: TelegramNotifier | null = null;

export function initTelegram(token: string, chatId: string, enabled: boolean): void {
  if (!enabled || !token || !chatId) return;
  notifier = new TelegramNotifier(token, chatId, 'FVG');
}

export async function sendStartup(mode: string): Promise<void> {
  await notifier?.sendStartup(`FVG Bot | ${mode}`);
}

export async function sendStopped(reason: string): Promise<void> {
  await notifier?.send(`🛑 <b>BOT STOPPED</b>\n${reason}`);
}

export async function sendSignalDetected(opts: {
  direction: string;
  entry: number;
  sl: number;
  tp: number;
  slPct: number;
  tpPct: number;
  fvgSizePct: number;
  currentPrice: number;
}): Promise<void> {
  const emoji = opts.direction === 'LONG' ? '🟢' : '🔴';
  await notifier?.send(
    `${emoji} <b>FVG SIGNAL</b> ${opts.direction}\n` +
    `Entry: ${opts.entry.toFixed(2)} | Current: ${opts.currentPrice.toFixed(2)}\n` +
    `SL: ${opts.sl.toFixed(2)} (${(opts.slPct * 100).toFixed(2)}%)\n` +
    `TP: ${opts.tp.toFixed(2)} (${(opts.tpPct * 100).toFixed(2)}%)\n` +
    `FVG size: ${(opts.fvgSizePct * 100).toFixed(3)}%`,
  );
}

export async function sendTradeOpened(opts: {
  direction: string;
  symbol: string;
  entryPrice: number;
  qty: number;
  sl: number;
  tp: number;
  leverage: number;
  margin: number;
}): Promise<void> {
  await notifier?.sendTradeOpened({
    symbol: opts.symbol,
    direction: opts.direction,
    entryPrice: opts.entryPrice,
    sl: opts.sl,
    tp: opts.tp,
    sizeUsdt: opts.margin * opts.leverage,
    leverage: opts.leverage,
  });
}

export async function sendTradeClosed(opts: {
  direction: string;
  symbol: string;
  pnlUsd: number;
  pnlPct: number;
  result: string;
  durationMin: number;
  mae: number;
  mfe: number;
}): Promise<void> {
  await notifier?.sendTradeClosed({
    symbol: opts.symbol,
    direction: opts.direction,
    pnlUsdt: opts.pnlUsd,
    pnlPct: opts.pnlPct * 100,
    reason: `${opts.result} | ${opts.durationMin}min | MAE:${opts.mae.toFixed(2)}% MFE:${opts.mfe.toFixed(2)}%`,
  });
}

export async function sendRiskAlert(reason: string): Promise<void> {
  await notifier?.send(`🚨 <b>RISK ALERT</b>\n${reason}`);
}

export async function sendError(error: string): Promise<void> {
  await notifier?.sendError(error);
}

export async function sendDailySummary(opts: {
  balance: number;
  tradesTotal: number;
  wins: number;
  losses: number;
  totalPnlPct: number;
}): Promise<void> {
  await notifier?.send(
    `📊 <b>DAILY SUMMARY</b>\n` +
    `Balance: $${opts.balance.toFixed(2)}\n` +
    `Trades: ${opts.tradesTotal} | W: ${opts.wins} / L: ${opts.losses}\n` +
    `PnL: ${opts.totalPnlPct.toFixed(2)}%`,
  );
}
