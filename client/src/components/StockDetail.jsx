import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import {
  DEFAULT_ORDER_QTY,
  formatInr,
  submitUnifiedPaperOrder
} from '../services/paperOrderHelper.js';
import WeeklyChart from './WeeklyChart.jsx';

export default function StockDetail({
  user = null,
  symbol,
  previewRow = null,
  onBack,
  watchlistSymbols = [],
  watchlistSet = null,
  onToggleWatchlist,
  paperCash = null,
  positionsBySymbol = null,
  onOpenOrder,
  onOrderSuccess,
  onRequireAuth
}) {
  const [analysis, setAnalysis] = useState(null);
  const [timeframe, setTimeframe] = useState('1W');
  const [candles, setCandles] = useState([]);
  const [chartIndicators, setChartIndicators] = useState({});
  const [chartLoading, setChartLoading] = useState(false);
  const [orderBook, setOrderBook] = useState(null);
  const [news, setNews] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [riskAmount, setRiskAmount] = useState('10000');
  const [planResult, setPlanResult] = useState(null);
  const [saveMessage, setSaveMessage] = useState('');

  const chartCacheRef = useRef(new Map());
  const chartReqIdRef = useRef(0);

  // Paper trading quick box (uses the exact same unified executor & default qty 10)
  const [paperQty, setPaperQty] = useState(String(DEFAULT_ORDER_QTY));
  const [paperSubmitting, setPaperSubmitting] = useState(false);
  const [paperMsg, setPaperMsg] = useState('');
  const [paperErr, setPaperErr] = useState('');

  const heldQty = positionsBySymbol?.get?.(symbol)?.quantity || 0;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setCandles([]);
    setChartIndicators({});
    setPlanResult(null);
    setSaveMessage('');
    setPaperMsg('');
    setPaperErr('');
    setPaperQty(String(DEFAULT_ORDER_QTY));
    setTimeframe('1W');
    chartReqIdRef.current += 1;

    // Single round-trip for analysis + 1W chart + indicators
    api.getStockAnalysis(symbol, { includeChart: true })
      .then((a) => {
        if (!active) return;
        setAnalysis(a);
        const wCandles = a?.chart?.candles || [];
        const wIndicators = a?.chart?.indicators || {};
        setCandles(wCandles);
        setChartIndicators(wIndicators);
        if (wCandles.length > 0) {
          chartCacheRef.current.set(`${symbol}:1W`, { candles: wCandles, indicators: wIndicators });
        }
        setPlanResult(a.tradePlan || null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    // Non-blocking capability checks (never delay main detail/chart render)
    api.getOrderBook(symbol).then((ob) => { if (active) setOrderBook(ob); }).catch(() => {});
    api.getNews(symbol).then((nw) => { if (active) setNews(nw); }).catch(() => {});

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  async function handleTimeframeChange(tf) {
    setTimeframe(tf);
    const cacheKey = `${symbol}:${tf}`;
    const cached = chartCacheRef.current.get(cacheKey);
    if (cached) {
      setCandles(cached.candles);
      setChartIndicators(cached.indicators);
      setChartLoading(false);
      return;
    }

    const reqId = ++chartReqIdRef.current;
    setChartLoading(true);
    try {
      const c = await api.getStockCandles(symbol, tf, 24);
      if (reqId !== chartReqIdRef.current) return;
      const nextCandles = c.candles || [];
      const nextIndicators = c.indicators || {};
      chartCacheRef.current.set(cacheKey, { candles: nextCandles, indicators: nextIndicators });
      setCandles(nextCandles);
      setChartIndicators(nextIndicators);
    } catch (err) {
      if (reqId !== chartReqIdRef.current) return;
      setSaveMessage(`Chart load error: ${err.message}`);
    } finally {
      if (reqId === chartReqIdRef.current) setChartLoading(false);
    }
  }

  async function handlePaperTrade(side) {
    if (!user?.uid) {
      onRequireAuth?.('login');
      return;
    }
    setPaperMsg('');
    setPaperErr('');
    setPaperSubmitting(true);
    try {
      const res = await submitUnifiedPaperOrder({
        user,
        symbol,
        side,
        quantity: paperQty,
        fallbackPrice: analysis?.quote?.ltp ?? analysis?.classification?.close ?? previewRow?.weeklyClose ?? null
      });
      setPaperMsg(res.message);
      onOrderSuccess?.(res);
    } catch (err) {
      setPaperErr(err.message);
    } finally {
      setPaperSubmitting(false);
    }
  }

  function handleHeaderOrder(side) {
    if (!user?.uid) {
      onRequireAuth?.('login');
      return;
    }
    const hintPrice = analysis?.quote?.ltp ?? analysis?.classification?.close ?? previewRow?.weeklyClose ?? null;
    if (onOpenOrder) {
      onOpenOrder({ symbol, side, hintPrice });
    } else {
      handlePaperTrade(side);
    }
  }

  const inWatchlist = watchlistSet instanceof Set ? watchlistSet.has(symbol) : watchlistSymbols.includes(symbol);

  async function handleCalcPlan(e) {
    e.preventDefault();
    setSaveMessage('');
    const num = Number(riskAmount);
    if (!Number.isFinite(num) || num <= 0) return;
    try {
      const res = await api.calcTradePlan(symbol, num, true);
      setPlanResult(res.plan);
    } catch (err) {
      setSaveMessage(`Error: ${err.message}`);
    }
  }

  async function handleSavePlan() {
    if (!planResult?.available) return;
    try {
      await api.saveTradePlan({
        symbol,
        triggerLevel: planResult.triggerLevel,
        stopReference: planResult.stopReference,
        riskPerShare: planResult.riskPerShare,
        userRiskAmount: planResult.userRiskAmount,
        totalShares: planResult.totalShares,
        notes: `Stage: ${analysis?.classification?.stage || 'N/A'}`
      });
      setSaveMessage('Saved to research trade-plan journal.');
    } catch (err) {
      setSaveMessage(`Error: ${err.message}`);
    }
  }

  if (loading && previewRow) {
    return (
      <div className="detail-view">
        <div className="detail-header">
          <div>
            <button className="btn btn-secondary" onClick={onBack}>← Back to Screener</button>
            <h2 className="detail-title">
              {symbol}{' '}
              <span className={`badge badge-${(previewRow.action || 'avoid').toLowerCase()}`}>
                {previewRow.action || 'N/A'}
              </span>
            </h2>
            <p className="muted">
              Completed wk: <strong>{previewRow.asOfTimestamp || 'N/A'}</strong> | Wk Close:{' '}
              <strong>{previewRow.weeklyClose !== null && previewRow.weeklyClose !== undefined ? `₹${previewRow.weeklyClose}` : 'N/A'}</strong> | Loading chart &amp; metadata...
            </p>
          </div>
          <div className="detail-header-actions">
            <button
              type="button"
              className="btn btn-buy"
              onClick={() => handleHeaderOrder('BUY')}
            >
              Buy
            </button>
            <button
              type="button"
              className="btn btn-sell"
              onClick={() => handleHeaderOrder('SELL')}
            >
              Sell
            </button>
            <button className="btn" onClick={() => onToggleWatchlist(symbol)}>
              {inWatchlist ? '★ In Watchlist' : '☆ Add to Watchlist'}
            </button>
          </div>
        </div>

        <div className="summary-grid">
          <div className="kpi-card">
            <div className="kpi-label">Weinstein Stage</div>
            <div className="kpi-value">{previewRow.stage?.replaceAll('_', ' ') || 'N/A'}</div>
            <div className="kpi-sub">Coverage: {previewRow.coveragePct ?? 0}%</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Score</div>
            <div className="kpi-value">{previewRow.score ?? 'N/A'} / 100</div>
            <div className="kpi-sub">Score coverage: {previewRow.coveragePct ?? 0}%</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">MA30 / Slope (4w)</div>
            <div className="kpi-value">{previewRow.ma30?.toFixed(2) ?? 'N/A'}</div>
            <div className="kpi-sub">
              {previewRow.slopePct !== null && previewRow.slopePct !== undefined ? `${previewRow.slopePct}% (${previewRow.slopeDirection})` : 'N/A'}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Mansfield RS / Vol Ratio</div>
            <div className="kpi-value">{previewRow.mansfieldRs !== null && previewRow.mansfieldRs !== undefined ? `${previewRow.mansfieldRs}%` : 'N/A'}</div>
            <div className="kpi-sub">Vol ratio: {previewRow.volumeRatio !== null && previewRow.volumeRatio !== undefined ? `${previewRow.volumeRatio}x` : 'N/A'}</div>
          </div>
        </div>

        <div className="panel">
          <h3>Interactive Chart &amp; Indicators (Weinstein Stage View)</h3>
          <div className="chart-loading">Loading {symbol} weekly chart &amp; indicators...</div>
        </div>
      </div>
    );
  }
  if (loading) return <div className="panel">Loading {symbol} analysis from yfinance...</div>;
  if (error) return <div className="panel error-box">Failed to load {symbol}: {error}</div>;
  if (!analysis) return null;

  const { classification, scoring, quote, dataStatus, stageHistory } = analysis;
  const ma = classification?.indicators?.ma;
  const rs = classification?.indicators?.rs;
  const vol = classification?.indicators?.volume;

  if (!user && classification?.stage === 'STAGE_1_TO_2_TRANSITION') {
    return (
      <div className="detail-view">
        <button className="btn btn-secondary" onClick={onBack} style={{ marginBottom: 12 }}>← Back to Screener</button>
        <div className="panel locked-panel">
          <div className="lock-icon">🔒</div>
          <h3>{symbol} — 1→2 Transition Breakout (Sign In Required)</h3>
          <p className="muted">
            Stage 1→2 Transition breakout candidates are exclusive to signed-in users. Sign in or create a free account to unlock full analysis, watchlist, and paper trading.
          </p>
          <div className="lock-actions">
            <button className="btn" type="button" onClick={() => onRequireAuth?.('login')}>Sign In</button>
            <button className="btn btn-secondary" type="button" onClick={() => onRequireAuth?.('signup')}>Create Account</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="detail-view">
      <div className="detail-header">
        <div>
          <button className="btn btn-secondary" onClick={onBack}>← Back to Screener</button>
          <h2 className="detail-title">
            {symbol}{' '}
            {quote?.name && quote.name !== symbol && <span className="muted" style={{ fontSize: '15px', fontWeight: 400 }}>— {quote.name}</span>}{' '}
            <span className={`badge badge-${(scoring?.action || 'avoid').toLowerCase()}`}>
              {scoring?.action || 'N/A'}
            </span>
          </h2>
          <p className="muted">
            Sector: <strong>{quote?.sector || 'N/A'}</strong> | Market Cap:{' '}
            <strong>{quote?.marketCapCr ? `₹${Number(quote.marketCapCr).toLocaleString('en-IN')} Cr` : 'N/A'}</strong>{' '}
            {quote?.capTier ? `(${quote.capTier.replace('_', ' ')})` : ''} | Completed wk: <strong>{classification?.asOfTimestamp || 'N/A'}</strong> | LTP (delayed):{' '}
            <strong>{quote?.ltp ?? 'N/A'}</strong> ({quote?.percentChange !== null && quote?.percentChange !== undefined ? `${quote.percentChange}%` : 'N/A'})
          </p>
        </div>
        <div className="detail-header-actions">
          <button
            type="button"
            className="btn btn-buy"
            onClick={() => handleHeaderOrder('BUY')}
          >
            Buy
          </button>
          <button
            type="button"
            className="btn btn-sell"
            onClick={() => handleHeaderOrder('SELL')}
          >
            Sell
          </button>
          <button className="btn" onClick={() => onToggleWatchlist(symbol)}>
            {inWatchlist ? '★ In Watchlist' : '☆ Add to Watchlist'}
          </button>
        </div>
      </div>

      <div className="summary-grid">
        <div className="kpi-card">
          <div className="kpi-label">Weinstein Stage</div>
          <div className="kpi-value">{classification?.stage?.replaceAll('_', ' ')}</div>
          <div className="kpi-sub">Coverage: {classification?.coveragePct ?? 0}%</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Score</div>
          <div className="kpi-value">{scoring?.normalizedScore ?? 'N/A'} / 100</div>
          <div className="kpi-sub">Score coverage: {scoring?.scoreCoveragePct ?? 0}%</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">MA30 / Slope (4w)</div>
          <div className="kpi-value">{ma?.ma30?.toFixed(2) ?? 'N/A'}</div>
          <div className="kpi-sub">
            {ma?.slopePct !== null && ma?.slopePct !== undefined ? `${ma.slopePct}% (${ma.slopeDirection})` : 'N/A'}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Mansfield RS / Vol Ratio</div>
          <div className="kpi-value">{rs?.mansfieldRs !== null && rs?.mansfieldRs !== undefined ? `${rs.mansfieldRs}%` : 'N/A'}</div>
          <div className="kpi-sub">Vol ratio: {vol?.volumeRatio !== null && vol?.volumeRatio !== undefined ? `${vol.volumeRatio}x` : 'N/A'}</div>
        </div>
      </div>

      {scoring?.hardBlocks?.length > 0 && (
        <div className="panel warn-box">
          <strong>Hard Blocks Active:</strong> {scoring.hardBlocks.join(' | ')}
        </div>
      )}

      <div className="panel">
        <h3>Interactive Chart &amp; Indicators (Weinstein Stage View)</h3>
        <WeeklyChart
          candles={candles}
          indicators={chartIndicators}
          mansfieldRsSeries={rs?.series || []}
          baseHigh={classification?.baseHigh ?? null}
          baseLow={classification?.baseLow ?? null}
          timeframe={timeframe}
          onTimeframeChange={handleTimeframeChange}
          loading={chartLoading}
          dataStatus={dataStatus}
        />
      </div>

      <div className="panel paper-box">
        <h3>Paper Trade {symbol} (Dummy Money Only)</h3>
        {!user ? (
          <div className="inline-form">
            <span className="muted small">Sign in to paper trade {symbol} with dummy cash (saved in Firebase).</span>
            <button className="btn" type="button" onClick={() => onRequireAuth?.('login')}>Sign In to Trade</button>
          </div>
        ) : (
          <>
            <p className="muted small">
              Virtual Cash: <strong>{formatInr(paperCash)}</strong> | Held: <strong>{heldQty} shares</strong> | Est. Price: <strong>{formatInr(quote?.ltp ?? classification?.close)}</strong> | Executed at delayed yfinance quote (no real money).
            </p>
            <div className="inline-form">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                Quantity:
                <button
                  type="button"
                  className="btn btn-secondary qty-step-btn"
                  disabled={paperSubmitting || Number(paperQty) <= 1}
                  onClick={() => setPaperQty(String(Math.max(1, (Math.floor(Number(paperQty)) || DEFAULT_ORDER_QTY) - 1)))}
                >
                  −
                </button>
                <input
                  type="number"
                  min="1"
                  step="1"
                  style={{ width: 84 }}
                  value={paperQty}
                  onChange={(e) => setPaperQty(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary qty-step-btn"
                  disabled={paperSubmitting}
                  onClick={() => setPaperQty(String((Math.floor(Number(paperQty)) || 0) + 1))}
                >
                  +
                </button>
              </label>
              <button
                className="btn btn-buy"
                type="button"
                disabled={paperSubmitting}
                onClick={() => handlePaperTrade('BUY')}
              >
                {paperSubmitting ? 'Processing...' : `Paper BUY (${Math.max(0, Math.floor(Number(paperQty)) || 0)})`}
              </button>
              <button
                className="btn btn-sell"
                type="button"
                disabled={paperSubmitting}
                onClick={() => handlePaperTrade('SELL')}
              >
                {paperSubmitting ? 'Processing...' : `Paper SELL (${Math.max(0, Math.floor(Number(paperQty)) || 0)})`}
              </button>
              {(quote?.ltp ?? classification?.close) && Number(paperQty) > 0 && (
                <span className="small muted tabular">
                  Est. Value: <strong>{formatInr((quote?.ltp ?? classification?.close) * Math.floor(Number(paperQty)))}</strong>
                </span>
              )}
            </div>
            {paperErr && <div className="error-inline" style={{ marginBottom: 0 }}>{paperErr}</div>}
            {paperMsg && <div className="panel ok-box small" style={{ padding: '8px 12px', marginBottom: 0 }}>{paperMsg}</div>}
          </>
        )}
      </div>

      <div className="two-col">
        <div className="panel">
          <h3>Rule Evidence (Machine-Readable)</h3>
          <table className="data-table">
            <thead>
              <tr>
                <th>Rule</th>
                <th>Status</th>
                <th>Actual</th>
                <th>Expected</th>
              </tr>
            </thead>
            <tbody>
              {(classification?.evidence || []).map((ev) => (
                <tr key={ev.ruleId}>
                  <td>
                    <strong>{ev.ruleId}</strong>
                    <div className="muted small">{ev.reason}</div>
                  </td>
                  <td><span className={`pill pill-${ev.status.toLowerCase().replace('/', '')}`}>{ev.status}</span></td>
                  <td>{ev.actual}</td>
                  <td>{ev.expected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          <h3>Score Breakdown</h3>
          <table className="data-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Status</th>
                <th>Earned / Max</th>
                <th>Actual</th>
              </tr>
            </thead>
            <tbody>
              {(scoring?.components || []).map((c) => (
                <tr key={c.id}>
                  <td>{c.label}</td>
                  <td><span className={`pill pill-${c.status.toLowerCase().replace('/', '')}`}>{c.status}</span></td>
                  <td>{c.earned === null ? 'N/A' : c.earned} / {c.weight}</td>
                  <td className="small">{c.actual}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <h3>Research-Only Trade Plan Calculator</h3>
        <p className="muted small">
          Educational planning only — no broker execution, no order placement, no invented account balance.
        </p>
        <form className="inline-form" onSubmit={handleCalcPlan}>
          <label>
            Max Risk Amount (₹):{' '}
            <input
              type="number"
              min="1"
              step="100"
              value={riskAmount}
              onChange={(e) => setRiskAmount(e.target.value)}
            />
          </label>
          <button className="btn" type="submit">Calculate Plan</button>
          {planResult?.available && (
            <button className="btn btn-secondary" type="button" onClick={handleSavePlan}>
              Save to Journal
            </button>
          )}
        </form>
        {saveMessage && <p className="small muted">{saveMessage}</p>}

        {planResult?.available ? (
          <div className="plan-grid">
            <div><span className="muted">Trigger Level:</span> <strong>₹{planResult.triggerLevel}</strong></div>
            <div><span className="muted">Structural Invalidation:</span> <strong>₹{planResult.structuralInvalidation}</strong></div>
            <div><span className="muted">Stop Reference:</span> <strong>₹{planResult.stopReference}</strong></div>
            <div><span className="muted">Risk / Share:</span> <strong>₹{planResult.riskPerShare} ({planResult.riskPct}%)</strong></div>
            <div><span className="muted">Position Size:</span> <strong>{planResult.totalShares ?? 'Enter risk'} shares</strong></div>
            <div><span className="muted">Capital Required:</span> <strong>{planResult.capitalRequired ? `₹${planResult.capitalRequired.toLocaleString('en-IN')}` : 'N/A'}</strong></div>
            {planResult.tranches && (
              <div className="tranche-box">
                {planResult.tranches.map((t) => (
                  <div key={t.label}>{t.label}: <strong>{t.shares} shares</strong> @ ₹{t.entryReference}</div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="muted">{planResult?.reason || 'N/A'}</p>
        )}
      </div>

      <div className="two-col">
        <div className="panel muted-panel">
          <h3>Order Book / Market Depth</h3>
          <p className="muted">{orderBook?.reason || 'Not provided by configured NSE MCP.'}</p>
        </div>
        <div className="panel muted-panel">
          <h3>News &amp; Corporate Announcements</h3>
          <p className="muted">{news?.reason || 'Not provided by configured NSE MCP.'}</p>
        </div>
      </div>

      {stageHistory?.length > 0 && (
        <div className="panel">
          <h3>Recorded Stage History (Completed Weekly Candles)</h3>
          <table className="data-table">
            <thead><tr><th>Week Ending</th><th>Stage</th><th>Score</th></tr></thead>
            <tbody>
              {stageHistory.map((h) => (
                <tr key={h.asOfTimestamp}>
                  <td>{h.asOfTimestamp}</td>
                  <td>{h.stage}</td>
                  <td>{h.score ?? 'N/A'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
