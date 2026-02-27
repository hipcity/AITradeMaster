/**
 * AI TradeMaster Executor — The Autonomous Trade Execution Engine
 *
 * Called on every market tick alongside evaluateHunters. Evaluates the Hawking
 * Score for each enabled symbol and fires trades when entry conditions are met.
 *
 * Entry flow:
 *   1. Compute Hawking Score for each enabled AI Trader config
 *   2. If entrySignal fires → check dedup, cooldown, max trades, kill switch
 *   3. Shadow Trader Quality Gate — 6-filter scoring (0-100), veto if below threshold
 *   4. Place order via api.placeOrder() with setupUsed='AI-TradeMaster' and
 *      hunterId='ai-trader-{symbol}-{mode}' for server-side dedup
 *   5. Record trade via api.recordAITraderTrade() for scoreboard tracking
 *   6. Reset persistence counter so the engine doesn't re-fire immediately
 *
 * Exit management:
 *   - Stop/target/trail exits are handled by the existing auto-closer (all positions)
 *   - Hawking Score reversal exit: if score flips opposite direction while in a
 *     trade, close the position early (before stop is hit)
 *   - Profit Guardian: time-based profit protection — if a trade has been open
 *     for X minutes and is in profit, pocket the gains unless the Hawking score
 *     still shows very strong directional conviction (strong trend override)
 *
 * Dedup safety:
 *   - Client-side: triggeredSet tracks in-flight orders + cooldowns
 *   - Server-side: hunterId-based dedup in placeOrder (TOCTOU-safe with orderInFlight Set)
 */

import * as api from './api';
import { computeHawkingScore, resetPersistence } from './hawkingEngine';
import { INSTRUMENTS } from '../data/instruments';
import type { LiveIndicators } from './indicators';
import type { AITraderConfig, HawkingScore, Quote, Position, TapeEvent, Trade } from '../types/futures';
import {
  evaluateShadow,
  recordShadowEntry,
  DEFAULT_SHADOW_CONFIG,
  type ShadowConfig,
  type ShadowScore,
} from './shadowTrader';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AITraderState {
  /** Configs loaded from server */
  configs: Record<string, AITraderConfig>;
  /** In-flight + cooldown dedup set */
  triggeredSet: Set<string>;
  /** Last trade time per symbol (for cooldown enforcement) */
  cooldowns: Record<string, number>;
  /** Latest Hawking scores (for UI consumption + reversal detection) */
  latestScores: Record<string, HawkingScore>;
  /** Latest Shadow scores (for UI consumption + analysis) */
  latestShadowScores: Record<string, ShadowScore>;
  /** Shadow Trader configuration */
  shadowConfig: ShadowConfig;
  /** Count of trades opened this session */
  tradesOpened: number;
}

