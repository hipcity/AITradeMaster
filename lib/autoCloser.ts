/**
 * Auto-Closer Engine — Automated position lifecycle management
 *
 * Runs every 10s to:
 *  1. Monitor stop and target price levels → auto-close on hit
 *  2. Break-even stop lock → move stop to entry once position hits 1:1 profit
 *  3. Trailing stop → follow price by N ticks as it moves favorably
 *  4. Trailing target → dynamically extend take-profit when momentum is strong
 *  5. Direction-flip detection → multi-signal convergence → aggressive CLOSE_NOW
 *  6. AI Closer signals → TIGHTEN_STOP / SCALE_OUT / CLOSE_NOW auto-actions
 *
 * Pure execution logic — receives dependencies via arguments, returns actions to take.
 * The MarketDataContext calls this and dispatches the actual API calls.
 */

import type { Position, Quote, AICloserSettings, TapeEvent } from '../types/futures';
import type { LiveIndicators } from './indicators';
import type { ORBLevels } from './minuteStore';
import { computeAICloserSignal, type AICloserSignal } from './hunterEngine';
import { INSTRUMENTS } from '../data/instruments';

// ─── Types ────────────────────────────────────────────────────────────────────

export type AutoCloseActionType =
  | 'STOP_HIT'          // price breached stop → close full
  | 'TARGET_HIT'        // price hit target → close full
  | 'AI_CLOSE_NOW'      // AI Closer recommends CLOSE_NOW with sufficient confidence
  | 'AI_SCALE_OUT'      // AI Closer recommends SCALE_OUT → reduce qty by 50%
  | 'AI_TIGHTEN_STOP'   // AI Closer recommends TIGHTEN_STOP → move stop closer
  | 'AI_REVERSE';       // AI Closer recommends REVERSE → close and flip (future)

export interface AutoCloseAction {
  type: AutoCloseActionType;
  positionId: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  currentPrice: number;
  signal?: AICloserSignal;
  tapeEvent: Omit<TapeEvent, 'id' | 'timestamp'>;
  /** For TIGHTEN_STOP: the new stop price to set */
  newStopPrice?: number;
  /** For SCALE_OUT: how many contracts to close */
  scaleOutQty?: number;
}

/** A stop price update driven by trailing logic (break-even lock or trailing stop) */
export interface TrailingStopUpdate {
  positionId: string;
  newStopPrice: number;
  reason: 'TRAIL' | 'BREAK_EVEN';
  tapeEvent: Omit<TapeEvent, 'id' | 'timestamp'>;
}

/** A target price update driven by the dynamic trailing target logic */
export interface TrailingTargetUpdate {
  positionId: string;
  newTargetPrice: number;
  tapeEvent: Omit<TapeEvent, 'id' | 'timestamp'>;
}

// ─── Cooldown tracker (prevent duplicate actions within 60s) ──────────────────

const actionCooldown = new Map<string, number>();
const COOLDOWN_MS = 60_000;
const BE_COOLDOWN_MS = 300_000; // Break-even lock: 5 min (fire once, stay locked)
const TARGET_TRAIL_COOLDOWN_MS = 45_000; // Trailing target: check every 45s

function isOnCooldown(key: string, ms = COOLDOWN_MS): boolean {
  const lastFired = actionCooldown.get(key);
  if (!lastFired) return false;
  if (Date.now() - lastFired < ms) return true;
  actionCooldown.delete(key);
  return false;
}

function setCooldown(key: string): void {
  actionCooldown.set(key, Date.now());
}

/**
 * Prune stale cooldown entries.
 * Uses each key's own effective TTL so long-lived entries (BE lock = 5m) are
 * not prematurely removed, which would allow them to double-fire.
 */
export function pruneCooldowns(): void {
  const now = Date.now();
  for (const [key, ts] of actionCooldown) {
    // Select the appropriate cooldown window per key prefix
    const windowMs = key.startsWith('be_lock_')       ? BE_COOLDOWN_MS
                   : key.startsWith('trail_target_')  ? TARGET_TRAIL_COOLDOWN_MS
                   : COOLDOWN_MS;
    // Only prune entries older than 2× their own window (safe margin)
    if (now - ts > windowMs * 2) actionCooldown.delete(key);
  }
}

