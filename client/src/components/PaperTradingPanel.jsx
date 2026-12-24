import { useEffect, useState } from 'react';
import { api } from '../api.js';
import {
  executeUserPaperOrder,
  getUserPaperPortfolio,
  resetUserPaperAccount
} from '../services/userDb.js';

function fmtInr(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return `₹${Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function PaperTradingPanel({ user = null, onOpenStock, onRequireAuth }) {
  const [portfolio, setPortfolio] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');

  const [symbol, setSymbol] = useState('');
  const [side, setSide] = useState('BUY');
  const [quantity, setQuantity] = useState('10');
  const [submitting, setSubmitting] = useState(false);
  const [resetCash, setResetCash] = useState('1000000');

  async function loadPortfolio() {
    if (!user?.uid) {
      setPortfolio(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const pf = await getUserPaperPortfolio(user.uid);
      let totalInvested = 0;
      let totalMarketValue = 0;

      const enrichedPositions = await Promise.all(
        (pf.positions || []).map(async (pos) => {
          let currentPrice = null;
          try {
            const q = await api.getStockQuote(pos.symbol);
            currentPrice = q?.price ?? null;
          } catch {
            currentPrice = null;
          }
          const investedValue = Number((pos.quantity * pos.avgBuyPrice).toFixed(2));
          totalInvested += investedValue;
          const marketValue = currentPrice !== null ? Number((pos.quantity * currentPrice).toFixed(2)) : null;
          if (marketValue !== null) totalMarketValue += marketValue;
          const unrealizedPnl = marketValue !== null ? Number((marketValue - investedValue).toFixed(2)) : null;
          const unrealizedPnlPct = unrealizedPnl !== null && investedValue > 0
            ? Number(((unrealizedPnl / investedValue) * 100).toFixed(2))
            : null;
          return { ...pos, currentPrice, investedValue, marketValue, unrealizedPnl, unrealizedPnlPct };
        })
      );

      setPortfolio({
        ...pf,
        positions: enrichedPositions,
        totalInvested: Number(totalInvested.toFixed(2)),
        totalMarketValue: Number(totalMarketValue.toFixed(2)),
        totalEquity: Number((pf.cashBalance + totalMarketValue).toFixed(2)),
        totalUnrealizedPnl: Number((totalMarketValue - totalInvested).toFixed(2))
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPortfolio();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  if (!user) {
    return (
      <div className="panel locked-panel">
        <div className="lock-icon">🔒</div>
        <h3>Paper Trading (Dummy Money) — Sign In Required</h3>
        <p className="muted">
          Sign in or create an account to practice buying and selling NSE stocks with virtual cash. Your positions and trade history are saved privately in Firebase for learning and backtesting.
        </p>
        <div className="lock-actions">
          <button className="btn" type="button" onClick={() => onRequireAuth?.('login')}>Sign In</button>
          <button className="btn btn-secondary" type="button" onClick={() => onRequireAuth?.('signup')}>Create Account</button>
        </div>
      </div>
    );
  }

  async function handleOrder(e) {
    e.preventDefault();
    setMessage('');
    setError(null);
    setSubmitting(true);
    try {
      const cleanSym = symbol.trim().toUpperCase().replace(/\.NS$/, '');
      const q = await api.getStockQuote(cleanSym);
      if (q?.price === null || q?.price === undefined) {
        throw new Error(`Could not fetch current price for ${cleanSym} from yfinance.`);
      }
      const res = await executeUserPaperOrder(user.uid, {
        symbol: cleanSym,
        side,
        quantity: Number(quantity),
        price: q.price
      });
      setMessage(
        `Paper ${res.order.side} saved to Firebase: ${res.order.quantity} ${res.order.symbol} @ ${fmtInr(res.order.price)} (Dummy money)`
      );
      setSymbol('');
      await loadPortfolio();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickSell(pos) {
    setMessage('');
    setError(null);
    try {
      const q = await api.getStockQuote(pos.symbol);
      const px = q?.price ?? pos.currentPrice;
      if (!px) throw new Error(`Could not fetch current price for ${pos.symbol}.`);
      const res = await executeUserPaperOrder(user.uid, {
        symbol: pos.symbol,
        side: 'SELL',
        quantity: pos.quantity,
        price: px,
        note: 'Closed full position'
      });
      setMessage(
        `Paper SELL saved: ${res.order.quantity} ${res.order.symbol} @ ${fmtInr(res.order.price)} | P&L: ${fmtInr(res.order.realizedPnl)}`
      );
      await loadPortfolio();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleReset() {
    const val = Number(resetCash);
    if (!Number.isFinite(val) || val < 1000) return;
    setError(null);
    setMessage('');
    try {
      await resetUserPaperAccount(user.uid, val);
      setMessage(`Paper account reset to ${fmtInr(val)} virtual cash.`);
      await loadPortfolio();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="paper-view">
      <div className="panel warn-box">
        <strong>PAPER TRADING SIMULATOR (DUMMY MONEY ONLY)</strong> — Stored privately in Firebase for <strong>{user.email}</strong>. Priced against delayed Yahoo Finance (yfinance) quotes. No real orders are ever placed.
      </div>

      {error && <div className="panel error-box">{error}</div>}
      {message && <div className="panel ok-box">{message}</div>}

      <div className="summary-grid">
        <div className="kpi-card">
          <div className="kpi-label">Virtual Cash Available</div>
          <div className="kpi-value">{fmtInr(portfolio?.cashBalance)}</div>
          <div className="kpi-sub">Starting: {fmtInr(portfolio?.startingCash)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Invested / Market Value</div>
          <div className="kpi-value">{fmtInr(portfolio?.totalMarketValue)}</div>
          <div className="kpi-sub">Invested: {fmtInr(portfolio?.totalInvested)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Total Equity</div>
          <div className="kpi-value">{fmtInr(portfolio?.totalEquity)}</div>
          <div className="kpi-sub">Cash + Open Positions</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Unrealized / Realized P&amp;L</div>
          <div className={`kpi-value ${(portfolio?.totalUnrealizedPnl ?? 0) >= 0 ? 'pos' : 'neg'}`}>
            {fmtInr(portfolio?.totalUnrealizedPnl)}
          </div>
          <div className="kpi-sub">
            Realized:{' '}
            <span className={(portfolio?.realizedPnl ?? 0) >= 0 ? 'pos' : 'neg'}>
              {fmtInr(portfolio?.realizedPnl)}
            </span>
          </div>
        </div>
      </div>

      <div className="panel">
        <h3>Place Paper Order (Dummy Money)</h3>
        <form className="inline-form" onSubmit={handleOrder}>
          <input
            type="text"
            placeholder="NSE Symbol (e.g. TCS)"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            required
          />
          <select value={side} onChange={(e) => setSide(e.target.value)}>
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
          </select>
          <input
            type="number"
            min="1"
            step="1"
            placeholder="Qty"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            required
          />
          <button className="btn" type="submit" disabled={submitting}>
            {submitting ? 'Executing...' : `Paper ${side}`}
          </button>
          <button className="btn btn-secondary" type="button" onClick={loadPortfolio} disabled={loading}>
            Refresh Prices
          </button>
        </form>
      </div>

      <div className="panel">
        <h3>Open Positions ({portfolio?.positions?.length || 0})</h3>
        {!portfolio?.positions?.length ? (
          <p className="muted">No open paper positions yet. Buy a stock above or from any Stock Detail page.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Qty</th>
                  <th>Avg Buy</th>
                  <th>Current LTP</th>
                  <th>Invested</th>
                  <th>Market Value</th>
                  <th>Unrealized P&amp;L</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {portfolio.positions.map((pos) => (
                  <tr key={pos.symbol}>
                    <td>
                      <button className="symbol-btn" onClick={() => onOpenStock(pos.symbol)}>
                        {pos.symbol}
                      </button>
                    </td>
                    <td>{pos.quantity}</td>
                    <td>{fmtInr(pos.avgBuyPrice)}</td>
                    <td>{fmtInr(pos.currentPrice)}</td>
                    <td>{fmtInr(pos.investedValue)}</td>
                    <td>{fmtInr(pos.marketValue)}</td>
                    <td className={(pos.unrealizedPnl ?? 0) >= 0 ? 'pos' : 'neg'}>
                      {fmtInr(pos.unrealizedPnl)} ({pos.unrealizedPnlPct ?? 'N/A'}%)
                    </td>
                    <td>
                      <button className="btn btn-secondary small" onClick={() => handleQuickSell(pos)}>
                        Sell All
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Paper Trade History ({portfolio?.orders?.length || 0})</h3>
        {!portfolio?.orders?.length ? (
          <p className="muted">No paper orders executed yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Side</th>
                  <th>Symbol</th>
                  <th>Qty</th>
                  <th>Fill Price</th>
                  <th>Total Value</th>
                  <th>Realized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {portfolio.orders.map((o) => (
                  <tr key={o.id}>
                    <td className="small muted">{new Date(o.executedAt).toLocaleString()}</td>
                    <td>
                      <span className={`pill ${o.side === 'BUY' ? 'pill-pass' : 'pill-fail'}`}>{o.side}</span>
                    </td>
                    <td><strong>{o.symbol}</strong></td>
                    <td>{o.quantity}</td>
                    <td>{fmtInr(o.price)}</td>
                    <td>{fmtInr(o.totalValue)}</td>
                    <td className={o.realizedPnl === null ? '' : o.realizedPnl >= 0 ? 'pos' : 'neg'}>
                      {o.realizedPnl === null ? '—' : fmtInr(o.realizedPnl)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel muted-panel">
        <h3>Reset Virtual Account</h3>
        <div className="inline-form">
          <label>
            New Starting Dummy Cash (₹):{' '}
            <input
              type="number"
              min="1000"
              step="10000"
              value={resetCash}
              onChange={(e) => setResetCash(e.target.value)}
            />
          </label>
          <button className="btn btn-secondary" type="button" onClick={handleReset}>
            Reset Account
          </button>
        </div>
      </div>
    </div>
  );
}
