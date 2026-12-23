// ============================================================
// NERV Unit-04 — TSMOM-VT (vol-targeted momentum + carry filter)
//
// Hourly cycle at minute :20 UTC on BTC/ETH/SOL USDT perps; the
// 00:20 UTC cycle is the daily rebalance (first after daily close).
// Paper-only by default; live execution requires BOTH
// PAPER_TRADING=false AND LIVE_TRADING_CONFIRMED=true (and is
// not yet implemented — the bot refuses to start in that mode
// rather than silently paper-trading).
//
// Edge documentation & replication: research/EDGE.md
// ============================================================

import { z } from 'zod';
import {
  createSupabaseClient, validateSupabaseConnection,
  TelegramNotifier, TradeLogger, HeartbeatReporter, SignalAuditor,
  CommandPoller, loadEnv,
} from '@nerv/shared';
import {
  DEPLOYED_PARAMS, assetDecision, portfolioWeights, rebalanceDelta,
} from './strategy/tsmom.js';
import { getDailyCloses, getRecentFunding, getFundingSettlements, getLastPrice } from './exchange/marketData.js';
import { PaperPortfolio } from './execution/paperPortfolio.js';

const TsmomEnvSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_KEY: z.string().min(20),
  TELEGRAM_TOKEN: z.string().min(10),
  TELEGRAM_CHAT_ID: z.string().min(5),
  PAPER_TRADING: z.enum(['true', 'false']).default('true'),
  LIVE_TRADING_CONFIRMED: z.enum(['true', 'false']).default('false'),
  PAPER_BALANCE: z.string().default('10000'),
  SIGNAL_AUDIT_ENABLED: z.string().transform((v) => v === 'true').default('true'),
  TSMOM_SYMBOLS: z.string().default('BTCUSDT,ETHUSDT,SOLUSDT'),
  TSMOM_MAX_DRAWDOWN: z.string().default('0.15'),
});

const BOT = 'tsmom' as const;
const HISTORY_DAYS = 200; // > max lookback (90) + vol window (30)

