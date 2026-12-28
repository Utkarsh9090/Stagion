import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { createCapabilityUnavailable } from './schemas/marketData.js';
import { ScannerService } from './services/scannerService.js';
import { JsonStore } from './services/storage.js';
import { buildTradePlan } from './services/scoringEngine.js';
import { buildChartIndicators } from './services/indicators/chartIndicators.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Always load the single root .env file regardless of workspace cwd
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/**
 * Extract only the Firebase web-app config keys from server environment variables.
 * Prefers `FIREBASE_*` names and falls back to `VITE_FIREBASE_*` for compatibility.
 */
export function readFirebaseClientConfig(env = process.env) {
  const pick = (primary, fallback) =>
    String(env[primary] || env[fallback] || '')
      .trim()
      .replace(/^["']+|["',]+$/g, '')
      .trim();
  const config = {
    apiKey: pick('FIREBASE_API_KEY', 'VITE_FIREBASE_API_KEY'),
    authDomain: pick('FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_AUTH_DOMAIN'),
    databaseURL: pick('FIREBASE_DATABASE_URL', 'VITE_FIREBASE_DATABASE_URL'),
    projectId: pick('FIREBASE_PROJECT_ID', 'VITE_FIREBASE_PROJECT_ID'),
    storageBucket: pick('FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_STORAGE_BUCKET'),
    messagingSenderId: pick('FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_MESSAGING_SENDER_ID'),
    appId: pick('FIREBASE_APP_ID', 'VITE_FIREBASE_APP_ID'),
    measurementId: pick('FIREBASE_MEASUREMENT_ID', 'VITE_FIREBASE_MEASUREMENT_ID')
  };

  const missingFields = [];
  if (!config.apiKey) missingFields.push('FIREBASE_API_KEY / VITE_FIREBASE_API_KEY');
  if (!config.projectId) missingFields.push('FIREBASE_PROJECT_ID / VITE_FIREBASE_PROJECT_ID');
  if (!config.appId) missingFields.push('FIREBASE_APP_ID / VITE_FIREBASE_APP_ID');
  if (!config.databaseURL) missingFields.push('FIREBASE_DATABASE_URL / VITE_FIREBASE_DATABASE_URL');

  const configured = Boolean(config.apiKey && config.projectId && config.appId);
  const rtdbConfigured = Boolean(configured && config.databaseURL);

  return {
    configured,
    rtdbConfigured,
    config,
    missingFields
  };
}

export function createApp({ scanner = null, store = null, env = process.env } = {}) {
  const app = express();
  const dataStore = store || new JsonStore();
  const scannerService = scanner || new ScannerService({ store: dataStore });

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(cors());
  app.use(express.json({ limit: '50kb' }));

  const VALID_SYMBOL_RE = /^[A-Z0-9&\-^]{1,20}$/;
  function sanitizeSymbol(raw) {
    const clean = String(raw || '').trim().toUpperCase().replace(/\.NS$/, '');
    return VALID_SYMBOL_RE.test(clean) ? clean : null;
  }

  // Health & Data Capabilities
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'stagion-server',
      dataSource: 'yfinance',
      timestamp: new Date().toISOString()
    });
  });

  // Server-served Firebase web configuration loaded strictly from root .env
  app.get('/api/config/firebase', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(readFirebaseClientConfig(env));
  });

  app.get('/api/data/capabilities', async (_req, res) => {
    try {
      const caps = await scannerService.getCapabilities();
      res.json(caps);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Market overview & Sectors
  app.get('/api/market/overview', async (_req, res) => {
    try {
      const overview = await scannerService.getMarketOverview();
      res.json(overview);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.get('/api/sectors', async (_req, res) => {
    try {
      const sectors = await scannerService.getSectors();
      res.json(sectors);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // NSE Equity Universe search by symbol or company name (e.g. Dmart -> DMART)
  app.get('/api/universe/search', async (req, res) => {
    try {
      const q = String(req.query.q || '');
      const limit = Math.min(Math.max(Number(req.query.limit || 20), 1), 50);
      const data = await scannerService.searchUniverse(q, limit);
      res.json(data);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Screener
  app.get('/api/screener', async (req, res) => {
    try {
      const universe = String(req.query.universe || 'ALL_CAPS');
      const limit = Number(req.query.limit || 150);
      const refresh = req.query.refresh === 'true';
      const result = await scannerService.runScreener({ universe, limit, refresh });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Stock detail, candles, analysis
  app.get('/api/stocks/:symbol', async (req, res) => {
    try {
      const sym = sanitizeSymbol(req.params.symbol);
      if (!sym) return res.status(400).json({ error: 'Invalid stock symbol format.' });
      const analysis = await scannerService.analyzeSymbol(sym);
      res.json(analysis);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.get('/api/stocks/:symbol/candles', async (req, res) => {
    try {
      const sym = sanitizeSymbol(req.params.symbol);
      if (!sym) return res.status(400).json({ error: 'Invalid stock symbol format.' });
      const months = Math.min(Math.max(Number(req.query.months || 24), 6), 60);
      const timeframe = String(req.query.timeframe || '1W').toUpperCase();
      const hist = await scannerService.getStockHistory(sym, { timeframe, months, includeInfo: false });
      const candles = hist.candles || [];
      const indicators = buildChartIndicators(candles);
      res.json({
        symbol: hist.symbol,
        timeframe,
        candles,
        indicators,
        dataStatus: hist.dataStatus
      });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.get('/api/stocks/:symbol/analysis', async (req, res) => {
    try {
      const sym = sanitizeSymbol(req.params.symbol);
      if (!sym) return res.status(400).json({ error: 'Invalid stock symbol format.' });
      const riskAmount = req.query.riskAmount ? Number(req.query.riskAmount) : null;
      const includeChart = req.query.includeChart === 'true';
      const analysis = await scannerService.analyzeSymbol(sym, { riskAmount, includeChart });
      res.json(analysis);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Research-only Trade Plan Calculator endpoint
  app.post('/api/stocks/:symbol/trade-plan', async (req, res) => {
    try {
      const sym = sanitizeSymbol(req.params.symbol);
      if (!sym) return res.status(400).json({ error: 'Invalid stock symbol format.' });
      const riskAmount = req.body?.riskAmount ? Number(req.body.riskAmount) : null;
      const trancheSplit = req.body?.trancheSplit !== false;
      const analysis = await scannerService.analyzeSymbol(sym);
      const plan = buildTradePlan({
        classification: analysis.classification,
        userRiskAmount: riskAmount,
        tickSize: analysis.quote?.tickSize ?? null,
        trancheSplit
      });
      res.json({ symbol: analysis.symbol, plan });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Explicitly unsupported capabilities (calm CAPABILITY_UNAVAILABLE responses)
  app.get('/api/stocks/:symbol/orderbook', (req, res) => {
    res.json({
      symbol: String(req.params.symbol || '').toUpperCase(),
      ...createCapabilityUnavailable(
        'orderBook',
        'Order-book depth / L2 bids-asks are not provided by the configured official NSE MCP servers.'
      )
    });
  });

  app.get('/api/stocks/:symbol/news', (req, res) => {
    res.json({
      symbol: String(req.params.symbol || '').toUpperCase(),
      ...createCapabilityUnavailable(
        'news',
        'News headlines and corporate announcement feeds are not provided by the configured official NSE MCP servers.'
      )
    });
  });

  // Batch analysis for user-scoped Firestore watchlists
  app.post('/api/analysis/batch', async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols : [];
      const refresh = req.body?.refresh === true;
      const result = await scannerService.analyzeSymbolsList(symbols, { refresh });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Batch delayed quotes for paper trading portfolios & live watchlist (1 upstream call instead of N)
  app.post('/api/quotes/batch', async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols : [];
      const refresh = Boolean(req.body?.refresh);
      const quotes = await scannerService.getBatchQuotes(symbols, { refresh });
      res.json({ quotes, fetchedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Live/delayed quote lookup for user-scoped Firestore paper trading
  app.get('/api/stocks/:symbol/quote', async (req, res) => {
    try {
      const clean = sanitizeSymbol(req.params.symbol);
      if (!clean) return res.status(400).json({ error: 'Invalid stock symbol format.' });
      let price = null;
      let sourceTimestamp = null;
      try {
        const q = await scannerService.getStockQuote(clean);
        price = q?.quote?.ltp ?? null;
        sourceTimestamp = q?.dataStatus?.sourceTimestamp ?? null;
      } catch {
        // fallback below
      }
      if (price === null) {
        const h = await scannerService.getStockHistory(clean, { timeframe: '1D', months: 6 });
        const last = h.candles?.[h.candles.length - 1];
        price = last?.close ?? null;
        sourceTimestamp = last?.timestamp ?? null;
      }
      res.json({ symbol: clean, price, sourceTimestamp });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Watchlists (legacy server routes preserved)
  app.get('/api/watchlists', (_req, res) => {
    res.json({ items: dataStore.getWatchlists() });
  });

  app.get('/api/watchlists/analysis', async (_req, res) => {
    try {
      const items = dataStore.getWatchlists();
      const symbols = items.map((w) => w.symbol);
      const result = await scannerService.analyzeSymbolsList(symbols);
      res.json({
        items,
        ...result
      });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.post('/api/watchlists', (req, res) => {
    try {
      const item = dataStore.addToWatchlist({
        symbol: req.body?.symbol,
        note: req.body?.note || ''
      });
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/watchlists/:symbol', (req, res) => {
    const removed = dataStore.removeFromWatchlist(req.params.symbol);
    res.json({ removed });
  });

  // Trade Plan Journal (research-only)
  app.get('/api/trade-plans', (_req, res) => {
    res.json({ items: dataStore.getTradePlans() });
  });

  app.post('/api/trade-plans', (req, res) => {
    const { symbol, triggerLevel, stopReference, riskPerShare, userRiskAmount, totalShares, notes } = req.body || {};
    if (!symbol) return res.status(400).json({ error: 'symbol is required' });
    const record = dataStore.saveTradePlan({
      symbol: String(symbol).toUpperCase(),
      triggerLevel: triggerLevel ?? null,
      stopReference: stopReference ?? null,
      riskPerShare: riskPerShare ?? null,
      userRiskAmount: userRiskAmount ?? null,
      totalShares: totalShares ?? null,
      notes: String(notes || '').slice(0, 1000)
    });
    res.status(201).json(record);
  });

  app.delete('/api/trade-plans/:id', (req, res) => {
    const removed = dataStore.deleteTradePlan(req.params.id);
    res.json({ removed });
  });

  // In-app Alerts
  app.get('/api/alerts', (_req, res) => {
    res.json({ items: dataStore.getAlerts() });
  });

  app.patch('/api/alerts/:id/read', (req, res) => {
    const updated = dataStore.markAlertRead(req.params.id);
    if (!updated) return res.status(404).json({ error: 'Alert not found' });
    res.json(updated);
  });

  // Paper Trading Simulator (DUMMY MONEY ONLY — zero broker execution)
  app.get('/api/paper/portfolio', async (_req, res) => {
    try {
      const portfolio = dataStore.getPaperPortfolio();
      let totalInvested = 0;
      let totalMarketValue = 0;

      const symbols = portfolio.positions.map((pos) => pos.symbol);
      let quotesMap = {};
      if (symbols.length > 0 && typeof scannerService.getBatchQuotes === 'function') {
        try {
          quotesMap = await scannerService.getBatchQuotes(symbols);
        } catch {
          quotesMap = {};
        }
      }

      const enrichedPositions = portfolio.positions.map((pos) => {
        const q = quotesMap[pos.symbol];
        const currentPrice = q?.price ?? null;
        const priceTimestamp = q?.sourceTimestamp ?? null;

        const investedValue = Number((pos.quantity * pos.avgBuyPrice).toFixed(2));
        totalInvested += investedValue;
        const marketValue = currentPrice !== null ? Number((pos.quantity * currentPrice).toFixed(2)) : null;
        if (marketValue !== null) totalMarketValue += marketValue;
        const unrealizedPnl = marketValue !== null ? Number((marketValue - investedValue).toFixed(2)) : null;
        const unrealizedPnlPct = unrealizedPnl !== null && investedValue > 0
          ? Number(((unrealizedPnl / investedValue) * 100).toFixed(2))
          : null;

        return {
          ...pos,
          currentPrice,
          priceTimestamp,
          investedValue,
          marketValue,
          unrealizedPnl,
          unrealizedPnlPct
        };
      });

      res.json({
        ...portfolio,
        positions: enrichedPositions,
        totalInvested: Number(totalInvested.toFixed(2)),
        totalMarketValue: Number(totalMarketValue.toFixed(2)),
        totalEquity: Number((portfolio.cashBalance + totalMarketValue).toFixed(2)),
        totalUnrealizedPnl: Number((totalMarketValue - totalInvested).toFixed(2))
      });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  app.post('/api/paper/orders', async (req, res) => {
    try {
      const { symbol, side, quantity, note = '' } = req.body || {};
      const cleanSymbol = String(symbol || '').trim().toUpperCase();
      if (!cleanSymbol) return res.status(400).json({ error: 'Symbol is required.' });

      // Always fetch actual delayed quote (or latest close) from official NSE MCP
      let price = null;
      try {
        const q = await scannerService.getStockQuote(cleanSymbol);
        price = q?.quote?.ltp ?? null;
      } catch {
        // fallback below
      }
      if (price === null) {
        const h = await scannerService.getStockHistory(cleanSymbol, { timeframe: '1D', months: 6 });
        const last = h.candles?.[h.candles.length - 1];
        price = last?.close ?? null;
      }
      if (price === null) {
        return res.status(502).json({ error: `Unable to fetch price for ${cleanSymbol} from yfinance.` });
      }

      const result = dataStore.executePaperOrder({
        symbol: cleanSymbol,
        side,
        quantity,
        price,
        note
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/paper/reset', (req, res) => {
    try {
      const startingCash = req.body?.startingCash ?? 1000000;
      const portfolio = dataStore.resetPaperAccount(startingCash);
      res.json(portfolio);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.locals.scannerService = scannerService;
  return app;
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('src/index.js');
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const app = createApp();
  app.listen(port, () => {
    console.log(`Stagion server listening on http://localhost:${port}`);
    // Start persistent yfinance worker & pre-warm NIFTY 50 benchmark in background
    app.locals.scannerService?.warmup?.();
  });
}
