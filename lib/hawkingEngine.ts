/**
 * Hawking Scoring Engine — The "Stephen Hawking" 5-Factor Composite Analysis
 *
 * This is NOT a checklist (like hunters). This is a jury deliberation — five
 * independent expert panels must reach consensus before any trade fires.
 *
 * Two modes:
 *   DAY_TRADER  — EMA 9/12/20 stack, 1m-5m timeframes, in-and-out within an hour
 *   SWING_TRADER — Full EMA 9/20/50/200 stack, 5m-30m, holds 1-2 days
 *
 * Each factor group scores from -100 to +100. The weighted composite produces
 * a final "Hawking Score" from -100 (extreme bearish) to +100 (extreme bullish).
 *
 * Factor weights (v1.1 — tuned for crypto where trend is king):
 *   Trend Architecture  35%   (up from 30%)
 *   Momentum Dynamics   25%
 *   Volatility Regime   15%
 *   Volume Conviction   10%   (down from 15% — WS volume data is unreliable)
 *   Market Structure    15%
 *
 * Entry rules:
 *   LONG:  Score >= +threshold, with >= 3 factor groups independently positive (>= +15)
 *   SHORT: Score <= -threshold, with >= 3 factor groups independently negative (<= -15)
 *   Score must sustain above threshold for N consecutive evaluations (no fakeouts)
 */

import type { LiveIndicators } from './indicators';
import type { AITraderMode, HawkingScore, HawkingFactorScore } from '../types/futures';

// ─── Helper: clamp a score to [-100, +100] ───────────────────────────────────
function clamp(v: number, min = -100, max = 100): number {
  return Math.max(min, Math.min(max, v));
}

// ─── Mode-Specific Weight Profiles ────────────────────────────────────────────
//
// Night mode rationale:
//   • Trend Architecture 45% (up from 35%) — in thin books, trend is the ONLY
//     reliable signal. EMA stacks and Supertrend work even at 3 AM.
//   • Momentum Dynamics 20% (down from 25%) — RSI/MACD whipsaw more in low vol.
//   • Volatility Regime 10% (down from 15%) — ATR is just "low" all night, not informative.
//   • Volume Conviction 0% (down from 10%) — forced to dataAvailable=false.
//     Night volume is meaningless noise from a few retail traders.
//   • Market Structure 25% (up from 15%) — VWAP recalculated from Asian session
//     start, session highs/lows, EMA levels all still work and matter MORE
//     because there's less noise to obscure the structural levels.
//
const WEIGHT_PROFILES: Record<AITraderMode, [number, number, number, number, number]> = {
  DAY_TRADER:    [0.35, 0.25, 0.15, 0.10, 0.15],
  SWING_TRADER:  [0.35, 0.25, 0.15, 0.10, 0.15],
  NIGHT_TRADER:  [0.45, 0.20, 0.10, 0.00, 0.25],
};

// ─── Factor 1: Trend Architecture (35% weight — day, 45% night) ──────────────
// DayTrader:  EMA 9/12/20 stack geometry + Supertrend vote + ADX proxy
// SwingTrader: EMA 9/20/50/200 full stack + multi-TF Supertrend + ADX proxy

