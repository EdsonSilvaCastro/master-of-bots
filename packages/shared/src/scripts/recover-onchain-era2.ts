/**
 * recover-onchain-era2.ts
 *
 * Recovers Unit-02 Onchain Era 2 trades (Apr 3–19 2026) from parsed log data
 * into the unified_trades table.
 *
 * Usage:
 *   npx ts-node src/scripts/recover-onchain-era2.ts          # dry-run (default)
 *   npx ts-node src/scripts/recover-onchain-era2.ts --insert  # live insert
 */

import { createClient } from '@supabase/supabase-js';
import * as fs from 'fs';
import * as path from 'path';

// ─── Config ─────────────────────────────────────────────────────────────────

const SUPABASE_URL = 'https://ayqxizcbgqnkbextndqb.supabase.co';
const SUPABASE_SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF5cXhpemNiZ3Fua2JleHRuZHFiIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3MTQ0Nzc4MCwiZXhwIjoyMDg3MDIzNzgwfQ.lZaG3d8Uo2netk9GLObF5MJdYHWzBYuaPPHe8PYzjT0';

const DRY_RUN = !process.argv.includes('--insert');
const DATA_FILE = path.join(__dirname, '..', 'era2_trades.json');

// ─── Types ───────────────────────────────────────────────────────────────────

interface Era2Trade {
  bot_name: string;
  symbol: string;
  direction: string;
  entry_price: number | null;
  exit_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  size_usdt: number | null;
  leverage: number | null;
  pnl_usdt: number;
  pnl_pct: number;
  rr_achieved: number | null;
  status: string;
  mae_pct: null;
  mfe_pct: null;
  killzone: string;
  day_of_week: string;
  hour_utc: number;
  confidence: string;
  is_paper: boolean;
  opened_at: string;
  closed_at: string;
  signal_metadata: {
    composite_score: number | null;
    signal_tier: string | null;
    exit_type: string;
    recovered_from_logs: boolean;
    mae_mfe_missing: boolean;
    recovery_source: string;
    recovery_date: string;
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtUSD(n: number): string {
  return (n >= 0 ? '+' : '') + n.toFixed(2);
}

function printSummary(trades: Era2Trade[]): void {
  const wins = trades.filter((t) => t.pnl_usdt > 0);
  const losses = trades.filter((t) => t.pnl_usdt <= 0);
  const net = trades.reduce((s, t) => s + t.pnl_usdt, 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl_usdt, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl_usdt, 0));
  const pf = grossLoss > 0 ? grossWin / grossLoss : Infinity;

  const byAsset = new Map<string, Era2Trade[]>();
  for (const t of trades) {
    const sym = t.symbol.replace('USDT', '');
    if (!byAsset.has(sym)) byAsset.set(sym, []);
    byAsset.get(sym)!.push(t);
  }

  const byExitType = new Map<string, number>();
  for (const t of trades) {
    const et = t.signal_metadata.exit_type;
    byExitType.set(et, (byExitType.get(et) ?? 0) + 1);
  }

  console.log('\n╔════════════════════════════════════════════════════════════╗');
  console.log('║       ERA 2 RECOVERY — PRE-INSERT SUMMARY                  ║');
  console.log('╚════════════════════════════════════════════════════════════╝');
  console.log(`  Trades:        ${trades.length}  (expected: 37)`);
  console.log(`  Date range:    ${trades[0].opened_at.slice(0, 10)} → ${trades[trades.length - 1].closed_at.slice(0, 10)}`);
  console.log(`  Net PnL:       $${fmtUSD(net)}`);
  console.log(`  Win rate:      ${wins.length}W / ${losses.length}L = ${((wins.length / trades.length) * 100).toFixed(1)}%`);
  console.log(`  Profit factor: ${pf.toFixed(3)}`);
  console.log(`  Gross win:     $${grossWin.toFixed(2)}   Gross loss: -$${grossLoss.toFixed(2)}`);
  console.log('');
  console.log('  Per-asset:');
  for (const [sym, ts] of [...byAsset.entries()].sort()) {
    const w = ts.filter((t) => t.pnl_usdt > 0).length;
    const netA = ts.reduce((s, t) => s + t.pnl_usdt, 0);
    console.log(`    ${sym.padEnd(4)} ${ts.length} trades  net $${fmtUSD(netA).padStart(9)}  WR ${((w / ts.length) * 100).toFixed(1)}%`);
  }
  console.log('');
  console.log('  Exit types:');
  for (const [et, cnt] of [...byExitType.entries()].sort()) {
    console.log(`    ${et.padEnd(12)} ${cnt} trades`);
  }
  console.log('');

  console.log('  #   Symbol  Dir   Entry         Exit          SL            TP            Size$      Lv   PnL$        Opened               Closed               ExitType');
  console.log('  ' + '─'.repeat(185));
  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const sym = t.symbol.padEnd(7);
    const ep = t.entry_price?.toFixed(4).padStart(12) ?? '          ?';
    const xp = t.exit_price?.toFixed(4).padStart(12) ?? '          ?';
    const sl = t.stop_loss?.toFixed(2).padStart(12) ?? '          ?';
    const tp = t.take_profit?.toFixed(2).padStart(12) ?? '          ?';
    const sz = t.size_usdt?.toFixed(2).padStart(9) ?? '        ?';
    const lv = String(t.leverage ?? '?').padStart(2);
    const pnl = fmtUSD(t.pnl_usdt).padStart(9);
    const opened = t.opened_at.slice(0, 19);
    const closed = t.closed_at.slice(0, 19);
    const et = t.signal_metadata.exit_type;
    console.log(`  ${String(i + 1).padStart(2)}  ${sym} ${t.direction.padEnd(5)} ${ep} ${xp} ${sl} ${tp} ${sz} ${lv}  ${pnl}   ${opened}   ${closed}   ${et}`);
  }
}

