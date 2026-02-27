/**
 * AI TradeMaster — The Autonomous AI Trading Command Center
 *
 * Two AI traders that compete head-to-head with the Hunter strategies:
 *   DayTrader  — Fast EMA 9/12/20 stack, in-and-out within an hour
 *   SwingTrader — Full EMA 9/20/50/200 geometry, holds 1-2 days
 *
 * Uses the 5-Factor "Hawking Score" composite analysis engine to make
 * entry/exit decisions without hard-coded pattern matching.
 *
 * Three tabs:
 *   1. Command Center — Live Hawking scores, factor gauges, entry signals
 *   2. Configuration  — Per-symbol AI Trader config cards
 *   3. Scoreboard     — Head-to-head AI Trader vs Hunters comparison
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Brain, Zap, Settings2, Trophy, TrendingUp, TrendingDown, Minus,
  Power, PowerOff, Plus, Trash2, ChevronDown, ChevronUp,
  BarChart3, Activity, Target, Shield, Clock, DollarSign,
  RefreshCw, XCircle, Swords, Copy, Eye, FlaskConical, Lock,
  Gauge, Layers, Thermometer, ArrowUpDown, Flame
} from 'lucide-react';
import { useMarketData } from '../context/MarketDataContext';
import { INSTRUMENTS } from '../data/instruments';
import { computeHawkingScore, hawkingGrade } from '../lib/hawkingEngine';
import type { AITraderConfig, HawkingScore, HawkingFactorScore, AITraderMode } from '../types/futures';
import * as api from '../lib/api';
import {
  getShadowLedger,
  computeShadowStats,
  DEFAULT_SHADOW_CONFIG,
  type ShadowLedgerEntry,
  type ShadowStats,
} from '../lib/shadowTrader';

// ─── Constants ────────────────────────────────────────────────────────────────
const ALL_SYMBOLS = Object.keys(INSTRUMENTS);
const TABS = ['command-center', 'configuration', 'scoreboard', 'shadow-lab'] as const;
type Tab = typeof TABS[number];

const DEFAULT_CONFIG: AITraderConfig = {
  symbol: '', enabled: false, mode: 'DAY_TRADER',
  positionSizePct: 0.1, target1Pct: 0.20, target2Pct: 0.22,
  stopPct: 0.22, trailPct: 0.10, maxTrades: 2, cooldownMins: 60,
  tradingHours: '24/7', account: 'PAPER_INTERNAL',
  minHawkingScore: 55, scorePersistence: 2,
};

// ─── Main Component ──────────────────────────────────────────────────────────

export default function AITradeMaster() {
  const {
    indicators, indicatorsByTf, quotes,
    liveHawkingScores, aiTraderConfigs: contextConfigs, reloadAITraderConfigs,
  } = useMarketData();
  const [activeTab, setActiveTab] = useState<Tab>('command-center');
  const [configs, setConfigs] = useState<Record<string, AITraderConfig>>({});
  const [loading, setLoading] = useState(true);
  const [scoreboard, setScoreboard] = useState<any>(null);
  const [scoreboardLoading, setScoreboardLoading] = useState(false);

  // Load configs from server
  useEffect(() => {
    (async () => {
      try {
        const data = await api.getAITraderConfigs();
        setConfigs(data);
      } catch (err) { console.error('Failed to load AI Trader configs:', err); }
      finally { setLoading(false); }
    })();
  }, []);

  // Compute live Hawking scores for ALL configs (enabled or not — CC shows everything)
  const liveScores = useMemo(() => {
    const scores: Record<string, { day?: HawkingScore; swing?: HawkingScore; night?: HawkingScore }> = {};
    for (const [key, cfg] of Object.entries(configs)) {
      const sym = cfg.symbol;
      const ind1m = indicators[sym];
      const ind5m = indicatorsByTf[sym]?.['5m'];
      const ind15m = indicatorsByTf[sym]?.['15m'];
      if (!ind1m) continue;

      const prev = scores[sym] ?? {};
      if (cfg.mode === 'NIGHT_TRADER') {
        prev.night = computeHawkingScore(sym, 'NIGHT_TRADER', ind1m, ind5m, ind15m, cfg.minHawkingScore);
      } else if (cfg.mode === 'SWING_TRADER') {
        prev.swing = computeHawkingScore(sym, 'SWING_TRADER', ind1m, ind5m, ind15m, cfg.minHawkingScore);
      } else {
        prev.day = computeHawkingScore(sym, 'DAY_TRADER', ind1m, ind5m, ind15m, cfg.minHawkingScore);
      }
      scores[sym] = prev;
    }
    // Also compute scores for non-configured symbols (preview)
    for (const sym of ALL_SYMBOLS) {
      const ind1m = indicators[sym];
      const ind5m = indicatorsByTf[sym]?.['5m'];
      const ind15m = indicatorsByTf[sym]?.['15m'];
      if (!ind1m) continue;
      const prev = scores[sym] ?? {};
      // Fill in any missing mode scores as previews
      if (!prev.day) prev.day = computeHawkingScore(sym, 'DAY_TRADER', ind1m, ind5m, ind15m);
      if (!prev.night) prev.night = computeHawkingScore(sym, 'NIGHT_TRADER', ind1m, ind5m, ind15m);
      scores[sym] = prev;
    }
    return scores;
  }, [indicators, indicatorsByTf, configs]);

  // Save config
  const saveConfig = useCallback(async (symbol: string, updates: Partial<AITraderConfig>) => {
    try {
      const result = await api.updateAITraderConfig(symbol, updates);
      setConfigs(prev => ({ ...prev, [symbol]: result }));
      // Immediately sync executor configs so changes take effect on next tick
      reloadAITraderConfigs();
    } catch (err) { console.error('Failed to save config:', err); }
  }, [reloadAITraderConfigs]);

  // Remove config
  const removeConfig = useCallback(async (symbol: string) => {
    try {
      await api.deleteAITraderConfig(symbol);
      setConfigs(prev => { const next = { ...prev }; delete next[symbol]; return next; });
      reloadAITraderConfigs();
    } catch (err) { console.error('Failed to remove config:', err); }
  }, [reloadAITraderConfigs]);

  // Load scoreboard
  const loadScoreboard = useCallback(async () => {
    setScoreboardLoading(true);
    try {
      const data = await api.getAITraderScoreboard();
      setScoreboard(data);
    } catch (err) { console.error('Failed to load scoreboard:', err); }
    finally { setScoreboardLoading(false); }
  }, []);

  useEffect(() => {
    if (activeTab === 'scoreboard') loadScoreboard();
  }, [activeTab, loadScoreboard]);

  const enabledCount = Object.values(configs).filter(c => c.enabled).length;

  return (
    <div className="h-full flex flex-col bg-[#0a0a0f] text-white overflow-hidden">
      {/* Header */}
      <div className="flex-shrink-0 border-b border-gray-800 bg-gradient-to-r from-[#0a0a0f] via-[#12121f] to-[#0a0a0f]">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-600 to-fuchsia-600 flex items-center justify-center shadow-lg shadow-violet-900/40">
              <Brain className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">
                AI TradeMaster
                <span className="ml-2 text-xs font-medium text-violet-400 bg-violet-500/10 px-2 py-0.5 rounded-full">
                  Hawking Engine v1.1
                </span>
              </h1>
              <p className="text-xs text-gray-500">
                5-Factor Composite Analysis • {enabledCount} symbol{enabledCount !== 1 ? 's' : ''} active
              </p>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex items-center gap-1 bg-gray-900/50 rounded-lg p-0.5">
            {([
              { id: 'command-center' as Tab, label: 'Command Center', icon: Activity },
              { id: 'configuration' as Tab, label: 'Configuration', icon: Settings2 },
              { id: 'scoreboard' as Tab, label: 'Scoreboard', icon: Trophy },
              { id: 'shadow-lab' as Tab, label: 'Shadow Lab', icon: FlaskConical },
            ]).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  activeTab === id
                    ? 'bg-violet-600 text-white shadow-lg'
                    : 'text-gray-400 hover:text-white hover:bg-gray-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center h-64">
            <RefreshCw className="w-6 h-6 text-violet-500 animate-spin" />
            <span className="ml-2 text-gray-400">Loading AI TradeMaster...</span>
          </div>
        ) : activeTab === 'command-center' ? (
          <CommandCenter liveScores={liveScores} executorScores={liveHawkingScores} configs={configs} quotes={quotes} indicators={indicators} saveConfig={saveConfig} />
        ) : activeTab === 'configuration' ? (
          <Configuration configs={configs} saveConfig={saveConfig} removeConfig={removeConfig} />
        ) : activeTab === 'shadow-lab' ? (
          <ShadowLab />
        ) : (
          <Scoreboard data={scoreboard} loading={scoreboardLoading} onRefresh={loadScoreboard} />
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Tab 1: Command Center ────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════

function CommandCenter({ liveScores, executorScores, configs, quotes, indicators, saveConfig }: {
  liveScores: Record<string, { day?: HawkingScore; swing?: HawkingScore; night?: HawkingScore }>;
  executorScores: Record<string, HawkingScore>;
  configs: Record<string, AITraderConfig>;
  quotes: Record<string, any>;
  indicators: Record<string, any>;
  saveConfig: (s: string, u: Partial<AITraderConfig>) => Promise<void>;
}) {
  const [showExpanded, setShowExpanded] = useState(false);

  // Build scores array for all symbols
  const allScoreEntries = useMemo(() => {
    const entries: { key: string; sym: string; score: HawkingScore | undefined; cfg: AITraderConfig | undefined; quote: any }[] = [];

    // 1. One entry per config (supports BTC-USD day + BTC-USD night as separate cards)
    for (const [key, cfg] of Object.entries(configs)) {
      const sym = cfg.symbol;
      const scores = liveScores[sym];
      const score = cfg.mode === 'NIGHT_TRADER' ? scores?.night
                  : cfg.mode === 'SWING_TRADER' ? scores?.swing
                  : (scores?.day ?? scores?.swing);
      entries.push({ key, sym, score, cfg, quote: quotes[sym] });
    }

    // 2. Preview cards for symbols with NO config at all
    const configuredSymbols = new Set(Object.values(configs).map(c => c.symbol));
    for (const sym of ALL_SYMBOLS) {
      if (configuredSymbols.has(sym)) continue;
      const scores = liveScores[sym];
      entries.push({ key: sym, sym, score: scores?.day, cfg: undefined, quote: quotes[sym] });
    }

    return entries.filter(e => !!e.score);
  }, [liveScores, configs, quotes]);

  return (
    <div className="p-4 space-y-4">
      {/* Live Score Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {allScoreEntries.map(({ key, sym, score, cfg, quote }) => {
          if (!score) return null;
          const inst = INSTRUMENTS[sym];
          const isEnabled = cfg?.enabled;
          const grade = hawkingGrade(score.conviction);

          return (
            <div
              key={key}
              className={`rounded-xl border transition-all cursor-pointer ${
                isEnabled
                  ? score.entrySignal
                    ? 'border-green-500/50 bg-gradient-to-br from-green-950/30 to-gray-900/80 shadow-lg shadow-green-900/20'
                    : cfg?.mode === 'NIGHT_TRADER'
                      ? 'border-indigo-500/30 bg-gradient-to-br from-indigo-950/20 to-gray-900/80'
                      : 'border-violet-500/30 bg-gradient-to-br from-violet-950/20 to-gray-900/80'
                  : cfg
                    ? cfg.mode === 'NIGHT_TRADER'
                      ? 'border-indigo-500/20 bg-gradient-to-br from-indigo-950/10 to-gray-900/60'
                      : 'border-gray-700 bg-gray-900/60'
                    : 'border-gray-800 bg-gray-900/50 opacity-60'
              }`}
              onClick={() => setShowExpanded(prev => !prev)}
            >
              {/* Card Header */}
              <div className="px-3 py-2.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-lg">{inst.emoji}</span>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-sm">{sym.replace('-USD', '')}</span>
                      {cfg && (
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                          cfg.mode === 'NIGHT_TRADER' ? 'bg-indigo-500/20 text-indigo-300' :
                          cfg.mode === 'SWING_TRADER' ? 'bg-blue-500/20 text-blue-300' :
                          'bg-amber-500/20 text-amber-300'
                        }`}>
                          {cfg.mode === 'NIGHT_TRADER' ? 'NIGHT' : cfg.mode === 'SWING_TRADER' ? 'SWING' : 'DAY'}
                        </span>
                      )}
                      {cfg && !isEnabled && (
                        <span className="px-1 py-0.5 rounded text-[8px] font-medium bg-gray-700/50 text-gray-500">OFF</span>
                      )}
                    </div>
                    <span className="text-[10px] text-gray-500">
                      ${quote?.last?.toLocaleString(undefined, { minimumFractionDigits: 2 }) ?? '—'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {/* Hawking Score Badge */}
                  <div className="text-right">
                    <div className={`text-xl font-black tabular-nums ${
                      score.composite > 0 ? 'text-green-400' : score.composite < 0 ? 'text-red-400' : 'text-gray-400'
                    }`}>
                      {score.composite > 0 ? '+' : ''}{score.composite}
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-bold px-1.5 rounded" style={{ color: grade.color, backgroundColor: grade.color + '20' }}>
                        {grade.grade}
                      </span>
                      <span className="text-[9px] text-gray-500">{score.factorConsensus}/{score.factors.filter(f => f.dataAvailable !== false).length || 5}</span>
                    </div>
                  </div>

                  {/* Direction Arrow */}
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                    score.direction === 'LONG' ? 'bg-green-500/20' :
                    score.direction === 'SHORT' ? 'bg-red-500/20' : 'bg-gray-700/30'
                  }`}>
                    {score.direction === 'LONG' ? <TrendingUp className="w-4 h-4 text-green-400" /> :
                     score.direction === 'SHORT' ? <TrendingDown className="w-4 h-4 text-red-400" /> :
                     <Minus className="w-4 h-4 text-gray-500" />}
                  </div>
                </div>
              </div>

              {/* Entry Signal Banner */}
              {score.entrySignal && isEnabled && (
                <div className="mx-3 mb-2 px-2 py-1.5 rounded-lg bg-green-500/15 border border-green-500/30 flex items-center gap-2">
                  <Zap className="w-3.5 h-3.5 text-green-400 animate-pulse" />
                  <span className="text-[10px] font-bold text-green-300 uppercase tracking-wider">
                    {score.direction} Signal Active • Persistence {score.persistenceCount}/2
                  </span>
                </div>
              )}

              {/* Executor Live Status */}
              {isEnabled && executorScores[sym] && !score.entrySignal && executorScores[sym].persistenceCount > 0 && (
                <div className="mx-3 mb-2 px-2 py-1.5 rounded-lg bg-violet-500/10 border border-violet-500/20 flex items-center gap-2">
                  <Activity className="w-3.5 h-3.5 text-violet-400" />
                  <span className="text-[10px] font-medium text-violet-300">
                    Executor tracking: {executorScores[sym].direction} persistence {executorScores[sym].persistenceCount}/2
                  </span>
                </div>
              )}

              {/* Factor Mini-Bars */}
              <div className="px-3 pb-2.5">
                <div className="flex items-center gap-1">
                  {score.factors.map((f, i) => {
                    const pct = Math.abs(f.rawScore);
                    const isPos = f.rawScore >= 0;
                    return (
                      <div key={i} className="flex-1" title={`${f.name}: ${f.rawScore > 0 ? '+' : ''}${f.rawScore}`}>
                        <div className="h-1.5 rounded-full bg-gray-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              isPos ? 'bg-green-500' : 'bg-red-500'
                            }`}
                            style={{ width: `${Math.max(5, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between mt-0.5">
                  {['T', 'M', 'V', 'Vol', 'S'].map((label, i) => (
                    <span key={i} className="text-[8px] text-gray-600 flex-1 text-center">{label}</span>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Expanded All-Symbols Side-by-Side Panel ─────────────────────────── */}
      {showExpanded && (
        <div className="rounded-xl border border-violet-500/30 bg-gradient-to-br from-[#0d0d1a] to-[#0a0a0f] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-800 bg-violet-500/5">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-violet-400" />
              <span className="text-sm font-bold text-gray-200">All Symbols — 5-Factor Breakdown</span>
              <span className="text-[10px] text-gray-500">Side-by-side comparison</span>
            </div>
            <button
              onClick={() => setShowExpanded(false)}
              className="text-gray-500 hover:text-white text-xs px-2 py-1 rounded hover:bg-gray-800 transition-colors"
            >
              <XCircle className="w-4 h-4" />
            </button>
          </div>

          {/* Factor names header row */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead>
                <tr className="border-b border-gray-800">
                  <th className="text-left text-[10px] text-gray-500 font-medium px-3 py-2 w-32 sticky left-0 bg-[#0d0d1a] z-10">Symbol</th>
                  <th className="text-center text-[10px] text-gray-500 font-medium px-2 py-2 w-16">Score</th>
                  <th className="text-center text-[10px] text-gray-500 font-medium px-2 py-2 w-14">Dir</th>
                  <th className="text-center text-[10px] text-violet-400 font-medium px-2 py-2">
                    <div className="flex flex-col items-center">
                      <span>Trend</span>
                      <span className="text-[8px] text-gray-600">35%</span>
                    </div>
                  </th>
                  <th className="text-center text-[10px] text-violet-400 font-medium px-2 py-2">
                    <div className="flex flex-col items-center">
                      <span>Momentum</span>
                      <span className="text-[8px] text-gray-600">25%</span>
                    </div>
                  </th>
                  <th className="text-center text-[10px] text-violet-400 font-medium px-2 py-2">
                    <div className="flex flex-col items-center">
                      <span>Volatility</span>
                      <span className="text-[8px] text-gray-600">15%</span>
                    </div>
                  </th>
                  <th className="text-center text-[10px] text-violet-400 font-medium px-2 py-2">
                    <div className="flex flex-col items-center">
                      <span>Volume</span>
                      <span className="text-[8px] text-gray-600">10%</span>
                    </div>
                  </th>
                  <th className="text-center text-[10px] text-violet-400 font-medium px-2 py-2">
                    <div className="flex flex-col items-center">
                      <span>Structure</span>
                      <span className="text-[8px] text-gray-600">15%</span>
                    </div>
                  </th>
                  <th className="text-center text-[10px] text-gray-500 font-medium px-2 py-2 w-14">Con</th>
                  <th className="text-center text-[10px] text-gray-500 font-medium px-2 py-2 w-14">Pers</th>
                  <th className="text-center text-[10px] text-gray-500 font-medium px-2 py-2 w-16">Status</th>
                </tr>
              </thead>
              {allScoreEntries.map(({ key, sym, score, cfg }) => {
                if (!score) return null;
                const inst = INSTRUMENTS[sym];
                const isEnabled = cfg?.enabled;

                return (
                  <tbody key={key}>
                    <tr className={`border-b border-gray-800/50 transition-colors ${
                      score.entrySignal && isEnabled ? 'bg-green-950/20' :
                      isEnabled ? 'bg-violet-950/10' :
                      cfg ? (cfg.mode === 'NIGHT_TRADER' ? 'bg-indigo-950/5' : '') :
                      'opacity-60'
                    } hover:bg-gray-800/30`}>
                      {/* Symbol */}
                      <td className="px-3 py-2 sticky left-0 bg-inherit z-10">
                        <div className="flex items-center gap-2">
                          <span className="text-sm">{inst.emoji}</span>
                          <div>
                            <span className="font-bold text-xs text-white">{sym.replace('-USD', '')}</span>
                            {cfg && (
                              <span className={`ml-1.5 text-[8px] font-bold px-1 py-0.5 rounded ${
                                cfg.mode === 'NIGHT_TRADER' ? 'bg-indigo-500/20 text-indigo-300' :
                                cfg.mode === 'SWING_TRADER' ? 'bg-blue-500/20 text-blue-300' :
                                'bg-amber-500/20 text-amber-300'
                              }`}>
                                {cfg.mode === 'NIGHT_TRADER' ? 'NT' : cfg.mode === 'SWING_TRADER' ? 'SW' : 'DT'}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Composite Score */}
                      <td className="px-2 py-2 text-center">
                        <span className={`text-sm font-black tabular-nums ${
                          score.composite > 0 ? 'text-green-400' : score.composite < 0 ? 'text-red-400' : 'text-gray-400'
                        }`}>
                          {score.composite > 0 ? '+' : ''}{score.composite}
                        </span>
                      </td>

                      {/* Direction */}
                      <td className="px-2 py-2 text-center">
                        <span className={`inline-flex items-center justify-center w-6 h-6 rounded ${
                          score.direction === 'LONG' ? 'bg-green-500/20' :
                          score.direction === 'SHORT' ? 'bg-red-500/20' : 'bg-gray-700/30'
                        }`}>
                          {score.direction === 'LONG' ? <TrendingUp className="w-3 h-3 text-green-400" /> :
                           score.direction === 'SHORT' ? <TrendingDown className="w-3 h-3 text-red-400" /> :
                           <Minus className="w-3 h-3 text-gray-500" />}
                        </span>
                      </td>

                      {/* Factor Scores — each gets its own column */}
                      {score.factors.map((f, fi) => (
                        <td key={fi} className="px-2 py-2 text-center">
                          <FactorCell factor={f} />
                        </td>
                      ))}

                      {/* Consensus */}
                      <td className="px-2 py-2 text-center">
                        <span className={`text-xs font-bold tabular-nums ${
                          score.factorConsensus >= 3 ? 'text-green-400' : 'text-gray-500'
                        }`}>{score.factorConsensus}/{score.factors.filter(f => f.dataAvailable !== false).length || 5}</span>
                      </td>

                      {/* Persistence */}
                      <td className="px-2 py-2 text-center">
                        <span className={`text-xs font-bold tabular-nums ${
                          score.persistenceCount >= 2 ? 'text-green-400' : score.persistenceCount >= 1 ? 'text-amber-400' : 'text-gray-500'
                        }`}>{score.persistenceCount}</span>
                      </td>

                      {/* Status */}
                      <td className="px-2 py-2 text-center">
                        {score.entrySignal && isEnabled ? (
                          <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-green-300 bg-green-500/15 px-1.5 py-0.5 rounded-full">
                            <Zap className="w-2.5 h-2.5" /> FIRE
                          </span>
                        ) : isEnabled ? (
                          <span className="text-[9px] font-medium text-violet-300 bg-violet-500/10 px-1.5 py-0.5 rounded-full">ON</span>
                        ) : (
                          <span className="text-[9px] text-gray-600 px-1.5 py-0.5">OFF</span>
                        )}
                      </td>
                    </tr>

                    {/* Factor details row */}
                    <tr className={`border-b border-gray-800/30 ${
                      isEnabled ? '' : 'opacity-40'
                    }`}>
                      <td className="px-3 py-1 sticky left-0 bg-[#0d0d1a] z-10">
                        <span className="text-[8px] text-gray-600 font-medium uppercase tracking-wider">Details</span>
                      </td>
                      <td colSpan={2}></td>
                      {score.factors.map((f, fi) => (
                        <td key={fi} className="px-2 py-1 text-center">
                          <p className="text-[8px] text-gray-500 leading-tight max-w-[140px] mx-auto truncate" title={f.details}>
                            {f.details || '—'}
                          </p>
                        </td>
                      ))}
                      <td colSpan={3}></td>
                    </tr>
                  </tbody>
                );
              })}
            </table>
          </div>

          {/* Quick-enable buttons for disabled symbols */}
          {allScoreEntries.some(e => !e.cfg?.enabled) && (
            <div className="px-4 py-2 border-t border-gray-800 flex items-center gap-2 flex-wrap">
              <span className="text-[10px] text-gray-500">Quick enable:</span>
              {allScoreEntries.filter(e => !e.cfg?.enabled && e.cfg).map(({ key, sym, cfg }) => (
                <button
                  key={key}
                  onClick={() => saveConfig(key, { enabled: true })}
                  className="px-2 py-0.5 text-[10px] rounded bg-gray-800 hover:bg-violet-600 text-gray-400 hover:text-white transition-colors"
                >
                  {INSTRUMENTS[sym]?.emoji} {sym.replace('-USD', '')}
                  {cfg?.mode === 'NIGHT_TRADER' && <span className="ml-1 text-indigo-300">NT</span>}
                  {cfg?.mode === 'SWING_TRADER' && <span className="ml-1 text-blue-300">SW</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Legend */}
      <div className="flex items-center gap-4 text-[10px] text-gray-600 px-1">
        <span>T = Trend</span>
        <span>M = Momentum</span>
        <span>V = Volatility</span>
        <span>Vol = Volume</span>
        <span>S = Structure</span>
        <span className="ml-auto">Click any card to expand all symbols • Score range: -100 to +100 • Entry: +/- 55 • Consensus: 3/5</span>
      </div>
    </div>
  );
}

/** Compact factor score cell for the expanded table view */
function FactorCell({ factor }: { factor: HawkingFactorScore }) {
  const pct = Math.abs(factor.rawScore);
  const isPos = factor.rawScore >= 0;
  const noData = factor.dataAvailable === false;

  return (
    <div className={`flex flex-col items-center gap-0.5 ${noData ? 'opacity-40' : ''}`}>
      <span className={`text-xs font-bold tabular-nums ${
        noData ? 'text-gray-500' : isPos ? 'text-green-400' : 'text-red-400'
      }`}>
        {noData ? '—' : `${factor.rawScore > 0 ? '+' : ''}${factor.rawScore}`}
      </span>
      <div className="w-full max-w-[60px] h-1.5 rounded-full bg-gray-800 overflow-hidden">
        <div
          className={`h-full rounded-full ${noData ? 'bg-gray-600' : isPos ? 'bg-green-500/70' : 'bg-red-500/70'}`}
          style={{ width: noData ? '0%' : `${Math.max(5, pct)}%` }}
        />
      </div>
      {noData && <span className="text-[8px] text-gray-600">no data</span>}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Tab 2: Configuration ────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════

function Configuration({ configs, saveConfig, removeConfig }: {
  configs: Record<string, AITraderConfig>;
  saveConfig: (s: string, u: Partial<AITraderConfig>) => Promise<void>;
  removeConfig: (s: string) => Promise<void>;
}) {
  const configKeys = Object.keys(configs);
  const [addMode, setAddMode] = useState<AITraderMode>('DAY_TRADER');

  // Determine which symbol+mode combos are already configured
  const configuredCombos = new Set(configKeys.map(k => {
    const cfg = configs[k];
    return `${cfg.symbol}__${cfg.mode}`;
  }));

  // Symbols available to add (for the selected mode)
  const availableForMode = ALL_SYMBOLS.filter(sym => !configuredCombos.has(`${sym}__${addMode}`));

  // Check if any night configs exist
  const hasAnyNight = configKeys.some(k => configs[k].mode === 'NIGHT_TRADER');

  const addConfig = useCallback(async (sym: string, mode: AITraderMode) => {
    const { DEFAULT_AI_TRADER_CONFIGS, DEFAULT_NIGHT_TRADER_CONFIGS } = await import('../types/futures');
    const key = mode === 'DAY_TRADER' ? sym : `${sym}__${mode}`;
    const defaults = mode === 'NIGHT_TRADER'
      ? (DEFAULT_NIGHT_TRADER_CONFIGS[sym] ?? DEFAULT_AI_TRADER_CONFIGS[sym] ?? {})
      : (DEFAULT_AI_TRADER_CONFIGS[sym] ?? {});
    const nightOverrides = mode === 'NIGHT_TRADER'
      ? { mode: 'NIGHT_TRADER' as AITraderMode, minHawkingScore: 60, scorePersistence: 3, tradingHours: '24/7' }
      : { mode };
    await saveConfig(key, { ...DEFAULT_CONFIG, ...defaults, ...nightOverrides, symbol: sym, enabled: false });
  }, [saveConfig]);

  const addAllNightConfigs = useCallback(async () => {
    const { DEFAULT_AI_TRADER_CONFIGS, DEFAULT_NIGHT_TRADER_CONFIGS } = await import('../types/futures');
    for (const sym of ALL_SYMBOLS) {
      const key = `${sym}__NIGHT_TRADER`;
      if (configs[key]) continue; // skip if already exists
      const defaults = DEFAULT_NIGHT_TRADER_CONFIGS[sym] ?? DEFAULT_AI_TRADER_CONFIGS[sym] ?? {};
      await saveConfig(key, {
        ...DEFAULT_CONFIG, ...defaults,
        symbol: sym, mode: 'NIGHT_TRADER',
        minHawkingScore: 60, scorePersistence: 3,
        tradingHours: '24/7', enabled: false,
      });
    }
  }, [saveConfig, configs]);

  return (
    <div className="p-4 space-y-4">
      {/* Header + Add Controls */}
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-sm font-bold text-gray-300">Per-Symbol Configuration</h2>
        <div className="ml-auto flex items-center gap-2">
          {/* Mode selector for new symbol */}
          <div className="flex gap-0.5 bg-gray-900 rounded-lg p-0.5">
            {(['DAY_TRADER', 'NIGHT_TRADER', 'SWING_TRADER'] as AITraderMode[]).map(m => (
              <button
                key={m}
                onClick={() => setAddMode(m)}
                className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${
                  addMode === m
                    ? m === 'NIGHT_TRADER' ? 'bg-indigo-600 text-white'
                    : m === 'SWING_TRADER' ? 'bg-blue-600 text-white'
                    : 'bg-amber-600 text-white'
                    : 'text-gray-500 hover:text-gray-300'
                }`}
              >
                {m === 'DAY_TRADER' ? 'Day' : m === 'NIGHT_TRADER' ? 'Night' : 'Swing'}
              </button>
            ))}
          </div>

          {/* Symbol dropdown */}
          {availableForMode.length > 0 && (
            <select
              value=""
              onChange={(e) => { if (e.target.value) addConfig(e.target.value, addMode); }}
              className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1 text-xs text-white"
            >
              <option value="">+ Add {addMode === 'NIGHT_TRADER' ? 'Night' : addMode === 'SWING_TRADER' ? 'Swing' : 'Day'} Symbol...</option>
              {availableForMode.map(s => (
                <option key={s} value={s}>{INSTRUMENTS[s]?.emoji} {s}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Bulk Action Buttons */}
      <div className="flex items-center gap-2 flex-wrap">
        {configKeys.length === 0 && (
          <button
            onClick={async () => {
              const { DEFAULT_AI_TRADER_CONFIGS } = await import('../types/futures');
              for (const sym of ALL_SYMBOLS) {
                const defaults = DEFAULT_AI_TRADER_CONFIGS[sym] ?? {};
                await saveConfig(sym, { ...DEFAULT_CONFIG, ...defaults, symbol: sym, enabled: false });
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-bold transition-colors"
          >
            <Plus className="w-3 h-3 inline mr-1" /> Add All 8 Day Symbols
          </button>
        )}
        {!hasAnyNight && (
          <button
            onClick={addAllNightConfigs}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-bold transition-colors"
          >
            <Plus className="w-3 h-3 inline mr-1" /> Add All 8 Night Symbols
          </button>
        )}
        {configKeys.length === 0 && (
          <button
            onClick={async () => {
              const { DEFAULT_AI_TRADER_CONFIGS, DEFAULT_NIGHT_TRADER_CONFIGS } = await import('../types/futures');
              for (const sym of ALL_SYMBOLS) {
                // Day config
                const dayDefaults = DEFAULT_AI_TRADER_CONFIGS[sym] ?? {};
                await saveConfig(sym, { ...DEFAULT_CONFIG, ...dayDefaults, symbol: sym, enabled: false });
                // Night config
                const nightKey = `${sym}__NIGHT_TRADER`;
                const nightDefaults = DEFAULT_NIGHT_TRADER_CONFIGS[sym] ?? DEFAULT_AI_TRADER_CONFIGS[sym] ?? {};
                await saveConfig(nightKey, {
                  ...DEFAULT_CONFIG, ...nightDefaults,
                  symbol: sym, mode: 'NIGHT_TRADER',
                  minHawkingScore: 60, scorePersistence: 3,
                  tradingHours: '24/7', enabled: false,
                });
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-amber-600 to-indigo-600 hover:from-amber-500 hover:to-indigo-500 text-xs font-bold transition-colors"
          >
            <Plus className="w-3 h-3 inline mr-1" /> Add All Day + Night (16 Configs)
          </button>
        )}
      </div>

      {/* Empty State */}
      {configKeys.length === 0 && (
        <div className="rounded-xl border border-dashed border-violet-500/30 bg-violet-950/10 p-6 text-center space-y-3">
          <Brain className="w-10 h-10 mx-auto text-violet-500 opacity-60" />
          <div>
            <h3 className="text-sm font-bold text-gray-300">No symbols configured yet</h3>
            <p className="text-xs text-gray-500 mt-1">Add symbols to start the AI TradeMaster analysis engine</p>
          </div>
        </div>
      )}

      {/* Config Cards — grouped by symbol */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {configKeys.map(key => (
          <ConfigCard
            key={key}
            configKey={key}
            config={configs[key]}
            onSave={(u) => saveConfig(key, u)}
            onRemove={() => removeConfig(key)}
            onDuplicate={async (targetAccount) => {
              const cfg = configs[key];
              // Build a unique key: append account suffix to avoid collision
              const acctSuffix = targetAccount === 'COINBASE_LIVE' ? '__LIVE' : targetAccount === 'COINBASE_PAPER' ? '__CB_PAPER' : '__PAPER';
              const baseKey = key.replace(/__LIVE$|__CB_PAPER$|__PAPER$/, ''); // strip any existing account suffix
              const newKey = `${baseKey}${acctSuffix}`;
              if (configs[newKey]) {
                alert(`A ${targetAccount} config for ${cfg.symbol} (${cfg.mode}) already exists.`);
                return;
              }
              await saveConfig(newKey, { ...cfg, account: targetAccount, enabled: false });
            }}
            existingKeys={new Set(configKeys)}
          />
        ))}
      </div>
    </div>
  );
}

function ConfigCard({ configKey: key, config, onSave, onRemove, onDuplicate, existingKeys }: {
  configKey: string;
  config: AITraderConfig;
  onSave: (u: Partial<AITraderConfig>) => void;
  onRemove: () => void;
  onDuplicate?: (targetAccount: string) => Promise<void>;
  existingKeys?: Set<string>;
}) {
  const inst = INSTRUMENTS[config.symbol];
  const [expanded, setExpanded] = useState(false);

  const Field = ({ label, value, field, suffix = '', type = 'number', min = 0, max = 100, step = 0.01 }: {
    label: string; value: number | string; field: keyof AITraderConfig;
    suffix?: string; type?: string; min?: number; max?: number; step?: number;
  }) => (
    <div className="flex items-center justify-between">
      <span className="text-[10px] text-gray-400">{label}</span>
      <div className="flex items-center gap-1">
        <input
          type={type}
          value={value}
          min={min} max={max} step={step}
          onChange={(e) => onSave({ [field]: type === 'number' ? parseFloat(e.target.value) : e.target.value } as any)}
          className="w-20 bg-gray-800 border border-gray-700 rounded px-2 py-0.5 text-xs text-right text-white"
        />
        {suffix && <span className="text-[10px] text-gray-500">{suffix}</span>}
      </div>
    </div>
  );

  return (
    <div className={`rounded-xl border ${config.enabled ? 'border-violet-500/30 bg-gray-900/80' : 'border-gray-800 bg-gray-900/40'}`}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <div className="flex items-center gap-2">
          <span className="text-lg">{inst?.emoji ?? '?'}</span>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm">{config.symbol}</span>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                config.mode === 'NIGHT_TRADER' ? 'bg-indigo-500/20 text-indigo-300' :
                config.mode === 'SWING_TRADER' ? 'bg-blue-500/20 text-blue-300' :
                'bg-amber-500/20 text-amber-300'
              }`}>
                {config.mode === 'NIGHT_TRADER' ? 'NIGHT' : config.mode === 'SWING_TRADER' ? 'SWING' : 'DAY'}
              </span>
              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                config.account === 'COINBASE_LIVE' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' :
                config.account === 'COINBASE_PAPER' ? 'bg-cyan-500/15 text-cyan-300' :
                'bg-gray-700/50 text-gray-400'
              }`}>
                {config.account === 'COINBASE_LIVE' ? 'LIVE' : config.account === 'COINBASE_PAPER' ? 'CB SANDBOX' : 'PAPER'}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={(e) => { e.stopPropagation(); onSave({ enabled: !config.enabled }); }}
            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all ${
              config.enabled ? 'bg-green-500/20 text-green-300 hover:bg-green-500/30' : 'bg-gray-700 text-gray-400 hover:bg-gray-600'
            }`}
          >
            {config.enabled ? <><Power className="w-3 h-3 inline mr-0.5" /> ON</> : <><PowerOff className="w-3 h-3 inline mr-0.5" /> OFF</>}
          </button>
          {expanded ? <ChevronUp className="w-4 h-4 text-gray-500" /> : <ChevronDown className="w-4 h-4 text-gray-500" />}
        </div>
      </div>

      {/* Summary Row */}
      <div className="px-4 pb-2 flex items-center gap-3 text-[10px] text-gray-500">
        <span><DollarSign className="w-3 h-3 inline" /> {config.positionSizePct}%</span>
        <span><Target className="w-3 h-3 inline" /> T1:{config.target1Pct}% T2:{config.target2Pct}%</span>
        <span><Shield className="w-3 h-3 inline" /> Stop:{config.stopPct}% Trail:{config.trailPct}%</span>
        <span><Clock className="w-3 h-3 inline" /> {config.cooldownMins}m cool</span>
      </div>

      {/* Expanded Config */}
      {expanded && (
        <div className="px-4 pb-4 border-t border-gray-800 pt-3 space-y-3">
          {/* Mode Toggle */}
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-gray-400 w-20">Mode:</span>
            <div className="flex gap-1">
              {(['DAY_TRADER', 'SWING_TRADER', 'NIGHT_TRADER'] as AITraderMode[]).map(m => (
                <button
                  key={m}
                  onClick={() => onSave({ mode: m })}
                  className={`px-3 py-1 rounded-lg text-[10px] font-bold transition-all ${
                    config.mode === m
                      ? m === 'NIGHT_TRADER' ? 'bg-indigo-500/20 text-indigo-300'
                      : m === 'DAY_TRADER' ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-blue-500/20 text-blue-300'
                      : 'bg-gray-800 text-gray-500 hover:text-gray-300'
                  }`}
                >
                  {m === 'DAY_TRADER' ? 'Day Trader' : m === 'NIGHT_TRADER' ? 'Night Trader' : 'Swing Trader'}
                </button>
              ))}
            </div>
          </div>

          {/* Risk Parameters */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
            <Field label="Position Size" value={config.positionSizePct} field="positionSizePct" suffix="%" step={0.01} />
            <Field label="Target 1" value={config.target1Pct} field="target1Pct" suffix="%" step={0.01} />
            <Field label="Target 2" value={config.target2Pct} field="target2Pct" suffix="%" step={0.01} />
            <Field label="Stop Loss" value={config.stopPct} field="stopPct" suffix="%" step={0.01} />
            <Field label="Trail Stop" value={config.trailPct} field="trailPct" suffix="%" step={0.01} />
            <Field label="Max Trades" value={config.maxTrades} field="maxTrades" suffix="" step={1} min={1} max={10} />
            <Field label="Cooldown" value={config.cooldownMins} field="cooldownMins" suffix="min" step={5} />
            <Field label="Min Score" value={config.minHawkingScore} field="minHawkingScore" suffix="" step={1} min={40} max={90} />
            <Field label="Persistence" value={config.scorePersistence} field="scorePersistence" suffix="evals" step={1} min={1} max={5} />
          </div>

          {/* Account */}
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-gray-400 w-20">Account:</span>
            <select
              value={config.account}
              onChange={(e) => onSave({ account: e.target.value as any })}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white"
            >
              <option value="PAPER_INTERNAL">Paper (Internal)</option>
              <option value="COINBASE_PAPER">Coinbase Sandbox</option>
              <option value="COINBASE_LIVE">Coinbase Live</option>
            </select>
          </div>

          {/* Hours */}
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-gray-400 w-20">Hours:</span>
            <select
              value={config.tradingHours}
              onChange={(e) => onSave({ tradingHours: e.target.value })}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white"
            >
              <option value="24/7">24/7</option>
              <option value="NY_ONLY">NY Session Only</option>
              <option value="NIGHT_ONLY">Night Session Only</option>
              <option value="ASIA_ONLY">Asia Session Only</option>
              <option value="LONDON_ONLY">London Session Only</option>
            </select>
          </div>

          {/* Duplicate to another account */}
          {onDuplicate && (
            <div className="rounded-lg border border-gray-800 bg-gray-800/30 p-2.5">
              <div className="flex items-center gap-1.5 mb-2">
                <Copy className="w-3 h-3 text-gray-400" />
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Duplicate to Account</span>
              </div>
              <div className="flex gap-1.5">
                {config.account !== 'COINBASE_LIVE' && (
                  <button
                    onClick={(e) => { e.stopPropagation(); onDuplicate('COINBASE_LIVE'); }}
                    className="flex-1 px-2 py-1.5 rounded-lg bg-emerald-900/20 border border-emerald-500/20 text-emerald-300 text-[10px] font-bold hover:bg-emerald-900/40 transition-colors"
                  >
                    <Copy className="w-3 h-3 inline mr-1" /> Coinbase Live
                  </button>
                )}
                {config.account !== 'COINBASE_PAPER' && (
                  <button
                    onClick={(e) => { e.stopPropagation(); onDuplicate('COINBASE_PAPER'); }}
                    className="flex-1 px-2 py-1.5 rounded-lg bg-cyan-900/20 border border-cyan-500/20 text-cyan-300 text-[10px] font-bold hover:bg-cyan-900/40 transition-colors"
                  >
                    <Copy className="w-3 h-3 inline mr-1" /> CB Sandbox
                  </button>
                )}
                {config.account !== 'PAPER_INTERNAL' && (
                  <button
                    onClick={(e) => { e.stopPropagation(); onDuplicate('PAPER_INTERNAL'); }}
                    className="flex-1 px-2 py-1.5 rounded-lg bg-gray-700/30 border border-gray-600/30 text-gray-300 text-[10px] font-bold hover:bg-gray-700/50 transition-colors"
                  >
                    <Copy className="w-3 h-3 inline mr-1" /> Paper
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Remove */}
          <button
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            className="w-full py-1.5 rounded-lg bg-red-900/20 border border-red-500/20 text-red-400 text-xs font-medium hover:bg-red-900/40 transition-colors"
          >
            <Trash2 className="w-3 h-3 inline mr-1" /> Remove {config.symbol}
          </button>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Tab 3: Scoreboard — AI Trader vs Hunters ───────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════

function Scoreboard({ data, loading, onRefresh }: { data: any; loading: boolean; onRefresh: () => void }) {
  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <RefreshCw className="w-6 h-6 text-violet-500 animate-spin" />
        <span className="ml-2 text-gray-400">Loading scoreboard...</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-8 text-center">
        <Swords className="w-12 h-12 mx-auto text-gray-600 mb-3" />
        <h3 className="text-sm font-bold text-gray-400">No data yet</h3>
        <p className="text-xs text-gray-600 mt-1">Start trading with both AI TradeMaster and Hunters to see the comparison</p>
        <button onClick={onRefresh} className="mt-4 px-4 py-2 rounded-lg bg-violet-600 text-xs font-bold">
          <RefreshCw className="w-3 h-3 inline mr-1" /> Load Scoreboard
        </button>
      </div>
    );
  }

  const ai = data.aiTrader;
  const h = data.hunters;

  // Determine winner for each metric
  const winnerOf = (a: number, b: number, higherBetter = true) => {
    if (a === b) return 'tie';
    return (higherBetter ? a > b : a < b) ? 'ai' : 'hunters';
  };

  return (
    <div className="p-4 space-y-6">
      {/* Refresh */}
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-gray-300 flex items-center gap-2">
          <Swords className="w-4 h-4 text-violet-400" />
          Head-to-Head: AI TradeMaster vs Hunters
        </h2>
        <button onClick={onRefresh} className="px-3 py-1 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-300">
          <RefreshCw className="w-3 h-3 inline mr-1" /> Refresh
        </button>
      </div>

      {/* Main Comparison Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* AI TradeMaster Card */}
        <div className="rounded-xl border border-violet-500/30 bg-gradient-to-br from-violet-950/30 to-gray-900/80 p-5">
          <div className="flex items-center gap-2 mb-4">
            <div className="w-8 h-8 rounded-lg bg-violet-600/30 flex items-center justify-center">
              <Brain className="w-4 h-4 text-violet-400" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-violet-300">AI TradeMaster</h3>
              <p className="text-[10px] text-gray-500">Hawking Engine</p>
            </div>
          </div>
          <StatBlock stats={ai} label="AI" />
        </div>

        {/* Hunters Card */}
        <div className="rounded-xl border border-amber-500/30 bg-gradient-to-br from-amber-950/20 to-gray-900/80 p-5">
          <div className="flex items-center gap-2 mb-4">
            <div className="w-8 h-8 rounded-lg bg-amber-600/30 flex items-center justify-center">
              <Target className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-amber-300">Hunter Strategies</h3>
              <p className="text-[10px] text-gray-500">{h.totalTrades} trade{h.totalTrades !== 1 ? 's' : ''}</p>
            </div>
          </div>
          <StatBlock stats={h} label="Hunters" />
        </div>
      </div>

      {/* Metric Comparison Table */}
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-gray-800">
              <th className="text-left px-4 py-2.5 text-gray-500 font-medium">Metric</th>
              <th className="text-right px-4 py-2.5 text-violet-400 font-medium">AI TradeMaster</th>
              <th className="text-center px-2 py-2.5 text-gray-600">vs</th>
              <th className="text-left px-4 py-2.5 text-amber-400 font-medium">Hunters</th>
              <th className="text-center px-4 py-2.5 text-gray-500 font-medium">Winner</th>
            </tr>
          </thead>
          <tbody>
            {([
              { label: 'Total Trades', aiVal: ai.totalTrades, hVal: h.totalTrades, fmt: (v: number) => v.toString(), higher: true },
              { label: 'Win Rate', aiVal: ai.winRate, hVal: h.winRate, fmt: (v: number) => `${v.toFixed(1)}%`, higher: true },
              { label: 'Total P&L', aiVal: ai.totalPnL, hVal: h.totalPnL, fmt: (v: number) => `$${v.toFixed(2)}`, higher: true },
              { label: 'Avg P&L', aiVal: ai.avgPnL, hVal: h.avgPnL, fmt: (v: number) => `$${v.toFixed(2)}`, higher: true },
              { label: 'Profit Factor', aiVal: ai.profitFactor, hVal: h.profitFactor, fmt: (v: number) => v.toFixed(2), higher: true },
              { label: 'Wins', aiVal: ai.wins, hVal: h.wins, fmt: (v: number) => v.toString(), higher: true },
              { label: 'Losses', aiVal: ai.losses, hVal: h.losses, fmt: (v: number) => v.toString(), higher: false },
            ] as const).map(({ label, aiVal, hVal, fmt, higher }) => {
              const winner = winnerOf(aiVal, hVal, higher);
              return (
                <tr key={label} className="border-b border-gray-800/50 hover:bg-gray-800/30">
                  <td className="px-4 py-2 text-gray-300 font-medium">{label}</td>
                  <td className={`px-4 py-2 text-right font-bold tabular-nums ${winner === 'ai' ? 'text-green-400' : 'text-gray-400'}`}>
                    {fmt(aiVal)}
                  </td>
                  <td className="px-2 py-2 text-center text-gray-700">vs</td>
                  <td className={`px-4 py-2 font-bold tabular-nums ${winner === 'hunters' ? 'text-green-400' : 'text-gray-400'}`}>
                    {fmt(hVal)}
                  </td>
                  <td className="px-4 py-2 text-center">
                    {winner === 'ai' ? (
                      <span className="text-[10px] font-bold text-violet-400 bg-violet-500/10 px-2 py-0.5 rounded">AI</span>
                    ) : winner === 'hunters' ? (
                      <span className="text-[10px] font-bold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded">Hunters</span>
                    ) : (
                      <span className="text-[10px] font-bold text-gray-500 bg-gray-700/30 px-2 py-0.5 rounded">Tie</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Who's Winning Summary */}
      {(ai.totalTrades > 0 || h.totalTrades > 0) && (
        <div className={`rounded-xl border p-4 text-center ${
          ai.totalPnL > h.totalPnL ? 'border-violet-500/30 bg-violet-950/20' :
          h.totalPnL > ai.totalPnL ? 'border-amber-500/30 bg-amber-950/20' :
          'border-gray-700 bg-gray-900/50'
        }`}>
          <div className="text-2xl font-black mb-1">
            {ai.totalPnL > h.totalPnL ? (
              <span className="text-violet-400">AI TradeMaster Leads!</span>
            ) : h.totalPnL > ai.totalPnL ? (
              <span className="text-amber-400">Hunters Lead!</span>
            ) : (
              <span className="text-gray-400">Dead Even</span>
            )}
          </div>
          <p className="text-xs text-gray-500">
            AI: ${ai.totalPnL.toFixed(2)} ({ai.totalTrades} trades) vs Hunters: ${h.totalPnL.toFixed(2)} ({h.totalTrades} trades)
            {ai.totalTrades + h.totalTrades < 20 && ' — Need more trades for a meaningful comparison'}
          </p>
        </div>
      )}
    </div>
  );
}

function StatBlock({ stats, label }: { stats: any; label: string }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <StatItem label="Trades" value={stats.totalTrades} />
      <StatItem label="Win Rate" value={`${stats.winRate.toFixed(1)}%`} good={stats.winRate >= 50} />
      <StatItem label="Total P&L" value={`$${stats.totalPnL.toFixed(2)}`} good={stats.totalPnL > 0} />
      <StatItem label="Avg P&L" value={`$${stats.avgPnL.toFixed(2)}`} good={stats.avgPnL > 0} />
      <StatItem label="Profit Factor" value={stats.profitFactor.toFixed(2)} good={stats.profitFactor > 1} />
      <StatItem label="W / L" value={`${stats.wins} / ${stats.losses}`} />
    </div>
  );
}

function StatItem({ label, value, good }: { label: string; value: string | number; good?: boolean }) {
  return (
    <div>
      <div className="text-[10px] text-gray-500 mb-0.5">{label}</div>
      <div className={`text-sm font-bold tabular-nums ${
        good === true ? 'text-green-400' : good === false ? 'text-red-400' : 'text-white'
      }`}>
        {value}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Tab 4: Shadow Lab — The Eliminator Analysis Dashboard ───────────────────
// ═══════════════════════════════════════════════════════════════════════════════

const FILTER_ICONS: Record<string, React.ReactNode> = {
  'Micro-Momentum': <Zap className="w-3.5 h-3.5" />,
  'Multi-TF Harmony': <Layers className="w-3.5 h-3.5" />,
  'Regime Gradient': <Thermometer className="w-3.5 h-3.5" />,
  'Volatility Sweet Spot': <Activity className="w-3.5 h-3.5" />,
  'Spread Quality': <ArrowUpDown className="w-3.5 h-3.5" />,
  'Cold Streak Awareness': <Flame className="w-3.5 h-3.5" />,
};

const FILTER_COLORS: Record<string, string> = {
  'Micro-Momentum': '#22d3ee',
  'Multi-TF Harmony': '#a78bfa',
  'Regime Gradient': '#f97316',
  'Volatility Sweet Spot': '#4ade80',
  'Spread Quality': '#60a5fa',
  'Cold Streak Awareness': '#f43f5e',
};

function ShadowLab() {
  const [stats, setStats] = useState<ShadowStats | null>(null);
  const [ledger, setLedger] = useState<ShadowLedgerEntry[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedFilter, setSelectedFilter] = useState<string | null>(null);

  // Refresh data
  useEffect(() => {
    setStats(computeShadowStats());
    setLedger(getShadowLedger().slice(-100).reverse()); // last 100, newest first
  }, [refreshKey]);

  // Auto-refresh every 30s
  useEffect(() => {
    const iv = setInterval(() => setRefreshKey(k => k + 1), 30_000);
    return () => clearInterval(iv);
  }, []);

  const hasData = ledger.length > 0;
  const hasOutcomes = stats && stats.passedWinRate > 0;

  return (
    <div className="p-4 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-600 to-violet-600 flex items-center justify-center shadow-lg shadow-cyan-900/30">
            <FlaskConical className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-gray-200 flex items-center gap-2">
              Shadow Lab
              <span className="text-[10px] font-medium text-cyan-400 bg-cyan-500/10 px-2 py-0.5 rounded-full">
                The Eliminator v1
              </span>
            </h2>
            <p className="text-[10px] text-gray-500">
              6-filter quality gate • 54% → 65%+ win rate target
            </p>
          </div>
        </div>
        <button
          onClick={() => setRefreshKey(k => k + 1)}
          className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-xs text-gray-300 transition-colors"
        >
          <RefreshCw className="w-3 h-3 inline mr-1" /> Refresh
        </button>
      </div>

      {/* Mode Status Banner */}
      <div className="rounded-xl border border-cyan-500/20 bg-gradient-to-r from-cyan-950/20 via-[#0d0d1a] to-violet-950/20 p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Eye className="w-4 h-4 text-cyan-400" />
              <div>
                <span className="text-xs font-bold text-cyan-300">SHADOW MODE</span>
                <p className="text-[10px] text-gray-500">Observing & logging — never blocks trades</p>
              </div>
            </div>
            <div className="h-8 w-px bg-gray-800" />
            <div className="flex items-center gap-3 text-[10px]">
              <div className="flex items-center gap-1.5">
                <div className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
                <span className="text-gray-400">Shadow active</span>
              </div>
              <span className="text-gray-600">|</span>
              <span className="text-gray-400">Threshold: <span className="text-white font-bold">{DEFAULT_SHADOW_CONFIG.minScore}/100</span></span>
              <span className="text-gray-600">|</span>
              <span className="text-gray-400">Filters: <span className="text-white font-bold">6/6</span></span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-amber-500/10 text-amber-300 border border-amber-500/20">
              <Eye className="w-3 h-3 inline mr-1" /> OBSERVE
            </span>
          </div>
        </div>
      </div>

      {/* Stats Overview Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
        <ShadowStatCard
          label="Trades Evaluated"
          value={stats?.totalEvaluated ?? 0}
          icon={<BarChart3 className="w-4 h-4 text-gray-400" />}
        />
        <ShadowStatCard
          label="Passed"
          value={stats?.totalPassed ?? 0}
          subtitle={stats && stats.totalEvaluated > 0 ? `${((stats.totalPassed / stats.totalEvaluated) * 100).toFixed(0)}%` : undefined}
          icon={<TrendingUp className="w-4 h-4 text-green-400" />}
          color="green"
        />
        <ShadowStatCard
          label="Would Block"
          value={stats?.totalBlocked ?? 0}
          subtitle={stats && stats.totalEvaluated > 0 ? `${((stats.totalBlocked / stats.totalEvaluated) * 100).toFixed(0)}%` : undefined}
          icon={<Shield className="w-4 h-4 text-red-400" />}
          color="red"
        />
        <ShadowStatCard
          label="Passed Win Rate"
          value={hasOutcomes ? `${stats!.passedWinRate}%` : '—'}
          icon={<Target className="w-4 h-4 text-cyan-400" />}
          color={hasOutcomes && stats!.passedWinRate >= 60 ? 'green' : hasOutcomes ? 'amber' : undefined}
        />
        <ShadowStatCard
          label="Blocked Loss Rate"
          value={hasOutcomes ? `${stats!.blockedLossRate}%` : '—'}
          subtitle={hasOutcomes ? 'correctly blocked' : undefined}
          icon={<Lock className="w-4 h-4 text-violet-400" />}
          color={hasOutcomes && stats!.blockedLossRate >= 60 ? 'green' : undefined}
        />
        <ShadowStatCard
          label="Improvement"
          value={hasOutcomes ? `+${stats!.improvementPotential}%` : '—'}
          subtitle="win rate gain"
          icon={<Gauge className="w-4 h-4 text-amber-400" />}
          color={hasOutcomes && stats!.improvementPotential > 0 ? 'green' : undefined}
        />
      </div>

      {/* Score Distribution — Wins vs Losses */}
      {hasOutcomes && stats && (
        <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
          <h3 className="text-xs font-bold text-gray-300 mb-3 flex items-center gap-2">
            <BarChart3 className="w-3.5 h-3.5 text-violet-400" />
            Shadow Score Distribution
          </h3>
          <div className="flex items-end gap-8">
            <div className="flex-1">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-gray-500">Avg Score on Wins</span>
                <span className="text-sm font-bold text-green-400">{stats.avgScoreOnWins}/100</span>
              </div>
              <div className="h-3 rounded-full bg-gray-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-green-600 to-green-400 transition-all"
                  style={{ width: `${stats.avgScoreOnWins}%` }}
                />
              </div>
            </div>
            <div className="flex-1">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-gray-500">Avg Score on Losses</span>
                <span className="text-sm font-bold text-red-400">{stats.avgScoreOnLosses}/100</span>
              </div>
              <div className="h-3 rounded-full bg-gray-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-red-600 to-red-400 transition-all"
                  style={{ width: `${stats.avgScoreOnLosses}%` }}
                />
              </div>
            </div>
            <div className="text-center px-4">
              <div className="text-[10px] text-gray-500 mb-1">Gap</div>
              <div className={`text-lg font-black ${stats.avgScoreOnWins > stats.avgScoreOnLosses ? 'text-green-400' : 'text-red-400'}`}>
                {(stats.avgScoreOnWins - stats.avgScoreOnLosses).toFixed(1)}
              </div>
              <div className="text-[9px] text-gray-600">pts</div>
            </div>
          </div>
        </div>
      )}

      {/* Filter Predictiveness Analysis */}
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-800 flex items-center justify-between">
          <h3 className="text-xs font-bold text-gray-300 flex items-center gap-2">
            <FlaskConical className="w-3.5 h-3.5 text-cyan-400" />
            Filter Predictiveness
          </h3>
          <span className="text-[10px] text-gray-600">
            Higher gap = more predictive of trade outcomes
          </span>
        </div>

        <div className="p-4 space-y-3">
          {(hasOutcomes && stats?.filterStats && stats.filterStats.length > 0) ? (
            stats.filterStats.map((fs) => (
              <FilterPredictiveBar
                key={fs.name}
                name={fs.name}
                avgWin={fs.avgScoreOnWins}
                avgLoss={fs.avgScoreOnLosses}
                power={fs.predictivePower}
                isSelected={selectedFilter === fs.name}
                onClick={() => setSelectedFilter(selectedFilter === fs.name ? null : fs.name)}
              />
            ))
          ) : (
            <ShadowFilterPreview />
          )}
        </div>
      </div>

      {/* Shadow Ledger — Recent Entries */}
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-800 flex items-center justify-between">
          <h3 className="text-xs font-bold text-gray-300 flex items-center gap-2">
            <Activity className="w-3.5 h-3.5 text-violet-400" />
            Shadow Ledger
            {ledger.length > 0 && (
              <span className="text-[10px] font-normal text-gray-500">
                {ledger.length} entries
              </span>
            )}
          </h3>
        </div>

        {ledger.length === 0 ? (
          <div className="p-8 text-center">
            <Eye className="w-10 h-10 mx-auto text-gray-700 mb-3" />
            <h4 className="text-sm font-bold text-gray-400">No shadow entries yet</h4>
            <p className="text-[10px] text-gray-600 mt-1 max-w-md mx-auto">
              The Shadow Trader evaluates every AI TradeMaster entry signal through 6 quality filters.
              Entries will appear here as the Hawking Engine fires entry signals. Wait for trading activity.
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <div className="w-2 h-2 rounded-full bg-cyan-500 animate-pulse" />
              <span className="text-[10px] text-cyan-400">Shadow mode active — listening for entry signals...</span>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
            <table className="w-full min-w-[700px] text-xs">
              <thead className="sticky top-0 bg-gray-900 z-10">
                <tr className="border-b border-gray-800">
                  <th className="text-left px-3 py-2 text-gray-500 font-medium">Time</th>
                  <th className="text-left px-3 py-2 text-gray-500 font-medium">Symbol</th>
                  <th className="text-center px-2 py-2 text-gray-500 font-medium">Dir</th>
                  <th className="text-center px-2 py-2 text-gray-500 font-medium">Hawking</th>
                  <th className="text-center px-2 py-2 text-cyan-400 font-medium">Shadow</th>
                  <th className="text-center px-2 py-2 text-gray-500 font-medium">Verdict</th>
                  <th className="text-center px-2 py-2 text-gray-500 font-medium">Outcome</th>
                  <th className="text-left px-3 py-2 text-gray-500 font-medium">Filters</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((entry, i) => {
                  const time = new Date(entry.timestamp);
                  const passed = entry.shadowAllowed;
                  const isCorrect = entry.tradeOutcome
                    ? (passed && entry.tradeOutcome === 'WIN') || (!passed && entry.tradeOutcome === 'LOSS')
                    : null;

                  return (
                    <tr key={i} className={`border-b border-gray-800/30 hover:bg-gray-800/20 ${
                      isCorrect === true ? 'bg-green-950/10' :
                      isCorrect === false ? 'bg-red-950/10' : ''
                    }`}>
                      <td className="px-3 py-2 text-gray-500 tabular-nums whitespace-nowrap">
                        {time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs">{INSTRUMENTS[entry.symbol]?.emoji}</span>
                          <span className="font-bold text-white">{entry.symbol.replace('-USD', '')}</span>
                          <span className={`text-[8px] font-bold px-1 py-0.5 rounded ${
                            entry.mode === 'NIGHT_TRADER' ? 'bg-indigo-500/20 text-indigo-300' :
                            entry.mode === 'SWING_TRADER' ? 'bg-blue-500/20 text-blue-300' :
                            'bg-amber-500/20 text-amber-300'
                          }`}>
                            {entry.mode === 'NIGHT_TRADER' ? 'NT' : entry.mode === 'SWING_TRADER' ? 'SW' : 'DT'}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-center">
                        <span className={`inline-flex items-center justify-center w-6 h-6 rounded ${
                          entry.direction === 'LONG' ? 'bg-green-500/20' : 'bg-red-500/20'
                        }`}>
                          {entry.direction === 'LONG'
                            ? <TrendingUp className="w-3 h-3 text-green-400" />
                            : <TrendingDown className="w-3 h-3 text-red-400" />
                          }
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center">
                        <span className={`font-bold tabular-nums ${
                          entry.hawkingScore > 0 ? 'text-green-400' : entry.hawkingScore < 0 ? 'text-red-400' : 'text-gray-400'
                        }`}>
                          {entry.hawkingScore > 0 ? '+' : ''}{entry.hawkingScore}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center">
                        <span className={`font-bold tabular-nums px-1.5 py-0.5 rounded ${
                          entry.shadowScore >= 70 ? 'text-green-400 bg-green-500/10' :
                          entry.shadowScore >= DEFAULT_SHADOW_CONFIG.minScore ? 'text-cyan-400 bg-cyan-500/10' :
                          entry.shadowScore >= 40 ? 'text-amber-400 bg-amber-500/10' :
                          'text-red-400 bg-red-500/10'
                        }`}>
                          {entry.shadowScore}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center">
                        {entry.shadowVetoed ? (
                          <span className="text-[9px] font-bold text-red-300 bg-red-500/15 px-1.5 py-0.5 rounded-full">
                            VETO
                          </span>
                        ) : passed ? (
                          <span className="text-[9px] font-bold text-green-300 bg-green-500/15 px-1.5 py-0.5 rounded-full">
                            PASS
                          </span>
                        ) : (
                          <span className="text-[9px] font-bold text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded-full">
                            BLOCK
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-center">
                        {entry.tradeOutcome ? (
                          <div className="flex flex-col items-center">
                            <span className={`text-[9px] font-bold ${
                              entry.tradeOutcome === 'WIN' ? 'text-green-400' : 'text-red-400'
                            }`}>
                              {entry.tradeOutcome}
                            </span>
                            {entry.tradePnL != null && (
                              <span className={`text-[8px] tabular-nums ${
                                entry.tradePnL > 0 ? 'text-green-500' : 'text-red-500'
                              }`}>
                                ${entry.tradePnL.toFixed(2)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[9px] text-gray-600">pending</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          {entry.filters.map((f, fi) => {
                            const pct = f.max > 0 ? (f.score / f.max) * 100 : 0;
                            const color = FILTER_COLORS[f.name] ?? '#888';
                            return (
                              <div
                                key={fi}
                                title={`${f.name}: ${f.score}/${f.max}`}
                                className="relative"
                              >
                                <div className="w-7 h-4 rounded-sm bg-gray-800 overflow-hidden">
                                  <div
                                    className="h-full rounded-sm transition-all"
                                    style={{ width: `${pct}%`, backgroundColor: color + '80' }}
                                  />
                                </div>
                                <span className="absolute inset-0 flex items-center justify-center text-[7px] font-bold text-white/80">
                                  {f.score}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* How It Works */}
      <div className="rounded-xl border border-gray-800 bg-gray-900/30 p-4">
        <h3 className="text-xs font-bold text-gray-400 mb-3 flex items-center gap-2">
          <Brain className="w-3.5 h-3.5 text-violet-400" />
          How Shadow Trader Works
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[10px] text-gray-500">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-cyan-400 font-bold text-xs">
              <div className="w-6 h-6 rounded-full bg-cyan-500/10 flex items-center justify-center text-xs font-bold">1</div>
              OBSERVE
            </div>
            <p>Currently in <span className="text-cyan-300 font-medium">Shadow Mode</span>. Every Hawking entry signal runs through 6 quality filters and gets a Shadow Score (0-100). Trades are NEVER blocked — just scored and logged.</p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-amber-400 font-bold text-xs">
              <div className="w-6 h-6 rounded-full bg-amber-500/10 flex items-center justify-center text-xs font-bold">2</div>
              CALIBRATE
            </div>
            <p>After <span className="text-amber-300 font-medium">50+ trades</span>, compare: trades the shadow would have blocked — what % were losers? Which filter is most predictive? Tune the threshold and weights based on real data.</p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-green-400 font-bold text-xs">
              <div className="w-6 h-6 rounded-full bg-green-500/10 flex items-center justify-center text-xs font-bold">3</div>
              ENFORCE
            </div>
            <p>Once proven, switch to <span className="text-green-300 font-medium">Enforce Mode</span>. The Shadow Trader will actively veto low-quality entries, eliminating the bottom third of losing setups. Target: <span className="text-green-300 font-bold">65-70% win rate</span>.</p>
          </div>
        </div>
      </div>

      {/* Filter Architecture */}
      <div className="rounded-xl border border-gray-800 bg-gray-900/30 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-800">
          <h3 className="text-xs font-bold text-gray-300 flex items-center gap-2">
            <Shield className="w-3.5 h-3.5 text-violet-400" />
            6-Filter Architecture
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-px bg-gray-800">
          {[
            { name: 'Micro-Momentum', max: 25, desc: 'Is price actually moving WITH your trade direction right now?', catch: 'Buying into pullbacks that keep dipping', veto: false },
            { name: 'Multi-TF Harmony', max: 25, desc: 'Do 1m, 5m, and 15m timeframes all agree?', catch: 'Fighting higher timeframe trends', veto: true },
            { name: 'Regime Gradient', max: 15, desc: 'How strongly does the market regime support this direction?', catch: 'Trading in weak/neutral regimes', veto: false },
            { name: 'Volatility Sweet Spot', max: 15, desc: 'Is ATR in the goldilocks zone — not too dead, not too wild?', catch: 'Dead market stop-hunts & whipsaws', veto: false },
            { name: 'Spread Quality', max: 10, desc: 'Is the bid-ask spread reasonable relative to ATR?', catch: 'Starting trades in a hole due to wide spreads', veto: true },
            { name: 'Cold Streak Awareness', max: 10, desc: 'Penalizes after consecutive losses on the same symbol', catch: 'Trading when regime has shifted undetected', veto: false },
          ].map((f) => (
            <div key={f.name} className="bg-gray-900/80 p-3.5">
              <div className="flex items-center gap-2 mb-2">
                <div className="w-7 h-7 rounded-lg flex items-center justify-center"
                  style={{ backgroundColor: (FILTER_COLORS[f.name] ?? '#888') + '15' }}>
                  <span style={{ color: FILTER_COLORS[f.name] ?? '#888' }}>
                    {FILTER_ICONS[f.name]}
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-bold text-gray-200 truncate">{f.name}</span>
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-gray-800 text-gray-400 whitespace-nowrap">
                      0–{f.max} pts
                    </span>
                    {f.veto && (
                      <span className="text-[8px] font-bold px-1 py-0.5 rounded bg-red-500/15 text-red-400 whitespace-nowrap">
                        VETO
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <p className="text-[10px] text-gray-400 leading-relaxed mb-1.5">{f.desc}</p>
              <div className="flex items-center gap-1.5">
                <span className="text-[9px] text-gray-600">Catches:</span>
                <span className="text-[9px] text-amber-400/80">{f.catch}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Shadow Lab Sub-Components ────────────────────────────────────────────────

function ShadowStatCard({ label, value, subtitle, icon, color }: {
  label: string;
  value: string | number;
  subtitle?: string;
  icon: React.ReactNode;
  color?: 'green' | 'red' | 'amber' | 'cyan' | 'violet';
}) {
  const borderColor = color === 'green' ? 'border-green-500/20' :
    color === 'red' ? 'border-red-500/20' :
    color === 'amber' ? 'border-amber-500/20' :
    color === 'cyan' ? 'border-cyan-500/20' :
    color === 'violet' ? 'border-violet-500/20' :
    'border-gray-800';

  const valueColor = color === 'green' ? 'text-green-400' :
    color === 'red' ? 'text-red-400' :
    color === 'amber' ? 'text-amber-400' :
    color === 'cyan' ? 'text-cyan-400' :
    color === 'violet' ? 'text-violet-400' :
    'text-white';

  return (
    <div className={`rounded-xl border ${borderColor} bg-gray-900/50 p-3`}>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[10px] text-gray-500">{label}</span>
        {icon}
      </div>
      <div className={`text-lg font-black tabular-nums ${valueColor}`}>
        {value}
      </div>
      {subtitle && (
        <div className="text-[9px] text-gray-600 mt-0.5">{subtitle}</div>
      )}
    </div>
  );
}

function FilterPredictiveBar({ name, avgWin, avgLoss, power, isSelected, onClick }: {
  name: string;
  avgWin: number;
  avgLoss: number;
  power: number;
  isSelected: boolean;
  onClick: () => void;
}) {
  const color = FILTER_COLORS[name] ?? '#888';
  const icon = FILTER_ICONS[name];
  const maxVal = Math.max(avgWin, avgLoss, 1);

  return (
    <div
      className={`rounded-lg p-3 cursor-pointer transition-all ${
        isSelected ? 'bg-gray-800/80 ring-1 ring-gray-700' : 'bg-gray-800/30 hover:bg-gray-800/50'
      }`}
      onClick={onClick}
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span style={{ color }}>{icon}</span>
          <span className="text-[11px] font-bold text-gray-300">{name}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
            power > 3 ? 'bg-green-500/15 text-green-400' :
            power > 1 ? 'bg-amber-500/15 text-amber-400' :
            power > 0 ? 'bg-gray-700/50 text-gray-400' :
            'bg-red-500/15 text-red-400'
          }`}>
            {power > 0 ? '+' : ''}{power.toFixed(1)} predictive power
          </span>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <div className="flex items-center justify-between text-[9px] mb-0.5">
            <span className="text-green-400">Wins: {avgWin.toFixed(1)}</span>
          </div>
          <div className="h-2 rounded-full bg-gray-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-green-500/60"
              style={{ width: `${(avgWin / maxVal) * 100}%` }}
            />
          </div>
        </div>
        <div className="flex-1">
          <div className="flex items-center justify-between text-[9px] mb-0.5">
            <span className="text-red-400">Losses: {avgLoss.toFixed(1)}</span>
          </div>
          <div className="h-2 rounded-full bg-gray-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-red-500/60"
              style={{ width: `${(avgLoss / maxVal) * 100}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Preview of filter architecture when no outcome data exists yet */
function ShadowFilterPreview() {
  const filters = [
    { name: 'Micro-Momentum', max: 25, desc: 'Short-term price direction alignment' },
    { name: 'Multi-TF Harmony', max: 25, desc: '1m/5m/15m timeframe agreement' },
    { name: 'Regime Gradient', max: 15, desc: 'Market regime strength' },
    { name: 'Volatility Sweet Spot', max: 15, desc: 'ATR in goldilocks zone' },
    { name: 'Spread Quality', max: 10, desc: 'Bid-ask spread vs ATR' },
    { name: 'Cold Streak Awareness', max: 10, desc: 'Recent loss streak penalty' },
  ];

  return (
    <div className="space-y-2">
      <p className="text-[10px] text-gray-600 mb-3">
        Predictiveness data will appear after trades have outcomes (wins/losses). Here are the 6 filters being tracked:
      </p>
      {filters.map((f) => {
        const color = FILTER_COLORS[f.name] ?? '#888';
        return (
          <div key={f.name} className="flex items-center gap-3 px-3 py-2 rounded-lg bg-gray-800/20">
            <span style={{ color }}>{FILTER_ICONS[f.name]}</span>
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-gray-400">{f.name}</span>
                <span className="text-[9px] text-gray-600 bg-gray-800 px-1.5 py-0.5 rounded">0–{f.max}</span>
              </div>
              <span className="text-[9px] text-gray-600">{f.desc}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-12 h-2 rounded-full bg-gray-800" />
              <span className="text-[9px] text-gray-700">awaiting data</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}