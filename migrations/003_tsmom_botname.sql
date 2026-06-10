-- ============================================================
-- 003: Allow Unit-04 (tsmom) in signal_audit bot_name CHECK
--
-- Apply manually in the Supabase SQL editor. Without this,
-- SignalAuditor events from the tsmom bot are silently dropped
-- (the auditor never throws). unified_trades, bot_heartbeats and
-- bot_commands have no bot_name constraint, so they are fine.
-- ============================================================

ALTER TABLE signal_audit
  DROP CONSTRAINT IF EXISTS signal_audit_bot_name_check;

ALTER TABLE signal_audit
  ADD CONSTRAINT signal_audit_bot_name_check
  CHECK (bot_name IN ('fvg', 'ict', 'onchain', 'tsmom'));
