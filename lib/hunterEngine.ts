/**
 * Hunter Condition Evaluation Engine
 * Evaluates HunterSetup conditions against live market indicators.
 * Pure functions — no side effects, fully testable.
 */

import type { HunterSetup, HunterCondition } from '../types/futures';
import type { LiveIndicators } from './indicators';
import type { ORBLevels } from './minuteStore';
import type { AICloserSettings } from '../types/futures';
import { INSTRUMENTS } from '../data/instruments';
import { getCryptoSessionName } from './minuteStore';

export interface MarketContext {
  indicators: LiveIndicators;
  /** All timeframe indicators for the symbol — used by ATR_TREND_DIRECTION per-TF gate */
  indicatorsByTf?: Record<string, LiveIndicators>;
  orb: ORBLevels;
  currentPrice: number;
  prevPrice: number;   // price at previous evaluation cycle (for crossing detection)
  sessionMinute: number;
  isRTH: boolean;
}

export interface HunterEvalResult {
  hunterId: string;
  triggered: boolean;             // ALL conditions pass
  passedConditions: boolean[];    // per-condition pass/fail
  conditionScore: number;         // 0.0–1.0 fraction of conditions passing
  biasScore: number;              // 1–10 directional bias
  blocked: boolean;               // true if schedule doesn't match current session
  blockReason?: string;
}

// ─── Operator Evaluation ──────────────────────────────────────────────────────

function evalOp(
  op: string,
  current: number,
  threshold: number,
  prevCurrent = current,
  prevThreshold = threshold
): boolean {
  switch (op) {
    case 'ABOVE':
    case 'GREATER_THAN': return current > threshold;
    case 'BELOW':
    case 'LESS_THAN':    return current < threshold;
    case 'POSITIVE':     return current > 0;
    case 'NEGATIVE':     return current < 0;
    // Crossing: was on/below threshold, now above
    case 'CROSSES_ABOVE':
      return current > threshold && prevCurrent <= threshold;
    case 'CROSSES_BELOW':
      return current < threshold && prevCurrent >= threshold;
    // Breaks: was at/below, now clearly above (same as CROSSES for our purposes)
    case 'BREAKS_ABOVE':
      return current > threshold && prevCurrent <= threshold;
    case 'BREAKS_BELOW':
      return current < threshold && prevCurrent >= threshold;
    default: return false;
  }
}

// ─── Individual Condition Evaluation ─────────────────────────────────────────

