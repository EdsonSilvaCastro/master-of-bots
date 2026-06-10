#!/usr/bin/env node
// ============================================================
// Unit-04 offline smoke test — exercises the full decision
// pipeline against LIVE Bybit market data with stubbed
// logging (no Supabase / Telegram writes).
//
// Usage: npm run build:tsmom && node scripts/smoke.mjs
// ============================================================

import { DEPLOYED_PARAMS, assetDecision, portfolioWeights, rebalanceDelta } from '../dist/strategy/tsmom.js';
import { getDailyCloses, getRecentFunding, getLastPrice } from '../dist/exchange/marketData.js';
import { PaperPortfolio } from '../dist/execution/paperPortfolio.js';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

// Stubs that match the TradeLogger / TelegramNotifier call surface
const tradeLogger = {
  async logOpen(t) {
    console.log(`  [tradeLogger.logOpen] ${t.direction} ${t.symbol} @ ${t.entry_price} size=$${t.size_usdt}`);
    return 'smoke-trade-id';
  },
  async logClose(id, u) {
    console.log(`  [tradeLogger.logClose] ${id} exit=${u.exit_price} pnl=${u.pnl_pct}%`);
  },
};
const telegram = { async send(msg) { console.log(`  [telegram] ${msg}`); } };

const portfolio = new PaperPortfolio(10_000, tradeLogger, telegram);

console.log('=== Unit-04 TSMOM-VT smoke test (no DB writes) ===\n');

const prices = new Map();
for (const s of SYMBOLS) prices.set(s, await getLastPrice(s));
console.log('Live prices:', Object.fromEntries(prices), '\n');

const decisions = [];
let nActive = 0;
for (const symbol of SYMBOLS) {
  const candles = await getDailyCloses(symbol, 200);
  const closes = candles.map((c) => c.close);
  const funding = await getRecentFunding(symbol, DEPLOYED_PARAMS.fundDays);
  nActive++;
  const d = assetDecision({ symbol, closes, recentFunding: funding }, DEPLOYED_PARAMS);
  decisions.push(d);
  console.log(
    `${symbol}: signal=${d.signal.toFixed(2)} rv=${(d.realizedVol * 100).toFixed(1)}% ` +
    `avgFunding=${(d.avgFunding * 100).toFixed(4)}%/8h standdown=${d.fundingStanddown} rawW=${d.rawWeight.toFixed(3)}`,
  );
}

const targets = portfolioWeights(decisions, nActive, DEPLOYED_PARAMS);
console.log('\nTarget weights:', Object.fromEntries([...targets].map(([k, v]) => [k, +v.toFixed(3)])));

console.log('\nExecuting rebalance against paper portfolio:');
for (const [symbol, target] of targets) {
  const delta = rebalanceDelta(portfolio.getWeight(symbol), target, DEPLOYED_PARAMS.deadband);
  if (delta === null) { console.log(`  ${symbol}: deadband, no order`); continue; }
  await portfolio.setWeight(symbol, target, prices.get(symbol));
}

console.log(`\nFinal: equity=$${portfolio.getEquity().toFixed(2)} openPositions=${portfolio.openPositionCount()}`);
console.log('\n✅ Smoke test complete — pipeline functional end-to-end.');
