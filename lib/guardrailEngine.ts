/**
 * Guardrail Engine — Pre-trade safety checks for Hunters Edge
 *
 * Runs before any hunter entry is accepted. Returns ALLOWED or BLOCKED
 * with a list of violated rules and a tape event payload.
 *
 * Check order (stops at first critical violation, collects all warnings):
 *  1. Global daily loss limit (critical — stop all trading)
 *  2. Time gate (critical — outside allowed hours)
 *  3. Opening range block (critical — first N mins of RTH)
 *  4. Global max concurrent positions (critical)
 *  5. Cooldown since last exit (critical)
 *  6. Max daily entries global (critical)
 *  7. Per-symbol max concurrent (warning → block)
 *  8. Per-symbol max daily entries (warning → block)
 *  9. Per-symbol max daily loss (warning → block)
 * 10. Same-direction / hedging rules (warning → block)
 * 11. Consecutive loss limit (warning → block)
 * 12. Win rate floor (warning → block)
 * 13. ATR volatility gate (warning → block)
 * 14. Trend alignment quality gate (warning — informational, not hard block)
 * 15. Regime Guard — block entries that trade against the market regime
 */

import { INSTRUMENTS } from '../data/instruments';
import type { GuardrailSettings, HunterSetup, Position, Trade } from '../types/futures';
import type { LiveIndicators } from './indicators';
import { isCMEGlobexOpen } from './minuteStore';
import { computeRegimeScore, scoreToRegime } from './regimeUtils';
import type { Regime } from './regimeUtils';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface GuardrailResult {
  allowed: boolean;
  violations: string[];       // all rules that fired
  warnings: string[];         // soft warnings (informational)
  reason: string;             // primary block reason (first violation)
  checksPassed: string[];     // guardrails that passed
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function todayTrades(trades: Trade[]): Trade[] {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return trades.filter(t => new Date(t.exitTime) >= today);
}

/** Get current ET time as minutes since midnight — DST-aware via Intl API */
function etMinutesSinceMidnight(): number {
  // Previously used hardcoded UTC-5, which is wrong during EDT (UTC-4, Mar–Nov).
  // Intl.DateTimeFormat with America/New_York automatically handles EST/EDT switching.
  try {
    const now   = new Date();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: 'numeric', minute: 'numeric', hour12: false,
    }).formatToParts(now);
    const h = parseInt(parts.find(p => p.type === 'hour')?.value   ?? '0', 10);
    const m = parseInt(parts.find(p => p.type === 'minute')?.value ?? '0', 10);
    // Intl can return hour=24 for midnight; normalise to 0.
    return (h % 24) * 60 + m;
  } catch {
    // Fallback: approximate as UTC-5 (safe for server environments without Intl)
    const now = new Date();
    const etMs = now.getTime() + now.getTimezoneOffset() * 60000 - 5 * 3600000;
    const et   = new Date(etMs);
    return et.getHours() * 60 + et.getMinutes();
  }
}

