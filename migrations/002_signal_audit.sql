-- ============================================================
-- 002_signal_audit.sql — Pipeline event logging for all bots
-- ============================================================

CREATE TABLE IF NOT EXISTS signal_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bot_name TEXT NOT NULL CHECK (bot_name IN ('fvg', 'ict', 'onchain')),
  symbol TEXT NOT NULL,
  stage TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('PASS', 'REJECT')),
  rejection_reason TEXT,
  metadata JSONB
);

-- Indexes for the queries we'll actually run
CREATE INDEX IF NOT EXISTS idx_signal_audit_lookup
  ON signal_audit(bot_name, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_signal_audit_stage
  ON signal_audit(bot_name, stage, outcome);

-- RLS: service role can write, authenticated dashboard user can read
ALTER TABLE signal_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service role full access" ON signal_audit
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "dashboard read" ON signal_audit
  FOR SELECT USING (auth.role() = 'authenticated');

-- Cleanup function — keep last 60 days only (run via cron)
CREATE OR REPLACE FUNCTION cleanup_old_signal_audit()
RETURNS void AS $$
BEGIN
  DELETE FROM signal_audit WHERE timestamp < NOW() - INTERVAL '60 days';
END;
$$ LANGUAGE plpgsql;

COMMENT ON TABLE signal_audit IS 'Pipeline events from all bots. Each row = one decision point in signal processing. Used for diagnosing why bots do or do not produce trades.';
