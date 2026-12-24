const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  getHealth: () => request('/api/health'),
  getCapabilities: () => request('/api/data/capabilities'),
  getMarketOverview: () => request('/api/market/overview'),
  getSectors: () => request('/api/sectors'),
  searchUniverse: (q = '', limit = 25) =>
    request(`/api/universe/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  getScreener: ({ universe = 'ALL_CAPS', limit = 150, refresh = false } = {}) =>
    request(`/api/screener?universe=${encodeURIComponent(universe)}&limit=${limit}&refresh=${refresh}`),
  getStockAnalysis: (symbol) => request(`/api/stocks/${encodeURIComponent(symbol)}/analysis`),
  getStockQuote: (symbol) => request(`/api/stocks/${encodeURIComponent(symbol)}/quote`),
  analyzeBatch: (symbols = []) =>
    request('/api/analysis/batch', {
      method: 'POST',
      body: JSON.stringify({ symbols })
    }),
  getStockCandles: (symbol, timeframe = '1W', months = 24) =>
    request(`/api/stocks/${encodeURIComponent(symbol)}/candles?timeframe=${timeframe}&months=${months}`),
  getOrderBook: (symbol) => request(`/api/stocks/${encodeURIComponent(symbol)}/orderbook`),
  getNews: (symbol) => request(`/api/stocks/${encodeURIComponent(symbol)}/news`),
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
    })
};