export function evaluateCondition(condition: HunterCondition, ctx: MarketContext): boolean {
  const { indicators: ind, orb, currentPrice, prevPrice } = ctx;
  const op = condition.operator;

  try {
    switch (condition.type) {
      case 'PRICE_VS_VWAP':
        return evalOp(op, currentPrice, ind.vwap, prevPrice, ind.vwap);

      case 'PRICE_VS_EMA': {
        const emaVal = condition.ema === 'EMA9' ? ind.ema9 : ind.ema21;
        return evalOp(op, currentPrice, emaVal, prevPrice, emaVal);
      }

      case 'PRICE_VS_SMA': {
        const smaVal = condition.sma === 'SMA50' ? ind.sma50 : ind.sma200;
        return evalOp(op, currentPrice, smaVal, prevPrice, smaVal);
      }

      case 'RSI': {
        const threshold = Number(condition.value ?? 50) || 50;
        return evalOp(op, ind.rsi14, threshold, ind.prevRsi14 ?? ind.rsi14, threshold);
      }

      case 'MACD_HISTOGRAM':
        // Fix: pass prevMacdHistogram so CROSSES_ABOVE/BELOW works correctly
        return evalOp(op, ind.macdHistogram, 0, ind.prevMacdHistogram, 0);

      case 'ATR':
        return evalOp(op, ind.atr14, condition.value ?? 0);

      case 'PRICE_VS_SESSION_HIGH':
        return evalOp(op, currentPrice, ind.sessionHigh, prevPrice, ind.sessionHigh);

      case 'PRICE_VS_SESSION_LOW':
        return evalOp(op, currentPrice, ind.sessionLow, prevPrice, ind.sessionLow);

      case 'PRICE_VS_PREV_HIGH':
        if (orb.orb60) return evalOp(op, currentPrice, orb.orb60.high, prevPrice, orb.orb60.high);
        return evalOp(op, currentPrice, ind.sessionHigh, prevPrice, ind.sessionHigh);

      case 'PRICE_VS_PREV_LOW':
        if (orb.orb60) return evalOp(op, currentPrice, orb.orb60.low, prevPrice, orb.orb60.low);
        return evalOp(op, currentPrice, ind.sessionLow, prevPrice, ind.sessionLow);

      case 'VOLUME_SPIKE':
        if (ind.avgBarVolume <= 0) return true;
        return evalOp(op, ind.volumeRatio, condition.value ?? 1.5);

      // ── EMA Cross Alerts ────────────────────────────────────────────────────
      // These fire on the candle/bar where the cross occurs and remain true
      // for the duration of that candle. The hunter's status transition ensures
      // it only fires once. Evaluated on the hunter's declared timeframe bars.

      case 'EMA_CROSS_912': {
        // EMA9 vs EMA12 — best short-term scalp cross (5m/10m ideal)
        switch (op) {
          case 'CROSSES_ABOVE': return ind.ema912CrossUp;   // EMA9 just crossed ABOVE EMA12 → bullish
          case 'CROSSES_BELOW': return ind.ema912CrossDown; // EMA9 just crossed BELOW EMA12 → bearish
          case 'ABOVE':         return ind.ema912Bullish;   // EMA9 currently above EMA12
          case 'BELOW':         return !ind.ema912Bullish;  // EMA9 currently below EMA12
          default:              return false;
        }
      }

      case 'EMA_CROSS_921': {
        // EMA9 vs EMA21 — medium-term trend flip (10m/15m ideal)
        switch (op) {
          case 'CROSSES_ABOVE': return ind.ema921CrossUp;   // EMA9 just crossed ABOVE EMA21 → bullish trend flip
          case 'CROSSES_BELOW': return ind.ema921CrossDown; // EMA9 just crossed BELOW EMA21 → bearish trend flip
          case 'ABOVE':         return ind.ema921Bullish;   // EMA9 currently above EMA21 (bullish state)
          case 'BELOW':         return !ind.ema921Bullish;  // EMA9 currently below EMA21 (bearish state)
          default:              return false;
        }
      }

      case 'EMA_CROSS_2050': {
        // EMA20 vs EMA50 — golden/death cross macro signal (15m/1h ideal)
        switch (op) {
          case 'CROSSES_ABOVE': return ind.ema2050CrossUp;   // golden cross → strong bullish
          case 'CROSSES_BELOW': return ind.ema2050CrossDown; // death cross → strong bearish
          case 'ABOVE':         return ind.ema2050Bullish;   // macro bullish state
          case 'BELOW':         return !ind.ema2050Bullish;  // macro bearish state
          default:              return false;
        }
      }

      // ── MACD Cross Alert ────────────────────────────────────────────────────
      case 'MACD_CROSS': {
        // MACD histogram sign flip = MACD line crossing signal line
        switch (op) {
          case 'CROSSES_ABOVE': return ind.macdCrossUp;    // MACD just turned positive (bullish)
          case 'CROSSES_BELOW': return ind.macdCrossDown;  // MACD just turned negative (bearish)
          case 'POSITIVE':
          case 'ABOVE':         return ind.macdHistogram > 0;  // MACD currently positive
          case 'NEGATIVE':
          case 'BELOW':         return ind.macdHistogram < 0;  // MACD currently negative
          default:              return false;
        }
      }

      // ── ATR Trend Change — the proactive momentum shift detector ───────────
      case 'ATR_TREND_CHANGE': {
        // Fires on the SINGLE bar/candle where ATR momentum direction flips.
        // Use CROSSES_ABOVE = ATR just started EXPANDING (momentum building → likely strong move)
        // Use CROSSES_BELOW = ATR just started CONTRACTING (momentum dying → fade/reversal)
        // Best timeframes: 5m, 10m, 15m for meaningful trend shifts.
        switch (op) {
          case 'CROSSES_ABOVE': return ind.atrTurnedExpanding;   // ← ATR trend just turned BULLISH
          case 'CROSSES_BELOW': return ind.atrTurnedContracting; // ← ATR trend just turned BEARISH
          default:              return false;
        }
      }

      case 'ATR_TREND': {
        // Current ATR momentum state — use for state-based conditions
        // (not a cross event — true for every bar while in that state)
        switch (op) {
          case 'POSITIVE':
          case 'ABOVE':  return ind.atrMomentum === 'EXPANDING';
          case 'NEGATIVE':
          case 'BELOW':  return ind.atrMomentum === 'CONTRACTING';
          default:       return false;
        }
      }

      // ── ATR Trend Direction — per-TF directional gate ───────────────────────
      case 'ATR_TREND_DIRECTION': {
        // Pure directional trend gate evaluated on the condition's own timeframe.
        // operator: 'BULL' = EMA9 > EMA21 on conditionTimeframe TF
        //           'BEAR' = EMA9 < EMA21 on conditionTimeframe TF
        //
        // atrMultiplier controls how much ATR expansion is ADDITIONALLY required:
        //
        //   ≤ 1.0 → PURE TREND GATE — no ATR filter at all.
        //           "Persistent gate" semantics: stays true for the entire duration
        //           of the trend direction. A smooth, mature bull trend has CONTRACTING
        //           ATR by definition (tight consistent candles = settled-in move).
        //           Requiring atrOk here would block the gate in exactly the market
        //           state it's designed to confirm. ATRx 1 = "just confirm direction."
        //
        //   > 1.0 → MOMENTUM GATE — trend direction AND atr5 > atr14 × multiplier.
        //           Use 1.1 for "any expansion on top of direction", 1.5+ for strong
        //           momentum breakout confirmation. This is the ATR filtering layer.
        const condTf     = condition.conditionTimeframe ?? '5m';
        const tfInd      = ctx.indicatorsByTf?.[condTf] ?? ctx.indicators;
        const multiplier = condition.atrMultiplier ?? 1.0;

        // Strict switch — 'ABOVE', 'POSITIVE', or any legacy operator returns false
        // rather than silently mis-evaluating as BEAR (the old ternary fallback).
        switch (op) {
          case 'BULL': {
            const ok = tfInd.trend === 'BULLISH';
            return multiplier <= 1.0 ? ok : ok && tfInd.atr5 > tfInd.atr14 * multiplier;
          }
          case 'BEAR': {
            const ok = tfInd.trend === 'BEARISH';
            return multiplier <= 1.0 ? ok : ok && tfInd.atr5 > tfInd.atr14 * multiplier;
          }
          default:
            // Unknown operator — condition was saved with an invalid value.
            // Return false (safe) rather than misevaluating as BEAR.
            return false;
        }
      }

      // ── Supertrend (ATR Trailing Stop — "ATR Rising / ATR Falling") ────────
      case 'SUPERTREND': {
        // Persistent directional gate evaluated on the condition's own timeframe.
        // operator: 'RISING' = Supertrend is green (price above trailing stop)
        //           'FALLING' = Supertrend is red (price below trailing stop)
        // Supports conditionTimeframe: '1m' | '5m' | '10m' | '15m' | '30m' | '1h'
        const condTf = condition.conditionTimeframe ?? '5m';
        const tfInd  = ctx.indicatorsByTf?.[condTf] ?? ctx.indicators;
        switch (op) {
          case 'RISING':  return tfInd.supertrendDirection === 'RISING';
          case 'FALLING': return tfInd.supertrendDirection === 'FALLING';
          // Allow BULL/BEAR as aliases for hunters that use those operators
          case 'BULL':    return tfInd.supertrendDirection === 'RISING';
          case 'BEAR':    return tfInd.supertrendDirection === 'FALLING';
          default:        return false;
        }
      }

      case 'SUPERTREND_FLIP': {
        // Cross-event: fires on the FIRST tick where the Supertrend direction changes.
        // operator: 'RISING' = just flipped from FALLING → RISING (buy signal)
        //           'FALLING' = just flipped from RISING → FALLING (sell signal)
        const condTf = condition.conditionTimeframe ?? '5m';
        const tfInd  = ctx.indicatorsByTf?.[condTf] ?? ctx.indicators;
        if (!tfInd.supertrendFlipped) return false;
        switch (op) {
          case 'RISING':  return tfInd.supertrendDirection === 'RISING';
          case 'FALLING': return tfInd.supertrendDirection === 'FALLING';
          case 'BULL':    return tfInd.supertrendDirection === 'RISING';
          case 'BEAR':    return tfInd.supertrendDirection === 'FALLING';
          default:        return false;
        }
      }

      // ── Trend & Context ─────────────────────────────────────────────────────
      case 'TREND_DIRECTION': {
        // Overall EMA9/21 trend state — combine with cross conditions for confirmation
        switch (op) {
          case 'POSITIVE':
          case 'ABOVE':  return ind.trend === 'BULLISH';
          case 'NEGATIVE':
          case 'BELOW':  return ind.trend === 'BEARISH';
          default:       return false;
        }
      }

      case 'VWAP_CROSS': {
        // Explicit VWAP cross — fires on tick where price crosses VWAP
        // Equivalent to PRICE_VS_VWAP + CROSSES_ABOVE/BELOW but self-documenting
        return evalOp(op, currentPrice, ind.vwap, prevPrice, ind.vwap);
      }

      case 'BBANDS_SQUEEZE': {
        // Bollinger Band squeeze = bandwidth < 2% of price (low-vol compression)
        // POSITIVE = currently in squeeze (waiting for expansion breakout)
        // NEGATIVE = squeeze just released (volatility expanding)
        switch (op) {
          case 'POSITIVE':
          case 'ABOVE':  return ind.bbandsSqueeze;
          case 'NEGATIVE':
          case 'BELOW':  return !ind.bbandsSqueeze;
          default:       return false;
        }
      }

      // ── Bollinger Band price position — mean-reversion & breakout setups ──
      // PRICE_VS_BB_UPPER: compare current price against the upper BB (2σ above SMA20)
      //   ABOVE  = price is ABOVE the upper band → overbought / extended → fade/mean-revert
      //   BELOW  = price is BELOW the upper band → normal range
      // PRICE_VS_BB_LOWER: compare current price against the lower BB (2σ below SMA20)
      //   BELOW  = price is BELOW the lower band → oversold / extended → bounce/mean-revert
      //   ABOVE  = price is ABOVE the lower band → normal range
      // Use MACD_HISTOGRAM confirmation to distinguish mean-reversion from breakdown.
      case 'PRICE_VS_BB_UPPER':
        return evalOp(op, currentPrice, ind.bbandsUpper, prevPrice, ind.bbandsUpper);

      case 'PRICE_VS_BB_LOWER':
        return evalOp(op, currentPrice, ind.bbandsLower, prevPrice, ind.bbandsLower);

      default:
        return false;
    }
  } catch {
    return false;
  }
}

