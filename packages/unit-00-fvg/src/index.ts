// ============================================================
// NERV Unit-00 — TSMOM-VT 4H (repurposed from FVG)
//
// Edge: research/EDGES-MULTI-TF.md — Edge 2
//   OOS 2024-01→2026-06: Sharpe 0.62, MaxDD 22.2%, CAGR +12.8%
//
// Rebalances at each 4H candle close (UTC 00, 04, 08, 12, 16, 20).
// Hourly cycle at :10 UTC; non-4H-boundary hours only mark-to-market
// and check the kill switch — no new orders.
// Paper-only; live execution not yet implemented.
// ============================================================

import { z } from 'zod';
import {
  createSupabaseClient, validateSupabaseConnection,
  TelegramNotifier, TradeLogger, HeartbeatReporter, SignalAuditor,
  CommandPoller, loadEnv,
} from '@nerv/shared';
import {
  DEPLOYED_4H_PARAMS, FETCH_HISTORY_CANDLES, MIN_HISTORY_CANDLES,
  assetDecision4h, portfolioWeights4h, rebalanceDelta4h,
} from './strategy/tsmom4h.js';
import { get4hCloses, getRecentFunding, getLastPrice } from './exchange/marketData4h.js';
import { PaperPortfolio4h } from './execution/paperPortfolio4h.js';

const EnvSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_KEY: z.string().min(20),
  TELEGRAM_TOKEN: z.string().min(10),
  TELEGRAM_CHAT_ID: z.string().min(5),
  PAPER_TRADING: z.enum(['true', 'false']).default('true'),
  PAPER_BALANCE: z.string().default('10000'),
  SIGNAL_AUDIT_ENABLED: z.string().transform((v) => v === 'true').default('true'),
  TSMOM4H_SYMBOLS: z.string().default('BTCUSDT,ETHUSDT,SOLUSDT'),
  TSMOM4H_MAX_DRAWDOWN: z.string().default('0.15'),
});

const BOT = 'fvg' as const; // kept as 'fvg' — same bot_name slot in signal_audit

