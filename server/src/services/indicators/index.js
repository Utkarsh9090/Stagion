/**
 * Pure, deterministic weekly indicator engine for StageScope.
 *
 * All confirmed calculations use COMPLETED weekly candles (`isCompleted: true`).
 * Missing, insufficient, duplicate, zero, or invalid inputs never become a pass
 * or zero-filled value — they return `available: false` and `status: 'DATA_INSUFFICIENT'`.
 */

import { DATA_STATUS } from '../../schemas/marketData.js';

/**
 * Filter to completed, valid weekly candles sorted ascending by timestamp.
 */
export function selectCompletedWeekly(weeklyCandles = []) {
  const byWeek = new Map();
  for (const c of weeklyCandles) {
    if (!c || c.isCompleted !== true) continue;
    if (!c.timestamp || typeof c.close !== 'number' || !Number.isFinite(c.close) || c.close <= 0) {
      continue;
    }
    byWeek.set(c.timestamp, c);
  }
  return Array.from(byWeek.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Compute Simple Moving Average series on `close` prices.
 * Returns array aligned with input `candles`, where entries before `period - 1` are `null`.
 */
export function computeSmaSeries(candles, period = 30) {
  if (!Array.isArray(candles) || period <= 0) return [];
  const out = new Array(candles.length).fill(null);
  let sum = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const close = candles[i]?.close;
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
      sum = 0;
      continue;
    }
    sum += close;
    if (i >= period) {
      const dropped = candles[i - period]?.close;
      if (typeof dropped === 'number' && Number.isFinite(dropped)) {
        sum -= dropped;
      }
    }
    if (i >= period - 1) {
      const slice = candles.slice(i - period + 1, i + 1);
      const allValid = slice.every((c) => typeof c?.close === 'number' && Number.isFinite(c.close) && c.close > 0);
      out[i] = allValid ? Number((sum / period).toFixed(4)) : null;
    }
  }
  return out;
}

/**
 * Compute 30-week SMA and its slope comparing latest MA vs MA `lookbackWeeks` ago.
 * Default lookbackWeeks = 4 (PRD standard).
 */
export function computeMa30AndSlope(weeklyCandles, {
  period = 30,
  lookbackWeeks = 4,
  risingThresholdPct = 0.25,
  fallingThresholdPct = -0.25
} = {}) {
  const completed = selectCompletedWeekly(weeklyCandles);
  const required = period + lookbackWeeks;
  if (completed.length < required) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      period,
      lookbackWeeks,
      requiredCandles: required,
      actualCandles: completed.length,
      ma30: null,
      ma30Prev: null,
      slopePct: null,
      slopeDirection: 'UNKNOWN',
      priceVsMa30Pct: null,
      series: [],
      asOfTimestamp: completed.length ? completed[completed.length - 1].timestamp : null
    };
  }

  const smaSeries = computeSmaSeries(completed, period);
  const lastIdx = completed.length - 1;
  const prevIdx = lastIdx - lookbackWeeks;
  const ma30 = smaSeries[lastIdx];
  const ma30Prev = smaSeries[prevIdx];
  const close = completed[lastIdx].close;

  if (ma30 === null || ma30Prev === null || ma30Prev <= 0) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      period,
      lookbackWeeks,
      ma30: null,
      ma30Prev: null,
      slopePct: null,
      slopeDirection: 'UNKNOWN',
      priceVsMa30Pct: null,
      series: [],
      asOfTimestamp: completed[lastIdx].timestamp
    };
  }

  const slopePct = Number((((ma30 - ma30Prev) / ma30Prev) * 100).toFixed(4));
  const priceVsMa30Pct = Number((((close - ma30) / ma30) * 100).toFixed(4));

  let slopeDirection = 'FLAT';
  if (slopePct >= risingThresholdPct) slopeDirection = 'RISING';
  else if (slopePct <= fallingThresholdPct) slopeDirection = 'FALLING';

  const series = completed.map((c, idx) => ({
    timestamp: c.timestamp,
    value: smaSeries[idx]
  }));

  return {
    available: true,
    status: DATA_STATUS.OK,
    period,
    lookbackWeeks,
    ma30,
    ma30Prev,
    close,
    slopePct,
    slopeDirection,
    priceVsMa30Pct,
    series,
    asOfTimestamp: completed[lastIdx].timestamp
  };
}

