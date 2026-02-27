/**
 * Hunter Dashboard — Real-time Trading Engine
 *
 * Layout:
 *  1. Header + session status
 *  2. Summary bar
 *  3. Live Engine — per symbol:
 *       Full-width floating Instrument Strip → floating Hunter Cards (flex-wrap)
 *  4. Performance (collapsible)
 *  5. Signal Tape
 *
 * All live condition data comes from MarketDataContext (0 extra API calls).
 * Trades/positions refresh on a separate 1–5 min timer.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  RefreshCw, TrendingUp, TrendingDown, Target, Activity,
  BarChart2, Clock, Trash2, Filter, Pause, Play,
  BrainCircuit, CheckCircle2, XCircle, ChevronDown, ChevronUp,
  Zap, Minus, Edit2, X, Plus, ShieldOff, ShieldCheck, Timer,
  AlertTriangle,
} from 'lucide-react';
import * as api from '../lib/api';
import { useMarketData } from '../context/MarketDataContext';
import { formatPrice, INSTRUMENT_LIST, INSTRUMENTS, deriveTradePnL } from '../data/instruments';
import type {
  HunterSetup, HunterStatus, HunterCondition,
  Trade, Position, TapeEvent, TapeEventType, PendingExecution,
} from '../types/futures';
import { computeRegimeScore, scoreToRegime } from '../lib/regimeUtils';
import type { Regime } from '../lib/regimeUtils';

// ─── Utility helpers ──────────────────────────────────────────────────────────

type TimePeriod      = '1h' | '2h' | '4h' | 'today' | 'week' | 'month';
type RefreshInterval = 1 | 3 | 5;
type TapeFilter      = 'ALL' | 'ENTRIES' | 'BLOCKS' | 'AI' | 'EXITS';

function fmt$(n: number) {
  const abs = Math.abs(n);
  return (n < 0 ? '-' : '+') + '$' + abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDuration(mins: number) {
  if (mins < 1) return '0.0m';
  if (mins < 60) return `${mins.toFixed(1)}m`;
  return `${Math.floor(mins / 60)}h ${(mins % 60).toFixed(0)}m`;
}
function fmtDateTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  return {
    date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' }),
    time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
  };
}
function isInPeriod(exitTime: string, period: TimePeriod): boolean {
  const exit  = new Date(exitTime).getTime();
  const now   = Date.now();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  switch (period) {
    case '1h':    return exit >= now - 3_600_000;
    case '2h':    return exit >= now - 7_200_000;
    case '4h':    return exit >= now - 14_400_000;
    case 'today': return exit >= today.getTime();
    case 'week':  return exit >= now - 7 * 86_400_000;
    case 'month': return exit >= now - 30 * 86_400_000;
  }
}

const PERIOD_LABELS: Record<TimePeriod, string> = {
  '1h': 'Last 1h', '2h': 'Last 2h', '4h': 'Last 4h',
  today: 'Today', week: 'This Week', month: 'Last 30 Days',
};

const CONDITION_TYPES = [
  { value: 'PRICE_VS_VWAP',         label: 'Price vs VWAP',            group: 'Price vs Level' },
  { value: 'PRICE_VS_EMA',          label: 'Price vs EMA',             group: 'Price vs Level' },
  { value: 'PRICE_VS_SMA',          label: 'Price vs SMA',             group: 'Price vs Level' },
  { value: 'PRICE_VS_SESSION_HIGH', label: 'Price vs Session High',    group: 'Price vs Level' },
  { value: 'PRICE_VS_SESSION_LOW',  label: 'Price vs Session Low',     group: 'Price vs Level' },
  { value: 'PRICE_VS_PREV_HIGH',    label: 'Price vs Prev Day High',   group: 'Price vs Level' },
  { value: 'PRICE_VS_PREV_LOW',     label: 'Price vs Prev Day Low',    group: 'Price vs Level' },
  { value: 'RSI',                   label: 'RSI Level / Cross',        group: 'Momentum' },
  { value: 'MACD_HISTOGRAM',        label: 'MACD Histogram',           group: 'Momentum' },
  { value: 'ATR',                   label: 'ATR Value',                group: 'Momentum' },
  { value: 'VOLUME_SPIKE',          label: 'Volume Spike',             group: 'Momentum' },
  { value: 'EMA_CROSS_912',         label: '⚡ EMA 9/12 Cross (Scalp)', group: 'EMA Cross Alerts' },
  { value: 'EMA_CROSS_921',         label: '⚡ EMA 9/21 Cross (Trend)', group: 'EMA Cross Alerts' },
  { value: 'EMA_CROSS_2050',        label: '⚡ EMA 20/50 Cross (Macro)',group: 'EMA Cross Alerts' },
  { value: 'MACD_CROSS',            label: '⚡ MACD Line Cross Signal', group: 'EMA Cross Alerts' },
  { value: 'VWAP_CROSS',            label: '⚡ VWAP Cross',            group: 'EMA Cross Alerts' },
  { value: 'ATR_TREND_CHANGE',      label: '🔥 ATR Trend Change ★',     group: 'ATR Trend' },
  { value: 'ATR_TREND',             label: 'ATR Trend State',          group: 'ATR Trend' },
  { value: 'ATR_TREND_DIRECTION',   label: '🎯 ATR Trend Direction (gate)', group: 'ATR Trend' },
  { value: 'SUPERTREND',            label: '📈 Supertrend Direction (gate)', group: 'Supertrend' },
  { value: 'SUPERTREND_FLIP',       label: '📈 Supertrend Flip ★',          group: 'Supertrend' },
  { value: 'TREND_DIRECTION',       label: 'Trend Direction',          group: 'Trend & Context' },
  { value: 'BBANDS_SQUEEZE',        label: 'Bollinger Band Squeeze',   group: 'Trend & Context' },
];

function FormRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-gray-500 font-medium mb-1">{label}</label>
      {children}
    </div>
  );
}

// ─── Condition label ──────────────────────────────────────────────────────────

function conditionLabel(c: HunterCondition): string {
  const op = c.operator;
  const rsiThresh = (c.value != null && c.value !== 0) ? c.value : 50;
  const opStr = op.toLowerCase().replace(/_/g, ' ');
  switch (c.type) {
    case 'EMA_CROSS_912':
      if (op === 'CROSSES_ABOVE') return 'EMA9 ✕ ABOVE EMA12 ↑';
      if (op === 'CROSSES_BELOW') return 'EMA9 ✕ BELOW EMA12 ↓';
      if (op === 'ABOVE') return 'EMA9 > EMA12 (bullish)';
      if (op === 'BELOW') return 'EMA9 < EMA12 (bearish)';
      return `EMA 9/12 ${opStr}`;
    case 'EMA_CROSS_921':
      if (op === 'CROSSES_ABOVE') return 'EMA9 ✕ ABOVE EMA21 ↑';
      if (op === 'CROSSES_BELOW') return 'EMA9 ✕ BELOW EMA21 ↓';
      if (op === 'ABOVE') return 'EMA9 > EMA21 (uptrend)';
      if (op === 'BELOW') return 'EMA9 < EMA21 (downtrend)';
      return `EMA 9/21 ${opStr}`;
    case 'EMA_CROSS_2050':
      if (op === 'CROSSES_ABOVE') return 'EMA20 ✕ ABOVE EMA50 ↑ (golden)';
      if (op === 'CROSSES_BELOW') return 'EMA20 ✕ BELOW EMA50 ↓ (death)';
      if (op === 'ABOVE') return 'EMA20 > EMA50 (macro bull)';
      if (op === 'BELOW') return 'EMA20 < EMA50 (macro bear)';
      return `EMA 20/50 ${opStr}`;
    case 'MACD_CROSS':
      if (op === 'CROSSES_ABOVE') return 'MACD ✕ Signal ↑ (bullish)';
      if (op === 'CROSSES_BELOW') return 'MACD ✕ Signal ↓ (bearish)';
      return `MACD ${opStr} signal`;
    case 'ATR_TREND_CHANGE':
      if (op === 'CROSSES_ABOVE') return '🔥 ATR turns EXPANDING ↑';
      if (op === 'CROSSES_BELOW') return '🔥 ATR turns CONTRACTING ↓';
      return `ATR momentum changes ${opStr}`;
    case 'ATR_TREND':
      if (op === 'POSITIVE' || op === 'ABOVE') return 'ATR IS EXPANDING';
      if (op === 'NEGATIVE' || op === 'BELOW') return 'ATR IS CONTRACTING';
      return `ATR trend ${opStr}`;
    case 'ATR_TREND_DIRECTION': {
      const tf   = c.conditionTimeframe ?? '5m';
      const atrx = c.atrMultiplier ?? 1.0;
      if (op === 'BULL') return `🎯 ATR Trend BULL · ${tf} (ATRx ${atrx})`;
      if (op === 'BEAR') return `🎯 ATR Trend BEAR · ${tf} (ATRx ${atrx})`;
      return `ATR Trend Dir ${opStr}`;
    }
    case 'SUPERTREND': {
      const tf = c.conditionTimeframe ?? '5m';
      if (op === 'RISING' || op === 'BULL') return `📈 ST ▲ Rising · ${tf}`;
      if (op === 'FALLING' || op === 'BEAR') return `📉 ST ▼ Falling · ${tf}`;
      return `Supertrend ${opStr} · ${tf}`;
    }
    case 'SUPERTREND_FLIP': {
      const tf = c.conditionTimeframe ?? '5m';
      if (op === 'RISING' || op === 'BULL') return `📈 ST Flip → RISING · ${tf}`;
      if (op === 'FALLING' || op === 'BEAR') return `📉 ST Flip → FALLING · ${tf}`;
      return `ST Flip ${opStr} · ${tf}`;
    }
    case 'TREND_DIRECTION':
      if (op === 'POSITIVE' || op === 'ABOVE') return 'Trend IS BULLISH';
      if (op === 'NEGATIVE' || op === 'BELOW') return 'Trend IS BEARISH';
      return `Trend ${opStr}`;
    case 'VWAP_CROSS':
      if (op === 'CROSSES_ABOVE') return 'Price ✕ VWAP ↑';
      if (op === 'CROSSES_BELOW') return 'Price ✕ VWAP ↓';
      return `Price ${opStr} VWAP`;
    case 'BBANDS_SQUEEZE':
      if (op === 'POSITIVE') return 'BBands IN SQUEEZE';
      if (op === 'NEGATIVE') return 'BBands BREAKING OUT';
      return `BBands ${opStr}`;
    case 'PRICE_VS_VWAP':         return `Price ${opStr} VWAP`;
    case 'PRICE_VS_EMA':          return `Price ${opStr} ${c.ema || 'EMA'}`;
    case 'PRICE_VS_SMA':          return `Price ${opStr} ${c.sma || 'SMA'}`;
    case 'RSI':                   return `RSI ${opStr} ${rsiThresh}`;
    case 'MACD_HISTOGRAM':        return `MACD hist ${opStr} 0`;
    case 'ATR':                   return `ATR ${opStr} ${c.value ?? 'X'}`;
    case 'PRICE_VS_PREV_HIGH':    return `Price ${opStr} Prev High`;
    case 'PRICE_VS_PREV_LOW':     return `Price ${opStr} Prev Low`;
    case 'PRICE_VS_SESSION_HIGH': return `Price ${opStr} Session High`;
    case 'PRICE_VS_SESSION_LOW':  return `Price ${opStr} Session Low`;
    case 'VOLUME_SPIKE':          return `Volume > ${c.value ?? '1.5'}× avg`;
    default:                      return c.type;
  }
}

/** Returns a compact string showing the LIVE indicator value being compared. */
function getCondLiveStr(c: HunterCondition, ind: import('../lib/indicators').LiveIndicators, symbol: string): string | null {
  switch (c.type) {
    case 'RSI':                   return `RSI ${ind.rsi14.toFixed(1)}`;
    case 'MACD_HISTOGRAM':        return `hist ${ind.macdHistogram >= 0 ? '+' : ''}${ind.macdHistogram.toFixed(4)}`;
    case 'ATR':                   return `ATR ${ind.atr14.toFixed(2)}`;
    case 'PRICE_VS_VWAP':
    case 'VWAP_CROSS':            return `VWAP ${formatPrice(ind.vwap, symbol)}`;
    case 'PRICE_VS_EMA':          return `${c.ema ?? 'EMA'} ${formatPrice(c.ema === 'EMA9' ? ind.ema9 : ind.ema21, symbol)}`;
    case 'PRICE_VS_SMA':          return `${c.sma ?? 'SMA'} ${formatPrice(c.sma === 'SMA50' ? ind.sma50 : ind.sma200, symbol)}`;
    case 'PRICE_VS_SESSION_HIGH': return `Hi ${formatPrice(ind.sessionHigh, symbol)}`;
    case 'PRICE_VS_SESSION_LOW':  return `Lo ${formatPrice(ind.sessionLow, symbol)}`;
    case 'VOLUME_SPIKE':          return ind.volumeRatio > 0 ? `vol ×${ind.volumeRatio.toFixed(2)}` : 'vol N/A';
    // ── New cross alert live values ───────────────────────────────────────────
    case 'EMA_CROSS_912':         return `E9:${ind.ema9.toFixed(0)} E12:${ind.ema12.toFixed(0)}`;
    case 'EMA_CROSS_921':         return `E9:${ind.ema9.toFixed(0)} E21:${ind.ema21.toFixed(0)}`;
    case 'EMA_CROSS_2050':        return `E20:${ind.ema20.toFixed(0)} E50:${ind.ema50.toFixed(0)}`;
    case 'MACD_CROSS':            return `MACD ${ind.macdHistogram >= 0 ? '+' : ''}${ind.macdHistogram.toFixed(4)}`;
    case 'ATR_TREND_CHANGE':
    case 'ATR_TREND':             return `ATR:${ind.atrMomentum.slice(0,3)}`;
    case 'TREND_DIRECTION':       return `${ind.trend}`;
    case 'BBANDS_SQUEEZE':        return `BW:${(ind.bbandsWidth * 100).toFixed(1)}%`;
    case 'ATR_TREND_DIRECTION':   return `${ind.trend}·${(ind.atr5/ind.atr14).toFixed(2)}x`;
    default:                      return null;
  }
}

