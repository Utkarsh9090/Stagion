import { TtlCache } from './cache.js';
import { YFinanceClient } from './yfinanceClient.js';
import { classifyStage, STAGES } from './stageEngine.js';
import { scoreCandidate, buildTradePlan } from './scoringEngine.js';
import { buildChartIndicators } from './indicators/chartIndicators.js';
import { DATA_STATUS, createDataStatus, createCapabilityUnavailable } from '../schemas/marketData.js';
import { UNIVERSE_MAP, LARGE_CAP_SYMBOLS, MID_CAP_SYMBOLS, SMALL_CAP_SYMBOLS } from '../data/nseUniverse.js';

const DEFAULT_HISTORY_TTL = Number(process.env.CACHE_HISTORY_TTL_MS || 60 * 60 * 1000);
const DEFAULT_QUOTE_TTL = Number(process.env.CACHE_QUOTE_TTL_MS || 3 * 60 * 1000);
const DEFAULT_META_TTL = Number(process.env.CACHE_META_TTL_MS || 6 * 60 * 60 * 1000);
const DEFAULT_SEARCH_TTL = Number(process.env.CACHE_SEARCH_TTL_MS || 10 * 60 * 1000);
const DEFAULT_CAPS_TTL = Number(process.env.CACHE_CAPS_TTL_MS || 5 * 60 * 1000);
const BATCH_HISTORY_CHUNK_SIZE = Math.max(1, Number(process.env.YFINANCE_BATCH_CHUNK_SIZE || 30));

function capTierFromPreset(symbol) {
  if (LARGE_CAP_SYMBOLS.includes(symbol)) return 'LARGE_CAP';
  if (MID_CAP_SYMBOLS.includes(symbol)) return 'MID_CAP';
  if (SMALL_CAP_SYMBOLS.includes(symbol)) return 'SMALL_CAP';
  return null;
}

function cleanSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
}

function buildFallbackMeta(symbol, candles = []) {
  const last = candles.length > 0 ? candles[candles.length - 1] : null;
  const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
  const ltp = last?.close ?? null;
  const prevClose = prev?.close ?? null;
  const change = ltp !== null && prevClose !== null ? Number((ltp - prevClose).toFixed(2)) : null;
  const percentChange = change !== null && prevClose && prevClose > 0
    ? Number(((change / prevClose) * 100).toFixed(2))
    : null;
  return {
    symbol,
    name: symbol,
    sector: null,
    industry: null,
    marketCap: null,
    marketCapCr: null,
    capTier: capTierFromPreset(symbol),
    ltp,
    prevClose,
    change,
    percentChange,
    volume: last?.volume ?? null,
    fiftyTwoWeekHigh: null,
    fiftyTwoWeekLow: null,
    tickSize: null
  };
}

function buildHistoryResult(symbol, tf, candles, meta, sourceTimestamp, fetchedAt) {
  const hasProvisional = candles.length > 0 && candles[candles.length - 1].isCompleted === false;
  return {
    symbol,
    timeframe: tf,
    candles,
    weekly: tf === '1W' ? candles : [],
    daily: tf === '1D' ? candles : [],
    meta: meta || buildFallbackMeta(symbol, candles),
    dataStatus: createDataStatus({
      available: candles.length > 0,
      status: candles.length === 0
        ? DATA_STATUS.DATA_INSUFFICIENT
        : hasProvisional
          ? DATA_STATUS.PROVISIONAL
          : DATA_STATUS.OK,
      source: 'yfinance',
      sourceTimestamp: sourceTimestamp ?? (candles.length > 0 ? candles[candles.length - 1].timestamp : null),
      fetchedAt: fetchedAt || new Date().toISOString(),
      isDelayed: true,
      warnings: hasProvisional
        ? ['Latest candle is in progress (provisional). Confirmed classifications use completed weekly candles only.']
        : []
    })
  };
}

export class ScannerService {
  constructor({
    client = new YFinanceClient(),
    cache = new TtlCache(),
    store = null
  } = {}) {
    this.client = client;
    this.cache = cache;
    this.store = store;
  }

  /**
   * Non-blocking startup warm-up: starts the persistent Python worker and
   * primes NIFTY 50 benchmark history so the first user request is fast.
   */
  async warmup() {
    try {
      if (typeof this.client.warmup === 'function') {
        await this.client.warmup();
      }
      await this.getBenchmarkHistory('2y', '1wk').catch(() => null);
    } catch {
      // Warm-up is best-effort only
    }
  }

