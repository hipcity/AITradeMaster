import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Download, TrendingUp, Award, AlertCircle, Zap, Activity, Edit3, Check, X as XIcon, Filter, Trash2, BrainCircuit, ArrowRight, TriangleAlert, Target, ShieldAlert, Clock, Crosshair } from 'lucide-react';
import { toast } from 'sonner';
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import * as api from '../lib/api';
import * as learningApi from '../lib/learningApi';
import type { HunterLearningState } from '../lib/learningApi';
import { formatPrice, INSTRUMENTS, deriveTradePnL, deriveTradeTicks } from '../data/instruments';
import { useMarketData } from '../context/MarketDataContext';
import type { Position, Order, Trade } from '../types/futures';
import { PnLMetricsRibbon } from '../components/PnLMetricsRibbon';

type SubTab = 'open' | 'pending' | 'today' | 'history' | 'analytics';

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: 'open',      label: 'Open' },
  { id: 'pending',   label: 'Pending' },
  { id: 'today',     label: 'Closed Today' },
  { id: 'history',   label: 'All History' },
  { id: 'analytics', label: 'Analytics' },
];

const HOUR_OPTIONS = [
  { value: 0,  label: 'All time today' },
  { value: 1,  label: 'Last 1 hour' },
  { value: 2,  label: 'Last 2 hours' },
  { value: 4,  label: 'Last 4 hours' },
  { value: 6,  label: 'Last 6 hours' },
  { value: 12, label: 'Last 12 hours' },
  { value: 24, label: 'Last 24 hours' },
];

const DAY_RANGE_OPTIONS = [
  { value: 0,  label: 'All time' },
  { value: 1,  label: 'Today' },
  { value: 7,  label: 'Last 7 days' },
  { value: 14, label: 'Last 14 days' },
  { value: 30, label: 'Last 30 days' },
  { value: 90, label: 'Last 90 days' },
];

function fmt$(n: number) {
  const abs = Math.abs(n);
  // Use 4 dp when |P&L| < $0.01 so sub-cent trades (e.g. 1 XRP) don't show $0.00
  const dp = abs > 0 && abs < 0.005 ? 4 : 2;
  return (n >= 0 ? '+' : '-') + '$' + abs.toFixed(dp);
}
function fmtTicks(n: number) { return (n >= 0 ? '+' : '') + n.toFixed(1) + ' tks'; }
function fmtDur(m: number) { return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; }
function fmtDate(s: string) { return new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }

type SortField = string;
type SortDir = 'asc' | 'desc';

function SortTh({ label, field, activeField, dir, onSort }: { label: string; field: SortField; activeField: SortField; dir: SortDir; onSort: (f: SortField) => void }) {
  return (
    <th onClick={() => onSort(field)} className="px-3 py-2 text-left text-gray-500 font-medium cursor-pointer hover:text-gray-700 select-none whitespace-nowrap">
      {label} {activeField === field ? (dir === 'asc' ? '↑' : '↓') : ''}
    </th>
  );
}

function useSortable<T>(data: T[]) {
  const [field, setField] = useState<SortField>('');
  const [dir, setDir] = useState<SortDir>('asc');
  const toggle = (f: SortField) => { if (f === field) setDir(d => d === 'asc' ? 'desc' : 'asc'); else { setField(f); setDir('asc'); } };
  const sorted = [...data].sort((a: any, b: any) => {
    if (!field) return 0;
    const av = a[field], bv = b[field];
    const cmp = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv));
    return dir === 'asc' ? cmp : -cmp;
  });
  const Th = ({ f, label }: { f: SortField; label: string }) => (
    <SortTh label={label} field={f} activeField={field} dir={dir} onSort={toggle} />
  );
  return { sorted, Th };
}

// ─── Inline stop/target cell ──────────────────────────────────────────────────

interface EditState { posId: string; field: 'stopPrice' | 'targetPrice'; value: string; }

