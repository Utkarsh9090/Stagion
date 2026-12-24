import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { executeUserPaperOrder, getUserPaperPortfolio } from '../services/userDb.js';
import WeeklyChart from './WeeklyChart.jsx';

export default function StockDetail({
  user = null,
  symbol,
  onBack,
  watchlistSymbols = [],
  onToggleWatchlist,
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

  // Paper trading quick box
  const [paperQty, setPaperQty] = useState('10');
  const [paperMsg, setPaperMsg] = useState('');
  const [paperCash, setPaperCash] = useState(null);
  const [heldQty, setHeldQty] = useState(0);

  async function refreshPaperSnapshot() {
    if (!user?.uid) {
      setPaperCash(null);
      setHeldQty(0);
      return;
    }
    try {
      const pf = await getUserPaperPortfolio(user.uid);
      setPaperCash(pf.cashBalance);
      const pos = (pf.positions || []).find((p) => p.symbol === symbol);
      setHeldQty(pos ? pos.quantity : 0);
    } catch {
      // non-fatal
    }
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setPlanResult(null);
    setSaveMessage('');
    setPaperMsg('');
    setTimeframe('1W');

    Promise.all([
      api.getStockAnalysis(symbol),
      api.getStockCandles(symbol, '1W', 24),
      api.getOrderBook(symbol),
      api.getNews(symbol)
    ])
      .then(([a, c, ob, nw]) => {
        if (!active) return;
        setAnalysis(a);
        setCandles(c.candles || []);
        setChartIndicators(c.indicators || {});
        setOrderBook(ob);
        setNews(nw);
        setPlanResult(a.tradePlan || null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    refreshPaperSnapshot();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  async function handleTimeframeChange(tf) {
    setTimeframe(tf);
    setChartLoading(true);
    try {
      const c = await api.getStockCandles(symbol, tf, 24);
      setCandles(c.candles || []);
      setChartIndicators(c.indicators || {});
    } catch (err) {
      setSaveMessage(`Chart load error: ${err.message}`);
    } finally {
      setChartLoading(false);
    }
  }

  async function handlePaperTrade(side) {
    if (!user?.uid) {
      onRequireAuth?.('login');
      return;
    }
    setPaperMsg('');
    const qty = Math.floor(Number(paperQty));
    if (!Number.isFinite(qty) || qty <= 0) {
      setPaperMsg('Enter a valid positive whole number quantity.');
      return;
    }
    try {
      const q = await api.getStockQuote(symbol);
      const px = q?.price ?? analysis?.quote?.ltp ?? analysis?.classification?.close;
      if (!px) throw new Error('Unable to determine current price.');
      const res = await executeUserPaperOrder(user.uid, { symbol, side, quantity: qty, price: px });
      setPaperMsg(
        `Paper ${side} saved to Firebase: ${res.order.quantity} ${symbol} @ ₹${res.order.price} (Dummy money)`
      );
      await refreshPaperSnapshot();
    } catch (err) {
      setPaperMsg(`Error: ${err.message}`);
    }
  }

  const inWatchlist = watchlistSymbols.includes(symbol);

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
        <button className="btn" onClick={() => onToggleWatchlist(symbol)}>
          {inWatchlist ? '★ In Watchlist' : '☆ Add to Watchlist'}
        </button>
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
              Virtual Cash: <strong>{paperCash !== null ? `₹${Number(paperCash).toLocaleString('en-IN')}` : 'N/A'}</strong> | Held: <strong>{heldQty} shares</strong> | Executed at delayed yfinance quote (no real money).
            </p>
            <div className="inline-form">
              <label>
                Quantity:{' '}
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={paperQty}
                  onChange={(e) => setPaperQty(e.target.value)}
                />
              </label>
              <button className="btn btn-buy" type="button" onClick={() => handlePaperTrade('BUY')}>
                Paper BUY
              </button>
              <button className="btn btn-sell" type="button" onClick={() => handlePaperTrade('SELL')}>
                Paper SELL
              </button>
            </div>
            {paperMsg && <p className="small">{paperMsg}</p>}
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
