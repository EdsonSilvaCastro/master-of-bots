// ============================================================
// Dashboard Client Adapter — wraps @nerv/shared HeartbeatReporter
// Polling is done inline to match the original manual-call API
// ============================================================

import { createSupabaseClient, HeartbeatReporter } from '@nerv/shared';

let supabase: ReturnType<typeof createSupabaseClient> | null = null;
let heartbeat: HeartbeatReporter | null = null;
let paused = false;

function getClient(): ReturnType<typeof createSupabaseClient> | null {
  if (supabase) return supabase;
  const url = process.env['SUPABASE_URL'];
  const key = process.env['SUPABASE_SERVICE_KEY'] ?? process.env['SUPABASE_ANON_KEY'];
  if (!url || !key) return null;
  supabase = createSupabaseClient(url, key);
  heartbeat = new HeartbeatReporter(supabase, 'ict');
  return supabase;
}

export function isPaused(): boolean { return paused; }

export async function sendHeartbeat(cycleDurationMs: number, activePositions: number): Promise<void> {
  getClient();
  if (!heartbeat) return;
  heartbeat.setPaused(paused);
  await heartbeat.send(cycleDurationMs, activePositions);
}

export async function checkDashboardCommands(onKill: () => void): Promise<void> {
  const client = getClient();
  if (!client) return;

  try {
    const { data: commands } = await client
      .from('bot_commands')
      .select('*')
      .or('bot_name.eq.ict,bot_name.eq.all')
      .eq('status', 'PENDING')
      .order('created_at', { ascending: true });

    for (const cmd of commands ?? []) {
      if (cmd.command === 'PAUSE') {
        paused = true;
        console.log('⏸ ICT bot PAUSED by dashboard');
      } else if (cmd.command === 'RESUME') {
        paused = false;
        console.log('▶ ICT bot RESUMED by dashboard');
      } else if (cmd.command === 'FLATTEN') {
        await client.from('bot_commands').update({
          status: 'EXECUTED',
          executed_at: new Date().toISOString(),
        }).eq('id', cmd.id);
        console.log('💀 FLATTEN command — calling kill handler');
        onKill();
        return;
      }

      await client.from('bot_commands').update({
        status: 'EXECUTED',
        executed_at: new Date().toISOString(),
      }).eq('id', cmd.id);
    }
  } catch {
    // Non-fatal
  }
}
