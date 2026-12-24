import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSmaSeries,
  computeMa30AndSlope,
  computeBreakoutVolumeRatio,
  computeMansfieldRs
} from '../src/services/indicators/index.js';

function makeWeekly(closes, volumes = null) {
  return closes.map((close, i) => {
    const dt = new Date(Date.UTC(2024, 0, 5 + i * 7));
    const ts = dt.toISOString().slice(0, 10);
    return {
      symbol: 'SYNTH',
      timeframe: '1W',
      timestamp: ts,
      weekStart: ts,
      open: close * 0.99,
      high: close * 1.02,
      low: close * 0.98,
      close,
      volume: volumes ? volumes[i] : 1000,
      isCompleted: true
    };
  });
}

test('computeSmaSeries returns exact rolling SMA and nulls before period', () => {
  const candles = makeWeekly([10, 20, 30, 40, 50]);
  const sma = computeSmaSeries(candles, 3);
  assert.deepEqual(sma, [null, null, 20, 30, 40]);
});

test('computeMa30AndSlope returns DATA_INSUFFICIENT when fewer than 34 completed weeks', () => {
  const candles = makeWeekly(Array.from({ length: 20 }, (_, i) => 100 + i));
  const res = computeMa30AndSlope(candles);
  assert.equal(res.available, false);
  assert.equal(res.status, 'DATA_INSUFFICIENT');
});

test('computeMa30AndSlope ignores provisional incomplete candles', () => {
  const candles = makeWeekly(Array.from({ length: 34 }, (_, i) => 100 + i * 2));
  // Add a huge incomplete provisional candle that should NOT affect confirmed MA30
  candles.push({
    symbol: 'SYNTH',
    timeframe: '1W',
    timestamp: '2026-12-24',
    weekStart: '2026-12-21',
    open: 999,
    high: 999,
    low: 999,
    close: 999,
    volume: 999999,
    isCompleted: false
  });
  const res = computeMa30AndSlope(candles);
  assert.equal(res.available, true);
  assert.equal(res.slopeDirection, 'RISING');
  assert.notEqual(res.close, 999);
});

test('computeBreakoutVolumeRatio excludes breakout candle from baseline', () => {
  // 10 baseline weeks of volume 100, then breakout week of volume 250 -> ratio must be exactly 2.5
  const volumes = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 250];
  const candles = makeWeekly(Array(11).fill(100), volumes);
  const res = computeBreakoutVolumeRatio(candles, { lookbackWeeks: 10 });
  assert.equal(res.available, true);
  assert.equal(res.avgBaselineVolume, 100);
  assert.equal(res.volumeRatio, 2.5);
});

test('computeMansfieldRs computes positive RS for outperforming stock', () => {
  const bench = makeWeekly(Array(60).fill(1000));
  const stockCloses = [...Array(55).fill(100), 105, 110, 115, 120, 130];
  const stock = makeWeekly(stockCloses);
  const res = computeMansfieldRs(stock, bench, { maWeeks: 52 });
  assert.equal(res.available, true);
  assert.equal(res.isPositive, true);
  assert.ok(res.mansfieldRs > 0);
});
