// ============================================================
// Dashboard Client Adapter — OnChain bot
// Wraps @nerv/shared HeartbeatReporter, maintains original API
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
  heartbeat = new HeartbeatReporter(supabase, 'onchain');
  return supabase;
}

export function isPaused(): boolean {
  return paused;
}

export function setPaused(value: boolean): void {
  paused = value;
}

export async function sendHeartbeat(activePositions: number): Promise<void> {
  getClient();
  if (!heartbeat) return;
  heartbeat.setPaused(paused);
  await heartbeat.send(0, activePositions);
}

export async function checkDashboardCommands(onKill: () => void): Promise<void> {
  const client = getClient();
  if (!client) return;

  try {
    const { data: commands } = await client
      .from('bot_commands')
      .select('*')
      .or('bot_name.eq.onchain,bot_name.eq.all')
      .eq('status', 'PENDING')
      .order('created_at', { ascending: true });

    for (const cmd of commands ?? []) {
      if (cmd.command === 'PAUSE') {
        paused = true;
        console.log('⏸ OnChain bot PAUSED');
      } else if (cmd.command === 'RESUME') {
        paused = false;
        console.log('▶ OnChain bot RESUMED');
      } else if (cmd.command === 'FLATTEN') {
        await client.from('bot_commands').update({
          status: 'EXECUTED',
          executed_at: new Date().toISOString(),
        }).eq('id', cmd.id);
        console.log('💀 FLATTEN — kill handler called');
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