// ─── Duplicate check ─────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseAny = ReturnType<typeof createClient<any>>;

async function findDuplicates(
  supabase: SupabaseAny,
  trades: Era2Trade[]
): Promise<Set<number>> {
  const duplicateIndices = new Set<number>();

  const { data: existing, error } = await supabase
    .from('unified_trades')
    .select('symbol, opened_at, pnl_usdt')
    .eq('bot_name', 'onchain')
    .gte('opened_at', '2026-04-03T00:00:00Z')
    .lte('opened_at', '2026-04-22T00:00:00Z');

  if (error) throw new Error(`Duplicate check failed: ${error.message}`);
  if (!existing || existing.length === 0) return duplicateIndices;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const openedMs = new Date(t.opened_at).getTime();
    const isDuplicate = existing.some((row) => {
      const rowMs = new Date(row.opened_at).getTime();
      return (
        row.symbol === t.symbol &&
        Math.abs(rowMs - openedMs) < 60_000 &&
        Math.abs(row.pnl_usdt - t.pnl_usdt) < 0.01
      );
    });
    if (isDuplicate) duplicateIndices.add(i);
  }
  return duplicateIndices;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!fs.existsSync(DATA_FILE)) {
    console.error(`Data file not found: ${DATA_FILE}`);
    process.exit(1);
  }

  const trades: Era2Trade[] = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  console.log(`Loaded ${trades.length} trades from ${DATA_FILE}`);

  printSummary(trades);

  if (DRY_RUN) {
    console.log('\n⚠  DRY RUN — no changes made. Pass --insert to commit.\n');
    return;
  }

  // Live insert path
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase: SupabaseAny = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  });

  console.log('\nChecking for existing Era 2 records...');
  const dups = await findDuplicates(supabase, trades);
  if (dups.size > 0) {
    console.log(`Found ${dups.size} existing records — skipping them:`);
    for (const idx of dups) {
      const t = trades[idx];
      console.log(`  SKIP #${idx + 1} ${t.symbol} opened ${t.opened_at.slice(0, 19)} pnl=$${t.pnl_usdt}`);
    }
  }

  const toInsert = trades.filter((_, i) => !dups.has(i));
  if (toInsert.length === 0) {
    console.log('All trades already exist — nothing to insert.');
    return;
  }

  console.log(`\nInserting ${toInsert.length} trades...`);
  const { data, error } = await supabase
    .from('unified_trades')
    .insert(toInsert)
    .select('id, symbol, opened_at, pnl_usdt') as { data: Array<{ id: string; symbol: string; opened_at: string; pnl_usdt: number }> | null; error: { message: string; details: string } | null };

  if (error) {
    console.error('Insert failed:', error.message, error.details);
    process.exit(1);
  }

  console.log(`\n✓ Inserted ${data?.length ?? 0} trades successfully.`);
  console.log('\nInserted records:');
  for (const row of data ?? []) {
    console.log(`  id=${row.id}  ${row.symbol}  ${String(row.opened_at).slice(0, 19)}  pnl=$${Number(row.pnl_usdt).toFixed(2)}`);
  }

  // Post-insert verification
  console.log('\n─── Post-insert verification ───────────────────────────────');

  const { data: era2Stats, error: e2 } = await supabase
    .from('unified_trades')
    .select('pnl_usdt, opened_at')
    .eq('bot_name', 'onchain')
    .filter('signal_metadata->>recovered_from_logs', 'eq', 'true');

  if (e2) {
    console.error('Verification query failed:', e2.message);
  } else {
    const total = era2Stats!.length;
    const net = era2Stats!.reduce((s, r) => s + Number(r.pnl_usdt), 0);
    const wins = era2Stats!.filter((r) => Number(r.pnl_usdt) > 0).length;
    const minDate = era2Stats!.map((r) => r.opened_at).sort()[0]?.slice(0, 10);
    const maxDate = era2Stats!.map((r) => r.opened_at).sort().reverse()[0]?.slice(0, 10);
    console.log(`  Recovered trades in DB: ${total}  (expected: 37)`);
    console.log(`  Net PnL:                $${fmtUSD(net)}`);
    console.log(`  Win rate:               ${wins}/${total} = ${((wins / total) * 100).toFixed(1)}%`);
    console.log(`  Date range:             ${minDate} → ${maxDate}`);
  }

  const { data: allStats, error: eAll } = await supabase
    .from('unified_trades')
    .select('pnl_usdt')
    .eq('bot_name', 'onchain')
    .eq('status', 'CLOSED');

  if (!eAll && allStats) {
    const total = allStats.length;
    const net = allStats.reduce((s, r) => s + Number(r.pnl_usdt), 0);
    const wins = allStats.filter((r) => Number(r.pnl_usdt) > 0).length;
    console.log(`\n  Combined (Era 1 + Era 2):`);
    console.log(`  Total closed trades:    ${total}`);
    console.log(`  Net PnL:                $${fmtUSD(net)}`);
    console.log(`  Win rate:               ${wins}/${total} = ${((wins / total) * 100).toFixed(1)}%`);
  }

  console.log('\n─────────────────────────────────────────────────────────────\n');
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