/** Remove all cooldown keys for a closed position — call immediately after a full close */
export function clearPositionCooldowns(positionId: string): void {
  const prefixes = ['stop_', 'target_', 'be_lock_', 'trail_target_', 'ai_close_', 'ai_scale_', 'ai_tighten_'];
  for (const prefix of prefixes) {
    actionCooldown.delete(`${prefix}${positionId}`);
  }
}

// ─── Stop / Target check ──────────────────────────────────────────────────────

function checkStopTarget(
  pos: Position,
  currentPrice: number,
  /** When true (stop grace period active), STOP checks are skipped — only TARGET fires. */
  skipStop = false,
): AutoCloseAction | null {
  const inst = INSTRUMENTS[pos.symbol];
  if (!inst) return null;
  const dec = inst.decimals ?? 2;

  // Stop hit — suppressed during grace period to absorb stop-hunt wicks
  if (!skipStop) {
    if (pos.direction === 'LONG' && currentPrice <= pos.stopPrice) {
      const key = `stop_${pos.id}`;
      if (isOnCooldown(key)) return null;
      setCooldown(key);
      return {
        type: 'STOP_HIT',
        positionId: pos.id,
        symbol: pos.symbol,
        direction: pos.direction,
        currentPrice,
        tapeEvent: {
          type: 'POSITION_CLOSED',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          pnl: (currentPrice - pos.entryPrice) * inst.pointValue * pos.quantity,
          details: `⛔ STOP HIT: ${pos.symbol} ${pos.direction} closed @ ${currentPrice.toFixed(dec)} (stop was ${pos.stopPrice.toFixed(dec)})`,
        },
      };
    }
    if (pos.direction === 'SHORT' && currentPrice >= pos.stopPrice) {
      const key = `stop_${pos.id}`;
      if (isOnCooldown(key)) return null;
      setCooldown(key);
      return {
        type: 'STOP_HIT',
        positionId: pos.id,
        symbol: pos.symbol,
        direction: pos.direction,
        currentPrice,
        tapeEvent: {
          type: 'POSITION_CLOSED',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          pnl: (pos.entryPrice - currentPrice) * inst.pointValue * pos.quantity,
          details: `⛔ STOP HIT: ${pos.symbol} ${pos.direction} closed @ ${currentPrice.toFixed(dec)} (stop was ${pos.stopPrice.toFixed(dec)})`,
        },
      };
    }
  }

  // Target hit
  if (pos.direction === 'LONG' && currentPrice >= pos.targetPrice) {
    const key = `target_${pos.id}`;
    if (isOnCooldown(key)) return null;
    setCooldown(key);
    return {
      type: 'TARGET_HIT',
      positionId: pos.id,
      symbol: pos.symbol,
      direction: pos.direction,
      currentPrice,
      tapeEvent: {
        type: 'POSITION_CLOSED',
        symbol: pos.symbol,
        direction: pos.direction,
        price: currentPrice,
        pnl: (currentPrice - pos.entryPrice) * inst.pointValue * pos.quantity,
        details: `🎯 TARGET HIT: ${pos.symbol} ${pos.direction} closed @ ${currentPrice.toFixed(dec)} (target was ${pos.targetPrice.toFixed(dec)})`,
      },
    };
  }
  if (pos.direction === 'SHORT' && currentPrice <= pos.targetPrice) {
    const key = `target_${pos.id}`;
    if (isOnCooldown(key)) return null;
    setCooldown(key);
    return {
      type: 'TARGET_HIT',
      positionId: pos.id,
      symbol: pos.symbol,
      direction: pos.direction,
      currentPrice,
      tapeEvent: {
        type: 'POSITION_CLOSED',
        symbol: pos.symbol,
        direction: pos.direction,
        price: currentPrice,
        pnl: (pos.entryPrice - currentPrice) * inst.pointValue * pos.quantity,
        details: `🎯 TARGET HIT: ${pos.symbol} ${pos.direction} closed @ ${currentPrice.toFixed(dec)} (target was ${pos.targetPrice.toFixed(dec)})`,
      },
    };
  }

  return null;
}

