// ============================================================
// Telegram Adapter — OnChain bot
// Wraps @nerv/shared TelegramNotifier, maintains original API:
// initTelegramBot, stopTelegramBot, sendAlert, sendSignalUpdate, setScoreEngine
// ============================================================

import { TelegramNotifier } from '@nerv/shared';
import type { CompositeScoreEngine } from '../engine/index.js';

let notifier: TelegramNotifier | null = null;

export function initTelegramBot(): void {
  const token = process.env['TELEGRAM_BOT_TOKEN'];
  const chatId = process.env['TELEGRAM_CHAT_ID'];
  if (!token || !chatId) {
    console.info('[Telegram] Token/chatId not set — alerts disabled');
    return;
  }
  notifier = new TelegramNotifier(token, chatId, 'onchain');
  console.info('[Telegram] Notifier initialized');
}

export function stopTelegramBot(): void {
  notifier = null;
}

export async function sendAlert(message: string): Promise<void> {
  if (!notifier) return;
  await notifier.send(message);
}

export async function sendSignalUpdate(
  asset: string,
  score: number,
  signal: string,
  components: Record<string, number>,
): Promise<void> {
  if (!notifier) return;
  const scoreEmoji = score >= 3 ? '🟢' : score <= -3 ? '🔴' : '⚪';
  const lines = [
    `${scoreEmoji} <b>${asset}</b> | Score: ${score > 0 ? '+' : ''}${score} | Signal: ${signal}`,
  ];
  const topComponents = Object.entries(components)
    .sort(([, a], [, b]) => Math.abs(b) - Math.abs(a))
    .slice(0, 3);
  for (const [k, v] of topComponents) {
    lines.push(`  ${v > 0 ? '▲' : '▼'} ${k}: ${v > 0 ? '+' : ''}${v.toFixed(2)}`);
  }
  await notifier.send(lines.join('\n'));
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function setScoreEngine(_engine: CompositeScoreEngine): void {
  // No-op in adapter — engine state is read from index.ts directly
}
