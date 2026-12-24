/**
 * Transparent, deterministic StageScope Scoring & Research-Only Trade Plan Engine.
 *
 * Weights (total 100):
 *  - Stage / MA30:           25
 *  - Mansfield RS:           20
 *  - Breakout Structure:     15
 *  - Volume Confirmation:    15
 *  - Market / Sector Align:  15
 *  - Overhead Resistance:    10
 *
 * Missing data becomes N/A and reduces `scoreCoveragePct` — never treated as a pass!
 * Research-only: NO broker execution, NO order placement, NO invented account balance.
 */

import { STAGES } from './stageEngine.js';

export const SCORE_WEIGHTS = Object.freeze({
  stageMa: 25,
  mansfieldRs: 20,
  breakoutStructure: 15,
  volume: 15,
  marketSector: 15,
  overheadResistance: 10
});

function makeComponent(id, label, weight, earned, status, actual, expected, reason) {
  return {
    id,
    label,
    weight,
    earned: status === 'N/A' ? null : Number(earned.toFixed(2)),
    status,
    actual,
    expected,
    reason
  };
}

/**
 * Score a stage classification transparently.
 */
export function scoreCandidate({
  classification,
  marketContext = null,
  sectorContext = null
} = {}) {
  const { stage, indicators = {} } = classification || {};
  const { ma, volume, rs, structure } = indicators;
  const components = [];

  // 1. Stage / MA30 (25)
  if (!ma?.available) {
    components.push(makeComponent('stageMa', 'Stage & MA30', 25, 0, 'N/A', 'N/A', 'Stage 2 / Rising MA30', 'Missing MA30 data.'));
  } else {
    let pts = 0;
    let status = 'FAIL';
    if (stage === STAGES.STAGE_2_CONTINUATION_BREAKOUT || stage === STAGES.STAGE_1_TO_2_TRANSITION) {
      pts = 25;
      status = 'PASS';
    } else if (stage === STAGES.STAGE_2_ADVANCING || stage === STAGES.STAGE_2_PULLBACK) {
      pts = 20;
      status = 'PASS';
    } else if (stage === STAGES.STAGE_1_BASE) {
      pts = 10;
      status = 'FAIL';
    } else if (stage === STAGES.STAGE_3_TOPPING) {
      pts = 4;
      status = 'FAIL';
    }
    components.push(
      makeComponent(
        'stageMa',
        'Stage & MA30',
        25,
        pts,
        status,
        `${stage} (slope ${ma.slopePct}%)`,
        'Stage 2 / 1->2 transition with non-falling MA30',
        status === 'PASS' ? 'Favorable Weinstein stage and MA30 trend.' : 'Stage does not qualify as advancing/breakout.'
      )
    );
  }

  // 2. Mansfield RS (20)
  if (!rs?.available) {
    components.push(makeComponent('mansfieldRs', 'Mansfield RS', 20, 0, 'N/A', 'N/A', '> 0% vs NIFTY 50', 'Insufficient aligned 52-week history for Mansfield RS.'));
  } else {
    let pts = 0;
    if (rs.mansfieldRs >= 5) pts = 20;
    else if (rs.mansfieldRs > 0) pts = rs.isRising ? 17 : 13;
    else if (rs.mansfieldRs > -3 && rs.isRising) pts = 7;
    const status = rs.mansfieldRs > 0 ? 'PASS' : 'FAIL';
    components.push(
      makeComponent(
        'mansfieldRs',
        'Mansfield RS',
        20,
        pts,
        status,
        `${rs.mansfieldRs}%`,
        '> 0% vs NIFTY 50',
        status === 'PASS' ? 'Outperforming NIFTY 50 on 52-week relative ratio.' : 'Lagging NIFTY 50.'
      )
    );
  }

  // 3. Breakout Structure (15)
  if (!structure?.available) {
    components.push(makeComponent('breakoutStructure', 'Breakout Structure', 15, 0, 'N/A', 'N/A', 'Tight base & breakout', 'Insufficient structure history.'));
  } else {
    let pts = 0;
    if (structure.isBreakoutAboveBase && structure.isTightBase) pts = 15;
    else if (structure.isBreakoutAboveBase) pts = 11;
    else if (structure.isTightBase) pts = 7;
    const status = structure.isBreakoutAboveBase ? 'PASS' : 'FAIL';
    components.push(
      makeComponent(
        'breakoutStructure',
        'Breakout Structure',
        15,
        pts,
        status,
        structure.isBreakoutAboveBase
          ? `Breakout (${structure.baseRangePct}% base)`
          : `Inside base (${structure.baseRangePct}% range)`,
        'Close > baseHigh from tight base (<= 35%)',
        structure.isBreakoutAboveBase ? 'Cleared prior base resistance.' : 'Still inside or below base.'
      )
    );
  }

  // 4. Volume Confirmation (15)
  if (!volume?.available) {
    components.push(makeComponent('volume', 'Breakout Volume', 15, 0, 'N/A', 'N/A', '>= 1.5x 10-week avg', 'Insufficient weekly volume history.'));
  } else {
    let pts = 0;
    if (volume.volumeRatio >= 2.0) pts = 15;
    else if (volume.volumeRatio >= 1.5) pts = 12;
    else if (volume.volumeRatio >= 1.2) pts = 7;
    else if (volume.volumeRatio >= 1.0) pts = 4;
    const status = volume.volumeRatio >= 1.5 ? 'PASS' : 'FAIL';
    components.push(
      makeComponent(
        'volume',
        'Breakout Volume',
        15,
        pts,
        status,
        `${volume.volumeRatio}x`,
        '>= 1.5x baseline (excl. breakout bar)',
        status === 'PASS' ? 'Strong volume expansion vs 10-week baseline.' : 'Volume below 1.5x confirmation threshold.'
      )
    );
  }

  // 5. Market / Sector Alignment (15)
  const marketOk = marketContext?.isBullish ?? null;
  const sectorOk = sectorContext?.isBullish ?? null;
  if (marketOk === null && sectorOk === null) {
    components.push(makeComponent('marketSector', 'Market / Sector Alignment', 15, 0, 'N/A', 'N/A', 'NIFTY 50 & Sector supportive', 'Market/sector context unavailable.'));
  } else {
    let pts = 0;
    if (marketOk === true && sectorOk === true) pts = 15;
    else if (marketOk === true && sectorOk === null) pts = 10;
    else if (marketOk === true && sectorOk === false) pts = 6;
    else if (marketOk === false && sectorOk === true) pts = 4;
    const status = marketOk === true ? (sectorOk === false ? 'FAIL' : 'PASS') : 'FAIL';
    components.push(
      makeComponent(
        'marketSector',
        'Market / Sector Alignment',
        15,
        pts,
        status,
        `Market: ${marketOk === null ? 'N/A' : marketOk ? 'SUPPORTIVE' : 'BEARISH'}, Sector: ${sectorOk === null ? 'N/A' : sectorOk ? 'SUPPORTIVE' : 'WEAK'}`,
        'Market supportive & Sector not bearish',
        marketOk === false ? 'Broad market is in Stage 4 / bearish regime.' : 'Market context evaluated.'
      )
    );
  }

  // 6. Overhead Resistance (10)
  if (!structure?.available) {
    components.push(makeComponent('overheadResistance', 'Overhead Resistance', 10, 0, 'N/A', 'N/A', 'Clear room (>= 15% or blue sky)', 'Insufficient history for overhead resistance.'));
  } else {
    let pts = 0;
    let status = 'PASS';
    if (structure.overheadResistance === null) {
      pts = 10;
    } else if (structure.overheadDistancePct >= 20) {
      pts = 8;
    } else if (structure.overheadDistancePct >= 10) {
      pts = 5;
    } else {
      pts = 2;
      status = 'FAIL';
    }
    components.push(
      makeComponent(
        'overheadResistance',
        'Overhead Resistance',
        10,
        pts,
        status,
        structure.overheadResistance === null
          ? 'No prior 52w peak overhead (Blue Sky)'
          : `${structure.overheadResistance} (+${structure.overheadDistancePct}%)`,
        'Blue sky or >= 10% headroom',
        structure.overheadResistance === null ? 'No prior 52-week overhead supply.' : `${structure.overheadDistancePct}% room to prior 52w peak.`
      )
    );
  }

  // Compute raw earned score and normalized score over available weights
  const availableComponents = components.filter((c) => c.status !== 'N/A');
  const availableWeight = availableComponents.reduce((s, c) => s + c.weight, 0);
  const rawScore = availableComponents.reduce((s, c) => s + (c.earned || 0), 0);
  const normalizedScore = availableWeight > 0 ? Number(((rawScore / availableWeight) * 100).toFixed(1)) : null;
  const scoreCoveragePct = Math.round((availableWeight / 100) * 100);

  // Hard blocks & Action assignment
  const hardBlocks = [];
  if (stage === STAGES.STAGE_1_BASE || stage === STAGES.STAGE_4_DECLINING || stage === STAGES.STAGE_3_TOPPING || stage === STAGES.UNCLASSIFIED) {
    hardBlocks.push(`Stage ${stage} cannot generate a BUY_CANDIDATE.`);
  }
  if (marketContext?.hardBlock === true) {
    hardBlocks.push(marketContext.hardBlockReason || 'Broad market regime hard block active.');
  }
  if (sectorContext?.hardBlock === true) {
    hardBlocks.push(sectorContext.hardBlockReason || 'Sector regime hard block active.');
  }

  let action = 'AVOID';
  if (hardBlocks.length === 0 && normalizedScore !== null && normalizedScore >= 70) {
    action = 'BUY_CANDIDATE';
  } else if (
    (stage === STAGES.STAGE_1_BASE ||
      stage === STAGES.STAGE_1_TO_2_TRANSITION ||
      stage === STAGES.STAGE_2_ADVANCING ||
      stage === STAGES.STAGE_2_PULLBACK ||
      stage === STAGES.STAGE_2_CONTINUATION_BREAKOUT) &&
    (normalizedScore === null || normalizedScore >= 45)
  ) {
    action = 'WATCH';
  }

  return {
    rawScore: Number(rawScore.toFixed(1)),
    availableWeight,
    normalizedScore,
    scoreCoveragePct,
    action,
    hardBlocks,
    components
  };
}

