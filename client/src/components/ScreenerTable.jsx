import { useMemo } from 'react';

const STAGE_META = {
  STAGE_1_TO_2_TRANSITION: { label: '1→2 Transition', cls: 'stage-s12' },
  STAGE_2_CONTINUATION_BREAKOUT: { label: 'S2 Breakout', cls: 'stage-s2b' },
  STAGE_2_ADVANCING: { label: 'S2 Advancing', cls: 'stage-s2' },
  STAGE_2_PULLBACK: { label: 'S2 Pullback', cls: 'stage-s2p' },
  STAGE_1_BASE: { label: 'S1 Base', cls: 'stage-s1' },
  STAGE_3_TOPPING: { label: 'S3 Topping', cls: 'stage-s3' },
  STAGE_4_DECLINING: { label: 'S4 Declining', cls: 'stage-s4' },
  UNCLASSIFIED: { label: 'Unclassified', cls: 'stage-u' }
};

export function getStageMeta(stage) {
  return STAGE_META[stage] || STAGE_META.UNCLASSIFIED;
}

function fmtNum(val, decimals = 2, suffix = '') {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return `${Number(val).toFixed(decimals)}${suffix}`;
}

export default function ScreenerTable({
  rows = [],
  sortBy = 'score',
  sortDir = 'desc',
  onSort = null,
  onOpenStock = null,
  watchlistSymbols = [],
  watchlistSet = null,
  onToggleWatchlist = null,
  onOpenOrder = null,
  positionsBySymbol = null,
  mode = 'screener', // 'screener' | 'watchlist'
  emptyMessage = 'No stocks match the current filters.',
  onResetFilters = null
}) {
  const effectiveWatchSet = useMemo(
    () => (watchlistSet instanceof Set ? watchlistSet : new Set(watchlistSymbols)),
    [watchlistSet, watchlistSymbols]
  );

  function renderSortArrow(col) {
    if (sortBy !== col) return <span className="sort-arrow muted">⇅</span>;
    return <span className="sort-arrow">{sortDir === 'asc' ? '↑' : '↓'}</span>;
  }

  if (!rows.length) {
    return (
      <div className="empty-state">
        <p className="muted">{emptyMessage}</p>
        {onResetFilters && (
          <button className="btn btn-secondary" type="button" onClick={onResetFilters}>
            Reset Filters
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table className="data-table screener-table">
        <thead>
          <tr>
            <th onClick={() => onSort?.('symbol')}>Symbol {renderSortArrow('symbol')}</th>
            <th onClick={() => onSort?.('capTier')}>Cap {renderSortArrow('capTier')}</th>
            <th className="num" onClick={() => onSort?.('weeklyClose')}>Wk Close {renderSortArrow('weeklyClose')}</th>
            <th className="num" onClick={() => onSort?.('priceVsMa30Pct')}>vs MA30 {renderSortArrow('priceVsMa30Pct')}</th>
            <th className="num" onClick={() => onSort?.('slopePct')}>Slope {renderSortArrow('slopePct')}</th>
            <th onClick={() => onSort?.('stage')}>Weinstein Stage {renderSortArrow('stage')}</th>
            <th className="num" onClick={() => onSort?.('mansfieldRs')}>Mansfield RS {renderSortArrow('mansfieldRs')}</th>
            <th className="num" onClick={() => onSort?.('volumeRatio')}>Vol Ratio {renderSortArrow('volumeRatio')}</th>
            <th className="num" onClick={() => onSort?.('overheadDistancePct')}>Overhead {renderSortArrow('overheadDistancePct')}</th>
            <th onClick={() => onSort?.('score')}>Score {renderSortArrow('score')}</th>
            <th className="num" onClick={() => onSort?.('coveragePct')}>Cov. {renderSortArrow('coveragePct')}</th>
            <th>Action</th>
            <th>As Of</th>
            <th className="actions-col">{mode === 'watchlist' ? 'Manage' : 'Watch'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const st = getStageMeta(r.stage);
            const inWatch = effectiveWatchSet.has(r.symbol);
            const heldQty = positionsBySymbol?.get?.(r.symbol)?.quantity || 0;
            const scoreVal = typeof r.score === 'number' ? Math.max(0, Math.min(100, r.score)) : 0;
            const scoreTone = scoreVal >= 70 ? 'high' : scoreVal >= 45 ? 'mid' : 'low';

            return (
              <tr key={r.symbol} className="table-row">
                <td>
                  <button className="symbol-btn" onClick={() => onOpenStock?.(r.symbol)}>
                    {r.symbol}
                  </button>
                  {heldQty > 0 && (
                    <span className="held-tag" title={`Holding ${heldQty} paper shares`}>
                      {heldQty} sh
                    </span>
                  )}
                </td>
                <td>
                  <span className="cap-pill">
                    {r.capTier === 'LARGE_CAP' ? 'Large' : r.capTier === 'MID_CAP' ? 'Mid' : r.capTier === 'SMALL_CAP' ? 'Small' : 'NSE'}
                  </span>
                </td>
                <td className="num tabular">{r.weeklyClose !== null && r.weeklyClose !== undefined ? `₹${Number(r.weeklyClose).toFixed(2)}` : 'N/A'}</td>
                <td className={`num tabular ${r.priceVsMa30Pct > 0 ? 'pos' : r.priceVsMa30Pct < 0 ? 'neg' : 'muted'}`}>
                  {r.priceVsMa30Pct !== null && r.priceVsMa30Pct !== undefined ? `${r.priceVsMa30Pct > 0 ? '+' : ''}${r.priceVsMa30Pct.toFixed(1)}%` : 'N/A'}
                </td>
                <td className={`num tabular ${r.slopePct > 0.25 ? 'pos' : r.slopePct < -0.25 ? 'neg' : 'muted'}`}>
                  {fmtNum(r.slopePct, 2, '%')}
                </td>
                <td>
                  <span className={`stage-badge ${st.cls}`}>{st.label}</span>
                </td>
                <td className={`num tabular ${r.mansfieldRs > 0 ? 'pos' : r.mansfieldRs < 0 ? 'neg' : 'muted'}`}>
                  {r.mansfieldRs !== null && r.mansfieldRs !== undefined ? `${r.mansfieldRs > 0 ? '+' : ''}${r.mansfieldRs.toFixed(1)}%` : 'N/A'}
                </td>
                <td className={`num tabular ${r.volumeRatio >= 1.5 ? 'pos' : 'muted'}`}>
                  {fmtNum(r.volumeRatio, 2, 'x')}
                </td>
                <td className="num tabular">
                  {r.overheadDistancePct !== null && r.overheadDistancePct !== undefined
                    ? `+${r.overheadDistancePct.toFixed(1)}%`
                    : r.weeklyClose !== null
                      ? <span className="pos">Blue Sky</span>
                      : 'N/A'}
                </td>
                <td>
                  {r.score !== null && r.score !== undefined ? (
                    <div className="score-cell">
                      <span className="tabular score-num">{r.score}</span>
                      <div className="score-track">
                        <div className={`score-fill ${scoreTone}`} style={{ width: `${scoreVal}%` }} />
                      </div>
                    </div>
                  ) : (
                    <span className="muted">N/A</span>
                  )}
                </td>
                <td className="num tabular muted">{r.coveragePct ?? 0}%</td>
                <td>
                  <span className={`badge badge-${(r.action || 'avoid').toLowerCase()}`}>
                    {r.action === 'BUY_CANDIDATE' ? 'BUY' : r.action || 'AVOID'}
                  </span>
                </td>
                <td className="small muted tabular nowrap">{r.asOfTimestamp || 'N/A'}</td>
                <td className="actions-col">
                  {mode === 'watchlist' ? (
                    <div className="row-action-group">
                      {onOpenOrder && (
                        <>
                          <button
                            type="button"
                            className="icon-action btn-buy-sm"
                            title={`Paper BUY ${r.symbol} (default qty 10)`}
                            onClick={() => onOpenOrder({ symbol: r.symbol, side: 'BUY', hintPrice: r.weeklyClose })}
                          >
                            Buy
                          </button>
                          <button
                            type="button"
                            className="icon-action btn-sell-sm"
                            title={`Paper SELL ${r.symbol}`}
                            onClick={() => onOpenOrder({ symbol: r.symbol, side: 'SELL', hintPrice: r.weeklyClose })}
                          >
                            Sell
                          </button>
                        </>
                      )}
                      {onToggleWatchlist && (
                        <button
                          type="button"
                          className="icon-action"
                          title={`Remove ${r.symbol} from watchlist`}
                          onClick={() => onToggleWatchlist(r.symbol)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ) : (
                    onToggleWatchlist && (
                      <button
                        type="button"
                        className={`icon-action ${inWatch ? 'saved' : ''}`}
                        title={inWatch ? `Remove ${r.symbol} from watchlist` : `Add ${r.symbol} to watchlist`}
                        onClick={() => onToggleWatchlist(r.symbol)}
                      >
                        {inWatch ? '★' : '☆'}
                      </button>
                    )
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
