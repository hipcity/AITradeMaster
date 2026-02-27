import React, { useMemo } from 'react';
import { TrendingUp, TrendingDown, Clock, Flame, Snowflake, Trophy, Skull, Zap, BarChart3, ArrowUpRight, ArrowDownRight, Minus, Timer } from 'lucide-react';
import { deriveTradePnL, deriveTradeTicks } from '../data/instruments';
import type { Trade, Position } from '../types/futures';

// ─── Types ─────────────────────────────────────────────────────────────────────
interface BucketMetrics {
  label: string;
  shortLabel: string;
  hours: number;
  pnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
  avgPnL: number;
  bestTrade: number;
  worstTrade: number;
  totalTicks: number;
  avgDuration: number;
  pnlPerHour: number;
}

interface Props {
  trades: Trade[];
  enrichedPositions: Position[];
  totalUnrealized: number;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────
function fmt$(n: number) {
  const abs = Math.abs(n);
  const dp = abs > 0 && abs < 0.005 ? 4 : 2;
  return (n >= 0 ? '+' : '-') + '$' + abs.toFixed(dp);
}

function getSessionGrade(winRate: number, pf: number, tradeCount: number): { grade: string; color: string; bg: string } {
  if (tradeCount < 2) return { grade: '—', color: 'text-gray-400', bg: 'bg-gray-100' };
  if (winRate >= 70 && pf >= 2.5) return { grade: 'S', color: 'text-yellow-700', bg: 'bg-gradient-to-r from-yellow-200 to-amber-200' };
  if (winRate >= 60 && pf >= 2.0) return { grade: 'A+', color: 'text-emerald-700', bg: 'bg-emerald-100' };
  if (winRate >= 55 && pf >= 1.5) return { grade: 'A', color: 'text-emerald-600', bg: 'bg-emerald-50' };
  if (winRate >= 50 && pf >= 1.2) return { grade: 'B', color: 'text-blue-600', bg: 'bg-blue-50' };
  if (winRate >= 45 && pf >= 1.0) return { grade: 'C', color: 'text-amber-600', bg: 'bg-amber-50' };
  if (winRate >= 35) return { grade: 'D', color: 'text-orange-600', bg: 'bg-orange-50' };
  return { grade: 'F', color: 'text-red-600', bg: 'bg-red-50' };
}

function getStreak(trades: Trade[]): { count: number; type: 'W' | 'L' | 'NONE' } {
  if (trades.length === 0) return { count: 0, type: 'NONE' };
  // Sort by exit time descending (most recent first)
  const sorted = [...trades].sort((a, b) => new Date(b.exitTime).getTime() - new Date(a.exitTime).getTime());
  const firstPnl = deriveTradePnL(sorted[0]);
  const type = firstPnl > 0 ? 'W' : 'L';
  let count = 0;
  for (const t of sorted) {
    const pnl = deriveTradePnL(t);
    if ((type === 'W' && pnl > 0) || (type === 'L' && pnl <= 0)) count++;
    else break;
  }
  return { count, type };
}

// ─── Main Component ────────────────────────────────────────────────────────────
export function PnLMetricsRibbon({ trades, enrichedPositions, totalUnrealized }: Props) {
  const buckets = useMemo(() => {
    const now = Date.now();
    const periods = [
      { label: 'Last Hour', shortLabel: '1H', hours: 1 },
      { label: 'Last 4 Hours', shortLabel: '4H', hours: 4 },
      { label: 'Last 8 Hours', shortLabel: '8H', hours: 8 },
      { label: 'Today', shortLabel: '24H', hours: 24 },
    ];

    return periods.map(p => {
      const cutoff = now - p.hours * 3_600_000;
      const filtered = trades.filter(t => new Date(t.exitTime).getTime() >= cutoff);
      const pnls = filtered.map(t => deriveTradePnL(t));
      const ticks = filtered.map(t => deriveTradeTicks(t));
      const wins = pnls.filter(v => v > 0).length;
      const losses = pnls.filter(v => v <= 0).length;
      const totalPnL = pnls.reduce((s, v) => s + v, 0);
      const totalTicks = ticks.reduce((s, v) => s + v, 0);
      const avgDuration = filtered.length > 0
        ? filtered.reduce((s, t) => s + (t.durationMins || 0), 0) / filtered.length
        : 0;

      // Hours elapsed in this bucket (or time since first trade if shorter)
      const effectiveHours = Math.max(0.1, p.hours);

      return {
        label: p.label,
        shortLabel: p.shortLabel,
        hours: p.hours,
        pnl: totalPnL,
        tradeCount: filtered.length,
        wins,
        losses,
        winRate: filtered.length > 0 ? (wins / filtered.length) * 100 : 0,
        avgPnL: filtered.length > 0 ? totalPnL / filtered.length : 0,
        bestTrade: pnls.length > 0 ? Math.max(...pnls) : 0,
        worstTrade: pnls.length > 0 ? Math.min(...pnls) : 0,
        totalTicks,
        avgDuration,
        pnlPerHour: totalPnL / effectiveHours,
      } as BucketMetrics;
    });
  }, [trades]);

  // Today's trades for streak + session grade
  const todayTrades = useMemo(() => {
    const todayStr = new Date().toDateString();
    return trades.filter(t => new Date(t.exitTime).toDateString() === todayStr);
  }, [trades]);

  const streak = useMemo(() => getStreak(todayTrades), [todayTrades]);

  const sessionGrade = useMemo(() => {
    const wins = todayTrades.filter(t => deriveTradePnL(t) > 0);
    const losses = todayTrades.filter(t => deriveTradePnL(t) <= 0);
    const wr = todayTrades.length > 0 ? (wins.length / todayTrades.length) * 100 : 0;
    const avgW = wins.length > 0 ? wins.reduce((s, t) => s + deriveTradePnL(t), 0) / wins.length : 0;
    const avgL = losses.length > 0 ? Math.abs(losses.reduce((s, t) => s + deriveTradePnL(t), 0) / losses.length) : 1;
    const pf = avgL > 0 ? avgW / avgL : wins.length > 0 ? 99 : 0;
    return getSessionGrade(wr, pf, todayTrades.length);
  }, [todayTrades]);

  // Momentum: compare last 4h P&L vs previous 4h P&L
  const momentum = useMemo(() => {
    const now = Date.now();
    const recent = trades.filter(t => {
      const et = new Date(t.exitTime).getTime();
      return et >= now - 4 * 3_600_000;
    }).reduce((s, t) => s + deriveTradePnL(t), 0);
    const previous = trades.filter(t => {
      const et = new Date(t.exitTime).getTime();
      return et >= now - 8 * 3_600_000 && et < now - 4 * 3_600_000;
    }).reduce((s, t) => s + deriveTradePnL(t), 0);
    if (previous === 0 && recent === 0) return 'flat';
    if (recent > previous) return 'up';
    if (recent < previous) return 'down';
    return 'flat';
  }, [trades]);

  return (
    <div className="space-y-3">
      {/* ── P&L Time Buckets ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-4 gap-3">
        {buckets.map((b, i) => {
          const isPositive = b.pnl >= 0;
          const hasData = b.tradeCount > 0;
          const intensity = Math.min(1, Math.abs(b.pnl) / 50); // normalize for glow

          return (
            <div
              key={b.shortLabel}
              className={`relative overflow-hidden rounded-xl border transition-all duration-300 ${
                !hasData
                  ? 'bg-gray-50 border-gray-200'
                  : isPositive
                    ? 'bg-gradient-to-br from-emerald-50 via-white to-emerald-50/30 border-emerald-200 shadow-sm hover:shadow-emerald-100 hover:shadow-md'
                    : 'bg-gradient-to-br from-red-50 via-white to-red-50/30 border-red-200 shadow-sm hover:shadow-red-100 hover:shadow-md'
              }`}
            >
              {/* Subtle glow accent */}
              {hasData && (
                <div
                  className={`absolute top-0 right-0 w-24 h-24 rounded-full blur-3xl opacity-20 ${
                    isPositive ? 'bg-emerald-400' : 'bg-red-400'
                  }`}
                  style={{ transform: 'translate(30%, -30%)', opacity: intensity * 0.2 }}
                />
              )}

              {/* Header */}
              <div className="flex items-center justify-between px-4 pt-3 pb-1">
                <div className="flex items-center gap-1.5">
                  <Clock size={11} className="text-gray-400" />
                  <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">{b.label}</span>
                </div>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                  !hasData ? 'bg-gray-100 text-gray-400'
                    : isPositive ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'
                }`}>
                  {b.shortLabel}
                </span>
              </div>

              {/* Main P&L */}
              <div className="px-4 pb-1">
                <div className={`text-2xl font-bold font-mono tracking-tight leading-none ${
                  !hasData ? 'text-gray-300' : isPositive ? 'text-emerald-600' : 'text-red-500'
                }`}>
                  {hasData ? fmt$(b.pnl) : '$0.00'}
                </div>
              </div>

              {/* Sub metrics */}
              {hasData ? (
                <div className="px-4 pb-3 pt-1 space-y-1">
                  {/* Win/Loss count + rate */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] text-gray-400">{b.tradeCount} trade{b.tradeCount !== 1 ? 's' : ''}</span>
                      <span className="text-[10px] text-gray-300">·</span>
                      <span className="text-[10px] text-emerald-600 font-semibold">{b.wins}W</span>
                      <span className="text-[10px] text-red-500 font-semibold">{b.losses}L</span>
                    </div>
                    <span className={`text-[10px] font-bold ${
                      b.winRate >= 55 ? 'text-emerald-600' : b.winRate >= 45 ? 'text-amber-600' : 'text-red-500'
                    }`}>
                      {b.winRate.toFixed(0)}% WR
                    </span>
                  </div>

                  {/* Best / Worst */}
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="flex items-center gap-0.5 text-gray-400">
                      <ArrowUpRight size={9} className="text-emerald-500" />
                      <span className="font-mono text-emerald-600">{fmt$(b.bestTrade)}</span>
                    </span>
                    <span className="flex items-center gap-0.5 text-gray-400">
                      <ArrowDownRight size={9} className="text-red-400" />
                      <span className="font-mono text-red-500">{fmt$(b.worstTrade)}</span>
                    </span>
                  </div>

                  {/* Avg P&L + Hourly rate */}
                  <div className="flex items-center justify-between text-[10px] pt-0.5 border-t border-gray-100">
                    <span className="text-gray-400">
                      Avg: <span className={`font-mono font-semibold ${b.avgPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>{fmt$(b.avgPnL)}</span>
                    </span>
                    <span className="text-gray-400">
                      <span className={`font-mono font-semibold ${b.pnlPerHour >= 0 ? 'text-blue-600' : 'text-red-500'}`}>
                        {fmt$(b.pnlPerHour)}
                      </span>/hr
                    </span>
                  </div>

                  {/* Ticks + duration */}
                  <div className="flex items-center justify-between text-[9px] text-gray-400">
                    <span className="font-mono">
                      {b.totalTicks >= 0 ? '+' : ''}{b.totalTicks.toFixed(1)} tks total
                    </span>
                    <span className="flex items-center gap-0.5">
                      <Timer size={8} />
                      avg {b.avgDuration < 60 ? `${Math.round(b.avgDuration)}m` : `${Math.floor(b.avgDuration / 60)}h${Math.round(b.avgDuration % 60)}m`}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="px-4 pb-3 pt-1">
                  <span className="text-[10px] text-gray-300 italic">No closed trades</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Momentum Ribbon ───────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 flex-wrap px-1">
        {/* Session Grade */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Session</span>
          <span className={`text-sm font-black px-2 py-0.5 rounded-lg ${sessionGrade.bg} ${sessionGrade.color}`}>
            {sessionGrade.grade}
          </span>
        </div>

        <div className="w-px h-5 bg-gray-200" />

        {/* Streak */}
        <div className="flex items-center gap-1.5">
          {streak.type === 'W' && streak.count >= 2 ? (
            <Flame size={13} className="text-orange-500" />
          ) : streak.type === 'L' && streak.count >= 2 ? (
            <Snowflake size={13} className="text-blue-400" />
          ) : (
            <Minus size={13} className="text-gray-300" />
          )}
          <span className={`text-xs font-bold ${
            streak.type === 'W' ? 'text-emerald-600' : streak.type === 'L' ? 'text-red-500' : 'text-gray-400'
          }`}>
            {streak.count > 0
              ? `${streak.count}${streak.type} streak`
              : 'No streak'
            }
          </span>
          {streak.type === 'W' && streak.count >= 3 && (
            <span className="text-[9px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded-full font-bold animate-pulse">
              ON FIRE
            </span>
          )}
          {streak.type === 'L' && streak.count >= 3 && (
            <span className="text-[9px] bg-red-100 text-red-600 px-1.5 py-0.5 rounded-full font-bold">
              COOL OFF
            </span>
          )}
        </div>

        <div className="w-px h-5 bg-gray-200" />

        {/* Momentum */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Momentum</span>
          {momentum === 'up' ? (
            <span className="flex items-center gap-0.5 text-xs font-bold text-emerald-600">
              <TrendingUp size={12} /> Accelerating
            </span>
          ) : momentum === 'down' ? (
            <span className="flex items-center gap-0.5 text-xs font-bold text-red-500">
              <TrendingDown size={12} /> Decelerating
            </span>
          ) : (
            <span className="flex items-center gap-0.5 text-xs font-bold text-gray-400">
              <Minus size={12} /> Flat
            </span>
          )}
        </div>

        <div className="w-px h-5 bg-gray-200" />

        {/* Unrealized */}
        {enrichedPositions.length > 0 && (
          <div className="flex items-center gap-1.5">
            <Zap size={11} className={totalUnrealized >= 0 ? 'text-emerald-500' : 'text-red-400'} />
            <span className="text-[10px] text-gray-400">Open P&L:</span>
            <span className={`text-xs font-bold font-mono ${totalUnrealized >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
              {fmt$(totalUnrealized)}
            </span>
            <span className="text-[10px] text-gray-300">({enrichedPositions.length} pos)</span>
          </div>
        )}

        {/* Today combined (realized + unrealized) */}
        {(todayTrades.length > 0 || enrichedPositions.length > 0) && (
          <>
            <div className="w-px h-5 bg-gray-200" />
            <div className="flex items-center gap-1.5 ml-auto">
              <BarChart3 size={11} className="text-violet-500" />
              <span className="text-[10px] text-gray-400">Net session:</span>
              {(() => {
                const realized = todayTrades.reduce((s, t) => s + deriveTradePnL(t), 0);
                const net = realized + totalUnrealized;
                return (
                  <span className={`text-sm font-black font-mono ${net >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                    {fmt$(net)}
                  </span>
                );
              })()}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