export function createAITraderState(): AITraderState {
  return {
    configs: {},
    triggeredSet: new Set(),
    cooldowns: {},
    latestScores: {},
    latestShadowScores: {},
    shadowConfig: { ...DEFAULT_SHADOW_CONFIG },
    tradesOpened: 0,
  };
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Synthetic hunterId prefix for AI Trader positions — used by server dedup */
const AI_TRADER_HUNTER_PREFIX = 'ai-trader';

// ─── Profit Guardian — Time-Based Profit Protection ──────────────────────────
// After a position has been open for X minutes and is in profit, close it
// UNLESS the Hawking score still shows strong directional conviction.
// This prevents leaving money on the table when momentum fades.

interface ProfitGuardTiming {
  /** Minutes before we start evaluating "should we pocket profits?" */
  checkAfterMins: number;
  /** Minutes at which we FORCE-close any profitable position regardless of score */
  maxHoldMins: number;
  /** Hawking score conviction threshold — above this, let the trade ride */
  strongTrendScore: number;
  /** Minimum consensus factors needed to qualify as "strong trend" */
  strongTrendConsensus: number;
}

const PROFIT_GUARD_TIMING: Record<string, ProfitGuardTiming> = {
  DAY_TRADER:   { checkAfterMins: 10, maxHoldMins: 30, strongTrendScore: 45, strongTrendConsensus: 3 },
  SWING_TRADER: { checkAfterMins: 25, maxHoldMins: 90, strongTrendScore: 45, strongTrendConsensus: 3 },
  NIGHT_TRADER: { checkAfterMins: 15, maxHoldMins: 45, strongTrendScore: 50, strongTrendConsensus: 3 },
};

/** Minimum profit as % of entry price to activate profit protection (filters noise) */
const MIN_PROFIT_PCT = 0.04;

// ─── Main Evaluation Function ─────────────────────────────────────────────────

export function evaluateAITrader(
  state: AITraderState,
  quoteMap: Record<string, Quote>,
  indicatorsRef: Record<string, LiveIndicators>,
  indicatorsByTfRef: Record<string, Record<string, LiveIndicators>>,
  positions: Position[],
  masterKillSwitch: boolean,
  emitTape: (event: Omit<TapeEvent, 'id' | 'timestamp'>) => void,
  refreshPosTradesCache: () => void,
  recentTrades?: Trade[],
): void {
  const { configs, triggeredSet, cooldowns, latestScores } = state;
  // Defensive: these properties may be absent on state objects created before Shadow
  // Trader was added (HMR preserves the old ref). Fall back to safe defaults.
  const latestShadowScores: Record<string, ShadowScore> = state.latestShadowScores ?? {};
  const shadowConfig: ShadowConfig = state.shadowConfig ?? { ...DEFAULT_SHADOW_CONFIG };
  const enabledConfigs = Object.values(configs).filter(c => c && c.enabled);
  if (enabledConfigs.length === 0) return;

  const now = Date.now();

  for (const cfg of enabledConfigs) {
    // Defensive: skip malformed configs from KV store (missing required fields)
    if (!cfg.mode || !cfg.symbol) {
      console.warn('[AI TradeMaster] Skipping malformed config — missing mode or symbol:', JSON.stringify(cfg).slice(0, 200));
      continue;
    }
    const sym = cfg.symbol;
    const quote = quoteMap[sym];
    if (!quote || quote.last <= 0) continue;

    const ind1m = indicatorsRef[sym];
    if (!ind1m) continue;

    const ind5m = indicatorsByTfRef[sym]?.['5m'];
    const ind15m = indicatorsByTfRef[sym]?.['15m'];

    // ── Compute Hawking Score ─────────────────────────────────────────────
    const score = computeHawkingScore(
      sym, cfg.mode, ind1m, ind5m, ind15m, cfg.minHawkingScore,
    );
    // Key by symbol__mode so day + night scores don't overwrite each other
    const scoreKey = cfg.mode === 'DAY_TRADER' ? sym : `${sym}__${cfg.mode}`;
    latestScores[scoreKey] = score;

    // ── Hawking Reversal Exit Check ───────────────────────────────────────
    // If we have an open AI Trader position and the Hawking score has flipped
    // to the opposite direction with conviction, close the position early.
    const aiHunterId = aiTraderHunterId(sym, cfg.mode);
    const openPos = positions.find(p =>
      (p as any).hunterId === aiHunterId ||
      ((p.setupUsed ?? '').includes('AI-TradeMaster') && p.symbol === sym)
    );

    if (openPos) {
      const reversalThreshold = 30; // score must flip at least -30/+30 opposite to warrant exit
      const isLongPos = openPos.direction === 'LONG';
      const shouldReverseExit = isLongPos
        ? score.composite <= -reversalThreshold && score.factorConsensus >= 2
        : score.composite >= reversalThreshold && score.factorConsensus >= 2;

      if (shouldReverseExit) {
        const reversalKey = `ai_reversal_${sym}`;
        if (!triggeredSet.has(reversalKey)) {
          triggeredSet.add(reversalKey);
          // Clear after 60s to allow re-evaluation
          setTimeout(() => triggeredSet.delete(reversalKey), 60_000);

          emitTape({
            type: 'AI_CLOSER_ACTION',
            symbol: sym,
            hunterName: `AI-TradeMaster-${cfg.mode}`,
            hunterId: aiHunterId,
            direction: openPos.direction,
            price: quote.last,
            details: `HAWKING REVERSAL EXIT: ${sym} ${openPos.direction} — Score flipped to ${score.composite > 0 ? '+' : ''}${score.composite} (${score.direction}) with ${score.factorConsensus}/5 consensus. Closing position.`,
          });

          closeAITraderPosition(openPos, sym, cfg, score, quote.last, 'HAWKING_REVERSAL',
            `Hawking reversal exit — Score flipped to ${score.composite > 0 ? '+' : ''}${score.composite}`,
            triggeredSet, refreshPosTradesCache);
        }
      }

      // ── Profit Guardian — Time-Based Profit Protection ────────────────────
      // If we didn't already trigger a reversal exit, check if we should pocket profits.
      // The idea: after X minutes in profit, close UNLESS the trend is still screaming.
      if (!shouldReverseExit) {
        const guardKey = `ai_profitguard_${sym}`;
        if (!triggeredSet.has(guardKey)) {
          const entryTimeMs = new Date(openPos.entryTime).getTime();
          const holdMins = (now - entryTimeMs) / 60_000;
          const timing = PROFIT_GUARD_TIMING[cfg.mode] ?? PROFIT_GUARD_TIMING.DAY_TRADER;

          // Compute unrealized P&L
          const priceDelta = isLongPos
            ? quote.last - openPos.entryPrice
            : openPos.entryPrice - quote.last;
          const profitPct = (priceDelta / openPos.entryPrice) * 100;
          const isInProfit = profitPct >= MIN_PROFIT_PCT;

          if (isInProfit && holdMins >= timing.checkAfterMins) {
            // Is the trend still strong enough to let it ride?
            const scoreAligned = isLongPos
              ? score.composite >= timing.strongTrendScore && score.direction === 'LONG'
              : score.composite <= -timing.strongTrendScore && score.direction === 'SHORT';
            const consensusStrong = score.factorConsensus >= timing.strongTrendConsensus;
            const trendStillStrong = scoreAligned && consensusStrong;

            // Force close at max hold regardless of trend strength
            const forceClose = holdMins >= timing.maxHoldMins;

            if (forceClose || !trendStillStrong) {
              triggeredSet.add(guardKey);
              setTimeout(() => triggeredSet.delete(guardKey), 60_000);

              const reason = forceClose
                ? `PROFIT GUARDIAN (MAX HOLD): ${sym} ${openPos.direction} open ${holdMins.toFixed(0)}min ≥ ${timing.maxHoldMins}min cap — Pocketing +${profitPct.toFixed(3)}% profit`
                : `PROFIT GUARDIAN: ${sym} ${openPos.direction} open ${holdMins.toFixed(0)}min, +${profitPct.toFixed(3)}% profit — Trend fading (Hawking ${score.composite > 0 ? '+' : ''}${score.composite}, consensus ${score.factorConsensus}/${score.factors.filter(f => f.dataAvailable !== false).length})`;

              console.log(`[AI TradeMaster] ${reason}`);

              emitTape({
                type: 'AI_CLOSER_ACTION',
                symbol: sym,
                hunterName: `AI-TradeMaster-${cfg.mode}`,
                hunterId: aiHunterId,
                direction: openPos.direction,
                price: quote.last,
                details: reason,
              });

              closeAITraderPosition(openPos, sym, cfg, score, quote.last,
                forceClose ? 'PROFIT_GUARD_MAX_HOLD' : 'PROFIT_GUARD_FADE',
                reason, triggeredSet, refreshPosTradesCache);
            } else {
              // Strong trend — let it ride, but log periodically
              if (Math.round(holdMins) % 5 === 0) {
                console.log(
                  `[AI TradeMaster] PROFIT GUARDIAN: Letting ${sym} ${openPos.direction} ride — ` +
                  `${holdMins.toFixed(0)}min, +${profitPct.toFixed(3)}% — ` +
                  `Hawking ${score.composite > 0 ? '+' : ''}${score.composite} still strong (consensus ${score.factorConsensus})`
                );
              }
            }
          }
        }
      }

      // Skip entry evaluation — we already have a position on this symbol
      continue;
    }

    // ── Entry Signal Check ────────────────────────────────────────────────
    if (!score.entrySignal) continue;

    // ── Dedup: already in-flight? ─────────────────────────────────────────
    const entryKey = `ai_entry_${sym}_${cfg.mode}`;
    if (triggeredSet.has(entryKey)) continue;

    // ── Cooldown check ────────────────────────────────────────────────────
    const lastTrade = cooldowns[sym] ?? 0;
    const cooldownMs = (cfg.cooldownMins ?? 60) * 60_000;
    if (now - lastTrade < cooldownMs) continue;

    // ── Max trades per symbol check ─────────────────────────���─────────────
    // Count AI Trader positions currently open for this symbol
    const openAICount = positions.filter(p =>
      p.symbol === sym && isAITraderPosition(p)
    ).length;
    if (openAICount >= (cfg.maxTrades ?? 2)) continue;

    // ── Trading hours check ───────────────────────────────────────────────
    if (!checkTradingHours(cfg.tradingHours)) continue;

    // ── Kill switch check ─────────────────────────────────────────────────
    if (masterKillSwitch) {
      if (!triggeredSet.has(`ai_ks_${sym}`)) {
        triggeredSet.add(`ai_ks_${sym}`);
        setTimeout(() => triggeredSet.delete(`ai_ks_${sym}`), 120_000);
        emitTape({
          type: 'KILL_SWITCH_BLOCKED',
          symbol: sym,
          hunterName: `AI-TradeMaster-${cfg.mode}`,
          hunterId: aiHunterId,
          direction: score.direction as 'LONG' | 'SHORT',
          price: quote.last,
          details: `KILL SWITCH blocked AI TradeMaster ${sym} ${score.direction} entry — Score: ${score.composite > 0 ? '+' : ''}${score.composite} (${score.factorConsensus}/5 consensus, persistence ${score.persistenceCount})`,
        });
      }
      continue;
    }

    // ── Volatility spike filter ───────────────────────────────────────────
    if (ind1m.atr14 > 0 && ind1m.atr5 > ind1m.atr14 * 1.8) {
      const spikeKey = `ai_spike_${sym}`;
      if (!triggeredSet.has(spikeKey)) {
        triggeredSet.add(spikeKey);
        setTimeout(() => triggeredSet.delete(spikeKey), 30_000);
        emitTape({
          type: 'ENTRY_BLOCKED',
          symbol: sym,
          hunterName: `AI-TradeMaster-${cfg.mode}`,
          hunterId: aiHunterId,
          direction: score.direction as 'LONG' | 'SHORT',
          price: quote.last,
          details: `Vol spike filter: AI TradeMaster ${sym} BLOCKED — ATR5/ATR14 = ${(ind1m.atr5 / ind1m.atr14).toFixed(1)}x (threshold: 1.8x)`,
        });
      }
      continue;
    }

    // ── Shadow Trader Quality Gate ────────────────────────────────────────
    // The Shadow Trader is a 6-filter quality gate that evaluates every
    // Hawking entry signal through additional lenses. It scores 0-100;
    // below threshold = veto (in ENFORCE mode) or log-only (in SHADOW mode).
    // This is the key to going from 54% → 65%+ win rate.
    const direction = score.direction as 'LONG' | 'SHORT';
    if (shadowConfig.mode !== 'OFF') {
      const shadowResult = evaluateShadow(
        shadowConfig, sym, direction, cfg.mode, score,
        ind1m, ind5m, ind15m, quote, recentTrades ?? [],
      );
      // Store for UI consumption
      const shadowKey = cfg.mode === 'DAY_TRADER' ? sym : `${sym}__${cfg.mode}`;
      latestShadowScores[shadowKey] = shadowResult;

      // Record in shadow ledger for performance tracking
      recordShadowEntry({
        timestamp: new Date().toISOString(),
        symbol: sym,
        direction,
        mode: cfg.mode,
        hawkingScore: score.composite,
        shadowScore: shadowResult.total,
        shadowAllowed: shadowResult.allowed,
        shadowVetoed: shadowResult.vetoed,
        filters: shadowResult.filters.map(f => ({
          name: f.name, score: f.score, max: f.maxScore,
        })),
      });

      // Log shadow evaluation
      console.log(
        `[Shadow Trader] ${sym} ${direction} — ${shadowResult.summary}`
      );

      // In ENFORCE mode, block if shadow says no
      if (shadowConfig.mode === 'ENFORCE' && !shadowResult.allowed) {
        const shadowBlockKey = `ai_shadow_${sym}_${cfg.mode}`;
        if (!triggeredSet.has(shadowBlockKey)) {
          triggeredSet.add(shadowBlockKey);
          setTimeout(() => triggeredSet.delete(shadowBlockKey), 60_000);
          emitTape({
            type: 'ENTRY_BLOCKED',
            symbol: sym,
            hunterName: `AI-TradeMaster-${cfg.mode}`,
            hunterId: aiHunterId,
            direction,
            price: quote.last,
            details: `SHADOW TRADER BLOCKED: ${sym} ${direction} — ${shadowResult.summary}`,
          });
        }
        continue;
      }

      // In SHADOW mode, log what would have been blocked but don't actually block
      if (shadowConfig.mode === 'SHADOW' && !shadowResult.allowed) {
        emitTape({
          type: 'ENTRY_BLOCKED',
          symbol: sym,
          hunterName: `AI-TradeMaster-${cfg.mode}`,
          hunterId: aiHunterId,
          direction,
          price: quote.last,
          details: `[SHADOW MODE — trade allowed] Would have blocked: ${shadowResult.summary}`,
        });
      }
    }

    // ── FIRE! Place the order ─────────────────────────────────────────────
    triggeredSet.add(entryKey);
    // Lock for 120s to prevent re-fire during order processing
    setTimeout(() => triggeredSet.delete(entryKey), 120_000);

    const inst = INSTRUMENTS[sym];
    const tickSize = inst?.tickSize ?? 0.01;
    const decimals = inst?.decimals ?? 2;
    // direction already declared in Shadow Gate section above (or default to score.direction)
    const directionForOrder = (typeof direction !== 'undefined') ? direction : score.direction as 'LONG' | 'SHORT';

    // Compute target/stop prices from config percentages
    const fillPx = quote.last;
    const t1Offset = fillPx * (cfg.target1Pct / 100);
    const stopOffset = fillPx * (cfg.stopPct / 100);
    const targetPx = directionForOrder === 'LONG' ? fillPx + t1Offset : fillPx - t1Offset;
    const stopPx = directionForOrder === 'LONG' ? fillPx - stopOffset : fillPx + stopOffset;

    // Compute tick counts for the server
    const target1Ticks = Math.round(t1Offset / tickSize);
    const stopTicks = Math.round(stopOffset / tickSize);

    // Position size: cfg.positionSizePct is a fraction of equity
    // For paper trading, use 1 contract (unit)
    const quantity = 1;

    const setupName = `AI-TradeMaster-${cfg.mode === 'DAY_TRADER' ? 'Day' : cfg.mode === 'NIGHT_TRADER' ? 'Night' : 'Swing'}`;

    console.log(
      `[AI TradeMaster] ENTRY SIGNAL: ${sym} ${directionForOrder} — ` +
      `Hawking Score: ${score.composite > 0 ? '+' : ''}${score.composite} ` +
      `(${score.factorConsensus}/5 consensus, persistence ${score.persistenceCount}) — ` +
      `Entry: ${fillPx.toFixed(decimals)} T1: ${targetPx.toFixed(decimals)} Stop: ${stopPx.toFixed(decimals)}`
    );

    emitTape({
      type: 'AUTO_EXECUTED',
      symbol: sym,
      hunterName: setupName,
      hunterId: aiHunterId,
      direction: directionForOrder,
      price: fillPx,
      details:
        `AI TRADEMASTER AUTO-EXECUTE: ${sym} ${directionForOrder} @ ${fillPx.toFixed(decimals)} — ` +
        `Hawking ${score.composite > 0 ? '+' : ''}${score.composite} (${score.factorConsensus}/5, ` +
        `persist ${score.persistenceCount}) — ` +
        `T1: ${targetPx.toFixed(decimals)} Stop: ${stopPx.toFixed(decimals)} ` +
        `[${cfg.mode}]`,
    });

    api.placeOrder({
      symbol: sym,
      direction: directionForOrder,
      quantity,
      orderType: 'MARKET',
      targetPrice: targetPx,
      stopPrice: stopPx,
      target1Ticks,
      stopTicks,
      setupUsed: setupName,
      hunterId: aiHunterId,
      executionMode: cfg.account ?? 'PAPER_INTERNAL',
    })
      .then(result => {
        if (result?.skipped) {
          console.log(`AI TradeMaster: order skipped — ${result.reason}`);
          refreshPosTradesCache();
          return;
        }

        state.tradesOpened++;
        cooldowns[sym] = Date.now();

        // Reset persistence so the engine doesn't re-fire immediately
        resetPersistence(sym, cfg.mode);

        // Record for scoreboard tracking
        api.recordAITraderTrade({
          symbol: sym,
          direction: directionForOrder,
          mode: cfg.mode,
          entryPrice: result.fillPrice ?? fillPx,
          entryTime: new Date().toISOString(),
          hawkingScoreAtEntry: score.composite,
          hawkingFactors: score.factors.map(f => ({
            name: f.name, raw: f.rawScore, weighted: f.weightedScore,
          })),
          entryReason: 'ai-trader',
          status: 'OPEN',
        }).catch(err => console.error('Failed to record AI Trader entry:', err));

        refreshPosTradesCache();

        console.log(
          `[AI TradeMaster] ORDER FILLED: ${sym} ${directionForOrder} @ ${(result.fillPrice ?? fillPx).toFixed(decimals)} — ` +
          `Position ID: ${result.position?.id}`
        );
      })
      .catch(err => {
        const msg = String(err?.message ?? err);
        if (msg.includes('already has an open position') || msg.includes('already has open position')) {
          console.log(`AI TradeMaster: dedup — ${sym} already has position`);
          refreshPosTradesCache();
          return;
        }
        console.error(`AI TradeMaster: placeOrder error for ${sym}:`, err);
        emitTape({
          type: 'ENTRY_BLOCKED',
          symbol: sym,
          hunterName: setupName,
          hunterId: aiHunterId,
          direction: directionForOrder,
          price: fillPx,
          details: `AI TradeMaster order FAILED: ${msg}`,
        });
      });
  }
}

// ─── Trading Hours Check ──────────────────────────────────────────────────────

function checkTradingHours(hours: string): boolean {
  if (!hours || hours === '24/7') return true;

  const now = new Date();
  const utcHour = now.getUTCHours();

  switch (hours) {
    case 'NY_ONLY':
      // 9:30 AM - 4:00 PM ET → ~13:30 - 20:00 UTC (adjust for DST)
      return utcHour >= 13 && utcHour < 21;
    case 'LONDON_ONLY':
      // 8:00 AM - 4:30 PM GMT → 8:00 - 16:30 UTC
      return utcHour >= 8 && utcHour < 17;
    case 'ASIA_ONLY':
      // 9:00 AM - 3:00 PM JST → 0:00 - 6:00 UTC
      return utcHour >= 0 && utcHour < 6;
    case 'NIGHT_ONLY':
      // Inverse of NY session: 9 PM - 1 PM UTC (overnight hours)
      return utcHour >= 21 || utcHour < 13;
    default:
      return true;
  }
}

// ─── Night Session Detection ──────────────────────────────────────────────────
// Utility for UI display and logging. Not used for gating — night traders run
// 24/7 and rely on their weight profile to generate appropriate signals.
// "Night" = outside US equity overlap (21:00 UTC NY close → 13:00 UTC NY open).

export function isNightSession(): boolean {
  const utcHour = new Date().getUTCHours();
  return utcHour >= 21 || utcHour < 13;
}

export function getCurrentSession(): 'NY' | 'LONDON' | 'ASIA' | 'OVERNIGHT' {
  const utcHour = new Date().getUTCHours();
  if (utcHour >= 13 && utcHour < 21) return 'NY';
  if (utcHour >= 7 && utcHour < 16) return 'LONDON';
  if (utcHour >= 0 && utcHour < 7) return 'ASIA';
  return 'OVERNIGHT';
}

// ─── Position Close Recorder ──────────────────────────────────────────────────
// Called by the auto-closer when an AI Trader position is closed (stop/target hit).
// Records the trade for the scoreboard.

export function recordAITraderClose(
  pos: Position,
  exitPrice: number,
  realizedPnL: number,
  exitReason: string,
  hawkingScore: number,
): void {
  if (!isAITraderPosition(pos)) return;

  // Extract mode from setupUsed (e.g. 'AI-TradeMaster-Day' → 'DAY_TRADER')
  const setupUsed = pos.setupUsed ?? '';
  const mode = setupUsed.includes('Night') ? 'NIGHT_TRADER' : setupUsed.includes('Swing') ? 'SWING_TRADER' : 'DAY_TRADER';

  api.recordAITraderTrade({
    symbol: pos.symbol,
    direction: pos.direction,
    mode,
    entryPrice: pos.entryPrice,
    exitPrice,
    realizedPnL,
    entryTime: (pos as any).entryTime,
    exitTime: new Date().toISOString(),
    exitReason,
    hawkingScoreAtEntry: (pos as any).hawkingScore ?? 0,
    hawkingScoreAtExit: hawkingScore,
    entryReason: 'ai-trader',
    status: 'CLOSED',
  }).catch(err => console.error('Failed to record AI Trader close:', err));
}

// ─── Helper Function to Close AI Trader Position ──────────────────────────────

function closeAITraderPosition(
  pos: Position,
  sym: string,
  cfg: AITraderConfig,
  score: HawkingScore,
  price: number,
  exitReason: string,
  details: string,
  triggeredSet: Set<string>,
  refreshPosTradesCache: () => void,
): void {
  api.closePosition(pos.id, 'AI_CLOSER' as any)
    .then(result => {
      console.log(`AI TradeMaster: ${details} ${sym} — P&L: $${result.realizedPnL.toFixed(2)}`);
      // Record for scoreboard
      api.recordAITraderTrade({
        symbol: sym,
        direction: pos.direction,
        mode: cfg.mode,
        entryPrice: pos.entryPrice,
        exitPrice: result.exitPrice,
        realizedPnL: result.realizedPnL,
        entryTime: (pos as any).entryTime,
        exitTime: new Date().toISOString(),
        exitReason,
        hawkingScoreAtEntry: (pos as any).hawkingScore ?? 0,
        hawkingScoreAtExit: score.composite,
        entryReason: 'ai-trader',
        status: 'CLOSED',
      }).catch(err => console.error('Failed to record AI Trader trade:', err));
      refreshPosTradesCache();
    })
    .catch(err => {
      const msg = String(err?.message ?? err);
      if (!msg.includes('not found')) {
        console.error('AI TradeMaster reversal exit error:', err);
      }
    });
}

// ─── Helper Function to Check if Position is AI Trader ────────────────────────

export function isAITraderPosition(pos: Position): boolean {
  return (pos as any).hunterId?.startsWith(AI_TRADER_HUNTER_PREFIX) ||
    (pos.setupUsed ?? '').includes('AI-TradeMaster');
}

// ─── Helper Function to Generate AI Trader Hunter ID ─────────────────────────

function aiTraderHunterId(sym: string, mode: string): string {
  return `${AI_TRADER_HUNTER_PREFIX}-${sym}-${mode}`;
}