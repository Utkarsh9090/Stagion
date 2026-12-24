import {
  DATA_STATUS,
  createDataStatus,
  createCapabilityUnavailable,
  normalizeCandle,
  toFiniteNumber
} from '../schemas/marketData.js';

/**
 * Return the ISO week key (Monday date yyyy-MM-dd) for a given yyyy-MM-dd string.
 * Uses UTC arithmetic to avoid local timezone drift.
 */
export function getIsoWeekMonday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun, 1=Mon, ... 6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

/**
 * Given a Monday yyyy-MM-dd, return that week's Friday yyyy-MM-dd.
 */
export function getWeekFriday(mondayStr) {
  const [y, m, d] = mondayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 4);
  return dt.toISOString().slice(0, 10);
}

/**
 * Deduplicate and sort daily candles ascending by timestamp.
 */
export function cleanDailyCandles(candles) {
  const map = new Map();
  for (const c of candles) {
    if (!c || !c.timestamp) continue;
    map.set(c.timestamp, c);
  }
  return Array.from(map.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Deterministically aggregate daily OHLCV candles into weekly (Mon-Fri) candles.
 *
 * A week is marked `isCompleted: true` ONLY if its Friday <= completedCutoffDate
 * (typically today in IST if past market close, or the previous Friday if mid-week).
 * Any current in-progress week is explicitly marked `isCompleted: false` (provisional).
 */
export function aggregateDailyToWeekly(dailyCandles, { asOfDate = null } = {}) {
  const cleaned = cleanDailyCandles(dailyCandles);
  if (cleaned.length === 0) return [];

  const todayIso = asOfDate || new Date().toISOString().slice(0, 10);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  const refDate = new Date(Date.UTC(ty, tm - 1, td));
  const refDay = refDate.getUTCDay(); // 0=Sun, 6=Sat, 5=Fri
  const currentWeekMonday = getIsoWeekMonday(todayIso);

  const buckets = new Map();
  for (const candle of cleaned) {
    const monday = getIsoWeekMonday(candle.timestamp);
    if (!buckets.has(monday)) {
      buckets.set(monday, []);
    }
    buckets.get(monday).push(candle);
  }

  const weekly = [];
  const sortedMondays = Array.from(buckets.keys()).sort((a, b) => a.localeCompare(b));

  for (const monday of sortedMondays) {
    const days = buckets.get(monday);
    if (days.length === 0) continue;

    const first = days[0];
    const last = days[days.length - 1];
    let high = -Infinity;
    let low = Infinity;
    let volumeSum = 0;
    let hasAnyVolume = false;

    for (const d of days) {
      if (d.high > high) high = d.high;
      if (d.low < low) low = d.low;
      if (d.volume !== null && d.volume !== undefined) {
        volumeSum += d.volume;
        hasAnyVolume = true;
      }
    }

    const weekFriday = getWeekFriday(monday);
    const isPastWeek = monday < currentWeekMonday;
    const isCurrentWeekFinished = monday === currentWeekMonday && (refDay === 0 || refDay === 6 || (refDay === 5 && asOfDate !== null));
    const isCompleted = isPastWeek || isCurrentWeekFinished;

    weekly.push({
      symbol: first.symbol,
      timeframe: '1W',
      timestamp: last.timestamp,
      weekStart: monday,
      weekEnd: weekFriday,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: hasAnyVolume ? volumeSum : null,
      tradingDays: days.length,
      isCompleted,
      source: first.source
    });
  }

  return weekly;
}

/**
 * Deterministically aggregate daily OHLCV candles into monthly (`1M`) candles.
 */
export function aggregateDailyToMonthly(dailyCandles, { asOfDate = null } = {}) {
  const cleaned = cleanDailyCandles(dailyCandles);
  if (cleaned.length === 0) return [];

  const todayIso = asOfDate || new Date().toISOString().slice(0, 10);
  const currentMonth = todayIso.slice(0, 7);
  const buckets = new Map();

  for (const candle of cleaned) {
    const ym = candle.timestamp.slice(0, 7);
    if (!buckets.has(ym)) buckets.set(ym, []);
    buckets.get(ym).push(candle);
  }

  const monthly = [];
  const sortedMonths = Array.from(buckets.keys()).sort((a, b) => a.localeCompare(b));

  for (const ym of sortedMonths) {
    const days = buckets.get(ym);
    if (days.length === 0) continue;
    const first = days[0];
    const last = days[days.length - 1];
    let high = -Infinity;
    let low = Infinity;
    let volumeSum = 0;
    let hasAnyVolume = false;

    for (const d of days) {
      if (d.high > high) high = d.high;
      if (d.low < low) low = d.low;
      if (d.volume !== null && d.volume !== undefined) {
        volumeSum += d.volume;
        hasAnyVolume = true;
      }
    }

    monthly.push({
      symbol: first.symbol,
      timeframe: '1M',
      timestamp: last.timestamp,
      month: ym,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: hasAnyVolume ? volumeSum : null,
      tradingDays: days.length,
      isCompleted: ym < currentMonth,
      source: first.source
    });
  }

  return monthly;
}

export class NseMcpAdapter {
  /**
   * Adapt `nse-bhavcopy.get_stock_history` payload into normalized daily + weekly candles.
   */
  adaptStockHistory(raw, symbol, { asOfDate = null } = {}) {
    const fetchedAt = new Date().toISOString();
    const rows = Array.isArray(raw?.data) ? raw.data : [];

    const normalizedDaily = [];
    for (const row of rows) {
      const candle = normalizeCandle(row, {
        symbol: symbol || raw?.symbol,
        timeframe: '1D',
        source: 'nse-bhavcopy',
        isCompleted: true
      });
      if (candle) normalizedDaily.push(candle);
    }

    const daily = cleanDailyCandles(normalizedDaily);
    const weekly = aggregateDailyToWeekly(daily, { asOfDate });
    const latestTimestamp = daily.length > 0 ? daily[daily.length - 1].timestamp : null;

    if (daily.length === 0) {
      return {
        symbol: String(symbol || '').toUpperCase(),
        daily: [],
        weekly: [],
        summary: null,
        dataStatus: createDataStatus({
          available: false,
          status: DATA_STATUS.DATA_INSUFFICIENT,
          source: 'nse-bhavcopy',
          sourceTimestamp: null,
          fetchedAt,
          warnings: ['No valid daily OHLCV rows returned by NSE Bhavcopy MCP.']
        })
      };
    }

    const hasProvisional = weekly.length > 0 && !weekly[weekly.length - 1].isCompleted;
    return {
      symbol: String(symbol || raw?.symbol || '').toUpperCase(),
      daily,
      weekly,
      summary: raw?.summary || null,
      dataStatus: createDataStatus({
        available: true,
        status: hasProvisional ? DATA_STATUS.PROVISIONAL : DATA_STATUS.OK,
        source: 'nse-bhavcopy',
        sourceTimestamp: latestTimestamp,
        fetchedAt,
        isDelayed: true,
        warnings: hasProvisional
          ? ['Latest weekly candle is in progress (provisional). Confirmed scans use completed weekly candles only.']
          : []
      })
    };
  }

  /**
   * Adapt `nse-bhavcopy.get_index_history` payload into normalized daily + weekly candles.
   */
  adaptIndexHistory(raw, indexName, { asOfDate = null } = {}) {
    const fetchedAt = new Date().toISOString();
    const rows = Array.isArray(raw?.data) ? raw.data : [];

    const normalizedDaily = [];
    for (const row of rows) {
      const candle = normalizeCandle(row, {
        symbol: indexName || raw?.index,
        timeframe: '1D',
        source: 'nse-bhavcopy',
        isCompleted: true
      });
      if (candle) normalizedDaily.push(candle);
    }

    const daily = cleanDailyCandles(normalizedDaily);
    const weekly = aggregateDailyToWeekly(daily, { asOfDate });
    const latestTimestamp = daily.length > 0 ? daily[daily.length - 1].timestamp : null;

    if (daily.length === 0) {
      return {
        indexName: String(indexName || raw?.index || ''),
        daily: [],
        weekly: [],
        summary: null,
        dataStatus: createDataStatus({
          available: false,
          status: DATA_STATUS.DATA_INSUFFICIENT,
          source: 'nse-bhavcopy',
          sourceTimestamp: null,
          fetchedAt,
          warnings: [`No valid daily index rows returned for ${indexName}.`]
        })
      };
    }

    return {
      indexName: String(raw?.index || indexName || ''),
      daily,
      weekly,
      summary: raw?.summary || null,
      dataStatus: createDataStatus({
        available: true,
        status: DATA_STATUS.OK,
        source: 'nse-bhavcopy',
        sourceTimestamp: latestTimestamp,
        fetchedAt,
        isDelayed: true
      })
    };
  }

  /**
   * Adapt `nse-cmmkt.cm_get_stock_quote` payload.
   */
  adaptStockQuote(raw, symbol) {
    const fetchedAt = new Date().toISOString();
    const stock = raw?.stock;
    if (!stock) {
      return {
        symbol: String(symbol || '').toUpperCase(),
        quote: null,
        dataStatus: createDataStatus({
          available: false,
          status: DATA_STATUS.DATA_INSUFFICIENT,
          source: 'nse-cmmkt',
          fetchedAt,
          warnings: ['Quote payload missing from NSE CM Market MCP.']
        })
      };
    }

    const quote = {
      symbol: String(stock.symbol || symbol || '').toUpperCase(),
      series: stock.series || null,
      ltp: toFiniteNumber(stock.lastTradedPrice),
      open: toFiniteNumber(stock.openPrice),
      high: toFiniteNumber(stock.highPrice),
      low: toFiniteNumber(stock.lowPrice),
      prevClose: toFiniteNumber(stock.preClosePrice),
      change: toFiniteNumber(stock.change),
      percentChange: toFiniteNumber(stock.perChange),
      volume: toFiniteNumber(stock.volume),
      valueCr: toFiniteNumber(stock.value),
      fiftyTwoWeekHigh: toFiniteNumber(stock.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: toFiniteNumber(stock.fiftyTwoWeekLow),
      percentChange30d: toFiniteNumber(stock.perChange30d),
      tickSize: null // Not provided by NSE MCP
    };

    return {
      symbol: quote.symbol,
      quote,
      dataStatus: createDataStatus({
        available: quote.ltp !== null,
        status: quote.ltp !== null ? DATA_STATUS.OK : DATA_STATUS.DATA_INSUFFICIENT,
        source: 'nse-cmmkt',
        sourceTimestamp: stock.latestTimestamp || raw?.updatedAt || null,
        fetchedAt,
        isDelayed: true
      })
    };
  }

  /**
   * Adapt `nse-cmmkt.cm_get_live_indices` payload.
   */
  adaptLiveIndices(raw) {
    const fetchedAt = new Date().toISOString();
    const groups = raw?.indices && typeof raw.indices === 'object' ? raw.indices : {};
    const flattened = [];

    for (const [group, list] of Object.entries(groups)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        flattened.push({
          group,
          indexName: item.indexName || null,
          last: toFiniteNumber(item.last),
          previousClose: toFiniteNumber(item.previousClose),
          change: toFiniteNumber(item.change),
          percentChange: toFiniteNumber(item.percChange),
          open: toFiniteNumber(item.open),
          high: toFiniteNumber(item.high),
          low: toFiniteNumber(item.low),
          timeVal: item.timeVal || null
        });
      }
    }

    return {
      indices: flattened,
      dataStatus: createDataStatus({
        available: flattened.length > 0,
        status: flattened.length > 0 ? DATA_STATUS.OK : DATA_STATUS.DATA_INSUFFICIENT,
        source: 'nse-cmmkt',
        sourceTimestamp: raw?.nseTimestamp || raw?.updatedAt || null,
        fetchedAt,
        isDelayed: true,
        warnings: raw?.warning ? [String(raw.warning)] : []
      })
    };
  }

  /**
   * Report static + dynamic capabilities of the configured NSE MCP servers.
   */
  getCapabilities(serverPings = {}) {
    return {
      sources: [
        {
          id: 'nse-bhavcopy',
          name: 'NSE Bhavcopy MCP',
          url: serverPings.bhavcopy?.url || 'https://mcp.nseindia.in/bhavcopy/cm/mcp',
          healthy: serverPings.bhavcopy?.ok ?? null,
          error: serverPings.bhavcopy?.error || null
        },
        {
          id: 'nse-cmmkt',
          name: 'NSE CM Market MCP',
          url: serverPings.cmmkt?.url || 'https://mcp.nseindia.in/cmmkt/mcp',
          healthy: serverPings.cmmkt?.ok ?? null,
          error: serverPings.cmmkt?.error || null
        }
      ],
      capabilities: {
        dailyOhlcv: 'SUPPORTED',
        weeklyOhlcv: 'PARTIAL_DERIVED_FROM_DAILY',
        indexHistory: 'SUPPORTED',
        liveQuotes: 'SUPPORTED_DELAYED',
        sectorIndices: 'SUPPORTED',
        marketBreadth: 'SUPPORTED',
        corporateActions: 'SUPPORTED',
        orderBookDepth: 'NOT_SUPPORTED',
        newsAndAnnouncements: 'NOT_SUPPORTED',
        tickSize: 'NOT_SUPPORTED'
      },
      unsupported: {
        orderBook: createCapabilityUnavailable(
          'orderBook',
          'Order-book depth / L2 bids-asks are not provided by the configured official NSE MCP servers.'
        ),
        news: createCapabilityUnavailable(
          'news',
          'News headlines and corporate announcement feeds are not provided by the configured official NSE MCP servers.'
        )
      }
    };
  }
}