// ─── Break-Even Stop Lock ─────────────────────────────────────────────────────
// When a position reaches 1:1 profit (ticks gained ≥ ticks risked), auto-lock
// stop to entry + N ticks. Buffer scales with category volatility so high-beta
// coins (XRP, DOGE, BNB) are not stopped out by a normal wick after the 1:1 mark.

function checkBreakEvenLock(
  pos: Position,
  currentPrice: number,
): TrailingStopUpdate | null {
  const inst = INSTRUMENTS[pos.symbol];
  if (!inst) return null;
  const dec = inst.decimals ?? 2;

  // Current ticks in profit
  const ticksProfit = pos.direction === 'LONG'
    ? (currentPrice - pos.entryPrice) / inst.tickSize
    : (pos.entryPrice - currentPrice) / inst.tickSize;

  // Original stop distance in ticks
  const stopDistTicks = Math.abs(pos.entryPrice - pos.stopPrice) / inst.tickSize;

  // Must have at least 1 tick of risk to make this meaningful
  if (stopDistTicks < 1) return null;

  // Activate at 1:1 — position profit covers the original stop risk
  if (ticksProfit < stopDistTicks) return null;

  // Break-even buffer — scaled by asset category to absorb normal retracement noise.
  //   MEME_HIGH_BETA (XRP, DOGE, BNB) : 12 ticks — XRP moves 15-40 ticks/min as noise
  //   MID_CAP        (SOL, AVAX, LINK) :  5 ticks
  //   LARGE_CAP      (BTC, ETH)        :  3 ticks
  const beBufferTicks =
    inst.category === 'MEME_HIGH_BETA' ? 12 :
    inst.category === 'MID_CAP'        ?  5 : 3;
  const beBuffer = beBufferTicks * inst.tickSize;

  const breakEvenPrice = pos.direction === 'LONG'
    ? pos.entryPrice + beBuffer
    : pos.entryPrice - beBuffer;

  // Check if stop is already at or beyond break-even (already locked in)
  const alreadyAtBE = pos.direction === 'LONG'
    ? pos.stopPrice >= breakEvenPrice
    : pos.stopPrice <= breakEvenPrice;

  if (alreadyAtBE) return null;

  // Long cooldown: fire once, let trailing stop take over from here
  const key = `be_lock_${pos.id}`;
  if (isOnCooldown(key, BE_COOLDOWN_MS)) return null;
  setCooldown(key);

  return {
    positionId: pos.id,
    newStopPrice: breakEvenPrice,
    reason: 'BREAK_EVEN',
    tapeEvent: {
      type: 'SESSION_INFO',
      symbol: pos.symbol,
      direction: pos.direction,
      price: currentPrice,
      details: `🔒 Break-even lock: ${pos.symbol} ${pos.direction} stop moved to B/E ${pos.stopPrice.toFixed(dec)} → ${breakEvenPrice.toFixed(dec)} (+${ticksProfit.toFixed(1)} ticks profit, 1:1 achieved, buffer ${beBufferTicks}tk)`,
    },
  };
}

// ─── Trailing Stop ────────────────────────────────────────────────────────────

