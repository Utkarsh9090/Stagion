import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLivePortfolioMetrics,
  resolveStockQuote
} from '../../client/src/services/portfolioMath.js';

test('resolveStockQuote prefers live quote over screener weeklyClose and computes real day change', () => {
  const scr = new Map([
    ['TCS', { symbol: 'TCS', weeklyClose: 3800, asOfTimestamp: '2026-12-25' }],
    ['INFY', { symbol: 'INFY', weeklyClose: 1500, asOfTimestamp: '2026-12-25' }]
  ]);

  const quotes = {
    TCS: { price: 3900, prevClose: 3850, change: 50, percentChange: 1.3, sourceTimestamp: '2026-12-28T10:00:00Z' }
  };

  const tcs = resolveStockQuote('TCS', quotes, scr);
  assert.equal(tcs.price, 3900);
  assert.equal(tcs.priceSource, 'quote');
  assert.equal(tcs.dayChangePerShare, 50);
  assert.equal(tcs.dayChangePct, 1.3);

  const infy = resolveStockQuote('INFY', quotes, scr);
  assert.equal(infy.price, 1500);
  assert.equal(infy.priceSource, 'screener');
  assert.equal(infy.dayChangePerShare, null);
  assert.equal(infy.dayChangePct, null);
});

test('computeLivePortfolioMetrics uses buy price (not prevClose) for shares bought today', () => {
  const paperState = {
    startingCash: 1000000,
    cashBalance: 812018.5,
    realizedPnl: 0,
    positions: [
      { symbol: 'DATAPATTNS', quantity: 10, avgBuyPrice: 5192.0, openedAt: '2026-12-28T10:15:00' },
      { symbol: 'ENGINERSIN', quantity: 10, avgBuyPrice: 341.15, openedAt: '2026-12-28T10:16:00' },
      { symbol: 'FINEORG', quantity: 10, avgBuyPrice: 7620.0, openedAt: '2026-12-28T10:17:00' },
      { symbol: 'HAL', quantity: 10, avgBuyPrice: 5645.0, openedAt: '2026-12-28T10:18:00' }
    ]
  };

  // Even though all 4 stocks rallied heavily from yesterday's close before being bought today,
  // Day's P&L must ONLY count gain/loss AFTER today's purchase fill price!
  const quotesBySymbol = {
    DATAPATTNS: { price: 5192.0, prevClose: 5050.0 },
    ENGINERSIN: { price: 341.15, prevClose: 330.0 },
    FINEORG: { price: 7624.5, prevClose: 7500.0 },
    HAL: { price: 5645.0, prevClose: 5630.75 }
  };

  const m = computeLivePortfolioMetrics({
    paperState,
    paperOrders: [],
    quotesBySymbol,
    todayDateKey: '2026-12-28'
  });

  assert.equal(m.totalInvested, 187981.5);
  assert.equal(m.totalMarketValue, 188026.5);
  assert.equal(m.totalUnrealizedPnl, 45);
  assert.equal(m.totalDayPnl, 45);
  assert.equal(m.positions[2].dayPnl, 45);
  assert.equal(m.positions[0].dayPnl, 0);
});

test('computeLivePortfolioMetrics splits Day P&L accurately between carry-forward and today buys', () => {
  const paperState = {
    startingCash: 1000000,
    cashBalance: 900000,
    realizedPnl: 0,
    positions: [
      { symbol: 'TCS', quantity: 20, avgBuyPrice: 3700, openedAt: '2026-12-20T10:00:00' }
    ]
  };

  const paperOrders = [
    { symbol: 'TCS', side: 'BUY', quantity: 10, price: 3500, executedAt: '2026-12-20T10:00:00' },
    { symbol: 'TCS', side: 'BUY', quantity: 10, price: 3900, executedAt: '2026-12-28T11:00:00' }
  ];

  // prevClose = 3800, LTP = 3950
  // 10 carry-forward shares: 10 * (3950 - 3800) = +1500
  // 10 bought-today shares:  10 * (3950 - 3900) = +500
  // Total Day's P&L = +2000
  const m = computeLivePortfolioMetrics({
    paperState,
    paperOrders,
    quotesBySymbol: { TCS: { price: 3950, prevClose: 3800 } },
    todayDateKey: '2026-12-28'
  });

  assert.equal(m.totalDayPnl, 2000);
  assert.equal(m.positions[0].carryForwardQty, 10);
  assert.equal(m.positions[0].boughtTodayQty, 10);
  assert.equal(m.totalUnrealizedPnl, 5000); // 20 * (3950 - 3700)
});

test('computeLivePortfolioMetrics handles carry-forward positions and missing prevClose cleanly', () => {
  const paperState = {
    startingCash: 1000000,
    cashBalance: 900000,
    realizedPnl: 2500,
    positions: [
      { symbol: 'TCS', quantity: 10, avgBuyPrice: 3500, openedAt: '2026-12-20T10:00:00' },
      { symbol: 'INFY', quantity: 20, avgBuyPrice: 1500, openedAt: '2026-12-21T10:00:00' }
    ]
  };

  const scr = new Map([
    ['TCS', { symbol: 'TCS', weeklyClose: 3600 }],
    ['INFY', { symbol: 'INFY', weeklyClose: 1550 }]
  ]);

  // Screener fallback without prevClose -> Day P&L must be null (never fabricated)
  const m1 = computeLivePortfolioMetrics({
    paperState,
    quotesBySymbol: {},
    screenerRowsBySymbol: scr,
    todayDateKey: '2026-12-28'
  });
  assert.equal(m1.totalDayPnl, null);
  assert.equal(m1.totalUnrealizedPnl, 2000);

  // Live quotes with prevClose on carry-forward shares
  const m2 = computeLivePortfolioMetrics({
    paperState,
    quotesBySymbol: {
      TCS: { price: 3700, prevClose: 3600 },
      INFY: { price: 1450, prevClose: 1500 }
    },
    screenerRowsBySymbol: scr,
    todayDateKey: '2026-12-28'
  });
  // Day P&L: TCS 10*(+100)=+1000, INFY 20*(-50)=-1000 => 0
  assert.equal(m2.totalDayPnl, 0);
  assert.equal(m2.totalUnrealizedPnl, 1000);
});
