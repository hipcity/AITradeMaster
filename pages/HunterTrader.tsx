/**
 * HunterTrader — Live execution cockpit.
 *
 * Layout: [Left: Order Form] [Center: Live Chart] [Right: Signal Board]
 *
 * Chart refreshes every 5 s. Settings gear toggles RSI / MACD subcharts,
 * EMA cross + VWAP cross labels, and overlay visibility. The right panel
 * shows a full trade context board so you can see the whole picture before
 * pulling the trigger.
 */

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  RefreshCw, TrendingUp, TrendingDown, Calculator, X, AlertTriangle,
  Settings2, ChevronDown, Zap, Activity, BarChart2, Target, ShieldCheck,
  Clock, CheckCircle, Circle, Layers, DollarSign, BrainCircuit,
} from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import { orderLifecycle, type ManagedOrder } from '../lib/orderLifecycle';
import { PriceChartTV } from '../components/shared/PriceChartTV';
import { INSTRUMENTS, QUICK_PICKS, formatPrice } from '../data/instruments';
import { useMarketData } from '../context/MarketDataContext';
import type { Quote, OHLCVBar, HunterSetup, Position } from '../types/futures';
import type { SignalLabels } from '../components/shared/PriceChartTV';

// ─── Chart settings defaults ──────────────────────────────────────────────────

const DEFAULT_OVERLAYS = {
  bb: false, ema9: true, ema21: true, sma50: false, sma200: false, vwap: true, volume: true, sr: false,
};
const DEFAULT_SIGNAL_LABELS: SignalLabels = {
  emaCross: true, vwapCross: true, macdCross: false, buyArrows: false, sellArrows: false,
};
const TIMEFRAMES = ['1m', '5m', '15m', '1h'] as const;
type TF = typeof TIMEFRAMES[number];

// ─── Persistent chart prefs (localStorage) ───────────────────────────────────

const PREFS_KEY = 'ch_huntertrader_chart_prefs';

function loadChartPrefs(): Record<string, any> {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') ?? {}; }
  catch { return {}; }
}

function saveChartPrefs(prefs: Record<string, any>) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }
  catch { /* quota exceeded – ignore */ }
}

// ─── Crypto session status (24/7, UTC-based) ──────────────────────────────────

type CryptoSessionType = 'ASIA' | 'LONDON' | 'NEW_YORK' | 'OVERNIGHT';
interface SessionStatus { trading: boolean; label: string; type: CryptoSessionType; detail: string; emoji: string; }

function getCryptoSessionStatus(): SessionStatus {
  const utcMins = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  if (utcMins < 4 * 60)
    return { trading: true, label: 'Asia Session', type: 'ASIA',     emoji: '🌏', detail: '00:00–04:00 UTC · KR/JP volume' };
  if (utcMins < 7 * 60)
    return { trading: true, label: 'Overnight', type: 'OVERNIGHT', emoji: '🌙', detail: '04:00–07:00 UTC · quiet hours' };
  if (utcMins < 9 * 60)
    return { trading: true, label: 'London Open', type: 'LONDON',   emoji: '🏛️', detail: '07:00–09:00 UTC · EU flow' };
  if (utcMins < 13 * 60)
    return { trading: true, label: 'Overnight', type: 'OVERNIGHT', emoji: '🌙', detail: '09:00–13:00 UTC · pre-NY' };
  if (utcMins < 16 * 60)
    return { trading: true, label: 'New York Open', type: 'NEW_YORK', emoji: '🗽', detail: '13:00–16:00 UTC · peak liquidity' };
  return { trading: true, label: 'Overnight', type: 'OVERNIGHT', emoji: '🌙', detail: '16:00–24:00 UTC · low vol' };
}