function checkTrailingStop(
  pos: Position,
  currentPrice: number,
  trailingStopTicks: number,
  /**
   * Global minimum tick improvement before the stop actually moves.
   * A per-category floor is applied on top of this:
   *   MEME_HIGH_BETA  → max(minMoveTicks, 15)
   *   MID_CAP         → max(minMoveTicks, 8)
   *   LARGE_CAP       → max(minMoveTicks, 3)
   * This prevents stops from being ratcheted inside the asset's natural noise band.
   */
  minMoveTicks = 0,
): TrailingStopUpdate | null {
  if (trailingStopTicks <= 0) return null;

  const inst = INSTRUMENTS[pos.symbol];
  if (!inst) return null;
  const dec = inst.decimals ?? 2;

  // Apply category-aware floor so one global setting doesn't choke volatile assets
  const categoryFloor =
    inst.category === 'MEME_HIGH_BETA' ? 15 :
    inst.category === 'MID_CAP'        ? 8  : 3;
  const effectiveMinMoveTicks = Math.max(minMoveTicks, categoryFloor);

  const trailDist   = trailingStopTicks * inst.tickSize;
  const minMoveDist = effectiveMinMoveTicks * inst.tickSize;

  if (pos.direction === 'LONG') {
    const idealStop = currentPrice - trailDist;
    // Must improve AND improvement must be at least minMoveDist
    const improvement = idealStop - pos.stopPrice;
    if (improvement > 0 && improvement >= minMoveDist) {
      return {
        positionId: pos.id,
        newStopPrice: idealStop,
        reason: 'TRAIL',
        tapeEvent: {
          type: 'SESSION_INFO',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          details: `📈 Trail stop: ${pos.symbol} LONG stop raised ${pos.stopPrice.toFixed(dec)} → ${idealStop.toFixed(dec)} (trail: ${trailingStopTicks} ticks, min move: ${effectiveMinMoveTicks}tk)`,
        },
      };
    }
  } else {
    const idealStop = currentPrice + trailDist;
    // Must improve AND improvement must be at least minMoveDist (SHORT: idealStop must be lower)
    const improvement = pos.stopPrice - idealStop;
    if (improvement > 0 && improvement >= minMoveDist) {
      return {
        positionId: pos.id,
        newStopPrice: idealStop,
        reason: 'TRAIL',
        tapeEvent: {
          type: 'SESSION_INFO',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          details: `📉 Trail stop: ${pos.symbol} SHORT stop lowered ${pos.stopPrice.toFixed(dec)} → ${idealStop.toFixed(dec)} (trail: ${trailingStopTicks} ticks, min move: ${effectiveMinMoveTicks}tk)`,
        },
      };
    }
  }

  return null;
}

// ─── Trailing Target (Dynamic Target Extension) ───────────────────────────────
// When a position is in meaningful profit AND trend + momentum are aligned,
// push the target forward so the trade can capture more than the original T1.
// Only extends, never contracts. Uses ATR × multiplier as projection distance.