function scoreTrendArchitecture(
  ind: LiveIndicators,
  ind5m: LiveIndicators | undefined,
  ind15m: LiveIndicators | undefined,
  mode: AITraderMode,
): HawkingFactorScore {
  let score = 0;
  const parts: string[] = [];

  if (mode === 'DAY_TRADER') {
    // EMA 9/12/20 stack alignment
    const ema9Above12 = ind.ema9 > ind.ema12;
    const ema12Above20 = ind.ema12 > ind.ema20;
    const stackBullish = ema9Above12 && ema12Above20;
    const stackBearish = !ema9Above12 && !ema12Above20;

    if (stackBullish) { score += 35; parts.push('EMA 9>12>20 BULL stack'); }
    else if (stackBearish) { score -= 35; parts.push('EMA 9<12<20 BEAR stack'); }
    else { parts.push('EMA stack mixed'); }

    // EMA fan geometry: distance between 9 and 20 as % of price
    const fanSpread = Math.abs(ind.ema9 - ind.ema20) / ind.currentPrice * 100;
    if (fanSpread > 0.15) {
      const fanBonus = Math.min(20, fanSpread * 80);
      score += stackBullish ? fanBonus : stackBearish ? -fanBonus : 0;
      parts.push(`Fan ${fanSpread.toFixed(3)}%`);
    }

    // Supertrend 1m vote
    score += ind.supertrendDirection === 'RISING' ? 15 : -15;
    parts.push(`ST 1m ${ind.supertrendDirection}`);

    // Supertrend 5m vote (if available)
    if (ind5m) {
      score += ind5m.supertrendDirection === 'RISING' ? 20 : -20;
      parts.push(`ST 5m ${ind5m.supertrendDirection}`);
    }

    // ADX proxy: ATR expansion = strong trend
    const atrRatio = ind.atr14 > 0 ? ind.atr5 / ind.atr14 : 1;
    if (atrRatio > 1.3) {
      score += score > 0 ? 10 : score < 0 ? -10 : 0; // boost current direction
      parts.push(`ATR expanding ${atrRatio.toFixed(2)}x`);
    } else if (atrRatio < 0.7) {
      score *= 0.7; // weaken conviction when ATR contracting
      parts.push(`ATR contracting ${atrRatio.toFixed(2)}x`);
    }
  } else {
    // SWING_TRADER + NIGHT_TRADER: full 9/20/50/200 stack
    // Night mode uses the swing stack because the slower EMAs filter out
    // the thin-book noise that plagues fast 9/12/20 geometry at 3 AM.
    const above920 = ind.ema9 > ind.ema20;
    const above2050 = ind.ema20 > ind.ema50;
    const above50200 = ind.ema50 > ind.sma200;

    const bullCount = [above920, above2050, above50200].filter(Boolean).length;
    const bearCount = 3 - bullCount;

    if (bullCount === 3) { score += 40; parts.push('Full BULL stack 9>20>50>200'); }
    else if (bearCount === 3) { score -= 40; parts.push('Full BEAR stack 9<20<50<200'); }
    else if (bullCount === 2) { score += 15; parts.push(`Partial BULL stack (${bullCount}/3)`); }
    else if (bearCount === 2) { score -= 15; parts.push(`Partial BEAR stack (${bearCount}/3)`); }
    else { parts.push('Stack neutral'); }

    // Multi-TF Supertrend vote: 1m + 5m + 15m
    let stVote = 0;
    stVote += ind.supertrendDirection === 'RISING' ? 1 : -1;
    if (ind5m) stVote += ind5m.supertrendDirection === 'RISING' ? 1 : -1;
    if (ind15m) stVote += ind15m.supertrendDirection === 'RISING' ? 1 : -1;
    score += stVote * 12;
    parts.push(`ST vote ${stVote > 0 ? '+' : ''}${stVote}/3`);

    // EMA 50 slope (approximated by comparing 5m ema50 vs 1m ema50 position)
    if (ind5m) {
      const slope50 = (ind.ema50 - ind5m.ema50) / ind.currentPrice * 100;
      if (Math.abs(slope50) > 0.05) {
        score += slope50 > 0 ? 10 : -10;
        parts.push(`EMA50 slope ${slope50 > 0 ? 'UP' : 'DOWN'}`);
      }
    }
  }

  return {
    name: 'Trend Architecture',
    weight: 0.35,
    rawScore: clamp(Math.round(score)),
    weightedScore: clamp(Math.round(score)) * 0.35,
    details: parts.join(' | '),
    dataAvailable: true,
  };
}

// ─── Factor 2: Momentum Dynamics (25% weight) ──────────────────────────────
// RSI position + slope + velocity, MACD histogram + slope, momentum persistence

