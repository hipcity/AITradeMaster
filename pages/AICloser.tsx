import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  RefreshCw, Bell, BellOff, X, Brain, Activity, TrendingUp, TrendingDown,
  ShieldCheck, ShieldOff, Zap, Eye, ScrollText, Filter, ChevronDown, ChevronUp,
  TrendingUp as Trail, Lock, Target as TargetIcon, AlertTriangle, FlaskConical,
} from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import { useMarketData } from '../context/MarketDataContext';
import { computeAICloserSignal } from '../lib/hunterEngine';
import { INSTRUMENTS, formatPrice, deriveTradePnL } from '../data/instruments';
import type { Position, Trade, TapeEvent } from '../types/futures';

function formatPnL(n: number) {
  const abs = Math.abs(n);
  const dp = abs > 0 && abs < 0.005 ? 4 : 2;
  return (n >= 0 ? '+' : '') + '$' + abs.toFixed(dp);
}
function fmtDuration(mins: number) {
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

// ─── AI Action Log helpers ─────────────────────────────────────────────────────

type AILogCategory = 'TRAIL' | 'BREAK_EVEN' | 'TARGET_EXT' | 'AI_TIGHTEN' | 'AI_CLOSE' | 'AI_SCALE' | 'STOP_HIT' | 'TARGET_HIT';

interface AILogEntry {
  event: TapeEvent;
  category: AILogCategory;
  badge: string;
  badgeColor: string;    // text color class
  badgeBg: string;       // bg class
  badgeBorder: string;   // border class
  icon: string;
}

function categorize(e: TapeEvent): AILogEntry | null {
  const d = e.details ?? '';

  if (e.type === 'SESSION_INFO') {
    if (d.startsWith('🔒 Break-even lock') || d.startsWith('🔒 B/E') || d.includes('Break-even')) {
      return { event: e, category: 'BREAK_EVEN', badge: 'BREAK-EVEN LOCK', icon: '🔒',
        badgeColor: 'text-sky-700', badgeBg: 'bg-sky-50', badgeBorder: 'border-sky-200' };
    }
    if (d.startsWith('📈 Trail stop') || d.startsWith('📉 Trail stop') || d.includes('Trail stop')) {
      return { event: e, category: 'TRAIL', badge: 'TRAIL STOP MOVED', icon: '📈',
        badgeColor: 'text-indigo-700', badgeBg: 'bg-indigo-50', badgeBorder: 'border-indigo-200' };
    }
    if (d.startsWith('🎯 Target extended') || d.includes('Target extended') || d.includes('target extended')) {
      return { event: e, category: 'TARGET_EXT', badge: 'TARGET EXTENDED', icon: '🎯',
        badgeColor: 'text-emerald-700', badgeBg: 'bg-emerald-50', badgeBorder: 'border-emerald-200' };
    }
  }

  if (e.type === 'AI_SIGNAL') {
    if (d.includes('AI TIGHTEN STOP') || d.includes('TIGHTEN STOP')) {
      return { event: e, category: 'AI_TIGHTEN', badge: 'AI TIGHTEN STOP', icon: '🤖',
        badgeColor: 'text-amber-700', badgeBg: 'bg-amber-50', badgeBorder: 'border-amber-200' };
    }
    if (d.includes('AI SCALE OUT') || d.includes('SCALE OUT') || d.includes('SCALE_OUT')) {
      return { event: e, category: 'AI_SCALE', badge: 'AI SCALE-OUT', icon: '📤',
        badgeColor: 'text-orange-700', badgeBg: 'bg-orange-50', badgeBorder: 'border-orange-200' };
    }
    if (d.includes('AI CLOSE') || d.includes('CLOSE_NOW')) {
      return { event: e, category: 'AI_CLOSE', badge: 'AI CLOSED', icon: '🤖',
        badgeColor: 'text-red-700', badgeBg: 'bg-red-50', badgeBorder: 'border-red-200' };
    }
    // Fallthrough — other AI signals (still show them)
    return { event: e, category: 'AI_TIGHTEN', badge: 'AI ACTION', icon: '🤖',
      badgeColor: 'text-violet-700', badgeBg: 'bg-violet-50', badgeBorder: 'border-violet-200' };
  }

  if (e.type === 'POSITION_CLOSED') {
    if (d.startsWith('⛔ STOP HIT') || d.includes('STOP HIT')) {
      return { event: e, category: 'STOP_HIT', badge: 'STOP HIT', icon: '⛔',
        badgeColor: 'text-red-700', badgeBg: 'bg-red-50', badgeBorder: 'border-red-200' };
    }
    if (d.startsWith('🎯 TARGET HIT') || d.includes('TARGET HIT')) {
      return { event: e, category: 'TARGET_HIT', badge: 'TARGET HIT', icon: '🎯',
        badgeColor: 'text-green-700', badgeBg: 'bg-green-50', badgeBorder: 'border-green-200' };
    }
    if (d.includes('AI CLOSER') || d.includes('AI_CLOSER')) {
      return { event: e, category: 'AI_CLOSE', badge: 'AI CLOSED', icon: '🤖',
        badgeColor: 'text-red-700', badgeBg: 'bg-red-50', badgeBorder: 'border-red-200' };
    }
  }

  return null;
}

function isAIRelevantEvent(e: TapeEvent): boolean {
  return categorize(e) !== null;
}

function relativeTime(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60)  return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60)  return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

