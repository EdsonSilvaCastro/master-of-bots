// ============================================================
// Position reconciliation check — runs hourly via systemd timer
//
// Compares, for each active bot, the OPEN row count in
// unified_trades against active_positions in the latest
// heartbeat. A mismatch means a bot lost in-memory state
// (restart) and left orphaned rows — exactly the failure mode
// found on 2026-08-03 (5 orphans across fvg/tsmom/onchain).
// Also alerts when a bot's heartbeat goes stale.
//
// Credentials: reads the unit-02 .env (service key + Telegram).
// Deploy: /opt/nerv-trading/scripts/ + nerv-reconcile.{service,timer}
// ============================================================
import fs from 'fs';

const ENV_PATH = process.env.NERV_ENV_PATH ?? '/opt/nerv-trading/packages/unit-02-onchain/.env';
const ACTIVE_BOTS = ['tsmom']; // fvg/ict disabled 2026-08-03 (consolidation); onchain disabled 2026-12-10 (Criterio 3)
const HEARTBEAT_STALE_MS = 2 * 60 * 60 * 1000;

function parseEnv(path) {
  const out = {};
  for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

const env = parseEnv(ENV_PATH);
const URL = env.SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_KEY;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function telegram(text) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error('Telegram not configured — alert not sent:', text);
    return;
  }
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
}

async function sb(table, query) {
  const res = await fetch(`${URL}/rest/v1/${table}?${query}`, { headers: H });
  if (!res.ok) throw new Error(`${table} ${res.status}: ${await res.text()}`);
  return res.json();
}

const problems = [];

for (const bot of ACTIVE_BOTS) {
  const [hb] = await sb(
    'bot_heartbeats',
    `bot_name=eq.${bot}&select=timestamp,active_positions,status&order=timestamp.desc&limit=1`,
  );
  const openRows = await sb(
    'unified_trades',
    `bot_name=eq.${bot}&status=eq.OPEN&select=symbol,direction,opened_at`,
  );

  if (!hb) {
    problems.push(`${bot}: no heartbeats found at all`);
    continue;
  }

  const ageMs = Date.now() - new Date(hb.timestamp).getTime();
  if (ageMs > HEARTBEAT_STALE_MS) {
    problems.push(`${bot}: heartbeat stale (${(ageMs / 3600000).toFixed(1)}h old)`);
    continue; // position comparison is meaningless against a stale heartbeat
  }

  if (openRows.length !== hb.active_positions) {
    const rows = openRows.map((r) => `${r.symbol} ${r.direction} (${r.opened_at.slice(0, 10)})`).join(', ') || 'none';
    problems.push(
      `${bot}: DB has ${openRows.length} OPEN row(s) but bot reports ${hb.active_positions} ` +
      `active position(s). DB rows: ${rows}. Likely restart-orphaned state.`,
    );
  }

  console.log(`${bot}: OK (heartbeat ${(ageMs / 60000).toFixed(0)}m ago, ${openRows.length} open, status ${hb.status})`);
}

if (problems.length > 0) {
  const msg = `🔍 Reconciliation check FAILED:\n${problems.map((p) => `• ${p}`).join('\n')}`;
  console.error(msg);
  await telegram(msg);
  process.exit(1);
}
console.log('Reconciliation check passed.');
