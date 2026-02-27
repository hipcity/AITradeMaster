/**
 * Real-Time Technical Indicator Engine
 * Pure functions operating on MinuteBar arrays + current price.
 * All computations are O(n) where n = bars since RTH open (max ~390).
 */

import type { MinuteBar } from './minuteStore';
import type { ORBLevels } from './minuteStore';

export interface LiveIndicators {
  // Moving averages
  vwap: number;
  ema9: number;
  ema12: number;    // For 9/12 cross detection
  ema20: number;    // For 20/50 cross bias filter
  ema21: number;
  ema50: number;    // EMA50 (different from SMA50) for 20/50 cross
  sma50: number;
  sma200: number;
  // EMA cross state (current bar)
  ema912Bullish: boolean;     // ema9 > ema12 right now
  ema2050Bullish: boolean;    // ema20 > ema50 right now
  ema921Bullish: boolean;     // ema9 > ema21 right now (same as trend===BULLISH)
  // EMA cross state (previous bar — for cross detection)
  prevEma9: number;
  prevEma12: number;
  prevEma20: number;
  prevEma21: number;  // NEW: needed for EMA9/21 cross detection
  prevEma50: number;
  ema912CrossUp: boolean;     // ema9 just crossed ABOVE ema12 this bar
  ema912CrossDown: boolean;   // ema9 just crossed BELOW ema12 this bar
  ema921CrossUp: boolean;     // ema9 just crossed ABOVE ema21 (trend flip bullish)
  ema921CrossDown: boolean;   // ema9 just crossed BELOW ema21 (trend flip bearish)
  ema2050CrossUp: boolean;    // ema20 just crossed above ema50
  ema2050CrossDown: boolean;  // ema20 just crossed below ema50
  // Momentum
  rsi14: number;
  prevRsi14: number;   // RSI from previous bar — enables CROSSES_ABOVE/BELOW detection
  macdLine: number;
  signalLine: number;
  macdHistogram: number;
  prevMacdHistogram: number;  // NEW: MACD histogram from previous bar
  macdCrossUp: boolean;       // NEW: MACD just crossed above signal (hist flipped positive)
  macdCrossDown: boolean;     // NEW: MACD just crossed below signal (hist flipped negative)
  // Volatility
  atr14: number;
  atr5: number;
  atrMomentum: 'EXPANDING' | 'CONTRACTING' | 'STABLE';
  prevAtrMomentum: 'EXPANDING' | 'CONTRACTING' | 'STABLE'; // NEW: for change detection
  atrTurnedExpanding: boolean;    // NEW: ATR just flipped TO expanding (bullish momentum)
  atrTurnedContracting: boolean;  // NEW: ATR just flipped TO contracting (momentum dying)
  bbandsUpper: number;
  bbandsMiddle: number;
  bbandsLower: number;
  bbandsWidth: number;    // NEW: (upper-lower)/middle — bandwidth as fraction
  bbandsSqueeze: boolean; // NEW: bandwidth below 2% threshold (low-vol compression)
  // Session structure
  sessionHigh: number;
  sessionLow: number;
  // For crossing detection
  prevClose: number;
  currentPrice: number;
  // Computed quality flags
  hasEnoughData: boolean;
  barsCount: number;
  // Trend
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  aboveVwap: boolean;
  rsiZone: 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL';
  /**
   * Bullish alignment score (0–3): how many of EMA/VWAP/RSI are in bullish territory.
   * Use for LONG positions. Cannot equal 3 when trend is BEARISH — so check direction first.
   */
  trendAlignmentScore: number;
  /**
   * Bearish alignment score (0–3): mirror of trendAlignmentScore for SHORT positions.
   * Equals 3 when ema9 < ema21, price below VWAP, and RSI in 30–50 zone.
   */
  bearishAlignmentScore: number;
  // Bias scores
  longBias: number;
  shortBias: number;
  // Volume intelligence (0 when no live volume data available)
  avgBarVolume: number;   // rolling 20-bar average volume
  volumeRatio: number;    // currentBarVolume / avgBarVolume  (0 = no data)
  // ── Supertrend (ATR Trailing Stop — PineScript "ATR Rising / ATR Falling") ──
  supertrendDirection: 'RISING' | 'FALLING';       // RISING = buy / ATR Rising, FALLING = sell / ATR Falling
  supertrendLine: number;                           // the trailing stop level
  supertrendFlipped: boolean;                       // direction just changed this bar
  prevSupertrendDirection: 'RISING' | 'FALLING';   // for cross detection
}