const REQUEST_GAP_MS = 300;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const env = loadEnv(BOT, EnvSchema);
  const symbols = env.TSMOM4H_SYMBOLS.split(',').map((s) => s.trim()).filter(Boolean);
  const paper = env.PAPER_TRADING === 'true';

  if (!paper) {
    throw new Error('Unit-00 TSMOM-4H live execution is not implemented. Set PAPER_TRADING=true.');
  }

  const supabase = createSupabaseClient(env.SUPABASE_URL, env.SUPABASE_KEY);
  await validateSupabaseConnection(supabase);

  const telegram = new TelegramNotifier(env.TELEGRAM_TOKEN, env.TELEGRAM_CHAT_ID, BOT);
  const tradeLogger = new TradeLogger(supabase, BOT);
  const heartbeat = new HeartbeatReporter(supabase, BOT);
  const auditor = new SignalAuditor(supabase, BOT, { enabled: env.SIGNAL_AUDIT_ENABLED });

  const initialBalance = Number(env.PAPER_BALANCE);
  const maxDrawdown = Number(env.TSMOM4H_MAX_DRAWDOWN);
  const portfolio = new PaperPortfolio4h(initialBalance, tradeLogger, telegram);

  let paused = false;
  let killed = false;
  let peakEquity = initialBalance;

  const poller = new CommandPoller(supabase, BOT, async (cmd) => {
    if (cmd === 'PAUSE') { paused = true; heartbeat.setPaused(true); }
    if (cmd === 'RESUME') { paused = false; heartbeat.setPaused(false); }
    if (cmd === 'FLATTEN') {
      const prices = await fetchPrices(symbols);
      await portfolio.flattenAll(prices);
      paused = true;
      heartbeat.setPaused(true);
      await telegram.send('⚠️ FLATTEN executed — all positions closed, bot paused.');
    }
  });
  poller.start();

  async function fetchPrices(syms: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const [idx, s] of syms.entries()) {
      if (idx > 0) await sleep(REQUEST_GAP_MS);
      out.set(s, await getLastPrice(s));
    }
    return out;
  }

  async function cycle(isRebalance: boolean): Promise<void> {
    const t0 = Date.now();
    try {
      const prices = await fetchPrices(symbols);
      portfolio.markToMarket(prices);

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

      if (paused || !isRebalance) {
        console.log(
          `[mark] equity=${equity.toFixed(2)} dd=${(dd * 100).toFixed(1)}% ${paused ? '(PAUSED)' : ''}`,
        );
        return;
      }

      // ── Full 4H rebalance ─────────────────────────────────────
      const decisions = [];
      let nActive = 0;

      for (const [idx, symbol] of symbols.entries()) {
        if (idx > 0) await sleep(REQUEST_GAP_MS);
        const closes = await get4hCloses(symbol, FETCH_HISTORY_CANDLES);

        if (closes.length < MIN_HISTORY_CANDLES) {
          auditor.log({
            symbol, stage: 'HISTORY_CHECK', outcome: 'REJECT',
            rejectionReason: `${closes.length} < ${MIN_HISTORY_CANDLES} 4H candles`,
          });
          continue;
        }

        nActive++;
        await sleep(REQUEST_GAP_MS);
        const funding = await getRecentFunding(symbol, DEPLOYED_4H_PARAMS.fundDays);
        const d = assetDecision4h({ symbol, closes, recentFunding: funding }, DEPLOYED_4H_PARAMS);

        auditor.log({
          symbol,
          stage: d.fundingStanddown ? 'FUNDING_FILTER' : 'SIGNAL_COMPUTED',
          outcome: d.fundingStanddown ? 'REJECT' : 'PASS',
          rejectionReason: d.fundingStanddown
            ? `avgFunding ${(d.avgFunding * 100).toFixed(4)}%/8h vs thresh ${(DEPLOYED_4H_PARAMS.fundThresh * 100).toFixed(2)}%`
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

      const targets = portfolioWeights4h(decisions, nActive, DEPLOYED_4H_PARAMS);

      for (const [symbol, target] of targets) {
        const current = portfolio.getWeight(symbol);
        const delta = rebalanceDelta4h(current, target, DEPLOYED_4H_PARAMS.deadband);
        if (delta === null) {
          auditor.log({
            symbol, stage: 'DEADBAND', outcome: 'REJECT',
            rejectionReason: `|Δw| ≤ ${DEPLOYED_4H_PARAMS.deadband}`,
            metadata: { current, target },
          });
          continue;
        }
        const price = prices.get(symbol);
        if (price === undefined) continue;
        await portfolio.setWeight(symbol, target, price);
        auditor.log({ symbol, stage: 'REBALANCED', outcome: 'PASS', metadata: { from: current, to: target, price } });
      }

      console.log(
        `[4h-rebalance] equity=${equity.toFixed(2)} dd=${(dd * 100).toFixed(1)}% ` +
        `weights=${symbols.map((s) => `${s}:${portfolio.getWeight(s).toFixed(2)}`).join(' ')}`,
      );
    } catch (err) {
      console.error('[cycle] error:', (err as Error).message);
      await telegram.send(`⚠️ Unit-00 cycle error: ${(err as Error).message}`);
    } finally {
      await heartbeat.send(Date.now() - t0, portfolio.openPositionCount());
    }
  }

  // ── Schedule: hourly at :10 UTC; rebalance only at 4H boundaries ──
  const is4hBoundary = (): boolean => new Date().getUTCHours() % 4 === 0;

  const msUntilNext = (): number => {
    const next = new Date();
    next.setUTCMinutes(10, 0, 0);
    if (next.getTime() <= Date.now()) next.setTime(next.getTime() + 60 * 60 * 1000);
    return next.getTime() - Date.now();
  };

  const scheduleNext = (): void => {
    setTimeout(() => void cycle(is4hBoundary()).finally(scheduleNext), msUntilNext());
  };

  await telegram.send(
    `🚀 Unit-00 TSMOM-VT 4H online (paper). Symbols: ${symbols.join(', ')} | balance $${initialBalance}`,
  );
  await cycle(true); // always rebalance on startup
  scheduleNext();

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
    void telegram.send(`💥 Unit-00 unhandledRejection: ${String(reason)}`);
  });
  process.on('uncaughtException', (err) => {
    console.error('uncaughtException:', err);
    void telegram.send(`💥 Unit-00 uncaughtException: ${err.message}`).finally(() => process.exit(1));
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
