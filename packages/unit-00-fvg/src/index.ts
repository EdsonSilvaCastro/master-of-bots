// ============================================================
// FVG BOT — MAIN ORCHESTRATOR
// TypeScript port of bot.py (V2: FVG + Trend EMA200)
// ============================================================

import process from 'process';
import { loadConfig } from './config/index.js';
import { BybitConnector } from './exchange/bybitConnector.js';
import { FVGStrategyEngine } from './strategy/fvgDetector.js';
import { initSupabase, getSupabaseClient, logTradeOpen, logTradeClose } from './database/supabase.js';
import { initDashboard, stopDashboard, sendHeartbeat, setPaused, isPaused } from './monitoring/dashboard.js';
import {
  initTelegram,
  sendStartup,
  sendStopped,
  sendSignalDetected,
  sendTradeOpened,
  sendTradeClosed,
  sendRiskAlert,
  sendError,
  sendDailySummary,
} from './monitoring/telegram.js';
import type { FVGSignal, TradeResult } from './types/index.js';
import type { CommandType } from '@nerv/shared';
import { SignalAuditor } from '@nerv/shared';

// ── Loop timings ──────────────────────────────────────────────

const CHECK_INTERVAL_MS = 5 * 60 * 1000;   // 5 min price checks

// ── State ─────────────────────────────────────────────────────

let running = true;

// Position tracking
let hadPosition = false;
let lastPositionEntry: number | null = null;
let lastPositionSide: 'Buy' | 'Sell' | null = null;
let lastPositionSize: number | null = null;
let balanceBeforeTrade = 0;
let positionOpenTime: Date | null = null;
let openTradeId: string | null = null;

// MAE/MFE
let currentMae = 0;
let currentMfe = 0;

// Order tracking
let currentOrderId: string | null = null;

// Daily summary gate
let lastDailySummary: string | null = null;

// Risk manager state
let dailyPnl = 0;
let dailyResetDate: string = new Date().toISOString().slice(0, 10);
let killed = false;
let tradeCount = 0;

// Globals set after config
let exchange: BybitConnector;
let strategy: FVGStrategyEngine;
let auditor: SignalAuditor;
let symbol: string;
let intervalStr: string;
let leverage: number;
let positionSizePct: number;
let peakBalance = 0;

type InstrumentInfo = { minQty: number; qtyStep: number; tickSize: number };
let instrument: InstrumentInfo = { minQty: 0.001, qtyStep: 0.001, tickSize: 0.01 };

let maxDailyLossPct: number;
let maxDrawdownPct: number;
let killSwitchLossPct: number;

// ── Risk manager ──────────────────────────────────────────────

function checkRisk(currentBalance: number, tradePnl = 0): { safe: boolean; reason: string } {
  if (killed) return { safe: false, reason: 'KILL SWITCH ACTIVATED' };

  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyResetDate) {
    dailyPnl = 0;
    dailyResetDate = today;
  }
  dailyPnl += tradePnl;

  // Update peak balance
  if (currentBalance > peakBalance) peakBalance = currentBalance;

  if (peakBalance > 0) {
    const dailyLossPct = Math.abs(dailyPnl) / peakBalance;
    if (dailyPnl < 0 && dailyLossPct >= maxDailyLossPct) {
      return { safe: false, reason: `Daily loss limit: ${(dailyLossPct * 100).toFixed(1)}%` };
    }
    const drawdown = (peakBalance - currentBalance) / peakBalance;
    if (drawdown >= killSwitchLossPct) {
      // Only hard-kill if balance is truly positive (not a demo reset to 0)
      if (currentBalance > 0) {
        killed = true;
        return { safe: false, reason: `KILL SWITCH: ${(drawdown * 100).toFixed(1)}% drawdown` };
      } else {
        console.warn(`[Risk] Balance reported as ${currentBalance} — possible demo reset, skipping kill switch`);
        return { safe: false, reason: 'Balance reported as 0 — possible broker reset, pausing' };
      }
    }
    if (drawdown >= maxDrawdownPct) {
      return { safe: false, reason: `Max drawdown: ${(drawdown * 100).toFixed(1)}%` };
    }
  }
  return { safe: true, reason: 'OK' };
}

// ── MAE/MFE ───────────────────────────────────────────────────

function updateMaeMfe(low: number, high: number): void {
  if (!hadPosition || lastPositionEntry === null) return;
  const entry = lastPositionEntry;
  const isLong = lastPositionSide === 'Buy';
  const adverse = isLong ? ((low - entry) / entry) * 100 : ((entry - high) / entry) * 100;
  const favorable = isLong ? ((high - entry) / entry) * 100 : ((entry - low) / entry) * 100;
  currentMae = Math.min(currentMae, adverse);
  currentMfe = Math.max(currentMfe, favorable);
}

