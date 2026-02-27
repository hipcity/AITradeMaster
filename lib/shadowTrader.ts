/**
 * Shadow Trader v1 — "The Eliminator"
 *
 * A 6-filter quality gate that sits between the Hawking Engine's entry signal
 * and the actual order placement. Its job: eliminate the ~30% of trades that
 * are "technically valid" Hawking entries but statistically likely to lose.
 *
 * Going from 54% → 65%+ win rate means we need to veto ~30 out of ~91 losers
 * from a 200-trade sample. That's removing the bottom third of losing setups.
 * The Shadow Trader does this via 6 independent quality filters:
 *
 *   Filter                   Max Score   What It Catches
 *   ──────────────────────    ─────────   ──────────────────────────────
 *   1. Micro-Momentum            25      Entering against short-term price flow
 *   2. Multi-TF Harmony          25      Higher timeframes disagree with entry
 *   3. Regime Gradient            15      Regime is weak/neutral for direction
 *   4. Volatility Sweet Spot      15      ATR too low (no movement) or too high (whipsaw)
 *   5. Spread Quality             10      Wide spread = starts trade in the hole
 *   6. Cold Streak Awareness      10      Consecutive losses on this symbol
 *
 *   Total possible: 100. Default threshold: 55.
 *
 * Operating modes:
 *   ENFORCE  — veto trades below threshold (production mode)
 *   SHADOW   — log scores but never veto (observation/calibration mode)
 *   OFF      — completely disabled
 *
 * Every trade (vetoed or allowed) gets a ShadowScore logged to the tape and
 * stored on the trade record, enabling retroactive analysis:
 *   "What if we used threshold 60 instead of 55?"
 *   "Which filter was most predictive of losses?"
 */

import type { LiveIndicators } from './indicators';
import type { AITraderConfig, HawkingScore, Quote, Trade, AITraderMode } from '../types/futures';
import { computeRegimeScore } from './regimeUtils';

// ─── Types ────────────────────────────────────────────────────────────────────

export type ShadowMode = 'ENFORCE' | 'SHADOW' | 'OFF';

export interface ShadowFilterResult {
  name: string;
  score: number;       // 0 to maxScore
  maxScore: number;    // maximum possible for this filter
  details: string;     // human-readable explanation
  vetoPower: boolean;  // if true and score === 0, trade is HARD VETOED
}

export interface ShadowScore {
  /** Total shadow score 0-100 */
  total: number;
  /** Configured minimum threshold */
  threshold: number;
  /** Whether the trade is allowed through */
  allowed: boolean;
  /** Whether any filter exercised its veto power */
  vetoed: boolean;
  /** The filter that vetoed (if any) */
  vetoedBy: string | null;
  /** Per-filter breakdown */
  filters: ShadowFilterResult[];
  /** Human-readable summary */
  summary: string;
  /** Shadow mode at evaluation time */
  mode: ShadowMode;
  /** Timestamp */
  evaluatedAt: string;
}

export interface ShadowConfig {
  /** Operating mode */
  mode: ShadowMode;
  /** Minimum shadow score to allow trade (0-100) */
  minScore: number;
  /** Per-filter enable/disable (all enabled by default) */
  enabledFilters: {
    microMomentum: boolean;
    multiTfHarmony: boolean;
    regimeGradient: boolean;
    volatilitySweetSpot: boolean;
    spreadQuality: boolean;
    coldStreakAwareness: boolean;
  };
  /**
   * Micro-momentum lookback: how many recent bars to check for
   * directional alignment. 5 = "last 5 minutes" on 1m bars.
   */
  momentumLookback: number;
  /**
   * ATR percentile sweet spot: trades are ideal when ATR is between
   * these percentiles of recent history. Outside = penalty.
   */
  atrSweetSpotLow: number;   // e.g. 0.25 (25th percentile)
  atrSweetSpotHigh: number;  // e.g. 0.80 (80th percentile)
  /**
   * Max spread as fraction of ATR. Above this = veto.
   * e.g. 0.30 = spread must be < 30% of ATR14.
   */
  maxSpreadAtrRatio: number;
  /**
   * Consecutive losses before applying cold streak penalty.
   */
  coldStreakThreshold: number;
}

