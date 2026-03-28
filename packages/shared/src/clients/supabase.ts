import { createClient, SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null = null;

export function createSupabaseClient(url: string, key: string): SupabaseClient {
  if (!client) {
    client = createClient(url, key);
  }
  return client;
}

export async function validateSupabaseConnection(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase.from('bot_heartbeats').select('id').limit(1);
  if (error) {
    throw new Error(`Supabase connection failed: ${error.message}`);
  }
}
