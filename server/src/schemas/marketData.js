/**
 * Normalized schemas and status helpers for StageScope market data.
 * All missing or invalid market values become null / DATA_INSUFFICIENT — never zero-filled.
 */

export const DATA_STATUS = Object.freeze({
  OK: 'OK',
  PROVISIONAL: 'PROVISIONAL',
  STALE: 'STALE',
  DATA_INSUFFICIENT: 'DATA_INSUFFICIENT',
  CAPABILITY_UNAVAILABLE: 'CAPABILITY_UNAVAILABLE'
});

/**
 * Create a normalized DataStatus object.
 */
export function createDataStatus({
  available = false,
  status = DATA_STATUS.DATA_INSUFFICIENT,
  source = null,
  sourceTimestamp = null,
  fetchedAt = new Date().toISOString(),
  isDelayed = true,
  warnings = [],
  error = null
} = {}) {
  return {
    available: Boolean(available),
    status,
    source,
    sourceTimestamp: sourceTimestamp ?? null,
    fetchedAt,
    isDelayed: Boolean(isDelayed),
    warnings: Array.isArray(warnings) ? warnings : [],
    ...(error ? { error } : {})
  };
}

/**
 * Standard structured response for capabilities not provided by official NSE MCP.
 */
export function createCapabilityUnavailable(capability, reason) {
  return {
    available: false,
    status: DATA_STATUS.CAPABILITY_UNAVAILABLE,
    capability,
    reason: reason || `Not provided by configured NSE MCP.`,
    source: null,
    fetchedAt: new Date().toISOString()
  };
}

/**
 * Safely parse a finite number; returns null if missing/NaN/Infinity.
 */
export function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Validate and normalize a single OHLCV candle.
 * Returns null if required fields (timestamp, OHLC) are missing or invalid.
 */
export function normalizeCandle(raw, { symbol, timeframe = '1D', source = 'nse-bhavcopy', isCompleted = true } = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const timestamp = typeof raw.date === 'string'
    ? raw.date.slice(0, 10)
    : (typeof raw.timestamp === 'string' ? raw.timestamp.slice(0, 10) : null);

  if (!timestamp || !/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) return null;

  const open = toFiniteNumber(raw.open);
  const high = toFiniteNumber(raw.high);
  const low = toFiniteNumber(raw.low);
  const close = toFiniteNumber(raw.close);
  const volume = toFiniteNumber(raw.volume);

  if (open === null || high === null || low === null || close === null) return null;
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) return null;
  if (high < low) return null;

  return {
    symbol: String(symbol || raw.symbol || raw.indexName || '').trim().toUpperCase(),
    timeframe,
    timestamp,
    open,
    high,
    low,
    close,
    volume: volume !== null && volume >= 0 ? volume : null,
    isCompleted: Boolean(isCompleted),
    source
  };
}
