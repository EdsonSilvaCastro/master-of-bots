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
SELECT
  stage,
  COUNT(*) AS total,
  SUM(CASE WHEN outcome = 'REJECT' THEN 1 ELSE 0 END) AS rejections
FROM signal_audit
WHERE bot_name = 'ict'
  AND timestamp > NOW() - INTERVAL '7 days'
GROUP BY stage
ORDER BY total DESC;