// ─── Schedule badge ───────────────────────────────────────────────────────────

function ScheduleBadge({ schedule, name }: { schedule?: string; name?: string }) {
  const isEuro = (name ?? '').toLowerCase().includes('euro');
  if (isEuro)              return <span className="px-1.5 py-0.5 bg-amber-100 text-amber-700 border border-amber-200 rounded text-[10px] font-bold">🌍 EURO</span>;
  if (schedule === 'RTH_ONLY') return <span className="px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-bold">RTH</span>;
  if (schedule === 'ETH_ONLY') return <span className="px-1.5 py-0.5 bg-indigo-100 text-indigo-700 rounded text-[10px] font-bold">ETH</span>;
  return <span className="px-1.5 py-0.5 bg-gray-100 text-gray-500 rounded text-[10px] font-bold">24H</span>;
}

// ─── Regime helpers (shared by strip badge + card banner + dashboard banner) ──
// computeRegimeScore, scoreToRegime, and Regime type are imported from regimeUtils.ts

const REGIME_CHIP: Record<Regime, { bg: string; text: string; border: string; dot: string }> = {
  'STRONGLY BEARISH': { bg: 'bg-red-900/90',    text: 'text-red-100',     border: 'border-red-700',    dot: 'bg-red-400' },
  'BEARISH':          { bg: 'bg-red-700/80',    text: 'text-red-50',      border: 'border-red-600',    dot: 'bg-red-300' },
  'NEUTRAL':          { bg: 'bg-gray-700/70',   text: 'text-gray-200',    border: 'border-gray-600',   dot: 'bg-gray-400' },
  'BULLISH':          { bg: 'bg-emerald-700/80',text: 'text-emerald-50',  border: 'border-emerald-600',dot: 'bg-emerald-300' },
  'STRONGLY BULLISH': { bg: 'bg-emerald-800/90',text: 'text-emerald-100', border: 'border-emerald-700',dot: 'bg-emerald-400' },
};

// ─── Dashboard-level Regime Banner (compact, execution-focused) ───────────────