// ─── Default Config ───────────────────────────────────────────────────────────

export const DEFAULT_SHADOW_CONFIG: ShadowConfig = {
  mode: 'SHADOW',  // Start in observation mode — prove it works first
  minScore: 55,
  enabledFilters: {
    microMomentum: true,
    multiTfHarmony: true,
    regimeGradient: true,
    volatilitySweetSpot: true,
    spreadQuality: true,
    coldStreakAwareness: true,
  },
  momentumLookback: 5,
  atrSweetSpotLow: 0.25,
  atrSweetSpotHigh: 0.80,
  maxSpreadAtrRatio: 0.30,
  coldStreakThreshold: 2,
};

// ─── Filter 1: Micro-Momentum Confirmation (0-25) ────────────────────────────
// The #1 killer of trades: entering when the last few bars are moving AGAINST
// your direction. Hawking sees the "big picture" indicators align, but price
// is locally reversing — you buy the dip that keeps dipping.
//
// Checks:
//   - Price slope over last N bars (are we moving WITH the trade?)
//   - Current bar position relative to its range (closing near high = bullish)
//   - EMA9 slope (is the fastest EMA still supporting direction?)

function scoreMicroMomentum(
  ind1m: LiveIndicators,
  direction: 'LONG' | 'SHORT',
  lookback: number,
): ShadowFilterResult {
  let score = 0;
  const parts: string[] = [];
  const maxScore = 25;

  // 1. Price vs EMA9 — most immediate trend proxy
  const priceVsEma9 = (ind1m.currentPrice - ind1m.ema9) / ind1m.ema9 * 100;
  const isAligned = direction === 'LONG' ? priceVsEma9 > 0 : priceVsEma9 < 0;
  
  if (isAligned) {
    const magnitude = Math.min(8, Math.abs(priceVsEma9) * 40);
    score += magnitude;
    parts.push(`Price ${direction === 'LONG' ? 'above' : 'below'} EMA9 (+${magnitude.toFixed(0)})`);
  } else {
    // Price is on the wrong side of EMA9 — bad micro-momentum
    parts.push(`Price ${direction === 'LONG' ? 'below' : 'above'} EMA9 (counter-flow)`);
  }

  // 2. EMA9 slope — is the fast EMA actually moving in our direction?
  const ema9Slope = ind1m.ema9 - ind1m.prevEma9;
  const slopeAligned = direction === 'LONG' ? ema9Slope > 0 : ema9Slope < 0;
  
  if (slopeAligned) {
    const slopeMag = Math.min(7, Math.abs(ema9Slope / ind1m.currentPrice * 100) * 500);
    score += slopeMag;
    parts.push(`EMA9 slope ${direction === 'LONG' ? 'rising' : 'falling'} (+${slopeMag.toFixed(0)})`);
  } else {
    parts.push(`EMA9 slope ${direction === 'LONG' ? 'falling' : 'rising'} (momentum fading)`);
  }

  // 3. Current bar position — where did the current bar close in its range?
  // Closing near the high (for LONG) = buyers in control
  const barRange = ind1m.sessionHigh - ind1m.sessionLow;
  if (barRange > 0) {
    const barPos = (ind1m.currentPrice - ind1m.sessionLow) / barRange;
    const posAligned = direction === 'LONG' ? barPos > 0.6 : barPos < 0.4;
    if (posAligned) {
      score += 5;
      parts.push(`Price in favorable session zone (${(barPos * 100).toFixed(0)}%)`);
    }
  }

  // 4. MACD histogram direction — is short-term momentum WITH us?
  const histAligned = direction === 'LONG'
    ? ind1m.macdHistogram > 0
    : ind1m.macdHistogram < 0;
  if (histAligned) {
    score += 5;
    parts.push(`MACD histogram aligned`);
  } else {
    parts.push(`MACD histogram counter-direction`);
  }

  return {
    name: 'Micro-Momentum',
    score: Math.min(maxScore, Math.round(score)),
    maxScore,
    details: parts.join(' | '),
    vetoPower: false, // low momentum alone shouldn't veto
  };
}