  async getCapabilities() {
    return this.cache.getOrCompute('capabilities', DEFAULT_CAPS_TTL, async () => {
      let healthy = false;
      let error = null;
      try {
        // Reuse canonical 2y:1wk benchmark key so overview/screener share the same fetch
        const bench = await this.getBenchmarkHistory('2y', '1wk');
        healthy = bench.weekly.length > 0;
      } catch (err) {
        error = err.message;
      }

      return {
        sources: [
          {
            id: 'yfinance',
            name: 'Yahoo Finance (yfinance — NSE *.NS)',
            url: 'https://finance.yahoo.com',
            healthy,
            error
          }
        ],
        capabilities: {
          dailyOhlcv: 'SUPPORTED',
          weeklyOhlcv: 'SUPPORTED_ADJUSTED',
          monthlyOhlcv: 'SUPPORTED_ADJUSTED',
          indexHistory: 'SUPPORTED',
          liveQuotes: 'SUPPORTED_DELAYED',
          marketCap: 'SUPPORTED',
          sectorMetadata: 'SUPPORTED',
          searchByNameOrSymbol: 'SUPPORTED',
          orderBookDepth: 'NOT_SUPPORTED',
          newsAndAnnouncements: 'NOT_SUPPORTED',
          tickSize: 'NOT_SUPPORTED'
        },
        unsupported: {
          orderBook: createCapabilityUnavailable(
            'orderBook',
            'Order-book depth / L2 bids-asks are not provided by yfinance.'
          ),
          news: createCapabilityUnavailable(
            'news',
            'Exchange announcement feeds are not configured for this workspace.'
          )
        }
      };
    });
  }

  async getBenchmarkHistory(period = '2y', interval = '1wk') {
    const key = `index:NIFTY50:${period}:${interval}`;
    return this.cache.getOrCompute(key, DEFAULT_HISTORY_TTL, async () => {
      const raw = await this.client.getHistory('^NSEI', { period, interval, includeInfo: false });
      const candles = raw?.candles || [];
      return {
        indexName: 'NIFTY 50',
        weekly: candles,
        daily: interval === '1d' ? candles : [],
        dataStatus: createDataStatus({
          available: candles.length > 0,
          status: candles.length > 0 ? DATA_STATUS.OK : DATA_STATUS.DATA_INSUFFICIENT,
          source: 'yfinance',
          sourceTimestamp: raw?.sourceTimestamp ?? null,
          fetchedAt: raw?.fetchedAt || new Date().toISOString(),
          isDelayed: true
        })
      };
    });
  }

