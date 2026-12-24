import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';

const OVERLAY_DEFS = [
  { key: 'sma30', label: 'SMA 30', color: '#1d4ed8', defaultOn: true },
  { key: 'sma10', label: 'SMA 10', color: '#0ea5e9', defaultOn: false },
  { key: 'sma20', label: 'SMA 20', color: '#6366f1', defaultOn: false },
  { key: 'sma50', label: 'SMA 50', color: '#7c3aed', defaultOn: false },
  { key: 'ema20', label: 'EMA 20', color: '#d97706', defaultOn: false },
  { key: 'ema50', label: 'EMA 50', color: '#dc2626', defaultOn: false }
];

/**
 * Interactive multi-timeframe, multi-indicator chart using TradingView Lightweight Charts.
 * Supports 1D / 1W / 1M timeframes, toggleable SMA/EMA/Bollinger/Volume/Base overlays,
 * and an optional RSI(14) or Mansfield RS sub-chart.
 */
export default function WeeklyChart({
  candles = [],
  indicators = {},
  mansfieldRsSeries = [],
  baseHigh = null,
  baseLow = null,
  timeframe = '1W',
  onTimeframeChange = null,
  loading = false,
  dataStatus = null
}) {
  const mainRef = useRef(null);
  const oscRef = useRef(null);

  const [enabledOverlays, setEnabledOverlays] = useState({
    sma30: true,
    sma10: false,
    sma20: false,
    sma50: false,
    ema20: false,
    ema50: false
  });
  const [showBollinger, setShowBollinger] = useState(false);
  const [showVolume, setShowVolume] = useState(true);
  const [showBaseLines, setShowBaseLines] = useState(true);
  const [oscillator, setOscillator] = useState('none'); // 'none' | 'rsi14' | 'mansfieldRs'

  function toggleOverlay(key) {
    setEnabledOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  // Main price chart
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#374151'
      },
      width: el.clientWidth,
      height: 400,
      grid: {
        vertLines: { color: '#f1f5f9' },
        horzLines: { color: '#f1f5f9' }
      },
      rightPriceScale: { borderColor: '#e2e8f0' },
      timeScale: { borderColor: '#e2e8f0' }
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#15803d',
      downColor: '#b91c1c',
      borderVisible: false,
      wickUpColor: '#15803d',
      wickDownColor: '#b91c1c'
    });

    const formattedCandles = candles
      .filter((c) => c && c.timestamp && c.open && c.high && c.low && c.close)
      .map((c) => ({
        time: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
      }));

    if (formattedCandles.length > 0) candleSeries.setData(formattedCandles);

    if (showVolume) {
      const volumeSeries = chart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: '',
        color: 'rgba(100, 116, 139, 0.25)'
      });
      volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      const volData = candles
        .filter((c) => c && c.timestamp && typeof c.volume === 'number')
        .map((c) => ({
          time: c.timestamp,
          value: c.volume,
          color: c.close >= c.open ? 'rgba(21, 128, 61, 0.28)' : 'rgba(185, 28, 28, 0.28)'
        }));
      if (volData.length > 0) volumeSeries.setData(volData);
    }

    // Moving average overlays from backend
    for (const def of OVERLAY_DEFS) {
      if (!enabledOverlays[def.key]) continue;
      const pts = (indicators?.[def.key] || [])
        .filter((p) => p && p.timestamp && typeof p.value === 'number')
        .map((p) => ({ time: p.timestamp, value: p.value }));
      if (pts.length > 0) {
        const line = chart.addLineSeries({
          color: def.color,
          lineWidth: def.key === 'sma30' ? 2 : 1.5,
          title: def.label
        });
        line.setData(pts);
      }
    }

    // Bollinger Bands (20, 2)
    if (showBollinger) {
      const bbStyles = [
        { key: 'bbUpper', color: '#94a3b8', title: 'BB Upper', style: LineStyle.Dotted },
        { key: 'bbMiddle', color: '#64748b', title: 'BB Mid', style: LineStyle.Solid },
        { key: 'bbLower', color: '#94a3b8', title: 'BB Lower', style: LineStyle.Dotted }
      ];
      for (const b of bbStyles) {
        const pts = (indicators?.[b.key] || [])
          .filter((p) => p && p.timestamp && typeof p.value === 'number')
          .map((p) => ({ time: p.timestamp, value: p.value }));
        if (pts.length > 0) {
          const s = chart.addLineSeries({
            color: b.color,
            lineWidth: 1,
            lineStyle: b.style,
            title: b.title
          });
          s.setData(pts);
        }
      }
    }

    if (showBaseLines && timeframe === '1W') {
      if (typeof baseHigh === 'number') {
        candleSeries.createPriceLine({
          price: baseHigh,
          color: '#b45309',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Base High'
        });
      }
      if (typeof baseLow === 'number') {
        candleSeries.createPriceLine({
          price: baseLow,
          color: '#0f766e',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Base Low'
        });
      }
    }

    chart.timeScale().fitContent();
    const onResize = () => chart.applyOptions({ width: el.clientWidth });
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      chart.remove();
    };
  }, [candles, indicators, enabledOverlays, showBollinger, showVolume, showBaseLines, baseHigh, baseLow, timeframe]);

  // Oscillator sub-chart (RSI 14 or Mansfield RS)
  useEffect(() => {
    const el = oscRef.current;
    if (!el || oscillator === 'none') return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#374151'
      },
      width: el.clientWidth,
      height: 150,
      grid: {
        vertLines: { color: '#f1f5f9' },
        horzLines: { color: '#f1f5f9' }
      },
      rightPriceScale: { borderColor: '#e2e8f0' },
      timeScale: { borderColor: '#e2e8f0' }
    });

    const sourceSeries = oscillator === 'rsi14' ? (indicators?.rsi14 || []) : mansfieldRsSeries;
    const lineColor = oscillator === 'rsi14' ? '#7c3aed' : '#0f766e';
    const title = oscillator === 'rsi14' ? 'RSI (14)' : 'Mansfield RS (%)';

    const line = chart.addLineSeries({ color: lineColor, lineWidth: 2, title });
    const pts = sourceSeries
      .filter((p) => p && p.timestamp && typeof p.value === 'number')
      .map((p) => ({ time: p.timestamp, value: p.value }));

    if (pts.length > 0) line.setData(pts);

    if (oscillator === 'rsi14') {
      line.createPriceLine({ price: 70, color: '#b91c1c', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'OB 70' });
      line.createPriceLine({ price: 30, color: '#15803d', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'OS 30' });
    } else {
      line.createPriceLine({ price: 0, color: '#6b7280', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'Zero' });
    }

    chart.timeScale().fitContent();
    const onResize = () => chart.applyOptions({ width: el.clientWidth });
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      chart.remove();
    };
  }, [oscillator, indicators, mansfieldRsSeries]);

  return (
    <div className="chart-wrap">
      <div className="chart-toolbar">
        <div className="tf-group">
          <span className="small muted">Timeframe:</span>
          {['1D', '1W', '1M'].map((tf) => (
            <button
              key={tf}
              type="button"
              className={`chip-btn ${timeframe === tf ? 'active' : ''}`}
              onClick={() => onTimeframeChange && onTimeframeChange(tf)}
              disabled={loading}
            >
              {tf === '1D' ? 'Daily (1D)' : tf === '1W' ? 'Weekly (1W)' : 'Monthly (1M)'}
            </button>
          ))}
        </div>

        <div className="ind-group">
          <span className="small muted">Indicators:</span>
          {OVERLAY_DEFS.map((def) => (
            <button
              key={def.key}
              type="button"
              className={`chip-btn ${enabledOverlays[def.key] ? 'active' : ''}`}
              style={enabledOverlays[def.key] ? { borderColor: def.color, background: def.color, color: '#fff' } : {}}
              onClick={() => toggleOverlay(def.key)}
            >
              {def.label}
            </button>
          ))}
          <button
            type="button"
            className={`chip-btn ${showBollinger ? 'active' : ''}`}
            onClick={() => setShowBollinger((v) => !v)}
          >
            BB (20,2)
          </button>
          <button
            type="button"
            className={`chip-btn ${showVolume ? 'active' : ''}`}
            onClick={() => setShowVolume((v) => !v)}
          >
            Volume
          </button>
          {timeframe === '1W' && (
            <button
              type="button"
              className={`chip-btn ${showBaseLines ? 'active' : ''}`}
              onClick={() => setShowBaseLines((v) => !v)}
            >
              Base H/L
            </button>
          )}
        </div>

        <div className="ind-group">
          <span className="small muted">Sub-Chart:</span>
          {[
            { id: 'none', label: 'Off' },
            { id: 'rsi14', label: 'RSI (14)' },
            { id: 'mansfieldRs', label: 'Mansfield RS (W)' }
          ].map((o) => (
            <button
              key={o.id}
              type="button"
              className={`chip-btn ${oscillator === o.id ? 'active' : ''}`}
              onClick={() => setOscillator(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="chart-loading">Loading {timeframe} chart &amp; indicators...</div>
      ) : (
        <div ref={mainRef} className="chart-canvas" />
      )}

      {oscillator !== 'none' && !loading && (
        <div className="osc-wrap">
          <div className="small muted osc-title">
            {oscillator === 'rsi14' ? `RSI (14) — ${timeframe}` : 'Mansfield Relative Strength vs NIFTY 50 (Weekly)'}
          </div>
          <div ref={oscRef} className="osc-canvas" />
        </div>
      )}

      <div className="chart-footer">
        <span>Chart: TradingView Lightweight Charts (Adjusted OHLCV via Yahoo Finance / yfinance)</span>
        <span>
          Source date: {dataStatus?.sourceTimestamp || 'N/A'} | Status: {dataStatus?.status || 'N/A'}
        </span>
      </div>
    </div>
  );
}
