import { TtlCache } from './cache.js';
import { YFinanceClient } from './yfinanceClient.js';
import { classifyStage, STAGES } from './stageEngine.js';
import { scoreCandidate, buildTradePlan } from './scoringEngine.js';
import { DATA_STATUS, createDataStatus, createCapabilityUnavailable } from '../schemas/marketData.js';
import { UNIVERSE_MAP, LARGE_CAP_SYMBOLS, MID_CAP_SYMBOLS, SMALL_CAP_SYMBOLS } from '../data/nseUniverse.js';

const DEFAULT_HISTORY_TTL = Number(process.env.CACHE_HISTORY_TTL_MS || 60 * 60 * 1000);
const DEFAULT_QUOTE_TTL = Number(process.env.CACHE_QUOTE_TTL_MS || 3 * 60 * 1000);

function capTierFromPreset(symbol) {
  if (LARGE_CAP_SYMBOLS.includes(symbol)) return 'LARGE_CAP';
  if (MID_CAP_SYMBOLS.includes(symbol)) return 'MID_CAP';
  if (SMALL_CAP_SYMBOLS.includes(symbol)) return 'SMALL_CAP';
  return null;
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

  async getCapabilities() {
    let healthy = false;
    let error = null;
    try {
      const bench = await this.getBenchmarkHistory('6mo', '1wk');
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
  }

  async getBenchmarkHistory(period = '2y', interval = '1wk') {
    const key = `index:NIFTY50:${period}:${interval}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const raw = await this.client.getHistory('^NSEI', { period, interval, includeInfo: false });
    const candles = raw?.candles || [];
    const result = {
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
    this.cache.set(key, result, DEFAULT_HISTORY_TTL);
    return result;
  }

  async getStockHistory(symbol, { timeframe = '1W', months = 24 } = {}) {
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
    const tf = String(timeframe || '1W').toUpperCase();
    const interval = tf === '1D' ? '1d' : tf === '1M' ? '1mo' : '1wk';
    const period = months >= 60 ? '5y' : months >= 24 ? '2y' : months >= 12 ? '1y' : '6mo';
    const key = `history:${clean}:${period}:${interval}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const raw = await this.client.getHistory(clean, { period, interval, includeInfo: true });
    const candles = raw?.candles || [];
    const hasProvisional = candles.length > 0 && candles[candles.length - 1].isCompleted === false;

    const result = {
      symbol: clean,
      timeframe: tf,
      candles,
      weekly: tf === '1W' ? candles : [],
      daily: tf === '1D' ? candles : [],
      meta: raw?.meta || null,
      dataStatus: createDataStatus({
        available: candles.length > 0,
        status: candles.length === 0
          ? DATA_STATUS.DATA_INSUFFICIENT
          : hasProvisional
            ? DATA_STATUS.PROVISIONAL
            : DATA_STATUS.OK,
        source: 'yfinance',
        sourceTimestamp: raw?.sourceTimestamp ?? null,
        fetchedAt: raw?.fetchedAt || new Date().toISOString(),
        isDelayed: true,
        warnings: hasProvisional
          ? ['Latest candle is in progress (provisional). Confirmed classifications use completed weekly candles only.']
          : []
      })
    };

    this.cache.set(key, result, DEFAULT_HISTORY_TTL);
    return result;
  }

  async getStockQuote(symbol) {
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
    const key = `quote:${clean}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const raw = await this.client.getQuote(clean);
    const quote = raw?.quote || null;
    const result = {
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
    this.cache.set(key, result, DEFAULT_QUOTE_TTL);
    return result;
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
    const cached = this.cache.get(key);
    if (cached) return cached;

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

    const result = {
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

    this.cache.set(key, result, DEFAULT_QUOTE_TTL);
    return result;
  }

  async analyzeSymbol(symbol, { riskAmount = null, marketContext = null } = {}) {
    const clean = String(symbol || '').trim().toUpperCase().replace(/\.NS$/, '');
    const [stockHist, benchHist, ov] = await Promise.all([
      this.getStockHistory(clean, { timeframe: '1W', months: 24 }),
      this.getBenchmarkHistory('2y', '1wk').catch(() => null),
      marketContext ? Promise.resolve({ marketContext }) : this.getMarketOverview().catch(() => ({ marketContext: null }))
    ]);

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

    return {
      symbol: clean,
      quote: stockHist.meta || null,
      quoteStatus: stockHist.dataStatus,
      dataStatus: stockHist.dataStatus,
      classification,
      scoring,
      tradePlan,
      corporateActions: null,
      stageHistory: this.store ? this.store.getStageHistory(clean) : []
    };
  }

  async searchUniverse(query = '', limit = 15) {
    const q = String(query || '').trim();
    if (!q) {
      return {
        totalEquityCount: UNIVERSE_MAP.ALL_CAPS.length,
        results: UNIVERSE_MAP.LARGE_CAP.slice(0, limit).map((s) => ({ symbol: s, name: s, capTier: 'LARGE_CAP' }))
      };
    }

    const res = await this.client.search(q, limit);
    let results = Array.isArray(res?.results) ? res.results : [];

    // Also include direct local match if symbol exists in preset list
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
  }

  async runScreener({ universe = 'ALL_CAPS', limit = 50, refresh = false } = {}) {
    const keyName = String(universe || 'ALL_CAPS').toUpperCase();
    const baseSymbols = UNIVERSE_MAP[keyName] || UNIVERSE_MAP.ALL_CAPS;
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), baseSymbols.length);
    const symbols = baseSymbols.slice(0, safeLimit);

    const cacheKey = `screener:${keyName}:${safeLimit}`;
    if (!refresh) {
      const cached = this.cache.get(cacheKey);
      if (cached) return cached;
    }

    const [overview, benchmark, batch] = await Promise.all([
      this.getMarketOverview(),
      this.getBenchmarkHistory('2y', '1wk'),
      this.client.getBatchHistory(symbols, { period: '2y', interval: '1wk' })
    ]);

    const batchData = batch?.data || {};
    const rows = symbols.map((sym) => {
      const weeklyCandles = Array.isArray(batchData[sym]) ? batchData[sym] : [];
      if (weeklyCandles.length === 0) {
        return {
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
        };
      }

      const classification = classifyStage({
        symbol: sym,
        weeklyCandles,
        benchmarkWeeklyCandles: benchmark?.weekly || []
      });
      const scoring = scoreCandidate({
        classification,
        marketContext: overview.marketContext,
        sectorContext: null
      });

      if (this.store && classification.asOfTimestamp && classification.stage !== STAGES.UNCLASSIFIED) {
        this.store.recordStageSnapshot(sym, {
          stage: classification.stage,
          score: scoring.normalizedScore,
          asOfTimestamp: classification.asOfTimestamp
        });
      }

      return {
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
      };
    });

    const stageCounts = {};
    for (const r of rows) {
      stageCounts[r.stage] = (stageCounts[r.stage] || 0) + 1;
    }

    const sortedRows = rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    const result = {
      universe: keyName,
      totalScanned: rows.length,
      stageCounts,
      marketOverview: overview.benchmark,
      marketContext: overview.marketContext,
      rows: sortedRows,
      fetchedAt: new Date().toISOString()
    };

    this.cache.set(cacheKey, result, 15 * 60 * 1000);
    return result;
  }

  /**
   * Batch-analyze all symbols in a user's watchlist using the exact same
   * Weinstein stage & scoring pipeline as the main screener.
   */
  async analyzeSymbolsList(symbols = []) {
    const cleanSymbols = Array.from(
      new Set(
        (Array.isArray(symbols) ? symbols : [])
          .map((s) => String(s || '').trim().toUpperCase().replace(/\.NS$/, ''))
          .filter(Boolean)
      )
    );

    if (cleanSymbols.length === 0) {
      return { totalScanned: 0, stageCounts: {}, rows: [], fetchedAt: new Date().toISOString() };
    }

    const [overview, benchmark, batch] = await Promise.all([
      this.getMarketOverview(),
      this.getBenchmarkHistory('2y', '1wk'),
      this.client.getBatchHistory(cleanSymbols, { period: '2y', interval: '1wk' })
    ]);

    const batchData = batch?.data || {};
    const rows = cleanSymbols.map((sym) => {
      const weeklyCandles = Array.isArray(batchData[sym]) ? batchData[sym] : [];
      if (weeklyCandles.length === 0) {
        return {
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
        };
      }

      const classification = classifyStage({
        symbol: sym,
        weeklyCandles,
        benchmarkWeeklyCandles: benchmark?.weekly || []
      });
      const scoring = scoreCandidate({
        classification,
        marketContext: overview.marketContext,
        sectorContext: null
      });

      return {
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
      };
    });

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
