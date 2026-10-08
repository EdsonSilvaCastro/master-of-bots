// Exports the archived composite_scores table as JSON to stdout.
// Read-only. Run on the VPS (uses the unit-02 .env) and redirect:
//   node scripts/export-composite-scores.mjs > scores.json
import fs from 'fs';

const ENV_PATH = process.env.NERV_ENV_PATH ?? '/opt/nerv-trading/packages/unit-02-onchain/.env';
const env = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const H = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` };

const out = [];
for (let o = 0; ; o += 1000) {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/composite_scores?select=timestamp,asset,score,signal,components&order=timestamp.asc`,
    { headers: { ...H, Range: `${o}-${o + 999}`, 'Range-Unit': 'items' } },
  );
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error(JSON.stringify(rows));
  out.push(...rows);
  if (rows.length < 1000) break;
}
console.log(JSON.stringify(out));