function scoreMomentumDynamics(
  ind: LiveIndicators,
  ind5m: LiveIndicators | undefined,
  mode: AITraderMode,
): HawkingFactorScore {
  let score = 0;
  const parts: string[] = [];

  // RSI position scoring (non-linear)
  const rsi = ind.rsi14;
  if (rsi >= 60 && rsi <= 75) { score += 20; parts.push(`RSI ${rsi.toFixed(0)} bullish zone`); }
  else if (rsi >= 50 && rsi < 60) { score += 10; parts.push(`RSI ${rsi.toFixed(0)} mild bull`); }
  else if (rsi >= 40 && rsi < 50) { score -= 10; parts.push(`RSI ${rsi.toFixed(0)} mild bear`); }
  else if (rsi >= 25 && rsi < 40) { score -= 20; parts.push(`RSI ${rsi.toFixed(0)} bearish zone`); }
  else if (rsi < 25) { score += 15; parts.push(`RSI ${rsi.toFixed(0)} oversold bounce`); } // mean-reversion
  else if (rsi > 75) { score -= 15; parts.push(`RSI ${rsi.toFixed(0)} overbought fade`); }

  // RSI slope (current vs previous)
  const rsiSlope = rsi - ind.prevRsi14;
  if (Math.abs(rsiSlope) > 2) {
    const slopeScore = Math.min(15, Math.abs(rsiSlope) * 3);
    score += rsiSlope > 0 ? slopeScore : -slopeScore;
    parts.push(`RSI slope ${rsiSlope > 0 ? '+' : ''}${rsiSlope.toFixed(1)}`);
  }

  // RSI velocity context: rising from oversold = powerful, rising from overbought = weak
  if (rsiSlope > 3 && rsi < 45) { score += 15; parts.push('RSI rising from low = strong'); }
  if (rsiSlope < -3 && rsi > 55) { score -= 15; parts.push('RSI falling from high = weak'); }

  // MACD histogram magnitude
  const hist = ind.macdHistogram;
  const histPct = ind.currentPrice > 0 ? (hist / ind.currentPrice) * 10000 : 0; // bps
  if (Math.abs(histPct) > 1) {
    const macdScore = Math.min(20, Math.abs(histPct) * 5);
    score += histPct > 0 ? macdScore : -macdScore;
    parts.push(`MACD hist ${histPct > 0 ? '+' : ''}${histPct.toFixed(1)}bps`);
  }

  // MACD histogram slope (accelerating vs decelerating)
  const histSlope = hist - ind.prevMacdHistogram;
  if (Math.abs(histSlope) > 0) {
    const accel = hist > 0 && histSlope > 0 ? 10 :
                  hist < 0 && histSlope < 0 ? -10 :
                  hist > 0 && histSlope < 0 ? -5 :
                  hist < 0 && histSlope > 0 ? 5 : 0;
    score += accel;
    if (accel !== 0) parts.push(`MACD ${accel > 0 ? 'accelerating' : 'decelerating'}`);
  }

  // MACD cross events — very strong signals
  if (ind.macdCrossUp) { score += 15; parts.push('MACD CROSS UP'); }
  if (ind.macdCrossDown) { score -= 15; parts.push('MACD CROSS DOWN'); }

  // Swing trader: check 5m momentum alignment
  if (mode === 'SWING_TRADER' && ind5m) {
    if (ind5m.macdHistogram > 0 && hist > 0) { score += 10; parts.push('5m+1m MACD aligned bull'); }
    else if (ind5m.macdHistogram < 0 && hist < 0) { score -= 10; parts.push('5m+1m MACD aligned bear'); }
  }

  return {
    name: 'Momentum Dynamics',
    weight: 0.25,
    rawScore: clamp(Math.round(score)),
    weightedScore: clamp(Math.round(score)) * 0.25,
    details: parts.join(' | '),
    dataAvailable: true,
  };
}

// ─── Factor 3: Volatility Regime (15% weight) ──────────────────────────────
// BB position, ATR expansion/contraction, squeeze detection