// ─── Schedule Check ───────────────────────────────────────────────────────────

function checkSchedule(hunter: HunterSetup, isRTH: boolean): { ok: boolean; reason?: string } {
  const schedule = hunter.schedule ?? 'ALWAYS';
  if (schedule === 'ALWAYS') return { ok: true };

  // Crypto session-aware schedules
  const session = getCryptoSessionName(); // 'ASIA' | 'LONDON' | 'NEW_YORK' | 'OVERNIGHT'

  switch (schedule) {
    case 'ASIA_ONLY':
      if (session !== 'ASIA')
        return { ok: false, reason: `ASIA_ONLY — current session is ${session} (00:00–04:00 UTC required)` };
      break;
    case 'LONDON_ONLY':
      if (session !== 'LONDON')
        return { ok: false, reason: `LONDON_ONLY — current session is ${session} (07:00–09:00 UTC required)` };
      break;
    case 'NY_ONLY':
    case 'RTH_ONLY':   // legacy alias
      if (session !== 'NEW_YORK')
        return { ok: false, reason: `NY_ONLY — current session is ${session} (13:00–16:00 UTC required)` };
      break;
    case 'OVERNIGHT_ONLY':
    case 'ETH_ONLY':   // legacy alias
      if (session !== 'OVERNIGHT')
        return { ok: false, reason: `OVERNIGHT_ONLY — current session is ${session} (outside active sessions required)` };
      break;
  }
  return { ok: true };
}

