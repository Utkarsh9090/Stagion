import { useEffect, useState } from 'react';
import { api } from '../api.js';
import {
  DEFAULT_ORDER_QTY,
  formatInr,
  submitUnifiedPaperOrder
} from '../services/paperOrderHelper.js';

export default function PaperOrderModal({
  user,
  symbol,
  initialSide = 'BUY',
  hintPrice = null,
  cashBalance = null,
  heldQty = 0,
  onClose,
  onSuccess
}) {
  const [side, setSide] = useState(initialSide === 'SELL' ? 'SELL' : 'BUY');
  const [quantity, setQuantity] = useState(String(DEFAULT_ORDER_QTY));
  const [livePrice, setLivePrice] = useState(
    hintPrice !== null && hintPrice !== undefined && Number(hintPrice) > 0 ? Number(hintPrice) : null
  );
  const [priceLoading, setPriceLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Fetch latest delayed quote in background while immediately showing hintPrice
  useEffect(() => {
    let active = true;
    setPriceLoading(true);
    api.getStockQuote(symbol)
      .then((q) => {
        if (!active) return;
        if (q?.price !== null && q?.price !== undefined && Number(q.price) > 0) {
          setLivePrice(Number(q.price));
        }
      })
      .catch(() => {
        // Keep hintPrice if quote fetch fails
      })
      .finally(() => {
        if (active) setPriceLoading(false);
      });
    return () => {
      active = false;
    };
  }, [symbol]);

  // Close on Escape key
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape' && !submitting) onClose?.();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  const parsedQty = Math.floor(Number(quantity));
  const validQty = Number.isFinite(parsedQty) && parsedQty > 0;
  const estTotal = validQty && livePrice ? parsedQty * livePrice : null;

  const insufficientCash =
    side === 'BUY' && estTotal !== null && cashBalance !== null && estTotal > cashBalance;
  const insufficientShares =
    side === 'SELL' && validQty && parsedQty > heldQty;

  function adjustQty(delta) {
    const base = validQty ? parsedQty : 0;
    const next = Math.max(1, base + delta);
    setQuantity(String(next));
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!validQty) {
      setError('Enter a valid positive whole number quantity.');
      return;
    }
    if (insufficientShares) {
      setError(`Insufficient shares to sell. Held ${heldQty}, tried to sell ${parsedQty}.`);
      return;
    }
    if (insufficientCash) {
      setError(`Insufficient dummy cash. Need ${formatInr(estTotal)}, available ${formatInr(cashBalance)}.`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitUnifiedPaperOrder({
        user,
        symbol,
        side,
        quantity: parsedQty,
        fallbackPrice: livePrice
      });
      onSuccess?.(res);
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Paper ${side} ${symbol}`}
      onClick={() => !submitting && onClose?.()}
    >
      <div className={`auth-card order-modal-card stg-order-modal ${side === 'BUY' ? 'is-buy' : 'is-sell'}`} onClick={(e) => e.stopPropagation()}>
        <div className={`stg-order-header ${side === 'BUY' ? 'is-buy' : 'is-sell'}`}>
          <div>
            <h2>
              {side} {symbol} <span className="stg-order-exch">NSE</span>
            </h2>
            <p className="stg-order-sub">
              Paper Order (Dummy Money) • {livePrice ? formatInr(livePrice) : (priceLoading ? 'Loading...' : 'N/A')}
            </p>
          </div>
          <button
            type="button"
            className="stg-order-close"
            aria-label="Close"
            onClick={() => !submitting && onClose?.()}
          >
            ×
          </button>
        </div>

        <div className="stg-order-body">

        <div className="auth-switch order-side-switch">
          <button
            type="button"
            className={side === 'BUY' ? 'active side-buy' : ''}
            onClick={() => { setSide('BUY'); setError(''); }}
          >
            BUY
          </button>
          <button
            type="button"
            className={side === 'SELL' ? 'active side-sell' : ''}
            onClick={() => { setSide('SELL'); setError(''); }}
          >
            SELL
          </button>
        </div>

        <div className="order-meta-grid">
          <div className="order-meta-box">
            <span className="small muted">Est. Price</span>
            <strong className="tabular">
              {livePrice ? formatInr(livePrice) : (priceLoading ? 'Loading...' : 'N/A')}
            </strong>
          </div>
          <div className="order-meta-box">
            <span className="small muted">Virtual Cash</span>
            <strong className="tabular">{formatInr(cashBalance)}</strong>
          </div>
          <div className="order-meta-box">
            <span className="small muted">Shares Held</span>
            <strong className="tabular">{heldQty}</strong>
          </div>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <label>
            <span>Quantity (default {DEFAULT_ORDER_QTY})</span>
            <div className="qty-control-row">
              <button
                type="button"
                className="btn btn-secondary qty-step-btn"
                onClick={() => adjustQty(-1)}
                disabled={submitting || (validQty && parsedQty <= 1)}
              >
                −
              </button>
              <input
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(e) => { setQuantity(e.target.value); setError(''); }}
                autoFocus
                required
              />
              <button
                type="button"
                className="btn btn-secondary qty-step-btn"
                onClick={() => adjustQty(1)}
                disabled={submitting}
              >
                +
              </button>
            </div>
          </label>

          <div className="qty-presets">
            {[1, 5, 10, 25, 50].map((preset) => (
              <button
                key={preset}
                type="button"
                className={`chip-btn ${parsedQty === preset ? 'active' : ''}`}
                onClick={() => { setQuantity(String(preset)); setError(''); }}
              >
                {preset}
              </button>
            ))}
            {side === 'SELL' && heldQty > 0 && (
              <button
                type="button"
                className={`chip-btn ${parsedQty === heldQty ? 'active' : ''}`}
                onClick={() => { setQuantity(String(heldQty)); setError(''); }}
              >
                Max ({heldQty})
              </button>
            )}
          </div>

          <div className="order-summary-row">
            <span className="muted">Estimated Order Value</span>
            <strong className="tabular">{estTotal !== null ? formatInr(estTotal) : 'N/A'}</strong>
          </div>

          {(insufficientCash || insufficientShares) && !error && (
            <div className="error-inline" style={{ marginBottom: 0 }}>
              {insufficientCash
                ? `Insufficient dummy cash. Need ${formatInr(estTotal)}, available ${formatInr(cashBalance)}.`
                : `Insufficient shares to sell. Held ${heldQty}, tried to sell ${parsedQty}.`}
            </div>
          )}

          {error && (
            <div className="error-inline" style={{ marginBottom: 0 }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            className={`btn auth-submit ${side === 'BUY' ? 'btn-buy' : 'btn-sell'}`}
            disabled={submitting || !validQty || insufficientCash || insufficientShares}
          >
            {submitting
              ? `Executing ${side}...`
              : `${side} ${validQty ? parsedQty : 0} ${symbol}`}
          </button>
        </form>
        </div>
      </div>
    </div>
  );
}