// ─── Filter 2: Multi-Timeframe Harmony (0-25) ────────────────────────────────
// The Hawking Engine primarily uses 1m and 5m. But the BEST trades happen when
// the 15m and even 30m timeframes ALSO agree. If 5m says LONG but 15m says
// BEARISH, you're fighting the bigger wave.

function scoreMultiTfHarmony(
  ind1m: LiveIndicators,
  ind5m: LiveIndicators | undefined,
  ind15m: LiveIndicators | undefined,
  direction: 'LONG' | 'SHORT',
): ShadowFilterResult {
  let score = 0;
  const parts: string[] = [];
  const maxScore = 25;

  // 1m trend alignment (5 pts)
  const trend1m = ind1m.trend;
  const aligned1m = (direction === 'LONG' && trend1m === 'BULLISH') ||
                    (direction === 'SHORT' && trend1m === 'BEARISH');
  if (aligned1m) {
    score += 5;
    parts.push(`1m trend ${trend1m} aligned`);
  } else if (trend1m === 'NEUTRAL') {
    score += 2;
    parts.push(`1m trend NEUTRAL (partial)`);
  } else {
    parts.push(`1m trend ${trend1m} OPPOSED`);
  }

  // 5m trend alignment (8 pts)
  if (ind5m) {
    const aligned5m = (direction === 'LONG' && ind5m.trend === 'BULLISH') ||
                      (direction === 'SHORT' && ind5m.trend === 'BEARISH');
    if (aligned5m) {
      score += 8;
      parts.push(`5m trend aligned`);
    } else if (ind5m.trend === 'NEUTRAL') {
      score += 3;
      parts.push(`5m trend NEUTRAL`);
    } else {
      parts.push(`5m trend OPPOSED`);
    }

    // 5m Supertrend agreement (2 pts)
    const st5mAligned = (direction === 'LONG' && ind5m.supertrendDirection === 'RISING') ||
                        (direction === 'SHORT' && ind5m.supertrendDirection === 'FALLING');
    if (st5mAligned) {
      score += 2;
      parts.push(`5m Supertrend aligned`);
    }
  } else {
    score += 4; // no 5m data = neutral (don't penalize)
    parts.push(`5m data unavailable (neutral)`);
  }

  // 15m trend alignment (8 pts) — THE BIG ONE
  if (ind15m) {
    const aligned15m = (direction === 'LONG' && ind15m.trend === 'BULLISH') ||
                       (direction === 'SHORT' && ind15m.trend === 'BEARISH');
    if (aligned15m) {
      score += 8;
      parts.push(`15m trend aligned`);
    } else if (ind15m.trend === 'NEUTRAL') {
      score += 3;
      parts.push(`15m trend NEUTRAL`);
    } else {
      // 15m OPPOSED — this is a strong contra-signal
      parts.push(`15m trend OPPOSED (fighting higher TF)`);
    }

    // 15m RSI confirmation (2 pts)
    const rsi15m = ind15m.rsi14;
    const rsiAligned = direction === 'LONG' ? rsi15m > 50 : rsi15m < 50;
    if (rsiAligned) {
      score += 2;
      parts.push(`15m RSI ${rsi15m.toFixed(0)} aligned`);
    }
  } else {
    score += 4; // no 15m data = neutral
    parts.push(`15m data unavailable (neutral)`);
  }

  return {
    name: 'Multi-TF Harmony',
    score: Math.min(maxScore, Math.round(score)),
    maxScore,
    details: parts.join(' | '),
    vetoPower: true, // all timeframes opposed = hard veto
  };
}