// ─── Hunter Evaluation ────────────────────────────────────────────────────────

export function evaluateHunter(hunter: HunterSetup, ctx: MarketContext): HunterEvalResult {
  const scheduleCheck = checkSchedule(hunter, ctx.isRTH);
  const biasScore = hunter.direction === 'LONG' ? ctx.indicators.longBias : ctx.indicators.shortBias;

  if (!scheduleCheck.ok) {
    return {
      hunterId: hunter.id,
      triggered: false,
      passedConditions: (hunter.conditions ?? []).map(() => false),
      conditionScore: 0,
      biasScore,
      blocked: true,
      blockReason: scheduleCheck.reason,
    };
  }

  // Defensive guard: conditions can be undefined/null when a hunter is loaded
  // from an old localStorage cache or a pre-schema-migration KV entry.
  const conditions = Array.isArray(hunter.conditions) ? hunter.conditions : [];

  if (conditions.length === 0) {
    return {
      hunterId: hunter.id,
      triggered: false,
      passedConditions: [],
      conditionScore: 0,
      biasScore,
      blocked: false,
    };
  }

  const passedConditions = conditions.map(c => evaluateCondition(c, ctx));
  const passedCount = passedConditions.filter(Boolean).length;
  const conditionScore = passedCount / conditions.length;
  const triggered = conditionScore === 1.0; // ALL must pass

  return {
    hunterId: hunter.id,
    triggered,
    passedConditions,
    conditionScore,
    biasScore,
    blocked: false,
  };
}

/** Evaluate all hunters and return only those that should be auto-triggered */
export function evaluateAllHunters(
  hunters: HunterSetup[],
  ctxBySymbol: Record<string, MarketContext>
): HunterEvalResult[] {
  return hunters.map(hunter => {
    const ctx = ctxBySymbol[hunter.symbol];
    if (!ctx) {
      return {
        hunterId: hunter.id,
        triggered: false,
        passedConditions: (hunter.conditions ?? []).map(() => false),
        conditionScore: 0,
        biasScore: 5,
        blocked: true,
        blockReason: 'No market data for symbol',
      };
    }
    return evaluateHunter(hunter, ctx);
  });
}

// ─── Smart AI Closer Signal ───────────────────────────────────────────────────

export interface AICloserSignal {
  rec: 'HOLD' | 'TIGHTEN_STOP' | 'SCALE_OUT' | 'CLOSE_NOW' | 'REVERSE';
  label: string;
  emoji: string;
  confidence: number;   // 0–100
  reason: string;
  contextNotes: string[];
  color: string;
  bg: string;
  border: string;
}