function scoreVolatilityRegime(
  ind: LiveIndicators,
): HawkingFactorScore {
  let score = 0;
  const parts: string[] = [];

  // Bollinger Band position
  const bbRange = ind.bbandsUpper - ind.bbandsLower;
  if (bbRange > 0) {
    const bbPos = (ind.currentPrice - ind.bbandsLower) / bbRange; // 0 = at lower, 1 = at upper
    if (bbPos > 0.8) {
      // Near upper band — bullish in trend, bearish if overbought
      if (ind.trend === 'BULLISH') { score += 15; parts.push(`BB upper zone + bullish trend`); }
      else { score -= 10; parts.push(`BB upper zone + no bull trend = fade risk`); }
    } else if (bbPos < 0.2) {
      if (ind.trend === 'BEARISH') { score -= 15; parts.push(`BB lower zone + bearish trend`); }
      else { score += 10; parts.push(`BB lower zone + no bear trend = bounce zone`); }
    } else {
      parts.push(`BB mid zone (${(bbPos * 100).toFixed(0)}%)`);
    }
  }

  // ATR expansion/contraction
  const atrRatio = ind.atr14 > 0 ? ind.atr5 / ind.atr14 : 1;
  if (atrRatio > 1.3) {
    // ATR expanding + directional move = real breakout
    if (ind.trend === 'BULLISH') { score += 25; parts.push(`ATR expanding ${atrRatio.toFixed(2)}x + BULL`); }
    else if (ind.trend === 'BEARISH') { score -= 25; parts.push(`ATR expanding ${atrRatio.toFixed(2)}x + BEAR`); }
    else { score += 5; parts.push(`ATR expanding neutral`); }
  } else if (atrRatio < 0.7) {
    score *= 0.5; // squeeze the score — low conviction
    parts.push(`ATR contracting ${atrRatio.toFixed(2)}x`);
  }

  // Bollinger Band squeeze detection
  if (ind.bbandsSqueeze) {
    // Squeeze = breakout loading. Neutral until it fires.
    score += 5; // slight bullish bias in crypto
    parts.push('BB SQUEEZE detected — breakout loading');
  }

  // ATR trend change events — these are the "fire" signals
  if (ind.atrTurnedExpanding) {
    score += ind.trend === 'BULLISH' ? 20 : ind.trend === 'BEARISH' ? -20 : 0;
    parts.push(`ATR just turned EXPANDING`);
  }

  return {
    name: 'Volatility Regime',
    weight: 0.15,
    rawScore: clamp(Math.round(score)),
    weightedScore: clamp(Math.round(score)) * 0.15,
    details: parts.join(' | '),
    dataAvailable: true,
  };
}

// ─── Factor 4: Volume Conviction (10% weight) ──────────────────────────────
// Volume ratio vs average, spike detection

function scoreVolumeConviction(
  ind: LiveIndicators,
): HawkingFactorScore {
  let score = 0;
  const parts: string[] = [];

  if (ind.avgBarVolume <= 0) {
    parts.push('No volume data — excluded from composite & consensus');
    return {
      name: 'Volume Conviction',
      weight: 0.10,
      rawScore: 0,
      weightedScore: 0,
      details: parts.join(' | '),
      dataAvailable: false,
    };
  }

  const vr = ind.volumeRatio;

  // Above-average volume validates the move
  if (vr > 2.0) {
    // Volume spike — strong conviction in current direction
    const spikeScore = Math.min(40, vr * 15);
    if (ind.trend === 'BULLISH') { score += spikeScore; parts.push(`VOL SPIKE ${vr.toFixed(1)}x + BULL`); }
    else if (ind.trend === 'BEARISH') { score -= spikeScore; parts.push(`VOL SPIKE ${vr.toFixed(1)}x + BEAR`); }
    else { parts.push(`VOL SPIKE ${vr.toFixed(1)}x neutral`); }
  } else if (vr > 1.2) {
    const aboveAvg = Math.min(20, (vr - 1) * 30);
    if (ind.trend === 'BULLISH') { score += aboveAvg; }
    else if (ind.trend === 'BEARISH') { score -= aboveAvg; }
    parts.push(`Vol ${vr.toFixed(1)}x avg`);
  } else if (vr < 0.5) {
    // Low volume = low conviction, compress score
    score *= 0.5;
    parts.push(`Low vol ${vr.toFixed(1)}x — weak move`);
  } else {
    parts.push(`Vol ${vr.toFixed(1)}x avg — normal`);
  }

  // Price vs VWAP alignment with volume (institutional conviction)
  if (ind.aboveVwap && vr > 1.2) {
    score += 15; parts.push('Above VWAP on volume');
  } else if (!ind.aboveVwap && vr > 1.2) {
    score -= 15; parts.push('Below VWAP on volume');
  }

  return {
    name: 'Volume Conviction',
    weight: 0.10,
    rawScore: clamp(Math.round(score)),
    weightedScore: clamp(Math.round(score)) * 0.10,
    details: parts.join(' | '),
    dataAvailable: true,
  };
}

// ─── Factor 5: Market Structure (15% weight) ────────────────────────────────
// VWAP position, session high/low, range breakout detection