function checkTrailingTarget(
  pos: Position,
  currentPrice: number,
  ind: LiveIndicators,
  settings: AICloserSettings,
): TrailingTargetUpdate | null {
  if (!settings.extendTargetOnStrongTrend) return null;

  const inst = INSTRUMENTS[pos.symbol];
  if (!inst) return null;
  const dec = inst.decimals ?? 2;

  // Need meaningful profit before extending (half of autoTrailAfterTicks or min 6)
  const activationTicks = Math.max(6, Math.floor((settings.autoTrailAfterTicks || 8) * 0.75));
  const ticksProfit = pos.direction === 'LONG'
    ? (currentPrice - pos.entryPrice) / inst.tickSize
    : (pos.entryPrice - currentPrice) / inst.tickSize;

  if (ticksProfit < activationTicks) return null;

  // Trend must be aligned with position
  const trendAligned = (pos.direction === 'LONG' && ind.trend === 'BULLISH') ||
                       (pos.direction === 'SHORT' && ind.trend === 'BEARISH');
  if (!trendAligned) return null;

  // Need at least 2 of 3: trend score, EMA momentum aligned, VWAP aligned
  const ema912WithPos = pos.direction === 'LONG' ? ind.ema912Bullish : !ind.ema912Bullish;
  const vwapWithPos   = pos.direction === 'LONG' ? ind.aboveVwap     : !ind.aboveVwap;
  // Use direction-aware alignment score: trendAlignmentScore for LONG,
  // bearishAlignmentScore for SHORT (fixes SHORT never getting target extension)
  const alignScore = pos.direction === 'LONG' ? ind.trendAlignmentScore : ind.bearishAlignmentScore;

  const confirmedSignals = [
    alignScore >= 2,
    ema912WithPos,
    vwapWithPos,
    ind.atrMomentum !== 'CONTRACTING',
  ].filter(Boolean).length;

  // Need at least 2 confirming signals for target extension
  if (confirmedSignals < 2) return null;

  // ATR must be reasonable (not contracting aggressively)
  if (ind.atr14 <= 0) return null;

  // Project new target: current price + ATR × multiplier ahead
  const multiplier = settings.extendTargetMultiplier ?? 1.5;
  const newTarget = pos.direction === 'LONG'
    ? currentPrice + ind.atr14 * multiplier
    : currentPrice - ind.atr14 * multiplier;

  // Only extend, never pull back
  const improves = pos.direction === 'LONG'
    ? newTarget > pos.targetPrice
    : newTarget < pos.targetPrice;

  if (!improves) return null;

  // Require a meaningful improvement ��� at least the category-scaled minimum move
  // so sub-tick float differences (e.g. 8.3274 vs 8.3270 → both display as 8.327)
  // don't generate a no-op tape event and wasted DB write.
  const targetCategoryFloor =
    inst.category === 'MEME_HIGH_BETA' ? 15 :
    inst.category === 'MID_CAP'        ? 8  : 3;
  const minTargetMoveDist = targetCategoryFloor * inst.tickSize;
  const targetImprovement = Math.abs(newTarget - pos.targetPrice);
  if (targetImprovement < minTargetMoveDist) return null;

  // Throttle: don't extend more than once per 45s
  const key = `trail_target_${pos.id}`;
  if (isOnCooldown(key, TARGET_TRAIL_COOLDOWN_MS)) return null;
  setCooldown(key);

  const atrTicks = Math.round(ind.atr14 / inst.tickSize);
  return {
    positionId: pos.id,
    newTargetPrice: newTarget,
    tapeEvent: {
      type: 'SESSION_INFO',
      symbol: pos.symbol,
      direction: pos.direction,
      price: currentPrice,
      details: `🎯 Target extended: ${pos.symbol} ${pos.direction} T1 moved ${pos.targetPrice.toFixed(dec)} → ${newTarget.toFixed(dec)} (${confirmedSignals}/4 signals, ATR ${atrTicks}t ×${multiplier})`,
    },
  };
}

// ─── AI Closer auto-action ────────────────────────────────────────────────────
// Accepts a pre-computed signal to avoid calling computeAICloserSignal twice.

