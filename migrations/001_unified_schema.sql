-- ============================================================
-- Migration 001: Unified schema for NERV monorepo
-- Run in Supabase Dashboard → SQL Editor
-- ============================================================

-- Unified trade record table (all bots write here)
CREATE TABLE IF NOT EXISTS unified_trades (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bot_name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('LONG', 'SHORT')),
  entry_price NUMERIC NOT NULL,
  exit_price NUMERIC,
  stop_loss NUMERIC NOT NULL,
  take_profit NUMERIC NOT NULL,
  size_usdt NUMERIC NOT NULL,
  leverage NUMERIC NOT NULL,
  pnl_usdt NUMERIC,
  pnl_pct NUMERIC,
  rr_achieved NUMERIC,
  status TEXT NOT NULL DEFAULT 'OPEN',
  mae_pct NUMERIC DEFAULT 0,
  mfe_pct NUMERIC DEFAULT 0,
  killzone TEXT,
  day_of_week TEXT,
  hour_utc INTEGER,
  signal_metadata JSONB DEFAULT '{}',
  confidence TEXT DEFAULT 'FULL',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  is_paper BOOLEAN DEFAULT true,
  CONSTRAINT valid_status CHECK (status IN ('OPEN','CLOSED','STOPPED','TP_HIT','TRAILING','MANUAL'))
);

CREATE INDEX IF NOT EXISTS idx_ut_bot        ON unified_trades(bot_name);
CREATE INDEX IF NOT EXISTS idx_ut_status     ON unified_trades(status) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_ut_opened     ON unified_trades(opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_ut_bot_opened ON unified_trades(bot_name, opened_at DESC);

-- Bot commands (dashboard kill switch)
CREATE TABLE IF NOT EXISTS bot_commands (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bot_name TEXT NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('PAUSE', 'RESUME', 'FLATTEN')),
  status TEXT DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'EXECUTED', 'FAILED')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  executed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_commands_pending ON bot_commands(bot_name, status) WHERE status = 'PENDING';

-- Bot heartbeats (health monitoring)
CREATE TABLE IF NOT EXISTS bot_heartbeats (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bot_name TEXT NOT NULL,
  timestamp TIMESTAMPTZ DEFAULT NOW(),
  status TEXT DEFAULT 'OK',
  cpu_pct NUMERIC,
  mem_mb NUMERIC,
  cycle_duration_ms INTEGER,
  active_positions INTEGER DEFAULT 0,
  error_message TEXT,
  metadata JSONB
);

CREATE INDEX IF NOT EXISTS idx_hb_bot ON bot_heartbeats(bot_name, timestamp DESC);

-- Bot logs (structured system logging)
CREATE TABLE IF NOT EXISTS bot_logs (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bot_name TEXT NOT NULL,
  timestamp TIMESTAMPTZ DEFAULT NOW(),
  level TEXT NOT NULL DEFAULT 'INFO',
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB
);

CREATE INDEX IF NOT EXISTS idx_logs_bot_time ON bot_logs(bot_name, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_logs_level    ON bot_logs(level) WHERE level IN ('ERROR', 'CRITICAL');

-- ── Row Level Security ──────────────────────────────────────
-- Bots write with service role key (bypasses RLS automatically)
-- Dashboard reads with authenticated user (uses RLS below)

ALTER TABLE unified_trades  ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_commands    ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_heartbeats  ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_logs        ENABLE ROW LEVEL SECURITY;

-- Uncomment and replace YOUR_UUID with your Supabase auth.uid() after initial setup:
-- CREATE POLICY "dashboard_read_trades"    ON unified_trades  FOR SELECT USING (auth.uid()::text = 'YOUR_UUID');
-- CREATE POLICY "dashboard_read_commands"  ON bot_commands    FOR SELECT USING (auth.uid()::text = 'YOUR_UUID');
-- CREATE POLICY "dashboard_write_commands" ON bot_commands    FOR INSERT WITH CHECK (auth.uid()::text = 'YOUR_UUID');
-- CREATE POLICY "dashboard_read_hb"        ON bot_heartbeats  FOR SELECT USING (auth.uid()::text = 'YOUR_UUID');
-- CREATE POLICY "dashboard_read_logs"      ON bot_logs        FOR SELECT USING (auth.uid()::text = 'YOUR_UUID');

-- ── Cleanup cron (requires pg_cron extension enabled in Supabase) ──
-- SELECT cron.schedule('cleanup-heartbeats', '0 4 * * *',
--   $$DELETE FROM bot_heartbeats WHERE timestamp < NOW() - INTERVAL '48 hours'$$);
-- SELECT cron.schedule('cleanup-logs', '0 4 * * *',
--   $$DELETE FROM bot_logs WHERE timestamp < NOW() - INTERVAL '14 days'$$);