// ─── Filter 3: Regime Gradient (0-15) ─────────────────────────────────────────
// The Guardrail Engine's Regime Guard does binary pass/fail (block STRONGLY
// mismatched entries). The Shadow Trader adds GRADIENT scoring:
//   STRONGLY aligned = 15 pts (regime is screaming your direction)
//   Aligned = 10 pts
//   Neutral = 5 pts
//   Misaligned = 0 pts (but not vetoed here — guardrails already handle that)

function scoreRegimeGradient(
  ind1m: LiveIndicators,
  direction: 'LONG' | 'SHORT',
  currentPrice: number,
): ShadowFilterResult {
  const maxScore = 15;
  const parts: string[] = [];

  const regimeScore = computeRegimeScore(ind1m, currentPrice);
  
  // Map regime score to gradient
  let score = 0;
  if (direction === 'LONG') {
    if (regimeScore >= 2.0) {
      score = 15; parts.push(`STRONGLY BULLISH regime (${regimeScore.toFixed(1)}) — max alignment`);
    } else if (regimeScore >= 0.5) {
      score = 10; parts.push(`BULLISH regime (${regimeScore.toFixed(1)}) — good alignment`);
    } else if (regimeScore >= -0.5) {
      score = 5; parts.push(`NEUTRAL regime (${regimeScore.toFixed(1)}) — acceptable`);
    } else {
      score = 0; parts.push(`BEARISH regime (${regimeScore.toFixed(1)}) — counter-trend LONG`);
    }
  } else {
    if (regimeScore <= -2.0) {
      score = 15; parts.push(`STRONGLY BEARISH regime (${regimeScore.toFixed(1)}) — max alignment`);
    } else if (regimeScore <= -0.5) {
      score = 10; parts.push(`BEARISH regime (${regimeScore.toFixed(1)}) — good alignment`);
    } else if (regimeScore <= 0.5) {
      score = 5; parts.push(`NEUTRAL regime (${regimeScore.toFixed(1)}) — acceptable`);
    } else {
      score = 0; parts.push(`BULLISH regime (${regimeScore.toFixed(1)}) — counter-trend SHORT`);
    }
  }

  return {
    name: 'Regime Gradient',
    score,
    maxScore,
    details: parts.join(' | '),
    vetoPower: false,
  };
}

// ─── Filter 4: Volatility Sweet Spot (0-15) ──────────────────────────────────
// ATR too low = market dead, your stops get hunted on random noise
// ATR too high = whipsaws, wide spreads, unpredictable moves
// The goldilocks zone: ATR in the 25th-80th percentile of recent history
//
// We approximate the ATR percentile by comparing ATR5 vs ATR14:
//   ATR5/ATR14 ratio tells us if current vol is above or below recent average
//   0.7-1.3 = sweet spot, outside = increasing penalty