/**
 * Compute weekly average volume and breakout volume ratio.
 * Excludes the latest (breakout) candle from its own baseline average!
 */
export function computeBreakoutVolumeRatio(weeklyCandles, { lookbackWeeks = 10 } = {}) {
  const completed = selectCompletedWeekly(weeklyCandles);
  const required = lookbackWeeks + 1;

  if (completed.length < required) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      lookbackWeeks,
      latestVolume: null,
      avgBaselineVolume: null,
      volumeRatio: null,
      asOfTimestamp: completed.length ? completed[completed.length - 1].timestamp : null
    };
  }

  const latest = completed[completed.length - 1];
  const baselineSlice = completed.slice(completed.length - 1 - lookbackWeeks, completed.length - 1);
  const validVolumes = baselineSlice
    .map((c) => c.volume)
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);

  if (
    typeof latest.volume !== 'number' ||
    !Number.isFinite(latest.volume) ||
    latest.volume < 0 ||
    validVolumes.length < lookbackWeeks
  ) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      lookbackWeeks,
      latestVolume: latest.volume ?? null,
      avgBaselineVolume: null,
      volumeRatio: null,
      asOfTimestamp: latest.timestamp
    };
  }

  const avgBaselineVolume = validVolumes.reduce((a, b) => a + b, 0) / validVolumes.length;
  if (avgBaselineVolume <= 0) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      lookbackWeeks,
      latestVolume: latest.volume,
      avgBaselineVolume: 0,
      volumeRatio: null,
      asOfTimestamp: latest.timestamp
    };
  }

  const volumeRatio = Number((latest.volume / avgBaselineVolume).toFixed(4));
  return {
    available: true,
    status: DATA_STATUS.OK,
    lookbackWeeks,
    latestVolume: latest.volume,
    avgBaselineVolume: Number(avgBaselineVolume.toFixed(2)),
    volumeRatio,
    asOfTimestamp: latest.timestamp
  };
}

/**
 * Compute Mansfield Relative Strength (RS) comparing stock weekly closes vs benchmark (NIFTY 50).
 * Formula:
 *   ratio(t) = stockClose(t) / benchmarkClose(t)
 *   mansfieldRs(t) = ((ratio(t) / SMA_52(ratio)(t)) - 1) * 100
 *
 * Aligns strictly by weekStart (or timestamp) so mismatched dates never bias the ratio.
 */
export function computeMansfieldRs(stockWeekly, benchmarkWeekly, { maWeeks = 52 } = {}) {
  const stockCompleted = selectCompletedWeekly(stockWeekly);
  const benchCompleted = selectCompletedWeekly(benchmarkWeekly);

  const benchByKey = new Map();
  for (const b of benchCompleted) {
    const key = b.weekStart || b.timestamp;
    benchByKey.set(key, b);
  }

  const aligned = [];
  for (const s of stockCompleted) {
    const key = s.weekStart || s.timestamp;
    const b = benchByKey.get(key);
    if (!b || !Number.isFinite(b.close) || b.close <= 0) continue;
    aligned.push({
      timestamp: s.timestamp,
      weekStart: key,
      stockClose: s.close,
      benchClose: b.close,
      ratio: s.close / b.close
    });
  }

  if (aligned.length < maWeeks) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      maWeeks,
      alignedWeeks: aligned.length,
      mansfieldRs: null,
      prevMansfieldRs: null,
      isPositive: null,
      isRising: null,
      asOfTimestamp: aligned.length ? aligned[aligned.length - 1].timestamp : null,
      series: []
    };
  }

  const series = [];
  for (let i = 0; i < aligned.length; i += 1) {
    if (i < maWeeks - 1) {
      series.push({ timestamp: aligned[i].timestamp, value: null });
      continue;
    }
    let sum = 0;
    for (let j = i - maWeeks + 1; j <= i; j += 1) {
      sum += aligned[j].ratio;
    }
    const avgRatio = sum / maWeeks;
    const rs = avgRatio > 0 ? Number((((aligned[i].ratio / avgRatio) - 1) * 100).toFixed(4)) : null;
    series.push({ timestamp: aligned[i].timestamp, value: rs });
  }

  const latest = series[series.length - 1];
  const prev = series.length >= 5 ? series[series.length - 5] : null;
  const mansfieldRs = latest?.value ?? null;
  const prevMansfieldRs = prev?.value ?? null;

  return {
    available: mansfieldRs !== null,
    status: mansfieldRs !== null ? DATA_STATUS.OK : DATA_STATUS.DATA_INSUFFICIENT,
    maWeeks,
    alignedWeeks: aligned.length,
    mansfieldRs,
    prevMansfieldRs,
    isPositive: mansfieldRs !== null ? mansfieldRs > 0 : null,
    isRising: mansfieldRs !== null && prevMansfieldRs !== null ? mansfieldRs > prevMansfieldRs : null,
    asOfTimestamp: latest?.timestamp ?? null,
    series
  };
}

