const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

// Deduplicate concurrent identical GET requests (e.g. React StrictMode double mounts)
const inFlightGets = new Map();
// Short-lived client cache for static / slow-changing responses
const responseCache = new Map();

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value, ttlMs) {
  if (ttlMs > 0) {
    responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
  return value;
}

export function clearApiCache(prefix = '') {
  if (!prefix) {
    responseCache.clear();
    return;
  }
  for (const k of responseCache.keys()) {
    if (k.startsWith(prefix)) responseCache.delete(k);
  }
}

async function request(path, options = {}, { ttlMs = 0, force = false } = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const isGet = method === 'GET';
  const cacheKey = `${method}:${path}`;

  if (isGet && !force && ttlMs > 0) {
    const cached = getCached(cacheKey);
    if (cached !== null) return cached;
  }

  if (isGet && !force && inFlightGets.has(cacheKey)) {
    return inFlightGets.get(cacheKey);
  }

  const p = fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (isGet && ttlMs > 0) {
        setCached(cacheKey, data, ttlMs);
      }
      return data;
    })
    .finally(() => {
      if (isGet) inFlightGets.delete(cacheKey);
    });

  if (isGet) inFlightGets.set(cacheKey, p);
  return p;
}

const TTL_STATIC = 30 * 60 * 1000; // 30 min (capability unavailable responses)
const TTL_CAPS = 5 * 60 * 1000;    // 5 min
const TTL_OVERVIEW = 2 * 60 * 1000; // 2 min
const TTL_CANDLES = 2 * 60 * 1000; // 2 min

export const api = {
  getHealth: () => request('/api/health'),
  getCapabilities: ({ force = false } = {}) =>
    request('/api/data/capabilities', {}, { ttlMs: TTL_CAPS, force }),
  getMarketOverview: ({ force = false } = {}) =>
    request('/api/market/overview', {}, { ttlMs: TTL_OVERVIEW, force }),
  getSectors: () => request('/api/sectors', {}, { ttlMs: TTL_STATIC }),
  searchUniverse: (q = '', limit = 25) =>
    request(`/api/universe/search?q=${encodeURIComponent(q)}&limit=${limit}`, {}, { ttlMs: 5 * 60 * 1000 }),
  getScreener: ({ universe = 'ALL_CAPS', limit = 150, refresh = false } = {}) =>
    request(
      `/api/screener?universe=${encodeURIComponent(universe)}&limit=${limit}&refresh=${refresh}`,
      {},
      { ttlMs: refresh ? 0 : 2 * 60 * 1000, force: refresh }
    ),
  getStockAnalysis: (symbol, { includeChart = false, force = false } = {}) =>
    request(
      `/api/stocks/${encodeURIComponent(symbol)}/analysis${includeChart ? '?includeChart=true' : ''}`,
      {},
      { ttlMs: 60 * 1000, force }
    ),
  getStockQuote: (symbol) => request(`/api/stocks/${encodeURIComponent(symbol)}/quote`),
  getQuotesBatch: (symbols = [], { refresh = false } = {}) =>
    request('/api/quotes/batch', {
      method: 'POST',
      body: JSON.stringify({ symbols, refresh })
    }),
  analyzeBatch: (symbols = [], { refresh = false } = {}) =>
    request('/api/analysis/batch', {
      method: 'POST',
      body: JSON.stringify({ symbols, refresh })
    }),
  getStockCandles: (symbol, timeframe = '1W', months = 24, { force = false } = {}) =>
    request(
      `/api/stocks/${encodeURIComponent(symbol)}/candles?timeframe=${timeframe}&months=${months}`,
      {},
      { ttlMs: TTL_CANDLES, force }
    ),
  getOrderBook: (symbol) =>
    request(`/api/stocks/${encodeURIComponent(symbol)}/orderbook`, {}, { ttlMs: TTL_STATIC }),
  getNews: (symbol) =>
    request(`/api/stocks/${encodeURIComponent(symbol)}/news`, {}, { ttlMs: TTL_STATIC }),
  calcTradePlan: (symbol, riskAmount, trancheSplit = true) =>
    request(`/api/stocks/${encodeURIComponent(symbol)}/trade-plan`, {
      method: 'POST',
      body: JSON.stringify({ riskAmount, trancheSplit })
    }),
  getWatchlists: () => request('/api/watchlists'),
  getWatchlistAnalysis: () => request('/api/watchlists/analysis'),
  addToWatchlist: (symbol, note = '') =>
    request('/api/watchlists', {
      method: 'POST',
      body: JSON.stringify({ symbol, note })
    }),
  removeFromWatchlist: (symbol) =>
    request(`/api/watchlists/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),
  getTradePlans: () => request('/api/trade-plans'),
  saveTradePlan: (plan) =>
    request('/api/trade-plans', {
      method: 'POST',
      body: JSON.stringify(plan)
    }),
  deleteTradePlan: (id) => request(`/api/trade-plans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getAlerts: () => request('/api/alerts'),
  markAlertRead: (id) => request(`/api/alerts/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),
  getPaperPortfolio: () => request('/api/paper/portfolio'),
  placePaperOrder: ({ symbol, side, quantity, note = '' }) =>
    request('/api/paper/orders', {
      method: 'POST',
      body: JSON.stringify({ symbol, side, quantity, note })
    }),
  resetPaperAccount: (startingCash = 1000000) =>
    request('/api/paper/reset', {
      method: 'POST',
      body: JSON.stringify({ startingCash })
    }),
  getFirebaseConfig: () => request('/api/config/firebase', {}, { ttlMs: 0, force: true })
};
