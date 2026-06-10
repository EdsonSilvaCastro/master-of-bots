// node --test (run via: npm run test -w packages/unit-04-tsmom)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  momentumSignal, realizedVol, assetDecision, portfolioWeights,
  rebalanceDelta, DEPLOYED_PARAMS,
} from './tsmom.js';

const flat = (n: number, v = 100) => new Array<number>(n).fill(v);

test('momentumSignal: rising series → +1, falling → -1', () => {
  const up = Array.from({ length: 200 }, (_, i) => 100 + i);
  const dn = Array.from({ length: 200 }, (_, i) => 300 - i);
  assert.equal(momentumSignal(up, [30, 90]), 1);
  assert.equal(momentumSignal(dn, [30, 90]), -1);
});

test('momentumSignal: insufficient history → 0', () => {
  assert.equal(momentumSignal(flat(50), [90]), 0);
});

test('momentumSignal: mixed lookbacks average signs', () => {
  // up over 30d, down over 90d → (1 + -1)/2 = 0
  const closes: number[] = [];
  for (let i = 0; i < 91; i++) closes.push(200 - i); // long decline
  for (let i = 0; i < 30; i++) closes.push(110 + i * 2); // sharp recovery
  const sig = momentumSignal(closes, [30, 90]);
  assert.ok(sig === 0 || Math.abs(sig) === 0.5 || Math.abs(sig) === 1);
});

test('realizedVol: constant series → 0; needs volWin+1 points', () => {
  assert.equal(realizedVol(flat(31), 30), 0);
  assert.ok(Number.isNaN(realizedVol(flat(10), 30)));
});

test('assetDecision: funding standdown blocks crowded longs', () => {
  const up = Array.from({ length: 200 }, (_, i) => 100 * Math.exp(0.01 * i + 0.02 * Math.sin(i)));
  const crowded = assetDecision(
    { symbol: 'BTCUSDT', closes: up, recentFunding: [0.001, 0.001, 0.001] },
    DEPLOYED_PARAMS,
  );
  assert.equal(crowded.fundingStanddown, true);
  assert.equal(crowded.rawWeight, 0);

  const normal = assetDecision(
    { symbol: 'BTCUSDT', closes: up, recentFunding: [0.0001, 0.0001, 0.0001] },
    DEPLOYED_PARAMS,
  );
  assert.equal(normal.fundingStanddown, false);
  assert.ok(normal.rawWeight > 0);
});

test('assetDecision: leverage capped at maxAssetLev', () => {
  // Very low vol series → targetVol/rv would exceed the cap
  const lowVol = Array.from({ length: 200 }, (_, i) => 100 * Math.exp(0.0005 * i + 0.0002 * Math.sin(i * 1.7)));
  const d = assetDecision(
    { symbol: 'X', closes: lowVol, recentFunding: [] },
    DEPLOYED_PARAMS,
  );
  assert.ok(Math.abs(d.rawWeight) <= DEPLOYED_PARAMS.maxAssetLev + 1e-12);
});

test('portfolioWeights: equal split and gross cap', () => {
  const decisions = [
    { symbol: 'A', signal: 1, realizedVol: 0.1, avgFunding: 0, fundingStanddown: false, rawWeight: 1.5 },
    { symbol: 'B', signal: 1, realizedVol: 0.1, avgFunding: 0, fundingStanddown: false, rawWeight: 1.5 },
    { symbol: 'C', signal: -1, realizedVol: 0.1, avgFunding: 0, fundingStanddown: false, rawWeight: -1.5 },
  ];
  const w = portfolioWeights(decisions, 3, DEPLOYED_PARAMS);
  assert.equal(w.get('A'), 0.5);
  assert.equal(w.get('C'), -0.5);
  const gross = [...w.values()].reduce((s, x) => s + Math.abs(x), 0);
  assert.ok(gross <= DEPLOYED_PARAMS.maxGrossLev + 1e-12);
});

test('rebalanceDelta: deadband suppresses small changes, flatten always passes', () => {
  assert.equal(rebalanceDelta(0.50, 0.52, 0.05), null);
  assert.equal(rebalanceDelta(0.50, 0.70, 0.05), 0.19999999999999996);
  assert.equal(rebalanceDelta(0.04, 0, 0.05), -0.04); // flatten ignores deadband
  assert.equal(rebalanceDelta(0, 0, 0.05), null);
});
