// ============================================================
// NERV Unit-04 — TSMOM-VT (vol-targeted momentum + carry filter)
//
// Daily rebalance at 00:10 UTC on BTC/ETH/SOL USDT perps.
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
import { getDailyCloses, getRecentFunding, getLastPrice } from './exchange/marketData.js';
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

  // ── Rebalance cycle ─────────────────────────────────────────
  async function cycle(): Promise<void> {
    const t0 = Date.now();
    try {
      const prices = await fetchPrices(symbols);
      portfolio.markToMarket(prices);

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
      for (const symbol of symbols) {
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

      console.log(
        `[cycle] equity=${portfolio.getEquity().toFixed(2)} dd=${(dd * 100).toFixed(1)}% ` +
        `weights=${symbols.map((s) => `${s}:${portfolio.getWeight(s).toFixed(2)}`).join(' ')}`,
      );
    } catch (err) {
      console.error('[cycle] error:', (err as Error).message);
      await telegram.send(`⚠️ Cycle error: ${(err as Error).message}`);
    } finally {
      await heartbeat.send(Date.now() - t0, portfolio.openPositionCount());
    }
  }

  async function fetchPrices(syms: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const s of syms) out.set(s, await getLastPrice(s));
    return out;
  }

  // Run once at startup, then schedule daily at 00:10 UTC.
  // Intermediate hourly cycles mark-to-market + check the kill switch
  // (signals only change at the daily close; deadband keeps turnover low).
  await telegram.send(
    `🚀 Unit-04 TSMOM-VT online (paper). Symbols: ${symbols.join(', ')} | balance $${initialBalance}`,
  );
  await cycle();
  setInterval(() => void cycle(), 60 * 60 * 1000);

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
