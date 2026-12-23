import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KillSwitch } from './killSwitch.js';

const at = (iso: string): number => Date.parse(iso);
const D1 = at('2027-01-10T14:20:00Z');
const MIDNIGHT = at('2027-01-11T00:00:00Z');

test('triggers at the limit, not before', () => {
  const ks = new KillSwitch(0.15, 10000);
  assert.equal(ks.update(8501, D1), 'OK');
  assert.equal(ks.update(8500, D1), 'TRIGGERED');
  assert.equal(ks.getCount(), 1);
});

test('halts until the next UTC daily close, then resumes with a fresh peak', () => {
  const ks = new KillSwitch(0.15, 10000);
  ks.update(8400, D1);
  assert.equal(ks.getState().kill_halt_until, MIDNIGHT);
  assert.equal(ks.update(8400, MIDNIGHT - 1), 'HALTED');
  assert.equal(ks.update(8400, MIDNIGHT), 'RESUMED');
  assert.equal(ks.getPeak(), 8400);
  assert.equal(ks.update(8400, MIDNIGHT + 1), 'OK');
});

test('stays armed after resuming', () => {
  const ks = new KillSwitch(0.15, 10000);
  ks.update(8400, D1);
  ks.update(8400, MIDNIGHT);
  assert.equal(ks.update(8400 * 0.85 + 1, MIDNIGHT + 1), 'OK');
  assert.equal(ks.update(8400 * 0.85 - 1, MIDNIGHT + 2), 'TRIGGERED');
  assert.equal(ks.getCount(), 2);
});

test('a trigger exactly at 00:00 halts for the whole day', () => {
  const ks = new KillSwitch(0.15, 10000);
  ks.update(8000, MIDNIGHT);
  assert.equal(ks.getState().kill_halt_until, MIDNIGHT + 86_400_000);
});

test('MaxDD is measured from the all-time peak across triggers', () => {
  const ks = new KillSwitch(0.15, 10000);
  ks.update(8400, D1);
  ks.update(8400, MIDNIGHT);
  ks.update(7500, MIDNIGHT + 1);
  assert.equal(+ks.getMaxDD().toFixed(4), 0.25);
});

test('a restart mid-halt keeps the halt, the count and the all-time peak', () => {
  const a = new KillSwitch(0.15, 10000);
  a.update(12000, D1 - 1);
  a.update(10000, D1);
  const b = new KillSwitch(0.15, 10000);
  b.restore(JSON.parse(JSON.stringify(a.getState())), 10000);
  assert.equal(b.update(10000, D1 + 1), 'HALTED');
  assert.equal(b.update(10000, MIDNIGHT), 'RESUMED');
  assert.equal(b.getCount(), 1);
  assert.equal(b.getState().all_time_peak, 12000);
});

test('restores heartbeats written before the new fields existed', () => {
  const ks = new KillSwitch(0.15, 10000);
  ks.restore({ peak_equity: 12796.23, max_dd: 0.109 }, 11604.24);
  assert.deepEqual(ks.getState(), {
    peak_equity: 12796.23, all_time_peak: 12796.23, max_dd: 0.109, kill_count: 0, kill_halt_until: null,
  });
  assert.equal(ks.update(11604.24, D1), 'OK');
});
