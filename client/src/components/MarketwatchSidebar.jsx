import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { resolveStockQuote } from '../services/portfolioMath.js';
import { getStageMeta } from './ScreenerTable.jsx';

export default function MarketwatchSidebar({
  user = null,
  watchlists = [],
  screenerRowsBySymbol = null,
  quotesBySymbol = {},
  positionsBySymbol = null,
  selectedSymbol = null,
  onOpenStock,
  onToggleWatchlist,
  onAddWatchlist,
  onOpenOrder,
  onRequireAuth
}) {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const watchlistSet = useMemo(() => new Set(watchlists.map((w) => w.symbol)), [watchlists]);

  const filteredWatchlist = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) return watchlists;
    return watchlists.filter((w) => w.symbol.includes(q));
  }, [watchlists, query]);

  async function handleSearchSubmit(e) {
    e.preventDefault();
    const q = query.trim().toUpperCase();
    if (!q) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const res = await api.searchUniverse(q, 8);
      setSearchResults(res.results || []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  }

  function handleQueryChange(val) {
    const upper = val.toUpperCase();
    setQuery(upper);
    if (!upper.trim()) setSearchResults([]);
  }

  async function handleQuickAdd(sym) {
    if (!user) {
      onRequireAuth?.('login');
      return;
    }
    try {
      await onAddWatchlist?.(sym);
      setSearchResults([]);
      setQuery('');
    } catch {
      // error surfaced by App.jsx banner
    }
  }

  return (
    <aside className="stg-sidebar" aria-label="Marketwatch sidebar">
      <form className="stg-mw-search" onSubmit={handleSearchSubmit}>
        <span className="stg-mw-search-icon" aria-hidden="true">⌕</span>
        <input
          type="text"
          placeholder="Search eg: infy, tcs, dmart..."
          value={query}
          onChange={(e) => handleQueryChange(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="stg-mw-clear"
            aria-label="Clear search"
            onClick={() => { setQuery(''); setSearchResults([]); }}
          >
            ×
          </button>
        )}
        <span className="stg-mw-count tabular">
          {user ? `${watchlists.length}` : '0'}
        </span>
      </form>

      {searchResults.length > 0 && (
        <div className="stg-mw-results">
          <div className="stg-mw-results-head">
            <span>NSE Lookup ({searchResults.length})</span>
            <button type="button" className="link-btn small" onClick={() => setSearchResults([])}>Close</button>
          </div>
          {searchResults.map((item) => {
            const saved = watchlistSet.has(item.symbol);
            return (
              <div key={item.symbol} className="stg-mw-result-row">
                <button
                  type="button"
                  className="stg-mw-result-sym"
                  onClick={() => { onOpenStock?.(item.symbol); setSearchResults([]); }}
                >
                  <strong>{item.symbol}</strong>
                  <span className="small muted">{item.name || 'NSE'}</span>
                </button>
                <div className="stg-mw-result-actions">
                  {!saved ? (
                    <button
                      type="button"
                      className="stg-act-btn stg-act-neutral"
                      title={`Add ${item.symbol} to watchlist`}
                      onClick={() => handleQuickAdd(item.symbol)}
                    >
                      +
                    </button>
                  ) : (
                    <span className="stg-saved-dot" title="In watchlist">★</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {searching && (
        <div className="stg-mw-hint muted small">Searching NSE symbols...</div>
      )}

      <div className="stg-mw-list">
        {!user ? (
          <div className="stg-mw-empty">
            <p className="stg-mw-empty-title">Marketwatch</p>
            <p className="muted small">
              Sign in to sync your personal watchlist live with Firebase Realtime Database.
            </p>
            <div className="stg-mw-empty-actions">
              <button className="btn small" type="button" onClick={() => onRequireAuth?.('login')}>
                Sign In
              </button>
              <button className="btn btn-secondary small" type="button" onClick={() => onRequireAuth?.('signup')}>
                Sign Up
              </button>
            </div>
          </div>
        ) : filteredWatchlist.length === 0 ? (
          <div className="stg-mw-empty">
            <p className="stg-mw-empty-title">
              {watchlists.length === 0 ? 'Watchlist is empty' : 'No matches'}
            </p>
            <p className="muted small">
              {watchlists.length === 0
                ? 'Press Enter in the search box above or click ☆ in the Screener to pin stocks here.'
                : 'Press Enter to search the full NSE universe.'}
            </p>
            {query.trim() && (
              <button
                type="button"
                className="btn small"
                onClick={() => handleQuickAdd(query.trim())}
              >
                + Add {query.trim().replace(/\.NS$/, '')}
              </button>
            )}
          </div>
        ) : (
          filteredWatchlist.map((item) => {
            const row = screenerRowsBySymbol?.get?.(item.symbol) || null;
            const resolved = resolveStockQuote(item.symbol, quotesBySymbol, screenerRowsBySymbol);
            const heldQty = positionsBySymbol?.get?.(item.symbol)?.quantity || 0;
            const changePct = resolved.dayChangePct ?? row?.priceVsMa30Pct ?? null;
            const changeLabel = resolved.dayChangePct !== null
              ? `${resolved.dayChangePct > 0 ? '+' : ''}${resolved.dayChangePct.toFixed(2)}%`
              : row?.priceVsMa30Pct !== null && row?.priceVsMa30Pct !== undefined
                ? `${row.priceVsMa30Pct > 0 ? '+' : ''}${row.priceVsMa30Pct.toFixed(2)}% vs MA30`
                : 'Open';
            const isPos = changePct !== null && changePct >= 0;
            const price = resolved.price;
            const stageMeta = row?.stage ? getStageMeta(row.stage) : null;
            const isSelected = selectedSymbol === item.symbol;

            return (
              <div
                key={item.symbol}
                className={`stg-mw-row ${isSelected ? 'selected' : ''}`}
                onClick={() => onOpenStock?.(item.symbol)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenStock?.(item.symbol);
                  }
                }}
              >
                <div className="stg-mw-left">
                  <div className={`stg-mw-sym ${changePct !== null ? (isPos ? 'pos-text' : 'neg-text') : ''}`}>
                    {item.symbol}
                    {heldQty > 0 && (
                      <span className="stg-mw-held" title={`Holding ${heldQty} paper shares`}>
                        {heldQty}
                      </span>
                    )}
                  </div>
                  <div className="stg-mw-sub">
                    <span>NSE</span>
                    {stageMeta && <span className="stg-mw-stage">{stageMeta.label}</span>}
                  </div>
                </div>

                <div className="stg-mw-right tabular">
                  <div className={`stg-mw-ltp ${changePct !== null ? (isPos ? 'pos-text' : 'neg-text') : ''}`}>
                    {price !== null ? Number(price).toFixed(2) : '—'}
                  </div>
                  <div className="stg-mw-chg">
                    {changeLabel}
                  </div>
                </div>

                <div className="stg-mw-hover-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="stg-act-btn stg-act-buy"
                    title={`Paper BUY ${item.symbol}`}
                    onClick={() => onOpenOrder?.({ symbol: item.symbol, side: 'BUY', hintPrice: price })}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className="stg-act-btn stg-act-sell"
                    title={`Paper SELL ${item.symbol}`}
                    onClick={() => onOpenOrder?.({ symbol: item.symbol, side: 'SELL', hintPrice: price })}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    className="stg-act-btn stg-act-neutral"
                    title={`Open ${item.symbol} chart`}
                    onClick={() => onOpenStock?.(item.symbol)}
                  >
                    ↗
                  </button>
                  <button
                    type="button"
                    className="stg-act-btn stg-act-neutral"
                    title={`Remove ${item.symbol} from watchlist`}
                    onClick={() => onToggleWatchlist?.(item.symbol)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="stg-mw-footer">
        <span className="small muted">Press Enter to search NSE</span>
        {user && <span className="small muted tabular">{watchlists.length} pinned</span>}
      </div>
    </aside>
  );
}
