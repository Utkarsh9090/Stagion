/**
 * Pure, deterministic chart indicator calculations for any timeframe (1D, 1W, 1M).
 * Computed strictly on the server so the client never recalculates conflicting math.
 */

export function computeSma(candles, period) {
  const out = new Array(candles.length).fill(null);
  if (!Array.isArray(candles) || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const close = candles[i]?.close;
    if (typeof close !== 'number' || !Number.isFinite(close)) continue;
    sum += close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) {
      out[i] = Number((sum / period).toFixed(2));
    }
  }
  return out;
}

export function computeEma(candles, period) {
  const out = new Array(candles.length).fill(null);
  if (!Array.isArray(candles) || period <= 0 || candles.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    sum += candles[i].close;
  }
  let ema = sum / period;
  out[period - 1] = Number(ema.toFixed(2));
  for (let i = period; i < candles.length; i += 1) {
    ema = candles[i].close * k + ema * (1 - k);
    out[i] = Number(ema.toFixed(2));
  }
  return out;
}

export function computeBollingerBands(candles, period = 20, stdDevMult = 2) {
  const upper = new Array(candles.length).fill(null);
  const middle = new Array(candles.length).fill(null);
  const lower = new Array(candles.length).fill(null);
  if (!Array.isArray(candles) || candles.length < period) return { upper, middle, lower };

  for (let i = period - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) sum += candles[j].close;
    const mean = sum / period;
    let sqDiff = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const d = candles[j].close - mean;
      sqDiff += d * d;
    }
    const sd = Math.sqrt(sqDiff / period);
    middle[i] = Number(mean.toFixed(2));
    upper[i] = Number((mean + stdDevMult * sd).toFixed(2));
    lower[i] = Number((mean - stdDevMult * sd).toFixed(2));
  }
  return { upper, middle, lower };
}

export function computeRsi(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (!Array.isArray(candles) || candles.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));

  for (let i = period + 1; i < candles.length; i += 1) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));
  }
  return out;
}

function toSeries(candles, values) {
  const pts = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (values[i] !== null && values[i] !== undefined) {
      pts.push({ timestamp: candles[i].timestamp, value: values[i] });
    }
  }
  return pts;
}

/**
 * Bundle all toggleable chart overlay/oscillator indicator series for a candle list.
 */
export function buildChartIndicators(candles = []) {
  const valid = candles.filter((c) => c && c.timestamp && typeof c.close === 'number' && Number.isFinite(c.close));
  const bb = computeBollingerBands(valid, 20, 2);

  return {
    sma10: toSeries(valid, computeSma(valid, 10)),
    sma20: toSeries(valid, computeSma(valid, 20)),
    sma30: toSeries(valid, computeSma(valid, 30)),
    sma50: toSeries(valid, computeSma(valid, 50)),
    ema20: toSeries(valid, computeEma(valid, 20)),
    ema50: toSeries(valid, computeEma(valid, 50)),
    bbUpper: toSeries(valid, bb.upper),
    bbMiddle: toSeries(valid, bb.middle),
    bbLower: toSeries(valid, bb.lower),
    rsi14: toSeries(valid, computeRsi(valid, 14))
  };
}
