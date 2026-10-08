-- ============================================================
-- Migration 004: One OPEN row per (bot, symbol)
-- Run in Supabase Dashboard → SQL Editor
--
-- Context: process restarts in fvg/tsmom/onchain re-logged open
-- positions without checking for an existing OPEN row, leaving
-- permanent orphans (5 found and closed as MANUAL on 2026-08-03,
-- tagged signal_metadata->'orphan_cleanup'). This index makes the
-- duplicate pattern a loud insert error instead of silent data rot.
--
-- Precondition: no duplicate (bot_name, symbol) OPEN rows exist.
-- Verify with:
--   SELECT bot_name, symbol, COUNT(*) FROM unified_trades
--   WHERE status = 'OPEN' GROUP BY 1, 2 HAVING COUNT(*) > 1;
-- ============================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_ut_one_open_per_symbol
  ON unified_trades (bot_name, symbol)
  WHERE status = 'OPEN';
