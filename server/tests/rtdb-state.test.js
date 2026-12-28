import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STARTING_CASH,
  applyPaperOrderToPortfolioNode,
  assertValidSymbolKey,
  buildResetPaperPortfolioNode,
  normalizePaperOrdersSnapshot,
  normalizePaperPortfolioNode,
  normalizeWatchlistSnapshot,
  sanitizeSymbol
} from '../../client/src/services/rtdbState.js';

test('sanitizeSymbol and assertValidSymbolKey normalize NSE tickers and reject invalid RTDB keys', () => {
  assert.equal(sanitizeSymbol(' tcs.ns '), 'TCS');
  assert.equal(assertValidSymbolKey('M&M.NS'), 'M&M');
  assert.equal(assertValidSymbolKey('BAJAJ-AUTO'), 'BAJAJ-AUTO');
  assert.throws(() => assertValidSymbolKey(''), /required/i);
  assert.throws(() => assertValidSymbolKey('BAD/KEY'), /Invalid stock symbol/i);
  assert.throws(() => assertValidSymbolKey('BAD.KEY'), /Invalid stock symbol/i);
  assert.throws(() => assertValidSymbolKey('BAD$KEY'), /Invalid stock symbol/i);
});

test('normalizeWatchlistSnapshot sorts newest-first and ignores null/invalid entries', () => {
  const list = normalizeWatchlistSnapshot({
    INFY: { symbol: 'INFY', note: 'base', addedAt: '2026-12-01T10:00:00.000Z' },
    TCS: { symbol: 'TCS', note: 'breakout', addedAt: '2026-12-10T10:00:00.000Z' },
    INVALID: null
  });
  assert.equal(list.length, 2);
  assert.equal(list[0].symbol, 'TCS');
  assert.equal(list[0].note, 'breakout');
  assert.equal(list[1].symbol, 'INFY');
  assert.deepEqual(normalizeWatchlistSnapshot(null), []);
});

test('normalizePaperPortfolioNode handles empty, RTDB map, and legacy array positions', () => {
  const empty = normalizePaperPortfolioNode(null);
  assert.equal(empty.cashBalance, DEFAULT_STARTING_CASH);
  assert.equal(empty.startingCash, DEFAULT_STARTING_CASH);
  assert.equal(empty.realizedPnl, 0);
  assert.deepEqual(empty.positions, []);

  const fromMap = normalizePaperPortfolioNode({
    state: { startingCash: 500000, cashBalance: 450000, realizedPnl: 1200.5, updatedAt: '2026-12-10T00:00:00Z' },
    positions: {
      TCS: { symbol: 'TCS', quantity: 10, avgBuyPrice: 4000, openedAt: '2026-12-01T00:00:00Z' },
      INFY: { symbol: 'INFY', quantity: 5, avgBuyPrice: 1500, openedAt: '2026-12-02T00:00:00Z' }
    }
  });
  assert.equal(fromMap.cashBalance, 450000);
  assert.deepEqual(fromMap.positions.map((p) => p.symbol), ['INFY', 'TCS']);

  const fromArray = normalizePaperPortfolioNode({
    state: { startingCash: 100000, cashBalance: 90000, realizedPnl: 0 },
    positions: [{ symbol: 'DMART.NS', quantity: 2, avgBuyPrice: 5000 }]
  });
  assert.equal(fromArray.positions[0].symbol, 'DMART');
  assert.equal(fromArray.positions[0].quantity, 2);
});

test('applyPaperOrderToPortfolioNode handles BUY averaging, partial SELL, full SELL deletion, and validation', () => {
  const buy1 = applyPaperOrderToPortfolioNode(null, {
    symbol: 'TCS',
    side: 'BUY',
    quantity: 10,
    price: 3000,
    orderId: 'o1',
    nowIso: '2026-12-10T10:00:00.000Z'
  });
  assert.equal(buy1.nextPortfolio.cashBalance, 970000);
  assert.equal(buy1.nextPortfolioNode.positions.TCS.quantity, 10);
  assert.equal(buy1.nextPortfolioNode.positions.TCS.avgBuyPrice, 3000);
  assert.equal(buy1.order.realizedPnl, null);

  const buy2 = applyPaperOrderToPortfolioNode(buy1.nextPortfolioNode, {
    symbol: 'TCS',
    side: 'BUY',
    quantity: 10,
    price: 3200,
    orderId: 'o2',
    nowIso: '2026-12-11T10:00:00.000Z'
  });
  assert.equal(buy2.nextPortfolio.cashBalance, 938000);
  assert.equal(buy2.nextPortfolioNode.positions.TCS.quantity, 20);
  assert.equal(buy2.nextPortfolioNode.positions.TCS.avgBuyPrice, 3100);

  const sellPartial = applyPaperOrderToPortfolioNode(buy2.nextPortfolioNode, {
    symbol: 'TCS',
    side: 'SELL',
    quantity: 5,
    price: 3500,
    orderId: 'o3',
    nowIso: '2026-12-12T10:00:00.000Z'
  });
  assert.equal(sellPartial.order.realizedPnl, 2000);
  assert.equal(sellPartial.nextPortfolio.realizedPnl, 2000);
  assert.equal(sellPartial.nextPortfolio.cashBalance, 955500);
  assert.equal(sellPartial.nextPortfolioNode.positions.TCS.quantity, 15);

  const sellAll = applyPaperOrderToPortfolioNode(sellPartial.nextPortfolioNode, {
    symbol: 'TCS',
    side: 'SELL',
    quantity: 15,
    price: 3100,
    orderId: 'o4',
    nowIso: '2026-12-13T10:00:00.000Z'
  });
  assert.equal(sellAll.order.realizedPnl, 0);
  assert.equal(sellAll.nextPortfolioNode.positions, null);
  assert.equal(sellAll.nextPortfolio.positions.length, 0);
  assert.equal(sellAll.nextPortfolio.cashBalance, 1002000);

  assert.throws(
    () => applyPaperOrderToPortfolioNode(sellAll.nextPortfolioNode, { symbol: 'TCS', side: 'SELL', quantity: 1, price: 3000 }),
    /Insufficient shares/i
  );
  assert.throws(
    () => applyPaperOrderToPortfolioNode(null, { symbol: 'TCS', side: 'BUY', quantity: 1000, price: 5000 }),
    /Insufficient dummy cash/i
  );
});

test('normalizePaperOrdersSnapshot sorts newest-first and buildResetPaperPortfolioNode clears positions', () => {
  const orders = normalizePaperOrdersSnapshot({
    a: { id: 'a', symbol: 'INFY', side: 'BUY', quantity: 10, price: 1500, totalValue: 15000, executedAt: '2026-12-01T10:00:00Z' },
    b: { id: 'b', symbol: 'TCS', side: 'SELL', quantity: 5, price: 3500, totalValue: 17500, realizedPnl: 1200, executedAt: '2026-12-05T10:00:00Z' }
  });
  assert.equal(orders.length, 2);
  assert.equal(orders[0].id, 'b');
  assert.equal(orders[1].realizedPnl, null);

  const reset = buildResetPaperPortfolioNode(250000, '2026-12-20T00:00:00.000Z');
  assert.equal(reset.nextPortfolioNode.positions, null);
  assert.equal(reset.nextPortfolio.cashBalance, 250000);
  assert.equal(reset.nextPortfolio.startingCash, 250000);
  assert.equal(reset.nextPortfolio.realizedPnl, 0);
  assert.throws(() => buildResetPaperPortfolioNode(500), /at least/i);
});