/**
 * Pure research-only trade plan calculator.
 * Never connects to a broker, never places orders, never invents account balance.
 */
export function buildTradePlan({
  classification,
  userRiskAmount = null,
  tickSize = null,
  trancheSplit = true
} = {}) {
  const close = classification?.close ?? null;
  const baseHigh = classification?.baseHigh ?? null;
  const baseLow = classification?.baseLow ?? null;
  const ma30 = classification?.indicators?.ma?.ma30 ?? null;

  if (close === null || baseHigh === null || baseLow === null) {
    return {
      available: false,
      disclaimer: 'Research-only plan. Not investment advice or automated order execution.',
      reason: 'Insufficient structural levels to compute trigger/invalidation.'
    };
  }

  const triggerLevel = Number(Math.max(close, baseHigh).toFixed(2));
  const structuralInvalidation = ma30 !== null
    ? Number(Math.min(baseLow, ma30 * 0.98).toFixed(2))
    : Number(baseLow.toFixed(2));

  const tickBuffer = typeof tickSize === 'number' && tickSize > 0 ? Number((tickSize * 2).toFixed(2)) : null;
  const stopReference = Number((structuralInvalidation - (tickBuffer || 0)).toFixed(2));
  const riskPerShare = Number((triggerLevel - stopReference).toFixed(2));

  if (riskPerShare <= 0) {
    return {
      available: false,
      disclaimer: 'Research-only plan. Not investment advice or automated order execution.',
      reason: 'Invalid stop reference (risk per share <= 0).'
    };
  }

  const riskPct = Number(((riskPerShare / triggerLevel) * 100).toFixed(2));
  const validRiskAmount = typeof userRiskAmount === 'number' && Number.isFinite(userRiskAmount) && userRiskAmount > 0
    ? userRiskAmount
    : null;
  const totalShares = validRiskAmount !== null ? Math.floor(validRiskAmount / riskPerShare) : null;

  const tranches = trancheSplit && totalShares !== null
    ? [
        { label: 'Tranche 1 (50% Breakout)', shares: Math.floor(totalShares / 2), entryReference: triggerLevel },
        { label: 'Tranche 2 (50% Confirm/Retest)', shares: totalShares - Math.floor(totalShares / 2), entryReference: triggerLevel }
      ]
    : null;

  return {
    available: true,
    disclaimer: 'Research-only plan. Not investment advice or automated order execution.',
    triggerLevel,
    structuralInvalidation,
    stopReference,
    tickSize: tickSize ?? null,
    tickBuffer: tickBuffer ?? null,
    riskPerShare,
    riskPct,
    userRiskAmount: validRiskAmount,
    totalShares,
    capitalRequired: totalShares !== null ? Number((totalShares * triggerLevel).toFixed(2)) : null,
    tranches
  };
}