// ── Position sizing ───────────────────────────────────────────

async function calcPositionSize(entryPrice: number): Promise<number> {
  const balance = await exchange.getBalance();
  // Bybit demo API can return available=0 or NaN — fall back to total equity
  const usableBalance = (balance.available > 0 && isFinite(balance.available))
    ? balance.available
    : balance.total;
  const riskAmount = usableBalance * positionSizePct;
  const positionValue = riskAmount * leverage;
  let qty = positionValue / entryPrice;
  qty = exchange.roundQty(qty, instrument.qtyStep);
  if (qty < instrument.minQty) qty = instrument.minQty;
  console.log(`Position size: ${qty} | notional $${positionValue.toFixed(2)} @ ${leverage}x`);
  return qty;
}

// ── Place entry order ─────────────────────────────────────────

async function placeEntryOrder(signal: FVGSignal): Promise<void> {
  const qty = await calcPositionSize(signal.entryPrice);
  const side = signal.direction === 'LONG' ? 'Buy' : 'Sell';
  const entry = exchange.roundPrice(signal.entryPrice, instrument.tickSize);
  const sl = exchange.roundPrice(signal.stopLoss, instrument.tickSize);
  const tp = exchange.roundPrice(signal.takeProfit, instrument.tickSize);

  const result = await exchange.placeLimitOrder(symbol, side, qty, entry, sl, tp);

  if (result.success) {
    signal.orderId = result.orderId;
    currentOrderId = result.orderId;
    const margin = (qty * entry) / leverage;
    await sendTradeOpened({ direction: signal.direction, symbol, entryPrice: entry, qty, sl, tp, leverage, margin });
    console.log(`Entry order: ${signal.direction} @ ${entry} | orderId: ${result.orderId}`);
  } else {
    console.error(`Failed to place entry order: ${result.message}`);
    signal.status = 'cancelled';
  }
}

// ── Check order fill status ───────────────────────────────────

async function checkOrderStatus(): Promise<void> {
  if (!currentOrderId) return;
  const openOrders = await exchange.getOpenOrders(symbol);
  const stillOpen = openOrders.some((o) => o.orderId === currentOrderId);
  if (!stillOpen) {
    const status = await exchange.getOrderStatus(symbol, currentOrderId);
    if (status?.status === 'Filled') {
      console.log(`Entry order FILLED @ ${status.avgPrice}`);
    } else if (status?.status === 'Cancelled' || status?.status === 'Rejected') {
      console.log(`Entry order ${status.status}`);
    }
    currentOrderId = null;
  }
}

// ── Emergency close ───────────────────────────────────────────

async function emergencyClose(): Promise<void> {
  console.warn('EMERGENCY CLOSE');
  await exchange.cancelAllOrders(symbol);
  currentOrderId = null;
  const position = await exchange.getPosition(symbol);
  if (position) await exchange.closePosition(symbol, position.side, position.size);
}

// ── Position closed handler ───────────────────────────────────

async function handlePositionClosed(newBalance: number, isDemo: boolean): Promise<void> {
  hadPosition = false;
  const pnlUsd = newBalance - balanceBeforeTrade;
  const pnlPct = balanceBeforeTrade > 0 ? pnlUsd / balanceBeforeTrade : 0;
  const result: TradeResult['result'] = pnlUsd >= 0 ? 'TP' : 'SL';
  const direction = lastPositionSide === 'Buy' ? 'LONG' : 'SHORT';
  const openTime = positionOpenTime ?? new Date();
  const durationMin = Math.round((Date.now() - openTime.getTime()) / 60_000);

  tradeCount++;
  dailyPnl += pnlUsd;

  console.log(
    `Position closed: ${result} | PnL: $${pnlUsd.toFixed(2)} (${(pnlPct * 100).toFixed(2)}%) ` +
    `| MAE: ${currentMae.toFixed(2)}% MFE: ${currentMfe.toFixed(2)}%`,
  );

  await sendTradeClosed({ direction, symbol, pnlUsd, pnlPct, result, durationMin, mae: currentMae, mfe: currentMfe });

  if (openTradeId) {
    await logTradeClose(openTradeId, {
      exitPrice: 0,
      pnlUsd,
      pnlPct: pnlPct * 100,
      rrAchieved: 0,
      status: result === 'TP' ? 'TP_HIT' : 'STOPPED',
      maePct: currentMae,
      mfePct: currentMfe,
    });
  }

  lastPositionEntry = null;
  lastPositionSide = null;
  lastPositionSize = null;
  positionOpenTime = null;
  openTradeId = null;
  currentMae = 0;
  currentMfe = 0;
  void isDemo; // used only for logging, suppresses unused variable warning
}

// ── Daily summary ─────────────────────────────────────────────