/** Crypto P&L explanation: qty × price movement = $ gain/loss */
function cryptoTradeInfo(symbol: string, qty: number, price: number, tickSize: number) {
  const notional   = price * qty;
  const per1pct    = notional * 0.01;
  const perTick    = tickSize * qty;           // $ per minimum price move × qty
  const perDollar  = qty;                      // $ gain per $1 price move
  return { notional, per1pct, perTick, perDollar };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pct(v: number, max: number) { return Math.min(100, Math.max(0, (v / max) * 100)); }

// Countdown ring SVG
function CountdownRing({ seconds, total = 5 }: { seconds: number; total?: number }) {
  const r = 9, circ = 2 * Math.PI * r;
  const offset = circ * (1 - seconds / total);
  const color = seconds <= 1 ? '#22c55e' : '#60a5fa';
  return (
    <svg width={24} height={24} style={{ transform: 'rotate(-90deg)' }}>
      <circle cx={12} cy={12} r={r} fill="none" stroke="#e5e7eb" strokeWidth={2.5} />
      <circle cx={12} cy={12} r={r} fill="none" stroke={color} strokeWidth={2.5}
        strokeDasharray={circ} strokeDashoffset={offset}
        style={{ transition: 'stroke-dashoffset 0.9s linear, stroke 0.3s' }} />
      <text x={12} y={16} textAnchor="middle" fontSize={8} fill="#6b7280"
        style={{ transform: 'rotate(90deg) translate(0px, -24px)' }}
        fontWeight="600">{seconds}</text>
    </svg>
  );
}

// Signal status row in the board
function SignalRow({ label, value, status, sub }: {
  label: string; value: string; status: 'green' | 'red' | 'yellow' | 'gray'; sub?: string;
}) {
  const dot = {
    green:  'bg-emerald-400',
    red:    'bg-red-400',
    yellow: 'bg-amber-400',
    gray:   'bg-gray-300',
  }[status];
  const val = {
    green:  'text-emerald-700',
    red:    'text-red-600',
    yellow: 'text-amber-700',
    gray:   'text-gray-500',
  }[status];
  return (
    <div className="flex items-center justify-between py-1.5 border-b border-gray-50 last:border-0">
      <span className="text-xs text-gray-500 font-medium">{label}</span>
      <div className="flex items-center gap-1.5">
        {sub && <span className="text-[10px] text-gray-400">{sub}</span>}
        <span className={`text-xs font-bold tabular-nums ${val}`}>{value}</span>
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dot}`} />
      </div>
    </div>
  );
}

// Level row in key levels block
function LevelRow({ label, price, current, dec }: {
  label: string; price: number; current: number; dec: number;
}) {
  const diff = ((current - price) / price) * 100;
  const away = Math.abs(current - price).toFixed(dec);
  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-[11px] font-medium text-gray-500 w-14">{label}</span>
      <span className="text-[11px] font-mono font-bold text-gray-800">{price.toFixed(dec)}</span>
      <span className={`text-[10px] tabular-nums ${diff >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
        {diff >= 0 ? '+' : ''}{away}
      </span>
    </div>
  );
}

// Checklist item
function CheckItem({ done, text }: { done: boolean; text: string }) {
  return (
    <div className={`flex items-center gap-2 py-1 text-xs ${done ? 'text-emerald-700' : 'text-gray-400'}`}>
      {done
        ? <CheckCircle size={12} className="text-emerald-500 flex-shrink-0" />
        : <Circle size={12} className="text-gray-300 flex-shrink-0" />}
      <span className={done ? 'font-medium' : ''}>{text}</span>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function HunterTrader() {
  const { indicators, quotes: ctxQuotes, isRTHNow, activeContracts } = useMarketData();

  const [symbol, setSymbol]   = useState('BTC-USD');
  const [timeframe, setTf]    = useState<TF>(() => loadChartPrefs().timeframe ?? '5m');
  const [quote, setQuote]     = useState<Quote | null>(null);
  const [bars, setBars]       = useState<OHLCVBar[]>([]);
  const [hunters, setHunters] = useState<HunterSetup[]>([]);
  const [loading, setLoading] = useState(true);
  const [showConfirm, setShowConfirm] = useState(false);
  const [countdown, setCountdown] = useState(5);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [flashPrice, setFlashPrice] = useState(false);

  // Chart settings — initialised from localStorage, persisted on every change
  const [overlays, setOverlays]         = useState<typeof DEFAULT_OVERLAYS>(() => loadChartPrefs().overlays ?? DEFAULT_OVERLAYS);
  const [signalLabels, setSignalLabels] = useState<SignalLabels>(() => loadChartPrefs().signalLabels ?? DEFAULT_SIGNAL_LABELS);
  const [showRSI,  setShowRSI]          = useState<boolean>(() => loadChartPrefs().showRSI  ?? false);
  const [showMACD, setShowMACD]         = useState<boolean>(() => loadChartPrefs().showMACD ?? false);
  const [showSettings, setShowSettings] = useState(false);
  const [visibleBars, setVisibleBars]   = useState<number>(() => loadChartPrefs().visibleBars ?? 100);
  const settingsRef = useRef<HTMLDivElement>(null);

  // Persist chart prefs whenever they change
  useEffect(() => {
    saveChartPrefs({ overlays, signalLabels, showRSI, showMACD, visibleBars, timeframe });
  }, [overlays, signalLabels, showRSI, showMACD, visibleBars, timeframe]);

  // Derived subcharts array for PriceChartTV
  const subcharts = [...(showRSI ? ['RSI' as const] : []), ...(showMACD ? ['MACD' as const] : [])];

  // AI Closer + open positions
  const [aiCloserEnabled, setAiCloserEnabled] = useState(false);
  const [positions,       setPositions]       = useState<Position[]>([]);
  const [closingId,       setClosingId]       = useState<string | null>(null);

  // Order form
  const [direction,  setDirection]  = useState<'LONG' | 'SHORT'>('LONG');
  const [quantity,   setQuantity]   = useState(1);
  const [orderType,  setOrderType]  = useState<'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT'>('MARKET');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopPrice,  setStopPrice]  = useState('');

  // Risk calculator
  const [entryCalc,  setEntryCalc]  = useState('');
  const [stopCalc,   setStopCalc]   = useState('');
  const [targetCalc, setTargetCalc] = useState('');

  // Tape
  const [tape, setTape] = useState<Array<{ price: number; size: number; side: 'BUY' | 'SELL'; time: string }>>([]);

  const inst = INSTRUMENTS[symbol];
  const ind  = indicators[symbol];  // live LiveIndicators from MarketDataContext

  // ── Load ──────────────────────────────────────────────────────────────────
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      // Load enough bars for SMA200 (needs 200+) and SMA50 (needs 50+).
      // Always fetch 250 bars so all overlays have full data from the start.
      const barCount = timeframe === '1h' ? 200 : 250;
      const [q, b, h, pos] = await Promise.all([
        api.getQuote(symbol),
        api.getBars(symbol, timeframe, barCount),
        api.getHunters(),
        api.getPositions(),
      ]);
      setQuote(prev => {
        if (prev && prev.last !== q.last) setFlashPrice(true);
        return q;
      });
      setBars(b);
      const hData: HunterSetup[] = (h as any)?.data ?? h ?? [];
      setHunters(hData.filter(hh => hh.status === 'TRIGGERED' || hh.status === 'WATCHING' || hh.status === 'LIVE'));
      setPositions(pos);
      if (!entryCalc) setEntryCalc(q.last.toFixed(inst?.decimals ?? 2));
      setLastRefresh(new Date());
    } catch (err) { console.error(err); }
    if (!silent) setLoading(false);
  }, [symbol, timeframe]);

  // Clear flash after 400ms
  useEffect(() => {
    if (!flashPrice) return;
    const t = setTimeout(() => setFlashPrice(false), 400);
    return () => clearTimeout(t);
  }, [flashPrice]);

  // Initial load
  useEffect(() => { load(); }, [load]);

  // 5-second refresh timer
  useEffect(() => {
    setCountdown(5);
    const tick = setInterval(() => {
      setCountdown(c => {
        if (c <= 1) { load(true); return 5; }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [load]);

  // Live crypto session status (updates every 60s)
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>(getCryptoSessionStatus);
  useEffect(() => {
    const t = setInterval(() => setSessionStatus(getCryptoSessionStatus()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Tape simulation
  useEffect(() => {
    if (!quote) return;
    const t = setInterval(() => {
      const side = Math.random() > 0.5 ? 'BUY' : 'SELL';
      const variation = (Math.random() - 0.5) * (inst?.tickSize ?? 0.25) * 4;
      setTape(prev => [{
        price: quote.last + variation,
        size: Math.floor(1 + Math.random() * 20),
        side,
        time: new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      }, ...prev].slice(0, 20));
    }, 1200);
    return () => clearInterval(t);
  }, [quote, inst]);

  // Close settings on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setShowSettings(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ── Risk calculator ─────────────────────────────────────────────────────────
  const riskCalc = useMemo(() => {
    if (!inst || !entryCalc || !stopCalc) return null;
    const entry  = parseFloat(entryCalc);
    const stop   = parseFloat(stopCalc);
    const target = parseFloat(targetCalc) || 0;
    const stopDiff   = Math.abs(entry - stop);
    const targetDiff = target ? Math.abs(target - entry) : 0;
    const ticksRisk  = stopDiff   / inst.tickSize;
    const ticksTarget = targetDiff / inst.tickSize;
    const riskDollar   = ticksRisk  * inst.tickValue * quantity;
    const rewardDollar = targetDiff ? ticksTarget * inst.tickValue * quantity : 0;
    const rr      = riskDollar > 0 ? rewardDollar / riskDollar : 0;
    const recSize = Math.floor((50000 * 0.01) / (riskDollar || 1)) || 1;
    return { ticksRisk, ticksTarget, riskDollar, rewardDollar, rr, recSize };
  }, [inst, entryCalc, stopCalc, targetCalc, quantity]);

  // ── Signal Board calculations ────────────────────────────────────────────────
  const signalBoard = useMemo(() => {
    if (!ind || !quote) return null;
    const price = quote.last;
    const vwapPos = price > ind.vwap ? 'ABOVE' : 'BELOW';
    const emaStack = ind.ema9 > ind.ema21 ? 'BULLISH' : 'BEARISH';
    const rsiVal   = ind.rsi14;
    const rsiZone  = rsiVal >= 70 ? 'OVERBOUGHT' : rsiVal <= 30 ? 'OVERSOLD' : 'NEUTRAL';
    const macdDir  = ind.macdHistogram > 0 ? 'BULLISH' : 'BEARISH';
    const volRatio = quote.volume > 0 && quote.avgVolume > 0 ? quote.volume / quote.avgVolume : 1;
    const atr1x    = ind.atr14;
    const atr2x    = ind.atr14 * 2;
    // Crypto: $ per 1 ATR move on qty units
    const atrMarg  = (atr1x * quantity).toFixed(2);
    const atr2Marg = (atr2x * quantity).toFixed(2);

    const biasScore = direction === 'LONG' ? ind.longBias : ind.shortBias;

    // Checklist (adjusted per direction)
    const checkVwap    = direction === 'LONG' ? price > ind.vwap  : price < ind.vwap;
    const checkEma     = direction === 'LONG' ? ind.ema9 > ind.ema21 : ind.ema9 < ind.ema21;
    // Crypto RSI: use wider bands (large-cap 79, but check at 70 for early signal)
    const checkRsi     = direction === 'LONG' ? rsiVal < 75 : rsiVal > 25;
    const checkMacd    = direction === 'LONG' ? ind.macdHistogram > 0 : ind.macdHistogram < 0;
    const checkVol     = volRatio >= 0.8;
    // Crypto: "active session" = NY (13-16 UTC) OR London (07-09 UTC)
    const checkSession = sessionStatus.type === 'NEW_YORK' || sessionStatus.type === 'LONDON';
    const passCount    = [checkVwap, checkEma, checkRsi, checkMacd, checkVol, checkSession].filter(Boolean).length;
    const overallScore = Math.round((passCount / 6) * 10);

    return {
      price, vwapPos, emaStack, rsiVal, rsiZone, macdDir, volRatio,
      atr1x, atr2x, atrMarg, atr2Marg, biasScore, overallScore,
      checkVwap, checkEma, checkRsi, checkMacd, checkVol, checkSession, passCount,
    };
  }, [ind, quote, direction, isRTHNow, inst, sessionStatus.type, quantity]);

  // ── Place order ──────────────────────────────────────────────────────────────
  const placeOrder = async () => {
    if (!inst) return;
    const fillPx = quote?.last ?? 0;
    const stopTks  = riskCalc?.ticksRisk  ?? 8;
    const tgtTks   = riskCalc?.ticksTarget ?? 16;
    const stopPx   = direction === 'LONG' ? fillPx - stopTks * inst.tickSize : fillPx + stopTks * inst.tickSize;
    const tgtPx    = direction === 'LONG' ? fillPx + tgtTks * inst.tickSize  : fillPx - tgtTks * inst.tickSize;
    try {
      const result = await api.placeOrder({
        symbol, direction, quantity, orderType,
        limitPrice: limitPrice ? +limitPrice : undefined,
        stopPrice: stopPrice ? +stopPrice : undefined,
        stopPrice2: stopPx,
        targetPrice: tgtPx,
        stopTicks: stopTks,
        target1Ticks: tgtTks,
        marginRequired: inst.typicalMargin,
        setupUsed: aiCloserEnabled ? 'HUNTER_TRADER:AI' : 'HUNTER_TRADER',
      });
      toast.success(`✅ ${direction} ${quantity} ${symbol} @ ${formatPrice(fillPx, symbol)}${aiCloserEnabled ? ' · AI Closer active' : ''}`);
      setShowConfirm(false);
      // Refresh positions immediately so the strip appears
      const pos = await api.getPositions();
      setPositions(pos);
      load();
    } catch (err: any) { toast.error(err.message); }
  };

  const executeHunter = (h: HunterSetup) => {
    setSymbol(h.symbol); setDirection(h.direction);
    setQuantity(h.contracts);
    setOrderType(h.entryType === 'STOP_LIMIT' ? 'STOP_LIMIT' : h.entryType as any);
    setTimeout(() => setShowConfirm(true), 100);
  };

  const handleClosePosition = async (posId: string) => {
    setClosingId(posId);
    try {
      const { realizedPnL, exitPrice } = await api.closePosition(posId);
      const pnlStr = `${realizedPnL >= 0 ? '+' : ''}$${realizedPnL.toFixed(2)}`;
      toast.success(`✅ Closed @ ${exitPrice.toFixed(dec)} · P&L: ${pnlStr}`);
      setPositions(ps => ps.filter(p => p.id !== posId));
    } catch (err: any) { toast.error(err.message); }
    finally { setClosingId(null); }
  };

  // ── TastyTrade Paper order lifecycle ────────────────────────────────────────
  // orderLifecycle is a module-level singleton — polling continues even if the
  // user navigates away. mountedRef guards against setState on unmounted component.
  const mountedRef   = useRef(true);
  const [activeOrder, setActiveOrder] = useState<ManagedOrder | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const dec = inst?.decimals ?? 2;

  const placeTastyOrder = async () => {
    if (!inst) return;

    const callbacks = {
      onStatusChange: (order: ManagedOrder) => {
        if (mountedRef.current) setActiveOrder({ ...order });
      },
      onPartialFill: (order: ManagedOrder) => {
        if (!mountedRef.current) return;
        setActiveOrder({ ...order });
        const avgPx = order.averageFillPrice?.toFixed(dec) ?? '—';
        toast(`⚡ Partial: ${order.filledQty}/${order.requestedQty} ct @ avg ${avgPx} · ${order.remainingQty} remaining`, { duration: 5000 });
      },
      onFilled: (order: ManagedOrder) => {
        if (!mountedRef.current) return;
        setActiveOrder({ ...order });
        const avgPx = order.averageFillPrice?.toFixed(dec) ?? '—';
        toast.success(`✅ Filled — ${order.filledQty} ct @ avg ${avgPx}`);
        load();
        setTimeout(() => { if (mountedRef.current) setActiveOrder(null); }, 6000);
      },
      onRejected: (order: ManagedOrder) => {
        if (!mountedRef.current) return;
        setActiveOrder({ ...order });
        toast.error(`❌ Rejected: ${order.rejectionReason ?? 'Unknown'}`);
        setTimeout(() => { if (mountedRef.current) setActiveOrder(null); }, 5000);
      },
      onCancelled: (order: ManagedOrder) => {
        if (!mountedRef.current) return;
        setActiveOrder({ ...order });
        const partialMsg = order.filledQty > 0
          ? ` (${order.filledQty} ct filled before cancel)`
          : '';
        toast(`Order cancelled${partialMsg}`);
        setTimeout(() => { if (mountedRef.current) setActiveOrder(null); }, 4000);
      },
    };

    try {
      const result = await orderLifecycle.submitTastyOrder(
        { symbol, direction, quantity, orderType, limitPrice: limitPrice ? +limitPrice : undefined },
        callbacks,
      );
      toast.success(`⚡ Coinbase paper order submitted — polling for fill…`);
      if (mountedRef.current) setActiveOrder({ ...result });
    } catch (err: any) {
      toast.error(`Coinbase order failed: ${err.message}`);
    }
  };

  const cancelActiveOrder = async () => {
    if (!activeOrder) return;
    try {
      await orderLifecycle.cancelOrder(activeOrder.id, {
        onStatusChange: (o) => { if (mountedRef.current) setActiveOrder({ ...o }); },
        onPartialFill: () => {},
        onFilled: () => {},
        onRejected: () => {},
        onCancelled: (o) => {
          if (!mountedRef.current) return;
          setActiveOrder({ ...o });
          toast('Cancel confirmed');
          setTimeout(() => { if (mountedRef.current) setActiveOrder(null); }, 3000);
        },
      });
    } catch (err: any) {
      toast.error(`Cancel failed: ${err.message}`);
    }
  };

  // ── Toggle helpers ───────────────────────────────────────────────────────────
  function toggleOverlay(key: keyof typeof overlays) {
    setOverlays(o => ({ ...o, [key]: !o[key] }));
  }
  function toggleSignal(key: keyof SignalLabels) {
    setSignalLabels(s => ({ ...s, [key]: !s[key] }));
  }

  return (
    <div className="flex flex-col h-full overflow-hidden bg-gray-50">
      <div className="flex flex-1 overflow-hidden min-h-0">

      {/* ── LEFT PANEL: Order Form ────────────────────────────────────────── */}
      <div className="w-72 bg-white border-r border-gray-200 overflow-y-auto flex-shrink-0 flex flex-col">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
          <h2 className="font-bold text-gray-900 text-sm">⚡ Hunter Trader</h2>
          <div className="flex items-center gap-2">
            <CountdownRing seconds={countdown} />
            <button onClick={() => load()} className="p-1 text-gray-400 hover:text-blue-600 rounded" title="Refresh now">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-4 flex-1">

          {/* Symbol picker */}
          <div>
            <label className="text-xs text-gray-500 font-medium block mb-1.5">Symbol</label>
            <div className="flex flex-wrap gap-1">
              {QUICK_PICKS.map(sym => (
                <button key={sym} onClick={() => setSymbol(sym)}
                  className={`px-2 py-1 rounded text-xs font-mono font-semibold transition-all ${sym === symbol ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                  {sym}
                </button>
              ))}
            </div>
          </div>

          {/* Active Contract Badge */}
          {activeContracts[symbol] && (
            <div className="flex items-center gap-2 px-2.5 py-1.5 bg-indigo-50 border border-indigo-100 rounded-lg">
              <span className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Active Contract</span>
              <span className="font-mono text-xs font-bold text-indigo-800">{activeContracts[symbol].activeContract}</span>
              {activeContracts[symbol].expiryLabel && (
                <span className="text-[10px] text-indigo-400 ml-auto">{activeContracts[symbol].expiryLabel}</span>
              )}
            </div>
          )}

          {/* Live Quote */}
          {quote && (
            <div className="bg-gray-50 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-blue-700">{symbol}</span>
                <span className="text-xs text-gray-400">{inst?.name}</span>
              </div>
              <div className={`text-2xl font-bold font-mono transition-colors duration-300 ${flashPrice ? 'text-blue-500' : 'text-gray-900'}`}>
                {formatPrice(quote.last, symbol)}
              </div>
              <div className={`text-sm font-mono font-semibold ${quote.change >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                {quote.change >= 0 ? '+' : ''}{formatPrice(quote.change, symbol)} ({quote.changePct.toFixed(3)}%)
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-gray-200">
                <div>
                  <div className="text-xs text-gray-400">Bid × {quote.bidSize}</div>
                  <div className="font-mono text-sm text-red-500 font-semibold">{formatPrice(quote.bid, symbol)}</div>
                </div>
                <div>
                  <div className="text-xs text-gray-400">Ask × {quote.askSize}</div>
                  <div className="font-mono text-sm text-emerald-600 font-semibold">{formatPrice(quote.ask, symbol)}</div>
                </div>
                <div>
                  <div className="text-xs text-gray-400">Sess H</div>
                  <div className="font-mono text-xs font-semibold text-emerald-700">{formatPrice(quote.sessionHigh, symbol)}</div>
                </div>
                <div>
                  <div className="text-xs text-gray-400">Sess L</div>
                  <div className="font-mono text-xs font-semibold text-red-500">{formatPrice(quote.sessionLow, symbol)}</div>
                </div>
              </div>
              {lastRefresh && (
                <div className="text-[10px] text-gray-400 text-right">
                  Updated {lastRefresh.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                </div>
              )}
            </div>
          )}

          {/* Direction */}
          <div>
            <label className="text-xs text-gray-500 font-medium block mb-1.5">Direction</label>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setDirection('LONG')}
                className={`py-2.5 rounded-lg text-sm font-bold transition-all ${direction === 'LONG' ? 'bg-emerald-500 text-white shadow-sm' : 'bg-gray-100 text-gray-500 hover:bg-emerald-50 hover:text-emerald-700'}`}>
                ▲ LONG
              </button>
              <button onClick={() => setDirection('SHORT')}
                className={`py-2.5 rounded-lg text-sm font-bold transition-all ${direction === 'SHORT' ? 'bg-red-500 text-white shadow-sm' : 'bg-gray-100 text-gray-500 hover:bg-red-50 hover:text-red-700'}`}>
                ▼ SHORT
              </button>
            </div>
          </div>

          {/* Order entry */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-1">Qty</label>
                <input type="number" min={1} value={quantity} onChange={e => setQuantity(+e.target.value)}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm text-center focus:outline-none focus:border-blue-400" />
              </div>
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-1">Order Type</label>
                <select value={orderType} onChange={e => setOrderType(e.target.value as any)}
                  className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                  {['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'].map(t => <option key={t} value={t}>{t.replace('_', '-')}</option>)}
                </select>
              </div>
            </div>
            {(orderType === 'LIMIT' || orderType === 'STOP_LIMIT') && (
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-1">Limit Price</label>
                <input value={limitPrice} onChange={e => setLimitPrice(e.target.value)}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:border-blue-400" placeholder="0.00" />
              </div>
            )}
            {(orderType === 'STOP' || orderType === 'STOP_LIMIT') && (
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-1">Stop Trigger</label>
                <input value={stopPrice} onChange={e => setStopPrice(e.target.value)}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm font-mono focus:outline-none focus:border-blue-400" placeholder="0.00" />
              </div>
            )}
          </div>

          {/* Risk Calculator */}
          <div className="border border-gray-200 rounded-xl p-3 space-y-2">
            <div className="flex items-center gap-1.5 mb-2">
              <Calculator className="w-3.5 h-3.5 text-gray-400" />
              <span className="text-xs font-semibold text-gray-700">Risk Calculator</span>
              {quote && (
                <button onClick={() => setEntryCalc(quote.last.toFixed(dec))}
                  className="ml-auto text-[10px] text-blue-500 hover:text-blue-700 font-medium">
                  Use Last
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: 'Entry', value: entryCalc, set: setEntryCalc },
                { label: 'Stop',  value: stopCalc,  set: setStopCalc  },
                { label: 'Target', value: targetCalc, set: setTargetCalc },
              ].map(({ label, value, set }) => (
                <div key={label}>
                  <label className="text-xs text-gray-400 block mb-0.5">{label}</label>
                  <input value={value} onChange={e => set(e.target.value)}
                    className="w-full px-2 py-1 border border-gray-200 rounded text-xs font-mono focus:outline-none focus:border-blue-400" placeholder="0.00" />
                </div>
              ))}
            </div>
            {riskCalc && (
              <div className="pt-2 border-t border-gray-100 space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-400">Risk $</span>
                  <span className="font-mono text-red-500 font-semibold" title={`Stop distance: $${(riskCalc.ticksRisk * (inst?.tickSize ?? 1)).toFixed(dec)} × ${quantity} units`}>
                    ${riskCalc.riskDollar.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-gray-400">Stop dist</span>
                  <span className="font-mono text-red-400">
                    ${(riskCalc.ticksRisk * (inst?.tickSize ?? 1)).toFixed(dec)} &nbsp;
                    <span className="text-gray-400">({riskCalc.ticksRisk.toFixed(0)} ticks)</span>
                  </span>
                </div>
                {riskCalc.rewardDollar > 0 && <>
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-400">Reward $</span>
                    <span className="font-mono text-emerald-600 font-semibold">
                      ${riskCalc.rewardDollar.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-400">Target dist</span>
                    <span className="font-mono text-emerald-500">
                      ${(riskCalc.ticksTarget * (inst?.tickSize ?? 1)).toFixed(dec)} &nbsp;
                      <span className="text-gray-400">({riskCalc.ticksTarget.toFixed(0)} ticks)</span>
                    </span>
                  </div>
                </>}
                <div className="flex justify-between text-xs">
                  <span className="text-gray-400">R:R</span>
                  <span className={`font-mono font-bold ${riskCalc.rr >= 2 ? 'text-emerald-600' : riskCalc.rr >= 1 ? 'text-amber-500' : 'text-red-500'}`}>
                    {riskCalc.rr.toFixed(2)}:1
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-gray-400">Rec Qty</span>
                  <span className="font-mono font-semibold text-blue-600">{riskCalc.recSize} unit{riskCalc.recSize !== 1 ? 's' : ''}</span>
                </div>
                <div className="text-[10px] text-amber-600 bg-amber-50 rounded px-1.5 py-0.5 mt-1">
                  ⚡ In crypto, 1 "tick" = ${inst?.tickSize ?? 1} (min price move). Risk = stop distance × qty.
                </div>
              </div>
            )}
            {/* ATR sizing suggestion */}
            {ind && (
              <div className="pt-2 border-t border-gray-100">
                <div className="text-[10px] text-gray-400 font-medium mb-1">ATR-Based Stops</div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    onClick={() => {
                      if (!quote || !ind) return;
                      const stop1x = direction === 'LONG'
                        ? (quote.last - ind.atr14).toFixed(dec)
                        : (quote.last + ind.atr14).toFixed(dec);
                      setEntryCalc(quote.last.toFixed(dec));
                      setStopCalc(stop1x);
                    }}
                    className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 rounded px-1.5 py-1 font-medium hover:bg-amber-100 transition-colors"
                  >
                    1× ATR {ind.atr14.toFixed(dec)} pts
                  </button>
                  <button
                    onClick={() => {
                      if (!quote || !ind) return;
                      const stop2x = direction === 'LONG'
                        ? (quote.last - ind.atr14 * 2).toFixed(dec)
                        : (quote.last + ind.atr14 * 2).toFixed(dec);
                      setEntryCalc(quote.last.toFixed(dec));
                      setStopCalc(stop2x);
                    }}
                    className="text-[10px] bg-gray-50 text-gray-600 border border-gray-200 rounded px-1.5 py-1 font-medium hover:bg-gray-100 transition-colors"
                  >
                    2× ATR {(ind.atr14 * 2).toFixed(dec)} pts
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Trade Cost — Crypto-specific */}
          {inst && quote && (() => {
            const info = cryptoTradeInfo(symbol, quantity, quote.last, inst.tickSize);
            return (
              <div className="border border-blue-100 bg-blue-50/40 rounded-xl p-3">
                <div className="flex items-center gap-1.5 mb-2">
                  <DollarSign className="w-3.5 h-3.5 text-blue-500" />
                  <span className="text-xs font-semibold text-gray-700">Trade Economics</span>
                  <span className="ml-auto text-[10px] text-gray-400">{quantity} unit{quantity > 1 ? 's' : ''} {symbol}</span>
                </div>
                <div className="space-y-1.5">
                  {[
                    { label: 'Notional Value',    value: `$${info.notional.toLocaleString(undefined, { maximumFractionDigits: 0 })}`,  color: 'text-blue-700 font-bold',      tip: `${quantity} × $${quote.last.toFixed(dec)}` },
                    { label: '$ per 1% move',     value: `$${info.per1pct.toFixed(2)}`,   color: 'text-emerald-700 font-semibold', tip: 'P&L on a 1% price change' },
                    { label: `$ per $1 move`,      value: `$${info.perDollar.toFixed(2)}`, color: 'text-gray-800 font-semibold',    tip: 'P&L per $1 price movement' },
                    { label: `$ per tick (${inst.tickSize})`, value: `$${info.perTick.toFixed(inst.decimals ?? 2)}`, color: 'text-gray-700', tip: `Min price move = $${inst.tickSize}` },
                  ].map(({ label, value, color, tip }) => (
                    <div key={label} className="flex justify-between text-xs" title={tip}>
                      <span className="text-gray-400">{label}</span>
                      <span className={`font-mono ${color}`}>{value}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-2 pt-2 border-t border-blue-100 text-[10px] text-blue-600 bg-blue-50 rounded px-2 py-1 leading-relaxed">
                  💡 Crypto is spot trading: P&L = (exit − entry) × qty. No margin required for paper trades.
                </div>
              </div>
            );
          })()}

          {/* AI Closer Toggle */}
          <div className={`flex items-center justify-between px-3 py-2.5 rounded-xl border transition-all cursor-pointer ${aiCloserEnabled ? 'bg-violet-50 border-violet-200' : 'bg-gray-50 border-gray-200'}`}
            onClick={() => setAiCloserEnabled(v => !v)}>
            <div className="flex items-center gap-2">
              <BrainCircuit className={`w-4 h-4 ${aiCloserEnabled ? 'text-violet-600' : 'text-gray-400'}`} />
              <div>
                <div className={`text-xs font-semibold leading-tight ${aiCloserEnabled ? 'text-violet-700' : 'text-gray-600'}`}>AI Closer</div>
                <div className="text-[10px] text-gray-400 leading-tight">Manages exits automatically</div>
              </div>
            </div>
            <button
              onClick={e => { e.stopPropagation(); setAiCloserEnabled(v => !v); }}
              className={`relative w-10 h-5 rounded-full transition-colors flex-shrink-0 ${aiCloserEnabled ? 'bg-violet-500' : 'bg-gray-300'}`}
            >
              <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${aiCloserEnabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
          </div>

          {/* Order Buttons — Paper sim + Coinbase Paper */}
          <div className="space-y-2">
            {/* Paper Sim — our KV-backed paper account */}
            <button onClick={() => setShowConfirm(true)}
              className={`w-full py-2.5 rounded-xl text-sm font-bold transition-all shadow-sm flex items-center justify-center gap-2 ${direction === 'LONG' ? 'bg-emerald-500 hover:bg-emerald-600 text-white' : 'bg-red-500 hover:bg-red-600 text-white'}`}>
              <Layers size={14} />
              {direction === 'LONG' ? '▲ Paper Buy' : '▼ Paper Sell'} {quantity} {symbol}
            </button>

            {/* Coinbase Paper — real order to Coinbase sandbox account */}
            {(() => {
              const st = activeOrder?.status;
              const isWorking = st === 'WORKING' || st === 'PARTIALLY_FILLED' || st === 'PENDING_SUBMIT' || st === 'CANCEL_REQUESTED';
              const isFilled  = st === 'FILLED';
              const isRejected = st === 'REJECTED';
              const filledPct = activeOrder
                ? Math.round((activeOrder.filledQty / activeOrder.requestedQty) * 100)
                : 0;
              return (
                <div className="space-y-1">
                  <button
                    onClick={placeTastyOrder}
                    disabled={isWorking || st === 'CANCEL_REQUESTED'}
                    className={`w-full py-2 rounded-xl text-xs font-bold transition-all border flex items-center justify-center gap-1.5 disabled:opacity-60
                      ${direction === 'LONG' ? 'border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100' : 'border-red-300 text-red-700 bg-red-50 hover:bg-red-100'}`}>
                    {isWorking    && <RefreshCw size={11} className="animate-spin" />}
                    {isFilled     && '✅ '}
                    {isRejected   && '❌ '}
                    {!activeOrder && <Zap size={12} />}
                    {!activeOrder
                      ? `Coinbase Paper ${direction === 'LONG' ? '▲' : '▼'} — Live Routing Test`
                      : st === 'PENDING_SUBMIT'   ? 'Submitting to Coinbase…'
                      : st === 'WORKING'           ? 'Working — awaiting fill…'
                      : st === 'PARTIALLY_FILLED'  ? `Partial: ${activeOrder.filledQty}/${activeOrder.requestedQty} ct filled (${filledPct}%)`
                      : st === 'CANCEL_REQUESTED'  ? 'Cancel requested…'
                      : st === 'FILLED'            ? `Filled — avg ${activeOrder.averageFillPrice?.toFixed(dec) ?? '—'}`
                      : st === 'CANCELLED'         ? `Cancelled${activeOrder.filledQty > 0 ? ` (${activeOrder.filledQty} ct filled)` : ''}`
                      : `Rejected — ${activeOrder.rejectionReason?.slice(0, 40) ?? 'check Coinbase'}`}
                  </button>

                  {/* Partial fill progress bar */}
                  {st === 'PARTIALLY_FILLED' && (
                    <div className="w-full h-1 bg-gray-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-400 transition-all duration-300"
                        style={{ width: `${filledPct}%` }}
                      />
                    </div>
                  )}

                  {/* Cancel button for working / partial-fill states */}
                  {(st === 'WORKING' || st === 'PARTIALLY_FILLED') && (
                    <button
                      onClick={cancelActiveOrder}
                      className="w-full py-1 rounded-lg text-[10px] font-semibold text-gray-500 border border-gray-200 hover:border-red-300 hover:text-red-600 hover:bg-red-50 transition-all">
                      Request Cancel
                    </button>
                  )}
                </div>
              );
            })()}
            <p className="text-[10px] text-gray-400 text-center">Routes to your Coinbase sandbox account — validates live order flow before going live.</p>
          </div>

          {/* Triggered Hunters */}
          {hunters.filter(h => h.status === 'TRIGGERED').length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-gray-700 mb-2">⚡ Triggered Setups</h4>
              {hunters.filter(h => h.status === 'TRIGGERED').map(h => (
                <div key={h.id} className="border border-amber-200 bg-amber-50 rounded-lg p-2.5 mb-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-gray-900">{h.name}</div>
                      <div className="text-xs text-gray-500">{h.symbol} · {h.direction} · {h.contracts}ct</div>
                    </div>
                    <button onClick={() => executeHunter(h)}
                      className="px-2 py-1 bg-blue-600 text-white text-xs font-semibold rounded-md hover:bg-blue-700">
                      Execute
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── CENTER: Live Chart ─────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">

        {/* Chart header — single compact row, no overflow */}
        <div className="bg-white border-b border-gray-200 px-3 py-1.5 flex items-center gap-2 flex-shrink-0 min-w-0">

          {/* LEFT: Symbol + price + session status stacked vertically */}
          <div className="flex flex-col justify-center leading-tight flex-shrink-0">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-gray-900 text-sm">{symbol}</span>
              {quote && (
                <span className={`font-mono font-bold text-sm ${quote.change >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                  {formatPrice(quote.last, symbol)}
                </span>
              )}
              {/* Inline session pill */}
              <span className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border flex-shrink-0 ${
                sessionStatus.type === 'NEW_YORK'  ? 'bg-emerald-50 border-emerald-200 text-emerald-700' :
                sessionStatus.type === 'LONDON'    ? 'bg-blue-50 border-blue-200 text-blue-700' :
                sessionStatus.type === 'ASIA'      ? 'bg-violet-50 border-violet-200 text-violet-700' :
                'bg-gray-50 border-gray-200 text-gray-500'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 animate-pulse ${
                  sessionStatus.type === 'NEW_YORK'  ? 'bg-emerald-500' :
                  sessionStatus.type === 'LONDON'    ? 'bg-blue-500' :
                  sessionStatus.type === 'ASIA'      ? 'bg-violet-500' :
                  'bg-gray-400'
                }`} />
                {sessionStatus.emoji} {sessionStatus.label}
              </span>
            </div>
            {/* Market-closed sub-line — quiet, directly under the symbol */}
            {!sessionStatus.trading && (
              <span className="text-[10px] text-orange-500 font-medium mt-0.5">
                {sessionStatus.detail} · data frozen
              </span>
            )}
          </div>

          {/* Timeframe selector */}
          <div className="flex items-center gap-0.5 bg-gray-100 rounded-lg p-0.5 flex-shrink-0">
            {TIMEFRAMES.map(tf => (
              <button key={tf} onClick={() => setTf(tf)}
                className={`px-2 py-1 rounded text-xs font-semibold transition-all ${tf === timeframe ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>
                {tf}
              </button>
            ))}
          </div>

          {/* RIGHT: countdown + zoom + settings — all flex-shrunk and compact */}
          <div className="ml-auto flex items-center gap-1.5 flex-shrink-0">

            {/* Refresh countdown (ring only, no text to save space) */}
            <div className="flex items-center gap-1 text-[10px] text-gray-400 flex-shrink-0">
              <CountdownRing seconds={countdown} />
            </div>

            {/* Zoom bar count selector */}
            <div className="flex items-center gap-0.5 bg-gray-100 rounded-lg p-0.5">
              {([
                { label: '30', val: 30 },
                { label: '60', val: 60 },
                { label: '100', val: 100 },
                { label: '200', val: 200 },
              ] as const).map(z => (
                <button
                  key={z.val}
                  onClick={() => setVisibleBars(z.val)}
                  title={`Show last ${z.label} bars`}
                  className={`px-1.5 py-1 rounded text-[10px] font-semibold transition-all ${visibleBars === z.val ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-400 hover:text-gray-700'}`}
                >
                  {z.label}
                </button>
              ))}
            </div>

            {/* Settings gear */}
            <div className="relative" ref={settingsRef}>
              <button
                onClick={() => setShowSettings(s => !s)}
                className={`p-1.5 rounded-lg transition-colors ${showSettings ? 'bg-blue-50 text-blue-600' : 'text-gray-400 hover:text-gray-700 hover:bg-gray-100'}`}
                title="Chart settings"
              >
                <Settings2 size={16} />
              </button>

              {/* Settings dropdown */}
              {showSettings && (
                <div className="absolute right-0 top-full mt-1 w-64 bg-white border border-gray-200 rounded-xl shadow-xl z-30 p-3 space-y-3">
                  {/* Subchart checkboxes — RSI and MACD independently */}
                  <div>
                    <div className="text-xs font-semibold text-gray-600 mb-1.5">Subcharts</div>
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={showRSI} onChange={() => setShowRSI(v => !v)}
                          className="w-3.5 h-3.5 accent-violet-600" />
                        <span className="text-xs font-medium text-violet-700">RSI 14</span>
                        {showRSI && <span className="text-[10px] text-gray-400 ml-auto">70 / 50 / 30</span>}
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={showMACD} onChange={() => setShowMACD(v => !v)}
                          className="w-3.5 h-3.5 accent-blue-600" />
                        <span className="text-xs font-medium text-blue-700">MACD 12/26/9</span>
                        {showMACD && <span className="text-[10px] text-gray-400 ml-auto">Hist+Line+Signal</span>}
                      </label>
                    </div>
                    {showRSI && showMACD && (
                      <div className="mt-1.5 px-2 py-1 bg-blue-50 rounded text-[10px] text-blue-700 font-medium">
                        ✓ Both subcharts active — stacked below chart
                      </div>
                    )}
                  </div>

                  {/* Signal Labels / Cross markers */}
                  <div>
                    <div className="text-xs font-semibold text-gray-600 mb-1.5">Cross Signals</div>
                    <div className="space-y-1">
                      {[
                        { key: 'emaCross'  as const, label: 'EMA 9/21 Cross', dot: 'bg-amber-400',  desc: 'E↑ / E↓ arrows' },
                        { key: 'vwapCross' as const, label: 'VWAP Cross',     dot: 'bg-blue-500',   desc: 'V↑ / V↓ circles' },
                        { key: 'macdCross' as const, label: 'MACD Cross',     dot: 'bg-sky-500',    desc: 'M↑ / M↓ arrows' },
                      ].map(({ key, label, dot, desc }) => (
                        <label key={key} className="flex items-center gap-2 cursor-pointer group">
                          <input type="checkbox" checked={signalLabels[key]} onChange={() => toggleSignal(key)}
                            className="w-3.5 h-3.5 accent-blue-600" />
                          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dot}`} />
                          <span className="text-xs text-gray-700 flex-1">{label}</span>
                          <span className="text-[10px] text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity">{desc}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Overlays */}
                  <div>
                    <div className="text-xs font-semibold text-gray-600 mb-1.5">Overlays</div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { key: 'vwap'   as const, label: 'VWAP',      color: 'text-blue-600'    },
                        { key: 'ema9'   as const, label: 'EMA 9',     color: 'text-amber-600'   },
                        { key: 'ema21'  as const, label: 'EMA 21',    color: 'text-red-500'     },
                        { key: 'volume' as const, label: 'Volume',    color: 'text-gray-600'    },
                        { key: 'bb'     as const, label: 'Bollinger', color: 'text-violet-600'  },
                        { key: 'sma50'  as const, label: 'SMA 50',    color: 'text-cyan-600'    },
                        { key: 'sma200' as const, label: 'SMA 200',   color: 'text-emerald-600' },
                        { key: 'sr'     as const, label: 'S/R Levels',color: 'text-orange-600'  },
                      ].map(({ key, label, color }) => (
                        <label key={key} className="flex items-center gap-1.5 cursor-pointer py-0.5">
                          <input type="checkbox" checked={overlays[key]} onChange={() => toggleOverlay(key)}
                            className="w-3.5 h-3.5 accent-blue-600" />
                          <span className={`text-xs font-medium ${color}`}>{label}</span>
                        </label>
                      ))}
                    </div>
                    {overlays.sr && (
                      <div className="mt-1.5 px-2 py-1 bg-orange-50 border border-orange-100 rounded text-[10px] text-orange-700">
                        🟥 Red = Resistance · 🟩 Green = Support · Thickness = strength
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Chart area */}
        <div className="flex-1 p-3 overflow-hidden min-h-0 flex flex-col">
          <div className="bg-white rounded-xl border border-gray-200 flex-1 p-3 overflow-hidden min-h-0">
            {loading ? (
              <div className="flex items-center justify-center h-full text-gray-400 gap-2">
                <RefreshCw size={16} className="animate-spin" />
                <span className="text-sm">Loading chart…</span>
              </div>
            ) : (
              <PriceChartTV
                bars={bars}
                symbol={symbol}
                timeframe={timeframe}
                overlays={overlays}
                subcharts={subcharts}
                signalLabels={signalLabels}
                visibleBars={visibleBars}
                height={subcharts.length === 2 ? 560 : subcharts.length === 1 ? 460 : 360}
              />
            )}
          </div>

          {/* Time & Sales tape (compact) */}
          <div className="mt-2 bg-white rounded-xl border border-gray-200 h-28 overflow-hidden flex flex-col">
            <div className="px-3 py-1.5 border-b border-gray-100 flex-shrink-0 flex items-center gap-2">
              <Activity size={12} className="text-gray-400" />
              <span className="text-xs font-semibold text-gray-600">Time &amp; Sales</span>
              <span className={`ml-auto text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                sessionStatus.trading
                  ? 'bg-emerald-50 text-emerald-600'
                  : 'bg-orange-50 text-orange-500'
              }`}>
                {sessionStatus.trading ? 'Live prints' : 'Simulated · Market closed'}
              </span>
            </div>
            <div className="overflow-y-auto flex-1">
              <table className="w-full text-xs">
                <tbody>
                  {tape.map((t, i) => (
                    <tr key={i} className={`border-b border-gray-50 ${t.side === 'BUY' ? 'bg-emerald-50/30' : 'bg-red-50/20'}`}>
                      <td className="px-3 py-0.5 text-gray-400 font-mono text-[10px]">{t.time}</td>
                      <td className="px-2 py-0.5 font-mono font-bold text-gray-900 text-[11px]">{formatPrice(t.price, symbol)}</td>
                      <td className="px-2 py-0.5 font-mono text-gray-500 text-[11px] text-right">{t.size}</td>
                      <td className={`px-3 py-0.5 text-right font-bold text-[11px] ${t.side === 'BUY' ? 'text-emerald-600' : 'text-red-500'}`}>{t.side}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* ── RIGHT PANEL: Signal Board ─────────────────────────────────────── */}
      <div className="w-60 bg-white border-l border-gray-200 overflow-y-auto flex-shrink-0 flex flex-col">
        <div className="px-3 py-3 border-b border-gray-100">
          <div className="flex items-center gap-1.5">
            <Zap size={14} className="text-amber-500" />
            <h3 className="text-sm font-bold text-gray-900">Signal Board</h3>
            {!sessionStatus.trading && (
              <span className="ml-auto flex items-center gap-1 px-1.5 py-0.5 bg-orange-50 border border-orange-200 rounded text-[9px] font-semibold text-orange-600">
                <Clock size={9} /> Stale
              </span>
            )}
          </div>
          <div className="text-[10px] text-gray-400 mt-0.5">
            {sessionStatus.trading
              ? `Live trade context · ${symbol}`
              : `Last session data · values frozen · ${symbol}`}
          </div>
          {!sessionStatus.trading && (
            <div className="mt-1.5 px-2 py-1.5 bg-orange-50 border border-orange-100 rounded-lg">
              <p className="text-[10px] text-orange-700 leading-snug">
                <strong>Real data, not simulated.</strong> These indicator values are frozen from the last trading session close. They'll update live once {sessionStatus.detail.toLowerCase()}.
              </p>
            </div>
          )}
        </div>

        {!signalBoard || !ind ? (
          <div className="flex items-center justify-center flex-1 text-gray-300 text-xs">
            No live data
          </div>
        ) : (
          <div className="p-3 space-y-3 flex-1">

            {/* Overall bias score */}
            <div className={`rounded-xl p-2.5 border ${
              signalBoard.overallScore >= 7 ? 'bg-emerald-50 border-emerald-200' :
              signalBoard.overallScore >= 4 ? 'bg-amber-50 border-amber-200' :
              'bg-red-50 border-red-200'
            }`}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-gray-700">
                  {direction} Bias
                </span>
                <span className={`text-lg font-bold tabular-nums ${
                  signalBoard.overallScore >= 7 ? 'text-emerald-700' :
                  signalBoard.overallScore >= 4 ? 'text-amber-700' : 'text-red-700'
                }`}>{signalBoard.overallScore}/10</span>
              </div>
              <div className="h-1.5 bg-white/60 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-700 ${
                    signalBoard.overallScore >= 7 ? 'bg-emerald-500' :
                    signalBoard.overallScore >= 4 ? 'bg-amber-500' : 'bg-red-400'
                  }`}
                  style={{ width: `${signalBoard.overallScore * 10}%` }}
                />
              </div>
              <div className="text-[10px] text-gray-500 mt-1">
                {signalBoard.passCount}/6 conditions aligned
              </div>
            </div>

            {/* Indicators */}
            <div className="bg-gray-50 rounded-xl p-2.5">
              <div className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-2">Indicators</div>
              <SignalRow
                label="VWAP"
                value={signalBoard.vwapPos}
                status={
                  (direction === 'LONG' && signalBoard.vwapPos === 'ABOVE') ||
                  (direction === 'SHORT' && signalBoard.vwapPos === 'BELOW') ? 'green' : 'red'
                }
                sub={ind.vwap.toFixed(dec)}
              />
              <SignalRow
                label="EMA Stack"
                value={signalBoard.emaStack}
                status={
                  (direction === 'LONG' && signalBoard.emaStack === 'BULLISH') ||
                  (direction === 'SHORT' && signalBoard.emaStack === 'BEARISH') ? 'green' : 'red'
                }
              />
              <SignalRow
                label="RSI(14)"
                value={signalBoard.rsiVal.toFixed(1)}
                status={
                  signalBoard.rsiZone === 'NEUTRAL' ? 'green' :
                  signalBoard.rsiZone === 'OVERBOUGHT' && direction === 'LONG' ? 'red' :
                  signalBoard.rsiZone === 'OVERSOLD' && direction === 'SHORT' ? 'red' : 'yellow'
                }
                sub={signalBoard.rsiZone}
              />
              <SignalRow
                label="MACD"
                value={signalBoard.macdDir}
                status={
                  (direction === 'LONG' && signalBoard.macdDir === 'BULLISH') ||
                  (direction === 'SHORT' && signalBoard.macdDir === 'BEARISH') ? 'green' : 'red'
                }
                sub={`hist: ${ind.macdHistogram.toFixed(2)}`}
              />
              <SignalRow
                label="Volume"
                value={`${signalBoard.volRatio.toFixed(2)}× avg`}
                status={signalBoard.volRatio >= 1.2 ? 'green' : signalBoard.volRatio >= 0.7 ? 'yellow' : 'red'}
              />
              <SignalRow
                label="Session"
                value={isRTHNow ? 'RTH' : 'ETH'}
                status={isRTHNow ? 'green' : 'yellow'}
              />
              <SignalRow
                label="ATR(14)"
                value={`${ind.atr14.toFixed(2)} pts`}
                status={ind.atrMomentum === 'EXPANDING' ? 'green' : ind.atrMomentum === 'CONTRACTING' ? 'yellow' : 'gray'}
                sub={ind.atrMomentum}
              />
              <SignalRow
                label="Supertrend"
                value={ind.supertrendDirection === 'RISING' ? '▲ ATR Rising' : '▼ ATR Falling'}
                status={ind.supertrendDirection === 'RISING' ? 'green' : 'red'}
                sub={ind.supertrendFlipped ? '⚡ JUST FLIPPED' : ind.supertrendDirection}
              />
            </div>

            {/* EMA Cross state */}
            {(ind.ema912CrossUp || ind.ema912CrossDown) && (
              <div className={`rounded-lg px-2.5 py-2 border text-xs font-semibold animate-pulse ${
                ind.ema912CrossUp ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'
              }`}>
                {ind.ema912CrossUp ? '🟢 EMA 9/12 Bullish Cross!' : '🔴 EMA 9/12 Bearish Cross!'}
              </div>
            )}

            {/* Key Levels */}
            {quote && (
              <div className="bg-gray-50 rounded-xl p-2.5">
                <div className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-1.5">Key Levels</div>
                <LevelRow label="Sess H" price={quote.sessionHigh} current={quote.last} dec={dec} />
                <LevelRow label="VWAP"   price={ind.vwap}          current={quote.last} dec={dec} />
                <LevelRow label="EMA 9"  price={ind.ema9}           current={quote.last} dec={dec} />
                <LevelRow label="EMA 21" price={ind.ema21}          current={quote.last} dec={dec} />
                <LevelRow label={ind.supertrendDirection === 'RISING' ? 'ST ▲' : 'ST ▼'} price={ind.supertrendLine} current={quote.last} dec={dec} />
                <LevelRow label="Sess L" price={quote.sessionLow}   current={quote.last} dec={dec} />
                {ind.bbandsUpper > 0 && (
                  <LevelRow label="BB Up" price={ind.bbandsUpper} current={quote.last} dec={dec} />
                )}
                {ind.bbandsLower > 0 && (
                  <LevelRow label="BB Lo" price={ind.bbandsLower} current={quote.last} dec={dec} />
                )}
              </div>
            )}

            {/* Trade Checklist */}
            <div className="bg-gray-50 rounded-xl p-2.5">
              <div className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-1">
                {direction} Checklist
              </div>
              <CheckItem done={signalBoard.checkVwap}    text={direction === 'LONG' ? 'Price above VWAP' : 'Price below VWAP'} />
              <CheckItem done={signalBoard.checkEma}     text={direction === 'LONG' ? 'EMA 9 > EMA 21' : 'EMA 9 < EMA 21'} />
              <CheckItem done={signalBoard.checkRsi}     text={direction === 'LONG' ? 'RSI below 75 (crypto)' : 'RSI above 25 (crypto)'} />
              <CheckItem done={signalBoard.checkMacd}    text={direction === 'LONG' ? 'MACD histogram +' : 'MACD histogram −'} />
              <CheckItem done={signalBoard.checkVol}     text="Volume ≥ 0.8× avg" />
              <CheckItem done={signalBoard.checkSession} text={`${sessionStatus.emoji} Active session (NY/London)`} />
            </div>

            {/* ATR Stop Guide */}
            {ind && (
              <div className="border border-gray-200 rounded-xl p-2.5">
                <div className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-1.5">ATR Stop Guide</div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">1× ATR</span>
                    <span className="font-mono font-semibold text-amber-700">{ind.atr14.toFixed(2)} pts</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">2× ATR</span>
                    <span className="font-mono font-semibold text-gray-600">{(ind.atr14 * 2).toFixed(2)} pts</span>
                  </div>
                  {quote && (
                    <>
                      <div className="flex justify-between text-xs pt-1 border-t border-gray-100">
                        <span className="text-gray-500">1× {direction === 'LONG' ? 'Stop' : 'Cover'}</span>
                        <span className="font-mono font-bold text-red-600">
                          {direction === 'LONG'
                            ? (quote.last - ind.atr14).toFixed(dec)
                            : (quote.last + ind.atr14).toFixed(dec)}
                        </span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-500">2× {direction === 'LONG' ? 'Stop' : 'Cover'}</span>
                        <span className="font-mono text-gray-600">
                          {direction === 'LONG'
                            ? (quote.last - ind.atr14 * 2).toFixed(dec)
                            : (quote.last + ind.atr14 * 2).toFixed(dec)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

          </div>
        )}
      </div>

      </div>{/* ── end 3-col row ── */}

      {/* ── OPEN POSITIONS STRIP ─────────────────────────────────────────── */}
      {positions.length > 0 && (
        <div className="border-t border-gray-200 bg-white flex-shrink-0">
          <div className="px-3 py-1.5 border-b border-gray-100 flex items-center gap-2">
            <Target size={12} className="text-emerald-500" />
            <span className="text-xs font-semibold text-gray-700">Open Positions</span>
            <span className="ml-1 text-[10px] px-1.5 py-0.5 bg-emerald-50 text-emerald-700 rounded font-semibold border border-emerald-200">
              {positions.length} active
            </span>
            <span className="ml-auto text-[10px] text-gray-400">Live P&amp;L updates every 5s</span>
          </div>
          <div className="flex gap-3 px-3 py-2 overflow-x-auto">
            {positions.map(pos => {
              const posInst = INSTRUMENTS[pos.symbol];
              const currentPx = ctxQuotes[pos.symbol]?.last ?? pos.entryPrice;
              const priceDiff = pos.direction === 'LONG' ? currentPx - pos.entryPrice : pos.entryPrice - currentPx;
              const ticks = posInst ? Math.round(priceDiff / posInst.tickSize * 10) / 10 : 0;
              const pnl   = posInst ? ticks * posInst.tickValue * pos.quantity : 0;
              const stopDistTks = posInst ? Math.round(Math.abs(currentPx - pos.stopPrice)   / posInst.tickSize) : 0;
              const tgtDistTks  = posInst ? Math.round(Math.abs(pos.targetPrice - currentPx) / posInst.tickSize) : 0;
              const isAI = pos.setupUsed?.includes('AI');
              const dur  = Math.max(0, Math.round((Date.now() - new Date(pos.entryTime).getTime()) / 60000));
              return (
                <div key={pos.id} className={`flex-shrink-0 rounded-xl border px-3 py-2 flex items-center gap-3 min-w-[320px] ${pnl >= 0 ? 'border-emerald-200 bg-emerald-50/40' : 'border-red-200 bg-red-50/40'}`}>
                  {/* Direction arrow */}
                  <div className={`text-xl font-black leading-none ${pos.direction === 'LONG' ? 'text-emerald-600' : 'text-red-500'}`}>
                    {pos.direction === 'LONG' ? '▲' : '▼'}
                  </div>
                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-xs text-gray-900">{pos.symbol}</span>
                      <span className="text-[10px] text-gray-500 font-mono">{pos.quantity}ct @ {formatPrice(pos.entryPrice, pos.symbol)}</span>
                      {isAI && (
                        <span className="flex items-center gap-0.5 text-[9px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded font-semibold">
                          <BrainCircuit size={8} /> AI
                        </span>
                      )}
                      <span className="text-[10px] text-gray-400 ml-auto">{dur}m open</span>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-[10px] font-mono text-red-500">SL {formatPrice(pos.stopPrice, pos.symbol)} <span className="text-gray-400">({stopDistTks}tk)</span></span>
                      <span className="text-[10px] text-gray-300">|</span>
                      <span className="text-[10px] font-mono text-emerald-600">TP {formatPrice(pos.targetPrice, pos.symbol)} <span className="text-gray-400">({tgtDistTks}tk)</span></span>
                    </div>
                  </div>
                  {/* Live P&L */}
                  <div className={`text-right flex-shrink-0 ${pnl >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                    <div className="font-mono font-bold text-sm leading-tight">
                      {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                    </div>
                    <div className="text-[10px] font-mono text-gray-400">
                      {ticks >= 0 ? '+' : ''}{ticks.toFixed(1)} ticks
                    </div>
                  </div>
                  {/* Close */}
                  <button
                    onClick={() => handleClosePosition(pos.id)}
                    disabled={closingId === pos.id}
                    className="flex-shrink-0 px-2.5 py-1.5 bg-white hover:bg-red-500 hover:text-white text-gray-600 rounded-lg text-xs font-semibold transition-all disabled:opacity-50 border border-gray-200 hover:border-red-500 flex items-center gap-1"
                  >
                    {closingId === pos.id ? <RefreshCw size={10} className="animate-spin" /> : 'Close'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Order Confirmation Modal ──────────────────────────────────────── */}
      {showConfirm && quote && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="font-bold text-gray-900">Confirm Order</h2>
              <button onClick={() => setShowConfirm(false)} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-md hover:bg-gray-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {/* Signal snapshot */}
              {signalBoard && (
                <div className={`rounded-lg px-3 py-2 text-xs font-semibold flex items-center justify-between ${
                  signalBoard.overallScore >= 7 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                  signalBoard.overallScore >= 4 ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                  'bg-red-50 text-red-700 border border-red-200'
                }`}>
                  <span>Signal Score at Entry</span>
                  <span className="text-base font-bold">{signalBoard.overallScore}/10</span>
                </div>
              )}
              <div className="bg-gray-50 rounded-xl p-4 space-y-2">
                {[
                  ['Symbol', symbol],
                  ['Direction', direction],
                  ['Quantity', `${quantity} contract${quantity > 1 ? 's' : ''}`],
                  ['Order Type', orderType],
                  ['Est. Fill', formatPrice(quote.last, symbol)],
                  ['Margin Req.', `~$${inst?.typicalMargin.toLocaleString()}`],
                  ['Max Risk', riskCalc ? `$${riskCalc.riskDollar.toFixed(2)}` : 'Set in calc'],
                  ['R:R', riskCalc && riskCalc.rr > 0 ? `${riskCalc.rr.toFixed(2)}:1` : '—'],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between text-sm">
                    <span className="text-gray-500">{k}</span>
                    <span className={`font-semibold font-mono ${k === 'Direction' ? (direction === 'LONG' ? 'text-emerald-600' : 'text-red-500') : 'text-gray-900'}`}>{v}</span>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 text-xs text-amber-600 bg-amber-50 px-3 py-2 rounded-lg">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                Paper trade — no real money at risk
              </div>
              {aiCloserEnabled && (
                <div className="flex items-center gap-2 text-xs text-violet-700 bg-violet-50 px-3 py-2 rounded-lg border border-violet-200">
                  <BrainCircuit className="w-3.5 h-3.5 flex-shrink-0" />
                  AI Closer will manage exits automatically
                </div>
              )}
            </div>
            <div className="flex gap-3 px-5 pb-5">
              <button onClick={() => setShowConfirm(false)} className="flex-1 py-2.5 border border-gray-200 text-gray-600 rounded-xl text-sm font-semibold hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={placeOrder}
                className={`flex-1 py-2.5 text-white rounded-xl text-sm font-bold ${direction === 'LONG' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-red-500 hover:bg-red-600'}`}>
                Confirm {direction === 'LONG' ? '▲ BUY' : '▼ SELL'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}