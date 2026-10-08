-- ============================================================
-- SIGNAL FUNNEL DIAGNOSTIC
-- Usage: paste into Supabase SQL Editor or psql
-- Shows rejection breakdown per bot and stage
-- ============================================================

-- 1. Recent events overview (last 24 hours)
SELECT
  bot_name,
  stage,
  outcome,
  COUNT(*) AS count
FROM signal_audit
WHERE timestamp > NOW() - INTERVAL '24 hours'
GROUP BY bot_name, stage, outcome
ORDER BY bot_name, stage, outcome;

-- 2. Rejection funnel per bot (last 7 days)
-- What % of events pass vs reject at each stage?
SELECT
  bot_name,
  stage,
  SUM(CASE WHEN outcome = 'PASS'   THEN 1 ELSE 0 END) AS passes,
  SUM(CASE WHEN outcome = 'REJECT' THEN 1 ELSE 0 END) AS rejections,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'REJECT' THEN 1 ELSE 0 END)
        / NULLIF(COUNT(*), 0), 1) AS reject_pct,
  COUNT(*) AS total
FROM signal_audit
WHERE timestamp > NOW() - INTERVAL '7 days'
GROUP BY bot_name, stage
ORDER BY bot_name, reject_pct DESC NULLS LAST;

-- 3. Top rejection reasons (last 7 days)
SELECT
  bot_name,
  stage,
  rejection_reason,
  COUNT(*) AS count
FROM signal_audit
WHERE outcome = 'REJECT'
  AND timestamp > NOW() - INTERVAL '7 days'
GROUP BY bot_name, stage, rejection_reason
ORDER BY bot_name, count DESC;

-- 4. Daily trade execution count
SELECT
  bot_name,
  DATE_TRUNC('day', timestamp) AS day,
  COUNT(*) AS trade_signals
FROM signal_audit
WHERE stage = 'TRADE_EXECUTED'
  AND outcome = 'PASS'
GROUP BY bot_name, day
ORDER BY day DESC, bot_name;

-- 5. OnChain: where do decisions go? (last 24h)
SELECT
  symbol,
  (metadata->>'action')     AS action,
  (metadata->>'signal')     AS signal,
  (metadata->>'score')      AS score,
  timestamp
FROM signal_audit
WHERE bot_name = 'onchain'
  AND stage    IN ('TRADE_EXECUTED', 'SCORE_THRESHOLD_CHECK')
  AND timestamp > NOW() - INTERVAL '24 hours'
ORDER BY timestamp DESC
LIMIT 30;

-- 6. FVG: what gates are blocking signals?
SELECT
  stage,
  rejection_reason,
  COUNT(*) AS count,
  MAX(timestamp) AS last_seen
FROM signal_audit
WHERE bot_name = 'fvg'
  AND outcome  = 'REJECT'
  AND timestamp > NOW() - INTERVAL '7 days'
GROUP BY stage, rejection_reason
ORDER BY count DESC;

-- 7. ICT: kill pipeline at which gate? (last 7 days)
-- NOTE: Signal audit was not persisting before the RLS fix (Apr 20, 2026).
-- This query is useful from that date forward once SIGNAL_AUDIT_ENABLED=true.
-- Run this after 14+ days to see a meaningful funnel.
-- If BIAS_CHECK shows >70% reject rate, the HTF bias engine may be
-- systematically calling NO_TRADE in the current regime — consider
-- accepting REDUCED bias confidence (0.5× position size) as a trade gate.
SELECT
  stage,
  COUNT(*) AS total,
  SUM(CASE WHEN outcome = 'REJECT' THEN 1 ELSE 0 END) AS rejections,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'REJECT' THEN 1 ELSE 0 END)
        / NULLIF(COUNT(*), 0), 1) AS reject_pct
FROM signal_audit
WHERE bot_name = 'ict'
  AND timestamp > NOW() - INTERVAL '7 days'
GROUP BY stage
ORDER BY total DESC;

-- 8. ICT: bias direction breakdown — are all trades SHORT? (last 30 days)
-- Hypothesis: if HTF bias is consistently SHORT in a bullish regime, both
-- losses (Apr 13, Apr 15) follow directly. Compare bias direction vs BTC price.
SELECT
  (metadata->>'biasDirection') AS bias_direction,
  (metadata->>'confidence')    AS confidence,
  outcome,
  COUNT(*)                     AS count,
  MIN(timestamp)               AS first_seen,
  MAX(timestamp)               AS last_seen
FROM signal_audit
WHERE bot_name = 'ict'
  AND stage = 'BIAS_CHECK'
  AND timestamp > NOW() - INTERVAL '30 days'
GROUP BY bias_direction, confidence, outcome
ORDER BY count DESC;

-- 9. ICT: signal-to-trade conversion rate (last 30 days)
-- Measures how many potential signals actually become executed trades.
-- A very low conversion rate (< 5%) combined with a high BIAS_CHECK
-- reject rate confirms that bias is the binding constraint.
WITH funnel AS (
  SELECT
    stage,
    SUM(CASE WHEN outcome = 'PASS' THEN 1 ELSE 0 END) AS passes
  FROM signal_audit
  WHERE bot_name = 'ict'
    AND timestamp > NOW() - INTERVAL '30 days'
  GROUP BY stage
)
SELECT
  stage,
  passes,
  ROUND(100.0 * passes / NULLIF(MAX(passes) OVER (), 0), 1) AS pct_of_top
FROM funnel
ORDER BY passes DESC;