async function checkDailySummary(totalBalance: number): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  if (lastDailySummary === today) return;
  lastDailySummary = today;
  const stats = strategy.getStats();
  await sendDailySummary({
    balance: totalBalance,
    tradesTotal: stats.trades,
    wins: stats.wins,
    losses: stats.losses,
    totalPnlPct: stats.totalPnlPct,
  });
}

// ── Dashboard command handler ─────────────────────────────────

async function handleCommand(cmd: CommandType): Promise<void> {
  switch (cmd) {
    case 'PAUSE':
      setPaused(true);
      console.log('Bot PAUSED by dashboard');
      break;
    case 'RESUME':
      setPaused(false);
      console.log('Bot RESUMED by dashboard');
      break;
    case 'FLATTEN':
      await emergencyClose();
      setPaused(true);
      console.log('FLATTEN executed by dashboard');
      break;
  }
}

// ── Graceful shutdown ──────────────────────────────────────────

function shutdown(): void {
  console.log('\nShutdown signal — stopping...');
  running = false;
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── MAIN ───────────────────────────────────────────────────────

async function main(): Promise<void> {
  const config = loadConfig();

  // Supabase
  const sbUrl = process.env['SUPABASE_URL'];
  const sbKey = process.env['SUPABASE_SERVICE_KEY'] ?? process.env['SUPABASE_ANON_KEY'];
  if (sbUrl && sbKey) initSupabase(sbUrl, sbKey);

  // Signal Auditor
  auditor = new SignalAuditor(getSupabaseClient(), 'fvg', {
    enabled: process.env['SIGNAL_AUDIT_ENABLED'] !== 'false',
  });

  // Telegram
  initTelegram(config.notifications.telegramToken, config.notifications.telegramChatId, config.notifications.enabled);

  // Exchange
  exchange = new BybitConnector(config.exchange.apiKey, config.exchange.apiSecret, config.exchange.testnet, config.exchange.demo);

  // Globals
  symbol = config.trading.symbol;
  intervalStr = config.trading.interval;
  leverage = config.trading.leverage;
  positionSizePct = config.trading.positionSizePct;
  maxDailyLossPct = config.risk.maxDailyLossPct;
  maxDrawdownPct = config.risk.maxDrawdownPct;
  killSwitchLossPct = config.risk.killSwitchLossPct;

  // Strategy
  strategy = new FVGStrategyEngine(config.strategy, auditor, config.trading.symbol);

  // Instrument info
  const instInfo = await exchange.getInstrumentInfo(symbol);
  if (instInfo) {
    instrument = { minQty: instInfo.minQty, qtyStep: instInfo.qtyStep, tickSize: instInfo.tickSize };
    console.log(`Instrument ${symbol}: minQty=${instrument.minQty} tickSize=${instrument.tickSize}`);
  }

  // Leverage & margin
  await exchange.setLeverage(symbol, leverage);
  await exchange.setMarginMode(symbol, config.trading.marginMode, leverage);

  // Initial balance — track as peak (updated dynamically each cycle)
  const initBal = await exchange.getBalance();
  peakBalance = initBal.total;
  balanceBeforeTrade = peakBalance;
  console.log(`Balance: ${peakBalance.toFixed(2)} USDT`);

  // Dashboard
  initDashboard(getSupabaseClient(), handleCommand);

  // Startup
  const modeStr = config.exchange.demo ? 'DEMO' : config.exchange.testnet ? 'TESTNET' : 'LIVE';
  await sendStartup(modeStr);
  console.log(`\nFVG Bot started | ${symbol} ${intervalStr}m | ${modeStr} | ${leverage}x\n`);

  const candleIntervalMs = parseInt(intervalStr, 10) * 60 * 1000;
  let lastFullCheckMs = 0;
  let candleCount = 0;

  while (running) {
    const cycleStart = Date.now();
    try {
      if (isPaused()) { await sleep(60_000); continue; }

      const now = Date.now();
      const balance = await exchange.getBalance();
      const { safe, reason } = checkRisk(balance.total);

      if (!safe) {
        console.warn(`RISK LIMIT: ${reason}`);
        await sendRiskAlert(reason);
        await emergencyClose();
        await sleep(60 * 60 * 1000);
        continue;
      }

      // ── Position tracking ─────────────────────────────────
      const position = await exchange.getPosition(symbol);

      if (position) {
        if (!hadPosition) {
          hadPosition = true;
          lastPositionEntry = position.entryPrice;
          lastPositionSide = position.side;
          lastPositionSize = position.size;
          balanceBeforeTrade = balance.total;
          const orderPlacedInThisSession = currentOrderId !== null;
          currentOrderId = null;
          positionOpenTime = new Date();
          currentMae = 0;
          currentMfe = 0;

          console.log(`Position: ${position.side} ${position.size} @ ${position.entryPrice.toFixed(2)}`);

          // Only send open notification if the order was NOT placed in this session
          // (i.e. bot restarted and detected a pre-existing position — sendTradeOpened
          // was already called in placeEntryOrder for the same-session case)
          if (!orderPlacedInThisSession) {
            await sendTradeOpened({
              direction: position.side === 'Buy' ? 'LONG' : 'SHORT',
              symbol,
              entryPrice: position.entryPrice,
              qty: position.size,
              sl: position.stopLoss ?? 0,
              tp: position.takeProfit ?? 0,
              leverage,
              margin: (position.size * position.entryPrice) / leverage,
            });
          }

          openTradeId = await logTradeOpen({
            symbol,
            direction: position.side === 'Buy' ? 'LONG' : 'SHORT',
            entry_price: position.entryPrice,
            stop_loss: position.stopLoss,
            take_profit: position.takeProfit,
            size_usdt: position.size * position.entryPrice,
            leverage,
            status: 'OPEN',
            signal_metadata: {},
            confidence: 'FULL',
            opened_at: (positionOpenTime ?? new Date()).toISOString(),
            is_paper: config.exchange.demo || config.exchange.testnet,
          });
        }
        updateMaeMfe(position.markPrice, position.markPrice);

      } else if (hadPosition) {
        await handlePositionClosed(balance.total, config.exchange.demo || config.exchange.testnet);
      }

      // ── Full candle analysis ──────────────────────────────
      if (now - lastFullCheckMs >= candleIntervalMs || lastFullCheckMs === 0) {
        console.log(`\nCandle analysis @ ${new Date().toISOString()}`);
        const candles = await exchange.getKlines(symbol, intervalStr, 250);

        if (candles.length < 210) {
          console.warn(`Not enough candles: ${candles.length}`);
          await sleep(60_000);
          continue;
        }

        candleCount = candles.length;
        const latest = candles[candles.length - 1]!;
        console.log(`Latest: ${latest.timestamp.toISOString()} | Close: ${latest.close.toFixed(2)}`);
        console.log(`Balance: ${balance.total.toFixed(2)} USDT | UPnL: ${balance.unrealizedPnl.toFixed(2)}`);

        if (hadPosition) updateMaeMfe(latest.low, latest.high);

        strategy.cancelExpiredSignals(candleCount);

        if (!position && !currentOrderId) {
          const signal = strategy.updateCandles(candles);
          if (signal) {
            console.log(`FVG: ${signal.direction} entry=${signal.entryPrice.toFixed(2)} sl=${signal.stopLoss.toFixed(2)} tp=${signal.takeProfit.toFixed(2)}`);
            await sendSignalDetected({
              direction: signal.direction,
              entry: signal.entryPrice,
              sl: signal.stopLoss,
              tp: signal.takeProfit,
              slPct: signal.slPct,
              tpPct: signal.tpPct,
              fvgSizePct: signal.fvgSizePct,
              currentPrice: latest.close,
            });
            auditor.log({ symbol, stage: 'TRADE_EXECUTED', outcome: 'PASS', metadata: { direction: signal.direction, entryPrice: signal.entryPrice, slPct: signal.slPct, fvgSizePct: signal.fvgSizePct } });
            await placeEntryOrder(signal);
          }
        }

        const stats = strategy.getStats();
        if (stats.trades > 0) {
          console.log(`Stats: ${stats.trades} trades | WR: ${stats.winRate.toFixed(1)}% | PnL: ${stats.totalPnlPct.toFixed(2)}%`);
        }

        await checkDailySummary(balance.total);
        lastFullCheckMs = now;

      } else {
        // Quick price check
        const ticker = await exchange.getTicker(symbol);
        if (ticker) {
          if (hadPosition) updateMaeMfe(ticker.lastPrice, ticker.lastPrice);
          if (!strategy.getActivePosition()) strategy.checkPendingFills(ticker.lastPrice, new Date());
          if (currentOrderId && !position) await checkOrderStatus();
        }
      }

      await sendHeartbeat(Date.now() - cycleStart, hadPosition);
      await sleep(CHECK_INTERVAL_MS);

    } catch (err) {
      const msg = (err as Error).message;
      console.error(`Error in main loop: ${msg}`);
      await sendError(msg);
      await sleep(60_000);
    }
  }

  stopDashboard();
  await auditor.shutdown();
  const finalBal = await exchange.getBalance();
  console.log(`\nBot stopped | Final balance: ${finalBal.total.toFixed(2)} USDT`);
  await sendStopped(`Final balance: $${finalBal.total.toFixed(2)}`);
  void tradeCount; // suppress unused variable warning
  void lastPositionSize;
}

main().catch((err: unknown) => {
  console.error('Fatal:', (err as Error).message);
  process.exit(1);
});
