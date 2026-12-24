/**
 * Deterministic Weinstein Stage Detection Engine.
 * Uses pure heuristics on COMPLETED weekly candles — never an LLM guess.
 * Price above MA30 alone is NEVER sufficient for Stage 2 or BUY_CANDIDATE.
 */

import { DATA_STATUS } from '../schemas/marketData.js';
import {
  selectCompletedWeekly,
  computeMa30AndSlope,
  computeBreakoutVolumeRatio,
  computeMansfieldRs,
  detectBaseAndStructure
} from './indicators/index.js';

export const STAGES = Object.freeze({
  STAGE_1_BASE: 'STAGE_1_BASE',
  STAGE_1_TO_2_TRANSITION: 'STAGE_1_TO_2_TRANSITION',
  STAGE_2_ADVANCING: 'STAGE_2_ADVANCING',
  STAGE_2_PULLBACK: 'STAGE_2_PULLBACK',
  STAGE_2_CONTINUATION_BREAKOUT: 'STAGE_2_CONTINUATION_BREAKOUT',
  STAGE_3_TOPPING: 'STAGE_3_TOPPING',
  STAGE_4_DECLINING: 'STAGE_4_DECLINING',
  UNCLASSIFIED: 'UNCLASSIFIED'
});

/**
 * Evaluate a single evidence rule with machine-readable structure.
 */
function rule(ruleId, label, status, actual, expected, reason) {
  return { ruleId, label, status, actual, expected, reason };
}

/**
 * Classify a stock's Weinstein stage from completed weekly candles and optional benchmark candles.
 */