  async getStockMeta(symbol, fallbackCandles = []) {
    const clean = cleanSymbol(symbol);
    const key = `meta:${clean}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    try {
      if (typeof this.client.getInfo !== 'function') {
        return buildFallbackMeta(clean, fallbackCandles);
      }
      return await this.cache.getOrCompute(key, DEFAULT_META_TTL, async () => {
        const raw = await this.client.getInfo(clean);
        const meta = raw?.meta || null;
        if (!meta) return buildFallbackMeta(clean, fallbackCandles);
        if (!meta.capTier) meta.capTier = capTierFromPreset(clean);
        return meta;
      });
    } catch {
      return buildFallbackMeta(clean, fallbackCandles);
    }
  }

  async _getCandlesMapForSymbols(symbols, { period = '2y', interval = '1wk', forceRefresh = false } = {}) {
    const out = {};
    const missing = [];

    for (const sym of symbols) {
      const cacheKey = `candles:${sym}:${period}:${interval}`;
      if (!forceRefresh) {
        const cached = this.cache.get(cacheKey);
        if (cached && Array.isArray(cached.candles)) {
          out[sym] = cached.candles;
          continue;
        }
      }
      missing.push(sym);
    }

    if (missing.length > 0) {
      // Chunk large symbol lists so each yf.download call stays well under the worker timeout
      // and cache each chunk immediately as it succeeds.
      for (let i = 0; i < missing.length; i += BATCH_HISTORY_CHUNK_SIZE) {
        const chunk = missing.slice(i, i + BATCH_HISTORY_CHUNK_SIZE);
        const batchKey = `batch_history:${period}:${interval}:${[...chunk].sort().join(',')}`;
        const batch = forceRefresh
          ? await this.client.getBatchHistory(chunk, { period, interval })
          : await this.cache.getOrCompute(batchKey, 5000, () =>
              this.client.getBatchHistory(chunk, { period, interval })
            );

        const batchData = batch?.data || {};
        const fetchedAt = batch?.fetchedAt || new Date().toISOString();

        for (const sym of chunk) {
          const candles = Array.isArray(batchData[sym]) ? batchData[sym] : [];
          out[sym] = candles;
          // Cache non-empty candle arrays so stock detail, screener, and watchlist reuse them immediately
          if (candles.length > 0) {
            this.cache.set(
              `candles:${sym}:${period}:${interval}`,
              {
                candles,
                sourceTimestamp: candles[candles.length - 1]?.timestamp ?? null,
                fetchedAt
              },
              DEFAULT_HISTORY_TTL
            );
          }
        }
      }
    }

    return out;
  }

  async getStockHistory(symbol, { timeframe = '1W', months = 24, includeInfo = false } = {}) {
    const clean = cleanSymbol(symbol);
    const tf = String(timeframe || '1W').toUpperCase();
    const interval = tf === '1D' ? '1d' : tf === '1M' ? '1mo' : '1wk';
    const period = months >= 60 ? '5y' : months >= 24 ? '2y' : months >= 12 ? '1y' : '6mo';
    const candleKey = `candles:${clean}:${period}:${interval}`;

    const candleEntry = await this.cache.getOrCompute(candleKey, DEFAULT_HISTORY_TTL, async () => {
      const raw = await this.client.getHistory(clean, { period, interval, includeInfo: false });
      const candles = raw?.candles || [];
      if (raw?.meta && raw.meta.sector) {
        this.cache.set(`meta:${clean}`, raw.meta, DEFAULT_META_TTL);
      }
      return {
        candles,
        sourceTimestamp: raw?.sourceTimestamp ?? (candles.length > 0 ? candles[candles.length - 1].timestamp : null),
        fetchedAt: raw?.fetchedAt || new Date().toISOString()
      };
    });

    const candles = candleEntry?.candles || [];
    const meta = includeInfo
      ? await this.getStockMeta(clean, candles)
      : (this.cache.get(`meta:${clean}`) || buildFallbackMeta(clean, candles));

    return buildHistoryResult(clean, tf, candles, meta, candleEntry?.sourceTimestamp, candleEntry?.fetchedAt);
  }

  async getStockQuote(symbol) {
    const clean = cleanSymbol(symbol);
    const key = `quote:${clean}`;
    return this.cache.getOrCompute(key, DEFAULT_QUOTE_TTL, async () => {
      const raw = await this.client.getQuote(clean);
      const quote = raw?.quote || null;
      return {
        symbol: clean,
        quote,
        dataStatus: createDataStatus({
          available: Boolean(quote && quote.ltp !== null),
          status: quote && quote.ltp !== null ? DATA_STATUS.OK : DATA_STATUS.DATA_INSUFFICIENT,
          source: 'yfinance',
          sourceTimestamp: raw?.sourceTimestamp ?? null,
          fetchedAt: raw?.fetchedAt || new Date().toISOString(),
          isDelayed: true
        })
      };
    });
  }

  async getBatchQuotes(symbols = [], { refresh = false } = {}) {
    const cleanSymbols = Array.from(
      new Set((Array.isArray(symbols) ? symbols : []).map(cleanSymbol).filter(Boolean))
    );
    const out = {};
    const missing = [];

    for (const sym of cleanSymbols) {
      const cached = !refresh ? this.cache.get(`quote:${sym}`) : null;
      if (cached?.quote?.ltp !== null && cached?.quote?.ltp !== undefined) {
        out[sym] = {
          price: cached.quote.ltp,
          prevClose: cached.quote.prevClose ?? null,
          change: cached.quote.change ?? null,
          percentChange: cached.quote.percentChange ?? null,
          sourceTimestamp: cached.dataStatus?.sourceTimestamp ?? null
        };
      } else {
        missing.push(sym);
      }
    }

    if (missing.length > 0) {
      if (typeof this.client.getBatchQuotes === 'function') {
        const res = await this.client.getBatchQuotes(missing);
        const batchQuotes = res?.quotes || {};
        const fetchedAt = res?.fetchedAt || new Date().toISOString();
        for (const sym of missing) {
          const entry = batchQuotes[sym] || { price: null, prevClose: null, change: null, percentChange: null, sourceTimestamp: null };
          out[sym] = entry;
          if (entry.price !== null && entry.price !== undefined) {
            this.cache.set(
              `quote:${sym}`,
              {
                symbol: sym,
                quote: {
                  symbol: sym,
                  ltp: entry.price,
                  prevClose: entry.prevClose ?? null,
                  change: entry.change ?? null,
                  percentChange: entry.percentChange ?? null
                },
                dataStatus: createDataStatus({
                  available: true,
                  status: DATA_STATUS.OK,
                  source: 'yfinance',
                  sourceTimestamp: entry.sourceTimestamp ?? null,
                  fetchedAt,
                  isDelayed: true
                })
              },
              DEFAULT_QUOTE_TTL
            );
          }
        }
      } else {
        // Fallback for mocks without getBatchQuotes
        await Promise.all(
          missing.map(async (sym) => {
            try {
              const q = await this.getStockQuote(sym);
              out[sym] = {
                price: q?.quote?.ltp ?? null,
                prevClose: q?.quote?.prevClose ?? null,
                change: q?.quote?.change ?? null,
                percentChange: q?.quote?.percentChange ?? null,
                sourceTimestamp: q?.dataStatus?.sourceTimestamp ?? null
              };
            } catch {
              out[sym] = { price: null, prevClose: null, change: null, percentChange: null, sourceTimestamp: null };
            }
          })
        );
      }
    }

    return out;
  }

  async getSectors() {
    return {
      indices: [],
      dataStatus: createDataStatus({
        available: false,
        status: DATA_STATUS.CAPABILITY_UNAVAILABLE,
        source: 'yfinance',
        warnings: ['Individual stock sector metadata is provided via yfinance on each stock detail page.']
      })
    };
  }

  async getMarketOverview() {
    const key = 'market:overview';
    return this.cache.getOrCompute(key, DEFAULT_QUOTE_TTL, async () => {
      const benchmark = await this.getBenchmarkHistory('2y', '1wk').catch(() => null);
      let marketClassification = null;
      if (benchmark?.weekly?.length) {
        marketClassification = classifyStage({
          symbol: 'NIFTY 50',
          weeklyCandles: benchmark.weekly,
          benchmarkWeeklyCandles: []
        });
      }

      const isBearish = marketClassification?.stage === STAGES.STAGE_4_DECLINING;
      const isBullish =
        marketClassification?.stage === STAGES.STAGE_2_ADVANCING ||
        marketClassification?.stage === STAGES.STAGE_2_CONTINUATION_BREAKOUT ||
        marketClassification?.stage === STAGES.STAGE_2_PULLBACK ||
        marketClassification?.stage === STAGES.STAGE_1_TO_2_TRANSITION;

      return {
        benchmark: {
          indexName: 'NIFTY 50 (^NSEI)',
          stage: marketClassification?.stage || STAGES.UNCLASSIFIED,
          close: marketClassification?.close ?? null,
          ma30: marketClassification?.indicators?.ma?.ma30 ?? null,
          slopePct: marketClassification?.indicators?.ma?.slopePct ?? null,
          slopeDirection: marketClassification?.indicators?.ma?.slopeDirection || 'UNKNOWN',
          asOfTimestamp: marketClassification?.asOfTimestamp ?? benchmark?.dataStatus?.sourceTimestamp ?? null,
          dataStatus: benchmark?.dataStatus || { available: false, status: DATA_STATUS.DATA_INSUFFICIENT }
        },
        marketContext: {
          isBullish: marketClassification ? isBullish : null,
          hardBlock: isBearish,
          hardBlockReason: isBearish ? 'NIFTY 50 is in Stage 4 declining trend.' : null
        },
        sectors: [],
        fetchedAt: new Date().toISOString()
      };
    });
  }

  async analyzeSymbol(symbol, { riskAmount = null, marketContext = null, includeChart = false } = {}) {
    const clean = cleanSymbol(symbol);
    const [stockHist, meta, benchHist, ov] = await Promise.all([
      this.getStockHistory(clean, { timeframe: '1W', months: 24, includeInfo: false }),
      this.getStockMeta(clean),
      this.getBenchmarkHistory('2y', '1wk').catch(() => null),
      marketContext ? Promise.resolve({ marketContext }) : this.getMarketOverview().catch(() => ({ marketContext: null }))
    ]);

    const resolvedMeta = meta && meta.ltp !== null && meta.ltp !== undefined
      ? meta
      : { ...buildFallbackMeta(clean, stockHist.weekly), ...(meta || {}), ltp: meta?.ltp ?? stockHist.meta?.ltp ?? null };

    const classification = classifyStage({
      symbol: clean,
      weeklyCandles: stockHist.weekly,
      benchmarkWeeklyCandles: benchHist?.weekly || []
    });

    const scoring = scoreCandidate({
      classification,
      marketContext: ov?.marketContext || null,
      sectorContext: null
    });

    const tradePlan = buildTradePlan({
      classification,
      userRiskAmount: riskAmount !== null ? Number(riskAmount) : null,
      tickSize: null
    });

    if (this.store && classification.asOfTimestamp && classification.stage !== STAGES.UNCLASSIFIED) {
      this.store.recordStageSnapshot(clean, {
        stage: classification.stage,
        score: scoring.normalizedScore,
        asOfTimestamp: classification.asOfTimestamp
      });
    }

    const result = {
      symbol: clean,
      quote: resolvedMeta,
      quoteStatus: stockHist.dataStatus,
      dataStatus: stockHist.dataStatus,
      classification,
      scoring,
      tradePlan,
      corporateActions: null,
      stageHistory: this.store ? this.store.getStageHistory(clean) : []
    };

    if (includeChart) {
      result.chart = {
        timeframe: '1W',
        candles: stockHist.candles || [],
        indicators: buildChartIndicators(stockHist.candles || []),
        dataStatus: stockHist.dataStatus
      };
    }

    return result;
  }

  async searchUniverse(query = '', limit = 15) {
    const q = String(query || '').trim();
    if (!q) {
      return {
        totalEquityCount: UNIVERSE_MAP.ALL_CAPS.length,
        results: UNIVERSE_MAP.LARGE_CAP.slice(0, limit).map((s) => ({ symbol: s, name: s, capTier: 'LARGE_CAP' }))
      };
    }

    const cacheKey = `search:${q.toUpperCase()}:${limit}`;
    return this.cache.getOrCompute(cacheKey, DEFAULT_SEARCH_TTL, async () => {
      const res = await this.client.search(q, limit);
      const results = Array.isArray(res?.results) ? [...res.results] : [];

      const upper = q.toUpperCase();
      const localHits = UNIVERSE_MAP.ALL_CAPS.filter((s) => s.includes(upper)).slice(0, 5);
      for (const sym of localHits) {
        if (!results.some((r) => r.symbol === sym)) {
          results.push({ symbol: sym, yfSymbol: `${sym}.NS`, name: sym, capTier: capTierFromPreset(sym) });
        }
      }

      return {
        totalEquityCount: UNIVERSE_MAP.ALL_CAPS.length,
        results: results.slice(0, limit)
      };
    });
  }

  _buildRowFromCandles(sym, weeklyCandles, benchmarkWeekly, marketContext) {
    if (!Array.isArray(weeklyCandles) || weeklyCandles.length === 0) {
      return {
        row: {
          symbol: sym,
          capTier: capTierFromPreset(sym),
          weeklyClose: null,
          ma30: null,
          priceVsMa30Pct: null,
          slopePct: null,
          slopeDirection: 'UNKNOWN',
          stage: STAGES.UNCLASSIFIED,
          mansfieldRs: null,
          volumeRatio: null,
          overheadDistancePct: null,
          score: null,
          coveragePct: 0,
          action: 'AVOID',
          hardBlocks: ['No candle data returned by yfinance'],
          asOfTimestamp: null,
          dataStatus: DATA_STATUS.DATA_INSUFFICIENT,
          evidence: []
        },
        snapshot: null
      };
    }

    const classification = classifyStage({
      symbol: sym,
      weeklyCandles,
      benchmarkWeeklyCandles: benchmarkWeekly || []
    });
    const scoring = scoreCandidate({
      classification,
      marketContext: marketContext || null,
      sectorContext: null
    });

    const snapshot = classification.asOfTimestamp && classification.stage !== STAGES.UNCLASSIFIED
      ? {
          symbol: sym,
          stage: classification.stage,
          score: scoring.normalizedScore,
          asOfTimestamp: classification.asOfTimestamp
        }
      : null;

    return {
      row: {
        symbol: sym,
        capTier: capTierFromPreset(sym),
        weeklyClose: classification.close,
        ma30: classification.indicators?.ma?.ma30 ?? null,
        priceVsMa30Pct: classification.indicators?.ma?.priceVsMa30Pct ?? null,
        slopePct: classification.indicators?.ma?.slopePct ?? null,
        slopeDirection: classification.indicators?.ma?.slopeDirection || 'UNKNOWN',
        stage: classification.stage,
        mansfieldRs: classification.indicators?.rs?.mansfieldRs ?? null,
        volumeRatio: classification.indicators?.volume?.volumeRatio ?? null,
        overheadDistancePct: classification.indicators?.structure?.overheadDistancePct ?? null,
        baseHigh: classification.baseHigh ?? null,
        baseLow: classification.baseLow ?? null,
        score: scoring.normalizedScore,
        coveragePct: scoring.scoreCoveragePct,
        action: scoring.action,
        hardBlocks: scoring.hardBlocks,
        asOfTimestamp: classification.asOfTimestamp,
        dataStatus: DATA_STATUS.OK,
        evidence: classification.evidence
      },
      snapshot
    };
  }

  async runScreener({ universe = 'ALL_CAPS', limit = 50, refresh = false } = {}) {
    const keyName = String(universe || 'ALL_CAPS').toUpperCase();
    const baseSymbols = UNIVERSE_MAP[keyName] || UNIVERSE_MAP.ALL_CAPS;
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), baseSymbols.length);
    const symbols = baseSymbols.slice(0, safeLimit);

    const cacheKey = `screener:${keyName}:${safeLimit}`;
    if (refresh) {
      this.cache.delete(cacheKey);
    }

    return this.cache.getOrCompute(cacheKey, 15 * 60 * 1000, async () => {
      const [overview, benchmark, candlesMap] = await Promise.all([
        this.getMarketOverview(),
        this.getBenchmarkHistory('2y', '1wk'),
        this._getCandlesMapForSymbols(symbols, { period: '2y', interval: '1wk', forceRefresh: refresh })
      ]);

      const snapshots = [];
      const rows = symbols.map((sym) => {
        const { row, snapshot } = this._buildRowFromCandles(
          sym,
          candlesMap[sym],
          benchmark?.weekly || [],
          overview.marketContext
        );
        if (snapshot) snapshots.push(snapshot);
        return row;
      });

      if (this.store && snapshots.length > 0) {
        if (typeof this.store.recordStageSnapshotsBatch === 'function') {
          this.store.recordStageSnapshotsBatch(snapshots);
        } else {
          for (const snap of snapshots) {
            this.store.recordStageSnapshot(snap.symbol, snap);
          }
        }
      }

      const stageCounts = {};
      for (const r of rows) {
        stageCounts[r.stage] = (stageCounts[r.stage] || 0) + 1;
      }

      return {
        universe: keyName,
        totalScanned: rows.length,
        stageCounts,
        marketOverview: overview.benchmark,
        marketContext: overview.marketContext,
        rows: rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
        fetchedAt: new Date().toISOString()
      };
    });
  }

  /**
   * Batch-analyze all symbols in a user's watchlist using the exact same
   * Weinstein stage & scoring pipeline, reusing cached candles whenever possible.
   */
  async analyzeSymbolsList(symbols = [], { refresh = false } = {}) {
    const cleanSymbols = Array.from(
      new Set((Array.isArray(symbols) ? symbols : []).map(cleanSymbol).filter(Boolean))
    );

    if (cleanSymbols.length === 0) {
      return { totalScanned: 0, stageCounts: {}, rows: [], fetchedAt: new Date().toISOString() };
    }

    const [overview, benchmark, candlesMap] = await Promise.all([
      this.getMarketOverview(),
      this.getBenchmarkHistory('2y', '1wk'),
      this._getCandlesMapForSymbols(cleanSymbols, { period: '2y', interval: '1wk', forceRefresh: refresh })
    ]);

    const rows = cleanSymbols.map((sym) =>
      this._buildRowFromCandles(sym, candlesMap[sym], benchmark?.weekly || [], overview.marketContext).row
    );

    const stageCounts = {};
    for (const r of rows) stageCounts[r.stage] = (stageCounts[r.stage] || 0) + 1;

    return {
      totalScanned: rows.length,
      stageCounts,
      rows: rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
      fetchedAt: new Date().toISOString()
    };
  }
}
