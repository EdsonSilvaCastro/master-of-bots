// Smoke test for SignalAuditor — run with: npx tsx scripts/test_signal_audit.ts
import { createClient } from '@supabase/supabase-js';
import { SignalAuditor } from '@nerv/shared';
import { config } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.join(__dirname, '..', '.env') });

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY!;

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY / SUPABASE_KEY');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

async function main() {
  const auditor = new SignalAuditor(supabase, 'fvg', {
    batchSize: 3,
    flushIntervalMs: 1000,
  });

  // Log 3 test events (will auto-flush at batchSize=3)
  auditor.log({ symbol: 'BTCUSDT', stage: 'TEST_STAGE', outcome: 'PASS' });
  auditor.log({ symbol: 'BTCUSDT', stage: 'TEST_STAGE', outcome: 'REJECT',
    rejectionReason: 'test_reason', metadata: { value: 42 } });
  auditor.log({ symbol: 'ETHUSDT', stage: 'TEST_STAGE', outcome: 'PASS',
    metadata: { score: 7.5 } });

  // Wait for flush
  await new Promise(r => setTimeout(r, 2000));

  // Verify rows appeared in DB
  const { data, error } = await supabase
    .from('signal_audit')
    .select('*')
    .eq('stage', 'TEST_STAGE')
    .order('timestamp', { ascending: false })
    .limit(10);

  if (error) {
    console.error('✗ Query failed:', error.message);
    process.exit(1);
  }

  console.log(`Test events in DB: ${data?.length}`);
  if (!data || data.length !== 3) {
    console.error(`✗ Expected 3 rows, got ${data?.length}`);
    process.exit(1);
  }

  // Verify no-op when disabled
  const disabledAuditor = new SignalAuditor(supabase, 'ict', { enabled: false });
  disabledAuditor.log({ symbol: 'BTCUSDT', stage: 'TEST_DISABLED', outcome: 'PASS' });
  await disabledAuditor.shutdown();

  const { data: disabledRows } = await supabase
    .from('signal_audit')
    .select('id')
    .eq('stage', 'TEST_DISABLED');

  if (disabledRows && disabledRows.length > 0) {
    console.error('✗ disabled auditor still wrote rows');
    process.exit(1);
  }

  // Cleanup test events
  await supabase.from('signal_audit').delete().eq('stage', 'TEST_STAGE');

  await auditor.shutdown();

  console.log('✓ Smoke test passed — SignalAuditor working correctly');
}

main().catch(err => {
  console.error('✗ Smoke test failed:', err);
  process.exit(1);
});