// ─── Core Math ───────────────────────────────────────────────────────────────

function calcEMA(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
  }
  return e;
}

function calcSMA(values: number[], period: number): number {
  const slice = values.slice(-period);
  if (slice.length === 0) return 0;
  return slice.reduce((s, v) => s + v, 0) / slice.length;
}

/**
 * Wilder's RSI — matches TradingView / charting platform output.
 * Uses simple average for the seed, then Wilder's exponential smoothing (α = 1/period).
 */
function calcRSI(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;

  // Seed: simple average of first `period` changes
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d;
    else avgLoss += -d;
  }
  avgGain /= period;
  avgLoss /= period;

  // Wilder's smoothing for remaining bars
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    avgGain = avgGain * (1 - 1 / period) + gain * (1 / period);
    avgLoss = avgLoss * (1 - 1 / period) + loss * (1 / period);
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcATR(bars: MinuteBar[], period = 14): number {
  const slice = bars.slice(-(period + 1));
  if (slice.length < 2) return 0;
  const trs = slice.slice(1).map((b, i) => {
    const prev = slice[i];
    return Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c));
  });
  return trs.reduce((s, v) => s + v, 0) / trs.length;
}

function calcVWAP(bars: MinuteBar[]): number {
  let cumTPV = 0, cumVol = 0;
  for (const b of bars) {
    const tp = (b.h + b.l + b.c) / 3;
    const vol = b.v > 0 ? b.v : 1;
    cumTPV += tp * vol;
    cumVol += vol;
  }
  return cumVol > 0 ? cumTPV / cumVol : (bars.length > 0 ? bars[bars.length - 1].c : 0);
}

/**
 * Proper MACD: computes the MACD line at every bar from bar 26 onward,
 * then takes a 9-period EMA of that history for the signal line.
 * O(n²) but n ≤ ~390 bars/session — fast enough.
 */
function calcMACD(closes: number[]): { macdLine: number; signalLine: number; histogram: number } {
  if (closes.length < 26) return { macdLine: 0, signalLine: 0, histogram: 0 };

  const macdHistory: number[] = [];
  for (let i = 26; i <= closes.length; i++) {
    const slice = closes.slice(0, i);
    macdHistory.push(calcEMA(slice, 12) - calcEMA(slice, 26));
  }

  const macdLine   = macdHistory[macdHistory.length - 1];
  const signalLine = macdHistory.length >= 9 ? calcEMA(macdHistory, 9) : macdLine;
  return { macdLine, signalLine, histogram: macdLine - signalLine };
}