function scoreMarketStructure(
  ind: LiveIndicators,
  ind5m: LiveIndicators | undefined,
): HawkingFactorScore {
  let score = 0;
  const parts: string[] = [];

  // VWAP position — institutional anchor
  const vwapDist = (ind.currentPrice - ind.vwap) / ind.vwap * 100;
  if (Math.abs(vwapDist) < 0.05) {
    parts.push('At VWAP — decision point');
  } else if (vwapDist > 0) {
    score += Math.min(20, vwapDist * 40);
    parts.push(`${vwapDist.toFixed(2)}% above VWAP`);
  } else {
    score -= Math.min(20, Math.abs(vwapDist) * 40);
    parts.push(`${Math.abs(vwapDist).toFixed(2)}% below VWAP`);
  }

  // Session high/low breakout detection
  const sessionRange = ind.sessionHigh - ind.sessionLow;
  if (sessionRange > 0) {
    const sessionPos = (ind.currentPrice - ind.sessionLow) / sessionRange;
    if (sessionPos > 0.95) {
      score += 25; parts.push('At session HIGH — breakout zone');
    } else if (sessionPos < 0.05) {
      score -= 25; parts.push('At session LOW — breakdown zone');
    } else if (sessionPos > 0.7) {
      score += 10; parts.push(`Session upper third (${(sessionPos * 100).toFixed(0)}%)`);
    } else if (sessionPos < 0.3) {
      score -= 10; parts.push(`Session lower third (${(sessionPos * 100).toFixed(0)}%)`);
    }
  }

  // Price vs key EMA levels (structural support/resistance)
  if (ind.currentPrice > ind.ema21 && ind.currentPrice > ind.ema9) {
    score += 15; parts.push('Price above EMA9+21');
  } else if (ind.currentPrice < ind.ema21 && ind.currentPrice < ind.ema9) {
    score -= 15; parts.push('Price below EMA9+21');
  }

  // Regime confidence — how aligned is everything?
  if (ind5m) {
    const aligned1m = ind.trend;
    const aligned5m = ind5m.trend;
    if (aligned1m === aligned5m && aligned1m !== 'NEUTRAL') {
      score += aligned1m === 'BULLISH' ? 15 : -15;
      parts.push(`1m+5m regime ${aligned1m}`);
    } else if (aligned1m !== aligned5m) {
      score *= 0.7; // reduce conviction on divergence
      parts.push(`Regime divergence 1m:${aligned1m} vs 5m:${aligned5m}`);
    }
  }

  return {
    name: 'Market Structure',
    weight: 0.15,
    rawScore: clamp(Math.round(score)),
    weightedScore: clamp(Math.round(score)) * 0.15,
    details: parts.join(' | '),
    dataAvailable: true,
  };
}

// ─── Main Scoring Function ──────────────────────────────────────────────────

/** Persistence tracking — how many consecutive evals each symbol has been above/below threshold */
const persistenceMap: Record<string, { direction: 'LONG' | 'SHORT' | 'NEUTRAL'; count: number }> = {};

