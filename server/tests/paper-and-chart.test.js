import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { JsonStore } from '../src/services/storage.js';
import { buildChartIndicators } from '../src/services/indicators/chartIndicators.js';
import { aggregateDailyToMonthly } from '../src/services/nseMcpAdapter.js';
import { classifyStage, STAGES } from '../src/services/stageEngine.js';

function makeTempStore() {
  const file = path.join(os.tmpdir(), `stagescope-test-${Date.now()}-${Math.random()}.json`);
  return { file, store: new JsonStore(file) };
}

test('Paper trading BUY, SELL, P&L, and validation rules work accurately with dummy money', () => {
  const { file, store } = makeTempStore();
  try {
    const initial = store.getPaperPortfolio();
    assert.equal(initial.isPaperTrading, true);
    assert.equal(initial.cashBalance, 1000000);

    // Reject BUY exceeding virtual cash
    assert.throws(() => {
      store.executePaperOrder({ symbol: 'TCS', side: 'BUY', quantity: 1000, price: 4000 });
    });

    // Buy 10 @ 1000 = 10,000
    const buy1 = store.executePaperOrder({ symbol: 'INFY', side: 'BUY', quantity: 10, price: 1000 });
    assert.equal(buy1.portfolio.cashBalance, 990000);
    assert.equal(buy1.portfolio.positions[0].avgBuyPrice, 1000);

    // Buy 10 more @ 1200 = 12,000 -> avgBuyPrice = 1100
    const buy2 = store.executePaperOrder({ symbol: 'INFY', side: 'BUY', quantity: 10, price: 1200 });
    assert.equal(buy2.portfolio.cashBalance, 978000);
    assert.equal(buy2.portfolio.positions[0].quantity, 20);
    assert.equal(buy2.portfolio.positions[0].avgBuyPrice, 1100);

    // Reject oversell
    assert.throws(() => {
      store.executePaperOrder({ symbol: 'INFY', side: 'SELL', quantity: 25, price: 1300 });
    });

    // Sell 15 @ 1300 -> realized P&L = (1300 - 1100) * 15 = +3000
    const sell1 = store.executePaperOrder({ symbol: 'INFY', side: 'SELL', quantity: 15, price: 1300 });
    assert.equal(sell1.order.realizedPnl, 3000);
    assert.equal(sell1.portfolio.realizedPnl, 3000);
    assert.equal(sell1.portfolio.positions[0].quantity, 5);
    assert.equal(sell1.portfolio.cashBalance, 978000 + 19500);

    // Reset account
    const reset = store.resetPaperAccount(500000);
    assert.equal(reset.cashBalance, 500000);
    assert.equal(reset.positions.length, 0);
    assert.equal(reset.realizedPnl, 0);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('buildChartIndicators computes SMA, EMA, Bollinger Bands, and RSI14', () => {
  const candles = Array.from({ length: 60 }, (_, i) => ({
    timestamp: `2025-01-${String((i % 28) + 1).padStart(2, '0')}-${i}`,
    close: 100 + i * 0.5 + (i % 2 === 0 ? 1 : -1)
  }));
  const ind = buildChartIndicators(candles);
  assert.ok(ind.sma10.length > 0);
  assert.ok(ind.sma30.length > 0);
  assert.ok(ind.ema20.length > 0);
  assert.ok(ind.bbUpper.length > 0);
  assert.ok(ind.rsi14.length > 0);
  const lastRsi = ind.rsi14[ind.rsi14.length - 1].value;
  assert.ok(lastRsi >= 0 && lastRsi <= 100);
});

test('aggregateDailyToMonthly aggregates OHLCV cleanly by YYYY-MM', () => {
  const daily = [
    { symbol: 'TCS', timestamp: '2026-10-01', open: 100, high: 110, low: 95, close: 105, volume: 1000, source: 'nse-bhavcopy' },
    { symbol: 'TCS', timestamp: '2026-10-30', open: 105, high: 115, low: 102, close: 112, volume: 1500, source: 'nse-bhavcopy' },
    { symbol: 'TCS', timestamp: '2026-12-01', open: 112, high: 120, low: 110, close: 118, volume: 800, source: 'nse-bhavcopy' }
  ];
  const monthly = aggregateDailyToMonthly(daily, { asOfDate: '2026-12-24' });
  assert.equal(monthly.length, 2);
  assert.equal(monthly[0].month, '2026-10');
  assert.equal(monthly[0].isCompleted, true);
  assert.equal(monthly[0].high, 115);
  assert.equal(monthly[0].low, 95);
  assert.equal(monthly[0].volume, 2500);
  assert.equal(monthly[1].month, '2026-12');
  assert.equal(monthly[1].isCompleted, false);
});

test('Weinstein prior-trend check separates Stage 1 base from Stage 3 topping', () => {
  // Stage 1: long sideways tight base at 100 -> flat MA30, prior trend not strongly above MA30
  const baseCloses = Array.from({ length: 45 }, (_, i) => 100 + (i % 2 === 0 ? 1 : -1));
  const baseCandles = baseCloses.map((close, i) => {
    const dt = new Date(Date.UTC(2024, 0, 5 + i * 7));
    const ts = dt.toISOString().slice(0, 10);
    return { symbol: 'BASE', timeframe: '1W', timestamp: ts, weekStart: ts, open: close, high: close + 2, low: close - 2, close, volume: 1000, isCompleted: true };
  });
  const baseRes = classifyStage({ symbol: 'BASE', weeklyCandles: baseCandles });
  assert.equal(baseRes.stage, STAGES.STAGE_1_BASE);

  // Stage 3: strong rally followed by ~24 weeks of sideways topping so MA30 actually flattens after advance
  const topCloses = [
    ...Array.from({ length: 28 }, (_, i) => 100 + i * 3),
    ...Array.from({ length: 24 }, (_, i) => 184 + (i % 2 === 0 ? 4 : -4))
  ];
  const topCandles = topCloses.map((close, i) => {
    const dt = new Date(Date.UTC(2024, 0, 5 + i * 7));
    const ts = dt.toISOString().slice(0, 10);
    return { symbol: 'TOP', timeframe: '1W', timestamp: ts, weekStart: ts, open: close, high: close + 3, low: close - 3, close, volume: 1000, isCompleted: true };
  });
  const topRes = classifyStage({ symbol: 'TOP', weeklyCandles: topCandles });
  assert.equal(topRes.stage, STAGES.STAGE_3_TOPPING);
  assert.ok(topRes.evidence.some((e) => e.ruleId === 'PRIOR_TREND_CONTEXT'));
});