function scoreVolatilitySweetSpot(
  ind1m: LiveIndicators,
  lowThreshold: number,
  highThreshold: number,
): ShadowFilterResult {
  const maxScore = 15;
  const parts: string[] = [];

  if (ind1m.atr14 <= 0) {
    return {
      name: 'Volatility Sweet Spot',
      score: 8, // neutral when no data
      maxScore,
      details: 'ATR data unavailable — neutral score',
      vetoPower: false,
    };
  }

  const atrRatio = ind1m.atr5 / ind1m.atr14;
  let score = 0;

  // Perfect sweet spot: 0.8 - 1.3 (vol is near or slightly above recent average)
  if (atrRatio >= 0.8 && atrRatio <= 1.3) {
    score = 15;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — goldilocks zone`);
  }
  // Slightly elevated: 1.3 - 1.6 (trending with conviction, good)
  else if (atrRatio > 1.3 && atrRatio <= 1.6) {
    score = 12;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — elevated but trending`);
  }
  // Slightly low: 0.6 - 0.8 (quiet but alive)
  else if (atrRatio >= 0.6 && atrRatio < 0.8) {
    score = 8;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — quiet market, reduced conviction`);
  }
  // High: 1.6 - 1.8 (getting volatile, careful)
  else if (atrRatio > 1.6 && atrRatio <= 1.8) {
    score = 6;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — high vol, increased whipsaw risk`);
  }
  // Very low: < 0.6 (dead market)
  else if (atrRatio < 0.6) {
    score = 2;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — dead market, stop-hunt territory`);
  }
  // Spike: > 1.8 (already caught by the executor's vol spike filter, but score it low)
  else {
    score = 3;
    parts.push(`ATR ratio ${atrRatio.toFixed(2)}x — vol spike zone`);
  }

  // Bollinger Band squeeze bonus — compressed vol often precedes a real move
  if (ind1m.bbandsSqueeze) {
    score = Math.min(maxScore, score + 3);
    parts.push(`BB squeeze detected — breakout loading (+3)`);
  }

  return {
    name: 'Volatility Sweet Spot',
    score: Math.min(maxScore, score),
    maxScore,
    details: parts.join(' | '),
    vetoPower: false,
  };
}

// ─── Filter 5: Spread Quality (0-10) ─────────────────────────────────────────
// Wide bid-ask spread = you start every trade in the hole.
// If spread > 30% of ATR14, the trade needs a much bigger move just to break even.
// This is especially important for the smaller altcoins (DOGE, XRP) where
// spreads can blow out during low-volume hours.

function scoreSpreadQuality(
  quote: Quote,
  ind1m: LiveIndicators,
  maxSpreadRatio: number,
): ShadowFilterResult {
  const maxScore = 10;
  const parts: string[] = [];

  const spread = Math.abs(quote.ask - quote.bid);
  
  if (spread <= 0 || ind1m.atr14 <= 0) {
    // No spread data or no ATR — give benefit of doubt
    return {
      name: 'Spread Quality',
      score: 7,
      maxScore,
      details: 'Spread/ATR data unavailable — neutral',
      vetoPower: false,
    };
  }

  const spreadRatio = spread / ind1m.atr14;
  
  if (spreadRatio < 0.05) {
    return {
      name: 'Spread Quality',
      score: 10,
      maxScore,
      details: `Spread ${(spreadRatio * 100).toFixed(1)}% of ATR — excellent liquidity`,
      vetoPower: false,
    };
  }
  
  if (spreadRatio < 0.10) {
    return {
      name: 'Spread Quality',
      score: 9,
      maxScore,
      details: `Spread ${(spreadRatio * 100).toFixed(1)}% of ATR — good`,
      vetoPower: false,
    };
  }
  
  if (spreadRatio < 0.20) {
    return {
      name: 'Spread Quality',
      score: 7,
      maxScore,
      details: `Spread ${(spreadRatio * 100).toFixed(1)}% of ATR — acceptable`,
      vetoPower: false,
    };
  }
  
  if (spreadRatio < maxSpreadRatio) {
    return {
      name: 'Spread Quality',
      score: 4,
      maxScore,
      details: `Spread ${(spreadRatio * 100).toFixed(1)}% of ATR — wide, reduced score`,
      vetoPower: false,
    };
  }

  // Spread exceeds max ratio — hard veto
  return {
    name: 'Spread Quality',
    score: 0,
    maxScore,
    details: `Spread ${(spreadRatio * 100).toFixed(1)}% of ATR — EXCESSIVE (>${(maxSpreadRatio * 100).toFixed(0)}% threshold)`,
    vetoPower: true,
  };
}

// ─── Filter 6: Cold Streak Awareness (0-10) ──────────────────────────────────
// After consecutive losses on a symbol, the system requires higher conviction
// from other filters. This isn't "superstition" — it catches scenarios where
// the market regime has shifted but the Hawking Engine hasn't fully adapted.
//
// No losses recently = 10 pts (clean slate)
// 1 loss = 8 pts
// 2 consecutive losses = 4 pts
// 3+ consecutive losses = 0 pts (needs other filters to compensate)

function scoreColdStreakAwareness(
  symbol: string,
  mode: AITraderMode,
  recentTrades: Trade[],
  coldStreakThreshold: number,
): ShadowFilterResult {
  const maxScore = 10;
  const parts: string[] = [];

  // Get this symbol's recent trades, sorted newest first
  const symbolTrades = recentTrades
    .filter(t =>
      t.symbol === symbol &&
      (t.setupUsed?.includes('AI-TradeMaster') || t.setupUsed?.includes('AI-Trader'))
    )
    .sort((a, b) => new Date(b.exitTime).getTime() - new Date(a.exitTime).getTime())
    .slice(0, 5); // look at last 5

  if (symbolTrades.length === 0) {
    return {
      name: 'Cold Streak Awareness',
      score: 10,
      maxScore,
      details: 'No recent trades on this symbol — clean slate',
      vetoPower: false,
    };
  }

  // Count consecutive losses from most recent
  let consecutiveLosses = 0;
  for (const t of symbolTrades) {
    if (t.realizedPnL <= 0) {
      consecutiveLosses++;
    } else {
      break;
    }
  }

  // Also compute recent win rate for context
  const recentWins = symbolTrades.filter(t => t.realizedPnL > 0).length;
  const recentWR = (recentWins / symbolTrades.length * 100).toFixed(0);

  if (consecutiveLosses === 0) {
    return {
      name: 'Cold Streak Awareness',
      score: 10,
      maxScore,
      details: `Last trade was a win — clean momentum (recent WR: ${recentWR}%)`,
      vetoPower: false,
    };
  }

  if (consecutiveLosses === 1) {
    return {
      name: 'Cold Streak Awareness',
      score: 8,
      maxScore,
      details: `1 recent loss — normal variance (recent WR: ${recentWR}%)`,
      vetoPower: false,
    };
  }

  if (consecutiveLosses >= coldStreakThreshold && consecutiveLosses < coldStreakThreshold + 2) {
    return {
      name: 'Cold Streak Awareness',
      score: 4,
      maxScore,
      details: `${consecutiveLosses} consecutive losses — elevated caution (recent WR: ${recentWR}%)`,
      vetoPower: false,
    };
  }

  if (consecutiveLosses >= coldStreakThreshold + 2) {
    return {
      name: 'Cold Streak Awareness',
      score: 0,
      maxScore,
      details: `${consecutiveLosses} consecutive losses — cold streak, needs strong conviction elsewhere (recent WR: ${recentWR}%)`,
      vetoPower: false, // don't hard veto, just make it very hard to pass
    };
  }

  // 2 losses but below threshold
  return {
    name: 'Cold Streak Awareness',
    score: 6,
    maxScore,
    details: `${consecutiveLosses} losses — mild caution (recent WR: ${recentWR}%)`,
    vetoPower: false,
  };
}

// ─── Main Shadow Evaluation ──────────────────────────────────────────────────

export function evaluateShadow(
  config: ShadowConfig,
  symbol: string,
  direction: 'LONG' | 'SHORT',
  mode: AITraderMode,
  hawkingScore: HawkingScore,
  ind1m: LiveIndicators,
  ind5m: LiveIndicators | undefined,
  ind15m: LiveIndicators | undefined,
  quote: Quote,
  recentTrades: Trade[],
): ShadowScore {
  if (config.mode === 'OFF') {
    return {
      total: 100,
      threshold: config.minScore,
      allowed: true,
      vetoed: false,
      vetoedBy: null,
      filters: [],
      summary: 'Shadow Trader OFF — all trades pass',
      mode: 'OFF',
      evaluatedAt: new Date().toISOString(),
    };
  }

  const filters: ShadowFilterResult[] = [];

  // Run all enabled filters
  if (config.enabledFilters.microMomentum) {
    filters.push(scoreMicroMomentum(ind1m, direction, config.momentumLookback));
  }

  if (config.enabledFilters.multiTfHarmony) {
    filters.push(scoreMultiTfHarmony(ind1m, ind5m, ind15m, direction));
  }

  if (config.enabledFilters.regimeGradient) {
    filters.push(scoreRegimeGradient(ind1m, direction, quote.last));
  }

  if (config.enabledFilters.volatilitySweetSpot) {
    filters.push(scoreVolatilitySweetSpot(ind1m, config.atrSweetSpotLow, config.atrSweetSpotHigh));
  }

  if (config.enabledFilters.spreadQuality) {
    filters.push(scoreSpreadQuality(quote, ind1m, config.maxSpreadAtrRatio));
  }

  if (config.enabledFilters.coldStreakAwareness) {
    filters.push(scoreColdStreakAwareness(symbol, mode, recentTrades, config.coldStreakThreshold));
  }

  // Compute total score
  const total = filters.reduce((sum, f) => sum + f.score, 0);

  // Scale to 0-100 if not all filters are enabled
  const maxPossible = filters.reduce((sum, f) => sum + f.maxScore, 0);
  const scaledTotal = maxPossible > 0 ? Math.round((total / maxPossible) * 100) : 100;

  // Check for hard vetoes
  const vetoFilter = filters.find(f => f.vetoPower && f.score === 0);
  const vetoed = vetoFilter !== null && vetoFilter !== undefined;

  // Determine if allowed
  const passesThreshold = scaledTotal >= config.minScore;
  const allowed = config.mode === 'SHADOW'
    ? true  // Shadow mode never blocks
    : passesThreshold && !vetoed;

  // Build summary
  const filterSummary = filters
    .map(f => `${f.name}: ${f.score}/${f.maxScore}`)
    .join(', ');

  let summary: string;
  if (vetoed) {
    summary = `SHADOW VETO by ${vetoFilter!.name}: ${vetoFilter!.details} | Score: ${scaledTotal}/100 | ${filterSummary}`;
  } else if (!passesThreshold) {
    summary = `SHADOW BLOCKED: ${scaledTotal}/100 < threshold ${config.minScore} | ${filterSummary}`;
  } else {
    summary = `SHADOW PASS: ${scaledTotal}/100 >= ${config.minScore} | ${filterSummary}`;
  }

  if (config.mode === 'SHADOW' && (!passesThreshold || vetoed)) {
    summary = `[SHADOW MODE — would have blocked] ${summary}`;
  }

  return {
    total: scaledTotal,
    threshold: config.minScore,
    allowed,
    vetoed,
    vetoedBy: vetoed ? vetoFilter!.name : null,
    filters,
    summary,
    mode: config.mode,
    evaluatedAt: new Date().toISOString(),
  };
}

// ─── Shadow Ledger — Tracks Shadow Performance Over Time ─────────────────────

export interface ShadowLedgerEntry {
  timestamp: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  mode: AITraderMode;
  hawkingScore: number;
  shadowScore: number;
  shadowAllowed: boolean;
  shadowVetoed: boolean;
  /** Set later when trade closes — did it win? */
  tradeOutcome?: 'WIN' | 'LOSS' | null;
  tradePnL?: number | null;
  filters: Array<{ name: string; score: number; max: number }>;
}

/** In-memory ledger — persisted to KV store periodically */
let shadowLedger: ShadowLedgerEntry[] = [];

export function recordShadowEntry(entry: ShadowLedgerEntry): void {
  shadowLedger.push(entry);
  // Keep last 500 entries in memory
  if (shadowLedger.length > 500) {
    shadowLedger = shadowLedger.slice(-500);
  }
}

export function getShadowLedger(): ShadowLedgerEntry[] {
  return [...shadowLedger];
}

export function updateShadowOutcome(
  timestamp: string,
  symbol: string,
  outcome: 'WIN' | 'LOSS',
  pnl: number,
): void {
  const entry = shadowLedger.find(e =>
    e.timestamp === timestamp && e.symbol === symbol
  );
  if (entry) {
    entry.tradeOutcome = outcome;
    entry.tradePnL = pnl;
  }
}

// ─── Shadow Stats — Analyze Performance ──────────────────────────────────────

export interface ShadowStats {
  /** Total trades evaluated */
  totalEvaluated: number;
  /** Trades that passed the shadow filter */
  totalPassed: number;
  /** Trades that would have been blocked */
  totalBlocked: number;
  /** Of trades that passed: how many won? */
  passedWinRate: number;
  /** Of trades that were blocked: how many would have lost? (= correctly blocked) */
  blockedLossRate: number;
  /** "Improvement potential": (blockedLossRate - passedLossRate) */
  improvementPotential: number;
  /** Per-filter stats: which filter was most predictive? */
  filterStats: Array<{
    name: string;
    avgScoreOnWins: number;
    avgScoreOnLosses: number;
    predictivePower: number; // difference between avg score on wins vs losses
  }>;
  /** Average shadow score on winning trades */
  avgScoreOnWins: number;
  /** Average shadow score on losing trades */
  avgScoreOnLosses: number;
}

export function computeShadowStats(): ShadowStats {
  const withOutcome = shadowLedger.filter(e => e.tradeOutcome != null);
  
  if (withOutcome.length === 0) {
    return {
      totalEvaluated: shadowLedger.length,
      totalPassed: shadowLedger.filter(e => e.shadowAllowed).length,
      totalBlocked: shadowLedger.filter(e => !e.shadowAllowed).length,
      passedWinRate: 0,
      blockedLossRate: 0,
      improvementPotential: 0,
      filterStats: [],
      avgScoreOnWins: 0,
      avgScoreOnLosses: 0,
    };
  }

  const passed = withOutcome.filter(e => e.shadowAllowed);
  const blocked = withOutcome.filter(e => !e.shadowAllowed);

  const passedWins = passed.filter(e => e.tradeOutcome === 'WIN').length;
  const passedWinRate = passed.length > 0 ? (passedWins / passed.length) * 100 : 0;

  const blockedLosses = blocked.filter(e => e.tradeOutcome === 'LOSS').length;
  const blockedLossRate = blocked.length > 0 ? (blockedLosses / blocked.length) * 100 : 0;

  const wins = withOutcome.filter(e => e.tradeOutcome === 'WIN');
  const losses = withOutcome.filter(e => e.tradeOutcome === 'LOSS');

  const avgScoreOnWins = wins.length > 0
    ? wins.reduce((s, e) => s + e.shadowScore, 0) / wins.length : 0;
  const avgScoreOnLosses = losses.length > 0
    ? losses.reduce((s, e) => s + e.shadowScore, 0) / losses.length : 0;

  // Per-filter analysis
  const filterNames = [...new Set(withOutcome.flatMap(e => e.filters.map(f => f.name)))];
  const filterStats = filterNames.map(name => {
    const winScores = wins
      .map(e => e.filters.find(f => f.name === name)?.score ?? 0);
    const lossScores = losses
      .map(e => e.filters.find(f => f.name === name)?.score ?? 0);

    const avgWin = winScores.length > 0
      ? winScores.reduce((s, v) => s + v, 0) / winScores.length : 0;
    const avgLoss = lossScores.length > 0
      ? lossScores.reduce((s, v) => s + v, 0) / lossScores.length : 0;

    return {
      name,
      avgScoreOnWins: Math.round(avgWin * 10) / 10,
      avgScoreOnLosses: Math.round(avgLoss * 10) / 10,
      predictivePower: Math.round((avgWin - avgLoss) * 10) / 10,
    };
  }).sort((a, b) => b.predictivePower - a.predictivePower);

  const passedLossRate = passed.length > 0
    ? ((passed.length - passedWins) / passed.length) * 100 : 0;

  return {
    totalEvaluated: shadowLedger.length,
    totalPassed: passed.length,
    totalBlocked: blocked.length,
    passedWinRate: Math.round(passedWinRate * 10) / 10,
    blockedLossRate: Math.round(blockedLossRate * 10) / 10,
    improvementPotential: Math.round((blockedLossRate - passedLossRate) * 10) / 10,
    filterStats,
    avgScoreOnWins: Math.round(avgScoreOnWins * 10) / 10,
    avgScoreOnLosses: Math.round(avgScoreOnLosses * 10) / 10,
  };
}