function absTime(ts: string): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

type FilterTab = 'ALL' | 'STOP_MOVES' | 'CLOSES' | 'TRAIL';
const FILTER_TABS: { key: FilterTab; label: string }[] = [
  { key: 'ALL',        label: 'All Actions' },
  { key: 'STOP_MOVES', label: 'Stop Adjustments' },
  { key: 'CLOSES',     label: 'Closes' },
  { key: 'TRAIL',      label: 'Trail / B/E' },
];

const STOP_MOVE_CATS: AILogCategory[] = ['TRAIL', 'BREAK_EVEN', 'AI_TIGHTEN'];
const CLOSE_CATS:    AILogCategory[] = ['AI_CLOSE', 'STOP_HIT', 'TARGET_HIT', 'AI_SCALE'];
const TRAIL_CATS:    AILogCategory[] = ['TRAIL', 'BREAK_EVEN', 'TARGET_EXT'];

// ─── Main component ────────────────────────────────────────────────────────────

export default function AICloser() {
  const {
    indicators, orbLevels, quotes,
    sessionMinute, isRTHNow, isPolling, lastUpdateTime,
    aiCloserSettings, isLive, wsState,
    liveAISignals, autoCloseCount,
    masterKillSwitch,
  } = useMarketData();

  const [positions, setPositions]   = useState<Position[]>([]);
  const [trades, setTrades]         = useState<Trade[]>([]);
  const [loading, setLoading]       = useState(true);
  const [ignored, setIgnored]       = useState<Set<string>>(new Set());

  // ── AI Action Log state ────────────────────────────────────────────────────
  const [tapeEvents, setTapeEvents]         = useState<TapeEvent[]>([]);
  const [tapeLoading, setTapeLoading]       = useState(false);
  const [filterTab, setFilterTab]           = useState<FilterTab>('ALL');
  const [logExpanded, setLogExpanded]       = useState(true);
  const [showDetails, setShowDetails]       = useState<Set<string>>(new Set());
  const [showXRPAnalysis, setShowXRPAnalysis] = useState(false);

  const load = useCallback(async () => {
    try {
      const [pos, trd] = await Promise.all([api.getPositions(), api.getTrades()]);
      setPositions(pos);
      setTrades(trd);
    } catch (err) { console.error('AI Closer load err:', err); }
    setLoading(false);
  }, []);

  const loadTape = useCallback(async () => {
    setTapeLoading(true);
    try {
      const events = await api.getTapeEvents(300);
      setTapeEvents(events);
    } catch (err) { console.error('AI Closer tape load err:', err); }
    setTapeLoading(false);
  }, []);

  useEffect(() => { load(); loadTape(); }, [load, loadTape]);

  // Auto-refresh positions every 5s
  useEffect(() => {
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  // Refresh tape every 15s AND whenever autoCloseCount changes (new action taken)
  useEffect(() => {
    const t = setInterval(loadTape, 15_000);
    return () => clearInterval(t);
  }, [loadTape]);
  useEffect(() => {
    if (autoCloseCount > 0) loadTape();
  }, [autoCloseCount, loadTape]);

  // ── Filtered log entries ───────────────────────────────────────────────────
  const logEntries = useMemo<AILogEntry[]>(() => {
    const aiEvents = tapeEvents
      .filter(isAIRelevantEvent)
      .map(e => categorize(e)!)
      .filter(Boolean);

    if (filterTab === 'ALL')        return aiEvents;
    if (filterTab === 'STOP_MOVES') return aiEvents.filter(e => STOP_MOVE_CATS.includes(e.category));
    if (filterTab === 'CLOSES')     return aiEvents.filter(e => CLOSE_CATS.includes(e.category));
    if (filterTab === 'TRAIL')      return aiEvents.filter(e => TRAIL_CATS.includes(e.category));
    return aiEvents;
  }, [tapeEvents, filterTab]);

  // Counts for filter badges
  const countAll       = useMemo(() => tapeEvents.filter(isAIRelevantEvent).length, [tapeEvents]);
  const countStops     = useMemo(() => logEntries.filter !== undefined
    ? tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e && STOP_MOVE_CATS.includes(e.category)).length
    : 0, [tapeEvents]);
  const countCloses    = useMemo(() =>
    tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e && CLOSE_CATS.includes(e.category)).length,
    [tapeEvents]);
  const countTrail     = useMemo(() =>
    tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e && TRAIL_CATS.includes(e.category)).length,
    [tapeEvents]);
  const tabCounts: Record<FilterTab, number> = {
    ALL: countAll, STOP_MOVES: countStops, CLOSES: countCloses, TRAIL: countTrail,
  };

  const toggleDetails = (id: string) =>
    setShowDetails(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const closePosition = async (id: string) => {
    try {
      const result = await api.closePosition(id);
      toast.success(`Position closed — ${formatPnL(result.realizedPnL)}`);
      load();
    } catch (err: any) { toast.error(err.message); }
  };

  const todayTrades  = trades.filter(t => new Date(t.exitTime).toDateString() === new Date().toDateString());
  const wins         = todayTrades.filter(t => deriveTradePnL(t) > 0);
  const losses       = todayTrades.filter(t => deriveTradePnL(t) <= 0);
  const totalPnL     = todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0);
  const avgWin       = wins.length   ? wins.reduce((s, t)   => s + deriveTradePnL(t), 0) / wins.length   : 0;
  const avgLoss      = losses.length ? losses.reduce((s, t) => s + deriveTradePnL(t), 0) / losses.length : 0;
  const profitFactor = Math.abs(avgLoss) > 0 ? avgWin / Math.abs(avgLoss) : wins.length > 0 ? 99 : 0;

  const isAutoMode  = aiCloserSettings?.mode === 'AUTO_EXECUTE';
  const isEnabled   = aiCloserSettings?.globalEnabled !== false;
  const aiClosedToday = todayTrades.filter(t => t.exitReason === 'AI_CLOSER').length;

  // Count stop-moves in today's tape
  const todayStr = new Date().toDateString();
  const todayStopMoves = useMemo(() =>
    tapeEvents
      .filter(e => new Date(e.timestamp).toDateString() === todayStr)
      .filter(isAIRelevantEvent)
      .map(e => categorize(e)!)
      .filter(e => e && STOP_MOVE_CATS.includes(e.category)).length,
    [tapeEvents, todayStr]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <RefreshCw className="w-6 h-6 text-blue-500 animate-spin mr-2" />
        <span className="text-gray-500">Loading AI Closer...</span>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">🤖 AI Closer</h1>
          <p className="text-sm text-gray-500">
            Automated position management — stop/target monitoring, AI exit signals, trailing stops
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
            isLive ? 'bg-green-50 border-green-200 text-green-700' :
            isRTHNow ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-gray-50 border-gray-200 text-gray-400'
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
          <button onClick={() => { load(); loadTape(); }} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ── System Status Banner ── */}
      <div className={`rounded-xl border-2 px-5 py-4 flex items-center gap-4 ${
        isAutoMode && isEnabled
          ? 'bg-emerald-50 border-emerald-300'
          : isEnabled
            ? 'bg-blue-50 border-blue-200'
            : 'bg-gray-50 border-gray-200'
      }`}>
        <div className="flex items-center gap-3 flex-1">
          <div className={`p-2 rounded-lg ${isAutoMode && isEnabled ? 'bg-emerald-100' : isEnabled ? 'bg-blue-100' : 'bg-gray-100'}`}>
            {isAutoMode && isEnabled ? <Zap className="w-5 h-5 text-emerald-600" /> : <Eye className="w-5 h-5 text-blue-600" />}
          </div>
          <div>
            <div className={`font-bold text-sm ${isAutoMode && isEnabled ? 'text-emerald-800' : isEnabled ? 'text-blue-800' : 'text-gray-600'}`}>
              {isAutoMode && isEnabled ? '⚡ AUTO-EXECUTE Mode — Positions auto-managed' :
               isEnabled ? '👁️ SIGNAL ONLY Mode — Signals displayed, manual action required' :
               '⏸️ AI Closer Disabled'}
            </div>
            <div className={`text-xs mt-0.5 ${isAutoMode && isEnabled ? 'text-emerald-600' : isEnabled ? 'text-blue-600' : 'text-gray-400'}`}>
              {isAutoMode && isEnabled
                ? `Stop/target hits auto-close · AI CLOSE_NOW fires automatically · ${autoCloseCount} auto-actions this session`
                : isEnabled
                  ? 'AI signals fire as alerts — you decide when to close. Change to AUTO_EXECUTE in Settings → AI Closer.'
                  : 'Enable AI Closer in Settings to activate position monitoring.'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-center px-3">
            <div className="text-lg font-bold font-mono text-gray-900">{positions.length}</div>
            <div className="text-xs text-gray-400">Watching</div>
          </div>
          <div className="text-center px-3">
            <div className="text-lg font-bold font-mono text-violet-600">{autoCloseCount}</div>
            <div className="text-xs text-gray-400">Auto-Acts</div>
          </div>
          <div className="text-center px-3">
            <div className="text-lg font-bold font-mono text-blue-600">{aiClosedToday}</div>
            <div className="text-xs text-gray-400">AI Closes</div>
          </div>
          <div className="text-center px-3">
            <div className={`text-lg font-bold font-mono ${todayStopMoves > 0 ? 'text-amber-600' : 'text-gray-400'}`}>{todayStopMoves}</div>
            <div className="text-xs text-gray-400">Stop Moves</div>
          </div>
        </div>
      </div>

      {/* Position Cards */}
      {positions.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 py-12 text-center">
          <div className="text-4xl mb-3">🤖</div>
          <p className="text-gray-500 text-sm font-medium">No open positions to monitor</p>
          <p className="text-gray-400 text-xs mt-1">
            {isAutoMode
              ? 'Positions opened by auto-execute hunters will appear here with live AI monitoring'
              : 'Open a position via Hunter Trader to see AI signals here'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          {positions.map(pos => {
            const ind = indicators[pos.symbol];
            const orb = orbLevels[pos.symbol] ?? { orb15: null, orb30: null, orb45: null, orb60: null, isComplete15: false, isComplete30: false, isComplete45: false, isComplete60: false };
            const liveQuote = quotes[pos.symbol];

            const sig = liveAISignals[pos.id] ?? (ind
              ? computeAICloserSignal(pos, ind, orb, sessionMinute, aiCloserSettings ?? undefined)
              : null);

            const isIgnored = ignored.has(pos.id);
            const inst      = INSTRUMENTS[pos.symbol];
            const currentPrice = liveQuote?.last ?? pos.currentPrice ?? pos.entryPrice;
            const priceDiff = currentPrice - pos.entryPrice;
            const mult      = pos.direction === 'LONG' ? 1 : -1;
            const lotSize   = inst?.lotSize ?? 1;
            const pnl       = liveQuote?.last
              ? priceDiff * mult * pos.quantity * lotSize
              : (pos.unrealizedPnL ?? 0);
            const ticks     = inst
              ? (priceDiff / inst.tickSize) * mult
              : (pos.unrealizedTicks ?? 0);
            const stopTicks   = inst ? Math.abs((pos.entryPrice - pos.stopPrice) / inst.tickSize) : 0;
            const targetTicks = inst ? Math.abs((pos.targetPrice - pos.entryPrice) / inst.tickSize) : 0;

            const totalRange  = Math.abs(pos.targetPrice - pos.stopPrice);
            const posProgress = totalRange > 0
              ? ((currentPrice - pos.stopPrice) / totalRange) * 100
              : 50;

            // Recent actions for THIS position's symbol from today's tape
            const posRecentActions = tapeEvents
              .filter(e => e.symbol === pos.symbol && isAIRelevantEvent(e))
              .slice(0, 3)
              .map(e => categorize(e)!);

            return (
              <div key={pos.id} className={`bg-white rounded-xl border-2 ${isIgnored ? 'border-gray-200 opacity-60' : (sig?.border ?? 'border-gray-200')} overflow-hidden`}>
                {/* Position header */}
                <div className={`px-4 py-3 flex items-center justify-between ${isIgnored ? 'bg-gray-50' : (sig?.bg ?? 'bg-gray-50')}`}>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-gray-900">{pos.symbol}</span>
                    <span className={`px-2 py-0.5 rounded text-white text-xs font-bold ${pos.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>
                      {pos.direction === 'LONG' ? '▲' : '▼'} {pos.direction}
                    </span>
                    <span className="text-xs text-gray-500">{pos.quantity} ct</span>
                    {pos.setupUsed && (
                      <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded">{pos.setupUsed}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-400">{fmtDuration(pos.durationMins ?? 0)}</span>
                    {isAutoMode && isEnabled && (
                      <span className="flex items-center gap-1 text-xs font-semibold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">
                        <Zap className="w-3 h-3" /> Auto
                      </span>
                    )}
                    {!isIgnored && (
                      <button onClick={() => setIgnored(s => { const n = new Set(s); n.add(pos.id); return n; })} className="p-1 text-gray-400 hover:text-gray-600">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-4 space-y-3">
                  {/* Price row */}
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div>
                      <div className="text-xs text-gray-400 mb-0.5">Entry</div>
                      <div className="font-mono text-sm font-semibold text-gray-900">{formatPrice(pos.entryPrice, pos.symbol)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-400 mb-0.5">Current</div>
                      <div className="font-mono text-sm font-semibold text-gray-900">{formatPrice(currentPrice, pos.symbol)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-400 mb-0.5">Unrlzd P&L</div>
                      <div className={`font-mono text-sm font-bold ${pnl >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                        {formatPnL(pnl)}
                      </div>
                    </div>
                  </div>

                  {/* Stop → Target progress bar */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-red-500 font-mono">Stop {formatPrice(pos.stopPrice, pos.symbol)}</span>
                      <span className="text-green-600 font-mono">Target {formatPrice(pos.targetPrice, pos.symbol)}</span>
                    </div>
                    <div className="h-2 bg-gray-100 rounded-full overflow-hidden relative">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          posProgress > 60 ? 'bg-green-400' : posProgress > 40 ? 'bg-amber-400' : 'bg-red-400'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, posProgress))}%` }}
                      />
                    </div>
                  </div>

                  {/* Tick metrics */}
                  <div className="grid grid-cols-3 gap-2 text-center bg-gray-50 rounded-lg p-2">
                    <div>
                      <div className="text-xs text-gray-400">Ticks</div>
                      <div className={`font-mono text-xs font-bold ${ticks >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                        {ticks >= 0 ? '+' : ''}{ticks.toFixed(1)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-400">To Stop</div>
                      <div className="font-mono text-xs font-semibold text-red-500">{stopTicks.toFixed(0)} tk</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-400">To Target</div>
                      <div className="font-mono text-xs font-semibold text-green-600">{targetTicks.toFixed(0)} tk</div>
                    </div>
                  </div>

                  {/* Live market context panel */}
                  {ind && !isIgnored && (
                    <div className="bg-gray-50 rounded-lg p-2.5 grid grid-cols-4 gap-2 text-center text-xs">
                      <div>
                        <div className="text-gray-400">VWAP</div>
                        <div className={`font-mono font-semibold ${currentPrice > ind.vwap ? 'text-green-600' : 'text-red-500'}`}>
                          {currentPrice > ind.vwap ? 'Above' : 'Below'}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">RSI</div>
                        <div className={`font-mono font-semibold ${ind.rsi14 > 70 ? 'text-red-500' : ind.rsi14 < 30 ? 'text-green-600' : 'text-gray-700'}`}>
                          {ind.rsi14.toFixed(0)}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">Trend</div>
                        <div className={`font-semibold ${ind.trend === 'BULLISH' ? 'text-green-600' : ind.trend === 'BEARISH' ? 'text-red-500' : 'text-gray-500'}`}>
                          {ind.trend === 'BULLISH' ? '↑ Bull' : ind.trend === 'BEARISH' ? '↓ Bear' : '→ Flat'}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">MACD</div>
                        <div className={`font-semibold ${ind.macdHistogram > 0 ? 'text-green-600' : 'text-red-500'}`}>
                          {ind.macdHistogram > 0 ? '↑ Pos' : '↓ Neg'}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">ST</div>
                        <div className={`font-semibold ${ind.supertrendDirection === 'RISING' ? 'text-green-600' : 'text-red-500'}`}>
                          {ind.supertrendDirection === 'RISING' ? '▲ Rise' : '▼ Fall'}{ind.supertrendFlipped ? ' ⚡' : ''}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ORB levels if available */}
                  {orb.orb15 && !isIgnored && (
                    <div className="text-xs text-gray-500 bg-gray-50 rounded px-2.5 py-1.5 flex items-center gap-4 flex-wrap">
                      <span className="font-medium text-gray-600">ORB Levels:</span>
                      {orb.orb15 && <span>15m: <b className="text-green-600">{orb.orb15.high.toFixed(2)}</b> / <b className="text-red-500">{orb.orb15.low.toFixed(2)}</b></span>}
                      {orb.orb30 && <span>30m: <b className="text-green-600">{orb.orb30.high.toFixed(2)}</b> / <b className="text-red-500">{orb.orb30.low.toFixed(2)}</b></span>}
                    </div>
                  )}

                  {/* AI Signal */}
                  {!isIgnored && sig && isEnabled && (
                    <div className={`rounded-lg border p-3 ${sig.bg} ${sig.border}`}>
                      <div className="flex items-center justify-between mb-1.5">
                        <div className="flex items-center gap-2">
                          <span className="text-base">{sig.emoji}</span>
                          <span className={`text-sm font-bold ${sig.color}`}>{sig.label}</span>
                          {isAutoMode && sig.rec !== 'HOLD' && (
                            <span className="text-xs bg-white/60 px-1.5 py-0.5 rounded font-semibold text-emerald-700">
                              ⚡ Auto-acting
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <Brain className={`w-3 h-3 ${sig.color}`} />
                          <span className={`text-xs font-semibold ${sig.color}`}>{sig.confidence}% confidence</span>
                        </div>
                      </div>
                      <p className={`text-xs leading-relaxed ${sig.color} mb-2`}>{sig.reason}</p>
                      {sig.contextNotes.length > 0 && (
                        <div className="space-y-0.5 border-t border-current border-opacity-20 pt-2 mt-1">
                          {sig.contextNotes.slice(0, 4).map((note, i) => (
                            <div key={i} className={`text-xs ${sig.color} opacity-80`}>· {note}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* No indicators yet */}
                  {!ind && !isIgnored && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-700">
                      ⚡ Building indicator data — signals will appear as minute bars accumulate (needs ≥14 bars)
                    </div>
                  )}

                  {/* Recent AI actions for this symbol (mini inline log) */}
                  {posRecentActions.length > 0 && !isIgnored && (
                    <div className="rounded-lg border border-gray-100 bg-gray-50 px-2.5 py-2 space-y-1">
                      <div className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Recent AI Actions on {pos.symbol}</div>
                      {posRecentActions.map((entry, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <span className="text-xs">{entry.icon}</span>
                          <span className={`text-[10px] font-bold px-1 rounded ${entry.badgeBg} ${entry.badgeColor}`}>{entry.badge}</span>
                          <span className="text-[10px] text-gray-500 truncate flex-1">{entry.event.details.replace(/^[^\w]+ /, '')}</span>
                          <span className="text-[10px] text-gray-400 shrink-0">{relativeTime(entry.event.timestamp)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Action buttons */}
                  <div className="flex gap-2">
                    <button
                      onClick={() => closePosition(pos.id)}
                      className="flex-1 py-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-semibold rounded-lg transition-colors"
                    >
                      Close Position
                    </button>
                    <button className="flex-1 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold rounded-lg transition-colors">
                      Scale 50%
                    </button>
                    <button className="flex-1 py-1.5 bg-gray-50 hover:bg-gray-100 text-gray-700 text-xs font-semibold rounded-lg transition-colors">
                      Move Stop
                    </button>
                    {isIgnored && (
                      <button
                        onClick={() => setIgnored(s => { const n = new Set(s); n.delete(pos.id); return n; })}
                        className="px-2 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-500 text-xs font-semibold rounded-lg"
                      >
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          AI ACTION TAPE — full log of every stop move, close, trail, etc.
          ═══════════════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-xl border-2 border-gray-200 overflow-hidden">
        {/* Log header */}
        <div className="flex items-center justify-between px-5 py-3 bg-gray-900 border-b border-gray-700">
          <div className="flex items-center gap-2.5">
            <ScrollText className="w-4 h-4 text-gray-400" />
            <span className="text-white font-bold text-sm">🤖 AI Action Tape</span>
            <span className="px-2 py-0.5 bg-gray-700 text-gray-300 text-xs font-bold rounded-full">
              {countAll} actions
            </span>
            {tapeLoading && <RefreshCw className="w-3 h-3 text-gray-400 animate-spin" />}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500">Refreshes every 15s · updates on auto-action</span>
            <button
              onClick={loadTape}
              title="Refresh tape"
              className="p-1 text-gray-400 hover:text-white rounded"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setLogExpanded(v => !v)}
              className="p-1 text-gray-400 hover:text-white rounded"
            >
              {logExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {logExpanded && (
          <>
            {/* Filter tabs */}
            <div className="flex items-center gap-0 border-b border-gray-100 px-1">
              {FILTER_TABS.map(tab => (
                <button
                  key={tab.key}
                  onClick={() => setFilterTab(tab.key)}
                  className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                    filterTab === tab.key
                      ? 'border-blue-500 text-blue-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {tab.label}
                  {tabCounts[tab.key] > 0 && (
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                      filterTab === tab.key ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-500'
                    }`}>
                      {tabCounts[tab.key]}
                    </span>
                  )}
                </button>
              ))}

              {/* Legend — visible only on ALL tab */}
              {filterTab === 'ALL' && (
                <div className="ml-auto flex items-center gap-2 pr-2">
                  {[
                    { label: 'Trail Stop', bg: 'bg-indigo-100', text: 'text-indigo-700' },
                    { label: 'Break-Even', bg: 'bg-sky-100',    text: 'text-sky-700' },
                    { label: 'AI Tighten', bg: 'bg-amber-100',  text: 'text-amber-700' },
                    { label: 'Close',      bg: 'bg-red-100',    text: 'text-red-700' },
                  ].map(l => (
                    <span key={l.label} className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${l.bg} ${l.text}`}>{l.label}</span>
                  ))}
                </div>
              )}
            </div>

            {/* Tape entries */}
            {logEntries.length === 0 ? (
              <div className="py-12 text-center">
                <ScrollText className="w-8 h-8 text-gray-200 mx-auto mb-3" />
                <p className="text-gray-400 text-sm font-medium">
                  {countAll === 0
                    ? 'No AI actions recorded yet'
                    : `No ${FILTER_TABS.find(t => t.key === filterTab)?.label.toLowerCase()} events`}
                </p>
                <p className="text-gray-300 text-xs mt-1">
                  {countAll === 0
                    ? 'Actions appear here as the AI manages positions — trail stop moves, tighten stops, closes, break-even locks'
                    : 'Try the "All Actions" tab to see all recorded events'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-50 max-h-[520px] overflow-y-auto">
                {logEntries.map((entry, idx) => {
                  const expanded = showDetails.has(entry.event.id ?? String(idx));
                  const hasPrice = entry.event.pnl !== undefined;

                  return (
                    <div
                      key={entry.event.id ?? idx}
                      className="px-4 py-3 hover:bg-gray-50 transition-colors cursor-pointer"
                      onClick={() => toggleDetails(entry.event.id ?? String(idx))}
                    >
                      <div className="flex items-start gap-3">
                        {/* Time column */}
                        <div className="shrink-0 text-right w-16">
                          <div className="text-xs font-mono text-gray-700 font-semibold">{absTime(entry.event.timestamp)}</div>
                          <div className="text-[10px] text-gray-400">{relativeTime(entry.event.timestamp)}</div>
                        </div>

                        {/* Badge */}
                        <div className="shrink-0 pt-0.5">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black border tracking-wide ${entry.badgeBg} ${entry.badgeColor} ${entry.badgeBorder}`}>
                            <span>{entry.icon}</span>
                            {entry.badge}
                          </span>
                        </div>

                        {/* Content */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-xs text-gray-900">{entry.event.symbol}</span>
                            {entry.event.direction && (
                              <span className={`text-[10px] font-bold px-1 rounded ${entry.event.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                {entry.event.direction === 'LONG' ? '▲' : '▼'} {entry.event.direction}
                              </span>
                            )}
                            {entry.event.price !== undefined && (
                              <span className="text-[10px] text-gray-500 font-mono">@ {entry.event.price.toFixed(entry.event.price > 100 ? 2 : 4)}</span>
                            )}
                            {hasPrice && entry.event.pnl !== undefined && (
                              <span className={`text-[10px] font-bold font-mono ml-1 ${entry.event.pnl >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                                {formatPnL(entry.event.pnl)}
                              </span>
                            )}
                            {entry.event.confidence !== undefined && (
                              <span className="text-[10px] text-gray-400 ml-1">{entry.event.confidence}% conf</span>
                            )}
                          </div>

                          {/* Summary line — first sentence of details */}
                          <div className="text-xs text-gray-600 mt-0.5 truncate">
                            {entry.event.details.replace(/^[📈📉🔒🎯🤖⛔📤]\s*/, '')}
                          </div>

                          {/* Expanded full details */}
                          {expanded && (
                            <div className={`mt-2 p-2.5 rounded-lg text-xs text-gray-700 leading-relaxed border ${entry.badgeBg} ${entry.badgeBorder}`}>
                              <span className="font-semibold text-gray-900">Full detail: </span>
                              {entry.event.details}
                            </div>
                          )}
                        </div>

                        {/* Expand toggle */}
                        <div className="shrink-0 pt-1">
                          {expanded
                            ? <ChevronUp className="w-3.5 h-3.5 text-gray-400" />
                            : <ChevronDown className="w-3.5 h-3.5 text-gray-300" />}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Footer with context */}
            <div className="px-5 py-2.5 bg-gray-50 border-t border-gray-100 flex items-center justify-between">
              <div className="text-[11px] text-gray-400">
                Showing last {logEntries.length} of {countAll} AI events · fetched up to 300 tape records
              </div>
              {countAll > 0 && (
                <div className="flex items-center gap-3 text-[11px] text-gray-500">
                  <span>🔒 Break-Even: <b className="text-sky-600">{tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e?.category === 'BREAK_EVEN').length}</b></span>
                  <span>📈 Trail: <b className="text-indigo-600">{countTrail - tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e?.category === 'BREAK_EVEN').length}</b></span>
                  <span>🤖 Tighten: <b className="text-amber-600">{tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e?.category === 'AI_TIGHTEN').length}</b></span>
                  <span>⛔ Stops: <b className="text-red-600">{tapeEvents.filter(isAIRelevantEvent).map(e => categorize(e)!).filter(e => e?.category === 'STOP_HIT').length}</b></span>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Session Summary */}
      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <h3 className="font-semibold text-gray-900 text-sm mb-4">Session Summary</h3>
        <div className="grid grid-cols-7 gap-3">
          {[
            { label: 'Trades',        value: String(todayTrades.length), color: 'gray' },
            { label: 'Wins',          value: String(wins.length),   color: 'green' },
            { label: 'Losses',        value: String(losses.length), color: 'red' },
            { label: 'Total P&L',     value: formatPnL(totalPnL),  color: totalPnL >= 0 ? 'green' : 'red' },
            { label: 'Avg Win',       value: wins.length   ? formatPnL(avgWin)   : '—', color: 'green' },
            { label: 'Avg Loss',      value: losses.length ? formatPnL(avgLoss)  : '—', color: 'red' },
            { label: 'Profit Factor', value: profitFactor > 0 ? profitFactor.toFixed(2) : '—', color: profitFactor >= 1.5 ? 'green' : profitFactor >= 1 ? 'amber' : 'red' },
          ].map(({ label, value, color }) => (
            <div key={label} className="text-center">
              <div className={`text-lg font-bold font-mono ${
                color === 'green' ? 'text-green-600' : color === 'red' ? 'text-red-500' : color === 'amber' ? 'text-amber-600' : 'text-gray-900'
              }`}>{value}</div>
              <div className="text-xs text-gray-400 mt-0.5">{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Automation Info */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl px-5 py-3 text-xs text-gray-500 space-y-1">
        <div className="font-semibold text-gray-700 mb-1">🤖 Full Automation Pipeline</div>
        <div>1. <b>Stop/Target Monitoring</b> — Every 10s, price is checked against stop and target levels. Auto-closes on hit.</div>
        <div>2. <b>Trailing Stops</b> — When price moves in favor, stops trail up/down to lock in profits. Every trail move is logged above.</div>
        <div>3. <b>Break-Even Lock</b> — At 1:1 profit, stop auto-locks to entry. Logged as 🔒 BREAK-EVEN LOCK in the tape above.</div>
        <div>4. <b>AI Signal Engine</b> — VWAP, RSI, MACD, EMA cross, ORB levels, ATR, session timing all factor into exit signals.</div>
        <div>5. <b>Auto-Act (AUTO_EXECUTE mode)</b> — CLOSE_NOW, SCALE_OUT, TIGHTEN_STOP signals auto-fire when confidence ≥ threshold. All logged.</div>
        <div className="text-gray-400 mt-1">Configure all rules in Settings → AI Closer. Current mode: <b>{aiCloserSettings?.mode ?? 'N/A'}</b> · Threshold: <b>{aiCloserSettings?.confidenceThreshold ?? 60}%</b></div>
      </div>

      {/* ── XRP Stop Analysis ── */}
      <div className="rounded-xl border-2 border-violet-200 overflow-hidden">
        <button
          onClick={() => setShowXRPAnalysis(v => !v)}
          className="w-full flex items-center justify-between px-5 py-3 bg-violet-50 hover:bg-violet-100 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <FlaskConical className="w-4 h-4 text-violet-600" />
            <span className="font-bold text-sm text-violet-900">✕ XRP-USD Stop-Loss Forensics</span>
            <span className="text-xs text-violet-600 bg-violet-100 px-2 py-0.5 rounded-full font-medium">MEME_HIGH_BETA Analysis</span>
          </div>
          {showXRPAnalysis
            ? <ChevronUp className="w-4 h-4 text-violet-500" />
            : <ChevronDown className="w-4 h-4 text-violet-500" />}
        </button>
        {showXRPAnalysis && (
          <div className="p-5 bg-white border-t border-violet-100">
            <XRPStopAnalysis />
          </div>
        )}
      </div>
    </div>
  );
}