export function computeAICloserSignal(
  pos: {
    symbol?: string;
    direction: 'LONG' | 'SHORT';
    entryPrice: number;
    stopPrice: number;
    targetPrice: number;
    unrealizedPnL?: number;
    unrealizedTicks?: number;
    durationMins?: number;
    quantity: number;
  },
  ind: LiveIndicators,
  orb: ORBLevels,
  sessionMinute: number,
  settings?: AICloserSettings
): AICloserSignal {
  const pnl          = pos.unrealizedPnL ?? 0;
  const ticks        = pos.unrealizedTicks ?? 0;
  const durationMins = pos.durationMins ?? 0;
  const isLong       = pos.direction === 'LONG';
  const s            = settings;

  // ── Instrument category resolution (CRYPTO-AWARE) ─────────────────────────
  const inst = pos.symbol ? INSTRUMENTS[pos.symbol] ?? null : null;
  const instCategory   = inst?.category ?? 'LARGE_CAP';
  const instTickSize   = inst?.tickSize   ?? 1.0;
  const instPointValue = inst?.pointValue ?? 1;

  // Crypto categories from instruments.ts
  const isCrypto      = ['LARGE_CAP', 'MID_CAP', 'MEME_HIGH_BETA'].includes(instCategory as string);
  const isLargeCap    = instCategory === 'LARGE_CAP';   // BTC, ETH
  const isMidCap      = instCategory === 'MID_CAP';     // SOL, AVAX, LINK
  const isMemeHighBeta = instCategory === 'MEME_HIGH_BETA'; // DOGE, XRP, BNB

  // Legacy futures categories (kept false for crypto; used in ORB block below)
  const isEquityIndex  = false; // no futures in Crypto Hunter
  const isMetals       = false;
  const isEnergy       = false;
  const isForex        = false;
  const isRates        = false;
  const is24h          = true;  // all crypto is 24/7

  // ── Crypto-specific RSI thresholds ────────────────────────────────────────
  // Crypto can sustain overbought/oversold far longer than equity futures.
  // Meme coins especially — RSI 85+ is common before exhaustion.
  const cryptoRsiBase  = isMemeHighBeta ? 86 : isMidCap ? 82 : 79; // large cap = 79

  // ── Minimum hold period guard ─────────────────────────────────────────────
  const minHold = s?.minHoldMins && s.minHoldMins > 0 ? s.minHoldMins : 0;
  if (minHold > 0 && durationMins < minHold) {
    return {
      rec: 'HOLD', label: 'Hold — Min Hold Period', emoji: '⏳',
      confidence: 50,
      reason: `Min hold (${minHold}m) not yet reached — ${durationMins < 1 ? `${Math.round(durationMins * 60)}s` : `${durationMins.toFixed(1)}m`} elapsed. Waiting.`,
      contextNotes: [`⏳ Hold for ${(minHold - durationMins).toFixed(1)}m more before AI Closer can act`],
      color: 'text-gray-600', bg: 'bg-gray-50', border: 'border-gray-200',
    };
  }

  // ── Indicator reliability guard ───────────────────────────────────────────
  const indicatorsUnreliable = !ind.hasEnoughData && durationMins < 20;

  const stopDist   = Math.abs(pos.entryPrice - pos.stopPrice);
  const targetDist = Math.abs(pos.targetPrice - pos.entryPrice);

  // ── R-Multiple ────────────────────────────────────────────────────────────
  // Crypto: risk$ = stopDist (in price) × quantity (direct USD for spot)
  const initialRisk$ = stopDist * instPointValue * pos.quantity;
  const rMultiple    = initialRisk$ > 0 ? pnl / initialRisk$ : 0;

  const beThreshold = instTickSize * 2;
  const stopAtBE = pos.direction === 'LONG'
    ? pos.stopPrice >= pos.entryPrice - beThreshold
    : pos.stopPrice <= pos.entryPrice + beThreshold;

  const contextNotes: string[] = [];
  let score = 0;

  // ── Crypto regime context note ────────────────────────────────────────────
  const session = getCryptoSessionName();
  const sessionEmoji: Record<string, string> = {
    ASIA: '🌏 Asia', LONDON: '🏛️ London', NEW_YORK: '🗽 NY', OVERNIGHT: '🌙 Overnight',
  };
  contextNotes.push(`${sessionEmoji[session] ?? session} session · ${isLargeCap ? 'Large Cap' : isMidCap ? 'Mid Cap' : 'Meme/HB'}`);

  // ── R-Multiple position bonuses / penalties ───────────────────────────────
  if (rMultiple >= 3) {
    score += 2;
    contextNotes.push(`✅ +${rMultiple.toFixed(1)}R — exceptional winner, trail stop aggressively to lock gains`);
  } else if (rMultiple >= 2) {
    score += 1;
    contextNotes.push(`✅ +${rMultiple.toFixed(1)}R — strong winner (2R), protect with tight trailing stop`);
  } else if (rMultiple >= 1) {
    score += 0.5;
    contextNotes.push(`✅ +${rMultiple.toFixed(1)}R — profitable, stop should be at or above break-even`);
  } else if (rMultiple <= -0.8) {
    score -= 2.5;
    contextNotes.push(`🔴 ${rMultiple.toFixed(1)}R — approaching full stop, high exit urgency`);
  } else if (rMultiple <= -0.5) {
    score -= 1;
    contextNotes.push(`⚠️ ${rMultiple.toFixed(1)}R — position in drawdown, monitor closely`);
  }

  if (stopAtBE && rMultiple > 0) {
    score += 0.5;
    contextNotes.push('🔒 Stop at break-even — risk-free trade, let profits run toward target');
  }

  // ── Trend alignment ────────────────────────────────────────────────────────
  const trendAligned = (isLong && ind.trend === 'BULLISH') || (!isLong && ind.trend === 'BEARISH');
  const trendOpposed = (isLong && ind.trend === 'BEARISH') || (!isLong && ind.trend === 'BULLISH');
  if (trendAligned) { score += 2; contextNotes.push(`Trend aligned: ${ind.trend}`); }
  if (trendOpposed) { score -= 2; contextNotes.push(`⚠️ Trend opposed: ${ind.trend} — consider exiting`); } // v16: was -3, reduced — 1m trend labels flip on normal pullbacks

  const alignScore = isLong ? ind.trendAlignmentScore : ind.bearishAlignmentScore;
  if (s?.strongTrendConfidenceBonus && alignScore === 3 && trendAligned) {
    score += 1.5;
    contextNotes.push('✅ Strong trend alignment: EMA + VWAP + RSI all agree — hold bias boosted');
  }

  const trendBoostActive = s?.extendTargetOnStrongTrend && alignScore >= 2 && trendAligned;
  if (trendBoostActive) {
    score += 1;
    contextNotes.push(`📈 Strong trend — target extended ×${s?.extendTargetMultiplier ?? 1.5}`);
  }

  // ── VWAP position ─────────────────────────────────────────────────────────
  // For crypto: VWAP is anchored from UTC midnight (session open), less authoritative
  // than equity-index RTH VWAP but still a useful reference — use reduced weight.
  const aboveVwap  = ind.currentPrice > ind.vwap;
  const vwapWeight = isCrypto ? 0.5 : 1.0; // crypto: lower VWAP authority
  const vwap24hNote = ' (crypto VWAP — UTC session anchor)';

  if (isLong && aboveVwap)   { score += vwapWeight;     contextNotes.push(`Price above VWAP — long-friendly${vwap24hNote}`); }
  if (isLong && !aboveVwap)  { score -= vwapWeight * 2; contextNotes.push(`⚠️ Price below VWAP — long at risk${vwap24hNote}`); }
  if (!isLong && !aboveVwap) { score += vwapWeight;     contextNotes.push(`Price below VWAP — short-friendly${vwap24hNote}`); }
  if (!isLong && aboveVwap)  { score -= vwapWeight * 2; contextNotes.push(`⚠️ Price above VWAP — short at risk${vwap24hNote}`); }

  if (s?.exitOnVWAPCross) {
    if (isLong && !aboveVwap && ind.prevClose > ind.vwap) {
      score -= vwapWeight * 2; contextNotes.push(`🔴 VWAP cross DOWN detected — exit signal enabled`);
    }
    if (!isLong && aboveVwap && ind.prevClose < ind.vwap) {
      score -= vwapWeight * 2; contextNotes.push(`🔴 VWAP cross UP detected — exit signal enabled`);
    }
  }

  // ── EMA 9/12 Cross Exit ───────────────────────────────────────────────────
  const ema912Against = isLong ? ind.ema912CrossDown : ind.ema912CrossUp;
  const ema912WithPos = isLong ? ind.ema912Bullish    : !ind.ema912Bullish;

  if (s?.exitOnEMA912Cross) {
    if (ema912Against) {
      const weight = s?.ema912CrossWeight ?? 2.5;
      score -= weight;
      contextNotes.push(
        isLong
          ? `🔴 EMA 9/12 bearish cross — momentum flipped against LONG (–${weight} score)`
          : `🔴 EMA 9/12 bullish cross — momentum flipped against SHORT (–${weight} score)`
      );
    } else if (!ema912WithPos) {
      score -= 1;
      contextNotes.push(
        isLong
          ? `EMA9 (${ind.ema9.toFixed(2)}) < EMA12 (${ind.ema12.toFixed(2)}) — short-term momentum opposed to LONG`
          : `EMA9 (${ind.ema9.toFixed(2)}) > EMA12 (${ind.ema12.toFixed(2)}) — short-term momentum opposed to SHORT`
      );
    } else {
      score += 0.5;
      contextNotes.push(`✅ EMA 9/12 aligned with ${pos.direction} (${ind.ema9.toFixed(2)} vs ${ind.ema12.toFixed(2)})`);
    }
  } else {
    if (!ema912WithPos) {
      contextNotes.push(`EMA9/12 opposed to position — consider enabling EMA 9/12 exit rule in settings`);
    }
  }

  // ── EMA 20/50 Bias Filter ─────────────────────────────────────────────────
  const ema2050Against = isLong ? !ind.ema2050Bullish : ind.ema2050Bullish;
  if (s?.ema2050FilterEnabled) {
    if (ema2050Against) {
      const weight = s?.ema2050FilterWeight ?? 1.0;
      score -= weight;
      contextNotes.push(
        isLong
          ? `📉 EMA 20/50 bearish (macro trend against LONG) — bias filter active (–${weight})`
          : `📈 EMA 20/50 bullish (macro trend against SHORT) — bias filter active (–${weight})`
      );
    } else {
      score += 0.3;
      contextNotes.push(`✅ EMA 20/50 aligned with ${pos.direction} — macro trend supporting position`);
    }
  }

  // ── RSI exhaustion — CRYPTO-TUNED ────────────────────────────────────────
  // Use crypto-specific thresholds (much higher than equity futures).
  // BTC/ETH large caps: 79/21, Mid caps: 82/18, Meme: 86/14
  const rsiOverbought = s?.exitOnRSIExhaustion ? cryptoRsiBase : cryptoRsiBase + 3;
  const rsiOversold   = 100 - rsiOverbought;
  const rsiPenalty    = s?.exitOnRSIExhaustion ? 2.5 : 1.5;

  if (isLong  && ind.rsi14 > rsiOverbought) { score -= rsiPenalty; contextNotes.push(`RSI ${ind.rsi14.toFixed(0)} — overbought threshold: ${rsiOverbought} (crypto-adjusted)${s?.exitOnRSIExhaustion ? ' (exit rule ON)' : ''}`); }
  if (!isLong && ind.rsi14 < rsiOversold)   { score -= rsiPenalty; contextNotes.push(`RSI ${ind.rsi14.toFixed(0)} — oversold threshold: ${rsiOversold} (crypto-adjusted)${s?.exitOnRSIExhaustion ? ' (exit rule ON)' : ''}`); }
  // Crypto momentum weakness: use tighter bands (40/60) but only penalize large caps
  if (isLargeCap) {
    if (isLong  && ind.rsi14 < 42) { score -= 0.8; contextNotes.push(`RSI ${ind.rsi14.toFixed(0)} — momentum weakening (BTC/ETH ref: 42)`); }
    if (!isLong && ind.rsi14 > 58) { score -= 0.8; contextNotes.push(`RSI ${ind.rsi14.toFixed(0)} — downside momentum weakening`); }
  }

  if (isLong  && ind.rsi14 > 50 && ind.rsi14 < rsiOverbought - 5) { score += 0.3; }
  if (!isLong && ind.rsi14 < 50 && ind.rsi14 > rsiOversold  + 5) { score += 0.3; }

  // ── MACD divergence ────────────────────────────────────────────────────────
  // v16: MACD histogram flip penalty REDUCED. On 1m charts, histogram oscillates ±tiny
  // every 2-5 bars — this was the #1 cause of premature AI Closer exits (constant -2
  // pushing score below -3 → CLOSE_NOW). Reduced to advisory-level penalties.
  const macdFlipAgainst = (isLong && ind.macdHistogram < 0) || (!isLong && ind.macdHistogram > 0);
  if (macdFlipAgainst && ticks > 0) {
    const penalty = s?.scaleOnMACDFlip ? 1.0 : 0.5; // v16: was 2.0 / 1.5 — halved
    score -= penalty;
    contextNotes.push(`MACD histogram turned ${isLong ? 'negative' : 'positive'} against position${s?.scaleOnMACDFlip ? ' (scale-out rule ON)' : ''}`);
  }

  // ── Multi-signal convergence: Direction Flip Detection ────────────────────
  const flipSignals: string[] = [];
  if (trendOpposed) flipSignals.push('trend');
  if (isLong  && !aboveVwap)              flipSignals.push('VWAP below');
  if (!isLong && aboveVwap)               flipSignals.push('VWAP above');
  if (ema912Against)                      flipSignals.push('EMA9/12 cross');
  if (macdFlipAgainst)                    flipSignals.push('MACD flip');
  if (isLong  && ind.rsi14 < 42)         flipSignals.push('RSI weak (<42)');
  if (!isLong && ind.rsi14 > 58)         flipSignals.push('RSI weak (>58)');
  if (isLong  && !ind.ema2050Bullish)    flipSignals.push('EMA20/50 bearish');
  if (!isLong && ind.ema2050Bullish)     flipSignals.push('EMA20/50 bullish');
  if (rMultiple <= -0.7)                  flipSignals.push(`R=${rMultiple.toFixed(1)}`);

  // v16: Direction Flip penalty REDUCED. On 1m crypto charts, 3-signal "flips"
  // are common noise (trend can be "BEARISH" while MACD is negative and VWAP
  // briefly dips — all within a normal 1m retracement). The original (n-2)×1.8
  // penalty was slamming score to -5+ on every minor pullback → CLOSE_NOW.
  if (flipSignals.length >= 4) {
    const convergencePenalty = (flipSignals.length - 2) * 1.2; // v16: was 1.8, now 1.2
    score -= convergencePenalty;
    contextNotes.push(
      `⚡ Direction Flip: ${flipSignals.length} signals against ${pos.direction} ` +
      `(${flipSignals.join(' · ')}) — exit urgency ×${convergencePenalty.toFixed(1)}`
    );
  } else if (flipSignals.length === 3) {
    score -= 1.5; // v16: was (3-2)*1.8=1.8, now flat 1.5 — alert but don't force close
    contextNotes.push(`⚠️ 3 signals against position: ${flipSignals.join(', ')} — monitor closely`);
  } else if (flipSignals.length === 2) {
    score -= 0.5; // v16: was 0.8
    contextNotes.push(`⚠️ 2 signals against position: ${flipSignals.join(', ')} — watch closely`);
  }

  // ── Crypto ORB: session-anchored range levels ─────────────────────────────
  // ORB for crypto is anchored to the session open (Asia/London/NY), not 9:30 ET.
  // Honor ORB levels just like equity index — price below session ORB low = bearish.
  if (s?.honorORBLevels && orb.isComplete30 && orb.orb30) {
    if (isLong && ind.currentPrice < orb.orb30.low) {
      score -= 2; contextNotes.push(`Below session ORB30 low (${orb.orb30.low.toFixed(2)}) — structure broken (crypto session anchor)`);
    }
    if (!isLong && ind.currentPrice > orb.orb30.high) {
      score -= 2; contextNotes.push(`Above session ORB30 high (${orb.orb30.high.toFixed(2)}) — structure broken (crypto session anchor)`);
    }
  } else if (s?.honorORBLevels && orb.isComplete15 && orb.orb15) {
    if (isLong  && ind.currentPrice < orb.orb15.low)  { score -= 1.5; contextNotes.push(`Below ORB15 low — session structure broken`); }
    if (!isLong && ind.currentPrice > orb.orb15.high) { score -= 1.5; contextNotes.push(`Above ORB15 high — session structure broken`); }
    if (isLong  && ind.currentPrice > orb.orb15.high) { score += 1;   contextNotes.push('Above ORB15 high — breakout continuing'); }
  }

  // ── Bollinger Band touch ───────────────────────────────────────────────────
  if (s?.tightenOnBollingerTouch) {
    if (isLong  && ind.currentPrice >= ind.bbandsUpper) { score -= 1;   contextNotes.push('Price at upper Bollinger Band — tighten stop (rule ON)'); }
    if (!isLong && ind.currentPrice <= ind.bbandsLower) { score -= 1;   contextNotes.push('Price at lower Bollinger Band — tighten stop (rule ON)'); }
  } else {
    if (isLong  && ind.currentPrice >= ind.bbandsUpper) { score -= 1.5; contextNotes.push('Price at upper Bollinger Band — mean reversion risk'); }
    if (!isLong && ind.currentPrice <= ind.bbandsLower) { score -= 1.5; contextNotes.push('Price at lower Bollinger Band — mean reversion risk'); }
  }

  // ── ATR / Momentum ────────────────────────────────────────────────────────
  if (s?.bonusOnATRExpansion && ind.atrMomentum === 'EXPANDING' && trendAligned) {
    const bonus = (s?.bonusMultiplierATR ?? 1.25) - 1;
    score += bonus * 2;
    contextNotes.push(`📊 ATR expanding (momentum building) — hold bias +${(bonus * 100).toFixed(0)}%`);
  }
  if (s?.exitFasterOnATRContraction && ind.atrMomentum === 'CONTRACTING' && durationMins > 15) {
    score -= 1.5;
    contextNotes.push('📊 ATR contracting — momentum dying, consider earlier exit');
  }
  if (ind.atrMomentum === 'EXPANDING' && !trendAligned) {
    score -= 0.5;
    contextNotes.push('⚠️ ATR expanding but trend opposed — volatility against position');
  }

  // ── Meme/High-Beta: extra volatility haircut ──────────────────────────────
  // Meme coins move faster — if we're in profit, pressure to exit sooner.
  if (isMemeHighBeta && rMultiple >= 1.5 && durationMins > 20) {
    score -= 1;
    contextNotes.push('🎰 Meme coin: take profit discipline — gains fade quickly (>20m at +1.5R)');
  }
  // Mid cap: moderate pressure
  if (isMidCap && durationMins > 60 && rMultiple < 0.5) {
    score -= 1;
    contextNotes.push('⏰ Mid-cap 60m+ with limited progress — consider reassessing');
  }

  // ── Time-based risk (CRYPTO: no power hour, no market close) ─────────────
  const maxHold = s?.maxHoldMins && s.maxHoldMins > 0 ? s.maxHoldMins : null;
  if (maxHold && durationMins >= maxHold) {
    score -= 3;
    contextNotes.push(`⏰ Max hold time (${maxHold}m) reached — time-based exit rule`);
  } else if (durationMins > 90 && ticks < 2) {
    score -= 2;
    contextNotes.push(`${durationMins.toFixed(0)}m in trade with minimal progress — time risk`);
  }

  // Crypto is 24/7 — session transitions are softer than equity market close.
  // Apply a light penalty if we're entering the quiet OVERNIGHT session with an open position.
  if (session === 'OVERNIGHT' && durationMins > 30 && rMultiple < 1) {
    score -= 1;
    contextNotes.push('🌙 Entering overnight session — lower liquidity, consider protecting gains');
  }

  // ── Weak conviction early exit ────────────────────────────────────────────
  const biasScore = isLong ? ind.longBias : ind.shortBias;
  if (s?.acceptEarlyOnWeakConviction && biasScore <= (s?.weakConvictionBiasThreshold ?? 5) && ticks > 0) {
    score -= 1.5;
    contextNotes.push(`Bias score low (${biasScore.toFixed(1)}/10) — weak conviction, early exit may be warranted`);
  }

  // ── Scale-out signal ──────────────────────────────────────────────────────
  let scaleOutTriggered = false;
  if (s?.scaleOutAtFirstTarget && pos.quantity > 1) {
    const atFirstTarget = isLong
      ? ind.currentPrice >= pos.targetPrice * 0.95
      : ind.currentPrice <= pos.targetPrice * 1.05;
    if (atFirstTarget) {
      score -= 1;
      scaleOutTriggered = true;
      contextNotes.push('🎯 Approaching first target — scale-out rule active (50% close)');
    }
  }

  // ── Final score → recommendation ─────────────────────────────────────────
  const threshold = s?.confidenceThreshold ?? 60;

  let rec: AICloserSignal['rec'];
  let label: string;
  let emoji: string;
  let confidence: number;
  let color: string;
  let bg: string;
  let border: string;
  let reason: string;

  if (score >= 4) {
    rec = 'HOLD'; label = 'Hold Strong'; emoji = '💎';
    confidence = Math.min(95, 70 + score * 3);
    reason = `Strong conviction: score ${score.toFixed(1)} — all indicators aligned, let position run.`;
    color = 'text-emerald-700'; bg = 'bg-emerald-50'; border = 'border-emerald-300';
  } else if (score >= 2) {
    rec = 'HOLD'; label = 'Hold'; emoji = '✅';
    confidence = Math.min(85, 60 + score * 4);
    reason = `Moderate conviction: score ${score.toFixed(1)} — conditions still favorable.`;
    color = 'text-green-700'; bg = 'bg-green-50'; border = 'border-green-200';
  } else if (score >= 0) {
    rec = 'TIGHTEN_STOP'; label = 'Tighten Stop'; emoji = '🎯';
    confidence = Math.min(75, 50 + Math.abs(score) * 5);
    reason = `Mixed signals: score ${score.toFixed(1)} — tighten stop to protect gains.`;
    color = 'text-yellow-700'; bg = 'bg-yellow-50'; border = 'border-yellow-300';
  } else if (score >= -5) { // v16: was -3. Widened TIGHTEN zone so CLOSE_NOW only fires on extreme conviction (-5+).
    if (scaleOutTriggered && pos.quantity > 1) {
      rec = 'SCALE_OUT'; label = 'Scale Out 50%'; emoji = '📤';
      confidence = Math.min(80, 55 + Math.abs(score) * 4);
      reason = `Weakening momentum: score ${score.toFixed(1)} — close half position, trail the rest.`;
    } else {
      rec = 'TIGHTEN_STOP'; label = 'Tighten Stop'; emoji = '⚠️';
      confidence = Math.min(78, 50 + Math.abs(score) * 3); // v16: was *5, now *3 — slower confidence ramp
      reason = `Weakening signals: score ${score.toFixed(1)} — tighten stop to minimize loss.`;
    }
    color = 'text-orange-700'; bg = 'bg-orange-50'; border = 'border-orange-300';
  } else {
    rec = 'CLOSE_NOW'; label = 'Close Now'; emoji = '🚨';
    confidence = Math.min(95, 60 + Math.abs(score) * 2.5); // v16: slower confidence ramp
    reason = `Strong exit signal: score ${score.toFixed(1)} — ${flipSignals.length >= 4 ? `${flipSignals.length}-signal direction flip detected` : 'multiple indicators against position'}.`;
    color = 'text-red-700'; bg = 'bg-red-50'; border = 'border-red-300';
  }

  // Downgrade confidence when indicators are unreliable (early in position)
  if (indicatorsUnreliable) {
    confidence = Math.round(confidence * 0.85);
    contextNotes.push('⚠️ < 14 bars of data — indicators still building reliability');
  }

  return { rec, label, emoji, confidence, reason, contextNotes, color, bg, border };
}