function calcBollingerBands(closes: number[], period = 20, mult = 2): { upper: number; middle: number; lower: number } {
  if (closes.length < period) {
    const last = closes[closes.length - 1] ?? 0;
    return { upper: last, middle: last, lower: last };
  }
  const slice = closes.slice(-period);
  const mid = slice.reduce((s, v) => s + v, 0) / period;
  const variance = slice.reduce((s, v) => s + (v - mid) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  return { upper: mid + mult * std, middle: mid, lower: mid - mult * std };
}

// ─── Supertrend (ATR Trailing Stop) ──────────────────────────────────────────
/**
 * Standard TradingView Supertrend — exact replication of ta.supertrend():
 *   - ATR(10) with Wilder smoothing (RMA), multiplier 1.0
 *   - Bands computed from HL2 = (high + low) / 2  (NOT from raw high/low)
 *       lowerBand = HL2 - factor × ATR   (trailing support in uptrend)
 *       upperBand = HL2 + factor × ATR   (trailing resistance in downtrend)
 *   - Bands ratchet: lowerBand only moves UP, upperBand only moves DOWN
 *   - Direction flips when close crosses the active band
 *
 * Returns the final state for the CURRENT bar (including `currentPrice`
 * as the virtual live candle's close) and the state from the previous bar
 * (for cross/flip detection).
 *
 * O(n) — single pass over bars.
 */
function calcSupertrend(
  bars: MinuteBar[],
  currentPrice: number,
  atrLength = 10,
  atrMult = 1.0
): { direction: 'RISING' | 'FALLING'; line: number; prevDirection: 'RISING' | 'FALLING'; flipped: boolean } {
  const defaultResult = { direction: 'RISING' as const, line: currentPrice, prevDirection: 'RISING' as const, flipped: false };
  if (bars.length < atrLength + 1) return defaultResult;

  // Step 1: compute per-bar True Range
  const trs: number[] = [0]; // first bar has no prev → TR=0 placeholder
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], prev = bars[i - 1];
    trs.push(Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c)));
  }

  // Step 2: iterate, maintaining Wilder-smoothed ATR + trailing bands + state
  // Seed ATR as SMA of first `atrLength` true ranges (matches ta.rma() warm-up).
  let atrSum = 0;
  for (let i = 1; i <= atrLength; i++) atrSum += trs[i];
  let atr = atrSum / atrLength;

  // Seed as uptrend: active band is the lower band (support)
  const seedHl2 = (bars[atrLength].h + bars[atrLength].l) / 2;
  let trendLine = seedHl2 - atr * atrMult;
  let trendState = 1; // 1=RISING (uptrend, lower band active), -1=FALLING (downtrend, upper band active)

  let prevTrendState = trendState;

  for (let i = atrLength + 1; i < bars.length; i++) {
    // Wilder-smooth ATR: RMA formula = (prev × (period-1) + current) / period
    atr = (atr * (atrLength - 1) + trs[i]) / atrLength;

    const b = bars[i];
    const hl2 = (b.h + b.l) / 2;
    const lowerBand = hl2 - atr * atrMult;   // support line (uptrend)
    const upperBand = hl2 + atr * atrMult;    // resistance line (downtrend)

    prevTrendState = trendState;

    if (trendState === 1) {
      // Uptrend: lower band can only ratchet UP (tighter trailing stop)
      trendLine = Math.max(trendLine, lowerBand);
      if (b.c < trendLine) {
        // Close broke below support → flip to downtrend
        trendState = -1;
        trendLine = upperBand;
      }
    } else {
      // Downtrend: upper band can only ratchet DOWN (tighter trailing stop)
      trendLine = Math.min(trendLine, upperBand);
      if (b.c > trendLine) {
        // Close broke above resistance → flip to uptrend
        trendState = 1;
        trendLine = lowerBand;
      }
    }
  }

  // Step 3: virtual live candle using currentPrice
  // Extend the last completed bar's range with the live price to simulate
  // the forming candle (same as TradingView's open-candle behavior).
  // ATR is NOT re-smoothed here — the last bar was already processed in
  // the loop, so `atr` already reflects it. Avoid double-counting.
  const lastBar = bars[bars.length - 1];
  const liveHigh = Math.max(lastBar.h, currentPrice);
  const liveLow  = Math.min(lastBar.l, currentPrice);
  const liveHl2  = (liveHigh + liveLow) / 2;
  const liveLowerBand = liveHl2 - atr * atrMult;
  const liveUpperBand = liveHl2 + atr * atrMult;

  const prevDir: 'RISING' | 'FALLING' = trendState === 1 ? 'RISING' : 'FALLING';
  let finalState = trendState;
  let finalLine = trendLine;

  if (finalState === 1) {
    finalLine = Math.max(finalLine, liveLowerBand);
    if (currentPrice < finalLine) {
      finalState = -1;
      finalLine = liveUpperBand;
    }
  } else {
    finalLine = Math.min(finalLine, liveUpperBand);
    if (currentPrice > finalLine) {
      finalState = 1;
      finalLine = liveLowerBand;
    }
  }

  const dir: 'RISING' | 'FALLING' = finalState === 1 ? 'RISING' : 'FALLING';
  return { direction: dir, line: finalLine, prevDirection: prevDir, flipped: dir !== prevDir };
}

