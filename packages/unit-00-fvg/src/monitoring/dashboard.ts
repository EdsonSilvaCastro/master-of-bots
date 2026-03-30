// ============================================================
// DASHBOARD ADAPTER — FVG Bot
// Wraps @nerv/shared HeartbeatReporter + CommandPoller
// ============================================================

import { HeartbeatReporter, CommandPoller } from '@nerv/shared';
import type { CommandType } from '@nerv/shared';

let heartbeat: HeartbeatReporter | null = null;
let poller: CommandPoller | null = null;
let _paused = false;

type SupabaseClient = ReturnType<typeof import('@nerv/shared').createSupabaseClient>;

export function initDashboard(supabase: SupabaseClient | null, onCommand: (cmd: CommandType) => Promise<void>): void {
  if (!supabase) return;
  heartbeat = new HeartbeatReporter(supabase, 'fvg');
  poller = new CommandPoller(supabase, 'fvg', onCommand);
  poller.start(15_000);
}

export function stopDashboard(): void {
  poller?.stop();
}

export async function sendHeartbeat(cycleDurationMs: number, hasPosition: boolean): Promise<void> {
  if (!heartbeat) return;
  heartbeat.setPaused(_paused);
  await heartbeat.send(cycleDurationMs, hasPosition ? 1 : 0);
}

export function setPaused(paused: boolean): void {
  _paused = paused;
  heartbeat?.setPaused(paused);
}

export function isPaused(): boolean {
  return _paused;
}