export function computeHawkingScore(
  symbol: string,
  mode: AITraderMode,
  ind1m: LiveIndicators,
  ind5m?: LiveIndicators,
  ind15m?: LiveIndicators,
  minScore = 55,
): HawkingScore {
  if (!ind1m.hasEnoughData) {
    return {
      symbol, mode,
      composite: 0, conviction: 0,
      direction: 'NEUTRAL', factorConsensus: 0,
      entrySignal: false, factors: [], persistenceCount: 0,
      evaluatedAt: new Date().toISOString(),
    };
  }

  // Compute all 5 factors
  const f1 = scoreTrendArchitecture(ind1m, ind5m, ind15m, mode);
  const f2 = scoreMomentumDynamics(ind1m, ind5m, mode);
  const f3 = scoreVolatilityRegime(ind1m);
  const f4 = scoreVolumeConviction(ind1m);
  const f5 = scoreMarketStructure(ind1m, ind5m);
  const factors = [f1, f2, f3, f4, f5];

  // ── Apply mode-specific weight profile ───────────────────────────────────
  // Each factor function returns hardcoded day-trader weights. Override them
  // with the mode's profile so night/swing modes use different distributions.
  const weights = WEIGHT_PROFILES[mode] ?? WEIGHT_PROFILES.DAY_TRADER;
  factors.forEach((f, i) => {
    f.weight = weights[i];
    f.weightedScore = f.rawScore * weights[i];
  });

  // ── Night mode: force Volume to unavailable ──────────────────────────────
  // Night volume on crypto exchanges is dominated by a few retail traders and
  // bots — it's noise, not signal. By marking it unavailable, the adaptive
  // weighting system redistributes its 0% weight (which is already 0 in the
  // night profile, but this ensures consensus counting also excludes it).
  if (mode === 'NIGHT_TRADER') {
    f4.dataAvailable = false;
    f4.rawScore = 0;
    f4.weightedScore = 0;
    f4.details = 'Night mode — volume excluded (thin books)';
  }

  // ── Adaptive weighting: redistribute weight of unavailable factors ────────
  // When a factor has no data (e.g. Volume with avgBarVolume=0), its 15% weight
  // is dead weight that drags the composite toward 0, making entry thresholds
  // unreachable. Instead, redistribute that weight proportionally to the
  // factors that DO have data so the composite uses the full -100..+100 range.
  const availableFactors = factors.filter(f => f.dataAvailable);
  const unavailableWeight = factors
    .filter(f => !f.dataAvailable)
    .reduce((sum, f) => sum + f.weight, 0);
  const availableWeight = availableFactors.reduce((sum, f) => sum + f.weight, 0);
  // Scale factor: e.g. if volume (0.15) is missing, remaining 0.85 weight
  // needs to produce scores as if it were 1.0 → scale = 1.0 / 0.85 ≈ 1.176
  const weightScale = availableWeight > 0 ? (availableWeight + unavailableWeight) / availableWeight : 1;

  // Compute weighted composite with adaptive weight redistribution
  let rawComposite = 0;
  for (const f of factors) {
    if (f.dataAvailable) {
      rawComposite += f.rawScore * f.weight * weightScale;
    }
    // Factors without data contribute 0 — they're excluded, not penalized
  }
  const composite = clamp(Math.round(rawComposite));

  const conviction = Math.abs(composite);
  const direction: 'LONG' | 'SHORT' | 'NEUTRAL' =
    composite >= 20 ? 'LONG' : composite <= -20 ? 'SHORT' : 'NEUTRAL';

  // ── Adaptive consensus: only count factors that have data ────────────────
  // Old: need 3 of 5 — with Volume dead, need 3 of 4 = 75% (too strict)
  // New: need ceil(N * 0.6) of N available factors where N = factors with data
  //   5 available → need 3 (60%)
  //   4 available → need 3 (75% — but Volume missing means 3/4 is achievable)
  const minConsensus = Math.min(3, Math.ceil(availableFactors.length * 0.6));

  let factorConsensus = 0;
  if (direction === 'LONG') {
    factorConsensus = availableFactors.filter(f => f.rawScore >= 15).length;
  } else if (direction === 'SHORT') {
    factorConsensus = availableFactors.filter(f => f.rawScore <= -15).length;
  }

  // Update persistence tracking
  const prevPersistence = persistenceMap[`${symbol}_${mode}`];
  let persistenceCount = 0;
  if (conviction >= minScore && factorConsensus >= minConsensus) {
    if (prevPersistence && prevPersistence.direction === direction) {
      persistenceCount = prevPersistence.count + 1;
    } else {
      persistenceCount = 1;
    }
    persistenceMap[`${symbol}_${mode}`] = { direction, count: persistenceCount };
  } else {
    persistenceMap[`${symbol}_${mode}`] = { direction: 'NEUTRAL', count: 0 };
  }

  // Entry signal: score >= threshold + consensus met + persistence met
  const entrySignal =
    conviction >= minScore &&
    factorConsensus >= minConsensus &&
    persistenceCount >= 2; // sustained for 2+ consecutive evals

  return {
    symbol, mode,
    composite, conviction, direction, factorConsensus,
    entrySignal, factors, persistenceCount,
    evaluatedAt: new Date().toISOString(),
  };
}

/** Reset persistence for a symbol (e.g., after a trade is opened) */
export function resetPersistence(symbol: string, mode: AITraderMode): void {
  persistenceMap[`${symbol}_${mode}`] = { direction: 'NEUTRAL', count: 0 };
}

/** Get a human-readable grade for a Hawking Score conviction level */
export function hawkingGrade(conviction: number): { grade: string; color: string; label: string } {
  if (conviction >= 80) return { grade: 'S', color: '#FFD700', label: 'Extreme Conviction' };
  if (conviction >= 65) return { grade: 'A', color: '#00FF88', label: 'High Conviction' };
  if (conviction >= 55) return { grade: 'B', color: '#4FC3F7', label: 'Moderate Conviction' };
  if (conviction >= 40) return { grade: 'C', color: '#FFA726', label: 'Low Conviction' };
  if (conviction >= 20) return { grade: 'D', color: '#FF7043', label: 'Weak Signal' };
  return { grade: 'F', color: '#666', label: 'No Signal' };
}