// ─── Bias Score ───────────────────────────────────────────────────────────────

function calcBias(
  direction: 'LONG' | 'SHORT',
  price: number,
  vwap: number,
  ema9: number,
  ema21: number,
  rsi: number,
  macdHist: number,
  orb: ORBLevels
): number {
  let score = 5;
  if (direction === 'LONG') {
    score += ema9 > ema21 ? 1.5 : -1.5;
    score += price > vwap ? 1 : -0.5;
    score += (rsi > 50 && rsi < 70) ? 0.5 : 0;
    score += rsi < 30 ? 1 : 0;
    score += rsi > 75 ? -1 : 0;
    score += macdHist > 0 ? 0.5 : -0.5;
    if (orb.orb30) {
      score += price > orb.orb30.high ? 1 : 0;
      score += price < orb.orb30.low ? -1 : 0;
    }
  } else {
    score += ema9 < ema21 ? 1.5 : -1.5;
    score += price < vwap ? 1 : -0.5;
    score += (rsi < 50 && rsi > 30) ? 0.5 : 0;
    score += rsi > 70 ? 1 : 0;
    score += rsi < 25 ? -1 : 0;
    score += macdHist < 0 ? 0.5 : -0.5;
    if (orb.orb30) {
      score += price < orb.orb30.low ? 1 : 0;
      score += price > orb.orb30.high ? -1 : 0;
    }
  }
  return Math.max(1, Math.min(10, Math.round(score * 10) / 10));
}

// ─── Main Computation ──────────────────────────────────────────────────────────