export function classifyStage({
  symbol,
  weeklyCandles = [],
  benchmarkWeeklyCandles = [],
  options = {}
} = {}) {
  const {
    maPeriod = 30,
    slopeLookbackWeeks = 4,
    risingSlopePct = 0.25,
    fallingSlopePct = -0.25,
    volumeLookbackWeeks = 10,
    breakoutVolumeThreshold = 1.5,
    baseWindowWeeks = 16
  } = options;

  const completed = selectCompletedWeekly(weeklyCandles);
  const ma = computeMa30AndSlope(completed, {
    period: maPeriod,
    lookbackWeeks: slopeLookbackWeeks,
    risingThresholdPct: risingSlopePct,
    fallingThresholdPct: fallingSlopePct
  });
  const vol = computeBreakoutVolumeRatio(completed, { lookbackWeeks: volumeLookbackWeeks });
  const rs = computeMansfieldRs(completed, benchmarkWeeklyCandles, { maWeeks: 52 });
  const structure = detectBaseAndStructure(completed, { baseWindowWeeks, overheadLookbackWeeks: 52 });

  const latest = completed.length > 0 ? completed[completed.length - 1] : null;
  const prev = completed.length > 1 ? completed[completed.length - 2] : null;
  const evidence = [];

  if (!ma.available || !latest || !structure.available) {
    evidence.push(
      rule(
        'DATA_MIN_WEEKLY_HISTORY',
        'Minimum completed weekly history for MA30 + slope',
        'N/A',
        `${completed.length} weeks`,
        `>= ${maPeriod + slopeLookbackWeeks} completed weeks`,
        'Insufficient completed weekly candles to classify Weinstein stage reliably.'
      )
    );
    return {
      symbol: String(symbol || '').toUpperCase(),
      stage: STAGES.UNCLASSIFIED,
      status: DATA_STATUS.DATA_INSUFFICIENT,
      coveragePct: 0,
      asOfTimestamp: latest?.timestamp ?? null,
      close: latest?.close ?? null,
      indicators: { ma, volume: vol, rs, structure },
      evidence,
      reasons: ['Insufficient completed weekly history for Stage classification.']
    };
  }

  const priceAboveMa = latest.close > ma.ma30;
  const priceNearMa = Math.abs(ma.priceVsMa30Pct) <= 4.0;
  const isRisingMa = ma.slopeDirection === 'RISING';
  const isFallingMa = ma.slopeDirection === 'FALLING';
  const isFlatMa = ma.slopeDirection === 'FLAT';
  const isBreakout = structure.isBreakoutAboveBase;
  const hasVolumeConfirm = vol.available ? vol.volumeRatio >= breakoutVolumeThreshold : null;
  const hasPositiveRs = rs.available ? rs.isPositive : null;
  const priorWasAboveMa = prev ? prev.close > (ma.series[ma.series.length - 2]?.value ?? ma.ma30) : false;

  // Higher-low / lower-high checks from recent pivots
  const lows = structure.swingLows;
  const highs = structure.swingHighs;
  const hasHigherLows = lows.length >= 2 ? lows[lows.length - 1].price > lows[lows.length - 2].price : null;
  const hasLowerHighs = highs.length >= 2 ? highs[highs.length - 1].price < highs[highs.length - 2].price : null;

  // Check prior 12-week trend relative to MA30 (helps separate Stage 1 base from Stage 3 top)
  let priorAboveCount = 0;
  let priorChecked = 0;
  const startIdx = Math.max(0, completed.length - 17);
  const endIdx = Math.max(0, completed.length - 5);
  for (let i = startIdx; i < endIdx; i += 1) {
    const maVal = ma.series[i]?.value;
    if (typeof maVal === 'number') {
      priorChecked += 1;
      if (completed[i].close > maVal) priorAboveCount += 1;
    }
  }
  const priorWasAdvancing = priorChecked >= 4 ? (priorAboveCount / priorChecked) >= 0.7 : null;

  evidence.push(
    rule(
      'SWING_STRUCTURE',
      'Weekly pivot swing structure (higher lows / lower highs)',
      hasHigherLows === true ? 'PASS' : (hasLowerHighs === true ? 'FAIL' : 'N/A'),
      hasHigherLows === true ? 'Higher Lows' : (hasLowerHighs === true ? 'Lower Highs' : 'Neutral / Mixed'),
      'Higher lows for Stage 2; lower highs warn of Stage 3/4',
      hasHigherLows === true
        ? 'Recent weekly swing lows are stepping upward.'
        : hasLowerHighs === true
          ? 'Recent weekly swing highs are stepping downward (distribution/weakness).'
          : 'No decisive higher-low or lower-high sequence detected.'
    )
  );

  evidence.push(
    rule(
      'PRIOR_TREND_CONTEXT',
      'Prior 12-week trend relative to MA30',
      priorWasAdvancing === null ? 'N/A' : (priorWasAdvancing ? 'PASS' : 'FAIL'),
      priorChecked > 0 ? `${priorAboveCount}/${priorChecked} weeks above MA30` : 'N/A',
      'Separates Stage 1 (after decline) from Stage 3 (after advance)',
      priorWasAdvancing === true
        ? 'Prior trend was advancing above MA30 (flattening suggests Stage 3 topping risk).'
        : priorWasAdvancing === false
          ? 'Prior trend was below/around MA30 (flattening suggests Stage 1 basing).'
          : 'Insufficient prior MA30 history for trend context.'
    )
  );

  evidence.push(
    rule(
      'OVERHEAD_RESISTANCE',
      'Room to prior 52-week overhead resistance',
      structure.overheadResistance === null || structure.overheadDistancePct >= 10 ? 'PASS' : 'FAIL',
      structure.overheadResistance === null
        ? 'Blue sky (no prior 52w peak above)'
        : `₹${structure.overheadResistance} (+${structure.overheadDistancePct}%)`,
      'No overhead supply or >= 10% room',
      structure.overheadResistance === null
        ? 'Weinstein ideal: minimal/no overhead resistance above current price.'
        : `${structure.overheadDistancePct}% room to prior 52-week high.`
    )
  );

  evidence.push(
    rule(
      'PRICE_VS_MA30',
      'Weekly close relative to 30-week SMA',
      priceAboveMa ? 'PASS' : 'FAIL',
      `${latest.close.toFixed(2)} vs MA30 ${ma.ma30.toFixed(2)} (${ma.priceVsMa30Pct}%)`,
      'Close > MA30',
      priceAboveMa ? 'Weekly close is above the 30-week moving average.' : 'Weekly close is below the 30-week moving average.'
    )
  );

  evidence.push(
    rule(
      'MA30_SLOPE',
      '30-week SMA 4-week slope',
      isRisingMa ? 'PASS' : 'FAIL',
      `${ma.slopePct}% (${ma.slopeDirection})`,
      `>= ${risingSlopePct}% (RISING)`,
      isRisingMa
        ? 'MA30 slope is rising, supporting an advancing trend.'
        : isFallingMa
          ? 'MA30 slope is falling, indicating downward pressure.'
          : 'MA30 slope is flat, typical of Stage 1 basing or Stage 3 topping.'
    )
  );

  evidence.push(
    rule(
      'BASE_BREAKOUT',
      'Breakout above prior base resistance',
      isBreakout ? 'PASS' : 'FAIL',
      `${latest.close.toFixed(2)} vs baseHigh ${structure.baseHigh.toFixed(2)}`,
      'Close > baseHigh',
      isBreakout
        ? `Closed above prior ${structure.baseWindowWeeks}-week base high.`
        : `Trading within or below prior ${structure.baseWindowWeeks}-week base high.`
    )
  );

  evidence.push(
    rule(
      'BREAKOUT_VOLUME',
      'Breakout week volume ratio vs 10-week baseline',
      hasVolumeConfirm === null ? 'N/A' : (hasVolumeConfirm ? 'PASS' : 'FAIL'),
      vol.available ? `${vol.volumeRatio}x` : 'N/A',
      `>= ${breakoutVolumeThreshold}x`,
      !vol.available
        ? 'Insufficient weekly volume history.'
        : hasVolumeConfirm
          ? 'Volume confirms institutional participation.'
          : 'Volume below breakout confirmation threshold.'
    )
  );

  evidence.push(
    rule(
      'MANSFIELD_RS',
      'Mansfield Relative Strength vs NIFTY 50',
      hasPositiveRs === null ? 'N/A' : (hasPositiveRs ? 'PASS' : 'FAIL'),
      rs.available ? `${rs.mansfieldRs}%` : 'N/A',
      '> 0%',
      !rs.available
        ? 'Insufficient aligned benchmark history for 52-week Mansfield RS.'
        : hasPositiveRs
          ? 'Stock is outperforming NIFTY 50 relative to its 52-week average ratio.'
          : 'Stock is underperforming NIFTY 50 relative to its 52-week average ratio.'
    )
  );

  // Determine Weinstein stage deterministically
  let stage = STAGES.UNCLASSIFIED;
  const reasons = [];

  if (!priceAboveMa && isFallingMa) {
    stage = STAGES.STAGE_4_DECLINING;
    reasons.push('Price is below a falling 30-week moving average (Stage 4 declining).');
  } else if (priceAboveMa && isBreakout && !isFallingMa && (hasVolumeConfirm === true || isRisingMa)) {
    // Distinguish Stage 1->2 transition vs Stage 2 continuation breakout
    if (isRisingMa && priorWasAboveMa && hasHigherLows !== false) {
      stage = STAGES.STAGE_2_CONTINUATION_BREAKOUT;
      reasons.push('Breakout above prior base while already in a rising MA30 uptrend.');
    } else {
      stage = STAGES.STAGE_1_TO_2_TRANSITION;
      reasons.push('Breakout above base high as MA30 flattens/turns up from basing structure.');
    }
  } else if (priceAboveMa && isRisingMa) {
    // Check pullback within rising trend
    if (priceNearMa && hasHigherLows !== false) {
      stage = STAGES.STAGE_2_PULLBACK;
      reasons.push('Constructive pullback near a rising 30-week moving average.');
    } else {
      stage = STAGES.STAGE_2_ADVANCING;
      reasons.push('Price is above a rising 30-week moving average.');
    }
  } else if ((isFlatMa || isFallingMa) && priceAboveMa && hasLowerHighs === true) {
    stage = STAGES.STAGE_3_TOPPING;
    reasons.push('Flattening/rolling MA30 with lower highs signals possible Stage 3 topping distribution.');
  } else if (isFlatMa && !isBreakout) {
    if (priorWasAdvancing === true) {
      stage = STAGES.STAGE_3_TOPPING;
      reasons.push('MA30 flattened after a prior advance above MA30 — classic Weinstein Stage 3 topping area.');
    } else if (structure.isTightBase) {
      stage = STAGES.STAGE_1_BASE;
      reasons.push(`Price consolidating inside a ${structure.baseRangePct}% range around a flat MA30 (Stage 1 base).`);
    } else {
      stage = STAGES.STAGE_3_TOPPING;
      reasons.push('Wide, volatile range around a flat MA30 without breakout suggests topping/distribution.');
    }
  } else if (!priceAboveMa && !isFallingMa) {
    stage = STAGES.STAGE_3_TOPPING;
    reasons.push('Price slipped below a non-falling MA30; caution for potential topping/transition.');
  } else {
    // Price above MA30 alone with falling MA and no breakout is NOT Stage 2!
    stage = STAGES.UNCLASSIFIED;
    reasons.push('Price is above MA30, but MA30 slope is still falling without confirmed breakout structure.');
  }

  // Coverage metric (never called probability)
  const availableChecks = [true, true, true, vol.available, rs.available];
  const coveragePct = Math.round((availableChecks.filter(Boolean).length / availableChecks.length) * 100);

  return {
    symbol: String(symbol || '').toUpperCase(),
    stage,
    status: DATA_STATUS.OK,
    coveragePct,
    asOfTimestamp: latest.timestamp,
    close: latest.close,
    baseHigh: structure.baseHigh,
    baseLow: structure.baseLow,
    detectionWindowWeeks: structure.baseWindowWeeks,
    swingHighs: structure.swingHighs,
    swingLows: structure.swingLows,
    indicators: { ma, volume: vol, rs, structure },
    evidence,
    reasons
  };
}
