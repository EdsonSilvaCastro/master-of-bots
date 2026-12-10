// node --test (run via: npm run test -w packages/unit-04-tsmom)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TradeLogger, TelegramNotifier } from '@nerv/shared';
import { PaperPortfolio } from './paperPortfolio.js';

const logger = { logOpen: async () => 'trade-id', logClose: async () => {} } as unknown as TradeLogger;
const telegram = { send: async () => {} } as unknown as TelegramNotifier;

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 10, 0, 20);

function shortBtc(): PaperPortfolio {
  const p = new PaperPortfolio(10_000, logger, telegram);
  p.restoreState(10_000, [{ symbol: 'BTCUSDT', weight: -0.2, entryPrice: 50_000, tradeId: 't', openedAt: '' }]);
  return p;
}

test('accrueFunding: first call only sets the cursor (no backfill)', () => {
  const p = shortBtc();
  p.accrueFunding('BTCUSDT', [{ ts: T0 - 8 * H, rate: 0.01 }], T0);
  assert.equal(p.getEquity(), 10_000);
  assert.equal(p.getFundingCursor().BTCUSDT, T0);
});

test('accrueFunding: short receives positive funding, longs pay (backtest sign)', () => {
  const p = shortBtc();
  p.accrueFunding('BTCUSDT', [], T0);
  p.accrueFunding('BTCUSDT', [{ ts: T0 + 8 * H, rate: 0.0001 }], T0 + 9 * H);
  // equity *= 1 - w * rate = 1 - (-0.2)(0.0001)
  assert.ok(Math.abs(p.getEquity() - 10_000 * 1.00002) < 1e-9);
  assert.ok(Math.abs(p.getFundingPnl() - 0.2) < 1e-9);
});

test('accrueFunding: each settlement is applied once, future ones are skipped', () => {
  const p = shortBtc();
  p.accrueFunding('BTCUSDT', [], T0);
  const s = [{ ts: T0 + 8 * H, rate: -0.001 }, { ts: T0 + 16 * H, rate: -0.001 }];
  p.accrueFunding('BTCUSDT', s, T0 + 9 * H);   // only the first is due
  const afterFirst = p.getEquity();
  p.accrueFunding('BTCUSDT', s, T0 + 10 * H);  // nothing new
  assert.equal(p.getEquity(), afterFirst);
  p.accrueFunding('BTCUSDT', s, T0 + 17 * H);  // second one now
  assert.ok(Math.abs(p.getEquity() - 10_000 * 0.9998 * 0.9998) < 1e-9);
  assert.equal(p.getFundingCursor().BTCUSDT, T0 + 16 * H);
});

test('accrueFunding: restored cursor prevents double-charging after a restart', () => {
  const p = shortBtc();
  p.restoreFunding({ BTCUSDT: T0 + 8 * H }, 1.5);
  p.accrueFunding('BTCUSDT', [{ ts: T0 + 8 * H, rate: 0.01 }], T0 + 9 * H);
  assert.equal(p.getEquity(), 10_000);
  assert.equal(p.getFundingPnl(), 1.5);
});

test('accrueFunding: flat symbol advances the cursor without touching equity', () => {
  const p = new PaperPortfolio(10_000, logger, telegram);
  p.accrueFunding('ETHUSDT', [], T0);
  p.accrueFunding('ETHUSDT', [{ ts: T0 + 8 * H, rate: 0.01 }], T0 + 9 * H);
  assert.equal(p.getEquity(), 10_000);
  assert.equal(p.getFundingCursor().ETHUSDT, T0 + 8 * H);
});

test('getWeights: reflects resizes, which unified_trades does not record', async () => {
  const p = shortBtc();
  await p.setWeight('BTCUSDT', -0.17, 47_000);
  assert.deepEqual(p.getWeights(), { BTCUSDT: -0.17 });
});