function parseTime(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

// ─── Main check ───────────────────────────────────────────────────────────────

export function checkGuardrails(
  hunter: HunterSetup,
  positions: Position[],
  trades: Trade[],
  indicators: LiveIndicators | null,
  settings: GuardrailSettings,
  globalDailyLossLimit: number,
  sessionMinute: number,           // minutes since RTH open (-1 if pre-market)
  currentPrice?: number,           // live price — required for Regime Guard
): GuardrailResult {
  const violations: string[] = [];
  const warnings:   string[] = [];
  const checksPassed: string[] = [];

  // ── 0. Exchange open — HARD STOP (non-bypassable) ────────────────────────
  // Crypto markets are 24/7. Layer 0 instead enforces the Kill Switch and
  // ensures the daily loss limit hasn't been hit (acting as the effective
  // "market closed" gate for Crypto Hunter).
  if (!isCMEGlobexOpen()) {
    // isCMEGlobexOpen() always returns true for crypto; this branch is unreachable
    // but kept for structural compatibility.
    const reason = 'Kill Switch / Daily Loss Limit — all hunting suspended';
    return {
      allowed: false,
      violations: [reason],
      warnings: [],
      reason,
      checksPassed: [],
    };
  }
  checksPassed.push('24/7 Market Open ✓');

  const day    = todayTrades(trades);
  const dayPnL = day.reduce((s, t) => s + t.realizedPnL, 0);

  const inst = INSTRUMENTS[hunter.symbol];
  const tickSize = inst?.tickSize ?? 0.25;

  // ── 1. Global daily loss limit ───────────────────────────────────────────
  if (globalDailyLossLimit > 0 && dayPnL < -globalDailyLossLimit) {
    violations.push(`Global daily loss limit hit (P&L $${dayPnL.toFixed(2)} ≤ -$${globalDailyLossLimit})`);
  } else {
    checksPassed.push('Global loss limit OK');
  }

  // ── 2. Time gate ──────────────────────────────────────────────────────────
  if (settings.timeGateEnabled) {
    const nowMin   = etMinutesSinceMidnight();
    const startMin = parseTime(settings.tradeStartTime);
    const endMin   = parseTime(settings.tradeEndTime);
    if (nowMin < startMin || nowMin > endMin) {
      violations.push(`Outside trading hours (${settings.tradeStartTime}–${settings.tradeEndTime} ET)`);
    } else {
      checksPassed.push(`Within trading hours`);
    }
  }

  // ── 3. Opening range block ───────────────────────────────────────────────
  if (settings.blockOpeningMins > 0 && sessionMinute >= 0 && sessionMinute < settings.blockOpeningMins) {
    violations.push(`Opening range block — wait ${settings.blockOpeningMins - sessionMinute}m (first ${settings.blockOpeningMins}m of RTH blocked)`);
  } else if (settings.blockOpeningMins > 0) {
    checksPassed.push('Opening range cleared');
  }

  // ── 4. Global max concurrent positions ───────────────────────────────────
  if (positions.length >= settings.maxConcurrentPositions) {
    violations.push(`Max concurrent positions (${settings.maxConcurrentPositions}) reached — ${positions.length} open`);
  } else {
    checksPassed.push(`Positions: ${positions.length}/${settings.maxConcurrentPositions}`);
  }

  // ── 5. Cooldown since last exit ───────────────────────────────────────────
  if (settings.cooldownMins > 0) {
    // Filter to only THIS hunter's own trades so that a BTC hunter exiting
    // does NOT freeze the DOGE hunter (and vice versa). Each hunter gets its
    // own independent cooldown clock.
    const hunterDay = day.filter(t =>
      t.setupUsed === hunter.name || t.setupUsed === hunter.id
    );
    const sortedDay = [...hunterDay].sort((a, b) => new Date(b.exitTime).getTime() - new Date(a.exitTime).getTime());
    if (sortedDay.length > 0) {
      const minsAgo = (Date.now() - new Date(sortedDay[0].exitTime).getTime()) / 60000;
      if (minsAgo < settings.cooldownMins) {
        const remaining = (settings.cooldownMins - minsAgo).toFixed(1);
        violations.push(`Cooldown active — ${remaining}m remaining (${settings.cooldownMins}m between entries)`);
      } else {
        checksPassed.push(`Cooldown cleared (${minsAgo.toFixed(1)}m ago)`);
      }
    } else {
      checksPassed.push('No prior trades today — cooldown not applicable');
    }
  }

  // ── 6. Max daily entries global ───────────────────────────────────────────
  if (settings.maxDailyEntriesGlobal > 0) {
    if (day.length >= settings.maxDailyEntriesGlobal) {
      violations.push(`Max daily entries reached (${day.length}/${settings.maxDailyEntriesGlobal})`);
    } else {
      checksPassed.push(`Daily entries: ${day.length}/${settings.maxDailyEntriesGlobal}`);
    }
  }

  // ── 7–9. Per-symbol guardrails ────────────────────────────────────────────
  const symRule = settings.symbolGuardrails.find(sg => sg.symbol === hunter.symbol && sg.enabled);
  if (symRule) {
    // 7. Symbol concurrent
    const symOpen = positions.filter(p => p.symbol === hunter.symbol).length;
    if (symRule.maxConcurrent > 0 && symOpen >= symRule.maxConcurrent) {
      violations.push(`${hunter.symbol}: max concurrent (${symRule.maxConcurrent}) reached — ${symOpen} open`);
    } else {
      checksPassed.push(`${hunter.symbol} concurrent: ${symOpen}/${symRule.maxConcurrent || '∞'}`);
    }

    // 8. Symbol daily entries
    const symDayCount = day.filter(t => t.symbol === hunter.symbol).length;
    if (symRule.maxEntriesPerDay > 0 && symDayCount >= symRule.maxEntriesPerDay) {
      violations.push(`${hunter.symbol}: max daily entries (${symRule.maxEntriesPerDay}) reached`);
    } else if (symRule.maxEntriesPerDay > 0) {
      checksPassed.push(`${hunter.symbol} entries: ${symDayCount}/${symRule.maxEntriesPerDay}`);
    }

    // 9. Symbol daily loss
    if (symRule.maxLossPerDay > 0) {
      const symPnL = day.filter(t => t.symbol === hunter.symbol).reduce((s, t) => s + t.realizedPnL, 0);
      if (symPnL < -symRule.maxLossPerDay) {
        violations.push(`${hunter.symbol}: daily loss limit hit ($${symPnL.toFixed(2)} ≤ -$${symRule.maxLossPerDay})`);
      } else {
        checksPassed.push(`${hunter.symbol} loss: $${symPnL.toFixed(2)} / -$${symRule.maxLossPerDay}`);
      }
    }
  }

  // ── 10. Same direction / hedging ──────────────────────────────────────────
  const sameDirOpen = positions.filter(p => p.symbol === hunter.symbol && p.direction === hunter.direction);
  const oppDirOpen  = positions.filter(p => p.symbol === hunter.symbol && p.direction !== hunter.direction);

  if (sameDirOpen.length > 0 && !settings.allowSameDirectionMultiple) {
    violations.push(`${hunter.symbol}: already have ${sameDirOpen.length} ${hunter.direction} position(s) — same-direction multiple disabled`);
  } else if (sameDirOpen.length > 0) {
    warnings.push(`Adding to existing ${hunter.direction} position on ${hunter.symbol} (pyramiding)`);
  }

  if (oppDirOpen.length > 0 && !settings.allowHedging) {
    violations.push(`${hunter.symbol}: ${oppDirOpen.length} ${oppDirOpen[0].direction} position(s) already open — hedging disabled`);
  } else if (oppDirOpen.length > 0) {
    warnings.push(`Opening hedge position on ${hunter.symbol}`);
  }

  // ── 11. Consecutive loss limit ───────────────────────────────────────────
  if (settings.consecutiveLossLimit > 0) {
    const hunterTrades = day
      .filter(t => t.setupUsed === hunter.name || t.setupUsed === hunter.id)
      .sort((a, b) => new Date(b.exitTime).getTime() - new Date(a.exitTime).getTime())
      .slice(0, settings.consecutiveLossLimit);

    if (
      hunterTrades.length >= settings.consecutiveLossLimit &&
      hunterTrades.every(t => t.realizedPnL <= 0)
    ) {
      violations.push(`${settings.consecutiveLossLimit} consecutive losses on "${hunter.name}" — auto-paused`);
    } else if (hunterTrades.length > 0) {
      const consecutiveLosses = hunterTrades.findIndex(t => t.realizedPnL > 0);
      const count = consecutiveLosses === -1 ? hunterTrades.length : consecutiveLosses;
      if (count > 0) {
        warnings.push(`${count} consecutive loss(es) on this hunter (limit: ${settings.consecutiveLossLimit})`);
      } else {
        checksPassed.push('No consecutive loss streak');
      }
    }
  }

  // ── 12. Win rate floor ───────────────────────────────────────────────────
  if (settings.winRateFloor > 0 && settings.winRateFloorSampleSize > 0) {
    const hunterTrades = day.filter(t => t.setupUsed === hunter.name || t.setupUsed === hunter.id);
    if (hunterTrades.length >= settings.winRateFloorSampleSize) {
      const wins = hunterTrades.filter(t => t.realizedPnL > 0).length;
      const wr   = (wins / hunterTrades.length) * 100;
      if (wr < settings.winRateFloor) {
        violations.push(`Win rate floor: ${wr.toFixed(1)}% < ${settings.winRateFloor}% floor (${hunterTrades.length} trades evaluated)`);
      } else {
        checksPassed.push(`Win rate: ${wr.toFixed(1)}% ≥ ${settings.winRateFloor}% floor`);
      }
    }
  }

  // ── 13. ATR volatility gate ───────────────────────────────────────────────
  if (settings.volatilityGateEnabled && indicators) {
    const atrTicks = indicators.atr14 / tickSize;
    if (settings.volatilityMinATRTicks > 0 && atrTicks < settings.volatilityMinATRTicks) {
      violations.push(`ATR too low: ${atrTicks.toFixed(1)} ticks < min ${settings.volatilityMinATRTicks} (market too quiet for this setup)`);
    } else if (settings.volatilityMaxATRTicks > 0 && atrTicks > settings.volatilityMaxATRTicks) {
      violations.push(`ATR too high: ${atrTicks.toFixed(1)} ticks > max ${settings.volatilityMaxATRTicks} (news/volatility spike — avoid)`);
    } else {
      checksPassed.push(`ATR: ${atrTicks.toFixed(1)} ticks (within ${settings.volatilityMinATRTicks}–${settings.volatilityMaxATRTicks} range)`);
    }
  }

  // ── 14. Trend alignment quality gate (soft warning, not a hard block) ─────
  if (settings.minTrendAlignmentScore > 0 && indicators) {
    const score = indicators.trendAlignmentScore ?? 0;
    if (score < settings.minTrendAlignmentScore) {
      warnings.push(`Trend alignment score ${score}/3 below preferred minimum (${settings.minTrendAlignmentScore}) — trade allowed but lower quality`);
    } else {
      checksPassed.push(`Trend alignment: ${score}/3 ✓`);
    }
  }

  // ── 15. Regime Guard — block entries that trade against the market regime ─
  if (settings.regimeGuardrailEnabled && indicators && currentPrice != null && currentPrice > 0) {
    const regimeScore = computeRegimeScore(indicators, currentPrice);
    const regime      = scoreToRegime(regimeScore) as Regime;

    const isStrongMismatch =
      (hunter.direction === 'LONG'  && regime === 'STRONGLY BEARISH') ||
      (hunter.direction === 'SHORT' && regime === 'STRONGLY BULLISH');
    const isSoftMismatch =
      (hunter.direction === 'LONG'  && regime === 'BEARISH') ||
      (hunter.direction === 'SHORT' && regime === 'BULLISH');

    if (isStrongMismatch) {
      violations.push(`🛡️ Regime Guard: Market is ${regime} — ${hunter.direction} entry BLOCKED (strong counter-trend entry)`);
    } else if (isSoftMismatch && !settings.regimeGuardrailStrictOnly) {
      violations.push(`🛡️ Regime Guard: Market is ${regime} — ${hunter.direction} entry BLOCKED (trading against trend)`);
    } else if (isSoftMismatch && settings.regimeGuardrailStrictOnly) {
      warnings.push(`Regime: ${regime} — ${hunter.direction} is counter-trend (soft mismatch, strict-only mode allows this)`);
      checksPassed.push(`Regime: ${regime} (strict-only allows soft mismatch)`);
    } else {
      checksPassed.push(`Regime aligned: ${regime} ✓`);
    }
  }

  const allowed = violations.length === 0;
  return {
    allowed,
    violations,
    warnings,
    reason: violations[0] ?? 'All guardrails passed',
    checksPassed,
  };
}

// ─── Consecutive loss check (for auto-pause) ──────────────────────────────────

export function shouldAutoPause(
  hunter: HunterSetup,
  trades: Trade[],
  limit: number,
): { pause: boolean; count: number } {
  if (limit <= 0) return { pause: false, count: 0 };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const hunterTrades = trades
    .filter(t => (t.setupUsed === hunter.name || t.setupUsed === hunter.id) && new Date(t.exitTime) >= today)
    .sort((a, b) => new Date(b.exitTime).getTime() - new Date(a.exitTime).getTime())
    .slice(0, limit);

  const allLosses = hunterTrades.length >= limit && hunterTrades.every(t => t.realizedPnL <= 0);
  const count = hunterTrades.findIndex(t => t.realizedPnL > 0);
  return { pause: allLosses, count: count === -1 ? hunterTrades.length : count };
}

// ─── Default guardrail settings ───────────────────────────────────────────────

export const DEFAULT_GUARDRAILS: import('../types/futures').GuardrailSettings = {
  // ── Entry controls ───────────────────────────────────────────────────────
  maxConcurrentPositions: 6,    // v9: raised 3→6 — supports 1m scalp tier running alongside 5m fleet
  cooldownMins: 10,             // v15: raised 5→10 — prevents re-entry into stale/dying moves after a loss
  maxDailyEntriesGlobal: 0,     // unlimited (set a number to cap daily trade count)
  allowSameDirectionMultiple: true,   // v9b FIX: was false — was killing the entire 1m scalp tier.
                                      // With maxConcurrentPositions=6 as the gate, same-direction
                                      // blocking is redundant and prevents h21–h32 from firing
                                      // while a 5m hunter already holds a BTC/ETH LONG/SHORT.
  allowHedging: false,
  // v15: Per-symbol concurrent limit of 2 — prevents "duplicate feel" where
  // multiple hunters on the same pair (e.g. h1 + h23 both BTC LONG) open
  // near-simultaneous positions. With 8 pairs × 2 = 16 max, plenty of capacity.
  symbolGuardrails: [
    { symbol: 'BTC-USD',  enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'ETH-USD',  enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'SOL-USD',  enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'XRP-USD',  enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'DOGE-USD', enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'AVAX-USD', enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'LINK-USD', enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
    { symbol: 'BNB-USD',  enabled: true, maxConcurrent: 2, maxEntriesPerDay: 0, maxLossPerDay: 0 },
  ],

  // ── Auto-pause rules ─────────────────────────────────────────────────────
  consecutiveLossLimit: 3,      // pause hunter after 3 straight losses
  autoResumeMins: 30,
  winRateFloor: 40,             // v8: auto-pause if win rate < 40% after 5 trades (was 0 = disabled)
  winRateFloorSampleSize: 5,    // v8: evaluate after 5 trades (was 10 — too slow to catch bad hunters)

  // ── Volatility gate — TUNED for 1m+5m mixed fleet ───────────────────────
  // v9b FIX: was 50 — calibrated for 5m bars only.
  // ETH 1m ATR ≈ $0.50–$3 / tickSize $0.10 = 5–30 ticks → permanently blocked at 50.
  // BTC 1m ATR ≈ $10–$60 / tickSize $1.00 = 10–60 ticks → frequently blocked at 50.
  // v9b set minimum to 8, but that's still too high for QUIET ETH 1m sessions.
  // In quiet overnight/weekend ETH sessions, 1m ATR runs $0.40–$0.70 = 4–7 ticks.
  // Lowered to 5: passes any live ETH market ($0.50 ATR) while still blocking
  // completely dead/halted sessions (ATR < $0.50 = price literally not moving).
  volatilityGateEnabled: true,
  volatilityMinATRTicks: 5,     // was 8 (v9b), now 5 — allows quiet-but-live ETH 1m (4–7 ticks typical)
  volatilityMaxATRTicks: 2000,
  minTrendAlignmentScore: 0,

  // ── Regime Guard — STRICT-ONLY mode (was blocking half the fleet) ────────
  // v9b FIX: regimeGuardrailStrictOnly was false — caused a logical deadlock for 1m scalpers:
  //   1m LONG scalpers require MACD_CROSS CROSSES_ABOVE (momentum JUST turned bullish)
  //   + Regime must be BULLISH (already in sustained uptrend).
  //   These are mutually exclusive on 1m: the cross fires while the regime is still BEARISH
  //   (EMA9<EMA21 alone scores -1.5, easily pushing past -0.5 BEARISH threshold).
  //   With strictOnly=true: only STRONGLY BEARISH (score ≤ -2) blocks LONGs,
  //   only STRONGLY BULLISH (score ≥ +2) blocks SHORTs. Scalpers can trade both
  //   sides in ordinary trending markets — only extreme regime consensus blocks them.
  regimeGuardrailEnabled: true,
  regimeGuardrailStrictOnly: true,  // was false — now only blocks STRONGLY mismatched entries

  // ── Time gate — DISABLED for 24/7 crypto ────────────────────────────────
  timeGateEnabled: false,
  tradeStartTime: '00:00',
  tradeEndTime: '23:59',
  blockOpeningMins: 0,
};