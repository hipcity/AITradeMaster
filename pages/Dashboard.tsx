import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { TrendingUp, TrendingDown, Activity, Target, DollarSign, BarChart2, RefreshCw, ChevronDown, ArrowUpRight, ArrowDownRight, Zap, ShieldOff, ShieldCheck, Timer, Lock, Bitcoin } from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import { useMarketData } from '../context/MarketDataContext';
import { PriceChartTV } from '../components/shared/PriceChartTV';
import { INSTRUMENTS, formatPrice, deriveTradePnL, deriveTradeTicks } from '../data/instruments';
import type { AccountData, Position, Trade, Quote, OHLCVBar, PendingExecution } from '../types/futures';

const PULSE_SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'DOGE-USD'];
const CHART_SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'AVAX-USD', 'LINK-USD', 'XRP-USD', 'DOGE-USD', 'BNB-USD'];

function fmt$(n: number, digits?: number) {
  const abs = Math.abs(n);
  // Auto-select 4 dp for sub-cent P&L so tiny positions (1 XRP, 1 DOGE)
  // don't silently display as $0.00
  const dp = digits ?? (abs > 0 && abs < 0.005 ? 4 : 2);
  return (n < 0 ? '-' : '') + '$' + abs.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function fmtPct(n: number) { return (n >= 0 ? '+' : '') + n.toFixed(2) + '%'; }
function fmtTicks(ticks: number) { return (ticks >= 0 ? '+' : '') + ticks.toFixed(1) + ' tks'; }
function fmtDuration(mins: number) {
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export default function Dashboard() {
  const {
    quotes: liveQuotes, indicators, isRTHNow, sessionMinute, isPolling, lastUpdateTime, isLive,
    activeContracts,
    isExchangeOpen,
    masterKillSwitch, setMasterKillSwitch,
    pendingExecutions, executeHunterPending, dismissHunterPending,
    liveAISignals, autoCloseCount, aiCloserSettings,
  } = useMarketData();

  const [account, setAccount]     = useState<AccountData | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [trades, setTrades]       = useState<Trade[]>([]);
  const [bars, setBars]           = useState<OHLCVBar[]>([]);
  const [loading, setLoading]     = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [chartSymbol, setChartSymbol] = useState('BTC-USD');
  const [chartSymbolOpen, setChartSymbolOpen] = useState(false);
  const warnToastedRef = React.useRef(false);

  // ── Crypto sentiment data (free APIs, no key required) ───────────────────
  const [fearGreed, setFearGreed] = useState<{ value: string; label: string } | null>(null);
  const [btcDominance, setBtcDominance] = useState<number | null>(null);

  useEffect(() => {
    // Fear & Greed from alternative.me (free, no key)
    fetch('https://api.alternative.me/fng/?limit=1')
      .then(r => r.json())
      .then(d => {
        const v = d?.data?.[0];
        if (v) setFearGreed({ value: v.value, label: v.value_classification });
      })
      .catch(() => {});

    // BTC dominance from CoinGecko free tier (no key for basic)
    fetch('https://api.coingecko.com/api/v3/global')
      .then(r => r.json())
      .then(d => {
        const dom = d?.data?.market_cap_percentage?.btc;
        if (dom != null) setBtcDominance(parseFloat(dom.toFixed(1)));
      })
      .catch(() => {});
  }, []);

  const fgColor = fearGreed
    ? Number(fearGreed.value) >= 75 ? 'text-red-600 bg-red-50 border-red-200'
    : Number(fearGreed.value) >= 55 ? 'text-amber-600 bg-amber-50 border-amber-200'
    : Number(fearGreed.value) >= 45 ? 'text-gray-600 bg-gray-50 border-gray-200'
    : Number(fearGreed.value) >= 25 ? 'text-violet-600 bg-violet-50 border-violet-200'
    : 'text-blue-600 bg-blue-50 border-blue-200'
    : 'text-gray-400 bg-gray-50 border-gray-200';

  const DEFAULT_OVERLAYS = { bb: false, ema9: true, ema21: true, sma50: false, sma200: false, vwap: true, volume: false };

  const load = useCallback(async () => {
    try {
      // allSettled: one failure never aborts the others (handles server cold-starts)
      const [accResult, posResult, trdResult, barsResult] = await Promise.allSettled([
        api.getAccount(),
        api.getPositions(),
        api.getTrades(),
        api.getBars(chartSymbol, '5m', 120),
      ]);

      if (accResult.status  === 'fulfilled') setAccount(accResult.value);
      if (posResult.status  === 'fulfilled') setPositions(posResult.value);
      if (trdResult.status  === 'fulfilled') setTrades(trdResult.value);
      if (barsResult.status === 'fulfilled') setBars(barsResult.value);

      setLastRefresh(new Date());

      // Log individual failures without blocking the rest of the UI
      const names = ['account', 'positions', 'trades', 'bars'];
      [accResult, posResult, trdResult, barsResult].forEach((r, i) => {
        if (r.status === 'rejected') {
          console.warn(`Dashboard: ${names[i]} fetch failed —`, r.reason?.message ?? r.reason);
        }
      });

      // Surface a single, non-spamming warning toast when server data is unavailable
      const criticalFailed = [accResult, posResult, trdResult].some(r => r.status === 'rejected');
      if (criticalFailed && !warnToastedRef.current) {
        warnToastedRef.current = true;
        toast.warning('Server warming up — some data may be delayed', {
          description: 'Data will refresh automatically every 15 s',
          duration: 5000,
        });
        // Allow the warning to re-appear after 60 s of continued failure
        setTimeout(() => { warnToastedRef.current = false; }, 60_000);
      }
    } catch (err) {
      console.error('Dashboard load error:', err);
    } finally {
      setLoading(false);
    }
  }, [chartSymbol]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const quotes = liveQuotes;

  // ── Client-side live enrichment — re-runs every time context quotes update
  // (every ~5s from Coinbase WS / REST poll). Previously the Dashboard only used
  // server-computed values refreshed every 15s, so "Current" and P&L columns
  // appeared frozen between polls.
  const enrichedPositions = useMemo(() => positions.map(pos => {
    const lq = liveQuotes[pos.symbol];
    if (!lq?.last) return pos; // fall back to server-computed values
    const priceDiff = lq.last - pos.entryPrice;
    const mult = pos.direction === 'LONG' ? 1 : -1;
    const lotSize = INSTRUMENTS[pos.symbol]?.lotSize ?? 1;
    const unrealizedPnL = priceDiff * mult * pos.quantity * lotSize;
    const inst = INSTRUMENTS[pos.symbol];
    const unrealizedTicks = inst ? (priceDiff / inst.tickSize) * mult : 0;
    const durationMins = Math.floor((Date.now() - new Date(pos.entryTime).getTime()) / 60000);
    return { ...pos, currentPrice: lq.last, unrealizedPnL, unrealizedTicks, durationMins };
  }), [positions, liveQuotes]);

  const todayTrades = trades.filter(t => {
    const d = new Date(t.exitTime);
    const now = new Date();
    return d.toDateString() === now.toDateString();
  });

  const todayPnL = account?.todayPnL ?? 0;
  // Always use deriveTradePnL so display is correct even for trades stored before the lot-size fix
  const todayWins   = todayTrades.filter(t => deriveTradePnL(t) > 0).length;
  const todayLosses = todayTrades.filter(t => deriveTradePnL(t) <= 0).length;
  const winRate = todayTrades.length > 0 ? (todayWins / todayTrades.length) * 100 : 0;
  const totalUnrealizedPnL = enrichedPositions.reduce((s, p) => s + (p.unrealizedPnL ?? 0), 0);

  const closePosition = async (id: string) => {
    try {
      const result = await api.closePosition(id);
      toast.success(`Position closed — ${fmt$(result.realizedPnL)}`);
      load();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <RefreshCw className="w-8 h-8 text-violet-500 animate-spin mx-auto mb-2" />
          <p className="text-gray-500 text-sm">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-gray-500">Paper Trading · Crypto · 24/7 Live Market</p>
        </div>
        <div className="flex items-center gap-2">
          {/* BTC Dominance chip */}
          {btcDominance !== null && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border bg-amber-50 border-amber-200 text-amber-700">
              <Bitcoin className="w-3 h-3" />
              BTC Dom {btcDominance}%
            </div>
          )}
          {/* Fear & Greed chip */}
          {fearGreed && (
            <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${fgColor}`}>
              <span>{Number(fearGreed.value) >= 60 ? '🤑' : Number(fearGreed.value) <= 30 ? '😱' : '😐'}</span>
              F&G {fearGreed.value} · {fearGreed.label}
            </div>
          )}
          {/* Kill switch toggle */}
          <button
            onClick={() => setMasterKillSwitch(!masterKillSwitch)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
              masterKillSwitch
                ? 'bg-red-50 border-red-300 text-red-700 hover:bg-red-100'
                : 'bg-green-50 border-green-200 text-green-700 hover:bg-green-100'
            }`}
          >
            {masterKillSwitch ? <ShieldOff className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            {masterKillSwitch ? 'Kill Switch ON' : 'Auto Armed'}
          </button>
          {/* 24/7 Live badge */}
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
            isLive ? 'bg-green-50 border-green-200 text-green-700' : 'bg-violet-50 border-violet-200 text-violet-600'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-green-500 animate-pulse' : 'bg-violet-400 animate-pulse'}`} />
            {isLive ? '⚡ Live Stream' : '🌐 24/7 Live'}
          </div>
          <span className="text-xs text-gray-400">Updated {lastRefresh.toLocaleTimeString()}</span>
          <button onClick={load} className="p-1.5 text-gray-500 hover:text-violet-600 hover:bg-violet-50 rounded-md transition-colors">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ── Kill Switch Banner (replaces CME Globex banner) ── */}
      {masterKillSwitch && (
        <div className="bg-red-50 border-2 border-red-200 rounded-xl px-5 py-4 flex items-center gap-4 shadow-sm">
          <div className="text-3xl flex-shrink-0">🔴</div>
          <div className="flex-1">
            <div className="font-bold text-red-800 text-base">Kill Switch ENGAGED — All Auto-Execution Halted</div>
            <div className="text-red-600 text-sm mt-0.5">
              All hunter auto-executions are blocked. Crypto markets are 24/7 — disarm the kill switch when ready to resume hunting.
            </div>
          </div>
          <button
            onClick={() => setMasterKillSwitch(false)}
            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold transition-colors"
          >
            Disarm
          </button>
        </div>
      )}

      {/* ── Pending Executions ── */}
      {pendingExecutions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-700">
            <Timer className="w-4 h-4" />
            {pendingExecutions.length} Pending Execution{pendingExecutions.length !== 1 ? 's' : ''} — Act within 3 minutes
          </div>
          {pendingExecutions.map(pend => {
            const secsLeft = Math.max(0, Math.round((pend.expiresAt - Date.now()) / 1000));
            const minsStr  = `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, '0')}`;
            const urgent   = secsLeft < 60;
            return (
              <div key={pend.id} className={`bg-amber-50 border-2 rounded-xl px-4 py-3 flex items-center gap-4 ${urgent ? 'border-red-300 animate-pulse' : 'border-amber-200'}`}>
                <div className="flex-1">
                  <div className="font-bold text-gray-900 text-sm">{pend.hunterName}</div>
                  <div className="text-xs text-gray-600 mt-0.5">
                    <span className="font-mono font-semibold text-blue-700">{pend.symbol}</span>
                    {' '}
                    <span className={`px-1.5 py-0.5 rounded text-white text-xs font-bold ${pend.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>
                      {pend.direction}
                    </span>
                    {' '}× {pend.contracts} @ {pend.triggerPrice.toFixed(2)} · T1 +{pend.target1Ticks}tks · Stop -{pend.stopTicks}tks
                  </div>
                </div>
                <div className={`text-lg font-mono font-bold ${urgent ? 'text-red-600' : 'text-amber-700'}`}>
                  {minsStr}
                </div>
                <button onClick={() => executeHunterPending(pend.id)} className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-xs font-bold transition-colors">
                  Execute
                </button>
                <button onClick={() => dismissHunterPending(pend.id)} className="px-3 py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-700 rounded-lg text-xs font-semibold transition-colors">
                  Dismiss
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-6 gap-4">
        <KPICard
          label="P&L Today"
          value={fmt$(todayPnL)}
          sub={account ? fmtPct((todayPnL / account.startingBalance) * 100) : '0%'}
          positive={todayPnL >= 0}
          icon={<DollarSign className="w-4 h-4" />}
          color="blue"
        />
        <KPICard
          label="Open Positions"
          value={String(positions.length)}
          sub={`${fmt$(totalUnrealizedPnL)} unrealized`}
          positive={totalUnrealizedPnL >= 0}
          icon={<Activity className="w-4 h-4" />}
          color="indigo"
        />
        <KPICard
          label="Realized P&L"
          value={fmt$(todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0))}
          sub={`${todayTrades.length} trades closed`}
          positive={todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0) >= 0}
          icon={<BarChart2 className="w-4 h-4" />}
          color="teal"
        />
        <KPICard
          label="Margin Used"
          value={fmt$(account?.marginUsed ?? 0, 0)}
          sub={`${fmt$(account?.availableForTrading ?? 0, 0)} free`}
          positive={true}
          icon={<DollarSign className="w-4 h-4" />}
          color="amber"
          neutral
        />
        <KPICard
          label="Win Rate"
          value={`${winRate.toFixed(0)}%`}
          sub={`${todayWins}W / ${todayLosses}L`}
          positive={winRate >= 50}
          icon={<Target className="w-4 h-4" />}
          color="green"
        />
        <KPICard
          label="Net Liq Value"
          value={fmt$(account?.netLiq ?? 50000, 0)}
          sub={`Started ${fmt$(account?.startingBalance ?? 50000, 0)}`}
          positive={(account?.netLiq ?? 50000) >= (account?.startingBalance ?? 50000)}
          icon={<TrendingUp className="w-4 h-4" />}
          color="purple"
        />
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-5 gap-4">
        {/* LEFT — Chart + Positions */}
        <div className="col-span-3 space-y-4">
          {/* Mini Chart */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="flex items-center justify-between px-4 pt-3 pb-2">
              <div className="flex items-center gap-2">
                {/* Chart symbol picker */}
                <div className="relative">
                  <button
                    onClick={() => setChartSymbolOpen(!chartSymbolOpen)}
                    className="flex items-center gap-1.5 font-semibold text-gray-900 text-sm hover:text-blue-700 transition-colors"
                  >
                    <span className="font-mono text-blue-700">{chartSymbol}</span>
                    <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
                  </button>
                  {chartSymbolOpen && (
                    <div className="absolute top-full left-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl z-50 min-w-28">
                      {CHART_SYMBOLS.map(s => (
                        <button
                          key={s}
                          onClick={() => { setChartSymbol(s); setChartSymbolOpen(false); }}
                          className={`w-full px-3 py-2 text-left text-xs font-mono font-semibold hover:bg-blue-50 ${s === chartSymbol ? 'bg-blue-50 text-blue-700' : 'text-gray-700'}`}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {liveQuotes[chartSymbol] && (
                  <span className={`text-xs font-mono font-semibold ${liveQuotes[chartSymbol].change >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                    {formatPrice(liveQuotes[chartSymbol].last, chartSymbol)} {liveQuotes[chartSymbol].change >= 0 ? '▲' : '▼'} {Math.abs(liveQuotes[chartSymbol].change).toFixed(2)}
                  </span>
                )}
                {/* Active contract badge */}
                {activeContracts[chartSymbol]?.expiryLabel && (
                  <span className="px-1.5 py-0.5 bg-indigo-50 border border-indigo-100 rounded text-[10px] font-semibold text-indigo-600 font-mono">
                    {activeContracts[chartSymbol].activeContract} · {activeContracts[chartSymbol].expiryLabel}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className={`flex items-center gap-1 text-xs font-semibold ${isLive ? 'text-green-600' : 'text-gray-400'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-green-500 animate-pulse' : 'bg-gray-300'}`} />
                  {isLive ? '⚡ Live' : '5s poll'}
                </span>
              </div>
            </div>
            <PriceChartTV bars={bars} symbol={chartSymbol} timeframe="5m" overlays={DEFAULT_OVERLAYS} subcharts={[]} height={260} compact />
          </div>

          {/* Active Positions */}
          <div className="bg-white rounded-xl border border-gray-200">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-gray-900 text-sm">Active Positions</h3>
                {positions.length > 0 && (
                  <span className="flex items-center gap-1 text-[10px] font-semibold text-green-600">
                    <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                    Live P&L
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {lastUpdateTime && positions.length > 0 && (
                  <span className="text-[10px] text-gray-400">
                    Updated {lastUpdateTime.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                  </span>
                )}
                <span className="text-xs text-gray-400">{positions.length} open</span>
              </div>
            </div>
            {positions.length === 0 ? (
              <div className="py-10 text-center text-gray-400 text-sm">
                <Activity className="w-8 h-8 mx-auto mb-2 opacity-30" />
                No open positions — use Hunter Trader to enter a trade
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-100">
                      {['Symbol', 'Dir', 'Qty', 'Entry', 'Current', 'P&L', 'Ticks', 'Stop', 'Target', 'Time', ''].map(h => (
                        <th key={h} className="px-3 py-2 text-left text-gray-500 font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {enrichedPositions.map(pos => {
                      const pnl = pos.unrealizedPnL ?? 0;
                      const ticks = pos.unrealizedTicks ?? 0;
                      const isGain = pnl >= 0;
                      return (
                        <tr key={pos.id} className="border-b border-gray-50 hover:bg-gray-50">
                          <td className="px-3 py-2 font-mono font-semibold text-gray-900">{pos.symbol}</td>
                          <td className="px-3 py-2">
                            <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-bold text-white text-xs ${pos.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>
                              {pos.direction === 'LONG' ? '▲' : '▼'} {pos.direction}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono">{pos.quantity}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(pos.entryPrice, pos.symbol)}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(pos.currentPrice ?? pos.entryPrice, pos.symbol)}</td>
                          <td className={`px-3 py-2 font-mono font-semibold ${isGain ? 'text-green-600' : 'text-red-500'}`}>
                            {fmt$(pnl)}
                          </td>
                          <td className={`px-3 py-2 font-mono ${isGain ? 'text-green-600' : 'text-red-500'}`}>
                            {fmtTicks(ticks)}
                          </td>
                          <td className="px-3 py-2 font-mono text-red-400">{formatPrice(pos.stopPrice, pos.symbol)}</td>
                          <td className="px-3 py-2 font-mono text-green-600">{formatPrice(pos.targetPrice, pos.symbol)}</td>
                          <td className="px-3 py-2 text-gray-400">{fmtDuration(pos.durationMins ?? 0)}</td>
                          <td className="px-3 py-2">
                            <button onClick={() => closePosition(pos.id)} className="px-2 py-0.5 text-xs bg-red-50 text-red-600 hover:bg-red-100 rounded font-medium">
                              Close
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT Sidebar */}
        <div className="col-span-2 space-y-4">
          {/* Market Pulse */}
          <div className="bg-white rounded-xl border border-gray-200">
            <div className="px-4 py-3 border-b border-gray-100">
              <h3 className="font-semibold text-gray-900 text-sm">Market Pulse</h3>
            </div>
            <div className="divide-y divide-gray-50">
              {PULSE_SYMBOLS.map(sym => {
                const q = quotes[sym];
                const inst = INSTRUMENTS[sym];
                if (!q) return (
                  <div key={sym} className="px-4 py-3 flex items-center justify-between">
                    <span className="text-sm font-mono font-semibold text-gray-700">{sym}</span>
                    <div className="w-16 h-4 bg-gray-100 rounded animate-pulse" />
                  </div>
                );
                const up = q.change >= 0;
                return (
                  <div key={sym} className="px-4 py-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm font-mono font-bold text-gray-900">{sym}</span>
                        <span className="text-xs text-gray-400 ml-1.5">{inst?.name?.replace('E-mini ', '')}</span>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-mono font-semibold text-gray-900">{formatPrice(q.last, sym)}</div>
                        <div className={`text-xs font-mono flex items-center justify-end gap-0.5 ${up ? 'text-green-600' : 'text-red-500'}`}>
                          {up ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
                          {fmt$(q.change)} ({fmtPct(q.changePct)})
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-3 mt-1 text-xs text-gray-400 font-mono">
                      <span>H: {formatPrice(q.sessionHigh, sym)}</span>
                      <span>L: {formatPrice(q.sessionLow, sym)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Account Snapshot */}
          <div className="bg-white rounded-xl border border-gray-200">
            <div className="px-4 py-3 border-b border-gray-100">
              <h3 className="font-semibold text-gray-900 text-sm">Account Snapshot</h3>
            </div>
            <div className="px-4 py-3 space-y-2.5">
              {[
                { label: 'Paper Balance', value: fmt$(account?.currentBalance ?? 50000) },
                { label: 'Today\'s P&L', value: fmt$(todayPnL), colored: true, val: todayPnL },
                { label: 'Unrealized P&L', value: fmt$(totalUnrealizedPnL), colored: true, val: totalUnrealizedPnL },
                { label: 'Margin Used', value: fmt$(account?.marginUsed ?? 0) },
                { label: 'Net Liq Value', value: fmt$(account?.netLiq ?? 50000) },
              ].map(({ label, value, colored, val }) => (
                <div key={label} className="flex items-center justify-between text-sm">
                  <span className="text-gray-500">{label}</span>
                  <span className={`font-semibold font-mono ${colored ? (val! >= 0 ? 'text-green-600' : 'text-red-500') : 'text-gray-900'}`}>
                    {value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Drawdown */}
          {account && (
            <div className="bg-white rounded-xl border border-gray-200 px-4 py-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-semibold text-gray-900 text-sm">Drawdown</h3>
                <span className="text-xs text-gray-400">from peak</span>
              </div>
              <div className="text-2xl font-bold font-mono text-red-500 mb-1">
                -{fmt$(account.maxDrawdown)}
              </div>
              <div className="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-red-400 rounded-full transition-all"
                  style={{ width: `${Math.min(100, (account.maxDrawdown / account.startingBalance) * 100)}%` }}
                />
              </div>
              <div className="text-xs text-gray-400 mt-1">
                Daily limit: $2,000 · {fmt$(Math.max(0, 2000 - Math.abs(account.todayPnL ?? 0)))} remaining
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Closed Today */}
      <div className="bg-white rounded-xl border border-gray-200">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
          <h3 className="font-semibold text-gray-900 text-sm">Closed Today</h3>
          <div className="flex gap-4 text-xs text-gray-500">
            <span className="text-green-600 font-semibold">{todayWins}W</span>
            <span className="text-red-500 font-semibold">{todayLosses}L</span>
            <span className={`font-semibold ${todayPnL >= 0 ? 'text-green-600' : 'text-red-500'}`}>{fmt$(todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0))}</span>
          </div>
        </div>
        {todayTrades.length === 0 ? (
          <div className="py-8 text-center text-gray-400 text-sm">No closed trades today</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-gray-100">
                  {['Symbol', 'Dir', 'Qty', 'Entry', 'Exit', 'P&L', 'Ticks', 'Duration', 'Setup', 'Exit Reason'].map(h => (
                    <th key={h} className="px-3 py-2 text-left text-gray-500 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {todayTrades.map(trade => {
                  const displayPnL   = deriveTradePnL(trade);
                  const displayTicks = deriveTradeTicks(trade);
                  const win = displayPnL > 0;
                  return (
                    <tr key={trade.id} className="border-b border-gray-50 hover:bg-gray-50">
                      <td className="px-3 py-2 font-mono font-semibold">{trade.symbol}</td>
                      <td className="px-3 py-2">
                        <span className={`px-1.5 py-0.5 rounded text-white font-bold text-xs ${trade.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>
                          {trade.direction}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono">{trade.quantity}</td>
                      <td className="px-3 py-2 font-mono">{formatPrice(trade.entryPrice, trade.symbol)}</td>
                      <td className="px-3 py-2 font-mono">{formatPrice(trade.exitPrice, trade.symbol)}</td>
                      <td className={`px-3 py-2 font-mono font-semibold ${win ? 'text-green-600' : 'text-red-500'}`}>{fmt$(displayPnL)}</td>
                      <td className={`px-3 py-2 font-mono ${win ? 'text-green-600' : 'text-red-500'}`}>{fmtTicks(displayTicks)}</td>
                      <td className="px-3 py-2 text-gray-400">{fmtDuration(trade.durationMins)}</td>
                      <td className="px-3 py-2 text-gray-500">{trade.setupUsed || '—'}</td>
                      <td className="px-3 py-2">
                        <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-xs">{trade.exitReason.replace('_', ' ')}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Note about mock data */}
      {!isLive && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-xs text-amber-700 flex items-center gap-2">
          <span className="font-semibold">📡 Connecting to Coinbase Exchange…</span>
          <span>Prices are sourced live from <strong>api.exchange.coinbase.com</strong>. WebSocket is establishing — REST polling active in the meantime.</span>
        </div>
      )}
    </div>
  );
}

function KPICard({ label, value, sub, positive, icon, color, neutral }: {
  label: string; value: string; sub: string; positive: boolean;
  icon: React.ReactNode; color: string; neutral?: boolean;
}) {
  const colors: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600', indigo: 'bg-indigo-50 text-indigo-600',
    teal: 'bg-teal-50 text-teal-600', amber: 'bg-amber-50 text-amber-600',
    green: 'bg-green-50 text-green-600', purple: 'bg-purple-50 text-purple-600',
  };
  return (
    <div className="bg-white rounded-xl border border-gray-200 px-4 py-3">
      <div className="flex items-center gap-2 mb-2">
        <div className={`p-1.5 rounded-md ${colors[color]}`}>{icon}</div>
        <span className="text-xs text-gray-500 font-medium">{label}</span>
      </div>
      <div className="text-lg font-bold font-mono text-gray-900">{value}</div>
      <div className={`text-xs mt-0.5 ${neutral ? 'text-gray-500' : positive ? 'text-green-600' : 'text-red-500'}`}>{sub}</div>
    </div>
  );
}