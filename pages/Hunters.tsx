import React, { useState, useEffect, useCallback } from 'react';
import {
  Plus, RefreshCw, Pause, Play, Trash2, Edit2, X,
  BrainCircuit, CheckCircle2, XCircle, Clock, Activity,
  TrendingUp, TrendingDown, Minus, BarChart2, Zap,
  Archive, ArchiveRestore, ChevronDown, ChevronRight,
  AlertTriangle, Repeat2, ShieldOff, Copy,
} from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import { useMarketData } from '../context/MarketDataContext';
import { INSTRUMENT_LIST, INSTRUMENTS, formatPrice, deriveTradePnL } from '../data/instruments';
import type { HunterSetup, HunterStatus, HunterCondition, Trade, Position } from '../types/futures';

import { HunterDeepDive } from '../components/HunterDeepDive';
import { HunterTemplates } from '../components/HunterTemplates';
import { CrossHunterTemplates } from '../components/CrossHunterTemplates';
import { computeRegimeScore, scoreToRegime } from '../lib/regimeUtils';
import type { Regime } from '../lib/regimeUtils';

// ─── Isolated countdown — only this component re-renders every second ─────────
// Keeping it isolated means the 14 hunter cards are NOT re-rendered per second.
function PendingCard({
  pend,
  onExecute,
  onDismiss,
}: {
  pend: { id: string; hunterId: string; hunterName: string; direction: string; symbol: string; contracts: number; triggerPrice: number; expiresAt: number };
  onExecute: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const secsLeft = Math.max(0, Math.round((pend.expiresAt - Date.now()) / 1000));
  const minsStr  = `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, '0')}`;
  const urgent   = secsLeft < 60;
  return (
    <div className={`flex items-center gap-3 px-4 py-3 rounded-xl border-2 ${urgent ? 'bg-red-50 border-red-300' : 'bg-amber-50 border-amber-300'}`}>
      <div className={`text-sm font-mono font-bold ${urgent ? 'text-red-600' : 'text-amber-700'}`}>{minsStr}</div>
      <div className="flex-1 min-w-0">
        <span className="font-semibold text-sm text-gray-900">{pend.hunterName}</span>
        <span className={`ml-2 px-1.5 py-0.5 text-xs font-bold rounded ${pend.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
          {pend.direction === 'LONG' ? '▲ LONG' : '▼ SHORT'}
        </span>
        <span className="ml-2 text-xs text-gray-500 font-mono">{pend.symbol} @ {pend.triggerPrice} · {pend.contracts}ct</span>
      </div>
      <button
        onClick={() => onExecute(pend.id)}
        className={`px-4 py-1.5 text-white text-xs font-bold rounded-lg ${pend.direction === 'LONG' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-red-500 hover:bg-red-600'} ${urgent ? 'animate-pulse' : ''}`}
      >Execute ▶</button>
      <button onClick={() => onDismiss(pend.id)} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100">
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

// Inline execute button inside each hunter card footer — also needs its own tick
function PendingExecButton({
  pend,
  onExecute,
}: {
  pend: { id: string; direction: string; expiresAt: number };
  onExecute: (id: string) => void;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const secsLeft = Math.max(0, Math.round((pend.expiresAt - Date.now()) / 1000));
  const minsStr  = `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, '0')}`;
  return (
    <button
      onClick={() => onExecute(pend.id)}
      className={`flex items-center gap-1.5 px-3 py-1 text-white text-xs font-bold rounded-lg shadow-sm ${
        pend.direction === 'LONG' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-red-500 hover:bg-red-600'
      } animate-pulse`}
    >▶ Execute ({minsStr})</button>
  );
}

const STATUS_CONFIG: Record<HunterStatus, { label: string; bg: string; text: string; dot: string }> = {
  WATCHING:  { label: 'Watching',  bg: 'bg-red-50',    text: 'text-red-600',   dot: 'bg-red-400' },
  TRIGGERED: { label: 'Triggered', bg: 'bg-amber-50',  text: 'text-amber-600', dot: 'bg-amber-400' },
  LIVE:      { label: 'Live',      bg: 'bg-green-50',  text: 'text-green-600', dot: 'bg-green-400' },
  COMPLETED: { label: 'Completed', bg: 'bg-gray-50',   text: 'text-gray-500',  dot: 'bg-gray-400' },
  PAUSED:    { label: 'Paused',    bg: 'bg-gray-50',   text: 'text-gray-400',  dot: 'bg-gray-300' },
  ARCHIVED:  { label: 'Archived',  bg: 'bg-slate-100', text: 'text-slate-500', dot: 'bg-slate-400' },
};

// ─── Condition type catalogue with grouping ───────────────────────────────────
const CONDITION_TYPES = [
  // ── Price vs Level ──────────────────────────────────────────────────────────
  { value: 'PRICE_VS_VWAP',         label: 'Price vs VWAP',            group: 'Price vs Level' },
  { value: 'PRICE_VS_EMA',          label: 'Price vs EMA (9 or 21)',    group: 'Price vs Level' },
  { value: 'PRICE_VS_SMA',          label: 'Price vs SMA (50 or 200)',  group: 'Price vs Level' },
  { value: 'PRICE_VS_SESSION_HIGH', label: 'Price vs Session High',     group: 'Price vs Level' },
  { value: 'PRICE_VS_SESSION_LOW',  label: 'Price vs Session Low',      group: 'Price vs Level' },
  { value: 'PRICE_VS_PREV_HIGH',    label: 'Price vs Prev Day High',    group: 'Price vs Level' },
  { value: 'PRICE_VS_PREV_LOW',     label: 'Price vs Prev Day Low',     group: 'Price vs Level' },
  // ── Momentum ────────────────────────────────────────────────────────────────
  { value: 'RSI',                   label: 'RSI Level / Cross',         group: 'Momentum' },
  { value: 'MACD_HISTOGRAM',        label: 'MACD Histogram (pos/neg)',   group: 'Momentum' },
  { value: 'ATR',                   label: 'ATR Value vs Threshold',     group: 'Momentum' },
  { value: 'VOLUME_SPIKE',          label: 'Volume Spike (×avg)',        group: 'Momentum' },
  // ── ⚡ EMA Cross Alerts ──────────────────────────────────────────────────────
  { value: 'EMA_CROSS_912',         label: '⚡ EMA 9/12 Cross (Scalp)',  group: 'EMA Cross Alerts' },
  { value: 'EMA_CROSS_921',         label: '⚡ EMA 9/21 Cross (Trend)',  group: 'EMA Cross Alerts' },
  { value: 'EMA_CROSS_2050',        label: '⚡ EMA 20/50 Cross (Macro)', group: 'EMA Cross Alerts' },
  { value: 'MACD_CROSS',            label: '⚡ MACD Line Cross Signal',  group: 'EMA Cross Alerts' },
  { value: 'VWAP_CROSS',            label: '⚡ VWAP Cross',             group: 'EMA Cross Alerts' },
  // ── 🔥 ATR Trend (Proactive!) ────────────────────────────────────────────────
  { value: 'ATR_TREND_CHANGE',      label: '🔥 ATR Trend Change ★',      group: 'ATR Trend' },
  { value: 'ATR_TREND',             label: 'ATR Trend State',            group: 'ATR Trend' },
  { value: 'ATR_TREND_DIRECTION',   label: '🎯 ATR Trend Direction (gate)', group: 'ATR Trend' },
  // ── 📈 Supertrend (ATR Trailing Stop — PineScript "ATR Rising / ATR Falling") ──
  { value: 'SUPERTREND',            label: '📈 Supertrend Direction (gate)', group: 'Supertrend' },
  { value: 'SUPERTREND_FLIP',       label: '📈 Supertrend Flip ★',          group: 'Supertrend' },
  // ── Trend & Context ─────────────────────────────────────────────────────────
  { value: 'TREND_DIRECTION',       label: 'Trend Direction (EMA9/21)',  group: 'Trend & Context' },
  { value: 'BBANDS_SQUEEZE',        label: 'Bollinger Band Squeeze',     group: 'Trend & Context' },
];

// Context-sensitive operators for each condition type
function getOperatorsForType(type: string): { value: string; label: string }[] {
  const crossOps = [
    { value: 'CROSSES_ABOVE', label: 'Crosses ABOVE ↑ (bullish)' },
    { value: 'CROSSES_BELOW', label: 'Crosses BELOW ↓ (bearish)' },
    { value: 'ABOVE',         label: 'Is ABOVE (bullish state)' },
    { value: 'BELOW',         label: 'Is BELOW (bearish state)' },
  ];
  switch (type) {
    case 'EMA_CROSS_912':
    case 'EMA_CROSS_921':
    case 'EMA_CROSS_2050':
    case 'MACD_CROSS':
    case 'VWAP_CROSS':
      return crossOps;

    case 'ATR_TREND_CHANGE':
      return [
        { value: 'CROSSES_ABOVE', label: '⬆ Turns EXPANDING (momentum kicks in)' },
        { value: 'CROSSES_BELOW', label: '⬇ Turns CONTRACTING (momentum dying)' },
      ];

    case 'ATR_TREND':
      return [
        { value: 'POSITIVE', label: 'IS EXPANDING (momentum building)' },
        { value: 'NEGATIVE', label: 'IS CONTRACTING (momentum fading)' },
      ];

    case 'ATR_TREND_DIRECTION':
      return [
        { value: 'BULL', label: '● BULL — Trend bullish + ATR confirmed' },
        { value: 'BEAR', label: '● BEAR — Trend bearish + ATR confirmed' },
      ];

    case 'TREND_DIRECTION':
      return [
        { value: 'POSITIVE', label: 'IS BULLISH (EMA9 > EMA21)' },
        { value: 'NEGATIVE', label: 'IS BEARISH (EMA9 < EMA21)' },
      ];

    case 'BBANDS_SQUEEZE':
      return [
        { value: 'POSITIVE', label: 'IN SQUEEZE (low vol compression)' },
        { value: 'NEGATIVE', label: 'BREAKING OUT (squeeze released)' },
      ];

    case 'MACD_HISTOGRAM':
      return [
        { value: 'POSITIVE',      label: 'Positive (bullish)' },
        { value: 'NEGATIVE',      label: 'Negative (bearish)' },
        { value: 'CROSSES_ABOVE', label: 'Crosses Above 0 (bullish flip)' },
        { value: 'CROSSES_BELOW', label: 'Crosses Below 0 (bearish flip)' },
      ];

    case 'RSI':
      return [
        { value: 'ABOVE',         label: 'Above threshold' },
        { value: 'BELOW',         label: 'Below threshold' },
        { value: 'CROSSES_ABOVE', label: 'Crosses Above threshold' },
        { value: 'CROSSES_BELOW', label: 'Crosses Below threshold' },
        { value: 'GREATER_THAN',  label: '> (greater than)' },
        { value: 'LESS_THAN',     label: '< (less than)' },
      ];

    case 'ATR':
      return [
        { value: 'ABOVE',        label: 'Above value' },
        { value: 'BELOW',        label: 'Below value' },
        { value: 'GREATER_THAN', label: '> (greater than)' },
        { value: 'LESS_THAN',    label: '< (less than)' },
      ];

    case 'VOLUME_SPIKE':
      return [
        { value: 'ABOVE',        label: 'Spike multiplier above' },
        { value: 'GREATER_THAN', label: '> (greater than)' },
      ];

    default:
      return [
        { value: 'ABOVE',         label: 'Above' },
        { value: 'BELOW',         label: 'Below' },
        { value: 'CROSSES_ABOVE', label: 'Crosses Above' },
        { value: 'CROSSES_BELOW', label: 'Crosses Below' },
        { value: 'BREAKS_ABOVE',  label: 'Breaks Above' },
        { value: 'BREAKS_BELOW',  label: 'Breaks Below' },
        { value: 'GREATER_THAN',  label: '>' },
        { value: 'LESS_THAN',     label: '<' },
        { value: 'POSITIVE',      label: 'Positive' },
        { value: 'NEGATIVE',      label: 'Negative' },
      ];
  }
}

// Whether a condition type needs a numeric value input
function needsValueInput(type: string): boolean {
  return ['RSI', 'ATR', 'VOLUME_SPIKE'].includes(type);
}

function conditionLabel(c: HunterCondition): string {
  const op = c.operator ?? '';
  const rsiThresh = (c.value != null && c.value !== 0) ? c.value : 50;

  // Cross alert labels — very specific so they read like natural language
  switch (c.type) {
    case 'EMA_CROSS_912':
      if (op === 'CROSSES_ABOVE') return 'EMA9 crosses ABOVE EMA12 ↑ (bullish scalp)';
      if (op === 'CROSSES_BELOW') return 'EMA9 crosses BELOW EMA12 ↓ (bearish scalp)';
      if (op === 'ABOVE')         return 'EMA9 is ABOVE EMA12 (bullish state)';
      if (op === 'BELOW')         return 'EMA9 is BELOW EMA12 (bearish state)';
      return `EMA 9/12 ${op}`;

    case 'EMA_CROSS_921':
      if (op === 'CROSSES_ABOVE') return 'EMA9 crosses ABOVE EMA21 ↑ (trend flip bullish)';
      if (op === 'CROSSES_BELOW') return 'EMA9 crosses BELOW EMA21 ↓ (trend flip bearish)';
      if (op === 'ABOVE')         return 'EMA9 is ABOVE EMA21 (uptrend)';
      if (op === 'BELOW')         return 'EMA9 is BELOW EMA21 (downtrend)';
      return `EMA 9/21 ${op}`;

    case 'EMA_CROSS_2050':
      if (op === 'CROSSES_ABOVE') return 'EMA20 crosses ABOVE EMA50 ↑ (golden cross)';
      if (op === 'CROSSES_BELOW') return 'EMA20 crosses BELOW EMA50 ↓ (death cross)';
      if (op === 'ABOVE')         return 'EMA20 is ABOVE EMA50 (macro bullish)';
      if (op === 'BELOW')         return 'EMA20 is BELOW EMA50 (macro bearish)';
      return `EMA 20/50 ${op}`;

    case 'MACD_CROSS':
      if (op === 'CROSSES_ABOVE') return 'MACD crosses ABOVE signal ↑ (bullish)';
      if (op === 'CROSSES_BELOW') return 'MACD crosses BELOW signal ↓ (bearish)';
      if (op === 'POSITIVE' || op === 'ABOVE') return 'MACD is POSITIVE (above signal)';
      if (op === 'NEGATIVE' || op === 'BELOW') return 'MACD is NEGATIVE (below signal)';
      return `MACD cross ${op}`;

    case 'ATR_TREND_CHANGE':
      if (op === 'CROSSES_ABOVE') return '🔥 ATR turns EXPANDING ↑ (momentum kicks in)';
      if (op === 'CROSSES_BELOW') return '🔥 ATR turns CONTRACTING ↓ (momentum dying)';
      return `ATR trend changes ${op}`;

    case 'ATR_TREND':
      if (op === 'POSITIVE' || op === 'ABOVE') return 'ATR is EXPANDING (momentum building)';
      if (op === 'NEGATIVE' || op === 'BELOW') return 'ATR is CONTRACTING (momentum fading)';
      return `ATR trend ${op}`;

    case 'ATR_TREND_DIRECTION': {
      const tf   = c.conditionTimeframe ?? '5m';
      const atrx = c.atrMultiplier != null ? c.atrMultiplier : 1.0;
      if (op === 'BULL') return `🎯 ATR Trend BULL on ${tf} (ATRx ${atrx}) — persistent gate`;
      if (op === 'BEAR') return `🎯 ATR Trend BEAR on ${tf} (ATRx ${atrx}) — persistent gate`;
      return `ATR Trend Direction ${op}`;
    }

    case 'SUPERTREND': {
      const tf = c.conditionTimeframe ?? '5m';
      if (op === 'RISING' || op === 'BULL') return `📈 Supertrend ▲ RISING on ${tf} — persistent gate`;
      if (op === 'FALLING' || op === 'BEAR') return `📉 Supertrend ▼ FALLING on ${tf} — persistent gate`;
      return `Supertrend ${op} on ${tf}`;
    }

    case 'SUPERTREND_FLIP': {
      const tf = c.conditionTimeframe ?? '5m';
      if (op === 'RISING' || op === 'BULL') return `📈 Supertrend JUST FLIPPED → RISING on ${tf} (BUY signal)`;
      if (op === 'FALLING' || op === 'BEAR') return `📉 Supertrend JUST FLIPPED → FALLING on ${tf} (SELL signal)`;
      return `Supertrend Flip ${op} on ${tf}`;
    }

    case 'TREND_DIRECTION':
      if (op === 'POSITIVE' || op === 'ABOVE') return 'Trend is BULLISH (EMA9 > EMA21)';
      if (op === 'NEGATIVE' || op === 'BELOW') return 'Trend is BEARISH (EMA9 < EMA21)';
      return `Trend direction ${op}`;

    case 'VWAP_CROSS':
      if (op === 'CROSSES_ABOVE') return 'Price crosses ABOVE VWAP ↑';
      if (op === 'CROSSES_BELOW') return 'Price crosses BELOW VWAP ↓';
      if (op === 'ABOVE') return 'Price is ABOVE VWAP';
      if (op === 'BELOW') return 'Price is BELOW VWAP';
      return `VWAP cross ${op}`;

    case 'BBANDS_SQUEEZE':
      if (op === 'POSITIVE') return 'BBands: IN SQUEEZE (low vol, expect breakout)';
      if (op === 'NEGATIVE') return 'BBands: BREAKING OUT (squeeze released)';
      return `BBands ${op}`;

    // Existing types
    case 'PRICE_VS_VWAP':         return `Price ${op.toLowerCase().replace(/_/g,' ')} VWAP`;
    case 'PRICE_VS_EMA':          return `Price ${op.toLowerCase().replace(/_/g,' ')} ${c.ema || 'EMA'}`;
    case 'PRICE_VS_SMA':          return `Price ${op.toLowerCase().replace(/_/g,' ')} ${c.sma || 'SMA'}`;
    case 'RSI':                   return `RSI ${op.toLowerCase().replace(/_/g,' ')} ${rsiThresh}`;
    case 'MACD_HISTOGRAM':        return `MACD histogram ${op.toLowerCase().replace(/_/g,' ')} 0`;
    case 'ATR':                   return `ATR ${op.toLowerCase().replace(/_/g,' ')} ${c.value ?? 'X'}`;
    case 'PRICE_VS_PREV_HIGH':    return `Price ${op.toLowerCase().replace(/_/g,' ')} Prev High`;
    case 'PRICE_VS_PREV_LOW':     return `Price ${op.toLowerCase().replace(/_/g,' ')} Prev Low`;
    case 'PRICE_VS_SESSION_HIGH': return `Price ${op.toLowerCase().replace(/_/g,' ')} Session High`;
    case 'PRICE_VS_SESSION_LOW':  return `Price ${op.toLowerCase().replace(/_/g,' ')} Session Low`;
    case 'VOLUME_SPIKE':          return `Volume > ${c.value ?? '1.5'}× avg`;
    default:                      return c.type ?? '?';
  }
}

const BLANK_HUNTER: Omit<HunterSetup, 'id' | 'createdAt' | 'completedPnL'> = {
  name: '', symbol: 'BTC-USD', direction: 'LONG', timeframe: '5m',
  conditions: [], entryType: 'MARKET',
  target1Ticks: 20, target2Ticks: 40, stopTicks: 15, trailingStopTicks: 8,
  contracts: 1, status: 'WATCHING', schedule: 'ALWAYS', aiCloserEnabled: true,
  autoExecute: true, executionMode: 'PAPER_INTERNAL',
};

// ─── Symbol Group Header strip (mirrors HunterDashboard's intel strip) ─────────
function SymbolGroupHeader({ symbol, hunterCount }: { symbol: string; hunterCount: number }) {
  const { quotes, indicators, indicatorsByTf } = useMarketData();
  const inst    = INSTRUMENTS[symbol];
  const quote   = quotes[symbol];
  const ind     = indicators[symbol];   // 1m indicators (dashboard/RSI/VWAP)
  const ind5m   = indicatorsByTf[symbol]?.['5m'];  // 5m — what ATR_TREND_DIRECTION actually checks
  const price   = quote?.last ?? null;
  const change  = quote?.change ?? 0;
  const priceUp = change >= 0;
  const vwapPos = ind && price ? price > ind.vwap : null;
  const rsi     = ind?.rsi14 ?? null;
  // Show 5m trend if available (the actual gate TF), fall back to 1m
  const trend1m = ind?.trend ?? null;
  const trend5m = ind5m?.trend ?? null;
  const atrMom  = ind5m?.atrMomentum ?? ind?.atrMomentum ?? null; // prefer 5m ATR state
  const rsiColor = rsi === null ? 'text-gray-500'
    : rsi > 70 ? 'text-red-400'
    : rsi < 30 ? 'text-green-400'
    : 'text-gray-300';

  const trendColor = (t: string | null) =>
    t === 'BULLISH' ? 'text-green-400' : t === 'BEARISH' ? 'text-red-400' : 'text-gray-500';
  const trendIcon = (t: string | null) =>
    t === 'BULLISH' ? <TrendingUp size={11} /> : t === 'BEARISH' ? <TrendingDown size={11} /> : <Minus size={11} />;

  return (
    <div className="w-full bg-gray-900 rounded-xl px-5 py-3 flex items-center gap-4 flex-wrap shadow-md">
      {/* Emoji + symbol + name + price */}
      <div className="flex items-center gap-2.5">
        {inst && <span className="text-xl leading-none select-none">{inst.emoji}</span>}
        <span className="text-white font-black text-sm font-mono tracking-tight">{symbol}</span>
        {inst && <span className="text-gray-500 text-xs hidden sm:inline">{inst.name}</span>}
        {price !== null ? (
          <>
            <span className={`font-mono font-bold text-sm ${priceUp ? 'text-green-400' : 'text-red-400'}`}>
              {formatPrice(price, symbol)}
            </span>
            <span className={`text-xs font-semibold ${priceUp ? 'text-green-500' : 'text-red-400'}`}>
              {priceUp ? '+' : ''}{change.toFixed(change < 1 ? 4 : 2)}
            </span>
          </>
        ) : (
          <span className="text-gray-600 text-xs">awaiting…</span>
        )}
      </div>

      {ind && (
        <>
          <div className="w-px h-4 bg-gray-700 flex-shrink-0" />
          {/* VWAP */}
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest">VWAP</span>
            {vwapPos === null
              ? <span className="text-gray-600 text-xs">—</span>
              : <span className={`text-xs font-bold ${vwapPos ? 'text-green-400' : 'text-red-400'}`}>
                  {vwapPos ? '↑ above' : '↓ below'}
                </span>
            }
          </div>
          <div className="w-px h-4 bg-gray-700 flex-shrink-0" />
          {/* RSI */}
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest">RSI</span>
            <span className={`text-xs font-bold font-mono ${rsiColor}`}>
              {rsi !== null ? rsi.toFixed(1) : '—'}
            </span>
          </div>
          <div className="w-px h-4 bg-gray-700 flex-shrink-0" />
          {/* 5m Trend — this is what ATR_TREND_DIRECTION persistent gates evaluate */}
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest">
              5m Trend
            </span>
            <span className={`flex items-center gap-0.5 text-xs font-bold ${trendColor(trend5m)}`}>
              {trendIcon(trend5m)}
              {trend5m ?? '—'}
            </span>
            {/* Show 1m trend if it differs from 5m — alerts the user to a TF mismatch */}
            {trend1m && trend5m && trend1m !== trend5m && (
              <span className={`text-[10px] font-mono ${trendColor(trend1m)} opacity-60`} title="1m trend (different from 5m)">
                1m:{trend1m === 'BULLISH' ? '▲' : trend1m === 'BEARISH' ? '▼' : '→'}
              </span>
            )}
          </div>
          <div className="w-px h-4 bg-gray-700 flex-shrink-0" />
          {/* ATR momentum (5m) */}
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest">ATR 5m</span>
            <span className={`text-xs font-bold ${
              atrMom === 'EXPANDING' ? 'text-green-400' : atrMom === 'CONTRACTING' ? 'text-amber-400' : 'text-gray-500'
            }`}>
              {atrMom === 'EXPANDING' ? '↑ Exp' : atrMom === 'CONTRACTING' ? '↓ Con' : atrMom ? '→ Stbl' : '—'}
            </span>
          </div>
          <div className="w-px h-4 bg-gray-700 flex-shrink-0" />
          {/* Supertrend (5m) */}
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500 text-[10px] font-bold uppercase tracking-widest">ST 5m</span>
            <span className={`text-xs font-bold ${
              ind5m?.supertrendDirection === 'RISING' ? 'text-green-400' : ind5m?.supertrendDirection === 'FALLING' ? 'text-red-400' : 'text-gray-500'
            }`}>
              {ind5m?.supertrendDirection === 'RISING' ? '▲ Rise' : ind5m?.supertrendDirection === 'FALLING' ? '▼ Fall' : '—'}
              {ind5m?.supertrendFlipped ? ' ⚡' : ''}
            </span>
          </div>
        </>
      )}

      {/* Right: hunter count badge */}
      <div className="ml-auto flex-shrink-0">
        <span className="px-2.5 py-0.5 bg-gray-800 border border-gray-700 text-gray-400 text-[11px] font-semibold rounded-full">
          {hunterCount} hunter{hunterCount !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
}

// ─── Condition Inversion (LONG → SHORT mirror) ────────────────────────────────

function invertOperator(op: string): string {
  const MAP: Record<string, string> = {
    ABOVE:         'BELOW',
    BELOW:         'ABOVE',
    POSITIVE:      'NEGATIVE',
    NEGATIVE:      'POSITIVE',
    CROSSES_ABOVE: 'CROSSES_BELOW',
    CROSSES_BELOW: 'CROSSES_ABOVE',
    BREAKS_ABOVE:  'BREAKS_BELOW',
    BREAKS_BELOW:  'BREAKS_ABOVE',
    GREATER_THAN:  'LESS_THAN',
    LESS_THAN:     'GREATER_THAN',
    BULL:          'BEAR',
    BEAR:          'BULL',
  };
  return MAP[op] ?? op;
}

function invertConditions(conditions: HunterCondition[] | undefined): HunterCondition[] {
  return (conditions ?? []).map(c => {
    const invOp = invertOperator(c.operator);
    // RSI: symmetric inversion — BELOW 62 → ABOVE 38 (100-62), ABOVE 50 → BELOW 50
    if (c.type === 'RSI' && c.value != null) {
      const invVal = (c.operator === 'BELOW' || c.operator === 'LESS_THAN')
        ? 100 - c.value   // e.g. BELOW 62 → ABOVE 38
        : 100 - c.value;  // e.g. ABOVE 45 → BELOW 55
      return { ...c, operator: invOp, value: invVal } as HunterCondition;
    }
    return { ...c, operator: invOp } as HunterCondition;
  });
}

// ─── Market Regime Intelligence Banner ───────────────────────────────────────

function MarketRegimeBanner({
  activeHunters, positions, guardrailSettings,
}: {
  activeHunters: HunterSetup[];
  positions: Position[];
  guardrailSettings: import('../types/futures').GuardrailSettings;
}) {
  const { indicators, quotes } = useMarketData();

  // Build per-symbol regime
  const symbolData = INSTRUMENT_LIST.map(inst => {
    const ind   = indicators[inst.symbol];
    const price = quotes[inst.symbol]?.last ?? 0;
    if (!ind || !price) return null;
    const score  = computeRegimeScore(ind, price);
    const regime = scoreToRegime(score);
    return { symbol: inst.symbol, score, regime, ind, price };
  }).filter(Boolean) as { symbol: string; score: number; regime: Regime; ind: any; price: number }[];

  if (symbolData.length === 0) return null;

  const bearishSymbols    = symbolData.filter(d => d.regime === 'BEARISH' || d.regime === 'STRONGLY BEARISH');
  const strongBearSymbols = symbolData.filter(d => d.regime === 'STRONGLY BEARISH');
  const overallBearish    = bearishSymbols.length >= Math.ceil(symbolData.length * 0.5);

  // Only show banner when majority of symbols are bearish
  if (!overallBearish && strongBearSymbols.length === 0) return null;

  const watching     = activeHunters.filter(h => ['WATCHING','TRIGGERED'].includes(h.status));
  const longCount    = watching.filter(h => h.direction === 'LONG').length;
  const shortCount   = watching.filter(h => h.direction === 'SHORT').length;
  const noShorts     = shortCount === 0;

  // Detect hedging blocks — open LONG positions that would block SHORT hunters
  const openLongSyms  = new Set(positions.filter(p => p.direction === 'LONG').map(p => p.symbol));
  const blockedShorts = watching.filter(h => h.direction === 'SHORT' && openLongSyms.has(h.symbol));
  const hedgingBlocks = !guardrailSettings.allowHedging && blockedShorts.length > 0;

  const isStrong = strongBearSymbols.length >= Math.ceil(symbolData.length * 0.4);
  const regimeGuardOn = guardrailSettings.regimeGuardrailEnabled ?? true;

  const REGIME_CHIP: Record<Regime, { bg: string; text: string; label: string }> = {
    'STRONGLY BEARISH': { bg: 'bg-red-600',    text: 'text-white',     label: '▼▼ STRONGLY BEARISH' },
    'BEARISH':          { bg: 'bg-red-500',    text: 'text-white',     label: '▼ BEARISH' },
    'NEUTRAL':          { bg: 'bg-gray-600',   text: 'text-gray-100',  label: '→ NEUTRAL' },
    'BULLISH':          { bg: 'bg-emerald-500',text: 'text-white',     label: '▲ BULLISH' },
    'STRONGLY BULLISH': { bg: 'bg-emerald-600',text: 'text-white',     label: '▲▲ STRONGLY BULLISH' },
  };

  return (
    <div className={`rounded-xl border-2 overflow-hidden ${isStrong ? 'border-red-400 bg-red-950' : 'border-red-300 bg-red-900'}`}>
      {/* Header */}
      <div className={`flex items-center gap-3 px-5 py-3 ${isStrong ? 'bg-red-600' : 'bg-red-500'}`}>
        <AlertTriangle size={16} className="text-white shrink-0 animate-pulse" />
        <span className="text-white font-black text-sm uppercase tracking-wide">
          {isStrong ? '🔴 STRONGLY BEARISH REGIME' : '🟠 BEARISH REGIME DETECTED'}
        </span>
        <span className="text-red-100 text-xs ml-1">
          — {bearishSymbols.length}/{symbolData.length} instruments in downtrend
        </span>
        <div className="ml-auto flex items-center gap-2">
          {regimeGuardOn ? (
            <span className="flex items-center gap-1 bg-red-800 border border-red-400 text-emerald-300 text-[11px] font-bold px-3 py-1 rounded-full">
              <CheckCircle2 size={11} /> 🛡️ REGIME GUARD ACTIVE — LONGS BLOCKED
            </span>
          ) : (
            <span className="flex items-center gap-1 bg-red-800/40 border border-red-600 text-red-300 text-[11px] font-bold px-3 py-1 rounded-full">
              <ShieldOff size={11} /> Regime Guard OFF
            </span>
          )}
          {noShorts && (
            <span className="bg-red-800 border border-red-400 text-red-100 text-[11px] font-bold px-3 py-1 rounded-full animate-pulse">
              ⚠ 0 SHORT HUNTERS
            </span>
          )}
        </div>
      </div>

      <div className="px-5 py-4 space-y-3">
        {/* Symbol regime chips */}
        <div className="flex flex-wrap gap-2">
          {symbolData.map(d => {
            const chip = REGIME_CHIP[d.regime];
            return (
              <div key={d.symbol} className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold ${chip.bg} ${chip.text}`}>
                <span className="font-mono">{d.symbol.replace('-USD','')}</span>
                <span className="opacity-80 font-normal">{chip.label}</span>
                <span className="opacity-60 font-mono">RSI {d.ind.rsi14.toFixed(0)}</span>
              </div>
            );
          })}
        </div>

        {/* Diagnostic reasons */}
        <div className="space-y-2">
          {/* Regime Guard status */}
          {longCount > 0 && regimeGuardOn && (
            <div className="flex items-start gap-2.5 bg-red-900/60 border border-red-600 rounded-lg px-3.5 py-2.5">
              <XCircle size={14} className="text-red-300 mt-0.5 shrink-0" />
              <div className="text-sm text-red-100">
                <span className="font-bold text-red-200">🛡️ Regime Guard is BLOCKING {longCount} LONG hunter{longCount !== 1 ? 's' : ''}</span>
                <span className="text-red-300 ml-1">— Even if all conditions pass, the guardrail engine will reject LONG entries while the market regime is BEARISH. You're automatically protected from counter-trend trades.</span>
              </div>
            </div>
          )}

          {/* Long hunters can't fire (regime guard off) */}
          {longCount > 0 && !regimeGuardOn && (
            <div className="flex items-start gap-2.5 bg-red-900/60 border border-red-700 rounded-lg px-3.5 py-2.5">
              <AlertTriangle size={14} className="text-yellow-300 mt-0.5 shrink-0" />
              <div className="text-sm text-red-100">
                <span className="font-bold text-yellow-200">⚠️ {longCount} LONG hunter{longCount !== 1 ? 's' : ''} can still trigger — Regime Guard is OFF</span>
                <span className="text-red-300 ml-1">— Conditions may pass if your bullish setups align, but market conditions are bearish. Enable Regime Guard in Settings → Guardrails to auto-block counter-trend entries.</span>
              </div>
            </div>
          )}

          {/* No SHORT hunters */}
          {noShorts && (
            <div className="flex items-start gap-2.5 bg-orange-900/60 border border-orange-600 rounded-lg px-3.5 py-2.5">
              <TrendingDown size={14} className="text-orange-300 mt-0.5 shrink-0" />
              <div className="text-sm text-orange-100">
                <span className="font-bold">No SHORT hunters configured.</span>
                <span className="text-orange-300 ml-1">
                  Deploy dedicated SHORT hunters to capitalize on this downtrend. Use the <Repeat2 size={11} className="inline mb-0.5 mx-0.5" /><strong>Bear Mirror</strong> button on any LONG hunter card to instantly clone it with inverted conditions.
                </span>
              </div>
            </div>
          )}

          {/* Hedging block */}
          {hedgingBlocks && (
            <div className="flex items-start gap-2.5 bg-yellow-900/60 border border-yellow-600 rounded-lg px-3.5 py-2.5">
              <ShieldOff size={14} className="text-yellow-300 mt-0.5 shrink-0" />
              <div className="text-sm text-yellow-100">
                <span className="font-bold">{blockedShorts.length} SHORT hunter{blockedShorts.length !== 1 ? 's' : ''} BLOCKED by open LONG position{openLongSyms.size !== 1 ? 's' : ''}.</span>
                <span className="text-yellow-300 ml-1">
                  Guardrail: <code className="bg-yellow-800 px-1 rounded text-[11px]">allowHedging: false</code> prevents opening a SHORT while a LONG on the same symbol is open. Close the LONG or enable hedging in Settings → Guardrails.
                </span>
              </div>
            </div>
          )}

          {/* Short coverage count */}
          {shortCount > 0 && (
            <div className="flex items-center gap-2 text-xs text-emerald-300">
              <CheckCircle2 size={13} className="shrink-0" />
              <span>
                {shortCount} SHORT hunter{shortCount !== 1 ? 's' : ''} watching — regime aligned ✓
                {hedgingBlocks ? ` (${shortCount - blockedShorts.length} unblocked, ${blockedShorts.length} blocked by hedging rule)` : ''}
              </span>
            </div>
          )}

          {/* Tip */}
          <div className="flex items-center gap-2 text-[11px] text-red-300 pt-0.5">
            <span className="opacity-60">TIP:</span>
            <span>Click <strong className="text-red-200"><Repeat2 size={10} className="inline mb-0.5 mx-0.5" />Bear Mirror</strong> on any LONG hunter to instantly create a SHORT version. Regime Guard will allow SHORT entries in this bearish regime.</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Hunters() {
  const {
    hunters, reloadHunters, hunterEvalResults,
    quotes, indicators, orbLevels,
    isRTHNow, sessionMinute, isPolling, lastUpdateTime,
    wsState, isLive,
    masterKillSwitch, pendingExecutions,
    executeHunterPending, dismissHunterPending,
    guardrailSettings,
  } = useMarketData();

  const [showModal, setShowModal]           = useState(false);
  const [editingHunter, setEditingHunter]   = useState<HunterSetup | null>(null);
  const [form, setForm]                     = useState<typeof BLANK_HUNTER>(BLANK_HUNTER);
  const [deepDiveHunter, setDeepDiveHunter] = useState<HunterSetup | null>(null);
  // setTick removed — countdown timers now live in PendingCard / PendingExecButton
  const [trades, setTrades]                 = useState<Trade[]>([]);
  const [positions, setPositions]           = useState<Position[]>([]);
  const [showArchive, setShowArchive]       = useState(false);
  const [duplicatingId, setDuplicatingId]   = useState<string | null>(null);

  // Fetch trades + positions for per-card stats; refresh every 15s
  useEffect(() => {
    const fetch_ = async () => {
      try {
        const [pos, trd] = await Promise.all([api.getPositions(), api.getTrades()]);
        setPositions(pos);
        setTrades(trd);
      } catch { /* non-fatal */ }
    };
    fetch_();
    const t = setInterval(fetch_, 15_000);
    return () => clearInterval(t);
  }, []);

  const openNew  = () => { setForm(BLANK_HUNTER); setEditingHunter(null); setDuplicatingId(null); setShowModal(true); };
  const openEdit = (h: HunterSetup) => { setForm({ ...h }); setEditingHunter(h); setDuplicatingId(null); setShowModal(true); };

  // ── Fingerprint: captures the 9 strategy-defining fields (name/schedule/ai/autoExec excluded) ──
  const computeHunterFingerprint = (h: Partial<HunterSetup>): string => {
    const condKey = (h.conditions ?? []).map(c =>
      `${c.type}:${c.operator}:${c.value ?? ''}:${c.ema ?? ''}:${c.sma ?? ''}:${c.conditionTimeframe ?? ''}:${c.atrMultiplier ?? ''}`
    ).join('|');
    return [
      h.symbol, h.direction, h.timeframe, h.entryType,
      h.contracts, h.target1Ticks, h.target2Ticks, h.stopTicks,
      h.trailingStopTicks, condKey,
    ].join('§');
  };

  // ── Duplicate: open modal pre-filled, auto-increment copy name ──
  const duplicateHunter = (h: HunterSetup) => {
    // Build a unique "— Copy N" name
    const baseName = (h.name ?? '').replace(/ — Copy(?: \d+)?$/, '');
    const siblings  = hunters.filter(x =>
      x.id !== h.id && x.name.startsWith(baseName) && / — Copy(?: \d+)?$/.test(x.name)
    );
    const copyName = siblings.length === 0
      ? `${baseName} — Copy`
      : `${baseName} — Copy ${siblings.length + 1}`;

    setForm({
      ...h,
      name:   copyName,
      status: 'WATCHING' as any,
    });
    setEditingHunter(null);   // null = create new, not update
    setDuplicatingId(h.id);
    setShowModal(true);
  };

  const saveHunter = async () => {
    if (!form.name || !form.symbol) { toast.error('Name and symbol required'); return; }

    // ── Duplicate guard: block identical strategy fingerprints ──
    const newFp = computeHunterFingerprint(form);
    const clash = hunters.find(existing => {
      if (editingHunter && existing.id === editingHunter.id) return false; // skip self
      if (existing.status === 'ARCHIVED') return false;                    // archived don't count
      return computeHunterFingerprint(existing) === newFp;
    });
    if (clash) {
      toast.error(
        `⚠ Identical strategy already exists: "${clash.name}"\n` +
        `Change at least one condition, risk param, timeframe, or direction before saving.`,
        { duration: 6000 }
      );
      return;
    }

    try {
      if (editingHunter) {
        await api.updateHunter(editingHunter.id, form);
        toast.success('Hunter updated');
      } else {
        await api.createHunter(form);
        toast.success(duplicatingId ? `📋 Duplicate created: "${form.name}"` : 'Hunter created');
      }
      setShowModal(false);
      setDuplicatingId(null);
      reloadHunters();
    } catch (err: any) { toast.error(err.message); }
  };

  const archiveHunter = async (id: string, name: string) => {
    try {
      await api.updateHunter(id, { status: 'ARCHIVED' });
      toast.success(`📦 "${name}" moved to Archive Vault`);
      setShowModal(false);
      reloadHunters();
    } catch (err: any) { toast.error(err.message); }
  };

  const restoreHunter = async (h: HunterSetup) => {
    try {
      await api.updateHunter(h.id, { status: 'WATCHING' });
      toast.success(`✅ "${h.name}" restored to active fleet`);
      reloadHunters();
    } catch (err: any) { toast.error(err.message); }
  };

  const deleteHunter = async (id: string) => {
    try { await api.deleteHunter(id); toast.success('Hunter deleted'); reloadHunters(); }
    catch (err: any) { toast.error(err.message); }
  };

  const togglePause = async (h: HunterSetup) => {
    const newStatus: HunterStatus = h.status === 'PAUSED' ? 'WATCHING' : 'PAUSED';
    // Always clear pausedAt/pauseReason on both resume and manual-pause:
    //   Resume: clears auto-pause metadata so timer doesn't double-fire.
    //   Manual pause: null pausedAt = no auto-resume (intentional pauses stay paused).
    try { await api.updateHunter(h.id, { status: newStatus, pausedAt: null, pauseReason: null } as any); reloadHunters(); }
    catch (err: any) { toast.error(err.message); }
  };

  const toggleAiCloser = async (h: HunterSetup) => {
    try { await api.updateHunter(h.id, { aiCloserEnabled: !h.aiCloserEnabled }); reloadHunters(); }
    catch (err: any) { toast.error(err.message); }
  };

  // ── One-click Bear Mirror: clone a LONG hunter as SHORT with inverted conditions ──
  const [mirroringId, setMirroringId] = useState<string | null>(null);
  const mirrorAsBear = async (h: HunterSetup) => {
    if (h.direction !== 'LONG') {
      toast.error('Bear Mirror is only available for LONG hunters');
      return;
    }
    setMirroringId(h.id);
    try {
      const mirror: Omit<HunterSetup, 'id' | 'createdAt' | 'completedPnL'> = {
        name:             `${h.name} — Bear Mirror`,
        symbol:           h.symbol,
        direction:        'SHORT',
        timeframe:        h.timeframe,
        entryType:        h.entryType,
        contracts:        h.contracts,
        status:           'WATCHING',
        schedule:         h.schedule,
        aiCloserEnabled:  h.aiCloserEnabled,
        autoExecute:      h.autoExecute,
        executionMode:    h.executionMode,
        stopTicks:        h.stopTicks,
        trailingStopTicks: h.trailingStopTicks,
        target1Ticks:     h.target1Ticks,
        target2Ticks:     h.target2Ticks,
        conditions:       invertConditions(h.conditions),
      };
      await api.createHunter(mirror as any);
      toast.success(`🐻 Bear Mirror created: "${mirror.name}" — ${(h.conditions ?? []).length} condition${(h.conditions ?? []).length !== 1 ? 's' : ''} inverted`);
      reloadHunters();
    } catch (err: any) {
      toast.error(`Mirror failed: ${err.message}`);
    } finally {
      setMirroringId(null);
    }
  };

  const addCondition    = () => setForm(f => ({ ...f, conditions: [...f.conditions, { type: 'PRICE_VS_VWAP' as any, operator: 'ABOVE' }] }));
  const removeCondition = (i: number) => setForm(f => ({ ...f, conditions: f.conditions.filter((_, idx) => idx !== i) }));

  // Split active vs archived
  const activeHunters   = hunters.filter(h => h.status !== 'ARCHIVED');
  const archivedHunters = hunters.filter(h => h.status === 'ARCHIVED');

  const watching  = activeHunters.filter(h => h.status === 'WATCHING').length;
  const triggered = activeHunters.filter(h => h.status === 'TRIGGERED').length;
  const live      = activeHunters.filter(h => h.status === 'LIVE').length;
  const completed = activeHunters.filter(h => h.status === 'COMPLETED').length;
  const todayPnL  = activeHunters.filter(h => h.status === 'COMPLETED').reduce((s, h) => s + (h.completedPnL ?? 0), 0);
  const aiEnabled = activeHunters.filter(h => h.aiCloserEnabled).length;

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">🎯 Hunters</h1>
          <p className="text-sm text-gray-500">
            Real-time condition evaluation — conditions evaluated every 5s against live market data
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
            isLive ? 'bg-green-50 border-green-200 text-green-700' :
            isRTHNow ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-gray-50 border-gray-200 text-gray-500'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-green-500 animate-pulse' : isRTHNow ? 'bg-blue-400 animate-pulse' : 'bg-gray-400'}`} />
            {isLive ? `⚡ Live · ${sessionMinute}m` : isRTHNow ? `5s poll · ${sessionMinute}m` : 'Pre-Market'}
          </div>
          {lastUpdateTime && (
            <div className="flex items-center gap-1 text-xs text-gray-400">
              <Activity className={`w-3 h-3 ${isPolling ? 'text-blue-400 animate-pulse' : 'text-gray-300'}`} />
              {lastUpdateTime.toLocaleTimeString()}
            </div>
          )}
          <button onClick={reloadHunters} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
            <RefreshCw className="w-4 h-4" />
          </button>
          <button onClick={openNew} className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-semibold transition-colors">
            <Plus className="w-4 h-4" /> Add Hunter
          </button>
        </div>
      </div>

      {/* ── Pending Executions ── */}
      {pendingExecutions.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-amber-700 flex items-center gap-2">
            <Zap className="w-4 h-4" />
            {pendingExecutions.length} Pending Execution{pendingExecutions.length !== 1 ? 's' : ''} — 3-min window
          </p>
          {pendingExecutions.map(pend => (
            <PendingCard
              key={pend.id}
              pend={pend}
              onExecute={executeHunterPending}
              onDismiss={dismissHunterPending}
            />
          ))}
        </div>
      )}

      {/* Summary bar */}
      <div className="grid grid-cols-7 gap-2">
        {[
          { label: 'Active',    value: activeHunters.length, color: 'gray' },
          { label: 'Watching',  value: watching,   color: 'red' },
          { label: 'Triggered', value: triggered,  color: 'amber' },
          { label: 'Live',      value: live,        color: 'green' },
          { label: 'Completed', value: completed,  color: 'gray' },
          { label: 'AI On',     value: aiEnabled,  color: 'violet' },
          { label: "Today P&L", value: `${todayPnL >= 0 ? '+' : ''}$${todayPnL.toFixed(0)}`, color: todayPnL >= 0 ? 'green' : 'red' },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white rounded-xl border border-gray-200 px-3 py-2.5 text-center">
            <div className={`text-lg font-bold font-mono ${
              color === 'green'  ? 'text-green-600'  :
              color === 'red'    ? 'text-red-500'    :
              color === 'amber'  ? 'text-amber-500'  :
              color === 'violet' ? 'text-violet-600' : 'text-gray-900'
            }`}>{value}</div>
            <div className="text-xs text-gray-400 mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      {/* ── v9b Guardrail Health Warnings ── */}
      {(() => {
        const gr = guardrailSettings;
        const issues: { label: string; fix: string }[] = [];
        if (!gr.allowSameDirectionMultiple)
          issues.push({ label: 'allowSameDirectionMultiple is OFF', fix: 'Blocks 1m scalpers when a 5m hunter holds the same symbol+direction. Enable in Settings → Guardrails.' });
        if (gr.volatilityGateEnabled && gr.volatilityMinATRTicks > 20)
          issues.push({ label: `Min ATR = ${gr.volatilityMinATRTicks} ticks (too high for 1m)`, fix: 'ETH 1m ATR is typically 5–30 ticks. Set Min ATR ≤ 20 in Settings → Guardrails to unblock 1m scalpers.' });
        if (gr.regimeGuardrailEnabled && !gr.regimeGuardrailStrictOnly)
          issues.push({ label: 'Regime Guard: Strict Mode is OFF', fix: 'Creates logical deadlock for MACD_CROSS hunters — they fire when regime is still transitioning. Enable Strict Mode in Settings → Guardrails.' });
        if (issues.length === 0) return null;
        return (
          <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-amber-600 text-base">⚠️</span>
              <span className="text-sm font-bold text-amber-800">Guardrail Misconfiguration Detected — Hunters may not fire</span>
            </div>
            {issues.map((issue, i) => (
              <div key={i} className="ml-6 text-xs text-amber-700 space-y-0.5">
                <div className="font-semibold">• {issue.label}</div>
                <div className="text-amber-600 pl-2">{issue.fix}</div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* ── Market Regime Intelligence Banner ── */}
      <MarketRegimeBanner
        activeHunters={activeHunters}
        positions={positions}
        guardrailSettings={guardrailSettings}
      />

      {/* ── Active Hunter Cards — grouped by symbol ── */}
      {activeHunters.length === 0 ? (
        <div className="bg-white rounded-xl border-2 border-dashed border-gray-200 py-16 text-center">
          <div className="text-4xl mb-3">🎯</div>
          <p className="text-gray-500 font-medium">No active hunters</p>
          <p className="text-gray-400 text-sm mt-1">Create your first setup to start scanning the market</p>
          <button onClick={openNew} className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700">
            Add First Hunter
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {INSTRUMENT_LIST
            .map(inst => ({ inst, symHunters: activeHunters.filter(h => h.symbol === inst.symbol) }))
            .filter(({ symHunters }) => symHunters.length > 0)
            .map(({ inst, symHunters }) => (
              <div key={inst.symbol} className="space-y-3">
                {/* Symbol group header */}
                <SymbolGroupHeader symbol={inst.symbol} hunterCount={symHunters.length} />
                {/* Hunter cards for this symbol */}
                <div className="grid grid-cols-2 xl:grid-cols-3 gap-4">
                  {symHunters.map(h => {
            const sc        = STATUS_CONFIG[h.status] ?? STATUS_CONFIG['WATCHING'];
            const eval_     = hunterEvalResults[h.id];
            const quote     = quotes[h.symbol];
            const ind       = indicators[h.symbol];
            const orb       = orbLevels[h.symbol];
            const biasScore = eval_?.biasScore ?? (ind ? (h.direction === 'LONG' ? ind.longBias : ind.shortBias) : 5);
            const score     = eval_?.conditionScore ?? 0;
            const triggered_= eval_?.triggered ?? false;

            // Regime mismatch / tailwind: LONG hunter in a bearish market (or SHORT in bullish)
            const symScore    = ind && quote?.last ? computeRegimeScore(ind, quote.last) : 0;
            const symRegime   = scoreToRegime(symScore);
            const regimeMismatch =
              (h.direction === 'LONG'  && (symRegime === 'BEARISH' || symRegime === 'STRONGLY BEARISH')) ||
              (h.direction === 'SHORT' && (symRegime === 'BULLISH' || symRegime === 'STRONGLY BULLISH'));
            const strongMismatch =
              (h.direction === 'LONG'  && symRegime === 'STRONGLY BEARISH') ||
              (h.direction === 'SHORT' && symRegime === 'STRONGLY BULLISH');
            const regimeTailwind =
              !regimeMismatch && Math.abs(symScore) >= 0.5 && h.status === 'WATCHING';

            return (
              <div key={h.id} className={`bg-white rounded-xl border-2 overflow-hidden hover:shadow-md transition-shadow ${
                triggered_ && h.status === 'WATCHING' ? 'border-amber-400 shadow-amber-100 shadow-md' :
                strongMismatch && h.status === 'WATCHING' ? 'border-red-300' :
                regimeTailwind ? 'border-emerald-300 shadow-emerald-50 shadow-sm' :
                h.status === 'TRIGGERED' ? 'border-amber-300' : 'border-gray-200'
              }`}>
                {/* Card header */}
                <div className={`px-4 pt-3 pb-2 border-b border-gray-100 ${
                  triggered_ && h.status === 'WATCHING' ? 'bg-amber-50' :
                  strongMismatch && h.status === 'WATCHING' ? 'bg-red-50' :
                  regimeTailwind ? 'bg-emerald-50/60' : 'bg-gray-50'
                }`}>
                  {/* Row 1 — Hunter title on its own line */}
                  <div className="flex items-center gap-2 min-w-0 mb-2">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${sc.dot} ${h.status === 'WATCHING' ? 'animate-pulse' : ''}`} />
                    <span className="font-semibold text-gray-900 text-sm">{h.name}</span>
                  </div>
                  {/* Row 2 — badges on left, status + actions on right */}
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1 flex-wrap min-w-0">
                      {h.aiCloserEnabled && (
                        <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-violet-100 text-violet-700 rounded text-xs font-semibold flex-shrink-0">
                          <BrainCircuit className="w-3 h-3" /> AI
                        </span>
                      )}
                      {regimeMismatch && h.status === 'WATCHING' && (
                        <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-red-100 text-red-600 border border-red-200 rounded text-[10px] font-bold flex-shrink-0" title={`${symRegime} regime — this ${h.direction} hunter won't fire until trend reverses`}>
                          <AlertTriangle className="w-2.5 h-2.5" />
                          {strongMismatch ? 'STRONG MISMATCH' : 'REGIME ≠'}
                        </span>
                      )}
                      {regimeTailwind && (
                        <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-emerald-100 text-emerald-700 border border-emerald-300 rounded text-[10px] font-bold flex-shrink-0" title={`${symRegime} regime — momentum aligned with this ${h.direction} hunter`}>
                          <Zap className="w-2.5 h-2.5" />
                          TAILWIND
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <span className={`px-2 py-0.5 rounded text-xs font-semibold ${sc.bg} ${sc.text}`}>{sc.label}</span>
                      {/* Bear Mirror button — only on LONG hunters */}
                      {h.direction === 'LONG' && h.status !== 'ARCHIVED' && (
                        <button
                          onClick={() => mirrorAsBear(h)}
                          disabled={mirroringId === h.id}
                          title="Create Bear Mirror — clone this hunter as SHORT with inverted conditions"
                          className="flex items-center gap-0.5 px-1.5 py-1 text-[10px] font-bold rounded bg-red-50 text-red-600 hover:bg-red-100 border border-red-200 transition-colors disabled:opacity-50"
                        >
                          {mirroringId === h.id
                            ? <RefreshCw className="w-3 h-3 animate-spin" />
                            : <Repeat2 className="w-3 h-3" />}
                          {mirroringId === h.id ? '...' : 'Bear'}
                        </button>
                      )}
                      <button
                        onClick={() => duplicateHunter(h)}
                        title="Duplicate hunter — opens pre-filled form so you can tweak before saving"
                        className="p-1 text-gray-400 hover:text-indigo-600 rounded transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => openEdit(h)} className="p-1 text-gray-400 hover:text-blue-600 rounded" title="Edit"><Edit2 className="w-3.5 h-3.5" /></button>
                      <button onClick={() => togglePause(h)} className="p-1 text-gray-400 hover:text-amber-600 rounded" title={h.status === 'PAUSED' ? 'Resume' : 'Pause'}>
                        {h.status === 'PAUSED' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                      </button>
                      <button onClick={() => setDeepDiveHunter(h)} title="Deep Dive Analysis" className="p-1 text-gray-400 hover:text-violet-600 rounded">
                        <BarChart2 className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => archiveHunter(h.id, h.name)} title="Archive hunter" className="p-1 text-gray-400 hover:text-slate-600 rounded">
                        <Archive className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => deleteHunter(h.id)} title="Delete permanently" className="p-1 text-gray-400 hover:text-red-500 rounded"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                </div>

                <div className="p-4 space-y-3">
                  {/* Instrument + direction + live price */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-bold text-blue-700 text-sm">{h.symbol}</span>
                    <span className={`px-2 py-0.5 rounded text-white text-xs font-bold ${h.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>
                      {h.direction === 'LONG' ? '▲' : '▼'} {h.direction}
                    </span>
                    {/* Regime status chip inline with direction */}
                    {ind && quote?.last && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                        symRegime === 'STRONGLY BEARISH' ? 'bg-red-100 text-red-700 border-red-300' :
                        symRegime === 'BEARISH'          ? 'bg-red-50 text-red-600 border-red-200' :
                        symRegime === 'STRONGLY BULLISH' ? 'bg-emerald-100 text-emerald-700 border-emerald-300' :
                        symRegime === 'BULLISH'          ? 'bg-emerald-50 text-emerald-600 border-emerald-200' :
                                                           'bg-gray-50 text-gray-500 border-gray-200'
                      }`}>
                        {symRegime === 'STRONGLY BEARISH' ? '▼▼ BEAR' :
                         symRegime === 'BEARISH'          ? '▼ BEAR' :
                         symRegime === 'STRONGLY BULLISH' ? '▲▲ BULL' :
                         symRegime === 'BULLISH'          ? '▲ BULL' : '→ FLAT'}
                      </span>
                    )}
                    <span className="text-xs text-gray-400">{h.timeframe} · {h.contracts}ct</span>
                    {quote && (
                      <span className={`ml-auto font-mono text-sm font-bold ${(quote.change ?? 0) >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                        {formatPrice(quote.last, h.symbol)}
                      </span>
                    )}
                  </div>

                  {/* Live indicators row */}
                  {ind && (
                    <div className="grid grid-cols-5 gap-1 text-center bg-gray-50 rounded-lg p-1.5">
                      <div>
                        <div className="text-xs text-gray-400">VWAP</div>
                        <div className={`text-xs font-mono font-semibold ${(quote?.last ?? 0) > ind.vwap ? 'text-green-600' : 'text-red-500'}`}>
                          {(quote?.last ?? 0) > ind.vwap ? '↑' : '↓'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400">RSI</div>
                        <div className={`text-xs font-mono font-semibold ${ind.rsi14 > 70 ? 'text-red-500' : ind.rsi14 < 30 ? 'text-green-600' : 'text-gray-700'}`}>
                          {ind.rsi14.toFixed(0)}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400">Trend</div>
                        <div className={`text-xs font-semibold ${ind.trend === 'BULLISH' ? 'text-green-600' : ind.trend === 'BEARISH' ? 'text-red-500' : 'text-gray-500'}`}>
                          {ind.trend === 'BULLISH' ? '↑' : ind.trend === 'BEARISH' ? '↓' : '→'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400">ATR</div>
                        <div className={`text-xs font-semibold ${ind.atrMomentum === 'EXPANDING' ? 'text-green-600' : ind.atrMomentum === 'CONTRACTING' ? 'text-amber-500' : 'text-gray-500'}`}>
                          {ind.atrMomentum === 'EXPANDING' ? '↑ Exp' : ind.atrMomentum === 'CONTRACTING' ? '↓ Con' : '→ Stbl'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400">ST</div>
                        <div className={`text-xs font-semibold ${ind.supertrendDirection === 'RISING' ? 'text-green-600' : 'text-red-500'}`}>
                          {ind.supertrendDirection === 'RISING' ? '▲ Rise' : '▼ Fall'}{ind.supertrendFlipped ? ' ⚡' : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-400">Bias</div>
                        <div className={`text-xs font-mono font-bold ${biasScore >= 7 ? 'text-green-600' : biasScore <= 4 ? 'text-red-500' : 'text-amber-600'}`}>
                          {biasScore.toFixed(1)}/10
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Conditions with live pass/fail badges */}
                  <div className="space-y-1">
                    {(h.conditions ?? []).map((c, i) => {
                      const passed = eval_?.passedConditions[i] ?? null;
                      return (
                        <div key={i} className={`flex items-center gap-1.5 text-xs rounded px-2 py-1 ${
                          passed === true ? 'bg-green-50 border border-green-100' :
                          passed === false ? 'bg-red-50 border border-red-100' :
                          'bg-gray-50 border border-gray-100'
                        }`}>
                          {passed === true  && <CheckCircle2 className="w-3 h-3 text-green-500 flex-shrink-0" />}
                          {passed === false && <XCircle      className="w-3 h-3 text-red-400 flex-shrink-0" />}
                          {passed === null  && <Clock        className="w-3 h-3 text-gray-300 flex-shrink-0" />}
                          <span className="text-gray-500 font-medium w-5">{i === 0 ? 'IF' : 'AND'}</span>
                          <span className={`${passed === true ? 'text-green-700' : passed === false ? 'text-red-600' : 'text-gray-600'}`}>
                            {conditionLabel(c)}
                          </span>
                        </div>
                      );
                    })}
                    {(h.conditions ?? []).length === 0 && (
                      <span className="text-xs text-gray-400 italic">No conditions defined — hunter won't trigger</span>
                    )}
                  </div>

                  {/* ── PAUSED status panel ── */}
                  {h.status === 'PAUSED' && (() => {
                    const resumeMins = guardrailSettings.autoResumeMins ?? 30;
                    const pausedAt   = (h as any).pausedAt as string | null | undefined;
                    const pauseRsn   = (h as any).pauseReason as string | null | undefined;
                    const isAutoResume = !!pausedAt && resumeMins > 0;
                    const elapsed    = pausedAt ? Math.floor((Date.now() - new Date(pausedAt).getTime()) / 60000) : 0;
                    const remaining  = isAutoResume ? Math.max(0, resumeMins - elapsed) : 0;
                    return (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-amber-600 text-xs font-bold">⏸ AUTO-PAUSED</span>
                          {isAutoResume && remaining > 0 && (
                            <span className="ml-auto text-[10px] text-amber-700 font-mono bg-amber-100 rounded px-1.5 py-0.5">
                              ▶ in ~{remaining}m
                            </span>
                          )}
                          {isAutoResume && remaining === 0 && (
                            <span className="ml-auto text-[10px] text-green-700 font-mono bg-green-100 rounded px-1.5 py-0.5">
                              ▶ Resuming…
                            </span>
                          )}
                          {!isAutoResume && (
                            <span className="ml-auto text-[10px] text-gray-500">Manual resume only</span>
                          )}
                        </div>
                        {pauseRsn && (
                          <div className="text-[10px] text-amber-700">Reason: {pauseRsn}</div>
                        )}
                        {!pausedAt && (
                          <div className="text-[10px] text-gray-500 italic">Manually paused — click ▶ to resume</div>
                        )}
                        {isAutoResume && (
                          <div className="w-full bg-amber-100 rounded-full h-1 overflow-hidden">
                            <div
                              className="h-full bg-amber-400 rounded-full transition-all"
                              style={{ width: `${Math.min(100, (elapsed / resumeMins) * 100)}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Condition progress bar + Regime mismatch reason */}
                  {(h.conditions ?? []).length > 0 && eval_ && h.status === 'WATCHING' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="text-gray-400">Conditions passing</span>
                        <span className={`font-semibold ${score === 1 ? 'text-amber-600' : score > 0.5 ? 'text-amber-500' : 'text-gray-500'}`}>
                          {eval_.passedConditions.filter(Boolean).length}/{(h.conditions ?? []).length}
                        </span>
                      </div>
                      <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${score === 1 ? 'bg-amber-500' : score > 0.5 ? 'bg-blue-400' : regimeMismatch ? 'bg-red-300' : 'bg-gray-300'}`}
                          style={{ width: `${score * 100}%` }}
                        />
                      </div>
                      {/* ⚡ REGIME TAILWIND — momentum factor confirmation strip */}
                      {regimeTailwind && ind && (
                        <div className="flex flex-wrap items-center gap-1.5 bg-emerald-900/90 border border-emerald-700 rounded px-2 py-1.5">
                          <Zap size={9} className="text-emerald-400 shrink-0 animate-pulse" />
                          <span className="text-[10px] font-black text-emerald-200 tracking-wide">⚡ REGIME TAILWIND</span>
                          <span className="text-emerald-400 text-[10px]">{symRegime}</span>
                          <div className="ml-auto flex items-center gap-1">
                            {[
                              { label: `Trend ${ind.trend === 'BULLISH' ? '▲' : '▼'}`, ok: (h.direction === 'LONG' ? ind.trend === 'BULLISH' : ind.trend === 'BEARISH') },
                              { label: `RSI ${ind.rsi14.toFixed(0)}`, ok: (h.direction === 'LONG' ? ind.rsi14 > 55 : ind.rsi14 < 45) },
                              { label: `MACD ${ind.macdHistogram > 0 ? '+' : '−'}`, ok: (h.direction === 'LONG' ? ind.macdHistogram > 0 : ind.macdHistogram < 0) },
                              { label: `VWAP ${quote?.last && quote.last > ind.vwap ? '↑' : '↓'}`, ok: (h.direction === 'LONG' ? (quote?.last ?? 0) > ind.vwap : (quote?.last ?? 0) < ind.vwap) },
                              { label: `ATR ${ind.atrMomentum === 'EXPANDING' ? '↑Exp' : '→'}`, ok: ind.atrMomentum === 'EXPANDING' },
                              { label: `ST ${ind.supertrendDirection === 'RISING' ? '▲' : '▼'}${ind.supertrendFlipped ? '⚡' : ''}`, ok: (h.direction === 'LONG' ? ind.supertrendDirection === 'RISING' : ind.supertrendDirection === 'FALLING') },
                            ].map(f => (
                              <span key={f.label} className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${f.ok ? 'bg-emerald-700 text-emerald-100' : 'bg-gray-700 text-gray-400'}`}>
                                {f.label}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {/* Regime Guard — active block message */}
                      {regimeMismatch && (guardrailSettings.regimeGuardrailEnabled ?? true) && (
                        <div className="flex items-center gap-1.5 text-[10px] text-white bg-red-600 rounded px-2 py-1.5 border border-red-700">
                          <XCircle size={10} className="shrink-0 text-red-200" />
                          <span className="font-black tracking-wide">🛡️ REGIME GUARD BLOCKING</span>
                          <span className="text-red-200 font-medium">
                            Market is <strong className="text-white">{symRegime}</strong> — even if conditions pass, the {h.direction} entry will be rejected at guardrail check.
                            {h.direction === 'LONG' && (
                              <> Use <strong>Bear Mirror</strong> ↓ to deploy SHORT version.</>
                            )}
                          </span>
                        </div>
                      )}
                      {/* Regime mismatch note (guard OFF) */}
                      {regimeMismatch && !(guardrailSettings.regimeGuardrailEnabled ?? true) && score < 1 && (
                        <div className="flex items-center gap-1.5 text-[10px] text-amber-700 bg-amber-50 rounded px-2 py-1 border border-amber-200">
                          <AlertTriangle size={9} className="shrink-0" />
                          <span className="font-semibold">Counter-trend:</span>
                          <span>
                            Market is <strong>{symRegime}</strong> — {h.direction === 'LONG' ? 'bullish' : 'bearish'} conditions may fail.
                            {h.direction === 'LONG' && (
                              <> Use <strong>Bear Mirror</strong> to deploy SHORT version.</>
                            )}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Risk params */}
                  <div className="grid grid-cols-4 gap-1.5 text-center">
                    <div className="bg-green-50 rounded p-1.5">
                      <div className="text-xs font-bold text-green-600">T1</div>
                      <div className="text-xs font-mono text-green-700">+{h.target1Ticks}tk</div>
                    </div>
                    <div className="bg-green-50 rounded p-1.5">
                      <div className="text-xs font-bold text-green-600">T2</div>
                      <div className="text-xs font-mono text-green-700">+{h.target2Ticks}tk</div>
                    </div>
                    <div className="bg-red-50 rounded p-1.5">
                      <div className="text-xs font-bold text-red-500">SL</div>
                      <div className="text-xs font-mono text-red-600">-{h.stopTicks}tk</div>
                    </div>
                    <div className="bg-blue-50 rounded p-1.5">
                      <div className="text-xs font-bold text-blue-600">Trail</div>
                      <div className="text-xs font-mono text-blue-700">{h.trailingStopTicks}tk</div>
                    </div>
                  </div>

                  {/* ── Today's per-hunter metrics ── */}
                  {(() => {
                    const st = getHunterTodayStats(h, trades, positions);
                    if (!st.hasActivity) return null;
                    const pnlPos = st.totalPnL >= 0;

                    // Live unrealized P&L for this hunter's open positions —
                    // computed from context quotes so it refreshes every ~5 s.
                    const openPos = positions.filter(p => p.setupUsed === h.name || p.setupUsed === h.id);
                    const openPnL = openPos.reduce((sum, p) => {
                      const q = quotes[p.symbol];
                      const last = q?.last ?? 0;
                      if (!last) return sum + (p.unrealizedPnL ?? 0);
                      const mult = p.direction === 'LONG' ? 1 : -1;
                      const lotSize = INSTRUMENTS[p.symbol]?.lotSize ?? 1;
                      return sum + (last - p.entryPrice) * mult * p.quantity * lotSize;
                    }, 0);
                    const openPnlColor = openPnL > 0.0001 ? 'text-emerald-600' : openPnL < -0.0001 ? 'text-red-500' : 'text-gray-400';
                    const fmtSmall = (n: number) => {
                      const abs = Math.abs(n);
                      const dp = abs > 0 && abs < 0.005 ? 4 : abs < 1 ? 2 : 0;
                      return (n >= 0 ? '+' : '-') + '$' + abs.toFixed(dp);
                    };

                    return (
                      <div className="border border-gray-100 rounded-lg overflow-hidden">
                        <div className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 border-b border-gray-100">
                          <TrendingUp className="w-3 h-3 text-gray-400" />
                          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Today</span>
                        </div>
                        <div className="grid grid-cols-6 divide-x divide-gray-100">
                          <div className="px-1.5 py-2 text-center">
                            <div className={`text-sm font-bold font-mono leading-none ${st.openCount > 0 ? 'text-emerald-600' : 'text-gray-400'}`}>{st.openCount}</div>
                            <div className="text-[10px] text-gray-400 mt-0.5">Open</div>
                          </div>
                          <div className="px-1.5 py-2 text-center">
                            <div className={`text-sm font-bold font-mono leading-none ${st.wins > 0 ? 'text-emerald-600' : 'text-gray-400'}`}>{st.wins}</div>
                            <div className="text-[10px] text-gray-400 mt-0.5">Wins</div>
                          </div>
                          <div className="px-1.5 py-2 text-center">
                            <div className={`text-sm font-bold font-mono leading-none ${st.winPct >= 60 ? 'text-emerald-600' : st.winPct >= 40 ? 'text-amber-500' : st.tradesTotal > 0 ? 'text-red-500' : 'text-gray-400'}`}>
                              {st.tradesTotal > 0 ? `${Math.round(st.winPct)}%` : '—'}
                            </div>
                            <div className="text-[10px] text-gray-400 mt-0.5">Win%</div>
                          </div>
                          <div className="px-1.5 py-2 text-center">
                            <div className={`text-sm font-bold font-mono leading-none ${st.losses > 0 ? 'text-red-500' : 'text-gray-400'}`}>{st.losses}</div>
                            <div className="text-[10px] text-gray-400 mt-0.5">Loss</div>
                          </div>
                          {/* Closed P&L */}
                          <div className="px-1.5 py-2 text-center">
                            <div className={`text-sm font-bold font-mono leading-none ${pnlPos ? 'text-emerald-600' : 'text-red-500'}`}>
                              {st.tradesTotal > 0 ? fmtSmall(st.totalPnL) : '—'}
                            </div>
                            <div className="text-[10px] text-gray-400 mt-0.5">Closed</div>
                          </div>
                          {/* Live unrealized P&L when open, otherwise avg hold time */}
                          <div className="px-1.5 py-2 text-center">
                            {st.openCount > 0 ? (
                              <>
                                <div className={`text-sm font-bold font-mono leading-none ${openPnlColor}`}>{fmtSmall(openPnL)}</div>
                                <div className="text-[10px] text-gray-400 mt-0.5">Live P&L</div>
                              </>
                            ) : (
                              <>
                                <div className="text-sm font-bold font-mono leading-none text-gray-600">{fmtHold(st.avgHoldMins)}</div>
                                <div className="text-[10px] text-gray-400 mt-0.5">Hold</div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* ORB context */}
                  {orb && (orb.orb15 || orb.orb30) && (
                    <div className="text-xs text-gray-400 bg-gray-50 rounded px-2 py-1.5 flex items-center gap-3 flex-wrap">
                      {orb.orb15 && <span>ORB15: <span className="text-green-600 font-mono">{orb.orb15.high.toFixed(2)}</span> / <span className="text-red-500 font-mono">{orb.orb15.low.toFixed(2)}</span></span>}
                      {orb.orb30 && <span>ORB30: <span className="text-green-600 font-mono">{orb.orb30.high.toFixed(2)}</span> / <span className="text-red-500 font-mono">{orb.orb30.low.toFixed(2)}</span></span>}
                    </div>
                  )}

                  {/* Footer */}
                  <div className="flex items-center justify-between pt-1 border-t border-gray-50">
                    <span className="text-xs text-gray-400">{(h.schedule ?? 'ALWAYS').replace(/_/g, ' ')} · {h.entryType ?? 'MARKET'}</span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => toggleAiCloser(h)}
                        title={h.aiCloserEnabled ? 'AI Closer ON — click to disable' : 'AI Closer OFF — click to enable'}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold border transition-colors ${
                          h.aiCloserEnabled
                            ? 'bg-violet-50 border-violet-200 text-violet-700 hover:bg-violet-100'
                            : 'bg-gray-50 border-gray-200 text-gray-400 hover:border-violet-200 hover:text-violet-500'
                        }`}
                      >
                        <BrainCircuit className="w-3 h-3" />
                        {h.aiCloserEnabled ? 'AI On' : 'AI Off'}
                      </button>

                      <span className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold border ${
                        h.autoExecute
                          ? masterKillSwitch
                            ? 'bg-red-50 border-red-200 text-red-500'
                            : 'bg-emerald-50 border-emerald-300 text-emerald-700'
                          : 'bg-gray-50 border-gray-200 text-gray-400'
                      }`}>
                        <Zap className="w-3 h-3" />
                        {h.autoExecute ? (masterKillSwitch ? 'KS Block' : 'Auto') : 'Manual'}
                      </span>

                      {(() => {
                        const pend = pendingExecutions.find(p => p.hunterId === h.id);
                        if (pend) {
                          return (
                            <PendingExecButton
                              pend={pend}
                              onExecute={executeHunterPending}
                            />
                          );
                        }
                        return null;
                      })()}

                      {h.status === 'COMPLETED' && h.completedPnL !== null && (
                        <span className={`text-xs font-mono font-bold ${h.completedPnL >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                          {h.completedPnL >= 0 ? '+' : ''}${h.completedPnL.toFixed(2)}
                        </span>
                      )}
                      <button
                        onClick={() => setDeepDiveHunter(h)}
                        className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold border border-gray-200 bg-gray-50 text-gray-500 hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 transition-colors"
                      >
                        <BarChart2 className="w-3 h-3" /> Deep Dive
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
                  })}
                </div>
              </div>
            ))}
        </div>
      )}

      {/* ── Archive Vault ── */}
      {archivedHunters.length > 0 && (
        <div className="mt-2">
          <button
            onClick={() => setShowArchive(v => !v)}
            className="w-full flex items-center justify-between px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl hover:bg-slate-100 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-slate-500" />
              <span className="text-sm font-semibold text-slate-700">Archive Vault</span>
              <span className="px-2 py-0.5 bg-slate-200 text-slate-600 text-xs font-bold rounded-full">
                {archivedHunters.length}
              </span>
              <span className="text-xs text-slate-400 ml-1">— retired hunters, not evaluated</span>
            </div>
            {showArchive
              ? <ChevronDown className="w-4 h-4 text-slate-400" />
              : <ChevronRight className="w-4 h-4 text-slate-400" />
            }
          </button>

          {showArchive && (
            <div className="mt-2 border border-slate-200 rounded-xl overflow-hidden">
              <div className="divide-y divide-slate-100">
                {archivedHunters.map(h => (
                  <div key={h.id} className="flex items-center gap-3 px-4 py-3 bg-white hover:bg-slate-50 transition-colors">
                    <Archive className="w-4 h-4 text-slate-300 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-600 text-sm">{h.name}</span>
                        <span className="font-mono text-xs text-slate-400">{h.symbol}</span>
                        <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${h.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                          {h.direction === 'LONG' ? '▲' : '▼'} {h.direction}
                        </span>
                        <span className="text-xs text-slate-400">{h.timeframe} · {(h.conditions ?? []).length} cond</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        onClick={() => restoreHunter(h)}
                        title="Restore to active fleet"
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded-lg transition-colors"
                      >
                        <ArchiveRestore className="w-3.5 h-3.5" /> Restore
                      </button>
                      <button
                        onClick={() => deleteHunter(h.id)}
                        title="Permanently delete"
                        className="p-1.5 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                <p className="text-xs text-slate-400">
                  Archived hunters are <strong>not evaluated</strong> — no guardrail alerts, no auto-execution. Restore to re-activate.
                </p>
                <span className="text-xs text-slate-400">{archivedHunters.length} archived</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* After-Hours Templates */}
      <HunterTemplates existingHunters={hunters} onDeployed={reloadHunters} />

      {/* Cross Signal Templates — 20 proactive setups */}
      <CrossHunterTemplates onDeploy={reloadHunters} />

      {/* Deep Dive Panel */}
      {deepDiveHunter && (
        <HunterDeepDive
          hunter={deepDiveHunter}
          onClose={() => setDeepDiveHunter(null)}
        />
      )}

      {/* ── Edit / Create Modal ── */}
      {showModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <div className="flex items-center gap-2">
                {duplicatingId
                  ? <Copy className="w-4 h-4 text-indigo-500" />
                  : editingHunter
                  ? <Edit2 className="w-4 h-4 text-blue-500" />
                  : <Plus className="w-4 h-4 text-green-500" />}
                <h2 className="font-bold text-gray-900">
                  {duplicatingId ? 'Duplicate Hunter' : editingHunter ? 'Edit Hunter' : 'New Hunter'}
                </h2>
                {duplicatingId && (
                  <span className="text-xs text-indigo-500 bg-indigo-50 border border-indigo-200 rounded px-2 py-0.5 font-medium">
                    Tweak &amp; save as new — identical settings will be rejected
                  </span>
                )}
              </div>
              <button onClick={() => { setShowModal(false); setDuplicatingId(null); }} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-md hover:bg-gray-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <FormRow label="Setup Name">
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400" placeholder="e.g. BTC VWAP Reclaim Long" />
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
                    <option value="1m">1m — tick-level (noisy, fast)</option>
                    <option value="5m">5m — scalp cross signals ★</option>
                    <option value="10m">10m — balanced cross signals ★</option>
                    <option value="15m">15m — trend cross signals ★</option>
                    <option value="1h">1h — macro signals</option>
                  </select>
                </FormRow>
              </div>

              {/* Conditions */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-sm font-semibold text-gray-700">Entry Conditions</label>
                  <button onClick={addCondition} className="text-xs text-blue-600 hover:text-blue-800 font-medium">+ Add Condition</button>
                </div>
                <p className="text-xs text-gray-400 mb-2">
                  ⚡ Cross alerts (EMA Cross, ATR Trend Change) evaluate on the <strong>timeframe</strong> selected above.
                </p>
                {form.conditions.map((c, i) => {
                  const ops = getOperatorsForType(c.type);
                  // Reset operator if it's not valid for the current type
                  const validOp = ops.some(o => o.value === c.operator) ? c.operator : ops[0]?.value ?? 'ABOVE';
                  return (
                    <div key={i} className="mb-2 p-2 bg-gray-50 rounded-lg border border-gray-200">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-xs font-bold text-blue-600 w-8 text-right shrink-0">{i === 0 ? 'IF' : 'AND'}</span>
                        {/* Condition type — grouped select */}
                        <select
                          value={c.type}
                          onChange={e => {
                            const newType = e.target.value;
                            const newOps = getOperatorsForType(newType);
                            setForm(f => ({
                              ...f,
                              conditions: f.conditions.map((cc, ci) => ci === i
                                ? { ...cc, type: newType as any, operator: newOps[0]?.value ?? 'ABOVE', value: undefined }
                                : cc
                              )
                            }));
                          }}
                          className="flex-1 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white font-medium"
                        >
                          {['Price vs Level', 'Momentum', 'EMA Cross Alerts', 'ATR Trend', 'Trend & Context'].map(group => (
                            <optgroup key={group} label={`── ${group} ──`}>
                              {CONDITION_TYPES.filter(ct => ct.group === group).map(ct => (
                                <option key={ct.value} value={ct.value}>{ct.label}</option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                        <button onClick={() => removeCondition(i)} className="p-1 text-gray-400 hover:text-red-500 shrink-0"><X className="w-3 h-3" /></button>
                      </div>
                      <div className="flex items-center gap-2 pl-10">
                        {/* Context-sensitive operator — hidden for ATR_TREND_DIRECTION which uses dedicated BULL/BEAR buttons */}
                        {c.type !== 'ATR_TREND_DIRECTION' && (
                          <select
                            value={validOp}
                            onChange={e => setForm(f => ({
                              ...f,
                              conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, operator: e.target.value } : cc)
                            }))}
                            className="flex-1 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white"
                          >
                            {ops.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        )}
                        {/* EMA selector for PRICE_VS_EMA */}
                        {c.type === 'PRICE_VS_EMA' && (
                          <select value={c.ema ?? 'EMA9'} onChange={e => setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, ema: e.target.value as any } : cc) }))}
                            className="w-20 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white">
                            <option value="EMA9">EMA 9</option>
                            <option value="EMA21">EMA 21</option>
                          </select>
                        )}
                        {/* SMA selector for PRICE_VS_SMA */}
                        {c.type === 'PRICE_VS_SMA' && (
                          <select value={c.sma ?? 'SMA50'} onChange={e => setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, sma: e.target.value as any } : cc) }))}
                            className="w-24 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 bg-white">
                            <option value="SMA50">SMA 50</option>
                            <option value="SMA200">SMA 200</option>
                          </select>
                        )}
                        {/* ATR_TREND_DIRECTION — dedicated BULL/BEAR toggle + TF chip buttons + ATR threshold */}
                        {c.type === 'ATR_TREND_DIRECTION' && (() => {
                          const activeTf  = c.conditionTimeframe ?? '5m';
                          const activeDir = c.operator === 'BEAR' ? 'BEAR' : 'BULL';
                          const atrVal    = c.atrMultiplier ?? 1.0;
                          const setDir = (dir: 'BULL' | 'BEAR') =>
                            setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, operator: dir } : cc) }));
                          const setTf = (tf: string) =>
                            setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, conditionTimeframe: tf as any } : cc) }));
                          const setAtrVal = (v: number | undefined) =>
                            setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, atrMultiplier: v } : cc) }));
                          return (
                            <div className="flex flex-col gap-2 w-full">
                              {/* Row 1: BULL/BEAR direction toggle + TF chip buttons */}
                              <div className="flex items-center gap-3 flex-wrap">
                                {/* Direction toggle */}
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest shrink-0">Direction:</span>
                                  <div className="flex rounded overflow-hidden border border-gray-300">
                                    <button
                                      type="button"
                                      onClick={() => setDir('BULL')}
                                      className={`px-3 py-1 text-xs font-bold transition-colors ${
                                        activeDir === 'BULL'
                                          ? 'bg-emerald-500 text-white'
                                          : 'bg-white text-gray-500 hover:bg-emerald-50 hover:text-emerald-700'
                                      }`}
                                    >▲ BULL</button>
                                    <button
                                      type="button"
                                      onClick={() => setDir('BEAR')}
                                      className={`px-3 py-1 text-xs font-bold transition-colors border-l border-gray-300 ${
                                        activeDir === 'BEAR'
                                          ? 'bg-red-500 text-white'
                                          : 'bg-white text-gray-500 hover:bg-red-50 hover:text-red-600'
                                      }`}
                                    >▼ BEAR</button>
                                  </div>
                                </div>
                                {/* TF chip buttons — 5m/10m/15m recommended (marked ★) */}
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest shrink-0">TF:</span>
                                  <div className="flex gap-1">
                                    {(['1m', '5m', '10m', '15m', '30m', '1h'] as const).map(tf => {
                                      const isRec    = tf === '5m' || tf === '10m' || tf === '15m' || tf === '30m';
                                      const isActive = activeTf === tf;
                                      return (
                                        <button
                                          key={tf}
                                          type="button"
                                          onClick={() => setTf(tf)}
                                          title={isRec ? `${tf} — recommended` : tf}
                                          className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors border ${
                                            isActive
                                              ? 'bg-blue-600 text-white border-blue-600'
                                              : isRec
                                                ? 'bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100'
                                                : 'bg-white text-gray-400 border-gray-200 hover:bg-gray-50'
                                          }`}
                                        >
                                          {tf}{isRec && !isActive && <span className="ml-0.5 text-[7px] opacity-60">★</span>}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                              {/* Row 2: ATR threshold — atr5 > atr14 × [value] (only applies when > 1.0) */}
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest shrink-0">ATR Threshold:</span>
                                <span className="text-[10px] text-gray-400 font-mono shrink-0">atr5 &gt; atr14 ×</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0.5"
                                  max="3.0"
                                  value={atrVal}
                                  onChange={e => setAtrVal(e.target.value === '' ? undefined : Number(e.target.value))}
                                  className="w-16 px-2 py-0.5 border border-blue-200 rounded text-xs focus:outline-none focus:border-blue-500 text-center font-mono font-bold text-blue-700 bg-blue-50"
                                />
                                <span className="text-[10px] text-gray-400 italic">
                                  {atrVal <= 1.0 ? 'direction only — no ATR filter' : atrVal <= 1.5 ? 'moderate expansion required' : 'strong momentum required'}
                                </span>
                                <span className={`ml-auto text-[10px] font-bold px-2 py-0.5 rounded border ${
                                  activeDir === 'BULL'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-red-50 text-red-600 border-red-200'
                                }`}>
                                  🎯 {activeDir} · {activeTf} · ×{atrVal}
                                </span>
                              </div>
                            </div>
                          );
                        })()}
                        {/* SUPERTREND / SUPERTREND_FLIP — RISING/FALLING toggle + TF chip buttons */}
                        {(c.type === 'SUPERTREND' || c.type === 'SUPERTREND_FLIP') && (() => {
                          const activeTf  = c.conditionTimeframe ?? '5m';
                          const activeDir = c.operator === 'FALLING' ? 'FALLING' : 'RISING';
                          const setDir = (dir: 'RISING' | 'FALLING') =>
                            setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, operator: dir } : cc) }));
                          const setTf = (tf: string) =>
                            setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, conditionTimeframe: tf as any } : cc) }));
                          return (
                            <div className="flex items-center gap-3 flex-wrap w-full">
                              {/* Direction toggle */}
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest shrink-0">Direction:</span>
                                <div className="flex rounded overflow-hidden border border-gray-300">
                                  <button
                                    type="button"
                                    onClick={() => setDir('RISING')}
                                    className={`px-3 py-1 text-xs font-bold transition-colors ${
                                      activeDir === 'RISING'
                                        ? 'bg-emerald-500 text-white'
                                        : 'bg-white text-gray-500 hover:bg-emerald-50 hover:text-emerald-700'
                                    }`}
                                  >▲ RISING</button>
                                  <button
                                    type="button"
                                    onClick={() => setDir('FALLING')}
                                    className={`px-3 py-1 text-xs font-bold transition-colors border-l border-gray-300 ${
                                      activeDir === 'FALLING'
                                        ? 'bg-red-500 text-white'
                                        : 'bg-white text-gray-500 hover:bg-red-50 hover:text-red-600'
                                    }`}
                                  >▼ FALLING</button>
                                </div>
                              </div>
                              {/* TF chip buttons */}
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold text-gray-500 uppercase tracking-widest shrink-0">TF:</span>
                                <div className="flex gap-1">
                                  {(['1m', '5m', '10m', '15m', '30m', '1h'] as const).map(tf => {
                                    const isRec    = tf === '5m' || tf === '10m' || tf === '15m' || tf === '30m';
                                    const isActive = activeTf === tf;
                                    return (
                                      <button
                                        key={tf}
                                        type="button"
                                        onClick={() => setTf(tf)}
                                        title={isRec ? `${tf} — recommended` : tf}
                                        className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors border ${
                                          isActive
                                            ? 'bg-teal-600 text-white border-teal-600'
                                            : isRec
                                              ? 'bg-teal-50 text-teal-600 border-teal-200 hover:bg-teal-100'
                                              : 'bg-white text-gray-400 border-gray-200 hover:bg-gray-50'
                                        }`}
                                      >
                                        {tf}{isRec && !isActive && <span className="ml-0.5 text-[7px] opacity-60">★</span>}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                              <span className={`ml-auto text-[10px] font-bold px-2 py-0.5 rounded border ${
                                activeDir === 'RISING'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-red-50 text-red-600 border-red-200'
                              }`}>
                                📈 {activeDir} · {activeTf}
                              </span>
                            </div>
                          );
                        })()}
                        {/* Numeric value for RSI / ATR / Volume Spike */}
                        {needsValueInput(c.type) && (
                          <input
                            type="number"
                            value={c.value != null && c.value !== 0 ? c.value : ''}
                            onChange={e => {
                              const raw = e.target.value;
                              const num = raw === '' ? undefined : Number(raw);
                              setForm(f => ({ ...f, conditions: f.conditions.map((cc, ci) => ci === i ? { ...cc, value: num } : cc) }));
                            }}
                            className="w-20 px-2 py-1 border border-gray-200 rounded text-xs focus:outline-none focus:border-blue-400 text-center"
                            placeholder={c.type === 'RSI' ? '50' : c.type === 'VOLUME_SPIKE' ? '1.5×' : 'val'}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
                {form.conditions.length === 0 && (
                  <p className="text-xs text-amber-600 bg-amber-50 rounded px-2 py-1.5">
                    ⚠️ No conditions — hunter will never auto-trigger. Add at least one condition.
                  </p>
                )}
              </div>

              {/* Risk params */}
              <div className="grid grid-cols-4 gap-2">
                {[
                  { key: 'target1Ticks', label: 'Target 1 (tks)' },
                  { key: 'target2Ticks', label: 'Target 2 (tks)' },
                  { key: 'stopTicks',    label: 'Stop (tks)' },
                  { key: 'trailingStopTicks', label: 'Trail (tks)' },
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
                    {['MARKET', 'LIMIT', 'STOP_LIMIT'].map(t => <option key={t} value={t}>{t.replace('_', '-')}</option>)}
                  </select>
                </FormRow>
                <FormRow label="Schedule">
                  <select value={form.schedule} onChange={e => setForm(f => ({ ...f, schedule: e.target.value as any }))}
                    className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                    <option value="ALWAYS">ALWAYS (24/7)</option>
                    <option value="ASIA_ONLY">ASIA ONLY (00:00–04:00 UTC)</option>
                    <option value="LONDON_ONLY">LONDON ONLY (07:00–09:00 UTC)</option>
                    <option value="NY_ONLY">NY ONLY (13:00–16:00 UTC)</option>
                    <option value="OVERNIGHT_ONLY">OVERNIGHT (quiet hours)</option>
                  </select>
                </FormRow>
              </div>

              {/* AI Closer toggle */}
              <div className="flex items-center justify-between bg-violet-50 border border-violet-200 rounded-xl px-4 py-3">
                <div className="flex items-center gap-2">
                  <BrainCircuit className="w-4 h-4 text-violet-600" />
                  <div>
                    <div className="text-sm font-semibold text-violet-800">AI Closer Managed</div>
                    <div className="text-xs text-violet-500">AI Closer will monitor this hunter's positions with market-context signals</div>
                  </div>
                </div>
                <button
                  onClick={() => setForm(f => ({ ...f, aiCloserEnabled: !f.aiCloserEnabled }))}
                  className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ${form.aiCloserEnabled ? 'bg-violet-600' : 'bg-gray-300'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.aiCloserEnabled ? 'translate-x-5' : ''}`} />
                </button>
              </div>

              {/* Auto-Execute settings */}
              <div className={`border-2 rounded-xl px-4 py-3 space-y-3 ${form.autoExecute ? 'bg-emerald-50 border-emerald-300' : 'bg-gray-50 border-gray-200'}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Zap className={`w-4 h-4 ${form.autoExecute ? 'text-emerald-600' : 'text-gray-400'}`} />
                    <div>
                      <div className={`text-sm font-semibold ${form.autoExecute ? 'text-emerald-800' : 'text-gray-700'}`}>Auto-Execute on Trigger</div>
                      <div className={`text-xs ${form.autoExecute ? 'text-emerald-600' : 'text-gray-400'}`}>
                        {form.autoExecute
                          ? 'Paper order fires immediately when all conditions pass + guardrails clear'
                          : 'OFF — you get a 3-minute window to manually execute when triggered'}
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
                    value={form.executionMode}
                    onChange={e => setForm(f => ({ ...f, executionMode: e.target.value as any }))}
                    className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white"
                  >
                    <option value="PAPER_INTERNAL">PAPER_INTERNAL — Supabase simulator (instant fill)</option>
                    <option value="COINBASE_PAPER">COINBASE_PAPER — Coinbase Advanced Trade paper account</option>
                    <option value="COINBASE_LIVE">COINBASE_LIVE — Coinbase Advanced Trade live account (real money!)</option>
                  </select>
                  <p className="text-xs text-gray-400 mt-1">
                    PAPER_INTERNAL = instant mock fill (no API key needed). COINBASE_PAPER/LIVE = routes real orders via Coinbase Advanced Trade API.
                  </p>
                </div>
              </div>
            </div>

            {/* Modal footer — Archive button on left, Save/Cancel on right */}
            <div className="flex items-center justify-between px-5 py-4 border-t border-gray-100">
              {editingHunter ? (
                <button
                  onClick={() => archiveHunter(editingHunter.id, editingHunter.name)}
                  className="flex items-center gap-2 px-4 py-2 border border-slate-200 text-slate-500 hover:bg-slate-50 hover:border-slate-300 rounded-lg text-sm font-medium transition-colors"
                  title="Move to Archive Vault — hunter stops evaluating but is preserved"
                >
                  <Archive className="w-4 h-4" /> Archive Hunter
                </button>
              ) : (
                <div />
              )}
              <div className="flex items-center gap-3">
                <button
                  onClick={() => { setShowModal(false); setDuplicatingId(null); }}
                  className="px-4 py-2 border border-gray-200 text-gray-600 rounded-lg text-sm font-medium hover:bg-gray-50"
                >Cancel</button>
                <button onClick={saveHunter} className={`px-5 py-2 text-white rounded-lg text-sm font-semibold ${
                  duplicatingId ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-blue-600 hover:bg-blue-700'
                }`}>
                  {duplicatingId ? '📋 Save as New Hunter' : editingHunter ? 'Update Hunter' : 'Create Hunter'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FormRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-gray-500 font-medium mb-1">{label}</label>
      {children}
    </div>
  );
}

// ─── Per-hunter today stats ────────────────────────────────────────────────────

function fmtHold(mins: number): string {
  if (mins === 0) return '—';
  if (mins < 60) return `${Math.round(mins)}m`;
  return `${Math.floor(mins / 60)}h ${Math.round(mins % 60)}m`;
}

function getHunterTodayStats(h: HunterSetup, trades: Trade[], positions: Position[]) {
  const today = new Date().toDateString();
  const todayTrades = trades.filter(t =>
    new Date(t.exitTime).toDateString() === today &&
    (t.setupUsed === h.name || t.setupUsed === h.id)
  );
  const openPositions = positions.filter(p =>
    p.setupUsed === h.name || p.setupUsed === h.id
  );
  // Use deriveTradePnL so display is correct for trades stored before lot-size fix
  const wins     = todayTrades.filter(t => deriveTradePnL(t) > 0).length;
  const losses   = todayTrades.length - wins;
  const totalPnL = todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0);
  const avgHoldMins = todayTrades.length > 0
    ? todayTrades.reduce((s, t) => s + t.durationMins, 0) / todayTrades.length
    : 0;
  return {
    openCount:   openPositions.length,
    tradesTotal: todayTrades.length,
    wins,
    losses,
    winPct: todayTrades.length > 0 ? (wins / todayTrades.length) * 100 : 0,
    totalPnL,
    avgHoldMins,
    hasActivity: openPositions.length > 0 || todayTrades.length > 0,
  };
}