// Gap between consecutive Bybit calls: the VPS IP is shared with the
// other units, so our own bursts must stay gentle.
const REQUEST_GAP_MS = 300;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const env = loadEnv(BOT, TsmomEnvSchema);
  const symbols = env.TSMOM_SYMBOLS.split(',').map((s) => s.trim()).filter(Boolean);
  const paper = env.PAPER_TRADING === 'true';

  if (!paper) {
    // Honest guard: live execution is not implemented yet. Refuse to
    // start instead of silently paper-trading (see audit CB-4 on ICT).
    throw new Error(
      'Unit-04 live execution is not implemented. Set PAPER_TRADING=true.',
    );
  }

  const supabase = createSupabaseClient(env.SUPABASE_URL, env.SUPABASE_KEY);
  await validateSupabaseConnection(supabase);

  const telegram = new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID, BOT);
  const tradeLogger = new TradeLogger(supabase, BOT);
  const heartbeat = new HeartbeatReporter(supabase, BOT);
  const auditor = new SignalAuditor(supabase, BOT, { enabled: env.SIGNAL_AUDIT_ENABLED });

  const initialBalance = Number(env.PAPER_BALANCE);
  const maxDrawdown = Number(env.TSMOM_MAX_DRAWDOWN);
  const portfolio = new PaperPortfolio(initialBalance, tradeLogger, telegram);

  let paused = false;
  let killed = false;
  let peakEquity = initialBalance;

  // ── Live-graduation tracker ──────────────────────────────────
  // Criteria before enabling live execution (see research/EDGE.md §7):
  //   1. Paper running ≥ 90 days
  //   2. ≥ 20 daily rebalance events
  //   3. Paper MaxDD ≤ 35%
  //   4. No kill-switch triggers
  // graduationStartMs / rebalanceCount / maxObservedDD are persisted in the
  // heartbeat metadata and restored by reconcileState, so restarts don't reset them.
  let graduationStartMs = Date.now();
  let rebalanceCount = 0;
  let maxObservedDD = 0;

  function logGraduationProgress(dd: number): void {
    maxObservedDD = Math.max(maxObservedDD, dd);
    const daysPaper = (Date.now() - graduationStartMs) / 86_400_000;
    const checks = {
      days: `${daysPaper.toFixed(1)}/90`,
      rebalances: `${rebalanceCount}/20`,
      maxDD: `${(maxObservedDD * 100).toFixed(1)}% (limit 35%)`,
      killSwitch: killed ? 'TRIPPED ✗' : 'clean ✓',
    };
    const met = daysPaper >= 90 && rebalanceCount >= 20 && maxObservedDD <= 0.35 && !killed;
    console.log(
      `[graduation] ${met ? '✅ CRITERIA MET' : '⏳ in progress'} | ` +
      Object.entries(checks).map(([k, v]) => `${k}=${v}`).join(' | '),
    );
  }
  // ────────────────────────────────────────────────────────────

  // ── State reconciliation (restart recovery) ─────────────────
  // Rebuild in-memory state from Supabase so a restart neither
  // orphans OPEN rows in unified_trades nor resets the kill
  // switch's memory of peak equity back to the initial balance.
  async function reconcileState(): Promise<void> {
    const { data: hb, error: hbError } = await supabase
      .from('bot_heartbeats')
      .select('status, metadata')
      .eq('bot_name', BOT)
      .not('metadata', 'is', null)
      .order('timestamp', { ascending: false })
      .limit(1)
      .maybeSingle();
    // Without this read we cannot know whether the bot was paused; exit
    // rather than resume trading (and reset equity) on a failed query.
    if (hbError) throw new Error(`Cannot restore state: ${hbError.message}`);

    if (hb?.status === 'PAUSED') {
      paused = true;
      heartbeat.setPaused(true);
      console.log('[reconcile] restored PAUSED — no rebalancing until RESUME.');
    }

    const persisted = (hb?.metadata ?? null) as {
      equity?: number; peak_equity?: number;
      graduation_start_ms?: number; rebalance_count?: number; max_dd?: number;
      weights?: Record<string, number>;
      funding_cursor?: Record<string, number>; funding_pnl?: number;
    } | null;

    // Graduation progress. Heartbeats written before these fields existed
    // fall back to the first metadata heartbeat as start, with one daily
    // rebalance assumed per elapsed day.
    if (persisted?.graduation_start_ms !== undefined) {
      graduationStartMs = persisted.graduation_start_ms;
      rebalanceCount = persisted.rebalance_count ?? 0;
      maxObservedDD = persisted.max_dd ?? 0;
    } else if (persisted) {
      const { data: first } = await supabase
        .from('bot_heartbeats')
        .select('timestamp')
        .eq('bot_name', BOT)
        .not('metadata', 'is', null)
        .order('timestamp', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (first?.timestamp) {
        graduationStartMs = new Date(first.timestamp as string).getTime();
        rebalanceCount = Math.floor((Date.now() - graduationStartMs) / 86_400_000);
      }
    }

    const { data: openRows } = await supabase
      .from('unified_trades')
      .select('id, symbol, entry_price, opened_at, signal_metadata')
      .eq('bot_name', BOT)
      .eq('status', 'OPEN');

    // The OPEN row says a position exists; its weight comes from the last
    // heartbeat, because daily resizes are not written to unified_trades
    // and targetWeight is only the weight at open. Older heartbeats
    // without `weights` fall back to targetWeight.
    const holdings = (openRows ?? []).flatMap((r) => {
      const w = Number(
        persisted?.weights?.[r.symbol as string]
        ?? (r.signal_metadata as { targetWeight?: number } | null)?.targetWeight,
      );
      if (!Number.isFinite(w) || w === 0) return [];
      return [{
        symbol: r.symbol as string,
        weight: w,
        entryPrice: Number(r.entry_price),
        tradeId: r.id as string,
        openedAt: r.opened_at as string,
      }];
    });

    if (persisted?.equity === undefined && holdings.length === 0) {
      console.log('[reconcile] no persisted state found — starting fresh.');
      return;
    }

    const equity = persisted?.equity ?? initialBalance;
    portfolio.restoreState(equity, holdings);
    portfolio.restoreFunding(persisted?.funding_cursor ?? {}, persisted?.funding_pnl ?? 0);
    peakEquity = Math.max(persisted?.peak_equity ?? equity, equity);
    console.log(
      `[reconcile] restored equity=$${equity.toFixed(2)} peak=$${peakEquity.toFixed(2)} ` +
      `holdings=${holdings.map((h) => `${h.symbol}:${h.weight.toFixed(2)}`).join(' ') || 'none'}`,
    );
  }

  // equity/peak_equity/status ride along so reconcileState can restore
  // them after a restart
  async function sendHeartbeat(cycleDurationMs: number): Promise<void> {
    await heartbeat.send(cycleDurationMs, portfolio.openPositionCount(), {
      equity: +portfolio.getEquity().toFixed(2),
      peak_equity: +peakEquity.toFixed(2),
      graduation_start_ms: graduationStartMs,
      rebalance_count: rebalanceCount,
      max_dd: +maxObservedDD.toFixed(4),
      weights: portfolio.getWeights(),
      funding_cursor: portfolio.getFundingCursor(),
      funding_pnl: +portfolio.getFundingPnl().toFixed(2),
    });
  }

  // Each command persists its result right away: waiting for the next
  // hourly heartbeat would lose it if the process restarts before then.
  const poller = new CommandPoller(supabase, BOT, async (cmd) => {
    if (cmd === 'PAUSE') { paused = true; heartbeat.setPaused(true); await sendHeartbeat(0); }
    if (cmd === 'RESUME') { paused = false; heartbeat.setPaused(false); await sendHeartbeat(0); }
    if (cmd === 'FLATTEN') {
      const prices = await fetchPrices(symbols);
      await portfolio.flattenAll(prices);
      paused = true;
      heartbeat.setPaused(true);
      await sendHeartbeat(0);
      await telegram.send('⚠️ FLATTEN executed — all positions closed, bot paused.');
    }
  });

  // ── Rebalance cycle ─────────────────────────────────────────
  async function cycle(): Promise<void> {
    const t0 = Date.now();
    try {
      const prices = await fetchPrices(symbols);
      portfolio.markToMarket(prices);

      // Funding settled since the last cycle, charged on the weights held
      // through it (before any rebalance) — the backtest models it too.
      for (const symbol of symbols) {
        await sleep(REQUEST_GAP_MS);
        portfolio.accrueFunding(symbol, await getFundingSettlements(symbol), Date.now());
      }

      // Kill switch: portfolio drawdown from peak
      const equity = portfolio.getEquity();
      peakEquity = Math.max(peakEquity, equity);
      const dd = 1 - equity / peakEquity;
      if (!killed && dd >= maxDrawdown) {
        killed = true;
        await portfolio.flattenAll(prices);
        paused = true;
        heartbeat.setPaused(true);
        await telegram.send(
          `🛑 KILL SWITCH: drawdown ${(dd * 100).toFixed(1)}% ≥ ${(maxDrawdown * 100).toFixed(0)}%. Flattened & paused.`,
        );
        return;
      }

      if (paused) return;

      const decisions = [];
      let nActive = 0;
      for (const [idx, symbol] of symbols.entries()) {
        if (idx > 0) await sleep(REQUEST_GAP_MS);
        const candles = await getDailyCloses(symbol, HISTORY_DAYS);
        const closes = candles.map((c) => c.close);
        const minNeeded = Math.max(...DEPLOYED_PARAMS.lookbacks, DEPLOYED_PARAMS.volWin) + 1;
        if (closes.length < minNeeded) {
          auditor.log({ symbol, stage: 'HISTORY_CHECK', outcome: 'REJECT', rejectionReason: `${closes.length} < ${minNeeded} days` });
          continue;
        }
        nActive++;
        const funding = await getRecentFunding(symbol, DEPLOYED_PARAMS.fundDays);
        const d = assetDecision({ symbol, closes, recentFunding: funding }, DEPLOYED_PARAMS);
        auditor.log({
          symbol,
          stage: d.fundingStanddown ? 'FUNDING_FILTER' : 'SIGNAL_COMPUTED',
          outcome: d.fundingStanddown ? 'REJECT' : 'PASS',
          rejectionReason: d.fundingStanddown
            ? `avgFunding ${(d.avgFunding * 100).toFixed(4)}%/8h vs thresh ${(DEPLOYED_PARAMS.fundThresh * 100).toFixed(2)}%`
            : undefined,
          metadata: {
            signal: d.signal,
            realizedVol: +d.realizedVol.toFixed(4),
            avgFunding: +d.avgFunding.toFixed(6),
            rawWeight: +d.rawWeight.toFixed(4),
          },
        });
        decisions.push(d);
      }

      const targets = portfolioWeights(decisions, nActive, DEPLOYED_PARAMS);

      for (const [symbol, target] of targets) {
        const current = portfolio.getWeight(symbol);
        const delta = rebalanceDelta(current, target, DEPLOYED_PARAMS.deadband);
        if (delta === null) {
          auditor.log({ symbol, stage: 'DEADBAND', outcome: 'REJECT', rejectionReason: `|Δw| ≤ ${DEPLOYED_PARAMS.deadband}`, metadata: { current, target } });
          continue;
        }
        const price = prices.get(symbol);
        if (price === undefined) continue;
        await portfolio.setWeight(symbol, target, price);
        auditor.log({ symbol, stage: 'REBALANCED', outcome: 'PASS', metadata: { from: current, to: target, price } });
      }

      // Only the first cycle after the daily close (00:20 UTC) is a rebalance;
      // the other hourly cycles just mark-to-market.
      if (new Date().getUTCHours() === 0) rebalanceCount++;
      console.log(
        `[cycle] equity=${portfolio.getEquity().toFixed(2)} dd=${(dd * 100).toFixed(1)}% ` +
        `weights=${symbols.map((s) => `${s}:${portfolio.getWeight(s).toFixed(2)}`).join(' ')}`,
      );
      logGraduationProgress(dd);
    } catch (err) {
      console.error('[cycle] error:', (err as Error).message);
      await telegram.send(`⚠️ Cycle error: ${(err as Error).message}`);
    } finally {
      await sendHeartbeat(Date.now() - t0);
    }
  }

  async function fetchPrices(syms: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const [idx, s] of syms.entries()) {
      if (idx > 0) await sleep(REQUEST_GAP_MS);
      out.set(s, await getLastPrice(s));
    }
    return out;
  }

  // Run once at startup, then hourly at minute :20 UTC — a cold minute,
  // offset from the :00/:05/:10/:15 cron bursts of the other units that
  // share this VPS's Bybit IP rate limit. Intermediate hourly cycles
  // mark-to-market + check the kill switch (signals only change at the
  // daily close; deadband keeps turnover low).
  const msUntilNextCycle = (): number => {
    const next = new Date();
    next.setUTCMinutes(20, 0, 0);
    if (next.getTime() <= Date.now()) next.setTime(next.getTime() + 60 * 60 * 1000);
    return next.getTime() - Date.now();
  };
  const scheduleNextCycle = (): void => {
    setTimeout(() => void cycle().finally(scheduleNextCycle), msUntilNextCycle());
  };
  await reconcileState();
  // Only after reconcileState: a command handled earlier would persist
  // the un-restored initial state.
  poller.start();
  await telegram.send(
    `🚀 Unit-04 TSMOM-VT online (paper)${paused ? ' — ⏸ PAUSED, send RESUME to trade' : ''}. Symbols: ${symbols.join(', ')} | equity $${portfolio.getEquity().toFixed(2)}`,
  );
  await cycle();
  scheduleNextCycle();

  // ── Shutdown / safety nets ──────────────────────────────────
  const shutdown = async (signal: string): Promise<void> => {
    console.log(`${signal} received — flushing and exiting.`);
    poller.stop();
    await auditor.flush?.();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    console.error('unhandledRejection:', reason);
    void telegram.send(`💥 unhandledRejection: ${String(reason)}`);
  });
  process.on('uncaughtException', (err) => {
    console.error('uncaughtException:', err);
    void telegram.send(`💥 uncaughtException: ${err.message}`).finally(() => process.exit(1));
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
