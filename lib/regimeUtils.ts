/**
 * regimeUtils.ts — Single source of truth for market regime scoring.
 *
 * Used by:
 *   • guardrailEngine.ts  (Regime Guard — hard block logic)
 *   • Hunters.tsx         (MarketRegimeBanner — visual display)
 *
 * IMPORTANT: Any change to the scoring thresholds or weights here
 * automatically applies to BOTH enforcement and the UI banner.
 * Do NOT duplicate this logic elsewhere.
 *
 * Scoring weights:
 *   EMA trend        ±1.50  (dominant signal)
 *   VWAP position    ±0.50
 *   RSI14 vs 50      ±0.50
 *   MACD histogram   ±0.50
 *   EMA9/12 cross    ±0.25  (tie-breaker)
 *   Max possible:     3.25  →  STRONGLY BULLISH at ≥2
 *   Min possible:    -3.25  →  STRONGLY BEARISH  at ≤-2
 */

import type { LiveIndicators } from './indicators';

export type Regime =
  | 'STRONGLY BEARISH'
  | 'BEARISH'
  | 'NEUTRAL'
  | 'BULLISH'
  | 'STRONGLY BULLISH';

/**
 * Returns a continuous score representing the current market regime
 * for a single symbol. Pass the symbol's own indicators and live price.
 */
export function computeRegimeScore(ind: LiveIndicators, price: number): number {
  let s = 0;
  if (ind.trend === 'BEARISH') s -= 1.5; else if (ind.trend === 'BULLISH') s += 1.5;
  if (price < ind.vwap)        s -= 0.5; else s += 0.5;
  if (ind.rsi14 < 45)          s -= 0.5; else if (ind.rsi14 > 55) s += 0.5;
  if (ind.macdHistogram < 0)   s -= 0.5; else if (ind.macdHistogram > 0) s += 0.5;
  if (!ind.ema912Bullish)      s -= 0.25; else s += 0.25;
  return s;
}

/**
 * Maps a continuous score to a labelled Regime bucket.
 * Thresholds: ≤-2 → STRONGLY BEARISH, ≤-0.5 → BEARISH,
 *             ≥2  → STRONGLY BULLISH,  ≥0.5  → BULLISH, else NEUTRAL.
 */
export function scoreToRegime(s: number): Regime {
  if (s <= -2)   return 'STRONGLY BEARISH';
  if (s <= -0.5) return 'BEARISH';
  if (s >= 2)    return 'STRONGLY BULLISH';
  if (s >= 0.5)  return 'BULLISH';
  return 'NEUTRAL';
}