/**
 * Detect structural base range, prior overhead resistance, and swing highs/lows
 * from completed weekly candles (excluding the latest breakout bar for base bounds).
 */
export function detectBaseAndStructure(weeklyCandles, { baseWindowWeeks = 16, overheadLookbackWeeks = 52 } = {}) {
  const completed = selectCompletedWeekly(weeklyCandles);
  if (completed.length < 6) {
    return {
      available: false,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      baseWindowWeeks,
      baseHigh: null,
      baseLow: null,
      baseRangePct: null,
      overheadResistance: null,
      overheadDistancePct: null,
      swingHighs: [],
      swingLows: []
    };
  }

  const latest = completed[completed.length - 1];
  const prior = completed.slice(0, -1);
  const windowSlice = prior.slice(-Math.min(baseWindowWeeks, prior.length));

  let baseHigh = -Infinity;
  let baseLow = Infinity;
  for (const c of windowSlice) {
    if (c.high > baseHigh) baseHigh = c.high;
    if (c.low < baseLow) baseLow = c.low;
  }

  const baseRangePct = baseLow > 0 ? Number((((baseHigh - baseLow) / baseLow) * 100).toFixed(2)) : null;

  // Overhead resistance: highest high in prior 52 weeks strictly above current close
  const overheadSlice = prior.slice(-Math.min(overheadLookbackWeeks, prior.length));
  const higherHighs = overheadSlice
    .map((c) => c.high)
    .filter((h) => h > latest.close * 1.005)
    .sort((a, b) => a - b);

  // Nearest cluster/peak above close vs 52w max
  const overheadResistance = higherHighs.length > 0 ? higherHighs[higherHighs.length - 1] : null;
  const overheadDistancePct = overheadResistance !== null
    ? Number((((overheadResistance - latest.close) / latest.close) * 100).toFixed(2))
    : null;

  // Simple 3-bar pivot swing highs and lows
  const swingHighs = [];
  const swingLows = [];
  for (let i = 1; i < completed.length - 1; i += 1) {
    const prev = completed[i - 1];
    const curr = completed[i];
    const next = completed[i + 1];
    if (curr.high > prev.high && curr.high > next.high) {
      swingHighs.push({ timestamp: curr.timestamp, price: curr.high });
    }
    if (curr.low < prev.low && curr.low < next.low) {
      swingLows.push({ timestamp: curr.timestamp, price: curr.low });
    }
  }

  return {
    available: true,
    status: DATA_STATUS.OK,
    baseWindowWeeks: windowSlice.length,
    baseHigh: Number(baseHigh.toFixed(2)),
    baseLow: Number(baseLow.toFixed(2)),
    baseRangePct,
    isTightBase: baseRangePct !== null && baseRangePct <= 35,
    overheadResistance: overheadResistance !== null ? Number(overheadResistance.toFixed(2)) : null,
    overheadDistancePct,
    isBreakoutAboveBase: latest.close > baseHigh,
    swingHighs: swingHighs.slice(-6),
    swingLows: swingLows.slice(-6),
    asOfTimestamp: latest.timestamp
  };
}
