import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCandle } from '../src/schemas/marketData.js';
import { aggregateDailyToWeekly, NseMcpAdapter } from '../src/services/nseMcpAdapter.js';

test('normalizeCandle rejects invalid, zero, or inverted candles', () => {
  assert.equal(normalizeCandle({ date: '2026-12-01', open: 0, high: 10, low: 5, close: 8 }), null);
  assert.equal(normalizeCandle({ date: '2026-12-01', open: 10, high: 5, low: 12, close: 8 }), null);
  assert.equal(normalizeCandle({ date: 'bad', open: 10, high: 12, low: 9, close: 11 }), null);
  const valid = normalizeCandle(
    { date: '2026-12-01', open: 100, high: 105, low: 99, close: 103, volume: 12000 },
    { symbol: 'reliance' }
  );
  assert.equal(valid.symbol, 'RELIANCE');
  assert.equal(valid.close, 103);
  assert.equal(valid.volume, 12000);
});

test('aggregateDailyToWeekly marks prior weeks completed and current mid-week provisional', () => {
  const daily = [
    { symbol: 'TEST', timeframe: '1D', timestamp: '2026-12-14', open: 100, high: 105, low: 98, close: 102, volume: 1000, isCompleted: true, source: 'nse-bhavcopy' },
    { symbol: 'TEST', timeframe: '1D', timestamp: '2026-12-15', open: 102, high: 108, low: 101, close: 107, volume: 1500, isCompleted: true, source: 'nse-bhavcopy' },
    { symbol: 'TEST', timeframe: '1D', timestamp: '2026-12-18', open: 107, high: 110, low: 104, close: 109, volume: 1200, isCompleted: true, source: 'nse-bhavcopy' },
    // Current week (Mon 2026-12-21, asOf Thu 2026-12-24 -> provisional)
    { symbol: 'TEST', timeframe: '1D', timestamp: '2026-12-21', open: 109, high: 112, low: 108, close: 111, volume: 900, isCompleted: true, source: 'nse-bhavcopy' },
    { symbol: 'TEST', timeframe: '1D', timestamp: '2026-12-24', open: 111, high: 113, low: 110, close: 112, volume: 800, isCompleted: true, source: 'nse-bhavcopy' }
  ];

  const weekly = aggregateDailyToWeekly(daily, { asOfDate: '2026-12-24' });
  assert.equal(weekly.length, 2);
  assert.equal(weekly[0].isCompleted, true);
  assert.equal(weekly[0].open, 100);
  assert.equal(weekly[0].high, 110);
  assert.equal(weekly[0].low, 98);
  assert.equal(weekly[0].close, 109);
  assert.equal(weekly[0].volume, 3700);
  assert.equal(weekly[1].isCompleted, false);
});

test('NseMcpAdapter maps sanitized stock history shape cleanly', () => {
  const adapter = new NseMcpAdapter();
  const sampleRaw = {
    symbol: 'RELIANCE',
    data: [
      { symbol: 'RELIANCE', open: 1359.8, high: 1394.2, low: 1357.0, close: 1373.9, volume: 18781717, date: '2026-11-25' },
      { symbol: 'RELIANCE', open: 1371.1, high: 1401.7, low: 1361.8, close: 1396.2, volume: 20028816, date: '2026-11-26' }
    ]
  };
  const out = adapter.adaptStockHistory(sampleRaw, 'RELIANCE', { asOfDate: '2026-12-24' });
  assert.equal(out.dataStatus.available, true);
  assert.equal(out.daily.length, 2);
  assert.equal(out.weekly.length, 1);
  assert.equal(out.weekly[0].isCompleted, true);
});

test('NseMcpAdapter handles empty stock history as DATA_INSUFFICIENT', () => {
  const adapter = new NseMcpAdapter();
  const out = adapter.adaptStockHistory({ data: [] }, 'INVALID');
  assert.equal(out.dataStatus.available, false);
  assert.equal(out.dataStatus.status, 'DATA_INSUFFICIENT');
});
