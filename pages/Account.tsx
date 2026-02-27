import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  RefreshCw, AlertTriangle, CheckCircle, XCircle, RotateCcw,
  Wifi, WifiOff, Bitcoin, Activity, DollarSign, ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import * as api from '../lib/api';
import { INSTRUMENTS } from '../data/instruments';
import { useMarketData } from '../context/MarketDataContext';
import type { AccountData, Position } from '../types/futures';

function fmt$(n: number, d = 2) {
  const abs = Math.abs(n);
  // Adaptive precision: sub-cent values get 4 dp so 1 XRP/DOGE doesn't show $0.00
  const dp = d === 2 && abs > 0 && abs < 0.005 ? 4 : d;
  return '$' + abs.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function fmtSigned$(n: number, d = 2)  { return (n >= 0 ? '+' : '-') + fmt$(Math.abs(n), d); }
function fmtPct(n: number)      { return (n >= 0 ? '+' : '') + n.toFixed(2) + '%'; }

export default function Account() {
  const { wsState, isLive, quotes: liveQuotes, lastUpdateTime } = useMarketData();

  const [account,        setAccount]        = useState<AccountData | null>(null);
  const [positions,      setPositions]      = useState<Position[]>([]);
  const [cbStatus,       setCbStatus]       = useState<{ connected: boolean; environment: string; connectedAt: string | null }>({ connected: false, environment: 'paper', connectedAt: null });
  const [loading,        setLoading]        = useState(true);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetting,      setResetting]      = useState(false);

  const load = useCallback(async () => {
    try {
      const [acc, pos, cb] = await Promise.all([
        api.getAccount(),
        api.getPositions(),
        api.coinbaseStatus().catch(() => ({ connected: false, environment: 'paper', connectedAt: null })),
      ]);
      setAccount(acc);
      setPositions(pos);
      setCbStatus(cb as any);
    } catch (err) { console.error(err); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const resetAccount = async () => {
    setResetting(true);
    try {
      await api.resetAccount();
      toast.success('✅ Paper account reset to $50,000');
      setShowResetModal(false);
      load();
    } catch (err: any) { toast.error(err.message); }
    setResetting(false);
  };

  if (loading) return (
    <div className="flex items-center justify-center h-full">
      <RefreshCw className="w-6 h-6 text-blue-500 animate-spin" />
    </div>
  );
  if (!account) return (
    <div className="flex items-center justify-center h-full text-gray-400">Failed to load account</div>
  );

  const returnPct    = ((account.currentBalance - account.startingBalance) / account.startingBalance) * 100;
  const drawdownPct  = account.peakBalance > 0 ? (account.maxDrawdown / account.peakBalance) * 100 : 0;
  const dailyLoss    = account.todayPnL < 0 ? Math.abs(account.todayPnL) : 0;
  const dailyLimitPct = (dailyLoss / 2000) * 100;
  const curveData    = [{ date: 'Start', balance: account.startingBalance }, ...(account.equityCurve || [])];

  const ttConnected  = wsState === 'CONNECTED';
  const sessionName  = (() => {
    const u = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    if (u < 4 * 60)              return { name: 'Asia', emoji: '🌏' };
    if (u >= 7 * 60 && u < 9 * 60) return { name: 'London', emoji: '🏛️' };
    if (u >= 13 * 60 && u < 16 * 60) return { name: 'New York', emoji: '🗽' };
    return { name: 'Overnight', emoji: '🌙' };
  })();

  // Live-enrich positions with context quotes so P&L updates without a reload
  const enrichedPositions = useMemo(() => positions.map(pos => {
    const lq = liveQuotes[pos.symbol];
    if (!lq?.last) return pos;
    const priceDiff = lq.last - pos.entryPrice;
    const mult = pos.direction === 'LONG' ? 1 : -1;
    const inst = INSTRUMENTS[pos.symbol];
    const lotSize = inst?.lotSize ?? 1;
    const unrealizedPnL = priceDiff * mult * pos.quantity * lotSize;
    const unrealizedTicks = inst ? (priceDiff / inst.tickSize) * mult : 0;
    return { ...pos, currentPrice: lq.last, unrealizedPnL, unrealizedTicks };
  }), [positions, liveQuotes]);

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">🏦 Paper Account</h1>
          <p className="text-sm text-gray-500">Crypto Hunter — AI Trader · Simulated funds only · No real money at risk</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
            <RefreshCw className="w-4 h-4" />
          </button>
          <button onClick={() => setShowResetModal(true)}
            className="flex items-center gap-2 px-3 py-1.5 border border-red-200 text-red-600 hover:bg-red-50 rounded-lg text-sm font-semibold transition-colors">
            <RotateCcw className="w-3.5 h-3.5" /> Reset Account
          </button>
        </div>
      </div>

      {/* Status Bar */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* Live data stream status */}
        <div className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
          isLive ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'
        }`}>
          {isLive
            ? <><Wifi className="w-3.5 h-3.5" /> Coinbase Exchange · Live Stream</>
            : <><WifiOff className="w-3.5 h-3.5" /> Coinbase WS · Connecting…</>
          }
        </div>
        {/* Coinbase order routing status */}
        <div className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
          cbStatus.connected ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-gray-50 border-gray-200 text-gray-500'
        }`}>
          <Bitcoin className="w-3.5 h-3.5" />
          {cbStatus.connected ? `Coinbase Orders · ${cbStatus.environment}` : 'Coinbase Orders · Paper only'}
        </div>
        {/* Session */}
        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-violet-50 border-violet-200 text-violet-700 text-xs font-semibold">
          <Activity className="w-3.5 h-3.5" />
          {sessionName.emoji} {sessionName.name} Session · 24/7
        </div>
        {/* Execution mode */}
        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-amber-50 border-amber-200 text-amber-700 text-xs font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          PAPER ONLY · Supabase KV
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        {/* Account Summary */}
        <div className="col-span-1 space-y-4">
          <div className="bg-white rounded-xl border border-gray-200 p-5">
            <h3 className="font-semibold text-gray-900 text-sm mb-4">Account Summary</h3>
            <div className="space-y-3">
              {[
                { label: 'Starting Balance',    value: fmt$(account.startingBalance),                                                       color: '' },
                { label: 'Current Balance',     value: fmt$(account.currentBalance),                                                        color: '' },
                { label: "Today's P&L",         value: fmtSigned$(account.todayPnL),                                                       color: account.todayPnL >= 0 ? 'text-green-600' : 'text-red-500' },
                { label: 'Total Return',        value: `${fmtSigned$(account.currentBalance - account.startingBalance)} (${fmtPct(returnPct)})`, color: returnPct >= 0 ? 'text-green-600' : 'text-red-500' },
                { label: 'Unrealized P&L',      value: fmtSigned$(account.unrealizedPnL),                                                  color: account.unrealizedPnL >= 0 ? 'text-green-600' : 'text-red-500' },
                { label: 'Net Liquidation',     value: fmt$(account.netLiq),                                                               color: '' },
                { label: 'Available to Trade',  value: fmt$(account.availableForTrading),                                                   color: '' },
                { label: 'Open Positions',      value: `${account.openPositions} position${account.openPositions !== 1 ? 's' : ''}`,        color: '' },
              ].map(({ label, value, color }) => (
                <div key={label} className="flex items-center justify-between text-sm">
                  <span className="text-gray-500">{label}</span>
                  <span className={`font-semibold font-mono ${color || 'text-gray-900'}`}>{value}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Data Source Info */}
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <h3 className="font-semibold text-gray-900 text-sm mb-3 flex items-center gap-2">
              <Activity className="w-4 h-4 text-blue-500" /> Market Data Sources
            </h3>
            <div className="space-y-2.5 text-xs">
              {/* Coinbase Exchange WebSocket — PRIMARY */}
              <div className="flex items-start gap-2">
                <div className={`w-2 h-2 rounded-full mt-1 flex-shrink-0 ${isLive ? 'bg-green-500 animate-pulse' : 'bg-amber-400 animate-pulse'}`} />
                <div>
                  <div className="font-semibold text-gray-700">Coinbase Exchange WebSocket <span className="text-[10px] font-normal bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full ml-1">PRIMARY · Always On</span></div>
                  <div className="text-gray-400">
                    {isLive
                      ? 'Live ticker streaming · Real-time bid/ask/last for all pairs'
                      : 'Connecting to wss://ws-feed.exchange.coinbase.com…'}
                  </div>
                </div>
              </div>
              {/* TastyTrade DXFeed — Premium upgrade */}
              <div className="flex items-start gap-2">
                <div className={`w-2 h-2 rounded-full mt-1 flex-shrink-0 ${ttConnected ? 'bg-blue-500 animate-pulse' : 'bg-gray-300'}`} />
                <div>
                  <div className="font-semibold text-gray-700">TastyTrade DXFeed <span className="text-[10px] font-normal bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full ml-1">OPTIONAL UPGRADE</span></div>
                  <div className="text-gray-400">
                    {ttConnected
                      ? 'Sub-100ms tick data · Streaming over primary Coinbase WS'
                      : 'Not connected — optional premium feed (requires TastyTrade account)'}
                  </div>
                </div>
              </div>
              {/* Coinbase REST fallback */}
              <div className="flex items-start gap-2">
                <div className="w-2 h-2 rounded-full mt-1 flex-shrink-0 bg-gray-400" />
                <div>
                  <div className="font-semibold text-gray-700">Coinbase REST API <span className="text-[10px] font-normal bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded-full ml-1">BACKUP · 5s poll</span></div>
                  <div className="text-gray-400">api.exchange.coinbase.com · No auth required · Always available</div>
                </div>
              </div>
              {/* Coinbase order routing */}
              <div className="flex items-start gap-2">
                <div className={`w-2 h-2 rounded-full mt-1 flex-shrink-0 ${cbStatus.connected ? 'bg-blue-500' : 'bg-gray-300'}`} />
                <div>
                  <div className="font-semibold text-gray-700">Coinbase Advanced Trade API</div>
                  <div className="text-gray-400">
                    {cbStatus.connected
                      ? `Live order routing · ${cbStatus.environment} — real orders go to Coinbase`
                      : 'Not configured — paper simulator only (no real orders)'}
                  </div>
                </div>
              </div>
              <div className="mt-2 pt-2 border-t border-gray-100 text-[10px] text-emerald-700 leading-relaxed">
                ✅ Prices are live from Coinbase Exchange public API — no credentials required for market data.
                Add Coinbase Advanced Trade API keys in Settings only to enable real order routing.
              </div>
            </div>
          </div>
        </div>

        {/* Middle — Open Positions + Drawdown */}
        <div className="col-span-1 space-y-4">
          {/* Open Positions */}
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <h3 className="font-semibold text-gray-900 text-sm mb-3">Open Positions</h3>
            {enrichedPositions.length > 0 ? (
              <div className="space-y-2">
                {enrichedPositions.map(pos => {
                  const inst = INSTRUMENTS[pos.symbol];
                  const pnl  = pos.unrealizedPnL ?? 0;
                  const pct  = pos.entryPrice > 0 ? ((pos.currentPrice ?? pos.entryPrice) - pos.entryPrice) / pos.entryPrice * 100 : 0;
                  return (
                    <div key={pos.id} className="border border-gray-100 rounded-lg p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-gray-800 text-sm">{inst?.emoji ?? '🪙'} {pos.symbol}</span>
                        <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${pos.direction === 'LONG' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
                          {pos.direction === 'LONG' ? '▲' : '▼'} {pos.direction}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-xs text-gray-500">
                        <span>Entry: <span className="font-mono text-gray-700">${pos.entryPrice.toFixed(inst?.decimals ?? 2)}</span></span>
                        <span>Qty: <span className="font-mono text-gray-700">{pos.quantity}</span></span>
                        <span>Notional: <span className="font-mono text-gray-700">${(pos.entryPrice * pos.quantity).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span></span>
                        <span className={pnl >= 0 ? 'text-emerald-600 font-semibold' : 'text-red-500 font-semibold'}>
                          P&L: {fmtSigned$(pnl)} ({pct.toFixed(2)}%)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-gray-400 text-center py-4">No open positions — all flat</p>
            )}
          </div>

          {/* Drawdown tracker */}
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <h3 className="font-semibold text-gray-900 text-sm mb-3">Risk Gauges</h3>
            <div className="space-y-3">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-gray-500">Max Drawdown</span>
                  <span className="font-mono font-semibold text-red-500">-{fmt$(account.maxDrawdown)} ({drawdownPct.toFixed(2)}%)</span>
                </div>
                <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full bg-red-400 rounded-full" style={{ width: `${Math.min(100, drawdownPct)}%` }} />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="text-gray-500">Daily Loss Limit ($2,000)</span>
                  <span className={`font-mono font-semibold ${dailyLimitPct > 80 ? 'text-red-500' : 'text-gray-700'}`}>
                    {fmt$(dailyLoss)} / $2,000
                  </span>
                </div>
                <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${dailyLimitPct > 80 ? 'bg-red-500' : dailyLimitPct > 50 ? 'bg-amber-400' : 'bg-green-400'}`}
                    style={{ width: `${Math.min(100, dailyLimitPct)}%` }} />
                </div>
                {dailyLimitPct > 80 && (
                  <div className="flex items-center gap-1 mt-1 text-xs text-red-500">
                    <AlertTriangle className="w-3 h-3" /> Approaching daily loss limit — Layer 0 kill switch will engage!
                  </div>
                )}
              </div>
              <div className="text-xs text-gray-400 space-y-1 pt-1 border-t border-gray-100">
                <div>Daily loss remaining: <span className="font-mono font-semibold text-gray-700">{fmt$(Math.max(0, 2000 - dailyLoss))}</span></div>
                <div>Peak balance: <span className="font-mono font-semibold text-gray-700">{fmt$(account.peakBalance)}</span></div>
              </div>
            </div>
          </div>
        </div>

        {/* Right — Equity Curve */}
        <div className="col-span-1">
          <div className="bg-white rounded-xl border border-gray-200 p-4 h-full">
            <h3 className="font-semibold text-gray-900 text-sm mb-3">Equity Curve</h3>
            {curveData.length < 2 ? (
              <div className="h-64 flex flex-col items-center justify-center text-gray-400">
                <div className="text-3xl mb-2">📈</div>
                <p className="text-sm">Start paper trading to build your equity curve</p>
                <p className="text-xs mt-1 text-gray-300">Every closed trade is plotted here</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={curveData} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} tickFormatter={v => `$${(v/1000).toFixed(0)}k`} width={48} />
                  <Tooltip formatter={(v: any) => [`$${v.toLocaleString()}`, 'Balance']} />
                  <ReferenceLine y={account.startingBalance} stroke="#d1d5db" strokeDasharray="4 2"
                    label={{ value: 'Start', position: 'insideTopLeft', fontSize: 10, fill: '#9ca3af' }} />
                  <defs>
                    <linearGradient id="equityGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={account.currentBalance >= account.startingBalance ? '#22c55e' : '#ef4444'} stopOpacity={0.3} />
                      <stop offset="95%" stopColor={account.currentBalance >= account.startingBalance ? '#22c55e' : '#ef4444'} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey="balance"
                    stroke={account.currentBalance >= account.startingBalance ? '#22c55e' : '#ef4444'}
                    strokeWidth={2} fill="url(#equityGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
            <div className="mt-3 pt-3 border-t border-gray-100 space-y-1.5 text-xs text-gray-400">
              {account.resetAt && <div>Last reset: {new Date(account.resetAt).toLocaleString()}</div>}
              <div className="flex items-center gap-1.5 text-[10px] bg-amber-50 text-amber-600 border border-amber-100 rounded px-2 py-1">
                <ShieldCheck className="w-3 h-3 flex-shrink-0" />
                Paper mode: all trades are simulated and saved to Supabase. No real funds.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Reset Modal */}
      {showResetModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6">
            <div className="text-center mb-5">
              <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-3" />
              <h2 className="font-bold text-gray-900 text-lg">Reset Paper Account?</h2>
              <p className="text-sm text-gray-500 mt-2">
                This will clear all positions and orders, and reset the balance back to <strong>$50,000</strong>. Trade history will be preserved.
              </p>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setShowResetModal(false)}
                className="flex-1 py-2.5 border border-gray-200 text-gray-600 rounded-xl text-sm font-semibold hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={resetAccount} disabled={resetting}
                className="flex-1 py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-50">
                {resetting ? 'Resetting...' : 'Reset to $50,000'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}