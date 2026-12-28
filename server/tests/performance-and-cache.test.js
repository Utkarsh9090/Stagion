import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { TtlCache } from '../src/services/cache.js';
import { JsonStore } from '../src/services/storage.js';
import { ScannerService } from '../src/services/scannerService.js';
import { createApp } from '../src/index.js';

function makeWeeklyCandles(symbol, count = 45, startPrice = 100, step = 1) {
  return Array.from({ length: count }, (_, i) => {
    const dt = new Date(Date.UTC(2024, 0, 5 + i * 7));
    const ts = dt.toISOString().slice(0, 10);
    const close = Number((startPrice + i * step).toFixed(2));
    return {
      symbol,
      timeframe: '1W',
      timestamp: ts,
      weekStart: ts,
      open: close,
      high: close + 2,
      low: close - 2,
      close,
      volume: 10000 + i * 100,
      isCompleted: true,
      source: 'yfinance'
    };
  });
}

function makeTempStore() {
  const file = path.join(os.tmpdir(), `stagescope-perf-${Date.now()}-${Math.random()}.json`);
  return { file, store: new JsonStore(file) };
}

test('TtlCache.getOrCompute deduplicates concurrent calls and does not cache rejections', async () => {
  const cache = new TtlCache();
  let calls = 0;

  const factory = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return { value: 42 };
  };

  const [a, b, c] = await Promise.all([
    cache.getOrCompute('k1', 1000, factory),
    cache.getOrCompute('k1', 1000, factory),
    cache.getOrCompute('k1', 1000, factory)
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(a, { value: 42 });
  assert.deepEqual(b, { value: 42 });
  assert.deepEqual(c, { value: 42 });

  // Rejection must not be cached
  let errCalls = 0;
  const failFactory = async () => {
    errCalls += 1;
    if (errCalls === 1) throw new Error('boom');
    return 'recovered';
  };
  await assert.rejects(() => cache.getOrCompute('k2', 1000, failFactory), /boom/);
  const recovered = await cache.getOrCompute('k2', 1000, failFactory);
  assert.equal(recovered, 'recovered');
  assert.equal(errCalls, 2);
});

test('JsonStore.recordStageSnapshotsBatch writes to disk only once and records stage-change alerts', () => {
  const { file, store } = makeTempStore();
  try {
    let saveCalls = 0;
    const origSave = store._save.bind(store);
    store._save = () => {
      saveCalls += 1;
      origSave();
    };

    // Initial snapshot batch
    store.recordStageSnapshotsBatch([
      { symbol: 'TCS', stage: 'STAGE_1_BASE', score: 45, asOfTimestamp: '2026-12-11' },
      { symbol: 'INFY', stage: 'STAGE_2_ADVANCING', score: 75, asOfTimestamp: '2026-12-11' }
    ]);
    assert.equal(saveCalls, 1);

    // Next week with a stage change -> still 1 single disk write including alert
    const alerts = store.recordStageSnapshotsBatch([
      { symbol: 'TCS', stage: 'STAGE_2_ADVANCING', score: 80, asOfTimestamp: '2026-12-18' },
      { symbol: 'INFY', stage: 'STAGE_2_ADVANCING', score: 76, asOfTimestamp: '2026-12-18' }
    ]);
    assert.equal(saveCalls, 2);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].symbol, 'TCS');
    assert.equal(store.getAlerts().length, 1);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('ScannerService deduplicates benchmark and reuses screener candle cache for detail & watchlist', async () => {
  const { file, store } = makeTempStore();
  const counts = { history: 0, info: 0, batchHistory: [], batchQuotes: [] };

  const mockClient = {
    async getHistory(sym) {
      counts.history += 1;
      await new Promise((r) => setTimeout(r, 10));
      return {
        symbol: sym,
        candles: makeWeeklyCandles(sym, 45, sym === '^NSEI' ? 22000 : 500, 10),
        fetchedAt: new Date().toISOString()
      };
    },
    async getInfo(sym) {
      counts.info += 1;
      return {
        symbol: sym,
        meta: {
          symbol: sym,
          name: `${sym} Limited`,
          sector: 'Technology',
          marketCapCr: 150000,
          capTier: 'LARGE_CAP',
          ltp: 940,
          prevClose: 930,
          change: 10,
          percentChange: 1.08
        }
      };
    },
    async getBatchHistory(symbols) {
      counts.batchHistory.push([...symbols]);
      const data = {};
      for (const s of symbols) {
        data[s] = makeWeeklyCandles(s, 45, 500, 5);
      }
      return { timeframe: '1W', data, fetchedAt: new Date().toISOString() };
    },
    async getBatchQuotes(symbols) {
      counts.batchQuotes.push([...symbols]);
      const quotes = {};
      for (const s of symbols) {
        quotes[s] = { price: 1234.5, prevClose: 1200, change: 34.5, percentChange: 2.88, sourceTimestamp: '2026-12-24' };
      }
      return { quotes, fetchedAt: new Date().toISOString() };
    },
    async search() {
      return { results: [] };
    }
  };

  try {
    const scanner = new ScannerService({ client: mockClient, store });

    // Fire capabilities, market overview, and screener concurrently (same as dashboard boot)
    const [caps, ov, scr] = await Promise.all([
      scanner.getCapabilities(),
      scanner.getMarketOverview(),
      scanner.runScreener({ universe: 'LARGE_CAP', limit: 3 })
    ]);

    assert.equal(caps.sources[0].healthy, true);
    assert.ok(ov.benchmark.close > 0);
    assert.equal(scr.totalScanned, 3);
    // Benchmark ^NSEI should be fetched ONLY ONCE across all 3 concurrent calls!
    assert.equal(counts.history, 1);
    assert.equal(counts.batchHistory.length, 1);

    const firstSym = scr.rows[0].symbol;

    // Opening stock detail with includeChart should reuse cached candles (0 extra history calls!)
    const detail = await scanner.analyzeSymbol(firstSym, { includeChart: true });
    assert.equal(counts.history, 1);
    assert.equal(counts.info, 1);
    assert.equal(detail.symbol, firstSym);
    assert.equal(detail.quote.sector, 'Technology');
    assert.ok(detail.chart.candles.length === 45);
    assert.ok(Array.isArray(detail.chart.indicators.sma30));

    // Watchlist batch containing 2 cached symbols + 1 new symbol -> ONLY fetch the 1 missing symbol!
    const wl = await scanner.analyzeSymbolsList([scr.rows[0].symbol, scr.rows[1].symbol, 'CUSTOMNEW']);
    assert.equal(wl.totalScanned, 3);
    assert.equal(counts.batchHistory.length, 2);
    assert.deepEqual(counts.batchHistory[1], ['CUSTOMNEW']);

    // Batch quotes: first call fetches all, second call hits cache for all
    const q1 = await scanner.getBatchQuotes(['TCS', 'INFY']);
    assert.equal(q1.TCS.price, 1234.5);
    assert.equal(counts.batchQuotes.length, 1);
    const q2 = await scanner.getBatchQuotes(['TCS', 'INFY']);
    assert.equal(q2.INFY.price, 1234.5);
    assert.equal(counts.batchQuotes.length, 1);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('API endpoints support includeChart=true and POST /api/quotes/batch', async () => {
  const { file, store } = makeTempStore();
  const mockClient = {
    async getHistory(sym) {
      return {
        symbol: sym,
        candles: makeWeeklyCandles(sym, 45, 200, 3),
        fetchedAt: new Date().toISOString()
      };
    },
    async getInfo(sym) {
      return { symbol: sym, meta: { symbol: sym, name: sym, sector: 'Energy', ltp: 332 } };
    },
    async getBatchQuotes(symbols) {
      const quotes = {};
      for (const s of symbols) {
        quotes[s] = { price: 999.9, prevClose: 990, change: 9.9, percentChange: 1, sourceTimestamp: '2026-12-24' };
      }
      return { quotes, fetchedAt: new Date().toISOString() };
    },
    async getBatchHistory() {
      return { timeframe: '1W', data: {} };
    },
    async search() {
      return { results: [] };
    }
  };

  const scanner = new ScannerService({ client: mockClient, store });
  const app = createApp({ scanner, store });
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const res1 = await fetch(`${base}/api/stocks/RELIANCE/analysis?includeChart=true`);
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.symbol, 'RELIANCE');
    assert.ok(body1.chart);
    assert.equal(body1.chart.timeframe, '1W');
    assert.equal(body1.chart.candles.length, 45);
    assert.ok(body1.chart.indicators.sma30.length > 0);

    const res2 = await fetch(`${base}/api/quotes/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbols: ['RELIANCE', 'TCS'] })
    });
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.quotes.RELIANCE.price, 999.9);
    assert.equal(body2.quotes.TCS.price, 999.9);
  } finally {
    server.close();
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('ScannerService chunks large batch_history calls and caches completed chunks on partial failure', async () => {
  const { file, store } = makeTempStore();
  const calls = [];
  let failOnCall = 3;

  const mockClient = {
    async getHistory(sym) {
      return {
        symbol: sym,
        candles: makeWeeklyCandles(sym, 45, 22000, 10),
        fetchedAt: new Date().toISOString()
      };
    },
    async getBatchHistory(symbols) {
      calls.push([...symbols]);
      if (calls.length === failOnCall) {
        throw new Error('transient timeout on chunk 3');
      }
      const data = {};
      for (const s of symbols) {
        data[s] = makeWeeklyCandles(s, 45, 500, 5);
      }
      return { timeframe: '1W', data, fetchedAt: new Date().toISOString() };
    }
  };

  try {
    const scanner = new ScannerService({ client: mockClient, store });
    await assert.rejects(
      () => scanner.runScreener({ universe: 'ALL_CAPS', limit: 65 }),
      /transient timeout on chunk 3/
    );
    assert.deepEqual(calls.map((c) => c.length), [30, 30, 5]);

    // Retry: first 60 symbols should be served from cache, only the failed 5 should be re-fetched
    failOnCall = -1;
    const result = await scanner.runScreener({ universe: 'ALL_CAPS', limit: 65 });
    assert.equal(result.totalScanned, 65);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].length, 5);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});