export function computeIndicators(
  bars: MinuteBar[],
  currentPrice: number,
  orb: ORBLevels
): LiveIndicators {
  const defaultVal = currentPrice || 0;

  if (bars.length === 0) {
    const empty: LiveIndicators = {
      vwap: defaultVal, ema9: defaultVal, ema12: defaultVal, ema20: defaultVal,
      ema21: defaultVal, ema50: defaultVal, sma50: defaultVal, sma200: defaultVal,
      ema912Bullish: false, ema2050Bullish: false, ema921Bullish: false,
      prevEma9: defaultVal, prevEma12: defaultVal, prevEma20: defaultVal,
      prevEma21: defaultVal, prevEma50: defaultVal,
      ema912CrossUp: false, ema912CrossDown: false,
      ema921CrossUp: false, ema921CrossDown: false,
      ema2050CrossUp: false, ema2050CrossDown: false,
      rsi14: 50, prevRsi14: 50,
      macdLine: 0, signalLine: 0, macdHistogram: 0,
      prevMacdHistogram: 0, macdCrossUp: false, macdCrossDown: false,
      atr14: 0, atr5: 0, atrMomentum: 'STABLE',
      prevAtrMomentum: 'STABLE', atrTurnedExpanding: false, atrTurnedContracting: false,
      bbandsUpper: defaultVal, bbandsMiddle: defaultVal, bbandsLower: defaultVal,
      bbandsWidth: 0, bbandsSqueeze: false,
      sessionHigh: defaultVal, sessionLow: defaultVal,
      prevClose: defaultVal, currentPrice,
      hasEnoughData: false, barsCount: 0,
      trend: 'NEUTRAL', aboveVwap: false, rsiZone: 'NEUTRAL',
      trendAlignmentScore: 0, bearishAlignmentScore: 0,
      longBias: 5, shortBias: 5,
      avgBarVolume: 0, volumeRatio: 0,
      // ── Supertrend (ATR Trailing Stop) ──────────────────────────────────────────
      supertrendDirection: 'RISING',       // RISING = buy / ATR Rising, FALLING = sell / ATR Falling
      supertrendLine: defaultVal,                           // the trailing stop level
      supertrendFlipped: false,                       // direction just changed this bar
      prevSupertrendDirection: 'RISING',   // for cross detection
    };
    return empty;
  }

  const closes = bars.map(b => b.c);
  const allCloses = [...closes, currentPrice];
  const prevClose = closes[closes.length - 1];

  // ── Current bar EMAs ────────────────────────────────────────────────────────
  const vwap   = calcVWAP(bars);
  const ema9   = calcEMA(allCloses, 9);
  const ema12  = calcEMA(allCloses, 12);
  const ema20  = calcEMA(allCloses, 20);
  const ema21  = calcEMA(allCloses, 21);
  const ema50  = calcEMA(allCloses, 50);
  const sma50  = calcSMA(allCloses, 50);
  const sma200 = calcSMA(allCloses, 200);

  // ── Previous bar EMAs (for cross detection) ─────────────────────────────────
  const prevCloses = closes; // one bar behind (excludes current price tick)
  const prevEma9   = prevCloses.length >= 9  ? calcEMA(prevCloses, 9)  : ema9;
  const prevEma12  = prevCloses.length >= 12 ? calcEMA(prevCloses, 12) : ema12;
  const prevEma20  = prevCloses.length >= 20 ? calcEMA(prevCloses, 20) : ema20;
  const prevEma21  = prevCloses.length >= 21 ? calcEMA(prevCloses, 21) : ema21;
  const prevEma50  = prevCloses.length >= 50 ? calcEMA(prevCloses, 50) : ema50;

  // ── Cross detection ─────────────────────────────────────────────────────────
  const ema912Bullish    = ema9  > ema12;
  const ema921Bullish    = ema9  > ema21;
  const ema2050Bullish   = ema20 > ema50;
  const prevEma912Bull   = prevEma9  > prevEma12;
  const prevEma921Bull   = prevEma9  > prevEma21;
  const prevEma2050Bull  = prevEma20 > prevEma50;

  const ema912CrossUp    = ema912Bullish   && !prevEma912Bull;
  const ema912CrossDown  = !ema912Bullish  && prevEma912Bull;
  const ema921CrossUp    = ema921Bullish   && !prevEma921Bull;
  const ema921CrossDown  = !ema921Bullish  && prevEma921Bull;
  const ema2050CrossUp   = ema2050Bullish  && !prevEma2050Bull;
  const ema2050CrossDown = !ema2050Bullish && prevEma2050Bull;

  // ── Other indicators ───────────────────────────────────────────────────────
  const rsi14 = calcRSI(allCloses);
  const prevRsi14 = calcRSI(closes);
  const { macdLine, signalLine, histogram } = calcMACD(allCloses);

  // ── MACD cross detection (prev histogram from one-bar-behind computation) ──
  const prevMacdResult    = calcMACD(closes);
  const prevMacdHistogram = prevMacdResult.histogram;
  const macdCrossUp       = histogram > 0 && prevMacdHistogram <= 0;
  const macdCrossDown     = histogram < 0 && prevMacdHistogram >= 0;

  const atr14 = calcATR(bars, 14);
  const atr5  = calcATR(bars, 5);
  const bb    = calcBollingerBands(allCloses);

  // ── ATR trend change detection ─────────────────────────────────────────────
  const atrMomentum: 'EXPANDING' | 'CONTRACTING' | 'STABLE' =
    atr5 > atr14 * 1.1 ? 'EXPANDING' :
    atr5 < atr14 * 0.9 ? 'CONTRACTING' : 'STABLE';

  // Compute previous ATR momentum using bars without the last committed bar
  const prevBarsForATR = bars.slice(0, -1);
  const prevAtr14 = prevBarsForATR.length >= 2 ? calcATR(prevBarsForATR, 14) : atr14;
  const prevAtr5  = prevBarsForATR.length >= 2 ? calcATR(prevBarsForATR, 5)  : atr5;
  const prevAtrMomentum: 'EXPANDING' | 'CONTRACTING' | 'STABLE' =
    prevAtr5 > prevAtr14 * 1.1 ? 'EXPANDING' :
    prevAtr5 < prevAtr14 * 0.9 ? 'CONTRACTING' : 'STABLE';

  // The cross events — fires on the FIRST bar where direction changes
  const atrTurnedExpanding   = atrMomentum === 'EXPANDING'   && prevAtrMomentum !== 'EXPANDING';
  const atrTurnedContracting = atrMomentum === 'CONTRACTING' && prevAtrMomentum !== 'CONTRACTING';

  // ── Bollinger Band squeeze ─────────────────────────────────────────────────
  const bbandsWidth   = bb.middle > 0 ? (bb.upper - bb.lower) / bb.middle : 0;
  const bbandsSqueeze = bbandsWidth < 0.02; // < 2% of price = compression zone

  // Session high/low from committed bars ONLY — do NOT include currentPrice.
  // This is critical: if sessionHigh included currentPrice, then
  // `PRICE_VS_SESSION_HIGH BREAKS_ABOVE` would check `currentPrice > sessionHigh`
  // which is always false (currentPrice can never exceed itself). Excluding it
  // lets the condition fire correctly when price makes a new high.
  const sessionHigh = bars.length > 0 ? Math.max(...bars.map(b => b.h)) : currentPrice;
  const sessionLow  = bars.length > 0 ? Math.min(...bars.map(b => b.l)) : currentPrice;

  const trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    ema9 > ema21 ? 'BULLISH' : ema9 < ema21 ? 'BEARISH' : 'NEUTRAL';
  const aboveVwap = currentPrice > vwap;
  const rsiZone: 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL' =
    rsi14 > 70 ? 'OVERBOUGHT' : rsi14 < 30 ? 'OVERSOLD' : 'NEUTRAL';

  // ── Bullish alignment (for LONG) ─────────────────────────────────────────────
  const bullishEMA  = ema9 > ema21 ? 1 : 0;
  const bullishVWAP = aboveVwap ? 1 : 0;
  const bullishRSI  = rsi14 > 50 && rsi14 < 70 ? 1 : 0;
  const trendAlignmentScore = bullishEMA + bullishVWAP + bullishRSI;

  // ── Bearish alignment (for SHORT) ────────────────────────────────────────────
  const bearishEMA  = ema9 < ema21 ? 1 : 0;
  const bearishVWAP = !aboveVwap ? 1 : 0;
  const bearishRSI  = rsi14 < 50 && rsi14 > 30 ? 1 : 0;
  const bearishAlignmentScore = bearishEMA + bearishVWAP + bearishRSI;

  // ── Volume intelligence ────────────────────────────────────────────────────
  const recentBars = bars.slice(-20);
  const barsWithVol = recentBars.filter(b => b.v > 0);
  const avgBarVolume = barsWithVol.length >= 5
    ? barsWithVol.reduce((s, b) => s + b.v, 0) / barsWithVol.length
    : 0;
  // Use the most recent bar with real volume for volumeRatio.  The very last
  // bar is the current in-progress bar, which usually has v=0 because
  // WebSocket ticks don't carry per-bar volume (only 24h rolling).  Looking
  // back up to 3 bars ensures we pick a completed bar that has been backfilled
  // by the periodic REST volume refresh, giving accurate volume-conviction
  // readings instead of perpetual "No volume data" in the Hawking engine.
  let lastBarVol = 0;
  for (let i = bars.length - 1; i >= Math.max(0, bars.length - 3); i--) {
    if (bars[i].v > 0) { lastBarVol = bars[i].v; break; }
  }
  const volumeRatio = avgBarVolume > 0 ? lastBarVol / avgBarVolume : 0;

  const longBias  = calcBias('LONG',  currentPrice, vwap, ema9, ema21, rsi14, histogram, orb);
  const shortBias = calcBias('SHORT', currentPrice, vwap, ema9, ema21, rsi14, histogram, orb);

  // ── Supertrend (ATR Trailing Stop) ──────────────────────────────────────────
  const supertrendResult = calcSupertrend(bars, currentPrice);
  const supertrendDirection = supertrendResult.direction;
  const supertrendLine = supertrendResult.line;
  const supertrendFlipped = supertrendResult.flipped;
  const prevSupertrendDirection = supertrendResult.prevDirection;

  return {
    vwap, ema9, ema12, ema20, ema21, ema50, sma50, sma200,
    ema912Bullish, ema921Bullish, ema2050Bullish,
    prevEma9, prevEma12, prevEma20, prevEma21, prevEma50,
    ema912CrossUp, ema912CrossDown,
    ema921CrossUp, ema921CrossDown,
    ema2050CrossUp, ema2050CrossDown,
    rsi14, prevRsi14,
    macdLine, signalLine, macdHistogram: histogram,
    prevMacdHistogram, macdCrossUp, macdCrossDown,
    atr14, atr5, atrMomentum,
    prevAtrMomentum, atrTurnedExpanding, atrTurnedContracting,
    bbandsUpper: bb.upper, bbandsMiddle: bb.middle, bbandsLower: bb.lower,
    bbandsWidth, bbandsSqueeze,
    sessionHigh, sessionLow,
    prevClose, currentPrice,
    hasEnoughData: bars.length >= 14,
    barsCount: bars.length,
    trend, aboveVwap, rsiZone,
    trendAlignmentScore, bearishAlignmentScore,
    longBias, shortBias,
    avgBarVolume, volumeRatio,
    // ── Supertrend (ATR Trailing Stop) ──────────────────────────────────────────
    supertrendDirection,       // RISING = buy / ATR Rising, FALLING = sell / ATR Falling
    supertrendLine,                           // the trailing stop level
    supertrendFlipped,                       // direction just changed this bar
    prevSupertrendDirection,   // for cross detection
  };
}