function EditablePrice({
  posId, field, value, symbol, editing, onStartEdit, onSave, onCancel,
}: {
  posId: string; field: 'stopPrice' | 'targetPrice'; value: number; symbol: string;
  editing: EditState | null;
  onStartEdit: (e: EditState) => void;
  onSave: (posId: string, field: 'stopPrice' | 'targetPrice', val: number) => Promise<void>;
  onCancel: () => void;
}) {
  const isEditing = editing?.posId === posId && editing?.field === field;
  const isStop = field === 'stopPrice';
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (isEditing) inputRef.current?.select(); }, [isEditing]);

  const commit = async () => {
    const n = parseFloat(editing?.value ?? '');
    if (!isNaN(n) && n > 0) await onSave(posId, field, n);
    else onCancel();
  };

  if (isEditing) {
    return (
      <td className="px-1 py-1 w-28">
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            type="number"
            step="0.01"
            value={editing!.value}
            onChange={e => onStartEdit({ ...editing!, value: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') onCancel(); }}
            onBlur={commit}
            className={`w-20 px-1.5 py-0.5 text-xs border rounded font-mono focus:outline-none ${isStop ? 'border-red-400 bg-red-50 text-red-700' : 'border-emerald-400 bg-emerald-50 text-emerald-700'}`}
          />
          <button onMouseDown={e => { e.preventDefault(); commit(); }}
            className="text-emerald-600 hover:text-emerald-700"><Check size={11} /></button>
          <button onMouseDown={onCancel}
            className="text-gray-400 hover:text-gray-600"><XIcon size={11} /></button>
        </div>
        <div className="text-[9px] text-gray-400 mt-0.5 pl-0.5">Enter to save · Esc to cancel</div>
      </td>
    );
  }

  return (
    <td
      onClick={() => onStartEdit({ posId, field, value: value.toFixed(2) })}
      className={`px-3 py-2 font-mono cursor-pointer group transition-colors hover:bg-gray-50 ${isStop ? 'text-red-400' : 'text-emerald-600'}`}
      title={`Click to edit ${isStop ? 'stop' : 'target'}`}
    >
      <span className="flex items-center gap-1">
        {formatPrice(value, symbol)}
        <Edit3 size={9} className="opacity-0 group-hover:opacity-40 transition-opacity" />
      </span>
    </td>
  );
}

// ─── Reusable select styling ──────────────────────────────────────────────────
const SEL = "px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-blue-400 bg-white text-gray-700";

// ─── Minimum recommended stop ticks per symbol (to absorb normal noise) ───────
// Based on ≥0.1% price move for large caps, ≥0.2% for mid/meme.
// BTC moves $100-300/bar → need ≥80tk. BNB moves $1-3/bar → need ≥60tk.
const MIN_STOP_TICKS: Record<string, number> = {
  'BTC-USD': 80, 'ETH-USD': 50, 'SOL-USD': 40, 'XRP-USD': 40,
  'DOGE-USD': 15, 'AVAX-USD': 15, 'LINK-USD': 30, 'BNB-USD': 60,
};

// ─── Position Progress Card ───────────────────────────────────────────────────
function PositionProgressCard({
  pos, onClose, editCell, onStartEdit, onSave, onCancelEdit,
}: {
  pos: Position;
  onClose: (id: string) => void;
  editCell: EditState | null;
  onStartEdit: (e: EditState) => void;
  onSave: (posId: string, field: 'stopPrice' | 'targetPrice', val: number) => Promise<void>;
  onCancelEdit: () => void;
}) {
  const inst       = INSTRUMENTS[pos.symbol];
  const tickSize   = inst?.tickSize ?? 1;
  const lotSize    = inst?.lotSize  ?? 1;
  const cur        = pos.currentPrice ?? pos.entryPrice;
  const isLong     = pos.direction === 'LONG';
  const pnl        = pos.unrealizedPnL ?? 0;
  const tks        = pos.unrealizedTicks ?? 0;

  // ── Tick mode toggle for target input (ticks vs price) ─────────────────────
  const [targetInputMode, setTargetInputMode] = React.useState<'price' | 'ticks'>('price');
  // ── Stop mode toggle ────────────────────────────────────────────────────────
  const [stopInputMode, setStopInputMode] = React.useState<'price' | 'ticks'>('price');

  // ── Tick distances ──────────────────────────────────────────────────────────
  const ticksToTarget = isLong
    ? (pos.targetPrice - cur) / tickSize
    : (cur - pos.targetPrice) / tickSize;
  const ticksToStop = isLong
    ? (cur - pos.stopPrice) / tickSize
    : (pos.stopPrice - cur) / tickSize;
  const totalTargetTicks = isLong
    ? (pos.targetPrice - pos.entryPrice) / tickSize
    : (pos.entryPrice - pos.targetPrice) / tickSize;
  const totalStopTicks = isLong
    ? (pos.entryPrice - pos.stopPrice) / tickSize
    : (pos.stopPrice - pos.entryPrice) / tickSize;

  // ── Dollar value helpers (use lotSize for correct P&L) ─────────────────────
  const dollarPerTick  = tickSize * lotSize * pos.quantity;
  const dollarToTarget = ticksToTarget  > 0 ? ticksToTarget  * dollarPerTick : 0;
  const dollarToStop   = ticksToStop    > 0 ? ticksToStop    * dollarPerTick : 0;
  const t1Dollar       = Math.round(Math.max(totalTargetTicks, 0)) * dollarPerTick;
  const riskDollar     = Math.round(Math.max(totalStopTicks, 0)) * dollarPerTick;

  // ── Stop adequacy check ─────────────────────────────────────────────────────
  const minStopTk = MIN_STOP_TICKS[pos.symbol] ?? 30;
  const stopAdequacy = totalStopTicks >= minStopTk ? 'ok'
                     : totalStopTicks >= minStopTk * 0.55 ? 'warn'
                     : 'tight';

  // ── Progress bar geometry (stop=0%, target=100%) ────────────────────────────
  const rangeStop2Target = isLong
    ? (pos.targetPrice - pos.stopPrice)
    : (pos.stopPrice   - pos.targetPrice);
  const safeRange = rangeStop2Target === 0 ? 1 : rangeStop2Target;

  const entryPct = Math.max(0, Math.min(100,
    isLong
      ? ((pos.entryPrice - pos.stopPrice) / safeRange) * 100
      : ((pos.stopPrice - pos.entryPrice) / safeRange) * 100
  ));
  const curPct = Math.max(0, Math.min(100,
    isLong
      ? ((cur - pos.stopPrice) / safeRange) * 100
      : ((pos.stopPrice - cur) / safeRange) * 100
  ));

  const inProfit = tks > 0;
  const nearTarget = ticksToTarget > 0 && ticksToTarget <= 5;
  const nearStop   = ticksToStop >= 0 && ticksToStop <= 5;

  // progress fill: from entryPct to curPct
  const fillLeft  = Math.min(entryPct, curPct);
  const fillWidth = Math.abs(curPct - entryPct);
  const fillColor = inProfit ? 'bg-emerald-500' : 'bg-red-500';

  return (
    <div className={`bg-white rounded-xl border-2 transition-all ${
      nearTarget ? 'border-emerald-400 shadow-emerald-100 shadow-md' :
      nearStop   ? 'border-red-400 shadow-red-100 shadow-md' :
      inProfit   ? 'border-emerald-200' : 'border-gray-200'
    }`}>
      {/* ── Header row ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 px-4 pt-3 pb-2 flex-wrap">
        <span className="font-mono font-bold text-sm text-gray-900">{pos.symbol}</span>
        <span className={`px-2 py-0.5 rounded text-white font-bold text-xs ${isLong ? 'bg-green-500' : 'bg-red-500'}`}>
          {isLong ? '▲' : '▼'} {pos.direction}
        </span>
        <span className="font-mono text-xs text-gray-500">{pos.quantity} units</span>
        {/* $/tick rate badge */}
        <span className="px-1.5 py-0.5 bg-violet-50 text-violet-600 border border-violet-100 rounded text-[10px] font-mono font-semibold"
          title="Dollar value per tick per contract">
          ${dollarPerTick.toFixed(2)}/tk
        </span>
        {pos.setupUsed && (
          <span className="px-1.5 py-0.5 bg-blue-50 text-blue-600 border border-blue-100 rounded text-[10px] font-medium">{pos.setupUsed}</span>
        )}

        {/* Live P&L */}
        <span className={`ml-auto font-mono font-bold text-sm ${pnl >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
          {fmt$(pnl)}
        </span>
        <span className={`font-mono text-xs font-semibold px-2 py-0.5 rounded ${
          tks >= 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-600 border border-red-200'
        }`}>
          {fmtTicks(tks)}
        </span>
        {/* Duration */}
        <span className="flex items-center gap-1 text-xs text-gray-400" title={pos.entryTime ? `Opened: ${fmtDate(pos.entryTime)}` : ''}>
          <Clock size={11} />
          {fmtDur(pos.durationMins ?? 0)}
          {pos.entryTime && <span className="font-mono text-[10px] text-gray-300 ml-1">({fmtDate(pos.entryTime)})</span>}
        </span>
        {/* Close button */}
        <button
          onClick={() => onClose(pos.id)}
          className="px-3 py-1 bg-red-50 text-red-600 hover:bg-red-100 border border-red-200 rounded-lg text-xs font-bold transition-colors"
        >
          Close
        </button>
      </div>

      {/* ── Price labels row ────────────────────────────────────────────────── */}
      <div className="px-4 pb-1 flex items-center justify-between text-[10px] font-mono">
        <span className="text-red-500 font-semibold">STOP {formatPrice(pos.stopPrice, pos.symbol)}</span>
        <span className="text-gray-400">ENTRY {formatPrice(pos.entryPrice, pos.symbol)}</span>
        <span className={`font-bold ${inProfit ? 'text-emerald-600' : 'text-red-500'}`}>
          NOW {formatPrice(cur, pos.symbol)}
        </span>
        <span className="text-emerald-600 font-semibold">TARGET {formatPrice(pos.targetPrice, pos.symbol)}</span>
      </div>

      {/* ── Progress bar ────────────────────────────────────────────────────── */}
      <div className="px-4 pb-2">
        <div className="relative h-5 bg-gray-100 rounded-full overflow-hidden">
          {/* Stop→Entry danger zone (red tint) */}
          <div
            className="absolute inset-y-0 left-0 bg-red-100 rounded-l-full"
            style={{ width: `${entryPct}%` }}
          />
          {/* Entry→Target profit zone (green tint) */}
          <div
            className="absolute inset-y-0 bg-emerald-50"
            style={{ left: `${entryPct}%`, right: 0 }}
          />

          {/* Filled progress (entry→current) */}
          <div
            className={`absolute inset-y-0 ${fillColor} opacity-70 transition-all duration-500`}
            style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
          />

          {/* Entry marker (dashed vertical) */}
          <div
            className="absolute inset-y-0 w-0.5 bg-gray-400"
            style={{ left: `${entryPct}%` }}
            title={`Entry: ${formatPrice(pos.entryPrice, pos.symbol)}`}
          />

          {/* Current price dot */}
          <div
            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full border-2 border-white shadow-md transition-all duration-500 ${
              nearTarget ? 'bg-emerald-400 animate-pulse' :
              nearStop   ? 'bg-red-400 animate-pulse' :
              inProfit   ? 'bg-emerald-500' : 'bg-red-500'
            }`}
            style={{ left: `${curPct}%` }}
            title={`Current: ${formatPrice(cur, pos.symbol)}`}
          />

          {/* Target flag at right edge */}
          <div className="absolute right-1 inset-y-0 flex items-center">
            <Target size={11} className="text-emerald-600 opacity-60" />
          </div>
        </div>

        {/* Progress % label */}
        <div className="flex items-center justify-between mt-0.5">
          <span className="text-[9px] text-red-400">0%</span>
          <span className={`text-[10px] font-bold ${inProfit ? 'text-emerald-600' : 'text-gray-400'}`}>
            {Math.round(curPct)}% of stop→target
          </span>
          <span className="text-[9px] text-emerald-600">100%</span>
        </div>
      </div>

      {/* ── Tick target stats row ────────────────────────────────────────────── */}
      <div className={`mx-4 mb-2 rounded-lg border grid grid-cols-3 divide-x text-center py-2 ${
        nearTarget ? 'border-emerald-300 bg-emerald-50 divide-emerald-200' :
        nearStop   ? 'border-red-300 bg-red-50 divide-red-200' :
                     'border-gray-100 bg-gray-50 divide-gray-100'
      }`}>
        {/* Ticks to target */}
        <div className="px-3">
          <div className="flex items-center justify-center gap-1 mb-0.5">
            <Target size={10} className={nearTarget ? 'text-emerald-600' : 'text-gray-400'} />
            <span className="text-[9px] text-gray-400 uppercase tracking-wide font-medium">To Target</span>
          </div>
          <div className={`font-mono font-bold text-base leading-tight ${
            nearTarget ? 'text-emerald-600' : ticksToTarget <= 0 ? 'text-emerald-600' : 'text-gray-800'
          }`}>
            {ticksToTarget <= 0
              ? <span className="text-emerald-600 text-sm">✓ HIT</span>
              : `${Math.round(ticksToTarget)} tks`
            }
          </div>
          <div className="text-[9px] text-emerald-600 font-medium mt-0.5">
            {ticksToTarget > 0 ? `≈ ${fmt$(dollarToTarget)}` : 'Target reached!'}
          </div>
        </div>

        {/* Current tick gain + T1 target */}
        <div className="px-3">
          <div className="flex items-center justify-center gap-1 mb-0.5">
            <Crosshair size={10} className={tks >= 0 ? 'text-emerald-500' : 'text-red-400'} />
            <span className="text-[9px] text-gray-400 uppercase tracking-wide font-medium">Captured</span>
          </div>
          <div className={`font-mono font-bold text-base leading-tight ${tks >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
            {tks >= 0 ? '+' : ''}{Math.round(tks)} tks
          </div>
          <div className="text-[9px] text-gray-400 mt-0.5 leading-tight">
            <span className="font-mono">{Math.round(Math.max(totalTargetTicks, 0))} tk</span>
            {' '}target = <span className="font-semibold text-emerald-700">{fmt$(t1Dollar)}</span>
          </div>
        </div>

        {/* Ticks to stop + stop adequacy */}
        <div className="px-3">
          <div className="flex items-center justify-center gap-1 mb-0.5">
            <ShieldAlert size={10} className={nearStop ? 'text-red-500' : 'text-gray-400'} />
            <span className="text-[9px] text-gray-400 uppercase tracking-wide font-medium">To Stop</span>
          </div>
          <div className={`font-mono font-bold text-base leading-tight ${
            ticksToStop < 0 ? 'text-red-600' : nearStop ? 'text-red-500' : 'text-gray-700'
          }`}>
            {ticksToStop < 0
              ? <span className="text-red-600 text-sm">⚠ STOPPED</span>
              : `${Math.round(ticksToStop)} tks`
            }
          </div>
          <div className="text-[9px] mt-0.5 leading-tight">
            {ticksToStop >= 0
              ? <span className={`font-medium ${stopAdequacy === 'ok' ? 'text-emerald-600' : stopAdequacy === 'warn' ? 'text-amber-600' : 'text-red-500'}`}>
                  {stopAdequacy === 'ok' ? '✓' : stopAdequacy === 'warn' ? '⚠' : '✕'} {fmt$(riskDollar)} risk
                  {stopAdequacy !== 'ok' && <span className="text-gray-400"> (min {minStopTk}tk)</span>}
                </span>
              : <span className="text-red-500">Stop triggered</span>
            }
          </div>
        </div>
      </div>

      {/* ── Stop adequacy warning banner ─────────────────────────────────────── */}
      {stopAdequacy === 'tight' && ticksToStop >= 0 && (
        <div className="mx-4 mb-2 flex items-start gap-2 px-3 py-2 bg-red-50 border border-red-200 rounded-lg">
          <ShieldAlert size={12} className="text-red-500 mt-0.5 shrink-0" />
          <span className="text-[10px] text-red-700 leading-relaxed">
            <strong>Stop too tight for {pos.symbol}.</strong> At {Math.round(totalStopTicks)} tks, normal price noise
            may trigger this stop. Recommended minimum: <strong>{minStopTk} tks</strong>
            {' '}(={fmt$(minStopTk * dollarPerTick)} risk). Edit stop below or accept increased whipsaw risk.
          </span>
        </div>
      )}
      {stopAdequacy === 'warn' && ticksToStop >= 0 && (
        <div className="mx-4 mb-2 flex items-center gap-2 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-lg">
          <ShieldAlert size={11} className="text-amber-500 shrink-0" />
          <span className="text-[10px] text-amber-700">
            Stop is borderline ({Math.round(totalStopTicks)} tks). Suggested: ≥{minStopTk} tks to absorb {pos.symbol} noise.
          </span>
        </div>
      )}

      {/* ── Editable stop/target ─────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 px-4 pb-3 text-xs flex-wrap">
        <span className="text-gray-400 shrink-0">Adjust:</span>

        {/* STOP — price or ticks toggle */}
        <div className="flex items-center gap-1">
          <span className="text-red-400 font-bold text-[10px] shrink-0">STOP</span>
          {/* Stop mode toggle */}
          <button
            onClick={() => setStopInputMode(m => m === 'price' ? 'ticks' : 'price')}
            className={`text-[9px] px-1.5 py-0.5 rounded border font-semibold transition-colors shrink-0 ${
              stopInputMode === 'ticks'
                ? 'border-red-300 bg-red-50 text-red-600'
                : 'border-gray-200 text-gray-400 hover:border-red-200 hover:text-red-500'
            }`}
            title="Toggle between price and ticks entry for stop"
          >
            {stopInputMode === 'ticks' ? 'tk' : '$'}
          </button>
          {editCell?.posId === pos.id && editCell.field === 'stopPrice' ? (
            <div className="flex items-center gap-1">
              <input autoFocus
                type="number"
                step={stopInputMode === 'ticks' ? '1' : '0.01'}
                placeholder={stopInputMode === 'ticks' ? 'ticks from entry' : 'stop price'}
                value={editCell.value}
                onChange={e => onStartEdit({ ...editCell, value: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const n = parseFloat(editCell.value);
                    if (!isNaN(n)) {
                      const stopPrice = stopInputMode === 'ticks'
                        ? isLong
                          ? pos.entryPrice - n * tickSize
                          : pos.entryPrice + n * tickSize
                        : n;
                      onSave(pos.id, 'stopPrice', stopPrice);
                    } else onCancelEdit();
                  }
                  if (e.key === 'Escape') onCancelEdit();
                }}
                onBlur={() => {
                  const n = parseFloat(editCell.value);
                  if (!isNaN(n)) {
                    const stopPrice = stopInputMode === 'ticks'
                      ? isLong
                        ? pos.entryPrice - n * tickSize
                        : pos.entryPrice + n * tickSize
                      : n;
                    onSave(pos.id, 'stopPrice', stopPrice);
                  } else onCancelEdit();
                }}
                className="w-24 px-1.5 py-0.5 text-xs border border-red-400 rounded font-mono focus:outline-none bg-red-50 text-red-700"
              />
              {stopInputMode === 'ticks' && (
                <span className="text-[9px] text-red-500 shrink-0">
                  risk {fmt$(parseFloat(editCell.value || '0') * dollarPerTick)}
                </span>
              )}
              <button onMouseDown={onCancelEdit} className="text-gray-400 hover:text-gray-600"><XIcon size={10} /></button>
            </div>
          ) : (
            <button
              onClick={() => onStartEdit({
                posId: pos.id, field: 'stopPrice',
                value: stopInputMode === 'ticks'
                  ? Math.round(Math.max(totalStopTicks, 0)).toString()
                  : pos.stopPrice.toFixed(inst?.decimals ?? 2)
              })}
              className="font-mono text-red-500 hover:text-red-700 border border-red-100 hover:border-red-300 rounded px-1.5 py-0.5 bg-red-50 transition-colors"
            >
              {stopInputMode === 'ticks'
                ? `${Math.round(Math.max(totalStopTicks, 0))} tk`
                : formatPrice(pos.stopPrice, pos.symbol)
              } <Edit3 size={8} className="inline ml-0.5 opacity-50" />
            </button>
          )}
        </div>

        {/* TARGET — price or ticks toggle */}
        <div className="flex items-center gap-1">
          <span className="text-emerald-600 font-bold text-[10px] shrink-0">TARGET</span>
          {/* Target mode toggle */}
          <button
            onClick={() => setTargetInputMode(m => m === 'price' ? 'ticks' : 'price')}
            className={`text-[9px] px-1.5 py-0.5 rounded border font-semibold transition-colors shrink-0 ${
              targetInputMode === 'ticks'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-600'
                : 'border-gray-200 text-gray-400 hover:border-emerald-200 hover:text-emerald-500'
            }`}
            title="Toggle between price and ticks entry for target"
          >
            {targetInputMode === 'ticks' ? 'tk' : '$'}
          </button>
          {editCell?.posId === pos.id && editCell.field === 'targetPrice' ? (
            <div className="flex items-center gap-1">
              <input autoFocus
                type="number"
                step={targetInputMode === 'ticks' ? '1' : '0.01'}
                placeholder={targetInputMode === 'ticks' ? 'ticks from entry' : 'target price'}
                value={editCell.value}
                onChange={e => onStartEdit({ ...editCell, value: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const n = parseFloat(editCell.value);
                    if (!isNaN(n)) {
                      const targetPrice = targetInputMode === 'ticks'
                        ? isLong
                          ? pos.entryPrice + n * tickSize
                          : pos.entryPrice - n * tickSize
                        : n;
                      onSave(pos.id, 'targetPrice', targetPrice);
                    } else onCancelEdit();
                  }
                  if (e.key === 'Escape') onCancelEdit();
                }}
                onBlur={() => {
                  const n = parseFloat(editCell.value);
                  if (!isNaN(n)) {
                    const targetPrice = targetInputMode === 'ticks'
                      ? isLong
                        ? pos.entryPrice + n * tickSize
                        : pos.entryPrice - n * tickSize
                      : n;
                    onSave(pos.id, 'targetPrice', targetPrice);
                  } else onCancelEdit();
                }}
                className="w-24 px-1.5 py-0.5 text-xs border border-emerald-400 rounded font-mono focus:outline-none bg-emerald-50 text-emerald-700"
              />
              {targetInputMode === 'ticks' && (
                <span className="text-[9px] text-emerald-600 shrink-0 font-semibold">
                  = {fmt$(parseFloat(editCell.value || '0') * dollarPerTick)}
                </span>
              )}
              <button onMouseDown={onCancelEdit} className="text-gray-400 hover:text-gray-600"><XIcon size={10} /></button>
            </div>
          ) : (
            <button
              onClick={() => onStartEdit({
                posId: pos.id, field: 'targetPrice',
                value: targetInputMode === 'ticks'
                  ? Math.round(Math.max(totalTargetTicks, 0)).toString()
                  : pos.targetPrice.toFixed(inst?.decimals ?? 2)
              })}
              className="font-mono text-emerald-600 hover:text-emerald-800 border border-emerald-100 hover:border-emerald-300 rounded px-1.5 py-0.5 bg-emerald-50 transition-colors"
            >
              {targetInputMode === 'ticks'
                ? `${Math.round(Math.max(totalTargetTicks, 0))} tk`
                : formatPrice(pos.targetPrice, pos.symbol)
              } <Edit3 size={8} className="inline ml-0.5 opacity-50" />
            </button>
          )}
          {/* Live dollar preview next to target button */}
          {!editCell?.posId || editCell.posId !== pos.id || editCell.field !== 'targetPrice' ? (
            <span className="text-[9px] text-emerald-500 font-mono">
              = {fmt$(t1Dollar)}
            </span>
          ) : null}
        </div>

        {nearTarget && (
          <span className="ml-auto flex items-center gap-1 text-emerald-600 font-semibold animate-pulse text-[11px]">
            <Target size={11} /> APPROACHING TARGET
          </span>
        )}
        {nearStop && !nearTarget && (
          <span className="ml-auto flex items-center gap-1 text-red-500 font-semibold animate-pulse text-[11px]">
            <ShieldAlert size={11} /> NEAR STOP
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Priority config for AI recommendations ───────────────────────────────────
const PRIORITY_COLORS: Record<string, { bg: string; text: string; border: string; Icon: React.FC<any> }> = {
  CRITICAL: { bg: 'bg-red-50',    text: 'text-red-700',    border: 'border-red-200',    Icon: TriangleAlert },
  HIGH:     { bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', Icon: AlertCircle },
  MEDIUM:   { bg: 'bg-blue-50',   text: 'text-blue-700',   border: 'border-blue-200',   Icon: TrendingUp },
  LOW:      { bg: 'bg-gray-50',   text: 'text-gray-600',   border: 'border-gray-200',   Icon: ArrowRight },
};
const GRADE_COLORS: Record<string, { bg: string; text: string }> = {
  'A+': { bg: 'bg-emerald-500', text: 'text-white' },
  'A':  { bg: 'bg-emerald-400', text: 'text-white' },
  'B':  { bg: 'bg-blue-500',    text: 'text-white' },
  'C':  { bg: 'bg-amber-400',   text: 'text-white' },
  'D':  { bg: 'bg-orange-500',  text: 'text-white' },
  'F':  { bg: 'bg-red-500',     text: 'text-white' },
  'UNGRADED': { bg: 'bg-gray-300', text: 'text-gray-600' },
};

// ─── Inline AI Lab panel ──────────────────────────────────────────────────────
function TradeAIPanel({ trade, insights, loading, displayPnL }: {
  trade: Trade; insights: HunterLearningState | null; loading: boolean; displayPnL: number;
}) {
  if (loading) return (
    <div className="flex items-center gap-2 px-5 py-4 text-xs text-violet-600">
      <RefreshCw size={12} className="animate-spin" />
      Loading AI analysis for <span className="font-semibold ml-1">{trade.setupUsed || 'this hunter'}</span>…
    </div>
  );
  if (!trade.hunterId) return (
    <div className="px-5 py-4 text-xs text-gray-400 flex items-center gap-2">
      <BrainCircuit size={12} /> No hunter linked — AI Lab requires a hunter assignment.
    </div>
  );
  if (!insights) return (
    <div className="px-5 py-4 text-xs space-y-1">
      <div className="flex items-center gap-2 text-violet-500">
        <BrainCircuit size={12} className="text-violet-400 shrink-0" />
        <span className="font-semibold">No analysis yet for <strong>{trade.setupUsed}</strong></span>
      </div>
      <p className="text-gray-400 pl-4">
        Click <strong>AI Lab</strong> again to re-run sync + analyze. Analysis also fires automatically
        after each trade close. Make sure this trade has a hunter assigned (hunterId: {trade.hunterId ? trade.hunterId.slice(0,10)+'…' : '—'}).
      </p>
    </div>
  );

  const gc   = GRADE_COLORS[insights.grade ?? 'UNGRADED'] ?? GRADE_COLORS['UNGRADED'];
  const recs = (insights.recommendations ?? []).slice(0, 3);
  const isWin = displayPnL > 0;

  return (
    <div className="px-5 py-4 space-y-3">
      {/* Header */}
      <div className="flex items-center gap-3 flex-wrap">
        <BrainCircuit size={14} className="text-violet-600 shrink-0" />
        <span className="text-xs font-bold text-violet-800">AI Lab — {trade.setupUsed}</span>
        <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${gc.bg} ${gc.text}`}>{insights.grade ?? 'UNGRADED'}</span>
        <span className="text-xs text-gray-500">
          {insights.total_trades_analyzed} trade{insights.total_trades_analyzed !== 1 ? 's' : ''} analyzed
          · {insights.win_rate?.toFixed(0)}% WR · PF {insights.profit_factor?.toFixed(2)}
        </span>
        {insights.best_session && (
          <span className="text-[10px] bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full font-medium">
            Best: {insights.best_session.replace('_', ' ')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <span className={`text-xs font-bold ${isWin ? 'text-green-600' : 'text-red-500'}`}>
            This trade: {isWin ? '✓ Winner' : '✗ Loser'} ({displayPnL >= 0 ? '+' : ''}${displayPnL.toFixed(2)})
          </span>
          {/* MFE badge — especially useful on losing trades */}
          {(trade as any).maxFavorableTicks != null && (trade as any).maxFavorableTicks > 0 && (
            <span className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              !isWin
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}
              title="Max Favorable Excursion — highest tick profit reached before close">
              ⬆ MFE +{(trade as any).maxFavorableTicks.toFixed(1)}tk
            </span>
          )}
        </div>
      </div>

      {/* Recommendations */}
      {recs.length === 0 ? (
        <p className="text-xs text-gray-400 pl-1">
          {insights.total_trades_analyzed < 5
            ? `Need ${5 - insights.total_trades_analyzed} more trade${5 - insights.total_trades_analyzed !== 1 ? 's' : ''} to generate recommendations.`
            : 'No adjustments needed — hunter is performing within acceptable parameters.'}
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-wide font-semibold text-violet-600 pl-0.5">
            Recommended adjustments
          </p>
          {recs.map((rec, i) => {
            const pc = PRIORITY_COLORS[rec.priority] ?? PRIORITY_COLORS['LOW'];
            return (
              <div key={rec.id ?? i} className={`flex items-start gap-3 px-3 py-2.5 rounded-lg border ${pc.bg} ${pc.border}`}>
                <pc.Icon size={12} className={`${pc.text} mt-0.5 shrink-0`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[10px] font-bold uppercase ${pc.text}`}>{rec.priority}</span>
                    <span className="text-xs font-semibold text-gray-800">{rec.title}</span>
                  </div>
                  <p className="text-[11px] text-gray-600 mt-0.5 leading-relaxed">{rec.reason}</p>
                  <div className="flex items-center gap-3 mt-1 flex-wrap">
                    <span className="text-[10px] text-gray-400">Now: <span className="font-mono text-gray-600">{rec.current}</span></span>
                    <ArrowRight size={8} className="text-gray-300 shrink-0" />
                    <span className="text-[10px] text-gray-400">Suggested: <span className="font-mono font-semibold text-violet-700">{rec.recommended}</span></span>
                    {rec.impact && <span className="text-[10px] text-emerald-600 font-medium">→ {rec.impact}</span>}
                  </div>
                </div>
                <span className="text-[10px] text-gray-400 shrink-0">{rec.confidence}% conf.</span>
              </div>
            );
          })}
          {(insights.recommendations ?? []).length > 3 && (
            <p className="text-[10px] text-violet-500 pl-0.5">
              +{(insights.recommendations ?? []).length - 3} more in the full AI Lab →
            </p>
          )}
        </div>
      )}

      {/* MFE fleet stats — shown when we have enough MFE data for losing trades */}
      {(insights.losers_with_mfe_count ?? 0) >= 2 && (
        <div className={`rounded-lg border p-3 ${
          !isWin ? 'bg-amber-50 border-amber-200' : 'bg-sky-50 border-sky-200'
        }`}>
          <div className="text-[10px] font-bold uppercase tracking-wide text-amber-700 mb-2">
            ⬆ MFE Analysis — Peak Ticks Before Reversal
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div>
              <div className="text-sm font-bold font-mono text-amber-700">
                +{(insights.avg_loser_mfe ?? 0).toFixed(1)}tk
              </div>
              <div className="text-[9px] text-gray-500 mt-0.5">Avg loser peak</div>
              <div className="text-[9px] text-gray-400">before reversal</div>
            </div>
            <div>
              <div className="text-sm font-bold font-mono text-blue-700">
                {(insights.loss_reversal_rate ?? 0).toFixed(0)}%
              </div>
              <div className="text-[9px] text-gray-500 mt-0.5">Losses went</div>
              <div className="text-[9px] text-gray-400">green first</div>
            </div>
            <div>
              <div className="text-sm font-bold font-mono text-emerald-700">
                +{(insights.avg_winner_mfe ?? 0).toFixed(1)}tk
              </div>
              <div className="text-[9px] text-gray-500 mt-0.5">Avg winner peak</div>
              <div className="text-[9px] text-gray-400">MFE ({insights.losers_with_mfe_count} losers tracked)</div>
            </div>
          </div>
          {(insights.avg_loser_mfe ?? 0) > 0 && (
            <div className="mt-2 text-[10px] text-amber-700 border-t border-amber-200 pt-2">
              💡 Losing trades peaked at avg <strong>+{(insights.avg_loser_mfe ?? 0).toFixed(1)} tks</strong> before reversing.
              {' '}Ideal scalp target: <strong>~{Math.max(3, Math.round((insights.avg_loser_mfe ?? 0) * 0.75))} tks</strong> to capture those moments before they reverse.
            </div>
          )}
        </div>
      )}

      {/* Optimal params strip */}
      {(insights.optimal_stop_ticks || insights.optimal_target_ticks || insights.optimal_max_hold_mins) && (() => {
        // Look up $/tk for context — helps catch stale values immediately
        const instSymbol = INSTRUMENTS[trade.symbol ?? ''];
        const dolPerTk = instSymbol ? instSymbol.tickSize * instSymbol.lotSize : null;
        return (
          <div className="flex items-center gap-4 pt-2 border-t border-violet-100 text-[10px] text-gray-500 flex-wrap">
            <span className="font-semibold text-violet-700">Optimal params:</span>
            {insights.optimal_stop_ticks && (
              <span>
                Stop: <span className="font-mono font-bold text-red-600">{Math.round(insights.optimal_stop_ticks)} tks</span>
                {dolPerTk && <span className="text-gray-400"> = ${(Math.round(insights.optimal_stop_ticks) * dolPerTk).toFixed(2)} risk</span>}
              </span>
            )}
            {insights.optimal_target_ticks && (
              <span>
                Target: <span className="font-mono font-bold text-emerald-600">{Math.round(insights.optimal_target_ticks)} tks</span>
                {dolPerTk && <span className="text-gray-400"> = ${(Math.round(insights.optimal_target_ticks) * dolPerTk).toFixed(2)}</span>}
              </span>
            )}
            {insights.optimal_max_hold_mins && <span>Max hold: <span className="font-mono font-bold text-blue-600">{insights.optimal_max_hold_mins}m</span></span>}
            <span className="text-[9px] text-amber-600 bg-amber-50 border border-amber-100 rounded px-1.5 py-0.5">
              ⟳ Re-open AI Lab to refresh if hunter settings changed
            </span>
            {insights.last_analyzed_at && (
              <span className="ml-auto opacity-60">
                Updated {new Date(insights.last_analyzed_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
              </span>
            )}
          </div>
        );
      })()}
    </div>
  );
}

export default function TradeManager() {
  const { quotes: liveQuotes, isLive } = useMarketData();
  const [tab, setTab] = useState<SubTab>('open');
  const [positions, setPositions] = useState<Position[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [loading, setLoading] = useState(true);
  const [recalcing, setRecalcing] = useState(false);

  // ── Open tab filters ──────────────────────────────────────────────────────
  const [openFilterSymbol, setOpenFilterSymbol] = useState('');
  const [openFilterHours,  setOpenFilterHours]  = useState(0);
  const [openFilterHunter, setOpenFilterHunter] = useState('');

  // ── Closed Today filters ──────────────────────────────────────────────────
  const [todayFilterHunter, setTodayFilterHunter] = useState('');

  // ── History filters ───────────────────────────────────────────────────────
  const [histFilterSymbol, setHistFilterSymbol] = useState('');
  const [histFilterDir,    setHistFilterDir]    = useState('');
  const [histDayRange,     setHistDayRange]     = useState(0);

  // Inline editing
  const [editCell, setEditCell] = useState<EditState | null>(null);

  // ── Delete trade state ────────────────────────────────────────────────────
  // Two-click safety: first click arms the delete, second click confirms.
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // ── AI Lab inline panel ───────────────────────────────────────────────────
  const [aiPanelId,   setAiPanelId]   = useState<string | null>(null);
  const [aiInsights,  setAiInsights]  = useState<Record<string, HunterLearningState | null>>({});
  const [aiLoading,   setAiLoading]   = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const [pos, ord, trd] = await Promise.all([api.getPositions(), api.getOrders(), api.getTrades()]);
      setPositions(pos);
      setOrders(ord.filter(o => o.status === 'WORKING'));
      setTrades(trd);
    } catch (err) { console.error(err); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Refresh server positions every 5 s — matches the context REST poll cadence.
  // The enrichedPositions useMemo also re-runs whenever liveQuotes updates
  // (WS tick or poll), so visible price updates happen sub-second on live WS.
  const [lastPriceRefresh, setLastPriceRefresh] = useState<Date | null>(null);
  useEffect(() => {
    const tick = async () => {
      try {
        const pos = await api.getPositions();
        setPositions(pos);
        setLastPriceRefresh(new Date());
      } catch { /* non-fatal */ }
    };
    tick(); // immediate first fetch
    const t = setInterval(tick, 5_000);
    return () => clearInterval(t);
  }, []);

  const closePosition = async (id: string) => {
    try { const r = await api.closePosition(id); toast.success(`Closed — ${fmt$(r.realizedPnL)}`); load(); }
    catch (err: any) { toast.error(err.message); }
  };

  // ── Emergency: force-close ALL open positions ─────────────────────────────
  const [forceClosing, setForceClosing] = useState(false);
  const [forceCloseArmed, setForceCloseArmed] = useState(false);
  const handleForceCloseAll = async () => {
    if (!forceCloseArmed) {
      setForceCloseArmed(true);
      setTimeout(() => setForceCloseArmed(false), 4000);
      return;
    }
    setForceClosing(true);
    setForceCloseArmed(false);
    try {
      const r = await api.forceCloseAllPositions();
      toast.success(`Force-closed ${r.closed} position(s) — P&L: ${fmt$(r.totalPnL ?? 0)}`);
      load();
    } catch (err: any) {
      toast.error(`Force-close failed: ${err.message}`);
    } finally {
      setForceClosing(false);
    }
  };

  // ── Delete a trade record ─────────────────────────────────────────────────
  const handleDeleteTrade = async (id: string) => {
    if (deletingId !== id) {
      // First click: arm the delete (shows red confirm state)
      setDeletingId(id);
      setTimeout(() => setDeletingId(prev => prev === id ? null : prev), 3000);
      return;
    }
    // Second click: confirmed
    try {
      const result = await api.deleteTrade(id);
      setTrades(prev => prev.filter(t => t.id !== id));
      setDeletingId(null);
      // If AI panel was open for this trade, close it
      if (aiPanelId === id) setAiPanelId(null);
      if (result.rowsDeleted === 0) {
        // Server matched 0 rows — ID mismatch or already deleted.
        // Still remove from local state, but flag it to the user.
        console.warn(`deleteTrade: rowsDeleted=0 for id=${id}. ${result.warning ?? ''}`);
        toast.success('Trade removed from view (record not found in DB — may have already been deleted)');
      } else {
        toast.success('Trade record deleted');
      }
    } catch (err: any) {
      toast.error(`Delete failed: ${err.message}`);
      setDeletingId(null);
    }
  };

  // ── Toggle AI Lab panel for a trade ──────────────────────────────────────
  const toggleAiPanel = async (trade: Trade) => {
    if (aiPanelId === trade.id) {
      setAiPanelId(null);
      return;
    }
    setAiPanelId(trade.id);
    const hunterId = trade.hunterId;
    if (!hunterId) return;
    setAiLoading(prev => ({ ...prev, [trade.id]: true }));
    try {
      // Always run fresh sync+analyze so results are up-to-date.
      // This ensures the user always sees current recommendations,
      // not stale state from a previous session.
      await learningApi.syncTrades();
      await learningApi.analyzeHunter(hunterId);
      const res = await learningApi.getInsights(hunterId);
      setAiInsights(prev => ({ ...prev, [trade.id]: res.data ?? null }));
    } catch (err) {
      console.error('AI Lab fetch error:', err);
      // If analyze fails (e.g. tables not yet created), try fetching cached insights
      try {
        const res = await learningApi.getInsights(hunterId);
        setAiInsights(prev => ({ ...prev, [trade.id]: res.data ?? null }));
      } catch {
        setAiInsights(prev => ({ ...prev, [trade.id]: null }));
      }
    } finally {
      setAiLoading(prev => ({ ...prev, [trade.id]: false }));
    }
  };

  const cancelOrder = async (id: string) => {
    try { await api.cancelOrder(id); toast.success('Order cancelled'); load(); }
    catch (err: any) { toast.error(err.message); }
  };

  const saveField = async (posId: string, field: 'stopPrice' | 'targetPrice', val: number) => {
    // Optimistic update FIRST — instant visual feedback before the async round-trip
    setPositions(prev => prev.map(p => p.id === posId ? { ...p, [field]: val } : p));
    setEditCell(null);
    try {
      await api.updatePosition(posId, { [field]: val });
      // Re-fetch from server so the KV state is confirmed and positions are fresh
      const freshPos = await api.getPositions();
      setPositions(freshPos);
      // Toast with ticks + dollar breakdown
      const savedPos = freshPos.find((p: any) => p.id === posId) ?? positions.find(p => p.id === posId);
      const inst = savedPos ? INSTRUMENTS[savedPos.symbol] : null;
      if (savedPos && inst) {
        const tkDist = Math.abs((val - savedPos.entryPrice) / inst.tickSize);
        const dolPerTk = inst.tickSize * inst.lotSize * savedPos.quantity;
        toast.success(
          `${field === 'stopPrice' ? '🛡 Stop' : '🎯 Target'} → ${val.toFixed(inst.decimals)} ` +
          `(${Math.round(tkDist)} tks = $${(tkDist * dolPerTk / savedPos.quantity).toFixed(2)})`
        );
      } else {
        toast.success(`${field === 'stopPrice' ? '🛡 Stop' : '🎯 Target'} updated → ${val.toFixed(2)}`);
      }
    } catch (err: any) {
      // Rollback: re-fetch true state from server
      load();
      toast.error(`Update failed: ${err.message}`);
    }
  };

  const exportCSV = () => {
    const headers = 'Symbol,Direction,Qty,Entry,Exit,P&L,Ticks,Duration,Setup,Exit Reason\\n';
    const rows = trades.map(t =>
      `${t.symbol},${t.direction},${t.quantity},${t.entryPrice},${t.exitPrice},${deriveTradePnL(t).toFixed(2)},${deriveTradeTicks(t).toFixed(1)},${t.durationMins},${t.setupUsed || ''},${t.exitReason}`
    ).join('\\n');
    const blob = new Blob([headers + rows], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'hunters-edge-trades.csv'; a.click();
  };

  const doRecalcPnL = async () => {
    setRecalcing(true);
    try {
      const r = await api.recalcPnL();
      toast.success(
        `P&L recalculated — ${r.updatedCount} of ${r.totalTrades} trades corrected. ` +
        `New balance: $${r.newBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      );
      load();
    } catch (err: any) {
      toast.error(`Recalc failed: ${err.message}`);
    } finally {
      setRecalcing(false);
    }
  };

  // ── MUST be before filteredOpen ───────────────────────────────────────────
  const enrichedPositions = useMemo(() => positions.map(pos => {
    const lq = liveQuotes[pos.symbol];
    if (!lq?.last) return pos; // guard against undefined AND last=0
    const inst = INSTRUMENTS[pos.symbol];
    const tickSize   = inst?.tickSize  ?? 0.25;
    const tickValue  = inst?.tickValue ?? 12.5;
    const lotSize    = inst?.lotSize   ?? 1;
    const currentPrice    = lq.last;
    const priceDiff       = currentPrice - pos.entryPrice;
    const ticks           = priceDiff / tickSize;
    const unrealizedPnL   = (pos.direction === 'LONG' ? ticks : -ticks) * tickValue * pos.quantity * lotSize;
    const unrealizedTicks = pos.direction === 'LONG' ? ticks : -ticks;
    const durationMins    = Math.floor((Date.now() - new Date(pos.entryTime).getTime()) / 60000);
    return { ...pos, currentPrice, unrealizedPnL, unrealizedTicks, durationMins };
  }), [positions, liveQuotes]);

  const totalUnrealized = enrichedPositions.reduce((s, p) => s + (p.unrealizedPnL ?? 0), 0);

  // ── Derived for Open tab ──────────────────────────────────────────────────
  const openSymbols = [...new Set(positions.map(p => p.symbol))].sort();
  const openHunters = [...new Set(positions.map(p => p.setupUsed).filter((s): s is string => !!s))].sort();
  const filteredOpen = enrichedPositions.filter(p => {
    if (openFilterSymbol && p.symbol !== openFilterSymbol) return false;
    if (openFilterHunter && p.setupUsed !== openFilterHunter) return false;
    if (openFilterHours > 0) {
      if (new Date(p.entryTime).getTime() < Date.now() - openFilterHours * 3_600_000) return false;
    }
    return true;
  });

  // ── Derived for Closed Today tab ──────────────────────────────────────────
  const todayTrades  = trades.filter(t => new Date(t.exitTime).toDateString() === new Date().toDateString());
  const todayHunters = [...new Set(todayTrades.map(t => t.setupUsed).filter((s): s is string => !!s))].sort();
  const filteredToday = todayFilterHunter
    ? todayTrades.filter(t => t.setupUsed === todayFilterHunter)
    : todayTrades;

  // ── Derived for All History tab ───────────────────────────────────────────
  const filteredHistory = trades.filter(t => {
    if (histFilterSymbol && !t.symbol.includes(histFilterSymbol)) return false;
    if (histFilterDir    && t.direction !== histFilterDir) return false;
    if (histDayRange > 0) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - histDayRange);
      cutoff.setHours(0, 0, 0, 0);
      if (new Date(t.exitTime) < cutoff) return false;
    }
    return true;
  });

  // ── Analytics calcs — use deriveTradePnL so even old stored trades are correct ──
  const wins         = trades.filter(t => deriveTradePnL(t) > 0);
  const losses       = trades.filter(t => deriveTradePnL(t) <= 0);
  const winRate      = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
  const avgWin       = wins.length   ? wins.reduce((s, t) => s + deriveTradePnL(t), 0) / wins.length   : 0;
  const avgLoss      = losses.length ? losses.reduce((s, t) => s + deriveTradePnL(t), 0) / losses.length : 0;
  const profitFactor = Math.abs(avgLoss) > 0 ? avgWin / Math.abs(avgLoss) : wins.length > 0 ? 99 : 0;
  const totalPnL     = trades.reduce((s, t) => s + deriveTradePnL(t), 0);
  const biggestWin   = wins.length   ? Math.max(...wins.map(t => deriveTradePnL(t)))   : 0;
  const biggestLoss  = losses.length ? Math.min(...losses.map(t => deriveTradePnL(t))) : 0;

  const equityData = (() => {
    let balance = 50000;
    return trades.map(t => { balance += deriveTradePnL(t); return { date: new Date(t.exitTime).toLocaleDateString(), balance }; });
  })();

  const symbolPnL: Record<string, number> = {};
  trades.forEach(t => { symbolPnL[t.symbol] = (symbolPnL[t.symbol] || 0) + deriveTradePnL(t); });
  const symbolData = Object.entries(symbolPnL).map(([symbol, pnl]) => ({ symbol, pnl })).sort((a, b) => b.pnl - a.pnl);

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayPnL   = new Array(7).fill(0);
  trades.forEach(t => { dayPnL[new Date(t.exitTime).getDay()] += deriveTradePnL(t); });
  const dayData  = dayNames.map((day, i) => ({ day, pnl: dayPnL[i] }));

  // ── Sortable tables ───────────────────────────────────────────────────────
  const openSort    = useSortable<Position>(filteredOpen);
  const pendingSort = useSortable<Order>(orders);
  const todaySort   = useSortable<Trade>(filteredToday);
  const histSort    = useSortable<Trade>(filteredHistory);

  if (loading) return <div className="flex items-center justify-center h-full"><RefreshCw className="w-6 h-6 text-blue-500 animate-spin" /></div>;

  const hasOpenFilters = openFilterSymbol || openFilterHours > 0 || openFilterHunter;
  const hasTodayFilters = !!todayFilterHunter;
  const hasHistFilters = histFilterSymbol || histFilterDir || histDayRange > 0;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">💼 Trade Manager</h1>
          <p className="text-sm text-gray-500">{positions.length} open · {todayTrades.length} closed today · {trades.length} total</p>
        </div>
        <div className="flex items-center gap-3">
          {enrichedPositions.length > 0 && (
            <div className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-sm font-mono font-bold ${
              totalUnrealized >= 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-600'
            }`}>
              <Activity size={14} className={totalUnrealized >= 0 ? 'text-emerald-500' : 'text-red-400'} />
              Unrealized: {fmt$(totalUnrealized)}
              {isLive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse ml-1" />}
            </div>
          )}
          <button onClick={load} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
            <RefreshCw className="w-4 h-4" />
          </button>
          {recalcing ? (
            <button disabled title="Recalculating…" className="p-1.5 text-amber-500 bg-amber-50 rounded-md cursor-wait">
              <Zap className="w-4 h-4 animate-pulse" />
            </button>
          ) : (
            <button
              onClick={doRecalcPnL}
              title="Recalculate P&L — fixes all historical trades stored before the lot-size correction and rebuilds account balance"
              className="p-1.5 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded-md transition-colors"
            >
              <Zap className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* ── P&L Metrics Ribbon ──────────────────────────────────────────────── */}
      <PnLMetricsRibbon
        trades={trades}
        enrichedPositions={enrichedPositions}
        totalUnrealized={totalUnrealized}
      />

      {/* Sub-tabs */}
      <div className="flex border-b border-gray-200">
        {SUB_TABS.map(st => (
          <button key={st.id} onClick={() => setTab(st.id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === st.id ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
            {st.label}
            {st.id === 'open'  && positions.length > 0   && <span className="ml-1.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full text-xs">{positions.length}</span>}
            {st.id === 'today' && todayTrades.length > 0 && <span className="ml-1.5 px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded-full text-xs">{todayTrades.length}</span>}
          </button>
        ))}
      </div>

      {/* ── OPEN TAB ─────────────────────────────────────────────────────────── */}
      {tab === 'open' && (
        <div className="space-y-3">
          {/* Filter bar */}
          <div className="flex items-center gap-2 flex-wrap">
            <Filter size={13} className="text-gray-400 flex-shrink-0" />
            {/* Symbol */}
            <select value={openFilterSymbol} onChange={e => setOpenFilterSymbol(e.target.value)} className={SEL}>
              <option value="">All Symbols</option>
              {openSymbols.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            {/* Time window */}
            <select value={openFilterHours} onChange={e => setOpenFilterHours(Number(e.target.value))} className={SEL}>
              {HOUR_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {/* Hunter */}
            <select value={openFilterHunter} onChange={e => setOpenFilterHunter(e.target.value)} className={SEL}>
              <option value="">All Hunters</option>
              {openHunters.map(h => <option key={h} value={h}>{h}</option>)}
            </select>
            {hasOpenFilters && (
              <button onClick={() => { setOpenFilterSymbol(''); setOpenFilterHours(0); setOpenFilterHunter(''); }}
                className="text-xs text-blue-600 hover:text-blue-800 underline ml-1">Clear</button>
            )}
            <span className="ml-auto text-xs text-gray-400">
              {filteredOpen.length} of {positions.length} position{positions.length !== 1 ? 's' : ''}
            </span>
            {positions.length > 0 && (
              <button
                onClick={handleForceCloseAll}
                disabled={forceClosing}
                title="Force-close ALL open positions at current market price. Two-click safety — first click arms, second click confirms. Use when orphaned positions are blocking new orders."
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold border transition-all ${
                  forceCloseArmed
                    ? 'bg-red-600 border-red-700 text-white animate-pulse'
                    : 'bg-white border-red-300 text-red-600 hover:bg-red-50'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                <ShieldAlert size={11} />
                {forceClosing ? 'Closing…' : forceCloseArmed ? '⚠ Confirm — Close All?' : 'Force-Close All'}
              </button>
            )}
          </div>

          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            {/* Live price update indicator */}
            {positions.length > 0 && (
              <div className="flex items-center gap-2 px-4 py-2 bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
                <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-green-500 animate-pulse' : 'bg-blue-400 animate-pulse'}`} />
                <span className="font-medium text-gray-700">
                  {isLive ? '⚡ Live stream — sub-second price updates' : '⏱ REST poll — prices refresh every 5s'}
                </span>
                {lastPriceRefresh && (
                  <span className="ml-auto text-gray-400">
                    Server sync: {lastPriceRefresh.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                  </span>
                )}
              </div>
            )}
            {positions.length === 0 ? (
              <div className="py-12 text-center text-gray-400 text-sm">No open positions</div>
            ) : filteredOpen.length === 0 ? (
              <div className="py-10 text-center text-gray-400 text-sm">No positions match filters</div>
            ) : (
              <div className="p-4 space-y-3">
                {filteredOpen.map(pos => (
                  <PositionProgressCard
                    key={pos.id}
                    pos={pos}
                    onClose={closePosition}
                    editCell={editCell}
                    onStartEdit={setEditCell}
                    onSave={saveField}
                    onCancelEdit={() => setEditCell(null)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── PENDING TAB ──────────────────────────────────────────────────────── */}
      {tab === 'pending' && (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          {orders.length === 0 ? (
            <div className="py-12 text-center text-gray-400 text-sm">No pending orders</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-gray-100 bg-gray-50">
                  {[['symbol','Symbol'],['direction','Dir'],['orderType','Type'],['quantity','Qty'],['limitPrice','Limit'],['stopPrice','Stop'],['submittedAt','Submitted'],['status','Status']].map(([f, l]) => (
                    <pendingSort.Th key={f} f={f} label={l} />
                  ))}
                  <th className="px-3 py-2 text-gray-500 font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {pendingSort.sorted.map(o => (
                    <tr key={o.id} className="border-b border-gray-50 hover:bg-gray-50">
                      <td className="px-3 py-2 font-mono font-bold">{o.symbol}</td>
                      <td className="px-3 py-2"><span className={`px-1.5 py-0.5 rounded text-white font-bold text-xs ${o.direction === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`}>{o.direction}</span></td>
                      <td className="px-3 py-2">{o.orderType}</td>
                      <td className="px-3 py-2 font-mono">{o.quantity}</td>
                      <td className="px-3 py-2 font-mono">{o.limitPrice ?? '—'}</td>
                      <td className="px-3 py-2 font-mono">{o.stopPrice ?? '—'}</td>
                      <td className="px-3 py-2 text-gray-400">{fmtDate(o.submittedAt)}</td>
                      <td className="px-3 py-2"><span className="px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded text-xs">{o.status}</span></td>
                      <td className="px-3 py-2">
                        <button onClick={() => cancelOrder(o.id)} className="px-2 py-0.5 bg-red-50 text-red-600 hover:bg-red-100 rounded text-xs font-semibold">Cancel</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── CLOSED TODAY TAB ─────────────────────────────────────────────────── */}
      {tab === 'today' && (
        <div className="space-y-3">
          {/* Stats bar — always shows totals for the full day, not filtered */}
          {todayTrades.length > 0 && (
            <div className="flex items-center gap-5 bg-white rounded-xl border border-gray-200 px-5 py-3 text-sm flex-wrap">
              <span className="text-gray-500">P&L: <span className={`font-bold font-mono ${todayTrades.reduce((s,t)=>s+deriveTradePnL(t),0) >= 0 ? 'text-green-600' : 'text-red-500'}`}>{fmt$(todayTrades.reduce((s,t)=>s+deriveTradePnL(t),0))}</span></span>
              <span className="text-gray-500">Wins: <span className="font-bold text-green-600">{todayTrades.filter(t=>deriveTradePnL(t)>0).length}</span></span>
              <span className="text-gray-500">Losses: <span className="font-bold text-red-500">{todayTrades.filter(t=>deriveTradePnL(t)<=0).length}</span></span>
              <span className="text-gray-500">Win Rate: <span className="font-bold">{todayTrades.length > 0 ? ((todayTrades.filter(t=>deriveTradePnL(t)>0).length/todayTrades.length)*100).toFixed(0) : 0}%</span></span>
              {/* Hunter filter */}
              {todayHunters.length > 0 && (
                <div className="flex items-center gap-2 ml-auto">
                  <Filter size={12} className="text-gray-400" />
                  <select value={todayFilterHunter} onChange={e => setTodayFilterHunter(e.target.value)} className={SEL}>
                    <option value="">All Hunters</option>
                    {todayHunters.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                  {hasTodayFilters && (
                    <button onClick={() => setTodayFilterHunter('')}
                      className="text-xs text-blue-600 hover:text-blue-800 underline">Clear</button>
                  )}
                  {hasTodayFilters && (
                    <span className="text-xs text-gray-400">{filteredToday.length} shown</span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            {todayTrades.length === 0 ? (
              <div className="py-12 text-center text-gray-400 text-sm">No trades closed today</div>
            ) : filteredToday.length === 0 ? (
              <div className="py-10 text-center text-gray-400 text-sm">No trades match filter</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-gray-100 bg-gray-50">
                    {[
                       ['symbol','Symbol'],['direction','Dir'],['quantity','Qty'],
                       ['entryPrice','Entry $'],['exitPrice','Exit $'],
                       ['realizedPnL','P&L ($)'],['ticksCaptured','Ticks'],
                       ['entryTime','Opened'],['exitTime','Closed'],
                       ['durationMins','Duration'],['setupUsed','Setup'],['exitReason','Exit Reason'],
                     ].map(([f,l]) => (
                      <todaySort.Th key={f} f={f} label={l} />
                    ))}
                    <th className="px-3 py-2 text-amber-600 font-semibold text-left whitespace-nowrap text-[10px] uppercase tracking-wide" title="Max Favorable Excursion — highest tick profit reached before close. Use this to tune your scalp targets.">⬆ MFE</th>
                    <th className="px-3 py-2 text-gray-500 font-medium text-left whitespace-nowrap">Actions</th>
                  </tr></thead>
                  {todaySort.sorted.map(t => {
                    const displayPnL   = deriveTradePnL(t);
                    const displayTicks = deriveTradeTicks(t);
                    const mfe          = (t as any).maxFavorableTicks as number | null | undefined;
                    const isAiOpen     = aiPanelId === t.id;
                    const isArming     = deletingId === t.id;
                    const insights     = aiInsights[t.id];
                    const isLoadingAi  = !!aiLoading[t.id];
                    return (
                      <tbody key={t.id}>
                        <tr className={`border-b border-gray-50 hover:bg-gray-50 ${isAiOpen ? 'bg-violet-50/40' : ''}`}>
                          <td className="px-3 py-2 font-mono font-bold">{t.symbol}</td>
                          <td className="px-3 py-2"><span className={`px-1.5 py-0.5 rounded text-white font-bold text-xs ${t.direction==='LONG'?'bg-green-500':'bg-red-500'}`}>{t.direction}</span></td>
                          <td className="px-3 py-2 font-mono">{t.quantity}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(t.entryPrice, t.symbol)}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(t.exitPrice, t.symbol)}</td>
                          <td className={`px-3 py-2 font-mono font-bold ${displayPnL>=0?'text-green-600':'text-red-500'}`}>{fmt$(displayPnL)}</td>
                          <td className={`px-3 py-2 font-mono ${displayTicks>=0?'text-green-600':'text-red-500'}`}>{fmtTicks(displayTicks)}</td>
                          <td className="px-3 py-2 text-gray-500 whitespace-nowrap font-mono text-[11px]">{t.entryTime ? fmtDate(t.entryTime) : '—'}</td>
                          <td className="px-3 py-2 text-gray-500 whitespace-nowrap font-mono text-[11px]">{t.exitTime ? fmtDate(t.exitTime) : '—'}</td>
                          <td className="px-3 py-2 text-gray-400">{fmtDur(t.durationMins)}</td>
                          <td className="px-3 py-2 text-gray-500">{t.setupUsed||'—'}</td>
                          <td className="px-3 py-2"><span className="px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded text-xs">{t.exitReason?.replace('_',' ')}</span></td>
                          {/* MFE cell — amber on losses to highlight missed profit */}
                          <td className="px-3 py-2">
                            {mfe != null && mfe > 0
                              ? <span
                                  className={`font-mono font-bold text-xs ${displayTicks < 0 ? 'text-amber-600' : 'text-gray-400'}`}
                                  title={displayTicks < 0
                                    ? `Peak profit: +${mfe.toFixed(1)} ticks before reversal. Consider a ${Math.floor(mfe * 0.8)}-tick target for this setup.`
                                    : `Max favorable excursion: +${mfe.toFixed(1)} ticks`}>
                                  +{mfe.toFixed(1)}tk{displayTicks < 0 && ' ⬆'}
                                </span>
                              : <span className="text-gray-200 text-xs">—</span>
                            }
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => toggleAiPanel(t)}
                                disabled={!t.hunterId}
                                title={t.hunterId ? 'AI Lab — runs sync + analyze then shows recommendations' : 'No hunter linked'}
                                className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                  isAiOpen ? 'bg-violet-600 text-white' : 'bg-violet-50 text-violet-700 hover:bg-violet-100 border border-violet-200'
                                }`}
                              >
                                <BrainCircuit size={10} />
                                {isLoadingAi ? '⏳ Analyzing…' : isAiOpen ? 'Close' : 'AI Lab'}
                              </button>
                              <button
                                onClick={() => handleDeleteTrade(t.id)}
                                title={isArming ? 'Click again to confirm' : 'Delete record'}
                                className={`p-1 rounded transition-colors ${isArming ? 'bg-red-500 text-white animate-pulse' : 'text-gray-300 hover:text-red-500 hover:bg-red-50'}`}
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isAiOpen && (
                          <tr>
                            <td colSpan={14} className="px-0 py-0 border-b border-violet-100">
                              <div className="bg-gradient-to-r from-violet-50 to-blue-50 border-t border-violet-100">
                                <TradeAIPanel trade={t} insights={insights ?? null} loading={isLoadingAi} displayPnL={displayPnL} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── ALL HISTORY TAB ──────────────────────────────────────────────────── */}
      {tab === 'history' && (
        <div className="space-y-3">
          {/* Filter bar */}
          <div className="flex items-center gap-2 flex-wrap">
            <Filter size={13} className="text-gray-400 flex-shrink-0" />
            {/* Day range */}
            <select value={histDayRange} onChange={e => setHistDayRange(Number(e.target.value))} className={SEL}>
              {DAY_RANGE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {/* Symbol text */}
            <input
              value={histFilterSymbol}
              onChange={e => setHistFilterSymbol(e.target.value.toUpperCase())}
              placeholder="Symbol…"
              className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-blue-400 w-24"
            />
            {/* Direction */}
            <select value={histFilterDir} onChange={e => setHistFilterDir(e.target.value)} className={SEL}>
              <option value="">All Dir</option>
              <option value="LONG">LONG</option>
              <option value="SHORT">SHORT</option>
            </select>
            {hasHistFilters && (
              <button onClick={() => { setHistDayRange(0); setHistFilterSymbol(''); setHistFilterDir(''); }}
                className="text-xs text-blue-600 hover:text-blue-800 underline">Clear</button>
            )}
            <div className="ml-auto flex items-center gap-3">
              <span className="text-xs text-gray-400">{filteredHistory.length} of {trades.length} trades</span>
              <button onClick={exportCSV} className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-600 hover:bg-gray-50">
                <Download size={12} /> Export CSV
              </button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            {filteredHistory.length === 0 ? (
              <div className="py-12 text-center text-gray-400 text-sm">No trades match filters</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-gray-100 bg-gray-50">
                    {[['exitTime','Date'],['symbol','Symbol'],['direction','Dir'],['quantity','Qty'],['entryPrice','Entry'],['exitPrice','Exit'],['realizedPnL','P&L ($)'],['ticksCaptured','Ticks'],['durationMins','Duration'],['exitReason','Reason']].map(([f,l]) => (
                      <histSort.Th key={f} f={f} label={l} />
                    ))}
                    <th className="px-3 py-2 text-amber-600 font-semibold text-left whitespace-nowrap text-[10px] uppercase tracking-wide" title="Max Favorable Excursion — peak tick profit before close. Amber = losing trade with unrealized peak.">⬆ MFE</th>
                    <th className="px-3 py-2 text-gray-500 font-medium text-left whitespace-nowrap">Actions</th>
                  </tr></thead>
                  {histSort.sorted.map(t => {
                    const displayPnL   = deriveTradePnL(t);
                    const displayTicks = deriveTradeTicks(t);
                    const mfe          = (t as any).maxFavorableTicks as number | null | undefined;
                    const isAiOpen     = aiPanelId === t.id;
                    const isArming     = deletingId === t.id;
                    const insights     = aiInsights[t.id];
                    const isLoadingAi  = !!aiLoading[t.id];
                    return (
                      <tbody key={t.id}>
                        <tr className={`border-b border-gray-50 hover:bg-gray-50 ${isAiOpen ? 'bg-violet-50/40' : ''}`}>
                          <td className="px-3 py-2 text-gray-400">{fmtDate(t.exitTime)}</td>
                          <td className="px-3 py-2 font-mono font-bold">{t.symbol}</td>
                          <td className="px-3 py-2"><span className={`px-1.5 py-0.5 rounded text-white font-bold text-xs ${t.direction==='LONG'?'bg-green-500':'bg-red-500'}`}>{t.direction}</span></td>
                          <td className="px-3 py-2 font-mono">{t.quantity}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(t.entryPrice, t.symbol)}</td>
                          <td className="px-3 py-2 font-mono">{formatPrice(t.exitPrice, t.symbol)}</td>
                          <td className={`px-3 py-2 font-mono font-bold ${displayPnL>=0?'text-green-600':'text-red-500'}`}>{fmt$(displayPnL)}</td>
                          <td className={`px-3 py-2 font-mono ${displayTicks>=0?'text-green-600':'text-red-500'}`}>{fmtTicks(displayTicks)}</td>
                          <td className="px-3 py-2 text-gray-400">{fmtDur(t.durationMins)}</td>
                          <td className="px-3 py-2"><span className="px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded text-xs">{t.exitReason?.replace('_',' ')}</span></td>
                          {/* MFE cell */}
                          <td className="px-3 py-2">
                            {mfe != null && mfe > 0
                              ? <span
                                  className={`font-mono font-bold text-xs ${displayTicks < 0 ? 'text-amber-600' : 'text-gray-400'}`}
                                  title={displayTicks < 0
                                    ? `Peak profit: +${mfe.toFixed(1)} ticks before reversal. Consider a ${Math.floor(mfe * 0.8)}-tick target.`
                                    : `Max favorable: +${mfe.toFixed(1)} ticks`}>
                                  +{mfe.toFixed(1)}tk{displayTicks < 0 && ' ⬆'}
                                </span>
                              : <span className="text-gray-200 text-xs">—</span>
                            }
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => toggleAiPanel(t)}
                                disabled={!t.hunterId}
                                title={t.hunterId ? 'AI Lab — runs fresh sync + analyze' : 'No hunter linked'}
                                className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                  isAiOpen ? 'bg-violet-600 text-white' : 'bg-violet-50 text-violet-700 hover:bg-violet-100 border border-violet-200'
                                }`}
                              >
                                <BrainCircuit size={10} />
                                {isLoadingAi ? '⏳ Analyzing…' : isAiOpen ? 'Close' : 'AI Lab'}
                              </button>
                              <button
                                onClick={() => handleDeleteTrade(t.id)}
                                title={isArming ? 'Click again to confirm' : 'Delete record'}
                                className={`p-1 rounded transition-colors ${isArming ? 'bg-red-500 text-white animate-pulse' : 'text-gray-300 hover:text-red-500 hover:bg-red-50'}`}
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isAiOpen && (
                          <tr>
                            <td colSpan={12} className="px-0 py-0 border-b border-violet-100">
                              <div className="bg-gradient-to-r from-violet-50 to-blue-50 border-t border-violet-100">
                                <TradeAIPanel trade={t} insights={insights ?? null} loading={isLoadingAi} displayPnL={displayPnL} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── ANALYTICS TAB ────────────────────────────────────────────────────── */}
      {tab === 'analytics' && (
        <div className="space-y-4">
          {trades.length === 0 ? (
            <div className="bg-white rounded-xl border border-gray-200 py-16 text-center">
              <Award className="w-10 h-10 mx-auto mb-3 text-gray-300" />
              <p className="text-gray-500 font-medium">No trade history yet</p>
              <p className="text-gray-400 text-sm mt-1">Start trading to see your analytics</p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: 'Win Rate',      value: `${winRate.toFixed(1)}%`,             color: winRate >= 50 ? 'green' : 'red' },
                  { label: 'Profit Factor', value: profitFactor.toFixed(2),              color: profitFactor >= 1.5 ? 'green' : profitFactor >= 1 ? 'amber' : 'red' },
                  { label: 'Avg Win',       value: `$${avgWin.toFixed(2)}`,              color: 'green' },
                  { label: 'Avg Loss',      value: `$${Math.abs(avgLoss).toFixed(2)}`,   color: 'red' },
                  { label: 'Total Trades',  value: String(trades.length),                color: 'gray' },
                  { label: 'Biggest Win',   value: `$${biggestWin.toFixed(2)}`,          color: 'green' },
                  { label: 'Biggest Loss',  value: `$${Math.abs(biggestLoss).toFixed(2)}`, color: 'red' },
                  { label: 'Total P&L',     value: `${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(2)}`, color: totalPnL >= 0 ? 'green' : 'red' },
                ].map(({ label, value, color }) => (
                  <div key={label} className="bg-white rounded-xl border border-gray-200 px-4 py-3 text-center">
                    <div className={`text-lg font-bold font-mono ${color === 'green' ? 'text-green-600' : color === 'red' ? 'text-red-500' : color === 'amber' ? 'text-amber-500' : 'text-gray-900'}`}>{value}</div>
                    <div className="text-xs text-gray-400 mt-0.5">{label}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="bg-white rounded-xl border border-gray-200 p-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">Cumulative Equity</h4>
                  {equityData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={200}>
                      <LineChart data={equityData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} />
                        <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} tickFormatter={v => `$${(v/1000).toFixed(0)}k`} />
                        <Tooltip formatter={(v: any) => `$${v.toFixed(2)}`} />
                        <Line dataKey="balance" stroke="#3b82f6" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : <div className="h-48 flex items-center justify-center text-gray-400 text-sm">No data</div>}
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">P&L by Symbol</h4>
                  {symbolData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={200}>
                      <BarChart data={symbolData} layout="vertical">
                        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                        <XAxis type="number" tick={{ fontSize: 10, fill: '#9ca3af' }} tickFormatter={v => `$${v.toFixed(0)}`} />
                        <YAxis dataKey="symbol" type="category" tick={{ fontSize: 10, fill: '#9ca3af' }} width={45} />
                        <Tooltip formatter={(v: any) => `$${v.toFixed(2)}`} />
                        <Bar dataKey="pnl" radius={[0, 4, 4, 0]}>
                          {symbolData.map((entry, i) => <Cell key={i} fill={entry.pnl >= 0 ? '#22c55e' : '#ef4444'} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  ) : <div className="h-48 flex items-center justify-center text-gray-400 text-sm">No data</div>}
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">P&L by Day of Week</h4>
                  <ResponsiveContainer width="100%" height={200}>
                    <BarChart data={dayData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                      <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#9ca3af' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} tickFormatter={v => `$${v.toFixed(0)}`} />
                      <Tooltip formatter={(v: any) => `$${v.toFixed(2)}`} />
                      <Bar dataKey="pnl" radius={[4, 4, 0, 0]}>
                        {dayData.map((entry, i) => <Cell key={i} fill={entry.pnl >= 0 ? '#22c55e' : '#ef4444'} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="bg-white rounded-xl border border-gray-200 p-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3">Win / Loss Breakdown</h4>
                  <div className="space-y-3">
                    <div>
                      <div className="flex justify-between text-xs text-gray-500 mb-1">
                        <span>Win Rate</span><span className="font-semibold text-green-600">{winRate.toFixed(1)}%</span>
                      </div>
                      <div className="w-full h-3 bg-gray-100 rounded-full overflow-hidden">
                        <div className="h-full bg-green-500 rounded-full" style={{ width: `${winRate}%` }} />
                      </div>
                    </div>
                    {[
                      ['Total Wins',    wins.length,                   'text-green-600'],
                      ['Total Losses',  losses.length,                 'text-red-500'],
                      ['Avg Winner',    `$${avgWin.toFixed(2)}`,       'text-green-600'],
                      ['Avg Loser',     `$${Math.abs(avgLoss).toFixed(2)}`, 'text-red-500'],
                      ['Profit Factor', profitFactor.toFixed(2),       profitFactor >= 1.5 ? 'text-green-600' : 'text-amber-500'],
                      ['Best Symbol',   symbolData[0]?.symbol || '—',  'text-blue-600'],
                    ].map(([l, v, c]) => (
                      <div key={String(l)} className="flex justify-between text-xs">
                        <span className="text-gray-400">{l}</span>
                        <span className={`font-mono font-semibold ${c}`}>{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
