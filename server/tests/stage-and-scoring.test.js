import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyStage, STAGES } from '../src/services/stageEngine.js';
import { scoreCandidate, buildTradePlan } from '../src/services/scoringEngine.js';

function makeSyntheticCandles(closes, volumes = null) {
  return closes.map((close, i) => {
    const dt = new Date(Date.UTC(2024, 0, 5 + i * 7));
    const ts = dt.toISOString().slice(0, 10);
    return {
      symbol: 'SYNTH',
      timeframe: '1W',
      timestamp: ts,
      weekStart: ts,
      open: close * 0.99,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: volumes ? volumes[i] : 1000,
      isCompleted: true
    };
  });
}

test('classifies Stage 4 declining when price below falling MA30', () => {
  const closes = Array.from({ length: 45 }, (_, i) => 200 - i * 2);
  const result = classifyStage({ symbol: 'BEAR', weeklyCandles: makeSyntheticCandles(closes) });
  assert.equal(result.stage, STAGES.STAGE_4_DECLINING);
  const score = scoreCandidate({ classification: result });
  assert.notEqual(score.action, 'BUY_CANDIDATE');
});

test('price above MA30 alone with falling MA30 is NOT classified as Stage 2', () => {
  // Sharp long downtrend, then sudden single spike just above MA30 while MA30 is still falling
  const closes = Array.from({ length: 44 }, (_, i) => 300 - i * 3);
  const spike = closes[closes.length - 1] + 55; // above MA30 (~210) while MA30 falling
  const result = classifyStage({
    symbol: 'SPIKE',
    weeklyCandles: makeSyntheticCandles([...closes, spike])
  });
  assert.notEqual(result.stage, STAGES.STAGE_2_ADVANCING);
  assert.notEqual(result.stage, STAGES.STAGE_2_CONTINUATION_BREAKOUT);
});

test('classifies Stage 2 continuation breakout and produces BUY_CANDIDATE when RS & market pass', () => {
  const bench = makeSyntheticCandles(Array(60).fill(1000));
  const closes = [
    ...Array.from({ length: 40 }, (_, i) => 100 + i * 0.8),
    ...Array(15).fill(132),
    133, 134, 135, 136,
    145 // breakout bar
  ];
  const volumes = [...Array(59).fill(1000), 2500];
  const result = classifyStage({
    symbol: 'LEADER',
    weeklyCandles: makeSyntheticCandles(closes, volumes),
    benchmarkWeeklyCandles: bench
  });

  assert.equal(result.stage, STAGES.STAGE_2_CONTINUATION_BREAKOUT);
  const score = scoreCandidate({
    classification: result,
    marketContext: { isBullish: true, hardBlock: false },
    sectorContext: { isBullish: true, hardBlock: false }
  });
  assert.equal(score.action, 'BUY_CANDIDATE');
  assert.equal(score.scoreCoveragePct, 100);
});

test('market hard block overrides high stock score and prevents BUY_CANDIDATE', () => {
  const bench = makeSyntheticCandles(Array(60).fill(1000));
  const closes = [
    ...Array.from({ length: 40 }, (_, i) => 100 + i * 0.8),
    ...Array(15).fill(132),
    133, 134, 135, 136,
    145
  ];
  const volumes = [...Array(59).fill(1000), 2500];
  const result = classifyStage({
    symbol: 'LEADER',
    weeklyCandles: makeSyntheticCandles(closes, volumes),
    benchmarkWeeklyCandles: bench
  });

  const score = scoreCandidate({
    classification: result,
    marketContext: { isBullish: false, hardBlock: true, hardBlockReason: 'NIFTY 50 Stage 4' }
  });
  assert.notEqual(score.action, 'BUY_CANDIDATE');
  assert.ok(score.hardBlocks.length > 0);
});

test('buildTradePlan computes deterministic risk-per-share and 50/50 tranches', () => {
  const plan = buildTradePlan({
    classification: {
      close: 145,
      baseHigh: 140,
      baseLow: 125,
      indicators: { ma: { ma30: 130 } }
    },
    userRiskAmount: 10000,
    tickSize: 0.05
  });
  assert.equal(plan.available, true);
  assert.equal(plan.triggerLevel, 145);
  assert.ok(plan.stopReference < 125);
  assert.ok(plan.riskPerShare > 0);
  assert.equal(plan.tranches.length, 2);
  assert.equal(plan.tranches[0].shares + plan.tranches[1].shares, plan.totalShares);
});