function DashboardRegimeBanner({ activeHunters, positions, guardrailSettings }: {
  activeHunters: HunterSetup[];
  positions: Position[];
  guardrailSettings: import('../types/futures').GuardrailSettings;
}) {
  const { indicators, quotes, hunterEvalResults } = useMarketData();

  const symbolData = INSTRUMENT_LIST.map(inst => {
    const ind   = indicators[inst.symbol];
    const price = quotes[inst.symbol]?.last ?? 0;
    if (!ind || !price) return null;
    const score  = computeRegimeScore(ind, price);
    const regime = scoreToRegime(score);
    return { symbol: inst.symbol, score, regime };
  }).filter(Boolean) as { symbol: string; score: number; regime: Regime }[];

  if (symbolData.length === 0) return null;

  const bearish     = symbolData.filter(d => d.regime === 'BEARISH' || d.regime === 'STRONGLY BEARISH');
  const strongBear  = symbolData.filter(d => d.regime === 'STRONGLY BEARISH');
  const bullish     = symbolData.filter(d => d.regime === 'BULLISH' || d.regime === 'STRONGLY BULLISH');
  const broadBear   = bearish.length >= Math.ceil(symbolData.length * 0.5);
  const broadBull   = bullish.length >= Math.ceil(symbolData.length * 0.5) && bearish.length === 0;

  // Only show when there's a clear broad regime
  if (!broadBear && !broadBull && strongBear.length === 0) return null;

  const watching      = activeHunters.filter(h => ['WATCHING', 'TRIGGERED'].includes(h.status));
  const longCount     = watching.filter(h => h.direction === 'LONG').length;
  const shortWatching = watching.filter(h => h.direction === 'SHORT');
  const shortCount    = shortWatching.length;
  const shortTriggered = shortWatching.filter(h => hunterEvalResults[h.id]?.triggered).length;
  const shortReady    = shortWatching.filter(h => {
    const e = hunterEvalResults[h.id];
    return e && e.conditionScore >= 0.5 && !e.triggered;
  }).length;
  const longWatching  = watching.filter(h => h.direction === 'LONG');
  const longTriggered = longWatching.filter(h => hunterEvalResults[h.id]?.triggered).length;
  const longReady     = longWatching.filter(h => {
    const e = hunterEvalResults[h.id];
    return e && e.conditionScore >= 0.5 && !e.triggered;
  }).length;
  const regimeOn   = guardrailSettings.regimeGuardrailEnabled ?? true;
  const isStrong   = strongBear.length >= Math.ceil(symbolData.length * 0.4);

  if (broadBull) {
    return (
      <div className={`rounded-xl border shadow-md overflow-hidden bg-emerald-900/90 border-emerald-700`}>
        <div className="flex items-center gap-3 px-4 py-2.5">
          <span className="text-lg flex-shrink-0">🟢</span>
          <span className="text-emerald-100 font-bold text-sm">BROAD BULLISH REGIME</span>
          <span className="text-emerald-400 text-xs">{bullish.length}/{symbolData.length} symbols bullish</span>
          <div className="flex gap-1.5 ml-auto flex-shrink-0">
            {bullish.slice(0,4).map(d => (
              <span key={d.symbol} className="px-2 py-0.5 bg-emerald-700/70 border border-emerald-600 text-emerald-100 text-[10px] font-bold rounded">
                {d.symbol.split('-')[0]}
              </span>
            ))}
          </div>
        </div>
        {/* LONG fleet readiness */}
        <div className="border-t border-emerald-800/60 px-4 py-2 flex items-center gap-4 bg-emerald-950/40">
          <Zap size={12} className="text-emerald-400 flex-shrink-0" />
          <div className="flex items-center gap-3 text-xs flex-wrap">
            {longTriggered > 0 && (
              <span className="flex items-center gap-1 font-black text-amber-300 animate-pulse">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                {longTriggered} TRIGGERED — EXECUTE NOW
              </span>
            )}
            {longReady > 0 && (
              <span className="text-emerald-300 font-semibold">
                ⚡ {longReady} LONG{longReady > 1 ? 's' : ''} approaching trigger
              </span>
            )}
            <span className="text-emerald-500">
              {longCount} LONG hunter{longCount !== 1 ? 's' : ''} watching
            </span>
            {shortCount > 0 && regimeOn && (
              <span className="text-amber-400">🛡️ {shortCount} SHORT{shortCount > 1 ? 's' : ''} blocked by regime</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-xl border shadow-md overflow-hidden ${
      isStrong ? 'bg-red-900/95 border-red-700' : 'bg-red-800/90 border-red-600'
    }`}>
      {/* Header row */}
      <div className="flex items-center gap-3 px-4 py-2.5">
        <span className="text-lg flex-shrink-0">{isStrong ? '🔴' : '🟠'}</span>
        <span className="text-red-100 font-bold text-sm">
          {isStrong ? 'STRONGLY BEARISH REGIME' : 'BROAD BEARISH REGIME'}
        </span>
        <span className="text-red-400 text-xs">{bearish.length}/{symbolData.length} symbols bearish</span>
        {regimeOn && longCount > 0 && (
          <span className="text-amber-300 text-xs font-semibold">
            🛡️ {longCount} LONG{longCount > 1 ? 's' : ''} blocked
          </span>
        )}
        <div className="flex gap-1.5 ml-auto flex-shrink-0">
          {bearish.slice(0,5).map(d => (
            <span key={d.symbol} className={`px-2 py-0.5 border text-[10px] font-bold rounded ${
              d.regime === 'STRONGLY BEARISH'
                ? 'bg-red-700/80 border-red-600 text-red-100'
                : 'bg-red-600/70 border-red-500 text-red-100'
            }`}>
              {d.symbol.split('-')[0]}
            </span>
          ))}
        </div>
      </div>
      {/* SHORT fleet readiness row */}
      <div className="border-t border-red-900/60 px-4 py-2 flex items-center gap-4 bg-black/20">
        <TrendingDown size={12} className="text-emerald-400 flex-shrink-0" />
        <div className="flex items-center gap-3 text-xs flex-wrap flex-1">
          {shortTriggered > 0 ? (
            <span className="flex items-center gap-1.5 font-black text-amber-300 animate-pulse">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping absolute" />
              <span className="w-2 h-2 rounded-full bg-amber-400 relative" />
              {shortTriggered} SHORT{shortTriggered > 1 ? 's' : ''} TRIGGERED — EXECUTE NOW ⚡
            </span>
          ) : shortReady > 0 ? (
            <span className="flex items-center gap-1 text-emerald-300 font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {shortReady} SHORT{shortReady > 1 ? 's' : ''} approaching trigger — conditions loading
            </span>
          ) : shortCount > 0 ? (
            <span className="text-emerald-500 font-semibold">
              {shortCount} SHORT hunter{shortCount !== 1 ? 's' : ''} watching — waiting for conditions
            </span>
          ) : (
            <span className="text-red-400 font-semibold animate-pulse">
              ⚠ NO SHORT HUNTERS — downtrend undefended! Deploy Bear Mirror on any LONG hunter.
            </span>
          )}
          {shortCount > 0 && (
            <span className="text-red-400 ml-auto text-[10px]">
              {shortTriggered > 0 ? `${shortCount - shortTriggered} waiting` : `${shortCount} watching`}
              {shortReady > 0 && !shortTriggered && ` · ${shortReady} ≥50% conditions`}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Zone 1: Full-width Instrument Intelligence Strip ─────────────────────────

function SymbolIntelStrip({ symbol, hunterCount, triggeredCount, trades, positions }: {
  symbol: string; hunterCount: number; triggeredCount: number;
  trades: Trade[]; positions: Position[];
}) {
  const { quotes, indicators, isExchangeOpen } = useMarketData();
  const quote = quotes[symbol];
  const ind   = indicators[symbol];

  const price    = quote?.last ?? null;
  const change   = quote?.change ?? 0;
  const priceUp  = change >= 0;
  const vwapPos  = ind && price ? price > ind.vwap : null;
  const rsi      = ind?.rsi14 ?? null;
  const trend    = ind?.trend ?? null;
  const atrMom   = ind?.atrMomentum ?? null;
  const rsiColor = rsi === null ? 'text-gray-400' : rsi > 70 ? 'text-red-400' : rsi < 30 ? 'text-green-400' : 'text-gray-200';

  // ── Today's symbol-level stats (all hunters combined) ──────────────────────
  const today       = new Date().toDateString();
  const todayTrades = trades.filter(t => t.symbol === symbol && new Date(t.exitTime).toDateString() === today);
  const openCount   = positions.filter(p => p.symbol === symbol).length;
  const wins        = todayTrades.filter(t => deriveTradePnL(t) > 0).length;
  const losses      = todayTrades.length - wins;
  const totalPnL    = todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0);
  const avgHoldMins = todayTrades.length > 0 ? todayTrades.reduce((s, t) => s + t.durationMins, 0) / todayTrades.length : 0;
  const winPct      = todayTrades.length > 0 ? (wins / todayTrades.length) * 100 : 0;
  const hasActivity = openCount > 0 || todayTrades.length > 0;
  const fmtHold     = (m: number) => m === 0 ? '—' : m < 60 ? `${Math.round(m)}m` : `${Math.floor(m / 60)}h ${Math.round(m % 60)}m`;

  return (
    <div className="w-full bg-gray-900 rounded-xl shadow-lg overflow-hidden">
      {/* Row 1 — existing intel */}
      <div className="px-5 py-4 flex items-center gap-5 flex-wrap">
      {/* Symbol + price */}
      <div className="flex items-baseline gap-3">
        <span className="text-white font-black text-lg font-mono tracking-tight">{symbol}</span>
        {price !== null ? (
          <>
            <span className={`font-mono font-bold text-base ${priceUp ? 'text-green-400' : 'text-red-400'}`}>
              {formatPrice(price, symbol)}
            </span>
            <span className={`text-sm font-semibold ${priceUp ? 'text-green-500' : 'text-red-400'}`}>
              {priceUp ? '+' : ''}{change.toFixed(2)}
            </span>
          </>
        ) : (
          <span className="text-gray-500 text-sm">awaiting quote…</span>
        )}
      </div>

      <div className="w-px h-6 bg-gray-700 flex-shrink-0" />

      {/* VWAP */}
      <div className="flex items-center gap-2">
        <span className="text-gray-500 text-[11px] font-bold uppercase tracking-widest">VWAP</span>
        {vwapPos === null ? <span className="text-gray-600 text-xs">—</span> : (
          <span className={`text-sm font-bold ${vwapPos ? 'text-green-400' : 'text-red-400'}`}>
            {vwapPos ? '↑ above' : '↓ below'}
          </span>
        )}
      </div>

      <div className="w-px h-6 bg-gray-700 flex-shrink-0" />

      {/* RSI */}
      <div className="flex items-center gap-2">
        <span className="text-gray-500 text-[11px] font-bold uppercase tracking-widest">RSI</span>
        <span className={`text-sm font-bold font-mono ${rsiColor}`}>
          {rsi !== null ? rsi.toFixed(1) : '—'}
        </span>
      </div>

      <div className="w-px h-6 bg-gray-700 flex-shrink-0" />

      {/* Trend */}
      <div className="flex items-center gap-2">
        <span className="text-gray-500 text-[11px] font-bold uppercase tracking-widest">Trend</span>
        <span className={`flex items-center gap-1 text-sm font-bold ${
          trend === 'BULLISH' ? 'text-green-400' : trend === 'BEARISH' ? 'text-red-400' : 'text-gray-500'
        }`}>
          {trend === 'BULLISH' ? <TrendingUp size={13} /> : trend === 'BEARISH' ? <TrendingDown size={13} /> : <Minus size={13} />}
          {trend ?? '—'}
        </span>
      </div>

      <div className="w-px h-6 bg-gray-700 flex-shrink-0" />

      {/* ATR */}
      <div className="flex items-center gap-2">
        <span className="text-gray-500 text-[11px] font-bold uppercase tracking-widest">ATR</span>
        <span className={`text-sm font-bold ${
          atrMom === 'EXPANDING' ? 'text-green-400' : atrMom === 'CONTRACTING' ? 'text-amber-400' : 'text-gray-500'
        }`}>
          {atrMom === 'EXPANDING' ? '↑ Expanding' : atrMom === 'CONTRACTING' ? '↓ Contracting' : atrMom ? '→ Stable' : '—'}
        </span>
      </div>

      {/* Regime badge */}
      {ind && price !== null && (() => {
        const score  = computeRegimeScore(ind, price);
        const regime = scoreToRegime(score);
        const chip   = REGIME_CHIP[regime] ?? REGIME_CHIP['NEUTRAL'];
        return (
          <>
            <div className="w-px h-6 bg-gray-700 flex-shrink-0" />
            <div className="flex items-center gap-1.5">
              <span className="text-gray-500 text-[11px] font-bold uppercase tracking-widest">Regime</span>
              <span className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${chip.bg} ${chip.text} ${chip.border}`}>
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${chip.dot}`} />
                {regime}
              </span>
            </div>
          </>
        );
      })()}

      {/* Right side badges */}
      <div className="ml-auto flex items-center gap-3 flex-shrink-0">
        {!isExchangeOpen && (
          <span className="flex items-center gap-1.5 px-3 py-1 bg-red-600 text-white text-xs font-bold rounded-full shadow-lg">
            🔒 MARKET CLOSED
          </span>
        )}
        {isExchangeOpen && triggeredCount > 0 && (
          <span className="flex items-center gap-1.5 px-3 py-1 bg-amber-500 text-white text-xs font-bold rounded-full animate-pulse shadow-lg">
            <Zap size={11} /> {triggeredCount} NEAR TRIGGER
          </span>
        )}
        <span className="text-gray-500 text-xs font-medium">
          {hunterCount} hunter{hunterCount !== 1 ? 's' : ''}
        </span>
      </div>
      </div>{/* end Row 1 */}

      {/* Row 2 — Today's symbol stats (all hunters combined) */}
      {hasActivity && (
        <div className="border-t border-gray-700/60 bg-gray-800/50 px-5 py-2.5 flex items-center">
          <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest mr-5 flex-shrink-0">Today</span>
          <div className="flex items-center divide-x divide-gray-700">
            <div className="flex items-center gap-2 pr-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">Open</span>
              <span className={`text-sm font-bold font-mono ${openCount > 0 ? 'text-emerald-400' : 'text-gray-500'}`}>{openCount}</span>
            </div>
            <div className="flex items-center gap-2 px-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">Wins</span>
              <span className={`text-sm font-bold font-mono ${wins > 0 ? 'text-emerald-400' : 'text-gray-500'}`}>{wins}</span>
            </div>
            <div className="flex items-center gap-2 px-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">Win%</span>
              <span className={`text-sm font-bold font-mono ${
                winPct >= 60 ? 'text-emerald-400' : winPct >= 40 ? 'text-amber-400' : todayTrades.length > 0 ? 'text-red-400' : 'text-gray-500'
              }`}>{todayTrades.length > 0 ? `${Math.round(winPct)}%` : '—'}</span>
            </div>
            <div className="flex items-center gap-2 px-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">Loss</span>
              <span className={`text-sm font-bold font-mono ${losses > 0 ? 'text-red-400' : 'text-gray-500'}`}>{losses}</span>
            </div>
            <div className="flex items-center gap-2 px-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">P&amp;L</span>
              <span className={`text-sm font-bold font-mono ${totalPnL >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {todayTrades.length > 0 ? `${totalPnL >= 0 ? '+' : ''}$${Math.abs(totalPnL).toFixed(0)}` : '—'}
              </span>
            </div>
            <div className="flex items-center gap-2 pl-5">
              <span className="text-gray-500 text-[10px] font-semibold uppercase tracking-wide">Hold</span>
              <span className="text-sm font-bold font-mono text-gray-300">{fmtHold(avgHoldMins)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Pending Execution Card ───────────────────────────────────────────────────

function PendingExecutionCard({
  pend, onExecute, onDismiss,
}: {
  pend: PendingExecution;
  onExecute: () => void;
  onDismiss: () => void;
}) {
  const [secsLeft, setSecsLeft] = useState(Math.max(0, Math.round((pend.expiresAt - Date.now()) / 1000)));

  useEffect(() => {
    const t = setInterval(() => {
      const s = Math.max(0, Math.round((pend.expiresAt - Date.now()) / 1000));
      setSecsLeft(s);
    }, 500);
    return () => clearInterval(t);
  }, [pend.expiresAt]);

  const pct     = (secsLeft / 180) * 100;
  const urgent  = secsLeft < 60;
  const minsStr = `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, '0')}`;

  return (
    <div className={`flex items-center gap-4 px-4 py-3 rounded-xl border-2 shadow-md ${
      urgent ? 'bg-red-50 border-red-400' : 'bg-amber-50 border-amber-400'
    }`}>
      {/* Countdown ring */}
      <div className="relative flex-shrink-0 w-12 h-12">
        <svg viewBox="0 0 44 44" className="w-12 h-12 -rotate-90">
          <circle cx="22" cy="22" r="18" fill="none" stroke="#e5e7eb" strokeWidth="4" />
          <circle
            cx="22" cy="22" r="18" fill="none"
            stroke={urgent ? '#ef4444' : '#f59e0b'} strokeWidth="4"
            strokeDasharray={`${(pct / 100) * 113.1} 113.1`}
            strokeLinecap="round"
          />
        </svg>
        <span className={`absolute inset-0 flex items-center justify-center text-xs font-bold ${urgent ? 'text-red-600' : 'text-amber-700'}`}>
          {minsStr}
        </span>
      </div>

      {/* Trade info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-gray-900 text-sm">{pend.hunterName}</span>
          <span className={`px-2 py-0.5 text-xs font-bold rounded ${pend.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
            {pend.direction === 'LONG' ? '▲ LONG' : '▼ SHORT'}
          </span>
          <span className="text-xs font-mono font-semibold text-blue-700">{pend.symbol}</span>
        </div>
        <div className="text-xs text-gray-500 mt-0.5">
          Trigger @ <span className="font-mono font-semibold text-gray-800">{pend.triggerPrice}</span>
          {' · '}{pend.contracts} contract{pend.contracts !== 1 ? 's' : ''}
          {' · '}T1 +{pend.target1Ticks}tks · Stop -{pend.stopTicks}tks
          {' · '}[PAPER]
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <button
          onClick={onExecute}
          className={`px-4 py-2 text-white text-sm font-bold rounded-lg shadow-sm transition-all ${
            pend.direction === 'LONG'
              ? 'bg-emerald-500 hover:bg-emerald-600 active:scale-95'
              : 'bg-red-500 hover:bg-red-600 active:scale-95'
          } ${urgent ? 'animate-pulse' : ''}`}
        >
          Execute ▶
        </button>
        <button
          onClick={onDismiss}
          className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg"
          title="Dismiss (record as not executed)"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

// ─── Zone 2: Floating Live Hunter Card ──��────────────────────────────────────

interface LiveHunterCardProps {
  hunter: HunterSetup;
  onTogglePause: (h: HunterSetup) => void;
  onEdit: (h: HunterSetup) => void;
  toggling: boolean;
}

function LiveHunterCard({ hunter, onTogglePause, onEdit, toggling }: LiveHunterCardProps) {
  const { hunterEvalResults, indicators, quotes, guardrailSettings } = useMarketData();
  const eval_      = hunterEvalResults[hunter.id];
  const ind        = indicators[hunter.symbol];
  const isLong     = hunter.direction === 'LONG';
  const isPaused   = hunter.status === 'PAUSED';
  const isTriggered = eval_?.triggered ?? false;
  const condScore  = eval_?.conditionScore ?? 0;
  const passedArr  = eval_?.passedConditions ?? [];
  const conditions = hunter.conditions ?? [];          // guard: old cached hunters may lack this field
  const totalCond  = conditions.length;
  const biasScore  = eval_?.biasScore ?? (ind ? (isLong ? ind.longBias : ind.shortBias) : null);

  // ── Stable display state for conditions ──────────────────────────────────────
  // Prevents per-tick green↔red flashing caused by:
  //   1. State conditions (RSI, VWAP, MACD_HISTOGRAM) oscillating near a threshold
  //      on every price tick — e.g. RSI 53.9↔54.1 with a threshold of 54.
  //   2. Event conditions (MACD_CROSS, EMA_CROSS, ATR_TREND_CHANGE) which are only
  //      `true` on the ONE bar where the cross occurs, then immediately revert to
  //      `false` next tick, making them appear to flash briefly then vanish.
  //
  // Strategy:
  //   State conditions → debounce: display only updates after 2s of stable state
  //   Event conditions → latch:    once `true` fires, stays green for the full
  //                                timeframe duration (5 min for 5m hunter) then
  //                                resets — so the user sees "cross confirmed ✓"
  // ─────────────────────────────────────────────────────────────────────────────
  const STABLE_MS = 2000;
  const TIMEFRAME_MS: Record<string, number> = {
    '1m': 60_000, '5m': 300_000, '10m': 600_000, '15m': 900_000, '1h': 3_600_000,
  };
  const latchDurationMs = TIMEFRAME_MS[hunter.timeframe] ?? 300_000;

  // These condition types fire on a single bar and must be latched to stay visible
  const EVENT_COND_TYPES = new Set([
    'MACD_CROSS', 'EMA_CROSS_912', 'EMA_CROSS_921', 'EMA_CROSS_2050',
    'ATR_TREND_CHANGE', 'VWAP_CROSS',
  ]);

  // Per-condition metadata: debounce timer + latch timestamp (ms)
  const condMeta = useRef<{ timer: ReturnType<typeof setTimeout> | null; latchAt: number }[]>([]);
  const displayPassedRef = useRef<(boolean | null)[]>(
    passedArr.length > 0 ? [...passedArr] : conditions.map(() => null)
  );
  const [displayPassed, setDisplayPassed] = useState<(boolean | null)[]>(
    () => passedArr.length > 0 ? [...passedArr] : conditions.map(() => null)
  );
  // Tracks the last raw values so we only act when the value actually changed
  const prevRawRef = useRef<(boolean | null)[]>([]);

  // Stable string key — the effect only fires when actual boolean values change,
  // not on every render that produces a new array reference.
  const passedKey = passedArr.join(',') + '|' + conditions.length;

  useEffect(() => {
    const now = Date.now();
    // Ensure meta array keeps up with condition count
    while (condMeta.current.length < conditions.length) {
      condMeta.current.push({ timer: null, latchAt: 0 });
    }

    let anyImmediate = false;
    const nextDisplay = [...displayPassedRef.current];

    passedArr.forEach((rawPassed, i) => {
      const cond    = conditions[i];
      if (!cond) return;
      const meta    = condMeta.current[i];
      const prevRaw = prevRawRef.current[i];
      const isEvent = EVENT_COND_TYPES.has(cond.type);

      if (isEvent) {
        // ── EVENT/CROSS latch ────────────────────────────────────────────────
        if (rawPassed === true) {
          meta.latchAt = now;                   // record when cross fired
          if (nextDisplay[i] !== true) { nextDisplay[i] = true; anyImmediate = true; }
        } else {
          // Un-latch only after the full timeframe has elapsed since the cross fired
          if ((now - (meta.latchAt || 0)) >= latchDurationMs && nextDisplay[i] !== false) {
            nextDisplay[i] = false; anyImmediate = true;
          }
          // else: still within latch window → keep showing green
        }
      } else {
        // ── STATE debounce ───────────────────────────────────────────────────
        if (rawPassed !== prevRaw) {
          if (rawPassed !== nextDisplay[i]) {
            // Value changed AND differs from display → start debounce timer
            if (meta.timer) clearTimeout(meta.timer);
            const capVal = rawPassed;
            const capIdx = i;
            meta.timer = setTimeout(() => {
              meta.timer = null;
              const upd = [...displayPassedRef.current];
              upd[capIdx] = capVal;
              displayPassedRef.current = upd;
              setDisplayPassed([...upd]);
            }, STABLE_MS);
          } else {
            // Oscillated back to match display — cancel timer (no net change needed)
            if (meta.timer) { clearTimeout(meta.timer); meta.timer = null; }
          }
        }
      }
    });

    if (anyImmediate) {
      displayPassedRef.current = nextDisplay;
      setDisplayPassed([...nextDisplay]);
    }
    prevRawRef.current = [...passedArr];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passedKey]);

  // Clean up debounce timers on unmount
  useEffect(() => {
    return () => { condMeta.current.forEach(m => { if (m.timer) clearTimeout(m.timer); }); };
  }, []);

  // Use displayPassed (stabilized) for all visual rendering
  const passedNum = displayPassed.filter(Boolean).length;

  // Regime mismatch / tailwind detection
  const price = quotes[hunter.symbol]?.last ?? 0;
  const regimeScore   = ind && price ? computeRegimeScore(ind, price) : 0;
  const regime        = scoreToRegime(regimeScore);
  const regimeBearish = regimeScore <= -0.5;
  const regimeBullish = regimeScore >= 0.5;
  const regimeMismatch = (isLong && regimeBearish) || (!isLong && regimeBullish);
  const regimeTailwind = !regimeMismatch && Math.abs(regimeScore) >= 0.5 && hunter.status === 'WATCHING';
  const regimeGuardOn  = guardrailSettings.regimeGuardrailEnabled ?? true;
  const isHardBlock    = regimeMismatch && regimeGuardOn && hunter.status === 'WATCHING';

  const STATUS_STYLE: Record<string, { bg: string; text: string; dot: string }> = {
    WATCHING:  { bg: 'bg-blue-50',  text: 'text-blue-600',  dot: 'bg-blue-400 animate-pulse' },
    TRIGGERED: { bg: 'bg-amber-50', text: 'text-amber-600', dot: 'bg-amber-500 animate-pulse' },
    LIVE:      { bg: 'bg-green-50', text: 'text-green-600', dot: 'bg-green-500' },
    COMPLETED: { bg: 'bg-gray-100', text: 'text-gray-500',  dot: 'bg-gray-400' },
    PAUSED:    { bg: 'bg-gray-50',  text: 'text-gray-400',  dot: 'bg-gray-300' },
  };
  const sc = STATUS_STYLE[hunter.status] ?? STATUS_STYLE.WATCHING;

  const cardBorder = isHardBlock
    ? 'border-red-400 shadow-red-100'
    : regimeTailwind
    ? 'border-emerald-400 shadow-emerald-100'
    : isTriggered && hunter.status === 'WATCHING'
    ? 'border-amber-400 shadow-amber-100'
    : isPaused ? 'border-gray-200 opacity-70'
    : 'border-gray-200';

  return (
    <div className={`bg-white rounded-xl border-2 shadow-md hover:shadow-lg transition-shadow overflow-hidden ${cardBorder}`}>

      {/* ── Header ── */}
      <div className={`px-4 pt-3 pb-2 border-b border-gray-100 ${
        isTriggered && hunter.status === 'WATCHING' ? 'bg-amber-50' : 'bg-gray-50'
      }`}>
        {/* Row 1 — Hunter title on its own line */}
        <div className="flex items-center gap-2 min-w-0 mb-2">
          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${sc.dot}`} />
          <span className="font-bold text-gray-900 text-sm">{hunter.name}</span>
        </div>
        {/* Row 2 — AI badge on left, status + actions on right */}
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {hunter.aiCloserEnabled && (
              <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-violet-100 text-violet-700 rounded text-[10px] font-bold">
                <BrainCircuit size={9} /> AI
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            <span className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${sc.bg} ${sc.text}`}>
              {hunter.status}
            </span>
            {/* Pause / Resume */}
            <button
              onClick={() => onTogglePause(hunter)}
              disabled={toggling || ['COMPLETED', 'LIVE'].includes(hunter.status)}
              title={isPaused ? 'Resume' : 'Pause'}
              className={`p-1 rounded transition-colors disabled:opacity-30 ${
                isPaused ? 'text-green-600 hover:bg-green-50' : 'text-gray-400 hover:text-amber-600 hover:bg-amber-50'
              }`}
            >
              {isPaused ? <Play size={13} /> : <Pause size={13} />}
            </button>
            {/* Edit */}
            <button
              onClick={() => onEdit(hunter)}
              title="Edit hunter"
              className="p-1 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors"
            >
              <Edit2 size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* ── Config row ── */}
      <div className="px-4 pt-3 pb-2 flex items-center gap-2 flex-wrap">
        <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-white ${isLong ? 'bg-green-500' : 'bg-red-500'}`}>
          {isLong ? '▲ LONG' : '▼ SHORT'}
        </span>
        <ScheduleBadge schedule={hunter.schedule} name={hunter.name} />
        <span className="text-[10px] text-gray-400 font-medium">{hunter.timeframe}</span>
        {/* Contract count + lot size — e.g. "1 ct × 500 XRP" so user knows the notional */}
        {(() => {
          const inst = INSTRUMENTS[hunter.symbol];
          const lotSize = inst?.lotSize ?? 1;
          const units = hunter.contracts * lotSize;
          const base = hunter.symbol.split('-')[0];
          const unitStr = units >= 1000 ? `${(units/1000).toFixed(0)}K` : units % 1 === 0 ? String(units) : units < 0.01 ? units.toFixed(4) : units.toFixed(3);
          return (
            <span className="text-[10px] font-semibold text-blue-600 bg-blue-50 border border-blue-100 rounded px-1.5 py-0.5"
              title={`${hunter.contracts} contract × ${lotSize} ${base}/lot = ${units} ${base} notional`}>
              {hunter.contracts}ct = {unitStr} {base}
            </span>
          );
        })()}
        <span className="text-[10px] text-gray-400 border border-gray-200 rounded px-1">{hunter.entryType}</span>
        {biasScore !== null && (
          <span className={`ml-auto text-[10px] font-bold font-mono ${
            biasScore >= 7 ? 'text-green-600' : biasScore <= 4 ? 'text-red-500' : 'text-amber-600'
          }`}>
            bias {biasScore.toFixed(1)}/10
          </span>
        )}
      </div>

      {/* ── Live Conditions ── */}
      <div className="px-4 pb-2 space-y-1">
        {conditions.length === 0 ? (
          <div className="text-xs text-gray-400 italic px-1">No conditions — hunter won't auto-trigger</div>
        ) : (
          conditions.map((c, i) => {
            const passed   = displayPassed[i] ?? null;
            const rawPass  = passedArr[i] ?? null;
            const liveStr  = ind ? getCondLiveStr(c, ind, hunter.symbol) : null;
            const isEvent  = ['MACD_CROSS','EMA_CROSS_912','EMA_CROSS_921','EMA_CROSS_2050','ATR_TREND_CHANGE','VWAP_CROSS'].includes(c.type);
            // Show a "latched" badge when an event cross fired but is no longer active
            const isLatched = isEvent && passed === true && rawPass !== true;
            const latchedAt = condMeta.current[i]?.latchAt ?? 0;
            const latchedSecsAgo = latchedAt > 0 ? Math.round((Date.now() - latchedAt) / 1000) : 0;
            return (
              <div key={i} className={`flex items-center gap-1.5 text-xs rounded px-2 py-1 ${
                passed === true  ? 'bg-green-50 border border-green-200' :
                passed === false ? 'bg-red-50 border border-red-200'   :
                'bg-gray-50 border border-gray-100'
              }`}>
                {passed === true  && <CheckCircle2 size={11} className="text-green-500 flex-shrink-0" />}
                {passed === false && <XCircle      size={11} className="text-red-400 flex-shrink-0" />}
                {passed === null  && <Clock        size={11} className="text-gray-300 flex-shrink-0" />}
                <span className="text-gray-400 font-semibold w-6 flex-shrink-0 text-[10px]">{i === 0 ? 'IF' : 'AND'}</span>
                <span className={`text-[11px] flex-1 min-w-0 ${
                  passed === true ? 'text-green-700 font-semibold' : passed === false ? 'text-red-600' : 'text-gray-600'
                }`}>{conditionLabel(c)}</span>
                {/* Live indicator value — always shown from raw data so user sees current RSI etc */}
                {liveStr !== null && (
                  <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded flex-shrink-0 ${
                    passed === true  ? 'text-green-700 bg-green-100' :
                    passed === false ? 'text-red-600 bg-red-100'   :
                    'text-gray-400 bg-gray-100'
                  }`}>
                    {liveStr}
                  </span>
                )}
                {/* Latched badge — event cross fired but is no longer the active bar */}
                {isLatched && (
                  <span className="text-[9px] font-semibold text-emerald-600 bg-emerald-50 border border-emerald-200 rounded px-1 py-0.5 flex-shrink-0"
                    title={`Cross fired ${latchedSecsAgo}s ago — will reset after ${Math.round(latchDurationMs / 60000)} min`}>
                    ⚡{latchedSecsAgo}s
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* ── Conditions progress — one segment per condition ── */}
      {totalCond > 0 && eval_ && (
        <div className="px-4 pb-3">
          <div className="flex items-center justify-between text-[10px] mb-1.5">
            <span className={`font-semibold ${
              passedNum === totalCond ? 'text-amber-600' :
              passedNum > 0          ? 'text-blue-500'  : 'text-red-400'
            }`}>
              {passedNum === totalCond
                ? '⚡ All conditions passing'
                : `${passedNum}/${totalCond} conditions passing`}
            </span>
            {ind && !ind.hasEnoughData && (
              <span className="text-amber-500 text-[9px]">⚠ warming up</span>
            )}
          </div>
          {/* Segmented bar — uses stabilized displayPassed so no flickering */}
          <div className="flex items-center gap-0.5">
            {conditions.map((_, ci) => {
              const p = displayPassed[ci] ?? null;
              return (
                <div
                  key={ci}
                  className={`h-2 flex-1 rounded-sm transition-colors duration-700 ${
                    p === true  ? 'bg-green-400' :
                    p === false ? 'bg-red-400'   : 'bg-gray-200'
                  }`}
                  title={`Condition ${ci + 1}: ${p === true ? 'PASS ✓' : p === false ? 'FAIL ✗' : 'awaiting data'}`}
                />
              );
            })}
          </div>
          {/* Regime Guard — bold blocking banner (guard ON) */}
          {regimeMismatch && regimeGuardOn && hunter.status === 'WATCHING' && (
            <div className="flex items-center gap-1.5 mt-1.5 text-[10px] text-white bg-red-600 rounded px-2 py-1.5 border border-red-700">
              <XCircle size={10} className="shrink-0 text-red-200" />
              <span className="font-black tracking-wide">🛡️ REGIME GUARD BLOCKING</span>
              <span className="text-red-200 font-medium ml-1">
                Market is <strong className="text-white">{regime}</strong> — {isLong ? 'LONG' : 'SHORT'} entry blocked even if conditions pass.
              </span>
            </div>
          )}
          {/* Regime mismatch advisory (guard OFF) */}
          {regimeMismatch && !regimeGuardOn && hunter.status === 'WATCHING' && (
            <div className="flex items-center gap-1.5 mt-1.5 text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
              <AlertTriangle size={9} className="shrink-0" />
              <span className="font-semibold">Counter-trend:</span>
              <span className="ml-1">Market is <strong>{regime}</strong> — {isLong ? 'LONG' : 'SHORT'} entry is against regime (Guard is OFF).</span>
            </div>
          )}
          {/* ⚡ REGIME TAILWIND — aligned hunters show live downward/upward momentum confirmation */}
          {regimeTailwind && ind && (
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 bg-emerald-900/90 border border-emerald-700 rounded px-2 py-1.5">
              <Zap size={10} className="shrink-0 text-emerald-400 animate-pulse" />
              <span className="font-black text-emerald-200 text-[10px] tracking-wide">⚡ REGIME TAILWIND</span>
              <span className="text-emerald-400 text-[10px] font-medium">
                {regime} — momentum fueling this {isLong ? 'LONG' : 'SHORT'}
              </span>
              {/* Live momentum factor chips */}
              <div className="ml-auto flex items-center gap-1 flex-shrink-0">
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  (isLong ? ind.trend === 'BULLISH' : ind.trend === 'BEARISH') ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-400'
                }`}>
                  Trend {ind.trend === 'BULLISH' ? '▲' : ind.trend === 'BEARISH' ? '▼' : '→'}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  (isLong && ind.rsi14 > 55) || (!isLong && ind.rsi14 < 45) ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-300'
                }`}>
                  RSI {ind.rsi14.toFixed(0)}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  (isLong && ind.macdHistogram > 0) || (!isLong && ind.macdHistogram < 0) ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-300'
                }`}>
                  MACD {ind.macdHistogram > 0 ? '+' : '−'}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  (isLong && price > ind.vwap) || (!isLong && price < ind.vwap) ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-300'
                }`}>
                  VWAP {price > ind.vwap ? '↑' : '↓'}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  ind.atrMomentum === 'EXPANDING' ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-300'
                }`}>
                  ATR {ind.atrMomentum === 'EXPANDING' ? '↑Exp' : '→'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Config: Risk params ── */}
      <div className="px-4 pb-3 pt-1 border-t border-gray-100">
        <div className="text-[9px] font-semibold text-gray-400 uppercase tracking-widest mb-1.5">Risk Config</div>
        <div className="grid grid-cols-4 gap-1.5 text-center">
          {[
            { label: 'T1',    value: `+${hunter.target1Ticks}tk`,       bg: 'bg-green-50',  text: 'text-green-700' },
            { label: 'T2',    value: `+${hunter.target2Ticks}tk`,       bg: 'bg-green-50',  text: 'text-green-700' },
            { label: 'Stop',  value: `-${hunter.stopTicks}tk`,          bg: 'bg-red-50',    text: 'text-red-600' },
            { label: 'Trail', value: `${hunter.trailingStopTicks}tk`,   bg: 'bg-blue-50',   text: 'text-blue-700' },
          ].map(({ label, value, bg, text }) => (
            <div key={label} className={`${bg} rounded px-1 py-1.5`}>
              <div className={`text-[9px] font-bold ${text} uppercase`}>{label}</div>
              <div className={`text-[10px] font-mono font-bold ${text}`}>{value}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─���─ Symbol Group ─────────────────────────────────────────────────────────────

function SymbolGroup({ symbol, hunters, onTogglePause, onEdit, togglingIds, trades, positions }: {
  symbol: string;
  hunters: HunterSetup[];
  onTogglePause: (h: HunterSetup) => void;
  onEdit: (h: HunterSetup) => void;
  togglingIds: Set<string>;
  trades: Trade[];
  positions: Position[];
}) {
  const { hunterEvalResults } = useMarketData();
  const triggeredCount = hunters.filter(h => hunterEvalResults[h.id]?.triggered && h.status === 'WATCHING').length;

  return (
    <div className="space-y-4">
      {/* Zone 1: Full-width floating strip */}
      <SymbolIntelStrip
        symbol={symbol}
        hunterCount={hunters.length}
        triggeredCount={triggeredCount}
        trades={trades}
        positions={positions}
      />
      {/* Zone 2: 3-column expanding grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {hunters.map(h => (
          <LiveHunterCard
            key={h.id}
            hunter={h}
            onTogglePause={onTogglePause}
            onEdit={onEdit}
            toggling={togglingIds.has(h.id)}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Performance stats card ───────────────────────────────────────────────────

interface HunterStats {
  hunter: HunterSetup; closed: number; wins: number; losses: number;
  winPct: number; totalPnL: number; avgHoldMins: number; avgPerTrade: number; openCount: number;
}

function computeStats(hunter: HunterSetup, trades: Trade[], positions: Position[], period: TimePeriod): HunterStats {
  const filtered  = trades.filter(t =>
    isInPeriod(t.exitTime, period) &&
    (t.setupUsed === hunter.name || t.setupUsed === hunter.id || t.symbol === hunter.symbol)
  );
  const closed    = filtered.length;
  const wins      = filtered.filter(t => deriveTradePnL(t) > 0).length;
  const totalPnL  = filtered.reduce((s, t) => s + deriveTradePnL(t), 0);
  const avgHoldMins = closed > 0 ? filtered.reduce((s, t) => s + t.durationMins, 0) / closed : 0;
  const openCount = positions.filter(p => p.symbol === hunter.symbol && p.setupUsed === hunter.name).length;
  return { hunter, closed, wins, losses: closed - wins, winPct: closed > 0 ? (wins / closed) * 100 : 0, totalPnL, avgHoldMins, avgPerTrade: closed > 0 ? totalPnL / closed : 0, openCount };
}

function PerfCard({ stats }: { stats: HunterStats }) {
  const { hunter, closed, wins, losses, winPct, totalPnL, avgHoldMins, avgPerTrade, openCount } = stats;
  const pnlPos = totalPnL >= 0;
  const winColor = winPct >= 60 ? 'text-green-600' : winPct >= 40 ? 'text-amber-600' : 'text-red-500';
  const sc: Record<string, { bg: string; text: string }> = {
    WATCHING:  { bg: 'bg-blue-50',  text: 'text-blue-600' },
    TRIGGERED: { bg: 'bg-amber-50', text: 'text-amber-600' },
    LIVE:      { bg: 'bg-green-50', text: 'text-green-600' },
    COMPLETED: { bg: 'bg-gray-100', text: 'text-gray-500' },
    PAUSED:    { bg: 'bg-gray-50',  text: 'text-gray-400' },
  };
  const s = sc[hunter.status] ?? sc.WATCHING;
  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden hover:shadow-md transition-shadow">
      <div className="px-4 pt-4 pb-3 border-b border-gray-100">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-semibold text-gray-900 text-sm truncate">{hunter.name}</div>
            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
              <span className="px-1.5 py-0.5 bg-gray-100 text-gray-500 text-xs font-semibold rounded">PAPER</span>
              <span className="px-1.5 py-0.5 bg-blue-50 text-blue-700 text-xs font-mono font-semibold rounded">{hunter.symbol}</span>
              <span className={`px-1.5 py-0.5 text-xs font-semibold rounded ${s.bg} ${s.text}`}>{hunter.status}</span>
              {hunter.aiCloserEnabled && <span className="px-1.5 py-0.5 bg-violet-50 text-violet-700 text-xs font-semibold rounded">AI</span>}
            </div>
          </div>
          <div className="text-right flex-shrink-0">
            <div className={`text-xl font-bold font-mono ${pnlPos ? 'text-green-600' : 'text-red-500'}`}>{fmt$(totalPnL)}</div>
            <div className="text-xs text-gray-400">Total P&L</div>
          </div>
        </div>
      </div>
      <div className="px-4 py-3">
        <div className="grid grid-cols-4 gap-4">
          <div><div className="text-xs text-gray-400 mb-0.5">Closed</div><div className="text-2xl font-bold text-gray-900">{closed}</div></div>
          <div><div className="text-xs text-gray-400 mb-0.5">Win %</div><div className={`text-2xl font-bold ${winColor}`}>{winPct.toFixed(1)}%</div></div>
          <div><div className="text-xs text-gray-400 mb-0.5">P&L</div><div className={`text-2xl font-bold font-mono ${pnlPos ? 'text-green-600' : 'text-red-500'}`}>{totalPnL.toFixed(2)}</div></div>
          <div><div className="text-xs text-gray-400 mb-0.5">Avg Hold</div><div className="text-2xl font-bold text-gray-900">{fmtDuration(avgHoldMins)}</div></div>
        </div>
        {closed > 0 && (
          <div className="mt-3">
            <div className="flex h-1.5 rounded-full overflow-hidden gap-0.5">
              <div className="bg-green-400 rounded-l-full" style={{ width: `${winPct}%` }} />
              <div className="bg-red-300 rounded-r-full flex-1" />
            </div>
            <div className="flex justify-between text-xs text-gray-400 mt-1">
              <span className="text-green-600 font-semibold">{wins}W</span>
              <span className="text-red-400 font-semibold">{losses}L</span>
            </div>
          </div>
        )}
      </div>
      <div className="px-4 pb-3 pt-0 flex items-center justify-between border-t border-gray-50">
        <span className="text-xs text-gray-400">Open: {openCount} | Avg/Trade: {avgPerTrade >= 0 ? '+' : ''}{avgPerTrade.toFixed(2)}</span>
        <div className="flex items-center gap-2 text-xs">
          <span className={`font-semibold ${hunter.direction === 'LONG' ? 'text-green-600' : 'text-red-500'}`}>
            {hunter.direction === 'LONG' ? '▲' : '▼'} {hunter.direction}
          </span>
          <span className="text-gray-400">{hunter.contracts}ct · {hunter.timeframe}</span>
        </div>
      </div>
    </div>
  );
}

// ─── Signal Tape ──────────────────────────────────────────────────────────────

const TAPE_CFG: Record<TapeEventType, { label: string; color: string; bg: string; border: string; dot: string }> = {
  HUNTER_TRIGGERED:     { label: 'Triggered',  color: 'text-green-700',  bg: 'bg-green-50',   border: 'border-green-200',  dot: 'bg-green-500' },
  ENTRY_ALLOWED:        { label: 'Entry ✓',     color: 'text-blue-700',   bg: 'bg-blue-50',    border: 'border-blue-200',   dot: 'bg-blue-500' },
  ENTRY_BLOCKED:        { label: 'BLOCKED',     color: 'text-red-700',    bg: 'bg-red-50',     border: 'border-red-200',    dot: 'bg-red-500' },
  POSITION_OPENED:      { label: 'Opened',      color: 'text-green-700',  bg: 'bg-green-50',   border: 'border-green-200',  dot: 'bg-green-600' },
  POSITION_CLOSED:      { label: 'Closed',      color: 'text-gray-700',   bg: 'bg-gray-50',    border: 'border-gray-200',   dot: 'bg-gray-400' },
  AI_SIGNAL:            { label: 'AI Signal',   color: 'text-violet-700', bg: 'bg-violet-50',  border: 'border-violet-200', dot: 'bg-violet-500' },
  GUARDRAIL_AUTO_PAUSE: { label: 'Auto-Paused', color: 'text-amber-700',  bg: 'bg-amber-50',   border: 'border-amber-200',  dot: 'bg-amber-500' },
  HUNTER_RESET:         { label: 'Reset',       color: 'text-blue-700',   bg: 'bg-blue-50',    border: 'border-blue-200',   dot: 'bg-blue-400' },
  COOLDOWN_ACTIVE:      { label: 'Cooldown',    color: 'text-amber-700',  bg: 'bg-amber-50',   border: 'border-amber-200',  dot: 'bg-amber-400' },
  SESSION_INFO:         { label: 'Session',     color: 'text-gray-500',   bg: 'bg-gray-50',    border: 'border-gray-100',   dot: 'bg-gray-300' },
  EXECUTION_RECOMMENDED:{ label: '⏱️ Pending',  color: 'text-amber-700',  bg: 'bg-amber-50',   border: 'border-amber-300',  dot: 'bg-amber-500' },
  EXECUTION_EXPIRED:    { label: 'Expired',     color: 'text-red-600',    bg: 'bg-red-50',     border: 'border-red-200',    dot: 'bg-red-400' },
  AUTO_EXECUTED:        { label: '⚡ Auto-Ex',  color: 'text-emerald-700',bg: 'bg-emerald-50', border: 'border-emerald-300',dot: 'bg-emerald-500' },
  KILL_SWITCH_BLOCKED:  { label: '🔴 KS Block', color: 'text-red-700',    bg: 'bg-red-50',     border: 'border-red-300',    dot: 'bg-red-600' },
};

const TAPE_FILTERS: { key: TapeFilter; label: string }[] = [
  { key: 'ALL', label: 'All' }, { key: 'ENTRIES', label: '✅ Entries' },
  { key: 'BLOCKS', label: '🚫 Blocked' }, { key: 'AI', label: '🤖 AI' }, { key: 'EXITS', label: '📤 Exits' },
];

function filterTape(events: TapeEvent[], f: TapeFilter) {
  if (f === 'ALL')     return events;
  if (f === 'ENTRIES') return events.filter(e => ['ENTRY_ALLOWED','POSITION_OPENED','HUNTER_TRIGGERED','AUTO_EXECUTED','EXECUTION_RECOMMENDED'].includes(e.type));
  if (f === 'BLOCKS')  return events.filter(e => ['ENTRY_BLOCKED','GUARDRAIL_AUTO_PAUSE','COOLDOWN_ACTIVE','KILL_SWITCH_BLOCKED','EXECUTION_EXPIRED'].includes(e.type));
  if (f === 'AI')      return events.filter(e => e.type === 'AI_SIGNAL');
  if (f === 'EXITS')   return events.filter(e => e.type === 'POSITION_CLOSED');
  return events;
}

function TapeRow({ event }: { event: TapeEvent }) {
  const cfg = TAPE_CFG[event.type] ?? TAPE_CFG.SESSION_INFO;
  const timeStr = new Date(event.timestamp).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return (
    <div className="flex items-start gap-3 px-4 py-2.5 border-b border-gray-50 hover:bg-gray-50/60 transition-colors">
      <div className="flex items-center gap-2 flex-shrink-0 mt-0.5">
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${cfg.dot}`} />
        <span className="text-xs text-gray-400 font-mono w-20">{timeStr}</span>
      </div>
      <span className={`px-1.5 py-0.5 rounded text-xs font-bold flex-shrink-0 ${cfg.bg} ${cfg.color} ${cfg.border} border`}>{cfg.label}</span>
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <span className="font-mono font-semibold text-blue-700 text-xs">{event.symbol}</span>
        {event.direction && (
          <span className={`text-xs font-bold ${event.direction === 'LONG' ? 'text-green-600' : 'text-red-500'}`}>
            {event.direction === 'LONG' ? '▲' : '▼'}
          </span>
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-xs text-gray-700 leading-relaxed">{event.details}</div>
        {event.guardrailViolations?.map((v, i) => (
          <div key={i} className="text-xs text-red-600 flex items-center gap-1 mt-0.5"><span className="text-red-400">›</span>{v}</div>
        ))}
      </div>
      {event.pnl != null && (
        <span className={`text-xs font-mono font-bold flex-shrink-0 ${event.pnl >= 0 ? 'text-green-600' : 'text-red-500'}`}>
          {event.pnl >= 0 ? '+' : ''}{event.pnl.toFixed(2)}
        </span>
      )}
      {event.confidence != null && <span className="text-xs text-gray-400 flex-shrink-0">{event.confidence}%</span>}
      {event.hunterName && <span className="text-xs text-gray-400 flex-shrink-0 max-w-28 truncate" title={event.hunterName}>{event.hunterName}</span>}
    </div>
  );
}

// ─── Edit Modal ───────────────────────────────────────────────────────────────

const BLANK: Omit<HunterSetup, 'id' | 'createdAt' | 'completedPnL'> = {
  name: '', symbol: '/MES', direction: 'LONG', timeframe: '5m',
  conditions: [], entryType: 'MARKET',
  target1Ticks: 8, target2Ticks: 16, stopTicks: 6, trailingStopTicks: 4,
  contracts: 1, status: 'WATCHING', schedule: 'RTH_ONLY', aiCloserEnabled: true,
  autoExecute: true, executionMode: 'PAPER_INTERNAL',
};

function EditModal({ hunter, onClose, onSaved }: {
  hunter: HunterSetup; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState<typeof BLANK>({ ...hunter });
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!form.name || !form.symbol) return;
    setSaving(true);
    try {
      await api.updateHunter(hunter.id, form);
      onSaved();
      onClose();
    } catch (err: any) {
      console.error('Save hunter error:', err);
    } finally { setSaving(false); }
  };

  const addCondition = () => setForm(f => ({ ...f, conditions: [...f.conditions, { type: 'PRICE_VS_VWAP' as any, operator: 'ABOVE' }] }));
  const removeCondition = (i: number) => setForm(f => ({ ...f, conditions: f.conditions.filter((_, idx) => idx !== i) }));

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h2 className="font-bold text-gray-900">Edit Hunter — {hunter.name}</h2>
          <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-md hover:bg-gray-100">
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <FormRow label="Setup Name">
            <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400" />
          </FormRow>

          <div className="grid grid-cols-3 gap-3">
            <FormRow label="Instrument">
              <select value={form.symbol} onChange={e => setForm(f => ({ ...f, symbol: e.target.value }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                {INSTRUMENT_LIST.map(i => <option key={i.symbol} value={i.symbol}>{i.symbol}</option>)}
              </select>
            </FormRow>
            <FormRow label="Direction">
              <select value={form.direction} onChange={e => setForm(f => ({ ...f, direction: e.target.value as any }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                <option value="LONG">LONG ▲</option>
                <option value="SHORT">SHORT ▼</option>
              </select>
            </FormRow>
            <FormRow label="Timeframe">
              <select value={form.timeframe} onChange={e => setForm(f => ({ ...f, timeframe: e.target.value as any }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                <option value="1m">1m</option>
                <option value="5m">5m ★</option>
                <option value="10m">10m ★</option>
                <option value="15m">15m ★</option>
                <option value="1h">1h</option>
              </select>
            </FormRow>
          </div>

          {/* Conditions */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-semibold text-gray-700">Entry Conditions</label>
              <button onClick={addCondition} className="text-xs text-blue-600 hover:text-blue-800 font-medium flex items-center gap-1">
                <Plus size={12} /> Add
              </button>
            </div>
            {form.conditions.map((c, i) => {
              const opGroups: Record<string, {value:string;label:string}[]> = {
                EMA_CROSS_912:    [{value:'CROSSES_ABOVE',label:'✕ ABOVE ↑'},{value:'CROSSES_BELOW',label:'✕ BELOW ↓'},{value:'ABOVE',label:'Is ABOVE'},{value:'BELOW',label:'Is BELOW'}],
                EMA_CROSS_921:    [{value:'CROSSES_ABOVE',label:'✕ ABOVE ↑'},{value:'CROSSES_BELOW',label:'✕ BELOW ↓'},{value:'ABOVE',label:'Is ABOVE'},{value:'BELOW',label:'Is BELOW'}],
                EMA_CROSS_2050:   [{value:'CROSSES_ABOVE',label:'✕ ABOVE ↑'},{value:'CROSSES_BELOW',label:'✕ BELOW ↓'},{value:'ABOVE',label:'Is ABOVE'},{value:'BELOW',label:'Is BELOW'}],
                MACD_CROSS:       [{value:'CROSSES_ABOVE',label:'✕ ABOVE ↑'},{value:'CROSSES_BELOW',label:'✕ BELOW ↓'},{value:'POSITIVE',label:'Positive'},{value:'NEGATIVE',label:'Negative'}],
                VWAP_CROSS:       [{value:'CROSSES_ABOVE',label:'✕ ABOVE ↑'},{value:'CROSSES_BELOW',label:'✕ BELOW ↓'},{value:'ABOVE',label:'Is ABOVE'},{value:'BELOW',label:'Is BELOW'}],
                ATR_TREND_CHANGE: [{value:'CROSSES_ABOVE',label:'⬆ Turns EXPANDING'},{value:'CROSSES_BELOW',label:'⬇ Turns CONTRACTING'}],
                ATR_TREND:        [{value:'POSITIVE',label:'IS EXPANDING'},{value:'NEGATIVE',label:'IS CONTRACTING'}],
                SUPERTREND:       [{value:'RISING',label:'▲ ATR Rising'},{value:'FALLING',label:'▼ ATR Falling'}],
                SUPERTREND_FLIP:  [{value:'RISING',label:'▲ Flips to RISING (BUY)'},{value:'FALLING',label:'▼ Flips to FALLING (SELL)'}],
                TREND_DIRECTION:  [{value:'POSITIVE',label:'IS BULLISH'},{value:'NEGATIVE',label:'IS BEARISH'}],
                BBANDS_SQUEEZE:   [{value:'POSITIVE',label:'IN SQUEEZE'},{value:'NEGATIVE',label:'BREAKING OUT'}],
              };
              const ops = opGroups[c.type] ?? [
                {value:'ABOVE',label:'Above'},{value:'BELOW',label:'Below'},
                {value:'CROSSES_ABOVE',label:'Crosses Above'},{value:'CROSSES_BELOW',label:'Crosses Below'},
                {value:'POSITIVE',label:'Positive'},{value:'NEGATIVE',label:'Negative'},
                {value:'GREATER_THAN',label:'>'},{value:'LESS_THAN',label:'<'},
              ];
              const validOp = ops.some(o => o.value === c.operator) ? c.operator : ops[0]?.value ?? 'ABOVE';
              return (
                <div key={i} className="mb-2 bg-gray-50 rounded-lg border border-gray-100 p-2 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-blue-600 w-8 shrink-0">{i === 0 ? 'IF' : 'AND'}</span>
                    <select value={c.type} onChange={e => {
                      const newType = e.target.value;
                      const newOps = opGroups[newType] ?? ops;
                      setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, type: newType as any, operator: newOps[0]?.value ?? 'ABOVE' } : cc) }));
                    }} className="flex-1 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white">
                      {['Price vs Level','Momentum','EMA Cross Alerts','ATR Trend','Trend & Context'].map(group => (
                        <optgroup key={group} label={`── ${group} ──`}>
                          {CONDITION_TYPES.filter((ct: any) => ct.group === group).map((ct: any) => (
                            <option key={ct.value} value={ct.value}>{ct.label}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button onClick={() => removeCondition(i)} className="p-1 text-gray-400 hover:text-red-500 shrink-0"><X size={12} /></button>
                  </div>
                  <div className="flex items-center gap-2 pl-10">
                    <select value={validOp} onChange={e => setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, operator: e.target.value } : cc) }))}
                      className="flex-1 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white">
                      {ops.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    {['RSI','ATR','VOLUME_SPIKE'].includes(c.type) && (
                      <input type="number" value={c.value != null && c.value !== 0 ? c.value : ''}
                        onChange={e => { const num = e.target.value === '' ? undefined : Number(e.target.value); setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, value: num } : cc) })); }}
                        className="w-16 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 text-center"
                        placeholder={c.type === 'RSI' ? '50' : '1.5'} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Risk */}
          <div className="grid grid-cols-4 gap-2">
            {[
              { key: 'target1Ticks', label: 'Target 1 (tk)' },
              { key: 'target2Ticks', label: 'Target 2 (tk)' },
              { key: 'stopTicks',    label: 'Stop (tk)' },
              { key: 'trailingStopTicks', label: 'Trail (tk)' },
            ].map(({ key, label }) => (
              <FormRow key={key} label={label}>
                <input type="number" value={(form as any)[key]} onChange={e => setForm(f => ({ ...f, [key]: +e.target.value }))}
                  className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 text-center" />
              </FormRow>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <FormRow label="Contracts">
              <input type="number" value={form.contracts} onChange={e => setForm(f => ({ ...f, contracts: +e.target.value }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 text-center" />
            </FormRow>
            <FormRow label="Entry Type">
              <select value={form.entryType} onChange={e => setForm(f => ({ ...f, entryType: e.target.value as any }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                {['MARKET','LIMIT','STOP_LIMIT'].map(t => <option key={t} value={t}>{t.replace('_','-')}</option>)}
              </select>
            </FormRow>
            <FormRow label="Schedule">
              <select value={form.schedule} onChange={e => setForm(f => ({ ...f, schedule: e.target.value as any }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                {['ALWAYS','RTH_ONLY','ETH_ONLY'].map(s => <option key={s} value={s}>{s.replace('_',' ')}</option>)}
              </select>
            </FormRow>
          </div>

          {/* AI Closer toggle */}
          <div className="flex items-center justify-between bg-violet-50 border border-violet-200 rounded-xl px-4 py-3">
            <div className="flex items-center gap-2">
              <BrainCircuit size={15} className="text-violet-600" />
              <div>
                <div className="text-sm font-semibold text-violet-800">AI Closer</div>
                <div className="text-xs text-violet-500">AI manages exits with market-context signals</div>
              </div>
            </div>
            <button onClick={() => setForm(f => ({ ...f, aiCloserEnabled: !f.aiCloserEnabled }))}
              className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ${form.aiCloserEnabled ? 'bg-violet-600' : 'bg-gray-300'}`}>
              <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.aiCloserEnabled ? 'translate-x-5' : ''}`} />
            </button>
          </div>

          {/* Auto-Execute + Execution Route */}
          <div className={`border-2 rounded-xl px-4 py-3 space-y-3 ${form.autoExecute ? 'bg-emerald-50 border-emerald-300' : 'bg-gray-50 border-gray-200'}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className={`w-4 h-4 ${form.autoExecute ? 'text-emerald-600' : 'text-gray-400'}`} />
                <div>
                  <div className={`text-sm font-semibold ${form.autoExecute ? 'text-emerald-800' : 'text-gray-700'}`}>Auto-Execute on Trigger</div>
                  <div className={`text-xs ${form.autoExecute ? 'text-emerald-600' : 'text-gray-400'}`}>
                    {form.autoExecute
                      ? 'Paper order fires immediately when all conditions pass + guardrails clear'
                      : 'OFF — 3-minute manual execution window opens when triggered'}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setForm(f => ({ ...f, autoExecute: !f.autoExecute }))}
                className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ${form.autoExecute ? 'bg-emerald-500' : 'bg-gray-300'}`}
              >
                <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.autoExecute ? 'translate-x-5' : ''}`} />
              </button>
            </div>
            <div>
              <label className="text-xs font-semibold text-gray-600 mb-1 block">Execution Route</label>
              <select
                value={form.executionMode ?? 'PAPER_INTERNAL'}
                onChange={e => setForm(f => ({ ...f, executionMode: e.target.value as any }))}
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white"
              >
                <option value="PAPER_INTERNAL">PAPER_INTERNAL — Supabase simulator (instant fill, paper only)</option>
                <option value="COINBASE_PAPER">COINBASE_PAPER — Coinbase sandbox account (routes live test orders)</option>
                <option value="COINBASE_LIVE">COINBASE_LIVE — Coinbase production (real money — use with caution!)</option>
              </select>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-3 px-5 py-4 border-t border-gray-100">
          <button onClick={onClose} className="px-4 py-2 border border-gray-200 text-gray-600 rounded-lg text-sm font-medium hover:bg-gray-50">Cancel</button>
          <button onClick={save} disabled={saving}
            className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-60">
            {saving ? 'Saving��' : 'Save Hunter'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Open Positions Panel ─────────────────────────────────────────────────────

interface OpenPositionsPanelProps {
  positions: Position[];
  quotes: Record<string, { last: number }>;
  closingId: string | null;
  onClose: (id: string) => void;
}

function OpenPositionsPanel({ positions, quotes, closingId, onClose }: OpenPositionsPanelProps) {
  if (positions.length === 0) return null;

  // Compute aggregate unrealized P&L across all open positions
  const totalUnrealized = positions.reduce((sum, pos) => {
    const inst      = INSTRUMENTS[pos.symbol];
    const currentPx = quotes[pos.symbol]?.last ?? pos.entryPrice;
    const diff      = pos.direction === 'LONG' ? currentPx - pos.entryPrice : pos.entryPrice - currentPx;
    const ticks     = inst ? diff / inst.tickSize : 0;
    const pnl       = inst ? ticks * inst.tickValue * pos.quantity : 0;
    return sum + pnl;
  }, 0);

  const isPositive = totalUnrealized >= 0;

  return (
    <div className="bg-white rounded-xl border-2 border-emerald-200 shadow-md overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 bg-emerald-50/60 border-b border-emerald-100">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="font-bold text-gray-900 text-sm">Open Positions</span>
          </span>
          <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 text-xs font-bold rounded-full border border-emerald-200">
            {positions.length} active
          </span>
          <span className="text-[10px] text-gray-400">Live P&amp;L updates every 5s</span>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className={`text-base font-bold font-mono leading-tight ${isPositive ? 'text-emerald-600' : 'text-red-500'}`}>
              {isPositive ? '+' : ''}${totalUnrealized.toFixed(2)}
            </div>
            <div className="text-[10px] text-gray-400 leading-tight">Unrealised total</div>
          </div>
        </div>
      </div>

      {/* Horizontal scroll strip */}
      <div className="flex gap-3 px-4 py-3 overflow-x-auto">
        {positions.map(pos => {
          const inst      = INSTRUMENTS[pos.symbol];
          const currentPx = quotes[pos.symbol]?.last ?? pos.entryPrice;
          const diff      = pos.direction === 'LONG' ? currentPx - pos.entryPrice : pos.entryPrice - currentPx;
          const ticks     = inst ? Math.round((diff / inst.tickSize) * 10) / 10 : 0;
          const pnl       = inst ? ticks * inst.tickValue * pos.quantity : 0;
          const stopDistTks = inst ? Math.round(Math.abs(currentPx - pos.stopPrice)   / inst.tickSize) : 0;
          const tgtDistTks  = inst ? Math.round(Math.abs(pos.targetPrice - currentPx) / inst.tickSize) : 0;
          const dur         = Math.max(0, Math.round((Date.now() - new Date(pos.entryTime).getTime()) / 60000));
          const isWin       = pnl >= 0;
          const isAI        = pos.setupUsed?.toLowerCase().includes('ai');

          // Progress bar: how far from stop to target?
          const totalRange = pos.direction === 'LONG'
            ? pos.targetPrice - pos.stopPrice
            : pos.stopPrice   - pos.targetPrice;
          const progress = totalRange > 0
            ? Math.max(0, Math.min(1, (pos.direction === 'LONG'
                ? (currentPx - pos.stopPrice) / totalRange
                : (pos.stopPrice - currentPx) / totalRange)))
            : 0.5;

          return (
            <div
              key={pos.id}
              className={`flex-shrink-0 rounded-xl border-2 px-4 py-3 min-w-[300px] max-w-[340px] flex flex-col gap-2 transition-all ${
                isWin ? 'border-emerald-200 bg-emerald-50/30' : 'border-red-200 bg-red-50/20'
              }`}
            >
              {/* Row 1 — symbol + direction + duration */}
              <div className="flex items-center gap-2">
                <span className={`text-lg font-black leading-none ${pos.direction === 'LONG' ? 'text-emerald-600' : 'text-red-500'}`}>
                  {pos.direction === 'LONG' ? '▲' : '▼'}
                </span>
                <span className="font-bold text-gray-900 text-sm">{pos.symbol}</span>
                <span className="text-[10px] font-mono text-gray-500">{pos.quantity}ct @ {formatPrice(pos.entryPrice, pos.symbol)}</span>
                {isAI && (
                  <span className="flex items-center gap-0.5 text-[9px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded font-semibold ml-auto">
                    <BrainCircuit size={8} /> AI
                  </span>
                )}
                <span className={`text-[10px] text-gray-400 ${isAI ? '' : 'ml-auto'}`}>
                  <Clock size={10} className="inline mr-0.5" />{dur}m
                </span>
              </div>

              {/* Row 2 — stop / target */}
              <div className="flex items-center gap-2 text-[10px] font-mono">
                <span className="text-red-500 font-semibold">
                  SL {formatPrice(pos.stopPrice, pos.symbol)}
                  <span className="text-gray-400 font-normal ml-1">({stopDistTks}tk)</span>
                </span>
                <span className="text-gray-200 mx-1">|</span>
                <span className="text-emerald-600 font-semibold">
                  TP {formatPrice(pos.targetPrice, pos.symbol)}
                  <span className="text-gray-400 font-normal ml-1">({tgtDistTks}tk)</span>
                </span>
              </div>

              {/* Progress bar: Stop ──●── Target */}
              <div className="relative h-1.5 rounded-full bg-gray-100 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-700 ${isWin ? 'bg-emerald-400' : 'bg-red-400'}`}
                  style={{ width: `${progress * 100}%` }}
                />
              </div>

              {/* Row 3 — live P&L + close button */}
              <div className="flex items-center justify-between">
                <div>
                  <div className={`font-mono font-bold text-sm leading-tight ${isWin ? 'text-emerald-700' : 'text-red-600'}`}>
                    {isWin ? '+' : ''}${pnl.toFixed(2)}
                  </div>
                  <div className="text-[10px] font-mono text-gray-400">
                    {ticks >= 0 ? '+' : ''}{ticks.toFixed(1)} ticks
                  </div>
                </div>
                <button
                  onClick={() => onClose(pos.id)}
                  disabled={closingId === pos.id}
                  className="px-3 py-1.5 bg-white hover:bg-red-500 hover:text-white text-gray-600 rounded-lg text-xs font-semibold transition-all disabled:opacity-50 border border-gray-200 hover:border-red-500 flex items-center gap-1 shadow-sm"
                >
                  {closingId === pos.id
                    ? <RefreshCw size={10} className="animate-spin" />
                    : <><X size={10} /> Close</>}
                </button>
              </div>

              {/* Setup name */}
              {pos.setupUsed && (
                <div className="text-[10px] text-gray-400 truncate border-t border-gray-100 pt-1.5" title={pos.setupUsed}>
                  {pos.setupUsed}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Closed Trades Log ───────────────────────────────────────────────────────

function ClosedTradesLog({
  trades, period, setPeriod, totalPnL, overallWinPct,
}: {
  trades: Trade[];
  period: TimePeriod;
  setPeriod: (p: TimePeriod) => void;
  totalPnL: number;
  overallWinPct: number;
}) {
  const [open, setOpen] = useState(true);

  const wins   = trades.filter(t => deriveTradePnL(t) > 0).length;
  const losses = trades.length - wins;

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      {/* Header */}
      <div
        onClick={() => setOpen(o => !o)}
        role="button" tabIndex={0}
        className="w-full flex items-center justify-between px-5 py-4 hover:bg-gray-50 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <Clock size={16} className="text-gray-500" />
          <span className="font-semibold text-gray-900 text-sm">Closed Trades — {PERIOD_LABELS[period]}</span>
          <span className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs font-bold rounded-full">{trades.length}</span>
          {/* Period picker inline */}
          <div className="flex gap-1" onClick={e => e.stopPropagation()}>
            {(Object.entries(PERIOD_LABELS) as [TimePeriod, string][]).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setPeriod(k)}
                className={`px-2.5 py-0.5 rounded text-xs font-semibold transition-colors ${k === period ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              >{l}</button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-sm font-bold font-mono ${totalPnL >= 0 ? 'text-green-600' : 'text-red-500'}`}>
            {totalPnL >= 0 ? '+' : ''}${totalPnL.toFixed(2)}
          </span>
          {open ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
        </div>
      </div>

      {open && (
        <div className="border-t border-gray-100">
          {trades.length === 0 ? (
            <div className="py-10 text-center text-gray-400 text-sm space-y-2">
              <div className="text-3xl">📭</div>
              <p>No closed trades for {PERIOD_LABELS[period]}.</p>
              <p className="text-xs text-gray-300">Trades appear here as positions close.</p>
            </div>
          ) : (
            <>
              {/* Column header */}
              <div className="grid px-4 py-2 bg-gray-50 border-b border-gray-100 text-[10px] font-bold text-gray-400 uppercase tracking-widest"
                style={{ gridTemplateColumns: '1fr 1fr 72px 60px 76px 76px 76px 72px 80px' }}>
                <div>Date/Time Opened</div>
                <div>Date/Time Closed</div>
                <div>Symbol</div>
                <div>Dir</div>
                <div className="text-right">Entry $</div>
                <div className="text-right">Exit $</div>
                <div className="text-right">P&L</div>
                <div className="text-right">Hold</div>
                <div className="text-right">Reason</div>
              </div>

              {/* Trade rows — newest first */}
              <div className="divide-y divide-gray-50 max-h-96 overflow-y-auto">
                {[...trades].reverse().map(t => {
                  const opened  = fmtDateTime(t.entryTime);
                  const closed  = fmtDateTime(t.exitTime);
                  const isWin   = deriveTradePnL(t) >= 0;
                  const exitColor =
                    t.exitReason === 'TARGET_HIT' ? 'text-emerald-600' :
                    t.exitReason === 'STOP_HIT'   ? 'text-red-500' :
                    t.exitReason === 'AI_CLOSER'  ? 'text-violet-600' : 'text-gray-500';
                  const exitLabel =
                    t.exitReason === 'TARGET_HIT' ? '🎯 Target' :
                    t.exitReason === 'STOP_HIT'   ? '⛔ Stop'   :
                    t.exitReason === 'AI_CLOSER'  ? '🤖 AI'    : '✋ Manual';
                  return (
                    <div
                      key={t.id}
                      className={`grid px-4 py-2.5 hover:bg-gray-50/80 transition-colors items-center ${!isWin ? 'bg-red-50/20' : ''}`}
                      style={{ gridTemplateColumns: '1fr 1fr 72px 60px 76px 76px 76px 72px 80px' }}
                    >
                      {/* Opened */}
                      <div className="min-w-0">
                        <div className="text-[10px] text-gray-400 leading-tight">{opened.date}</div>
                        <div className="text-xs font-mono font-semibold text-gray-800 leading-tight">{opened.time}</div>
                        {t.setupUsed && (
                          <div className="text-[10px] text-gray-400 truncate leading-tight" title={t.setupUsed}>{t.setupUsed}</div>
                        )}
                      </div>
                      {/* Closed */}
                      <div className="min-w-0">
                        <div className="text-[10px] text-gray-400 leading-tight">{closed.date}</div>
                        <div className="text-xs font-mono font-semibold text-gray-800 leading-tight">{closed.time}</div>
                      </div>
                      {/* Symbol */}
                      <div className="font-mono text-xs font-bold text-blue-700">{t.symbol}</div>
                      {/* Direction */}
                      <div>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${t.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                          {t.direction === 'LONG' ? '▲' : '▼'}
                        </span>
                      </div>
                      {/* Entry */}
                      <div className="text-right font-mono text-xs text-gray-600">{t.entryPrice.toFixed(2)}</div>
                      {/* Exit */}
                      <div className="text-right font-mono text-xs text-gray-600">{t.exitPrice.toFixed(2)}</div>
                      {/* P&L */}
                      <div className={`text-right font-mono text-xs font-bold ${isWin ? 'text-emerald-600' : 'text-red-500'}`}>
                        {isWin ? '+$' : '-$'}{Math.abs(deriveTradePnL(t)).toFixed(2)}
                      </div>
                      {/* Hold */}
                      <div className="text-right text-xs text-gray-500">{fmtDuration(t.durationMins)}</div>
                      {/* Reason */}
                      <div className={`text-right text-xs font-semibold ${exitColor}`}>{exitLabel}</div>
                    </div>
                  );
                })}
              </div>

              {/* Footer */}
              <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
                <span className="flex items-center gap-3">
                  <span className="text-emerald-600 font-semibold">{wins} W</span>
                  <span className="text-red-500 font-semibold">{losses} L</span>
                  <span>Win rate: <span className={`font-bold ${overallWinPct >= 50 ? 'text-emerald-600' : 'text-red-500'}`}>{overallWinPct.toFixed(1)}%</span></span>
                </span>
                <span className={`font-bold font-mono ${totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                  Net P&L: {totalPnL >= 0 ? '+' : ''}${totalPnL.toFixed(2)}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function HunterDashboard() {
  const {
    hunters, reloadHunters, hunterEvalResults,
    isLive, isRTHNow, isExchangeOpen, lastUpdateTime, isPolling,
    masterKillSwitch, setMasterKillSwitch,
    pendingExecutions, executeHunterPending, dismissHunterPending,
    quotes, guardrailSettings,
  } = useMarketData();

  const [trades, setTrades]           = useState<Trade[]>([]);
  const [positions, setPositions]     = useState<Position[]>([]);
  const [tapeEvents, setTapeEvents]   = useState<TapeEvent[]>([]);
  const [loading, setLoading]         = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [period, setPeriod]           = useState<TimePeriod>('today');
  const [refreshInterval, setRefreshInterval] = useState<RefreshInterval>(1);
  const [runnerOn, setRunnerOn]       = useState(true);
  const [tapeFilter, setTapeFilter]   = useState<TapeFilter>('ALL');
  const [tapeLoading, setTapeLoading] = useState(false);
  const [perfOpen, setPerfOpen]       = useState(false);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  const [editingHunter, setEditingHunter] = useState<HunterSetup | null>(null);
  const [closingId, setClosingId]     = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [trd, pos] = await Promise.all([api.getTrades(), api.getPositions()]);
      setTrades(trd); setPositions(pos); setLastRefresh(new Date());
    } catch (err) { console.error('Dashboard load error:', err); }
    setLoading(false);
  }, []);

  const loadTape = useCallback(async () => {
    setTapeLoading(true);
    try { setTapeEvents(await api.getTapeEvents(200)); }
    catch (err) { console.error('Tape load error:', err); }
    setTapeLoading(false);
  }, []);

  const clearTape = useCallback(async () => {
    try { await api.clearTapeEvents(); setTapeEvents([]); }
    catch (err) { console.error('Clear tape error:', err); }
  }, []);

  useEffect(() => { load(); loadTape(); }, [load, loadTape]);

  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (runnerOn) timerRef.current = setInterval(() => { load(); loadTape(); }, refreshInterval * 60 * 1000);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [runnerOn, refreshInterval, load, loadTape]);

  const togglePause = useCallback(async (h: HunterSetup) => {
    setTogglingIds(prev => new Set(prev).add(h.id));
    try {
      const next: HunterStatus = h.status === 'PAUSED' ? 'WATCHING' : 'PAUSED';
      // Clear pausedAt on any manual toggle so auto-resume timer doesn't interfere
      await api.updateHunter(h.id, { status: next, pausedAt: null, pauseReason: null } as any);
      await reloadHunters();
    } catch (err) { console.error('Toggle pause error:', err); }
    finally { setTogglingIds(prev => { const s = new Set(prev); s.delete(h.id); return s; }); }
  }, [reloadHunters]);

  const handleClosePosition = useCallback(async (id: string) => {
    setClosingId(id);
    try {
      await api.closePosition(id, 'MANUAL');
      await load(); // refresh positions + trades
    } catch (err) { console.error('Close position error:', err); }
    finally { setClosingId(null); }
  }, [load]);

  // ── Derived ───────────────────────────────────────────────────────────────

  const liveHunters    = hunters.filter(h => h.status !== 'COMPLETED');
  const symbolGroups   = [...new Set(liveHunters.map(h => h.symbol))].map(sym => ({
    symbol: sym, hunters: liveHunters.filter(h => h.symbol === sym),
  }));
  const activeHunters  = hunters.filter(h => ['WATCHING','TRIGGERED','LIVE'].includes(h.status));
  const triggeredTotal = activeHunters.filter(h => hunterEvalResults[h.id]?.triggered).length;
  const periodTrades   = trades.filter(t => isInPeriod(t.exitTime, period));
  const totalPnL       = periodTrades.reduce((s, t) => s + deriveTradePnL(t), 0);
  const totalWins      = periodTrades.filter(t => deriveTradePnL(t) > 0).length;
  const overallWinPct  = periodTrades.length > 0 ? (totalWins / periodTrades.length) * 100 : 0;
  const sortedStats    = hunters.map(h => computeStats(h, trades, positions, period))
    .sort((a, b) => b.closed !== a.closed ? b.closed - a.closed : b.totalPnL - a.totalPnL);
  const filteredTape   = filterTape(tapeEvents, tapeFilter);
  const blockedCount   = tapeEvents.filter(e => e.type === 'ENTRY_BLOCKED').length;
  const tapeTriggered  = tapeEvents.filter(e => e.type === 'HUNTER_TRIGGERED').length;
  const aiSignalCount  = tapeEvents.filter(e => e.type === 'AI_SIGNAL').length;

  return (
    <div className="p-6 space-y-5">

      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">🎯 Hunter Dashboard</h1>
          <p className="text-sm text-gray-500">Live trading engine — conditions evaluated every 5s · no extra API calls</p>
        </div>
        <div className="flex items-center gap-2">
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
            !isExchangeOpen ? 'bg-red-50 border-red-300 text-red-700' :
            isLive ? 'bg-green-50 border-green-200 text-green-700' :
            isRTHNow ? 'bg-blue-50 border-blue-200 text-blue-700' :
            'bg-gray-50 border-gray-200 text-gray-500'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${
              !isExchangeOpen ? 'bg-red-500' :
              isLive ? 'bg-green-500 animate-pulse' :
              isRTHNow ? 'bg-blue-400 animate-pulse' : 'bg-gray-400'
            }`} />
            {!isExchangeOpen ? '🔒 Market Closed' : isLive ? '⚡ Live' : isRTHNow ? '5s poll' : 'Pre-Market'}
          </div>
          {lastUpdateTime && (
            <div className="flex items-center gap-1 text-xs text-gray-400">
              <Activity className={`w-3 h-3 ${isPolling ? 'text-blue-400 animate-pulse' : 'text-gray-300'}`} />
              {lastUpdateTime.toLocaleTimeString()}
            </div>
          )}
          <span className="text-xs text-gray-400">perf updated {lastRefresh.toLocaleTimeString()}</span>
          <button onClick={() => { load(); loadTape(); reloadHunters(); }}
            className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {/* ── MASTER KILL SWITCH ── */}
          <button
            onClick={() => setMasterKillSwitch(!masterKillSwitch)}
            title={masterKillSwitch ? 'Kill switch ENGAGED — click to arm for auto-execution' : 'Click to ENGAGE kill switch and halt all auto-execution'}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-sm border-2 transition-all shadow-sm ${
              masterKillSwitch
                ? 'bg-red-600 border-red-700 text-white hover:bg-red-700 animate-pulse'
                : 'bg-green-50 border-green-300 text-green-700 hover:bg-green-100'
            }`}
          >
            {masterKillSwitch
              ? <><ShieldOff className="w-4 h-4" /> KILL SWITCH ON</>
              : <><ShieldCheck className="w-4 h-4" /> ARMED</>
            }
          </button>
        </div>
      </div>

      {/* ── MARKET CLOSED Banner ── */}
      {!isExchangeOpen && (
        <div className="bg-red-50 border-2 border-red-200 rounded-xl px-5 py-4 flex items-center gap-4 shadow-sm">
          <div className="text-3xl flex-shrink-0">🔒</div>
          <div className="flex-1">
            <div className="font-bold text-red-800 text-base">CME Globex is Closed — All Hunting Suspended</div>
            <div className="text-red-600 text-sm mt-0.5">
              No trades will fire — real or paper. Hunters show condition status for pre-market review only.
              CME Globex opens <strong>Sunday 6:00 PM ET</strong> and runs 23 h/day Mon–Fri with a 5–6 PM ET daily maintenance halt.
            </div>
          </div>
          <div className="text-right flex-shrink-0 border-l border-red-200 pl-4">
            <div className="text-xs text-red-400 font-semibold uppercase tracking-wide mb-0.5">Next open</div>
            <div className="text-red-700 font-bold">Sun 6:00 PM ET</div>
          </div>
        </div>
      )}

      {/* ── Regime Banner ── */}
      <DashboardRegimeBanner
        activeHunters={activeHunters}
        positions={positions}
        guardrailSettings={guardrailSettings}
      />

      {/* ── Pending Executions (3-min manual windows) ── */}
      {pendingExecutions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-700">
            <Timer className="w-4 h-4" />
            {pendingExecutions.length} Pending Execution{pendingExecutions.length !== 1 ? 's' : ''} — Act within 3 minutes
          </div>
          {pendingExecutions.map(pend => (
            <PendingExecutionCard
              key={pend.id}
              pend={pend}
              onExecute={() => executeHunterPending(pend.id)}
              onDismiss={() => dismissHunterPending(pend.id)}
            />
          ))}
        </div>
      )}

      {/* ── Summary bar ── */}
      <div className="grid grid-cols-6 gap-3">
        {[
          { label: 'Total Hunters', value: String(hunters.filter(h => h.status !== 'ARCHIVED').length), color: 'gray' },
          { label: 'Active',        value: String(activeHunters.length),       color: 'blue' },
          { label: '🔥 Triggered', value: String(triggeredTotal),             color: triggeredTotal > 0 ? 'amber' : 'gray' },
          { label: 'Open Trades',   value: String(positions.length),           color: positions.length > 0 ? 'emerald' : 'gray' },
          { label: 'Today P&L',     value: `${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(0)}`, color: totalPnL >= 0 ? 'green' : 'red' },
          { label: 'Win Rate',      value: `${overallWinPct.toFixed(0)}%`,    color: overallWinPct >= 50 ? 'green' : overallWinPct > 0 ? 'amber' : 'gray' },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white border border-gray-200 rounded-xl px-4 py-3 text-center shadow-sm">
            <div className={`text-2xl font-bold font-mono ${
              color === 'green'   ? 'text-green-600'   : color === 'red'    ? 'text-red-500'  :
              color === 'amber'   ? 'text-amber-500'   : color === 'blue'   ? 'text-blue-600' :
              color === 'emerald' ? 'text-emerald-600' : 'text-gray-900'
            }`}>{value}</div>
            <div className="text-xs text-gray-400 mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      {/* ── Open Positions Panel ── */}
      <OpenPositionsPanel
        positions={positions}
        quotes={quotes}
        closingId={closingId}
        onClose={handleClosePosition}
      />

      {/* ── Auto-refresh controls ── */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-2 shadow-sm">
          <span className="text-xs text-gray-500 font-medium">Auto-refresh:</span>
          <button onClick={() => setRunnerOn(o => !o)} className={`text-xs font-bold ${runnerOn ? 'text-green-600' : 'text-gray-400'}`}>
            {runnerOn ? <><span className="inline-block w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse mr-1 align-middle" />ON</> : 'OFF'}
          </button>
          <span className="text-gray-300">|</span>
          {([1,3,5] as RefreshInterval[]).map(v => (
            <button key={v} onClick={() => setRefreshInterval(v)}
              className={`px-2 py-0.5 rounded text-xs font-bold transition-colors ${v === refreshInterval ? 'bg-blue-600 text-white' : 'text-gray-500 hover:text-blue-600'}`}>
              {v}m
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-400 ml-auto">
          {liveHunters.length} active · {symbolGroups.length} symbol{symbolGroups.length !== 1 ? 's' : ''}
          {triggeredTotal > 0 && <span className="ml-2 text-amber-600 font-bold animate-pulse">· {triggeredTotal} near trigger 🔥</span>}
        </span>
      </div>

      {/* ── Live Trading Engine ── */}
      {symbolGroups.length === 0 ? (
        <div className="bg-white rounded-xl border-2 border-dashed border-gray-200 py-16 text-center shadow-sm">
          <div className="text-4xl mb-3">🎯</div>
          <p className="text-gray-500 font-medium">No active hunters</p>
          <p className="text-gray-400 text-sm mt-1">Deploy hunters from the Hunters tab to see live conditions here</p>
        </div>
      ) : (
        <div className="space-y-8">
          {symbolGroups.map(({ symbol, hunters: grp }) => (
            <SymbolGroup
              key={symbol}
              symbol={symbol}
              hunters={grp}
              onTogglePause={togglePause}
              onEdit={setEditingHunter}
              togglingIds={togglingIds}
              trades={trades}
              positions={positions}
            />
          ))}
        </div>
      )}

      {/* ── Closed Trades Log ── */}
      <ClosedTradesLog
        trades={periodTrades}
        period={period}
        setPeriod={setPeriod}
        totalPnL={totalPnL}
        overallWinPct={overallWinPct}
      />

      {/* ── Performance (collapsible) ── */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div onClick={() => setPerfOpen(o => !o)} role="button" tabIndex={0}
          className="w-full flex items-center justify-between px-5 py-4 hover:bg-gray-50 transition-colors cursor-pointer">
          <div className="flex items-center gap-3">
            <BarChart2 size={16} className="text-blue-600" />
            <span className="font-semibold text-gray-900 text-sm">Performance — {PERIOD_LABELS[period]}</span>
            <div className="flex gap-1">
              {(Object.entries(PERIOD_LABELS) as [TimePeriod, string][]).map(([k, l]) => (
                <button key={k} onClick={e => { e.stopPropagation(); setPeriod(k); if (!perfOpen) setPerfOpen(true); }}
                  className={`px-2.5 py-0.5 rounded text-xs font-semibold transition-colors ${k === period ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-sm font-bold font-mono ${totalPnL >= 0 ? 'text-green-600' : 'text-red-500'}`}>
              {totalPnL >= 0 ? '+' : ''}${totalPnL.toFixed(2)}
            </span>
            {perfOpen ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
          </div>
        </div>

        {perfOpen && (
          <div className="px-5 pb-5 border-t border-gray-100">
            {hunters.length === 0 ? (
              <div className="py-8 text-center text-gray-400 text-sm">No hunters configured</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-4">
                {sortedStats.map(s => <PerfCard key={s.hunter.id} stats={s} />)}
              </div>
            )}
            {hunters.length > 0 && periodTrades.length === 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-xs text-blue-700 mt-3">
                No closed trades for {PERIOD_LABELS[period]}. Trades appear as hunters trigger and positions close.
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Signal Tape ── */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 bg-gray-50">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-gray-900 text-sm">📜 Signal Tape</span>
            <div className="flex items-center gap-2 text-xs">
              <span className="px-1.5 py-0.5 bg-green-50 text-green-700 rounded font-semibold">{tapeTriggered} triggered</span>
              <span className="px-1.5 py-0.5 bg-red-50 text-red-700 rounded font-semibold">{blockedCount} blocked</span>
              <span className="px-1.5 py-0.5 bg-violet-50 text-violet-700 rounded font-semibold">{aiSignalCount} AI</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={loadTape} className="p-1 text-gray-400 hover:text-blue-600">
              <RefreshCw className={`w-3.5 h-3.5 ${tapeLoading ? 'animate-spin' : ''}`} />
            </button>
            <button onClick={clearTape} className="p-1 text-gray-400 hover:text-red-500" title="Clear">
              <Trash2 size={14} />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-gray-100 bg-gray-50/50">
          <Filter size={12} className="text-gray-400" />
          {TAPE_FILTERS.map(({ key, label }) => (
            <button key={key} onClick={() => setTapeFilter(key)}
              className={`px-2.5 py-0.5 rounded-full text-xs font-semibold transition-colors ${tapeFilter === key ? 'bg-blue-600 text-white' : 'bg-white text-gray-500 border border-gray-200 hover:border-blue-300'}`}>
              {label}
            </button>
          ))}
          <span className="ml-auto text-xs text-gray-400">{filteredTape.length} events</span>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {filteredTape.length === 0 ? (
            <div className="py-12 text-center text-gray-400 text-sm space-y-2">
              <div className="text-3xl">📋</div>
              <p>No tape events yet.</p>
              <p className="text-xs text-gray-300">Decisions will appear here in real time as hunters evaluate.</p>
            </div>
          ) : filteredTape.map(e => <TapeRow key={e.id} event={e} />)}
        </div>
        {tapeEvents.length > 0 && (
          <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-100 text-xs text-gray-500 flex items-center justify-between">
            <span>
              {blockedCount > 0
                ? <span className="text-amber-600 font-semibold">{blockedCount} entries blocked{blockedCount > tapeTriggered * 0.3 ? ' — consider loosening rules' : ' — guardrails working well'}</span>
                : 'All evaluated entries passed guardrails'}
            </span>
            <span>{tapeEvents.length} total · last 200 shown</span>
          </div>
        )}
      </div>

      {/* ── Edit Modal ── */}
      {editingHunter && (
        <EditModal
          hunter={editingHunter}
          onClose={() => setEditingHunter(null)}
          onSaved={reloadHunters}
        />
      )}
    </div>
  );
}