function checkAICloser(
  pos: Position,
  currentPrice: number,
  sig: AICloserSignal,   // pre-computed in evaluatePositions — do NOT recompute here
  settings: AICloserSettings,
): AutoCloseAction | null {
  // Only act in AUTO_EXECUTE mode
  if (settings.mode !== 'AUTO_EXECUTE') return null;

  const inst = INSTRUMENTS[pos.symbol];
  if (!inst) return null;
  const dec = inst.decimals ?? 2;

  // Effective recommendation — SCALE_OUT on a single-contract position is
  // impossible, so downgrade to TIGHTEN_STOP to still protect profits.
  let effectiveRec = sig.rec;
  if (effectiveRec === 'SCALE_OUT' && pos.quantity <= 1) {
    effectiveRec = settings.actOnSignals.TIGHTEN_STOP ? 'TIGHTEN_STOP' : 'HOLD';
  }

  // CLOSE_NOW
  if (effectiveRec === 'CLOSE_NOW' && settings.actOnSignals.CLOSE_NOW) {
    if (sig.confidence >= settings.confidenceThreshold) {
      const key = `ai_close_${pos.id}`;
      if (isOnCooldown(key)) return null;
      setCooldown(key);

      const pnl = pos.direction === 'LONG'
        ? (currentPrice - pos.entryPrice) * inst.pointValue * pos.quantity
        : (pos.entryPrice - currentPrice) * inst.pointValue * pos.quantity;

      return {
        type: 'AI_CLOSE_NOW',
        positionId: pos.id,
        symbol: pos.symbol,
        direction: pos.direction,
        currentPrice,
        signal: sig,
        tapeEvent: {
          type: 'AI_SIGNAL',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          pnl,
          confidence: sig.confidence,
          details: `🤖 AI AUTO-CLOSE: ${pos.symbol} ${pos.direction} @ ${currentPrice.toFixed(dec)} — ${sig.reason.slice(0, 120)}`,
        },
      };
    }
  }

  // SCALE_OUT (close 50% — only valid for multi-contract positions)
  if (effectiveRec === 'SCALE_OUT' && settings.actOnSignals.SCALE_OUT && pos.quantity > 1) {
    if (sig.confidence >= settings.confidenceThreshold) {
      const key = `ai_scale_${pos.id}`;
      if (isOnCooldown(key)) return null;
      setCooldown(key);

      const scaleQty = Math.max(1, Math.floor(pos.quantity / 2));
      return {
        type: 'AI_SCALE_OUT',
        positionId: pos.id,
        symbol: pos.symbol,
        direction: pos.direction,
        currentPrice,
        signal: sig,
        scaleOutQty: scaleQty,
        tapeEvent: {
          type: 'AI_SIGNAL',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          confidence: sig.confidence,
          details: `🤖 AI SCALE-OUT: ${pos.symbol} reducing ${scaleQty}/${pos.quantity} contracts @ ${currentPrice.toFixed(dec)} — ${sig.reason.slice(0, 100)}`,
        },
      };
    }
  }

  // TIGHTEN_STOP (also handles SCALE_OUT downgrade for single contracts)
  if (effectiveRec === 'TIGHTEN_STOP' && settings.actOnSignals.TIGHTEN_STOP) {
    if (sig.confidence >= settings.confidenceThreshold) {
      const key = `ai_tighten_${pos.id}`;
      if (isOnCooldown(key)) return null;
      setCooldown(key);

      // Move stop to 50% of the current stop distance from current price.
      // Minimum distance scales with asset category — flat tick minimums are far too
      // tight for MEME_HIGH_BETA coins (XRP, DOGE, BNB) whose 1-minute ATR routinely
      // exceeds 20 ticks. A 3-tick floor on XRP = $0.0003 = noise, not protection.
      //   MEME_HIGH_BETA : 25 ticks (~1 ATR buffer on XRP/DOGE/BNB)
      //   MID_CAP        : 10 ticks (SOL, AVAX, LINK)
      //   LARGE_CAP      :  5 ticks (BTC, ETH — was 3)
      const minTightenTicks =
        inst.category === 'MEME_HIGH_BETA' ? 25 :
        inst.category === 'MID_CAP'        ? 10 : 5;
      const stopDist    = Math.abs(currentPrice - pos.stopPrice);
      const halfDist    = stopDist * 0.5;
      const minDist     = inst.tickSize * minTightenTicks;
      const newStopDist = Math.max(halfDist, minDist);

      const newStop = pos.direction === 'LONG'
        ? currentPrice - newStopDist
        : currentPrice + newStopDist;

      // Only tighten, never loosen
      const shouldUpdate = pos.direction === 'LONG'
        ? newStop > pos.stopPrice
        : newStop < pos.stopPrice;

      if (!shouldUpdate) return null;

      const wasDowngraded = sig.rec === 'SCALE_OUT' && pos.quantity <= 1;
      return {
        type: 'AI_TIGHTEN_STOP',
        positionId: pos.id,
        symbol: pos.symbol,
        direction: pos.direction,
        currentPrice,
        signal: sig,
        newStopPrice: newStop,
        tapeEvent: {
          type: 'AI_SIGNAL',
          symbol: pos.symbol,
          direction: pos.direction,
          price: currentPrice,
          confidence: sig.confidence,
          details: `🤖 AI TIGHTEN STOP${wasDowngraded ? ' (scale-out→tighten, 1 contract)' : ''}: ${pos.symbol} stop ${pos.stopPrice.toFixed(dec)} → ${newStop.toFixed(dec)} (${newStopDist.toFixed(dec)} dist, min ${minDist.toFixed(dec)}) — ${sig.reason.slice(0, 100)}`,
        },
      };
    }
  }

  return null;
}

// ─── Main evaluation — called every 10s cycle ─────────────────────────────────