/** Human-readable summary of market context for AI Closer signals */
export function describeMarketContext(ind: LiveIndicators, orb: ORBLevels, sessionMinute: number): string[] {
  const notes: string[] = [];
  const price = ind.currentPrice;

  // Session time context
  if (sessionMinute < 15) notes.push(`Only ${sessionMinute}m into RTH — opening range forming`);
  else if (sessionMinute < 60 && orb.isComplete30) notes.push('Morning session — ORB30 established');
  else if (sessionMinute >= 360) notes.push('Power hour (3–4 PM ET) — volatility typically increases');
  else if (sessionMinute >= 300) notes.push('Late session — positions should be managed carefully');

  // VWAP context
  if (Math.abs(price - ind.vwap) / ind.vwap < 0.0003) {
    notes.push('Price is at VWAP — critical decision point');
  } else {
    notes.push(`Price is ${price > ind.vwap ? 'above' : 'below'} VWAP by ${Math.abs(((price - ind.vwap) / ind.vwap) * 100).toFixed(2)}%`);
  }

  // ORB context
  if (orb.orb15 && orb.isComplete15) {
    if (price > orb.orb15.high) notes.push(`Above ORB15 high (${orb.orb15.high.toFixed(2)}) — bullish breakout zone`);
    else if (price < orb.orb15.low) notes.push(`Below ORB15 low (${orb.orb15.low.toFixed(2)}) — bearish breakdown zone`);
    else notes.push(`Inside ORB15 range (${orb.orb15.low.toFixed(2)}–${orb.orb15.high.toFixed(2)})`);
  }

  // RSI
  if (ind.rsi14 > 70) notes.push(`RSI ${ind.rsi14.toFixed(0)} — overbought, momentum fading`);
  else if (ind.rsi14 < 30) notes.push(`RSI ${ind.rsi14.toFixed(0)} — oversold, possible bounce`);

  // Trend
  notes.push(`Trend: ${ind.trend} (EMA9 ${ind.ema9 > ind.ema21 ? '>' : '<'} EMA21)`);

  // Supertrend
  notes.push(`Supertrend: ATR ${ind.supertrendDirection}${ind.supertrendFlipped ? ' (JUST FLIPPED!)' : ''} — trailing stop at ${ind.supertrendLine.toFixed(2)}`);

  return notes;
}