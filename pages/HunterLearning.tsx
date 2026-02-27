/**
 * Hunter Learning Engine — AI analysis dashboard
 * Shows per-hunter grades, statistical insights, and one-click
 * actionable recommendations derived from real trade history.
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  BrainCircuit, RefreshCw, Database, Zap, TrendingUp, TrendingDown,
  Award, AlertTriangle, CheckCircle2, Clock, Target, BarChart3,
  ChevronDown, ChevronUp, Info, Sparkles, ArrowRight, Check,
  Activity, TriangleAlert, ArrowUpRight, ArrowDownRight,
  FlaskConical, Layers, Timer,
} from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/learningApi';
import type { HunterLearningState, Recommendation } from '../lib/learningApi';

// ─── Grade config ──────────────────────────────────────────────────────────────
const GRADE_CONFIG: Record<string, {
  label: string; bg: string; text: string; border: string; glow: string; desc: string;
}> = {
  'A+': {
    label: 'A+', bg: 'bg-emerald-500', text: 'text-white', border: 'border-emerald-400',
    glow: 'shadow-emerald-200', desc: 'Elite performer',
  },
  'A': {
    label: 'A',  bg: 'bg-emerald-400', text: 'text-white', border: 'border-emerald-300',
    glow: 'shadow-emerald-100', desc: 'Strong performer',
  },
  'B': {
    label: 'B',  bg: 'bg-blue-500',    text: 'text-white', border: 'border-blue-400',
    glow: 'shadow-blue-100',    desc: 'Good performer',
  },
  'C': {
    label: 'C',  bg: 'bg-amber-400',   text: 'text-white', border: 'border-amber-300',
    glow: 'shadow-amber-100',   desc: 'Marginal',
  },
  'D': {
    label: 'D',  bg: 'bg-orange-500',  text: 'text-white', border: 'border-orange-400',
    glow: 'shadow-orange-100',  desc: 'Underperforming',
  },
  'F': {
    label: 'F',  bg: 'bg-red-500',     text: 'text-white', border: 'border-red-400',
    glow: 'shadow-red-200',     desc: 'Critical — review now',
  },
  'UNGRADED': {
    label: '?',  bg: 'bg-gray-300',    text: 'text-gray-600', border: 'border-gray-200',
    glow: 'shadow-gray-100',    desc: 'Not enough data',
  },
};

const CONFIDENCE_CONFIG: Record<string, { label: string; color: string; pct: number }> = {
  HIGH:              { label: 'High Confidence',  color: 'bg-emerald-500', pct: 100 },
  MEDIUM:            { label: 'Medium Confidence', color: 'bg-blue-500',    pct: 66  },
  LOW:               { label: 'Low Confidence',    color: 'bg-amber-400',   pct: 33  },
  INSUFFICIENT_DATA: { label: 'Need more trades',  color: 'bg-gray-300',    pct: 10  },
};

const PRIORITY_CONFIG: Record<string, { label: string; bg: string; text: string; icon: React.FC<any> }> = {
  CRITICAL: { label: 'Critical', bg: 'bg-red-100',    text: 'text-red-700',    icon: TriangleAlert },
  HIGH:     { label: 'High',     bg: 'bg-orange-100', text: 'text-orange-700', icon: AlertTriangle },
  MEDIUM:   { label: 'Medium',   bg: 'bg-blue-100',   text: 'text-blue-700',   icon: Info },
  LOW:      { label: 'Low',      bg: 'bg-gray-100',   text: 'text-gray-600',   icon: ArrowUpRight },
};

const SESSION_COLORS: Record<string, string> = {
  NEW_YORK:  'bg-blue-500',
  LONDON:    'bg-emerald-500',
  ASIA:      'bg-violet-500',
  OVERNIGHT: 'bg-gray-400',
  UNKNOWN:   'bg-gray-300',
};

// ─── Grade Badge ──────────────────────────────────────────────────────────────
function GradeBadge({ grade, size = 'md' }: { grade: string; size?: 'sm' | 'md' | 'lg' }) {
  const cfg = GRADE_CONFIG[grade] ?? GRADE_CONFIG['UNGRADED'];
  const sizes = {
    sm: 'w-8 h-8 text-sm',
    md: 'w-12 h-12 text-xl',
    lg: 'w-16 h-16 text-3xl',
  };
  return (
    <div className={`${sizes[size]} rounded-xl ${cfg.bg} ${cfg.text} font-black flex items-center justify-center shadow-lg ${cfg.glow} border-2 ${cfg.border} flex-shrink-0`}>
      {cfg.label}
    </div>
  );
}

// ─── Stat Cell ────────────────────────────────────────────────────────────────
function StatCell({ label, value, sub, positive }: {
  label: string; value: string; sub?: string; positive?: boolean;
}) {
  return (
    <div className="text-center">
      <div className={`font-bold font-mono text-sm leading-tight ${
        positive === true ? 'text-emerald-600' : positive === false ? 'text-red-500' : 'text-gray-900'
      }`}>{value}</div>
      {sub && <div className="text-[10px] text-gray-400 leading-tight">{sub}</div>}
      <div className="text-[10px] text-gray-400 mt-0.5">{label}</div>
    </div>
  );
}

// ─── Mini Session Bar ─────────────────────────────────────────────────────────
function SessionBar({ sessionStats }: {
  sessionStats: Record<string, { wins: number; total: number; pnl: number }>;
}) {
  const sessions = Object.entries(sessionStats).filter(([_, s]) => s.total > 0);
  if (!sessions.length) return null;
  const totalTrades = sessions.reduce((s, [_, d]) => s + d.total, 0);

  return (
    <div className="space-y-1">
      {sessions.map(([name, s]) => {
        const wr  = s.total > 0 ? (s.wins / s.total) * 100 : 0;
        const pct = totalTrades > 0 ? (s.total / totalTrades) * 100 : 0;
        return (
          <div key={name} className="flex items-center gap-2">
            <span className="text-[10px] text-gray-500 w-16 truncate font-medium">
              {name.replace('_', ' ')}
            </span>
            <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  wr >= 55 ? 'bg-emerald-400' : wr >= 40 ? 'bg-amber-400' : 'bg-red-400'
                }`}
                style={{ width: `${wr}%` }}
              />
            </div>
            <span className="text-[10px] font-mono text-gray-500 w-10 text-right">
              {wr.toFixed(0)}%
            </span>
            <span className="text-[10px] text-gray-300 w-8 text-right">
              {s.total}t
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ─── Recommendation Card ──────────────────────────────────────────────────────
function RecCard({
  rec, hunterId, onApplied,
}: {
  rec: Recommendation;
  hunterId: string;
  onApplied: () => void;
}) {
  const [applying, setApplying] = useState(false);
  const cfg = PRIORITY_CONFIG[rec.priority] ?? PRIORITY_CONFIG['LOW'];
  const Icon = cfg.icon;
  const isManual = ['SESSION_FILTER', 'TIME_FILTER'].includes(rec.type);

  const handleApply = async () => {
    setApplying(true);
    try {
      const result = await api.applyRecommendation(hunterId, rec.id);
      if (result.applied) {
        toast.success(`✅ Applied: ${rec.title}`, { description: JSON.stringify(result.changes) });
        onApplied();
      } else if (result.manualNote) {
        toast.info(`ℹ️ Manual action needed`, { description: result.manualNote });
      }
    } catch (err) {
      toast.error(`Failed to apply: ${String(err)}`);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className={`rounded-xl border p-3 ${rec.applied ? 'bg-gray-50 border-gray-200 opacity-70' : 'bg-white border-gray-200'}`}>
      {/* Header row */}
      <div className="flex items-start gap-2 mb-2">
        <span className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold flex-shrink-0 ${cfg.bg} ${cfg.text}`}>
          <Icon size={9} />
          {cfg.label}
        </span>
        <span className="text-xs font-semibold text-gray-800 leading-tight flex-1">
          {rec.title}
        </span>
        {rec.applied && (
          <span className="flex items-center gap-0.5 text-[10px] text-emerald-600 font-semibold flex-shrink-0">
            <Check size={10} /> Applied
          </span>
        )}
      </div>

      {/* Before → After */}
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[10px] px-2 py-0.5 bg-gray-100 rounded font-mono text-gray-600 line-through">
          {rec.current}
        </span>
        <ArrowRight size={10} className="text-gray-400 flex-shrink-0" />
        <span className="text-[10px] px-2 py-0.5 bg-emerald-50 border border-emerald-200 rounded font-mono text-emerald-700 font-semibold">
          {rec.recommended}
        </span>
      </div>

      {/* Reason */}
      <p className="text-[11px] text-gray-500 leading-relaxed mb-2">{rec.reason}</p>

      {/* Impact + Confidence */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Sparkles size={9} className="text-amber-400" />
          <span className="text-[10px] text-amber-600 font-semibold">{rec.impact}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-16 h-1 bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full bg-violet-400 rounded-full" style={{ width: `${rec.confidence}%` }} />
          </div>
          <span className="text-[10px] text-gray-400">{rec.confidence.toFixed(0)}% conf.</span>
        </div>
      </div>

      {/* Apply button */}
      {!rec.applied && (
        <button
          onClick={handleApply}
          disabled={applying}
          className={`mt-2.5 w-full py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 ${
            isManual
              ? 'bg-blue-50 text-blue-600 border border-blue-200 hover:bg-blue-100'
              : rec.priority === 'CRITICAL'
              ? 'bg-red-500 text-white hover:bg-red-600'
              : 'bg-gray-900 text-white hover:bg-gray-700'
          } disabled:opacity-50`}
        >
          {applying ? (
            <><RefreshCw size={10} className="animate-spin" /> Applying…</>
          ) : isManual ? (
            <><Info size={10} /> Manual Setup Required</>
          ) : (
            <><Zap size={10} /> Apply This Fix</>
          )}
        </button>
      )}
    </div>
  );
}

// ─── Hunter Learning Card ─────────────────────────────────────────────────────
function HunterCard({
  state,
  onRefreshOne,
  onApplied,
}: {
  state: HunterLearningState;
  onRefreshOne: (id: string) => Promise<void>;
  onApplied: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);

  const cfg  = GRADE_CONFIG[state.grade] ?? GRADE_CONFIG['UNGRADED'];
  const conf = CONFIDENCE_CONFIG[state.confidence_level] ?? CONFIDENCE_CONFIG['INSUFFICIENT_DATA'];
  const n    = state.total_trades_analyzed;
  const wr   = state.win_rate ?? 0;
  const pf   = state.profit_factor ?? 0;
  const pendingRecs = (state.recommendations ?? []).filter(r => !r.applied);
  const hasCritical = pendingRecs.some(r => r.priority === 'CRITICAL');
  const hasHigh     = pendingRecs.some(r => r.priority === 'HIGH');

  const handleAnalyze = async () => {
    setAnalyzing(true);
    try { await onRefreshOne(state.hunter_id); }
    finally { setAnalyzing(false); }
  };

  return (
    <div className={`bg-white rounded-2xl border-2 shadow-sm transition-all ${
      hasCritical ? 'border-red-300 shadow-red-100' :
      hasHigh     ? 'border-orange-200 shadow-orange-50' :
      state.grade === 'A+' || state.grade === 'A' ? 'border-emerald-200' :
      'border-gray-200'
    }`}>
      {/* ── Card Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-start gap-4 p-4">
        <GradeBadge grade={state.grade} size="md" />

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-gray-900 text-sm leading-tight">{state.hunter_name}</span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
              state.direction === 'LONG' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'
            }`}>{state.direction}</span>
            <span className="text-[10px] px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded font-mono">{state.symbol}</span>
            {hasCritical && (
              <span className="flex items-center gap-0.5 text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-bold animate-pulse">
                <TriangleAlert size={9} /> Action Required
              </span>
            )}
          </div>
          <div className="text-[11px] text-gray-400 mt-0.5">{cfg.desc}</div>

          {/* Confidence bar */}
          <div className="flex items-center gap-2 mt-1.5">
            <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
              <div className={`h-full rounded-full transition-all ${conf.color}`} style={{ width: `${conf.pct}%` }} />
            </div>
            <span className="text-[10px] text-gray-400 whitespace-nowrap">{conf.label} · {n} trades</span>
          </div>
        </div>

        {/* Recommendation count */}
        {pendingRecs.length > 0 && (
          <div className="flex flex-col items-center gap-0.5 flex-shrink-0">
            <div className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs ${
              hasCritical ? 'bg-red-500 text-white' : hasHigh ? 'bg-orange-500 text-white' : 'bg-blue-100 text-blue-700'
            }`}>
              {pendingRecs.length}
            </div>
            <span className="text-[9px] text-gray-400">fixes</span>
          </div>
        )}
      </div>

      {/* ── Key Metrics Row ──────────────────────────────────────────────────── */}
      {n > 0 && (
        <div className="grid grid-cols-4 gap-0 border-t border-gray-100 divide-x divide-gray-100 px-0">
          <div className="p-3 text-center">
            <div className={`font-bold font-mono text-base ${wr >= 55 ? 'text-emerald-600' : wr >= 40 ? 'text-amber-500' : 'text-red-500'}`}>
              {wr.toFixed(0)}%
            </div>
            <div className="text-[10px] text-gray-400">Win Rate</div>
            {/* Win rate bar */}
            <div className="mt-1 h-1 bg-gray-100 rounded-full overflow-hidden mx-2">
              <div className={`h-full rounded-full ${wr >= 55 ? 'bg-emerald-400' : wr >= 40 ? 'bg-amber-400' : 'bg-red-400'}`}
                style={{ width: `${Math.min(wr, 100)}%` }} />
            </div>
          </div>
          <div className="p-3 text-center">
            <div className={`font-bold font-mono text-base ${pf >= 1.2 ? 'text-emerald-600' : pf >= 0.9 ? 'text-amber-500' : 'text-red-500'}`}>
              {pf.toFixed(2)}
            </div>
            <div className="text-[10px] text-gray-400">Profit Factor</div>
          </div>
          <div className="p-3 text-center">
            <div className="font-bold font-mono text-base text-emerald-600">
              {state.avg_win_pnl >= 0 ? '+' : ''}${(state.avg_win_pnl ?? 0).toFixed(2)}
            </div>
            <div className="text-[10px] text-gray-400">Avg Win</div>
          </div>
          <div className="p-3 text-center">
            <div className="font-bold font-mono text-base text-red-500">
              ${(state.avg_loss_pnl ?? 0).toFixed(2)}
            </div>
            <div className="text-[10px] text-gray-400">Avg Loss</div>
          </div>
        </div>
      )}

      {/* ── Insufficient data placeholder ────────────────────────────────────── */}
      {n === 0 && (
        <div className="px-4 pb-3 flex items-center gap-2 text-sm text-gray-400">
          <FlaskConical size={14} />
          No trades synced yet for this hunter. Execute trades, then sync.
        </div>
      )}

      {/* ── Collapse/Expand ────────────────────────────────────────────────── */}
      {n > 0 && (
        <button
          onClick={() => setExpanded(e => !e)}
          className="w-full flex items-center justify-between px-4 py-2 border-t border-gray-100 text-xs text-gray-500 hover:text-gray-700 hover:bg-gray-50 transition-colors"
        >
          <span>
            {pendingRecs.length > 0
              ? `${pendingRecs.length} recommendation${pendingRecs.length !== 1 ? 's' : ''} available`
              : 'Session details & analysis'}
          </span>
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      )}

      {/* ── Expanded section ────────────────────────────────────────────────── */}
      {expanded && n > 0 && (
        <div className="px-4 pb-4 space-y-4 border-t border-gray-50">
          {/* Hold time comparison */}
          <div className="pt-3">
            <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Hold Time Profile</div>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-emerald-50 rounded-lg p-2 text-center">
                <div className="font-bold text-sm text-emerald-700 font-mono">
                  {(state.avg_hold_mins_win ?? 0).toFixed(0)}m
                </div>
                <div className="text-[10px] text-emerald-600">Avg winning hold</div>
              </div>
              <div className="bg-red-50 rounded-lg p-2 text-center">
                <div className="font-bold text-sm text-red-600 font-mono">
                  {(state.avg_hold_mins_loss ?? 0).toFixed(0)}m
                </div>
                <div className="text-[10px] text-red-500">Avg losing hold</div>
              </div>
            </div>
          </div>

          {/* Exit reasons */}
          {Object.keys(state.exit_reason_stats ?? {}).length > 0 && (
            <div>
              <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Exit Reasons</div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(state.exit_reason_stats).map(([reason, count]) => (
                  <span key={reason} className={`text-[10px] px-2 py-0.5 rounded font-mono font-medium ${
                    reason === 'TARGET_HIT' ? 'bg-emerald-100 text-emerald-700' :
                    reason === 'STOP_HIT'   ? 'bg-red-100 text-red-600' :
                    reason === 'AI_CLOSER'  ? 'bg-violet-100 text-violet-700' :
                    'bg-gray-100 text-gray-600'
                  }`}>
                    {reason.replace('_', ' ')}: {count}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Session breakdown */}
          {Object.keys(state.session_stats ?? {}).length > 0 && (
            <div>
              <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Session Win Rates</div>
              <SessionBar sessionStats={state.session_stats} />
            </div>
          )}

          {/* Best hours */}
          {(state.best_hours ?? []).length > 0 && (
            <div>
              <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Peak UTC Hours</div>
              <div className="flex flex-wrap gap-1.5">
                {state.best_hours.map(h => (
                  <span key={h} className="text-[11px] px-2 py-0.5 bg-violet-100 text-violet-700 rounded font-mono font-semibold">
                    {String(h).padStart(2, '0')}:00
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Recommendations */}
          {pendingRecs.length > 0 && (
            <div>
              <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-2">
                AI Recommendations
              </div>
              <div className="space-y-2">
                {pendingRecs.map(rec => (
                  <RecCard key={rec.id} rec={rec} hunterId={state.hunter_id} onApplied={onApplied} />
                ))}
              </div>
            </div>
          )}

          {/* Applied recs */}
          {(state.recommendations ?? []).filter(r => r.applied).map(rec => (
            <RecCard key={rec.id} rec={rec} hunterId={state.hunter_id} onApplied={onApplied} />
          ))}

          {/* No recs */}
          {pendingRecs.length === 0 && (state.recommendations ?? []).filter(r => r.applied).length === 0 && (
            <div className="flex items-center gap-2 text-xs text-gray-400 py-1">
              <CheckCircle2 size={13} className="text-emerald-400" />
              No recommendations — keep accumulating trades for deeper analysis.
            </div>
          )}
        </div>
      )}

      {/* Analyze button */}
      <div className="px-4 py-2 border-t border-gray-100 flex items-center justify-between">
        <span className="text-[10px] text-gray-400">
          {state.last_analyzed_at
            ? `Last: ${new Date(state.last_analyzed_at).toLocaleString()}`
            : 'Never analyzed'}
        </span>
        <button
          onClick={handleAnalyze}
          disabled={analyzing}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-gray-100 hover:bg-violet-100 text-gray-600 hover:text-violet-700 transition-colors disabled:opacity-50"
        >
          {analyzing
            ? <><RefreshCw size={10} className="animate-spin" /> Analyzing…</>
            : <><BrainCircuit size={10} /> Re-analyze</>}
        </button>
      </div>
    </div>
  );
}

// ─── Fleet GPA ────────────────────────────────────────────────────────────────
function computeFleetGPA(states: HunterLearningState[]): { gpa: number; label: string; color: string } {
  const graded = states.filter(s => s.grade !== 'UNGRADED');
  if (!graded.length) return { gpa: 0, label: 'N/A', color: 'text-gray-400' };
  const gradePoints: Record<string, number> = { 'A+': 4.3, A: 4, B: 3, C: 2, D: 1, F: 0 };
  const avg = graded.reduce((s, g) => s + (gradePoints[g.grade] ?? 0), 0) / graded.length;
  const label = avg >= 4 ? 'Excellent' : avg >= 3 ? 'Good' : avg >= 2 ? 'Average' : avg >= 1 ? 'Weak' : 'Critical';
  const color = avg >= 3.5 ? 'text-emerald-600' : avg >= 2.5 ? 'text-blue-600' : avg >= 1.5 ? 'text-amber-500' : 'text-red-500';
  return { gpa: avg, label, color };
}

// ─── Empty state ──────────────────────────────────────────────────────────────
function EmptyState({ onSync }: { onSync: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center">
      <div className="w-24 h-24 rounded-full bg-violet-50 border-2 border-violet-200 flex items-center justify-center mb-6">
        <BrainCircuit className="w-10 h-10 text-violet-400" />
      </div>
      <h3 className="text-xl font-bold text-gray-800 mb-2">The AI is ready to learn</h3>
      <p className="text-gray-500 max-w-sm mb-2">
        No hunter analysis found yet. The engine needs your trade history to start learning.
      </p>
      <ol className="text-sm text-gray-500 text-left mb-6 space-y-1">
        <li className="flex items-start gap-2"><span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">1</span> Make sure you have closed trades from hunters</li>
        <li className="flex items-start gap-2"><span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">2</span> Click "Sync Trades" to ingest them into the analysis table</li>
        <li className="flex items-start gap-2"><span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">3</span> Click "Analyze All" to run the AI engine</li>
        <li className="flex items-start gap-2"><span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">4</span> Receive grades, insights, and one-click fixes</li>
      </ol>
      <button
        onClick={onSync}
        className="px-6 py-2.5 bg-violet-600 text-white rounded-xl font-semibold hover:bg-violet-700 transition-colors flex items-center gap-2"
      >
        <Database size={16} /> Sync Trades Now
      </button>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function HunterLearning() {
  const [states, setStates]         = useState<HunterLearningState[]>([]);
  const [loading, setLoading]       = useState(true);
  const [syncing, setSyncing]       = useState(false);
  const [analyzing, setAnalyzing]   = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [sortBy, setSortBy]         = useState<'grade' | 'trades' | 'winrate' | 'pf'>('grade');
  const [filterGrade, setFilterGrade] = useState<string>('ALL');
  const [showOnlyRecs, setShowOnlyRecs] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.getOverview();
      setStates(data ?? []);
    } catch (err) {
      console.error('Learning overview error:', err);
      toast.error(`Load error: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleSync = async () => {
    setSyncing(true);
    setSyncResult(null);
    try {
      const result = await api.syncTrades();
      setSyncResult(result.message);
      toast.success(`Synced ${result.synced} trades`, { description: result.message });
    } catch (err) {
      toast.error(`Sync failed: ${String(err)}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleAnalyzeAll = async () => {
    setAnalyzing(true);
    try {
      const result = await api.analyzeAll();
      toast.success(`Analysis complete`, {
        description: `${result.analyzed} hunters analyzed`,
      });
      await load();
    } catch (err) {
      toast.error(`Analysis failed: ${String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleRefreshOne = async (hunterId: string) => {
    try {
      await api.analyzeHunter(hunterId);
      await load();
      toast.success('Hunter re-analyzed');
    } catch (err) {
      toast.error(`Re-analyze failed: ${String(err)}`);
    }
  };

  // ── Sorting & filtering ──────────────────────────────────────────────────────
  const gradeOrder: Record<string, number> = { 'A+': 0, A: 1, B: 2, C: 3, D: 4, F: 5, UNGRADED: 6 };
  let displayed = [...states];

  if (filterGrade !== 'ALL') {
    displayed = displayed.filter(s => s.grade === filterGrade);
  }
  if (showOnlyRecs) {
    displayed = displayed.filter(s => (s.recommendations ?? []).some(r => !r.applied));
  }
  displayed.sort((a, b) => {
    if (sortBy === 'grade')   return (gradeOrder[a.grade] ?? 6) - (gradeOrder[b.grade] ?? 6);
    if (sortBy === 'trades')  return b.total_trades_analyzed - a.total_trades_analyzed;
    if (sortBy === 'winrate') return (b.win_rate ?? 0) - (a.win_rate ?? 0);
    if (sortBy === 'pf')      return (b.profit_factor ?? 0) - (a.profit_factor ?? 0);
    return 0;
  });

  // ── Fleet summary stats ──────────────────────────────────────────────────────
  const gradedStates   = states.filter(s => s.grade !== 'UNGRADED');
  const totalTrades    = states.reduce((s, h) => s + h.total_trades_analyzed, 0);
  const avgWinRate     = gradedStates.length
    ? gradedStates.reduce((s, h) => s + (h.win_rate ?? 0), 0) / gradedStates.length
    : 0;
  const totalRecs      = states.reduce((s, h) => s + (h.recommendations ?? []).filter(r => !r.applied).length, 0);
  const criticalCount  = states.filter(s => (s.recommendations ?? []).some(r => r.priority === 'CRITICAL' && !r.applied)).length;
  const { gpa, label: gpaLabel, color: gpaColor } = computeFleetGPA(states);
  const gradeDistrib   = ['A+', 'A', 'B', 'C', 'D', 'F', 'UNGRADED']
    .map(g => ({ grade: g, count: states.filter(s => s.grade === g).length }))
    .filter(d => d.count > 0);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex items-center gap-3 text-gray-500">
          <BrainCircuit className="w-6 h-6 animate-pulse text-violet-500" />
          <span className="text-sm font-medium">Loading learning engine…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">

      {/* ── Page Header ──────────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <div className="w-10 h-10 rounded-xl bg-violet-100 flex items-center justify-center">
              <BrainCircuit className="w-5 h-5 text-violet-600" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900">Hunter Learning Engine</h1>
              <p className="text-sm text-gray-500">
                AI analyzes every closed trade to find patterns, grade performance, and prescribe specific fixes.
              </p>
            </div>
          </div>
          {syncResult && (
            <div className="mt-2 flex items-center gap-2 text-xs text-violet-600 bg-violet-50 px-3 py-1.5 rounded-lg border border-violet-200">
              <CheckCircle2 size={12} /> {syncResult}
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={handleSync}
            disabled={syncing || analyzing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 text-sm font-semibold hover:border-violet-300 hover:text-violet-600 transition-all shadow-sm disabled:opacity-50"
          >
            {syncing
              ? <><RefreshCw size={14} className="animate-spin" /> Syncing…</>
              : <><Database size={14} /> Sync Trades</>}
          </button>
          <button
            onClick={handleAnalyzeAll}
            disabled={syncing || analyzing}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 transition-all shadow-sm disabled:opacity-50"
          >
            {analyzing
              ? <><RefreshCw size={14} className="animate-spin" /> Analyzing…</>
              : <><BrainCircuit size={14} /> Analyze All Hunters</>}
          </button>
        </div>
      </div>

      {/* ── Fleet Overview ────────────────────────────────────────────────────── */}
      {states.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {/* Fleet GPA */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col items-center gap-1 shadow-sm">
            <Award className="w-5 h-5 text-violet-500" />
            <div className={`text-2xl font-black ${gpaColor}`}>{gpa.toFixed(1)}</div>
            <div className="text-[10px] text-gray-500 text-center">Fleet GPA · {gpaLabel}</div>
          </div>
          {/* Avg Win Rate */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col items-center gap-1 shadow-sm">
            <TrendingUp className="w-5 h-5 text-emerald-500" />
            <div className={`text-2xl font-black font-mono ${avgWinRate >= 55 ? 'text-emerald-600' : avgWinRate >= 40 ? 'text-amber-500' : 'text-red-500'}`}>
              {avgWinRate.toFixed(0)}%
            </div>
            <div className="text-[10px] text-gray-500 text-center">Fleet Win Rate</div>
          </div>
          {/* Total trades */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col items-center gap-1 shadow-sm">
            <Layers className="w-5 h-5 text-blue-500" />
            <div className="text-2xl font-black font-mono text-gray-900">{totalTrades.toLocaleString()}</div>
            <div className="text-[10px] text-gray-500 text-center">Trades Analyzed</div>
          </div>
          {/* Recommendations */}
          <div className={`rounded-xl border p-4 flex flex-col items-center gap-1 shadow-sm ${
            criticalCount > 0 ? 'bg-red-50 border-red-200' : totalRecs > 0 ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'
          }`}>
            <Sparkles className={`w-5 h-5 ${criticalCount > 0 ? 'text-red-500' : 'text-amber-500'}`} />
            <div className={`text-2xl font-black font-mono ${criticalCount > 0 ? 'text-red-600' : 'text-amber-600'}`}>
              {totalRecs}
            </div>
            <div className="text-[10px] text-gray-500 text-center">
              {criticalCount > 0 ? `${criticalCount} Critical!` : 'Pending Fixes'}
            </div>
          </div>
          {/* Grade distribution */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
            <div className="text-[10px] text-gray-400 mb-2 font-semibold">Grade Distribution</div>
            <div className="flex items-end gap-1 h-8">
              {gradeDistrib.map(({ grade, count }) => {
                const cfg = GRADE_CONFIG[grade] ?? GRADE_CONFIG['UNGRADED'];
                const pct = (count / states.length) * 100;
                return (
                  <div key={grade} className="flex flex-col items-center gap-0.5 flex-1">
                    <div
                      className={`w-full rounded-sm ${cfg.bg} opacity-80`}
                      style={{ height: `${Math.max(pct * 0.32, 4)}px` }}
                      title={`${grade}: ${count}`}
                    />
                    <span className="text-[8px] text-gray-400">{grade}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Controls ─────────────────────────────────────────────────────────── */}
      {states.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2 shadow-sm">
            <span className="text-xs text-gray-500 font-medium">Sort:</span>
            {(['grade', 'trades', 'winrate', 'pf'] as const).map(s => (
              <button
                key={s}
                onClick={() => setSortBy(s)}
                className={`px-2 py-0.5 rounded text-xs font-semibold transition-colors ${
                  sortBy === s ? 'bg-violet-600 text-white' : 'text-gray-500 hover:text-violet-600'
                }`}
              >
                {s === 'grade' ? 'Grade' : s === 'trades' ? 'Trades' : s === 'winrate' ? 'Win Rate' : 'Prof. Factor'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2 shadow-sm">
            <span className="text-xs text-gray-500 font-medium">Grade:</span>
            {(['ALL', 'A+', 'A', 'B', 'C', 'D', 'F', 'UNGRADED'] as const).map(g => (
              <button
                key={g}
                onClick={() => setFilterGrade(g)}
                className={`px-2 py-0.5 rounded text-xs font-semibold transition-colors ${
                  filterGrade === g ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                {g}
              </button>
            ))}
          </div>

          <button
            onClick={() => setShowOnlyRecs(v => !v)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border shadow-sm transition-colors ${
              showOnlyRecs ? 'bg-amber-500 text-white border-amber-400' : 'bg-white text-gray-600 border-gray-200 hover:border-amber-300'
            }`}
          >
            <Sparkles size={12} />
            {showOnlyRecs ? 'Showing with recs' : 'Has Recommendations'}
          </button>

          <span className="text-xs text-gray-400 ml-auto">{displayed.length} hunter{displayed.length !== 1 ? 's' : ''} shown</span>
        </div>
      )}

      {/* ── Hunter Cards Grid ─────────────────────────────────────────────────── */}
      {states.length === 0 ? (
        <EmptyState onSync={async () => { await handleSync(); await handleAnalyzeAll(); }} />
      ) : displayed.length === 0 ? (
        <div className="text-center py-12 text-gray-400">
          <FlaskConical className="w-8 h-8 mx-auto mb-2 opacity-40" />
          <p className="text-sm">No hunters match the current filters.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {displayed.map(state => (
            <HunterCard
              key={state.hunter_id}
              state={state}
              onRefreshOne={handleRefreshOne}
              onApplied={load}
            />
          ))}
        </div>
      )}

      {/* ── How It Works ─────────────────────────────────────────────────────── */}
      <div className="bg-gradient-to-br from-violet-50 to-blue-50 rounded-2xl border border-violet-200 p-5">
        <div className="flex items-center gap-2 mb-3">
          <FlaskConical className="w-4 h-4 text-violet-600" />
          <span className="font-bold text-violet-800 text-sm">How the Learning Engine Works</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[
            { step: '1', title: 'Sync Trades', desc: 'Ingests all closed hunter trades into a dedicated analysis table with enriched metadata (session, hour, hold time, ticks P&L).', icon: Database },
            { step: '2', title: 'Statistical Analysis', desc: 'For each hunter, computes win rate, profit factor, session/hour breakdown, hold time profiles, and exit reason distributions.', icon: BarChart3 },
            { step: '3', title: 'Pattern Detection', desc: 'Identifies where performance is best (session, time of day, R:R patterns) and where it degrades. Minimum 5 trades to grade; 20+ for high confidence.', icon: Activity },
            { step: '4', title: 'Prescribe Fixes', desc: 'Generates specific, quantified recommendations (not vague advice). Apply directly from the UI — hunter settings update instantly in KV.', icon: Zap },
          ].map(({ step, title, desc, icon: Icon }) => (
            <div key={step} className="flex gap-2.5">
              <div className="w-6 h-6 rounded-full bg-violet-600 text-white text-xs font-black flex items-center justify-center flex-shrink-0 mt-0.5">
                {step}
              </div>
              <div>
                <div className="font-semibold text-violet-900 text-xs flex items-center gap-1.5 mb-1">
                  <Icon size={11} /> {title}
                </div>
                <p className="text-[11px] text-violet-700/80 leading-relaxed">{desc}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-3 pt-3 border-t border-violet-200 text-[11px] text-violet-600">
          <strong>Scalp target:</strong> $10–50/trade hunters are optimized for high win rate + tight targets.
          &nbsp;|&nbsp;
          <strong>Mid target:</strong> $50–200/trade hunters are optimized for R:R and profit factor.
          The engine automatically adapts recommendations to the hunter's tick-size and strategy class.
        </div>
      </div>
    </div>
  );
}