export interface AutoCloserResult {
  actions: AutoCloseAction[];
  trailingStopUpdates: TrailingStopUpdate[];
  trailingTargetUpdates: TrailingTargetUpdate[];
  /** AI signals for display (even when not auto-acting) */
  aiSignals: Record<string, AICloserSignal>;
}

export function evaluatePositions(
  positions: Position[],
  quotes: Record<string, Quote>,
  indicators: Record<string, LiveIndicators>,
  orbLevels: Record<string, ORBLevels>,
  sessionMinute: number,
  aiCloserSettings: AICloserSettings | null,
  /** Map of setupName → trailingStopTicks from the hunter that opened this position */
  hunterTrailMap: Record<string, number>,
  /**
   * Map of setupName → target1Ticks from the hunter that opened this position.
   * Used as a tick-count based TARGET_HIT fallback — guards against stale
   * targetPrice values in positions that were opened with an old hunter config
   * (e.g. DOGE positions opened with 300-tick target before recalibration to 20).
   * If unrealizedTicks >= hunterTargetTicks the position is closed even if
   * currentPrice hasn't reached the stored pos.targetPrice.
   */
  hunterTargetTickMap: Record<string, number> = {},
): AutoCloserResult {
  const actions: AutoCloseAction[] = [];
  const trailingStopUpdates: TrailingStopUpdate[] = [];
  const trailingTargetUpdates: TrailingTargetUpdate[] = [];
  const aiSignals: Record<string, AICloserSignal> = {};

  for (const pos of positions) {
    const quote = quotes[pos.symbol];
    if (!quote) continue;
    const currentPrice = quote.last;

    // 1. Stop / Target monitoring (always active, highest priority)
    //    1a. Tick-based target check — guards against stale pos.targetPrice
    //        (fires when unrealizedTicks >= hunter's T1 even if price hasn't
    //        reached the stored targetPrice, which may be from an old config)
    const hunterT1   = hunterTargetTickMap[pos.setupUsed ?? ''];
    const instForTick = INSTRUMENTS[pos.symbol];
    if (hunterT1 && hunterT1 > 0 && instForTick) {
      const unrealTicks = pos.direction === 'LONG'
        ? (currentPrice - pos.entryPrice) / instForTick.tickSize
        : (pos.entryPrice - currentPrice) / instForTick.tickSize;
      if (unrealTicks >= hunterT1) {
        const tickKey = `target_${pos.id}`;
        if (!isOnCooldown(tickKey)) {
          setCooldown(tickKey);
          const dec = instForTick.decimals ?? 5;
          actions.push({
            type: 'TARGET_HIT',
            positionId: pos.id,
            symbol: pos.symbol,
            direction: pos.direction,
            currentPrice,
            tapeEvent: {
              type: 'POSITION_CLOSED',
              symbol: pos.symbol,
              direction: pos.direction,
              price: currentPrice,
              pnl: (pos.direction === 'LONG'
                ? currentPrice - pos.entryPrice
                : pos.entryPrice - currentPrice) * instForTick.pointValue * pos.quantity,
              details: `🎯 TARGET HIT (${hunterT1}tk): ${pos.symbol} ${pos.direction} @ ${currentPrice.toFixed(dec)} — ${unrealTicks.toFixed(1)} tks captured`,
            },
          });
          continue;
        }
      }
    }

    //    1b. Stop grace period — suspend STOP evaluation for N minutes after entry
    //        to absorb opening volatility and stop-hunt wicks. Target hits still fire normally.
    const graceMs     = (aiCloserSettings?.stopGracePeriodMins ?? 0) * 60_000;
    const openedAt    = pos.entryTime ? new Date(pos.entryTime).getTime() : 0;
    const inGracePeriod = graceMs > 0 && openedAt > 0 && (Date.now() - openedAt < graceMs);

    //    1c. Price-based stop/target check (stop suppressed during grace period)
    const stopTargetAction = checkStopTarget(pos, currentPrice, inGracePeriod);
    if (stopTargetAction) {
      actions.push(stopTargetAction);
      continue; // Don't process further — we're closing this position
    }

    const ind = indicators[pos.symbol];
    const orb = orbLevels[pos.symbol];

    // ── Position age (used by hold-time gates below) ─────────────────────────
    // durationMins is pre-computed by the context, but also derive it fresh from
    // entryTime so that BE lock / trailing stop honour minHoldMins correctly even
    // if the field hasn't been hydrated yet.
    const durationMins = pos.durationMins ??
      (openedAt > 0 ? (Date.now() - openedAt) / 60_000 : 0);

    // minHoldMins from AI Closer settings — don't adjust stops before this age.
    // This is the same gate used by computeAICloserSignal and should apply to
    // ALL stop-movement logic, not just the AI signal generator.
    const minHoldMins = aiCloserSettings?.minHoldMins ?? 0;
    const holdGateCleared = minHoldMins <= 0 || durationMins >= minHoldMins;

    // Stop-movement gate: stop adjustments are suppressed if EITHER:
    //  a) The position is inside the stop grace period (absorbing opening wicks), OR
    //  b) The position hasn't reached minHoldMins yet (AI Closer settings honour)
    // Both must be clear before BE lock / trailing stop can move the stop price.
    const stopMovementAllowed = !inGracePeriod && holdGateCleared;

    // 2. Break-even stop lock (fires once when 1:1 profit reached)
    //    Gated by stopMovementAllowed so it cannot fire during the grace window
    //    or before minHoldMins — exactly the conditions that caused a BE lock to
    //    tighten a SOL SHORT stop to 4 ticks at 22 seconds of age.
    const beUpdate = stopMovementAllowed ? checkBreakEvenLock(pos, currentPrice) : null;
    if (beUpdate) trailingStopUpdates.push(beUpdate);

    // 3. Trailing stop (follows price by N ticks on favorable moves)
    //    Also gated — no point ratcheting the stop while it's protected anyway.
    const trailTicks   = hunterTrailMap[pos.setupUsed ?? ''] ?? 0;
    // minMoveTicks: stop only ratchets when improvement ≥ this many ticks.
    // Prevents micro-ratcheting every 10s cycle on 1–2 tick price wiggles.
    const minMoveTicks = aiCloserSettings?.trailMoveMinTicks ?? 5;
    if (trailTicks > 0 && stopMovementAllowed) {
      const trailUpdate = checkTrailingStop(pos, currentPrice, trailTicks, minMoveTicks);
      // Only push if it improves on the break-even (don't loosen what we just locked)
      if (trailUpdate) {
        const beConflict = beUpdate && (
          pos.direction === 'LONG'
            ? trailUpdate.newStopPrice < beUpdate.newStopPrice
            : trailUpdate.newStopPrice > beUpdate.newStopPrice
        );
        if (!beConflict) trailingStopUpdates.push(trailUpdate);
      }
    }

    // 4. Trailing target — dynamically extend T1 when momentum is strong
    if (ind && aiCloserSettings?.globalEnabled) {
      const targetUpdate = checkTrailingTarget(pos, currentPrice, ind, aiCloserSettings);
      if (targetUpdate) trailingTargetUpdates.push(targetUpdate);
    }

    // 5. AI Closer signals + auto-actions
    // Compute the signal ONCE and reuse for both display and action check.
    if (ind && aiCloserSettings?.globalEnabled) {
      const defaultOrb: ORBLevels = {
        orb15: null, orb30: null, orb45: null, orb60: null,
        isComplete15: false, isComplete30: false, isComplete45: false, isComplete60: false,
      };
      // Single computation — passed to both aiSignals (for UI) and checkAICloser (for actions)
      const sig = computeAICloserSignal(pos, ind, orb ?? defaultOrb, sessionMinute, aiCloserSettings);
      aiSignals[pos.id] = sig;

      const aiAction = checkAICloser(pos, currentPrice, sig, aiCloserSettings);
      if (aiAction) {
        actions.push(aiAction);
      }
    }
  }

  return { actions, trailingStopUpdates, trailingTargetUpdates, aiSignals };
}