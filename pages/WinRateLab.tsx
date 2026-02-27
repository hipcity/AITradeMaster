/**
 * Win Rate Lab — Signal quality audit and upgrade dashboard.
 *
 * Presents the v8 fleet improvements with clear before/after rationale,
 * per-hunter performance metrics from live trade history, and a one-click
 * "Apply v8 Upgrades" button that triggers the server migration.
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FlaskConical, TrendingUp, TrendingDown, AlertTriangle, CheckCircle2,
  XCircle, Zap, RefreshCw, BarChart3, Target, ShieldCheck, ArrowRight,
  Lightbulb, Activity, ChevronDown, ChevronRight, Bot, Layers,
  Award, TriangleAlert, Info, Sparkles, Trophy, Medal, Crown,
  ArrowUpDown, Flame, Snowflake, Clock, Hash, Sun, Moon, Globe, Sunrise, MapPin,
  Wrench, Stethoscope, CircleSlash, OctagonAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import type { Trade, HunterSetup } from '../types/futures';
import { INSTRUMENTS } from '../data/instruments';
import { deriveTradePnL, deriveTradeTicks } from '../data/instruments';

// ─── Types ────────────────────────────────────────────────────────────────────

interface HunterStats {
  hunterId: string;
  hunterName: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnL: number;
  avgWinTicks: number;
  avgLossTicks: number;
  profitFactor: number;
  avgHoldMins: number;
  category: string;
  /** Composite score: 0–100 weighted (40% winRate, 30% profitFactor, 20% P&L consistency, 10% volume) */
  compositeScore: number;
  /** Current streak: positive = consecutive wins, negative = consecutive losses */
  currentStreak: number;
  /** Best single-trade P&L */
  bestTrade: number;
  /** Worst single-trade P&L */
  worstTrade: number;
  /** Last trade timestamp */
  lastTradeAt: string | null;
}

interface Improvement {
  id: string;
  hunter: string; // e.g. "h1+h2" or "All trend hunters"
  symbols: string[];
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  title: string;
  problem: string;
  fix: string;
  before: string;
  after: string;
  expectedImpact: string;
}

// ─── v9 Expansion Manifest ───────────────────────────────────────────────────

interface V9Change {
  id: string;
  title: string;
  category: string;
  summary: string;
  before: string;
  after: string;
  rationale: string;
  impact: string;
}

const V9_CHANGES: V9Change[] = [
  {
    id: 'v9-1m-fleet',
    title: '12 New 1-Minute Scalp Hunters — BTC + ETH',
    category: 'FREQUENCY',
    summary: 'Added 6 BTC and 6 ETH hunters running on the 1m timeframe, using 3-condition entries with tight R:R.',
    before: '20 hunters, 5m timeframe only → 5–15 trades/day',
    after: '32 hunters, 5m + 1m tiers → 20–35 trades/day projected',
    rationale:
      '1-minute charts produce 5× more MACD_CROSS events than 5m charts. BTC and ETH on 1m have ATR ≈ 40–120 ticks ' +
      'per bar — easily absorbing a 15-tick target. Three strategies per pair (VWAP Scalp, EMA9 Ride, EMA21 Trend Pulse) ' +
      'cover different market micro-structures and use a mix of MACD_CROSS events and MACD_HISTOGRAM state for different entry timing.',
    impact: '+10–20 additional entries per day. 1m hunters have same trail mechanics as 5m fleet — LARGE_CAP floor=3 ticks, trail=5 ticks ✓.',
  },
  {
    id: 'v9-concurrent',
    title: 'Max Concurrent Positions: 3 → 6',
    category: 'THROUGHPUT',
    summary: 'Doubled the maximum number of simultaneously open positions from 3 to 6.',
    before: 'maxConcurrentPositions=3 — BTC long, ETH long, SOL short fills the quota, all other hunters blocked',
    after:  'maxConcurrentPositions=6 — multiple timeframes can run simultaneously without throughput starvation',
    rationale:
      'With 32 hunters across 2 timeframes and 8 pairs, a limit of 3 concurrent positions meant most hunter opportunities ' +
      'fired during busy windows when the quota was already filled. ' +
      'At 6 concurrent, a 5m BTC trade and a 1m ETH scalp can both be live at the same time without blocking each other. ' +
      'Average hold time on 1m hunters is ~2–5 min (vs ~20 min on 5m), so throughput turns over quickly.',
    impact: '~2× effective throughput. 1m scalps exit in minutes, freeing slots for the next signal rapidly.',
  },
];

// ─── v8 Improvement Manifest ─────────────────────────────────────────────────

const IMPROVEMENTS: Improvement[] = [
  {
    id: 'broken-doge-trail',
    hunter: 'h15 + h16',
    symbols: ['DOGE-USD'],
    severity: 'CRITICAL',
    title: 'DOGE Trailing Stop Never Fired (Silent Bug)',
    problem:
      'trailingStopTicks was 6, but the MEME_HIGH_BETA category floor in checkTrailingStop is 15 ticks. ' +
      'The engine requires improvement ≥ max(globalMin, 15) before ratcheting. ' +
      'A 6-tick trail sets the stop 6 ticks from price; to move it requires a 15-tick improvement — ' +
      'which means price must move 15+6=21 ticks, but DOGE target was only 20. ' +
      'The trailing stop was mathematically impossible to trigger before target hit. ' +
      'Profits were never locked in progressively.',
    fix: 'trailingStopTicks raised 6→20 (> 15-tick floor). Target widened 20→25 ticks to give the trail room to operate. MACD_HISTOGRAM → MACD_CROSS for precision entry timing.',
    before: 'trail=6tk, target=20tk — trail NEVER fires',
    after: 'trail=20tk, target=25tk — trail fires when improvement ≥15tk ✓',
    expectedImpact: 'Eliminates locked losses on DOGE winners that reversed. Trailing stop now actively locks gains at 1:1 and beyond.',
  },
  {
    id: 'broken-avax-trail',
    hunter: 'h17 + h18',
    symbols: ['AVAX-USD'],
    severity: 'CRITICAL',
    title: 'AVAX Trailing Stop Never Fired (Silent Bug)',
    problem:
      'Same class of bug as DOGE. trailingStopTicks=6 for MID_CAP (categoryFloor=8). ' +
      'After break-even lock (stop → entry+5ticks), trail requires 8-tick improvement before moving. ' +
      'But with 6-tick trail, idealStop is only 6 ticks from price — so the stop must improve 8+ ticks ' +
      'while being set only 6 ticks from price. This required a 14-tick move before the trail fired, ' +
      'which barely ever happened in a 25-tick-target trade. Trailing stop was vestigial.',
    fix: 'trailingStopTicks raised 6→12 (> 8-tick MID_CAP floor). MACD_HISTOGRAM → MACD_CROSS for precision entry.',
    before: 'trail=6tk (below MID_CAP floor=8tk) — trail never moved after BE lock',
    after: 'trail=12tk (> floor=8tk) — trail fires on each qualifying improvement ✓',
    expectedImpact: 'AVAX winners now have progressive profit lock. Eliminates full-stop reversals on trades that were 1:1+ profitable.',
  },
  {
    id: 'macd-state-vs-event',
    hunter: 'h3,h4,h7,h8,h13,h14,h15,h16,h17,h18',
    symbols: ['SOL-USD', 'ETH-USD', 'LINK-USD', 'DOGE-USD', 'AVAX-USD'],
    severity: 'HIGH',
    title: 'MACD "State" Entries Replace with MACD "Event" Entries',
    problem:
      'MACD_HISTOGRAM POSITIVE fires for every single 5m bar where the histogram is positive — ' +
      'which could be 50 consecutive bars in a strong trend. This means hunters enter ' +
      'in the MIDDLE of a trend (late), not at the START. Late entries have worse R:R because ' +
      'the easy money has already been made. A hunter entering on bar 40 of a bullish MACD run ' +
      'is entering just as momentum is most likely to exhaust.',
    fix: 'MACD_CROSS CROSSES_ABOVE/BELOW fires exactly ONCE — on the bar where the histogram flips sign. This is the earliest possible confirmation of a momentum shift. ETH VWAP scalps (h9/h10) already used this in v7.',
    before: 'MACD_HISTOGRAM POSITIVE — fires on every bar of a multi-hour uptrend (50+ potential entries)',
    after: 'MACD_CROSS CROSSES_ABOVE — fires once at the momentum turn (1 entry per cycle)',
    expectedImpact: 'Earlier, higher-quality entries. Captures the full move instead of the tail. Reduces false signals from stale MACD state.',
  },
  {
    id: 'trend-direction-gate',
    hunter: 'h1,h2,h3,h4',
    symbols: ['BTC-USD', 'SOL-USD'],
    severity: 'HIGH',
    title: 'Trend Direction Gate Added to Continuation Hunters',
    problem:
      'BTC/SOL trend scalp hunters had no EMA9/21 trend confirmation. A LONG entry could fire ' +
      'while EMA9 < EMA21 (bearish trend) as long as VWAP, RSI, and MACD aligned. This allowed ' +
      'counter-trend longs during established downtrends — exactly the scenario where a MACD bounce ' +
      'is most likely to fail and reverse. The Regime Guard blocks "STRONGLY BEARISH" but misses ' +
      '"BEARISH" regime if regimeGuardrailStrictOnly was toggled on.',
    fix: 'Added EMA_CROSS_921 ABOVE/BELOW as a required 4th condition on all trend-continuation hunters. EMA9>EMA21 = bullish structure confirmed before LONG entry. EMA9<EMA21 = bearish confirmed before SHORT.',
    before: '3 conditions: VWAP + RSI + MACD — no trend structure check',
    after: '4 conditions: VWAP + RSI + MACD + EMA9/21 trend gate ✓',
    expectedImpact: 'Eliminates counter-trend long entries during downtrends and short entries during uptrends. Reduces the "right indicator, wrong direction" loss pattern.',
  },
  {
    id: 'btc-reversal-macro',
    hunter: 'h5 + h6',
    symbols: ['BTC-USD'],
    severity: 'HIGH',
    title: 'BTC Reversal Hunters Get Macro Structure Filter',
    problem:
      'BTC Oversold Bounce (h5) bought when RSI<36 — but RSI<36 during a death cross (EMA20<EMA50) ' +
      'is a CONTINUATION of a crash, not a bounce opportunity. This is the "catching a falling knife" ' +
      'pattern that consistently produces the largest losses. Similarly, h6 shorted RSI>74 even in ' +
      'a strong bull market where RSI>74 is strength, not exhaustion.',
    fix: 'Added EMA_CROSS_2050 ABOVE as required condition on h5 (macro bullish structure before buying oversold). Added EMA_CROSS_2050 BELOW on h6 (macro bearish structure before shorting overbought). BTC trail widened 20→30 ticks.',
    before: 'h5: RSI<36 bounce with no macro filter (catches falling knives in bear markets)',
    after: 'h5: RSI<36 bounce ONLY when EMA20>EMA50 (buying dips in bull structures only) ✓',
    expectedImpact: 'Eliminates the "oversold bounce into crash continuation" loss pattern. Reversal hunters now require macro alignment before firing.',
  },
  {
    id: 'btc-trail-noise',
    hunter: 'h1,h2,h5,h6',
    symbols: ['BTC-USD'],
    severity: 'MEDIUM',
    title: 'BTC Trailing Stop Widened from 20→30 Ticks',
    problem:
      'BTC 5m ATR is typically 80–150 ticks ($80–$150 price range per bar). A 20-tick ($20) trailing ' +
      'stop is inside the normal bar-to-bar noise of BTC. After break-even lock fires, the trailing ' +
      'stop would ratchet the stop so close to current price that a single 20-tick candle wick could ' +
      'stop out a winning trade. This caused early exits on trades that would have hit the 100-tick target.',
    fix: 'trailingStopTicks widened 20→30 for all BTC hunters. 30 ticks ($30) is still tight but no longer inside normal single-candle noise on a 5m BTC chart.',
    before: 'trail=20tk ($20) — inside normal BTC 5m noise band → frequent early stops',
    after: 'trail=30tk ($30) — minimal margin above noise floor → winners run further',
    expectedImpact: 'Reduces early trailing-stop exits on BTC positions. More trades reach the 100-tick target rather than being stopped at 40-50 ticks.',
  },
  {
    id: 'xrp-bnb-4th-condition',
    hunter: 'h11,h12,h19,h20',
    symbols: ['XRP-USD', 'BNB-USD'],
    severity: 'MEDIUM',
    title: 'XRP + BNB Get 4th Confirmation Signal',
    problem:
      'XRP and BNB hunters had only 3 entry conditions (VWAP, RSI, EMA9 position). Missing MACD ' +
      'confirmation meant entries fired when price and RSI aligned but momentum was already dying. ' +
      'A price above EMA9 with RSI=55 but MACD turning negative is a fade setup, not a momentum entry.',
    fix: 'Added MACD_HISTOGRAM POSITIVE/NEGATIVE as a 4th required condition. All 4 must align: VWAP position + RSI level + EMA9 alignment + MACD momentum direction.',
    before: '3 conditions: VWAP + RSI + EMA9 — no MACD momentum check',
    after: '4 conditions: VWAP + RSI + EMA9 + MACD ✓ — all four independent signals required',
    expectedImpact: 'Filters entries where price structure looks right but momentum is rolling over. Reduces false breakout entries.',
  },
  {
    id: 'win-rate-floor',
    hunter: 'All hunters',
    symbols: [],
    severity: 'MEDIUM',
    title: 'Win Rate Floor Guardrail Enabled',
    problem:
      'The win rate floor guardrail was set to 0 (disabled). A hunter in a losing streak with 1 win in 10 ' +
      'trades would keep firing indefinitely. Combined with the "consecutive loss limit = 3" this left a ' +
      'gap: after 3 losses + 1 accidental win + 2 more losses, the hunter was not paused.',
    fix: 'winRateFloor set to 40% evaluated after 5 trades (was 0/10). Any hunter below 40% win rate over its last 5 trades is auto-paused until manually resumed.',
    before: 'winRateFloor=0 (disabled) — no floor, any persistent loser keeps trading',
    after: 'winRateFloor=40% after 5 trades — persistent losers auto-pause ✓',
    expectedImpact: 'Acts as a second circuit breaker for setups that are systematically failing in the current market regime.',
  },
];

// ─── Severity config ──────────────────────────────────────────────────────────

const SEV: Record<string, { label: string; bg: string; text: string; border: string; icon: React.ElementType }> = {
  CRITICAL: { label: 'CRITICAL BUG',  bg: 'bg-red-50',    text: 'text-red-700',    border: 'border-red-200',    icon: XCircle       },
  HIGH:     { label: 'HIGH PRIORITY', bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', icon: AlertTriangle  },
  MEDIUM:   { label: 'MEDIUM',        bg: 'bg-amber-50',  text: 'text-amber-700',  border: 'border-amber-200',  icon: Info          },
};

// ─── Leaderboard sort options ─────────────────────────────────────────────────
type LeaderSort = 'composite' | 'winRate' | 'pnl' | 'profitFactor' | 'trades';

// ─── Per-hunter stats from trade history ─────────────────────────────────────

function computeHunterStats(trades: Trade[]): HunterStats[] {
  const map = new Map<string, Trade[]>();
  for (const t of trades) {
    const key = t.setupUsed ?? 'unknown';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(t);
  }

  const stats: HunterStats[] = [];
  for (const [name, ts] of map) {
    const inst = INSTRUMENTS[ts[0]?.symbol ?? ''];
    const pnls = ts.map(t => deriveTradePnL(t));
    const ticks = ts.map(t => deriveTradeTicks(t));
    const wins  = pnls.filter(p => p > 0);
    const losses = pnls.filter(p => p <= 0);
    const winTks = ticks.filter(t => t > 0);
    const lossTks = ticks.filter(t => t <= 0);
    const totalWin  = wins.reduce((s, v) => s + v, 0);
    const totalLoss = Math.abs(losses.reduce((s, v) => s + v, 0));
    const holdTimes = ts.map(t => {
      if (!t.entryTime || !t.exitTime) return 0;
      return (new Date(t.exitTime).getTime() - new Date(t.entryTime).getTime()) / 60000;
    });

    // Compute current streak (positive = win streak, negative = loss streak)
    // Walk from the last trade backwards
    const sortedByTime = [...ts].sort((a, b) =>
      new Date(a.exitTime ?? a.entryTime ?? '').getTime() - new Date(b.exitTime ?? b.entryTime ?? '').getTime()
    );
    let streak = 0;
    for (let i = sortedByTime.length - 1; i >= 0; i--) {
      const p = deriveTradePnL(sortedByTime[i]);
      if (i === sortedByTime.length - 1) {
        streak = p > 0 ? 1 : -1;
      } else {
        if (p > 0 && streak > 0) streak++;
        else if (p <= 0 && streak < 0) streak--;
        else break;
      }
    }

    const winRate = ts.length > 0 ? (wins.length / ts.length) * 100 : 0;
    const pf = totalLoss > 0 ? totalWin / totalLoss : totalWin > 0 ? 99 : 0;

    // Composite score: 0–100
    // 40% win rate (100% WR = 40 pts), 30% profit factor (PF 2.0 = 30 pts), 
    // 20% P&L consistency (positive P&L scales), 10% trade volume (20+ trades = full marks)
    const wrScore = Math.min(winRate, 100) * 0.4;
    const pfScore = Math.min(pf, 2.0) / 2.0 * 30;
    const pnlNet = pnls.reduce((s, v) => s + v, 0);
    const pnlScore = pnlNet > 0 ? Math.min(pnlNet / 50, 1) * 20 : 0;
    const volScore = Math.min(ts.length / 20, 1) * 10;
    const composite = ts.length >= 3 ? wrScore + pfScore + pnlScore + volScore : 0;

    const lastTrade = sortedByTime.length > 0 ? sortedByTime[sortedByTime.length - 1] : null;

    stats.push({
      hunterId: name,
      hunterName: name,
      symbol: ts[0]?.symbol ?? '?',
      direction: (ts[0]?.direction ?? 'LONG') as 'LONG' | 'SHORT',
      totalTrades: ts.length,
      wins: wins.length,
      losses: losses.length,
      winRate,
      totalPnL: pnlNet,
      avgWinTicks:  winTks.length  > 0 ? winTks.reduce((s, v) => s + v, 0) / winTks.length : 0,
      avgLossTicks: lossTks.length > 0 ? Math.abs(lossTks.reduce((s, v) => s + v, 0) / lossTks.length) : 0,
      profitFactor: pf,
      avgHoldMins: holdTimes.length > 0 ? holdTimes.reduce((s, v) => s + v, 0) / holdTimes.length : 0,
      category: inst?.category ?? 'LARGE_CAP',
      compositeScore: Math.round(composite * 10) / 10,
      currentStreak: streak,
      bestTrade: pnls.length > 0 ? Math.max(...pnls) : 0,
      worstTrade: pnls.length > 0 ? Math.min(...pnls) : 0,
      lastTradeAt: lastTrade?.exitTime ?? lastTrade?.entryTime ?? null,
    });
  }
  return stats.sort((a, b) => b.totalTrades - a.totalTrades);
}

function gradeFromStats(s: HunterStats): { grade: string; bg: string; text: string; desc: string } {
  if (s.totalTrades < 3) return { grade: '?', bg: 'bg-gray-100', text: 'text-gray-500', desc: 'Need data' };
  if (s.winRate >= 60 && s.profitFactor >= 1.5) return { grade: 'A', bg: 'bg-emerald-100', text: 'text-emerald-700', desc: 'Strong' };
  if (s.winRate >= 50 && s.profitFactor >= 1.2) return { grade: 'B', bg: 'bg-blue-100',    text: 'text-blue-700',    desc: 'Good' };
  if (s.winRate >= 40 || s.profitFactor >= 1.0) return { grade: 'C', bg: 'bg-amber-100',   text: 'text-amber-700',   desc: 'Marginal' };
  if (s.winRate >= 30 || s.profitFactor >= 0.8) return { grade: 'D', bg: 'bg-orange-100',  text: 'text-orange-700',  desc: 'Weak' };
  return { grade: 'F', bg: 'bg-red-100', text: 'text-red-700', desc: 'Critical' };
}

// ─── Session Time-of-Day Analysis ─────────────────────────────────────────────

interface SessionStats {
  id: string;
  label: string;
  shortLabel: string;
  hours: string;
  icon: React.ElementType;
  color: string;
  bgColor: string;
  borderColor: string;
  gradientFrom: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnL: number;
  avgPnL: number;
  profitFactor: number;
  avgHoldMins: number;
  bestTrade: number;
  worstTrade: number;
  trades: Trade[];
}

const SESSIONS = [
  { id: 'rth',       label: 'Regular Trading Hours', shortLabel: 'RTH',    hours: '9:30a–4:00p ET',  icon: Sun,     color: 'text-amber-600',  bgColor: 'bg-amber-50',  borderColor: 'border-amber-200', gradientFrom: 'from-amber-50' },
  { id: 'evening',   label: 'Evening Session',       shortLabel: 'Evening', hours: '4:00p–8:00p ET',  icon: Moon,    color: 'text-indigo-600', bgColor: 'bg-indigo-50', borderColor: 'border-indigo-200', gradientFrom: 'from-indigo-50' },
  { id: 'asia',      label: 'Asian Market Open',     shortLabel: 'Asia',    hours: '8:00p–2:00a ET',  icon: Globe,   color: 'text-rose-600',   bgColor: 'bg-rose-50',   borderColor: 'border-rose-200', gradientFrom: 'from-rose-50' },
  { id: 'europe',    label: 'European Market Open',  shortLabel: 'Europe',  hours: '2:00a–7:00a ET',  icon: MapPin,  color: 'text-blue-600',   bgColor: 'bg-blue-50',   borderColor: 'border-blue-200', gradientFrom: 'from-blue-50' },
  { id: 'premarket', label: 'Pre-Market',            shortLabel: 'Pre-Mkt', hours: '7:00a–9:30a ET',  icon: Sunrise, color: 'text-orange-600', bgColor: 'bg-orange-50', borderColor: 'border-orange-200', gradientFrom: 'from-orange-50' },
] as const;

/** Convert a UTC timestamp to ET (Eastern Time) hour+minute */
function toETHourMinute(isoString: string): { h: number; m: number } {
  const d = new Date(isoString);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric', minute: 'numeric', hour12: false,
  }).formatToParts(d);
  const h = parseInt(parts.find(p => p.type === 'hour')?.value ?? '0', 10);
  const m = parseInt(parts.find(p => p.type === 'minute')?.value ?? '0', 10);
  return { h: h === 24 ? 0 : h, m };
}

/** Classify a trade's entry time into a session */
function classifySession(entryTime: string): string {
  const { h, m } = toETHourMinute(entryTime);
  const t = h * 60 + m; // minutes since midnight ET

  if (t >= 570 && t < 960) return 'rth';        // 9:30 - 16:00
  if (t >= 960 && t < 1200) return 'evening';    // 16:00 - 20:00
  if (t >= 1200 || t < 120) return 'asia';       // 20:00 - 02:00 (crosses midnight)
  if (t >= 120 && t < 420) return 'europe';      // 02:00 - 07:00
  if (t >= 420 && t < 570) return 'premarket';   // 07:00 - 09:30
  return 'rth';
}

function computeSessionStats(allTrades: Trade[]): SessionStats[] {
  const buckets: Record<string, Trade[]> = {};
  for (const sess of SESSIONS) buckets[sess.id] = [];

  for (const t of allTrades) {
    if (!t.entryTime) continue;
    const sid = classifySession(t.entryTime);
    buckets[sid]?.push(t);
  }

  return SESSIONS.map(sess => {
    const ts = buckets[sess.id];
    const pnls = ts.map(t => deriveTradePnL(t));
    const wins = pnls.filter(p => p > 0);
    const losses = pnls.filter(p => p <= 0);
    const totalWin = wins.reduce((s, v) => s + v, 0);
    const totalLoss = Math.abs(losses.reduce((s, v) => s + v, 0));
    const totalPnL = pnls.reduce((s, v) => s + v, 0);
    const holdTimes = ts.map(t => {
      if (!t.entryTime || !t.exitTime) return 0;
      return (new Date(t.exitTime).getTime() - new Date(t.entryTime).getTime()) / 60000;
    });

    return {
      ...sess,
      totalTrades: ts.length,
      wins: wins.length,
      losses: losses.length,
      winRate: ts.length > 0 ? (wins.length / ts.length) * 100 : 0,
      totalPnL,
      avgPnL: ts.length > 0 ? totalPnL / ts.length : 0,
      profitFactor: totalLoss > 0 ? totalWin / totalLoss : totalWin > 0 ? 99 : 0,
      avgHoldMins: holdTimes.length > 0 ? holdTimes.reduce((s, v) => s + v, 0) / holdTimes.length : 0,
      bestTrade: pnls.length > 0 ? Math.max(...pnls) : 0,
      worstTrade: pnls.length > 0 ? Math.min(...pnls) : 0,
      trades: ts,
    };
  });
}

// ─── Underperformer Optimization Engine ───────────────────────────────────────

interface Recommendation {
  id: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'INFO';
  title: string;
  detail: string;
  action: string;
}

interface UnderperformerDiagnosis {
  hunter: HunterStats;
  exitBreakdown: { target: number; stop: number; aiCloser: number; manual: number };
  recommendations: Recommendation[];
  urgency: 'ARCHIVE' | 'MAJOR_SURGERY' | 'TUNE' | 'MONITOR';
}

function diagnoseUnderperformer(s: HunterStats, hunterTrades: Trade[]): UnderperformerDiagnosis {
  const recs: Recommendation[] = [];
  let recIdx = 0;

  const exitBreakdown = { target: 0, stop: 0, aiCloser: 0, manual: 0 };
  for (const t of hunterTrades) {
    if (t.exitReason === 'TARGET_HIT') exitBreakdown.target++;
    else if (t.exitReason === 'STOP_HIT') exitBreakdown.stop++;
    else if (t.exitReason === 'AI_CLOSER') exitBreakdown.aiCloser++;
    else exitBreakdown.manual++;
  }

  const stopPct = s.totalTrades > 0 ? (exitBreakdown.stop / s.totalTrades) * 100 : 0;
  const targetPct = s.totalTrades > 0 ? (exitBreakdown.target / s.totalTrades) * 100 : 0;
  const aiCloserPct = s.totalTrades > 0 ? (exitBreakdown.aiCloser / s.totalTrades) * 100 : 0;
  const rr = s.avgLossTicks > 0 ? s.avgWinTicks / s.avgLossTicks : 0;

  const stoppedWithMFE = hunterTrades.filter(t =>
    t.exitReason === 'STOP_HIT' && t.maxFavorableTicks != null && t.maxFavorableTicks > 10
  );

  if (s.profitFactor < 0.5 && s.totalTrades >= 8) {
    recs.push({ id: `r${recIdx++}`, severity: 'CRITICAL',
      title: 'Profit Factor Below 0.50 — Systematically Losing',
      detail: `PF ${s.profitFactor.toFixed(2)} means for every $1 won, $${(1/s.profitFactor).toFixed(2)} is lost. Over ${s.totalTrades} trades this is not noise — the setup is broken.`,
      action: 'Archive this hunter immediately. The edge is inverted — it\'s a consistent loser. Consider flipping the direction or redesigning the entry conditions entirely.',
    });
  }

  if (stopPct >= 60) {
    recs.push({ id: `r${recIdx++}`, severity: 'CRITICAL',
      title: `${stopPct.toFixed(0)}% of Trades Hit Stop Loss`,
      detail: `${exitBreakdown.stop} of ${s.totalTrades} trades exited via stop. The entry signal is either too early (noise gets you) or the stop is too tight for this symbol's volatility.`,
      action: s.category === 'LARGE_CAP'
        ? 'Widen stopTicks by 30-50%. BTC/ETH 5m ATR is 80-150 ticks — stops under 40 ticks are inside the noise. Also consider adding a 4th confirmation condition to filter weaker signals.'
        : s.category === 'MEME_HIGH_BETA'
        ? 'MEME_HIGH_BETA pairs need wider stops. Widen stopTicks by 40-60%. Consider switching to MACD_CROSS (event) instead of MACD_HISTOGRAM (state) for cleaner entries.'
        : 'Widen stopTicks by 25-40% for this MID_CAP pair. Also verify that trailingStopTicks exceeds the category floor (8 ticks for MID_CAP).',
    });
  } else if (stopPct >= 45) {
    recs.push({ id: `r${recIdx++}`, severity: 'HIGH',
      title: `${stopPct.toFixed(0)}% Stop Rate — Entry Timing Issue`,
      detail: `Nearly half of trades hit the stop before reaching any target. The entry is likely firing during choppy/ranging conditions rather than at true momentum inflection points.`,
      action: 'Add a trend direction gate (EMA_CROSS_921 or ATR_TREND_DIRECTION) to filter entries that go against the prevailing trend. Consider requiring MACD_CROSS event instead of MACD_HISTOGRAM state.',
    });
  }

  if (rr > 0 && rr < 0.8 && s.wins > 0 && s.losses > 0) {
    recs.push({ id: `r${recIdx++}`, severity: 'HIGH',
      title: `Bad Risk:Reward — Winners Avg ${s.avgWinTicks.toFixed(0)}tk vs Losers ${s.avgLossTicks.toFixed(0)}tk`,
      detail: `R:R ratio is ${rr.toFixed(2)}:1. Winning trades capture ${s.avgWinTicks.toFixed(0)} ticks but losing trades give back ${s.avgLossTicks.toFixed(0)} ticks. Even a 50% win rate bleeds money at this R:R.`,
      action: `You need R:R >= 1.5:1 to be profitable at sub-50% win rates. Either widen target1Ticks to at least ${Math.ceil(s.avgLossTicks * 1.5)} ticks, or tighten the stop to ${Math.ceil(s.avgWinTicks / 1.5)} ticks. Trail stop should lock breakeven at 1:1.`,
    });
  }

  if (stoppedWithMFE.length >= 3) {
    const avgMFE = stoppedWithMFE.reduce((sum, t) => sum + (t.maxFavorableTicks ?? 0), 0) / stoppedWithMFE.length;
    recs.push({ id: `r${recIdx++}`, severity: 'HIGH',
      title: `${stoppedWithMFE.length} Trades Went Green Then Reversed to Stop`,
      detail: `These trades reached an average peak of +${avgMFE.toFixed(0)} ticks before reversing to the stop. The entries are working — you're just not locking in profit.`,
      action: `Enable or tighten the trailing stop. Set break-even lock to trigger at +${Math.ceil(avgMFE * 0.5)} ticks (50% of avg MFE). Set trailingStopTicks to ${Math.ceil(avgMFE * 0.4)} ticks so profit is ratcheted before the reversal.`,
    });
  }

  if (aiCloserPct >= 35) {
    const aiTrades = hunterTrades.filter(t => t.exitReason === 'AI_CLOSER');
    const aiPnLs = aiTrades.map(t => deriveTradePnL(t));
    const aiLosses = aiPnLs.filter(p => p <= 0).length;
    const aiLossPct = aiTrades.length > 0 ? (aiLosses / aiTrades.length) * 100 : 0;
    recs.push({ id: `r${recIdx++}`, severity: aiLossPct >= 50 ? 'HIGH' : 'MEDIUM',
      title: `AI Closer Exiting ${aiCloserPct.toFixed(0)}% of Trades (${aiLossPct >= 50 ? 'mostly losers' : 'mixed results'})`,
      detail: `The AI Closer pulled ${exitBreakdown.aiCloser} trades early. ${aiLossPct.toFixed(0)}% of those exits were at a loss, suggesting the closer may be panic-selling normal pullbacks.`,
      action: aiLossPct >= 50
        ? 'Disable AI Closer for this hunter (set aiCloserEnabled=false). The closer is making the hunter WORSE by exiting during normal retracements.'
        : 'Raise the AI Closer confidence threshold or tighten the CLOSE_NOW penalty so it only fires on genuine trend reversals, not 1m chart noise.',
    });
  }

  if (s.avgHoldMins < 3 && s.totalTrades >= 5) {
    recs.push({ id: `r${recIdx++}`, severity: 'MEDIUM',
      title: `Ultra-Short Holds — Avg ${s.avgHoldMins.toFixed(1)} Minutes`,
      detail: `Trades are dying almost immediately. On a 5m timeframe, exiting in under 3 minutes means the price barely moved one bar before hitting the stop.`,
      action: 'The stop is likely inside the entry bar\'s range. Widen the stop by at least 50% or switch to 1m timeframe where tighter stops are proportional to the volatility.',
    });
  } else if (s.avgHoldMins > 120 && targetPct < 20) {
    recs.push({ id: `r${recIdx++}`, severity: 'MEDIUM',
      title: `Long Holds Without Hitting Target — Avg ${s.avgHoldMins.toFixed(0)}min`,
      detail: `Trades hold for ${s.avgHoldMins.toFixed(0)} minutes on average but only ${targetPct.toFixed(0)}% reach the target. The target is likely set beyond the symbol's typical move range.`,
      action: 'Reduce target1Ticks by 20-30%. A target that\'s hit more often (even if smaller) compounds better than a large target that\'s rarely reached.',
    });
  }

  if (s.direction === 'SHORT' && s.winRate < 35) {
    recs.push({ id: `r${recIdx++}`, severity: 'MEDIUM',
      title: `Short-Side Hunter at ${s.winRate.toFixed(0)}% Win Rate`,
      detail: `Crypto has a long-term bullish bias. Short hunters need stricter entry conditions because they're fighting the structural trend. A ${s.winRate.toFixed(0)}% short win rate suggests the ATR_TREND_DIRECTION BEAR gate may not be strict enough.`,
      action: 'Add or tighten the ATR_TREND_DIRECTION BEAR gate on a higher timeframe (15m or 1h). Consider requiring EMA_CROSS_2050 BELOW (death cross confirmed) before allowing short entries. Also widen the short target — shorts move faster when they work.',
    });
  }

  if (targetPct < 15 && s.totalTrades >= 5) {
    recs.push({ id: `r${recIdx++}`, severity: 'MEDIUM',
      title: `Only ${targetPct.toFixed(0)}% of Trades Hit Target`,
      detail: `The target1Ticks is likely set too aggressively for this symbol/timeframe. ${exitBreakdown.target} of ${s.totalTrades} trades made it to target.`,
      action: 'Reduce target1Ticks by 25-40%. For reference: BTC 5m = 60-100tk realistic, ETH = 40-70tk, SOL = 25-50tk, DOGE/AVAX = 15-25tk. Match the target to the symbol\'s ATR.',
    });
  }

  if (s.currentStreak <= -4) {
    recs.push({ id: `r${recIdx++}`, severity: 'HIGH',
      title: `${Math.abs(s.currentStreak)}-Trade Losing Streak — Active Bleed`,
      detail: `This hunter has lost ${Math.abs(s.currentStreak)} trades in a row. The win rate floor guardrail should have paused it at 40% — if it didn't, check that guardrails are enabled.`,
      action: 'Pause this hunter manually. Do NOT re-enable until you\'ve addressed at least one other recommendation in this list. A 4+ loss streak is not bad luck — it\'s a signal mismatch.',
    });
  }

  if (s.bestTrade > 0 && s.worstTrade < 0 && Math.abs(s.worstTrade) > s.bestTrade * 2) {
    recs.push({ id: `r${recIdx++}`, severity: 'MEDIUM',
      title: `Worst Loss ($${Math.abs(s.worstTrade).toFixed(2)}) is ${(Math.abs(s.worstTrade) / s.bestTrade).toFixed(1)}x Best Win ($${s.bestTrade.toFixed(2)})`,
      detail: `The downside tail is much larger than the upside. A single bad trade can wipe out multiple winners. This is a risk management issue, not an entry issue.`,
      action: 'Tighten the hard stop (stopTicks). Enable break-even lock if not already enabled. Consider adding a max-loss-per-trade guardrail at the account level.',
    });
  }

  let urgency: UnderperformerDiagnosis['urgency'] = 'MONITOR';
  if (recs.some(r => r.severity === 'CRITICAL')) urgency = s.profitFactor < 0.5 ? 'ARCHIVE' : 'MAJOR_SURGERY';
  else if (recs.filter(r => r.severity === 'HIGH').length >= 2) urgency = 'MAJOR_SURGERY';
  else if (recs.some(r => r.severity === 'HIGH')) urgency = 'TUNE';

  return { hunter: s, exitBreakdown, recommendations: recs, urgency };
}

// ─── AI Improvement Plan Generator ────────────────────────────────────────────

interface ParamChange {
  field: string;
  label: string;
  before: string;
  after: string;
  reason: string;
}

interface ImprovementPlan {
  hunterSetupId: string;
  changes: Partial<HunterSetup>;
  paramChanges: ParamChange[];
}

function generateImprovements(
  s: HunterStats,
  diag: UnderperformerDiagnosis,
  hunter: HunterSetup,
  hunterTrades: Trade[],
): ImprovementPlan {
  const changes: Partial<HunterSetup> = {};
  const paramChanges: ParamChange[] = [];
  const { exitBreakdown } = diag;

  const stopPct = s.totalTrades > 0 ? (exitBreakdown.stop / s.totalTrades) * 100 : 0;
  const targetPct = s.totalTrades > 0 ? (exitBreakdown.target / s.totalTrades) * 100 : 0;
  const aiCloserPct = s.totalTrades > 0 ? (exitBreakdown.aiCloser / s.totalTrades) * 100 : 0;
  const rr = s.avgLossTicks > 0 ? s.avgWinTicks / s.avgLossTicks : 0;
  const categoryFloor = s.category === 'MEME_HIGH_BETA' ? 15 : s.category === 'MID_CAP' ? 8 : 3;

  // MFE analysis
  const stoppedWithMFE = hunterTrades.filter(t =>
    t.exitReason === 'STOP_HIT' && t.maxFavorableTicks != null && t.maxFavorableTicks > 10
  );
  const avgMFE = stoppedWithMFE.length > 0
    ? stoppedWithMFE.reduce((sum, t) => sum + (t.maxFavorableTicks ?? 0), 0) / stoppedWithMFE.length
    : 0;

  // ── 1. PF < 0.5 with 8+ trades → PAUSE ──
  if (s.profitFactor < 0.5 && s.totalTrades >= 8) {
    changes.status = 'PAUSED';
    changes.pauseReason = `Win Lab: PF ${s.profitFactor.toFixed(2)} over ${s.totalTrades} trades — auto-paused`;
    paramChanges.push({
      field: 'status', label: 'Status',
      before: hunter.status, after: 'PAUSED',
      reason: `PF ${s.profitFactor.toFixed(2)} is inverted — pausing to stop the bleed`,
    });
  }

  // ── 2. High stop rate → widen stop ──
  if (stopPct >= 45) {
    const mult = stopPct >= 60 ? 1.5 : 1.35;
    const newStop = Math.ceil(hunter.stopTicks * mult);
    if (newStop !== hunter.stopTicks) {
      changes.stopTicks = newStop;
      paramChanges.push({
        field: 'stopTicks', label: 'Stop Loss (ticks)',
        before: `${hunter.stopTicks}`, after: `${newStop}`,
        reason: `${stopPct.toFixed(0)}% stop rate — widening to survive normal volatility`,
      });
    }
  }

  // ── 3. Ultra-short holds → widen stop (if not already) ──
  if (s.avgHoldMins < 3 && s.totalTrades >= 5 && !changes.stopTicks) {
    const newStop = Math.ceil(hunter.stopTicks * 1.5);
    changes.stopTicks = newStop;
    paramChanges.push({
      field: 'stopTicks', label: 'Stop Loss (ticks)',
      before: `${hunter.stopTicks}`, after: `${newStop}`,
      reason: `Avg hold ${s.avgHoldMins.toFixed(1)}min — stop is inside the entry bar's noise range`,
    });
  }

  // ── 4. R:R imbalance → widen target ──
  if (rr > 0 && rr < 0.8 && s.wins > 0 && s.losses > 0) {
    const effectiveStop = changes.stopTicks ?? hunter.stopTicks;
    const idealTarget = Math.ceil(effectiveStop * 1.8);
    const newTarget = Math.max(idealTarget, Math.ceil(s.avgLossTicks * 1.5));
    if (newTarget > hunter.target1Ticks) {
      changes.target1Ticks = newTarget;
      paramChanges.push({
        field: 'target1Ticks', label: 'Target (ticks)',
        before: `${hunter.target1Ticks}`, after: `${newTarget}`,
        reason: `R:R ${rr.toFixed(2)}:1 → widening to ${(newTarget / (changes.stopTicks ?? hunter.stopTicks)).toFixed(1)}:1`,
      });
    }
  }

  // ── 5. Low target hit rate (and no R:R fix applied) → reduce target ──
  if (targetPct < 15 && s.totalTrades >= 5 && !changes.target1Ticks) {
    const newTarget = Math.max(Math.ceil(hunter.target1Ticks * 0.7), 10);
    if (newTarget < hunter.target1Ticks) {
      changes.target1Ticks = newTarget;
      paramChanges.push({
        field: 'target1Ticks', label: 'Target (ticks)',
        before: `${hunter.target1Ticks}`, after: `${newTarget}`,
        reason: `Only ${targetPct.toFixed(0)}% of trades hit target — reducing for higher capture rate`,
      });
    }
  }

  // ── 6. Trailing stop below category floor ──
  if (hunter.trailingStopTicks > 0 && hunter.trailingStopTicks < categoryFloor) {
    const newTrail = categoryFloor + 2;
    changes.trailingStopTicks = newTrail;
    paramChanges.push({
      field: 'trailingStopTicks', label: 'Trailing Stop (ticks)',
      before: `${hunter.trailingStopTicks}`, after: `${newTrail}`,
      reason: `Trail ${hunter.trailingStopTicks}tk below ${s.category} floor (${categoryFloor}tk) — trail never fires`,
    });
  }

  // ── 7. MFE leak → tighten/add trailing stop ──
  if (stoppedWithMFE.length >= 3 && !changes.trailingStopTicks) {
    const idealTrail = Math.max(Math.ceil(avgMFE * 0.4), categoryFloor + 1);
    if (idealTrail > hunter.trailingStopTicks || hunter.trailingStopTicks === 0) {
      changes.trailingStopTicks = idealTrail;
      paramChanges.push({
        field: 'trailingStopTicks', label: 'Trailing Stop (ticks)',
        before: `${hunter.trailingStopTicks || 'OFF'}`, after: `${idealTrail}`,
        reason: `${stoppedWithMFE.length} trades peaked at +${avgMFE.toFixed(0)}tk then reversed — locking profit earlier`,
      });
    }
  }

  // ── 8. Proportional trail adjustment when stop was widened ──
  if (changes.stopTicks && !changes.trailingStopTicks && hunter.trailingStopTicks > 0) {
    const ratio = hunter.trailingStopTicks / hunter.stopTicks;
    const newTrail = Math.max(Math.ceil(changes.stopTicks * ratio), categoryFloor + 1);
    if (newTrail !== hunter.trailingStopTicks) {
      changes.trailingStopTicks = newTrail;
      paramChanges.push({
        field: 'trailingStopTicks', label: 'Trailing Stop (ticks)',
        before: `${hunter.trailingStopTicks}`, after: `${newTrail}`,
        reason: 'Scaling trail proportionally to new stop distance',
      });
    }
  }

  // ── 9. AI Closer hurting → disable ──
  if (aiCloserPct >= 35 && hunter.aiCloserEnabled) {
    const aiTrades = hunterTrades.filter(t => t.exitReason === 'AI_CLOSER');
    const aiLosses = aiTrades.filter(t => deriveTradePnL(t) <= 0).length;
    const aiLossPct = aiTrades.length > 0 ? (aiLosses / aiTrades.length) * 100 : 0;
    if (aiLossPct >= 50) {
      changes.aiCloserEnabled = false;
      paramChanges.push({
        field: 'aiCloserEnabled', label: 'AI Closer',
        before: 'ENABLED', after: 'DISABLED',
        reason: `AI Closer exits ${aiCloserPct.toFixed(0)}% of trades, ${aiLossPct.toFixed(0)}% are losers — doing more harm than good`,
      });
    }
  }

  // ── 10. target2Ticks should be ≥ target1Ticks ──
  if (changes.target1Ticks && hunter.target2Ticks > 0 && hunter.target2Ticks < (changes.target1Ticks ?? 0)) {
    const newT2 = Math.ceil((changes.target1Ticks ?? hunter.target1Ticks) * 1.5);
    changes.target2Ticks = newT2;
    paramChanges.push({
      field: 'target2Ticks', label: 'Target 2 (ticks)',
      before: `${hunter.target2Ticks}`, after: `${newT2}`,
      reason: 'Scaling T2 proportionally to new T1',
    });
  }

  return { hunterSetupId: hunter.id, changes, paramChanges };
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function WinRateLab() {
  const [trades, setTrades]   = useState<Trade[]>([]);
  const [hunters, setHunters] = useState<HunterSetup[]>([]);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied]   = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showStats, setShowStats] = useState(false);

  // ─── Underperformer Clinic state ──────────────────────────────────────────
  const [improvingId, setImprovingId] = useState<string | null>(null);
  const [improvedIds, setImprovedIds] = useState<Set<string>>(new Set());

  // ─── Leaderboard state ────────────────────────────────────────────────────
  const [leaderSort, setLeaderSort] = useState<LeaderSort>('composite');
  const [leaderShowAll, setLeaderShowAll] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ts, hs] = await Promise.all([
        api.getTrades(),
        api.getHunters().then(r => r.data),
      ]);
      setTrades(ts);
      setHunters(hs);
    } catch (e: any) {
      toast.error(`Failed to load data: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const stats = computeHunterStats(trades.filter(t =>
    t.setupUsed && !t.setupUsed.startsWith('SMOKE_'),
  ));

  const totalTrades = stats.reduce((s, h) => s + h.totalTrades, 0);
  const overallWinRate = totalTrades > 0
    ? (stats.reduce((s, h) => s + h.wins, 0) / totalTrades) * 100
    : 0;
  const overallPnL = stats.reduce((s, h) => s + h.totalPnL, 0);
  const totalPF = (() => {
    const wins  = stats.reduce((s, h) => s + h.wins * Math.abs(h.avgWinTicks), 0);
    const losses = stats.reduce((s, h) => s + h.losses * Math.abs(h.avgLossTicks), 0);
    return losses > 0 ? wins / losses : wins > 0 ? 99 : 0;
  })();

  const applyUpgrades = async () => {
    setApplying(true);
    try {
      const result = await api.resetHuntersToDefaults();
      setApplied(true);
      toast.success(`✅ v9 Fleet Deployed — ${result.defaultHunters} hunters active (32 total: 20×5m + 12×1m scalpers), maxConcurrent→6`, { duration: 8000 });
    } catch (e: any) {
      toast.error(`Failed to apply upgrades: ${e.message}`);
    } finally {
      setApplying(false);
    }
  };

  const criticalCount = IMPROVEMENTS.filter(i => i.severity === 'CRITICAL').length;
  const highCount     = IMPROVEMENTS.filter(i => i.severity === 'HIGH').length;

  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto">

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <FlaskConical className="w-5 h-5 text-violet-600" />
            <h1 className="text-xl font-bold text-gray-900">Win Rate Lab</h1>
            <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 border border-emerald-200 rounded text-xs font-semibold">
              v9 Scalp Expansion
            </span>
            <span className="px-2 py-0.5 bg-violet-100 text-violet-700 border border-violet-200 rounded text-xs font-semibold">
              v8 Signal Quality
            </span>
          </div>
          <p className="text-sm text-gray-500 mt-0.5">
            v9: {V9_CHANGES.length} fleet expansions (32 hunters, 1m tier, 6 concurrent) · v8: {IMPROVEMENTS.length} signal quality fixes ({criticalCount} critical bugs, {highCount} high-priority)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={loadData}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={applyUpgrades}
            disabled={applying || applied}
            className={`flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
              applied
                ? 'bg-emerald-100 text-emerald-700 border border-emerald-200 cursor-default'
                : 'bg-violet-600 hover:bg-violet-700 text-white disabled:opacity-50'
            }`}
          >
            {applied ? (
              <><CheckCircle2 className="w-4 h-4" /> v9 Applied</>
            ) : applying ? (
              <><RefreshCw className="w-4 h-4 animate-spin" /> Applying…</>
            ) : (
              <><Sparkles className="w-4 h-4" /> Apply v9 Upgrades</>
            )}
          </button>
        </div>
      </div>

      {/* Overall performance summary */}
      {!loading && (
        <div className="grid grid-cols-4 gap-3">
          {[
            { label: 'Total Trades', value: totalTrades.toString(), icon: BarChart3, color: 'text-gray-700' },
            {
              label: 'Win Rate',
              value: totalTrades > 0 ? `${overallWinRate.toFixed(1)}%` : '—',
              icon: Target,
              color: overallWinRate >= 50 ? 'text-emerald-600' : overallWinRate >= 40 ? 'text-amber-600' : 'text-red-600',
            },
            {
              label: 'Profit Factor',
              value: totalTrades > 0 ? totalPF.toFixed(2) : '—',
              icon: Activity,
              color: totalPF >= 1.5 ? 'text-emerald-600' : totalPF >= 1 ? 'text-amber-600' : 'text-red-600',
            },
            {
              label: 'Net P&L',
              value: totalTrades > 0 ? `${overallPnL >= 0 ? '+' : ''}$${overallPnL.toFixed(2)}` : '—',
              icon: Award,
              color: overallPnL >= 0 ? 'text-emerald-600' : 'text-red-600',
            },
          ].map(({ label, value, icon: Icon, color }) => (
            <div key={label} className="bg-white border border-gray-200 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Icon className="w-3.5 h-3.5 text-gray-400" />
                <span className="text-xs text-gray-500">{label}</span>
              </div>
              <div className={`text-2xl font-bold ${color}`}>{value}</div>
              {label === 'Win Rate' && totalTrades >= 5 && (
                <div className={`text-[10px] mt-0.5 ${overallWinRate >= 50 ? 'text-emerald-600' : 'text-amber-600'}`}>
                  {overallWinRate >= 50 ? '✅ Above 50% target' : '⚠ Below 50% — fleet adjustments needed'}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          SESSION ANALYSIS — Time-of-day win rate breakdown
          ═══════════════════════════════════════════════════════════════════════ */}
      {!loading && totalTrades > 0 && (() => {
        const filteredTrades = trades.filter(t => t.setupUsed && !t.setupUsed.startsWith('SMOKE_'));
        const sessionStats = computeSessionStats(filteredTrades);
        const bestSession = [...sessionStats].filter(s => s.totalTrades >= 3).sort((a, b) => b.winRate - a.winRate)[0];
        const worstSession = [...sessionStats].filter(s => s.totalTrades >= 3).sort((a, b) => a.winRate - b.winRate)[0];
        const mostProfitable = [...sessionStats].filter(s => s.totalTrades >= 1).sort((a, b) => b.totalPnL - a.totalPnL)[0];
        const maxTrades = Math.max(...sessionStats.map(s => s.totalTrades), 1);

        return (
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 bg-gradient-to-r from-violet-50 via-blue-50 to-indigo-50 border-b border-violet-100">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-violet-100 rounded-lg border border-violet-200">
                    <Clock className="w-4 h-4 text-violet-600" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-gray-900">Session Analysis — Time-of-Day Performance</h2>
                    <p className="text-[10px] text-gray-500">
                      All times in Eastern Time (ET) · {filteredTrades.length} total trades analyzed across 5 market sessions
                    </p>
                  </div>
                </div>
                {bestSession && worstSession && bestSession.id !== worstSession.id && (
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-emerald-600 font-bold flex items-center gap-1">
                      <TrendingUp className="w-3 h-3" /> Best: {bestSession.shortLabel} ({bestSession.winRate.toFixed(0)}%)
                    </span>
                    <span className="text-red-500 font-bold flex items-center gap-1">
                      <TrendingDown className="w-3 h-3" /> Worst: {worstSession.shortLabel} ({worstSession.winRate.toFixed(0)}%)
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Session Cards */}
            <div className="p-4 grid grid-cols-1 md:grid-cols-5 gap-3">
              {sessionStats.map(sess => {
                const SessIcon = sess.icon;
                const isBest = bestSession?.id === sess.id && sess.totalTrades >= 3;
                const isWorst = worstSession?.id === sess.id && sess.totalTrades >= 3 && bestSession?.id !== worstSession?.id;
                const volumePct = (sess.totalTrades / maxTrades) * 100;

                return (
                  <div
                    key={sess.id}
                    className={`rounded-xl border p-3 transition-all ${
                      isBest ? 'ring-2 ring-emerald-300/50 border-emerald-300 bg-emerald-50/50' :
                      isWorst ? 'ring-2 ring-red-200/50 border-red-200 bg-red-50/30' :
                      `${sess.borderColor} ${sess.bgColor}/30`
                    }`}
                  >
                    {/* Session Header */}
                    <div className="flex items-center gap-2 mb-2.5">
                      <div className={`p-1.5 rounded-lg ${sess.bgColor} border ${sess.borderColor}`}>
                        <SessIcon className={`w-3.5 h-3.5 ${sess.color}`} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-xs text-gray-800 truncate">{sess.shortLabel}</span>
                          {isBest && (
                            <span className="text-[8px] font-bold px-1 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200 whitespace-nowrap">BEST</span>
                          )}
                          {isWorst && (
                            <span className="text-[8px] font-bold px-1 py-0.5 rounded bg-red-100 text-red-600 border border-red-200 whitespace-nowrap">WORST</span>
                          )}
                        </div>
                        <span className="text-[9px] text-gray-400">{sess.hours}</span>
                      </div>
                    </div>

                    {sess.totalTrades === 0 ? (
                      <div className="text-center py-4">
                        <span className="text-[10px] text-gray-300">No trades</span>
                      </div>
                    ) : (
                      <>
                        {/* Win Rate - Hero Number */}
                        <div className="text-center mb-2">
                          <div className={`text-2xl font-black tabular-nums ${
                            sess.winRate >= 55 ? 'text-emerald-600' :
                            sess.winRate >= 45 ? 'text-amber-600' :
                            'text-red-500'
                          }`}>
                            {sess.winRate.toFixed(0)}%
                          </div>
                          <div className="text-[9px] text-gray-400">Win Rate</div>
                        </div>

                        {/* Win/Loss Bar */}
                        <div className="mb-2.5">
                          <div className="h-2 rounded-full bg-gray-200 overflow-hidden flex">
                            {sess.wins > 0 && (
                              <div
                                className="h-full bg-emerald-500 rounded-l-full"
                                style={{ width: `${(sess.wins / sess.totalTrades) * 100}%` }}
                              />
                            )}
                            {sess.losses > 0 && (
                              <div
                                className="h-full bg-red-400 rounded-r-full"
                                style={{ width: `${(sess.losses / sess.totalTrades) * 100}%` }}
                              />
                            )}
                          </div>
                          <div className="flex justify-between mt-0.5">
                            <span className="text-[8px] text-emerald-600 font-bold">{sess.wins}W</span>
                            <span className="text-[8px] text-red-500 font-bold">{sess.losses}L</span>
                          </div>
                        </div>

                        {/* Stats Grid */}
                        <div className="space-y-1.5 text-[10px]">
                          <div className="flex justify-between">
                            <span className="text-gray-400">Trades</span>
                            <span className="font-bold text-gray-700">{sess.totalTrades}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">Net P&L</span>
                            <span className={`font-bold ${sess.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                              {sess.totalPnL >= 0 ? '+' : ''}${sess.totalPnL.toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">Avg P&L</span>
                            <span className={`font-bold ${sess.avgPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                              {sess.avgPnL >= 0 ? '+' : ''}${sess.avgPnL.toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">PF</span>
                            <span className={`font-bold ${
                              sess.profitFactor >= 1.5 ? 'text-emerald-600' :
                              sess.profitFactor >= 1 ? 'text-amber-600' : 'text-red-500'
                            }`}>
                              {sess.profitFactor >= 99 ? '\u221E' : sess.profitFactor.toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">Avg Hold</span>
                            <span className="font-mono text-gray-600">{sess.avgHoldMins.toFixed(0)}m</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">Best</span>
                            <span className="font-mono text-emerald-600">
                              {sess.bestTrade > 0 ? `+$${sess.bestTrade.toFixed(2)}` : '\u2014'}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-400">Worst</span>
                            <span className="font-mono text-red-500">
                              {sess.worstTrade < 0 ? `-$${Math.abs(sess.worstTrade).toFixed(2)}` : '\u2014'}
                            </span>
                          </div>
                        </div>

                        {/* Volume bar (relative to busiest session) */}
                        <div className="mt-2">
                          <div className="h-1 rounded-full bg-gray-100 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-violet-400/50"
                              style={{ width: `${volumePct}%` }}
                            />
                          </div>
                          <div className="text-[8px] text-gray-300 text-center mt-0.5">
                            {((sess.totalTrades / filteredTrades.length) * 100).toFixed(0)}% of volume
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Comparison Table */}
            <div className="overflow-x-auto border-t border-gray-100">
              <table className="w-full text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    {['Session', 'Time (ET)', 'Trades', 'W/L', 'Win%', 'Net P&L', 'Avg P&L', 'PF', 'Avg Hold', 'Best', 'Worst'].map(h => (
                      <th key={h} className="px-3 py-2 text-left text-[10px] font-bold text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {sessionStats.map(sess => {
                    const SessIcon = sess.icon;
                    const isBest = bestSession?.id === sess.id && sess.totalTrades >= 3;
                    const isWorst = worstSession?.id === sess.id && sess.totalTrades >= 3 && bestSession?.id !== worstSession?.id;
                    return (
                      <tr key={sess.id} className={`transition-colors ${
                        isBest ? 'bg-emerald-50/50' : isWorst ? 'bg-red-50/30' : 'hover:bg-gray-50'
                      }`}>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <SessIcon className={`w-3.5 h-3.5 ${sess.color}`} />
                            <span className="font-semibold text-gray-800">{sess.shortLabel}</span>
                            {isBest && <span className="text-[8px] font-bold text-emerald-600 bg-emerald-100 px-1 rounded">BEST</span>}
                            {isWorst && <span className="text-[8px] font-bold text-red-500 bg-red-100 px-1 rounded">WORST</span>}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-gray-500 font-mono whitespace-nowrap">{sess.hours}</td>
                        <td className="px-3 py-2 font-bold text-gray-700">{sess.totalTrades}</td>
                        <td className="px-3 py-2 font-mono text-gray-600">{sess.wins}/{sess.losses}</td>
                        <td className={`px-3 py-2 font-bold ${
                          sess.totalTrades === 0 ? 'text-gray-300' :
                          sess.winRate >= 55 ? 'text-emerald-600' :
                          sess.winRate >= 45 ? 'text-amber-600' : 'text-red-500'
                        }`}>
                          {sess.totalTrades > 0 ? `${sess.winRate.toFixed(1)}%` : '\u2014'}
                        </td>
                        <td className={`px-3 py-2 font-bold ${sess.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                          {sess.totalTrades > 0 ? `${sess.totalPnL >= 0 ? '+' : ''}$${sess.totalPnL.toFixed(2)}` : '\u2014'}
                        </td>
                        <td className={`px-3 py-2 font-bold ${sess.avgPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                          {sess.totalTrades > 0 ? `${sess.avgPnL >= 0 ? '+' : ''}$${sess.avgPnL.toFixed(2)}` : '\u2014'}
                        </td>
                        <td className={`px-3 py-2 font-bold ${
                          sess.totalTrades === 0 ? 'text-gray-300' :
                          sess.profitFactor >= 1.5 ? 'text-emerald-600' :
                          sess.profitFactor >= 1 ? 'text-amber-600' : 'text-red-500'
                        }`}>
                          {sess.totalTrades > 0 ? (sess.profitFactor >= 99 ? '\u221E' : sess.profitFactor.toFixed(2)) : '\u2014'}
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-500">
                          {sess.totalTrades > 0 ? `${sess.avgHoldMins.toFixed(0)}m` : '\u2014'}
                        </td>
                        <td className="px-3 py-2 font-mono text-emerald-600">
                          {sess.bestTrade > 0 ? `+$${sess.bestTrade.toFixed(2)}` : '\u2014'}
                        </td>
                        <td className="px-3 py-2 font-mono text-red-500">
                          {sess.worstTrade < 0 ? `-$${Math.abs(sess.worstTrade).toFixed(2)}` : '\u2014'}
                        </td>
                      </tr>
                    );
                  })}
                  {/* Totals row */}
                  <tr className="bg-gray-50 font-bold border-t border-gray-200">
                    <td className="px-3 py-2 text-gray-700" colSpan={2}>ALL SESSIONS</td>
                    <td className="px-3 py-2 text-gray-700">{filteredTrades.length}</td>
                    <td className="px-3 py-2 font-mono text-gray-600">
                      {sessionStats.reduce((s, x) => s + x.wins, 0)}/{sessionStats.reduce((s, x) => s + x.losses, 0)}
                    </td>
                    <td className={`px-3 py-2 ${overallWinRate >= 50 ? 'text-emerald-600' : 'text-red-500'}`}>
                      {overallWinRate.toFixed(1)}%
                    </td>
                    <td className={`px-3 py-2 ${overallPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                      {overallPnL >= 0 ? '+' : ''}${overallPnL.toFixed(2)}
                    </td>
                    <td className={`px-3 py-2 ${overallPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                      {filteredTrades.length > 0 ? `${(overallPnL / filteredTrades.length) >= 0 ? '+' : ''}$${(overallPnL / filteredTrades.length).toFixed(2)}` : '\u2014'}
                    </td>
                    <td className={`px-3 py-2 ${totalPF >= 1 ? 'text-emerald-600' : 'text-red-500'}`}>
                      {totalPF >= 99 ? '\u221E' : totalPF.toFixed(2)}
                    </td>
                    <td className="px-3 py-2" colSpan={3}></td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Insight Box */}
            {bestSession && bestSession.totalTrades >= 3 && worstSession && worstSession.totalTrades >= 3 && bestSession.id !== worstSession.id && (
              <div className="px-4 py-3 bg-gradient-to-r from-violet-50 to-blue-50 border-t border-violet-100">
                <div className="flex items-start gap-2">
                  <Lightbulb className="w-4 h-4 text-violet-500 flex-shrink-0 mt-0.5" />
                  <div className="text-xs text-gray-700 space-y-1">
                    <p className="font-semibold text-violet-800">Session Intelligence</p>
                    <p>
                      Your <strong className="text-emerald-700">{bestSession.label}</strong> ({bestSession.hours}) has a{' '}
                      <strong className="text-emerald-700">{bestSession.winRate.toFixed(0)}% win rate</strong> across {bestSession.totalTrades} trades
                      with a PF of {bestSession.profitFactor >= 99 ? '\u221E' : bestSession.profitFactor.toFixed(2)}
                      {bestSession.totalPnL > 0 && <> and net P&L of <strong className="text-emerald-700">+${bestSession.totalPnL.toFixed(2)}</strong></>}.
                    </p>
                    <p>
                      Your <strong className="text-red-600">{worstSession.label}</strong> ({worstSession.hours}) has only a{' '}
                      <strong className="text-red-600">{worstSession.winRate.toFixed(0)}% win rate</strong> across {worstSession.totalTrades} trades
                      {worstSession.totalPnL < 0 && <> with a net loss of <strong className="text-red-600">-${Math.abs(worstSession.totalPnL).toFixed(2)}</strong></>}.
                    </p>
                    {bestSession.winRate - worstSession.winRate >= 15 && (
                      <p className="font-semibold text-violet-700 mt-1">
                        {bestSession.winRate - worstSession.winRate >= 25
                          ? `A ${(bestSession.winRate - worstSession.winRate).toFixed(0)}pp spread is massive. Consider restricting trading hours to ${bestSession.shortLabel} and ${
                              sessionStats.filter(s => s.totalTrades >= 3 && s.winRate >= 50 && s.id !== bestSession.id).map(s => s.shortLabel).join(', ') || 'Pre-Market'
                            } only.`
                          : `A ${(bestSession.winRate - worstSession.winRate).toFixed(0)}pp spread is significant. Monitor the ${worstSession.shortLabel} session closely — it may be dragging overall performance.`}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* ═══════════════════════════════════════════════════════════════════════
          HUNTER LEADERBOARD — Top performing bots ranked by composite score
          ═══════════════════════════════════════════════════════════════════════ */}
      {!loading && (() => {
        const qualified = stats.filter(s => s.totalTrades >= 3);
        const sortFns: Record<string, (a: HunterStats, b: HunterStats) => number> = {
          composite:    (a, b) => b.compositeScore - a.compositeScore,
          winRate:      (a, b) => b.winRate - a.winRate || b.compositeScore - a.compositeScore,
          pnl:          (a, b) => b.totalPnL - a.totalPnL || b.compositeScore - a.compositeScore,
          profitFactor: (a, b) => (b.profitFactor === 99 ? 2.5 : b.profitFactor) - (a.profitFactor === 99 ? 2.5 : a.profitFactor) || b.compositeScore - a.compositeScore,
          trades:       (a, b) => b.totalTrades - a.totalTrades || b.compositeScore - a.compositeScore,
        };
        const sorted = [...qualified].sort(sortFns[leaderSort] ?? sortFns.composite);
        const displayed = leaderShowAll ? sorted : sorted.slice(0, 10);
        const medalColors = ['text-yellow-500', 'text-gray-400', 'text-amber-600'];
        const medalBgs = ['bg-yellow-50 border-yellow-200', 'bg-gray-50 border-gray-200', 'bg-amber-50 border-amber-200'];
        const sortOptions: { key: string; label: string }[] = [
          { key: 'composite', label: 'Score' },
          { key: 'pnl', label: 'P&L' },
          { key: 'winRate', label: 'Win%' },
          { key: 'profitFactor', label: 'PF' },
          { key: 'trades', label: 'Volume' },
        ];

        return (
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 bg-gradient-to-r from-amber-50 via-yellow-50 to-orange-50 border-b border-amber-100">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-yellow-100 rounded-lg border border-yellow-200">
                    <Trophy className="w-4 h-4 text-yellow-600" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-gray-900">Hunter Leaderboard</h2>
                    <p className="text-[10px] text-gray-500">
                      {qualified.length} bots qualified (3+ trades) · Ranked by composite score (40% WR + 30% PF + 20% P&L + 10% volume)
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-gray-400 mr-1">Sort:</span>
                  {sortOptions.map(opt => (
                    <button
                      key={opt.key}
                      onClick={() => setLeaderSort(opt.key as any)}
                      className={`px-2 py-1 text-[10px] font-semibold rounded transition-colors ${
                        leaderSort === opt.key
                          ? 'bg-amber-100 text-amber-800 border border-amber-300'
                          : 'text-gray-500 hover:bg-gray-100 border border-transparent'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {qualified.length === 0 ? (
              <div className="py-10 text-center">
                <Trophy className="w-8 h-8 text-gray-200 mx-auto mb-2" />
                <p className="text-sm text-gray-400">No bots qualified yet</p>
                <p className="text-[10px] text-gray-300 mt-1">Hunters need at least 3 completed trades to appear on the leaderboard</p>
              </div>
            ) : (
              <>
                {/* Podium — Top 3 cards */}
                {sorted.length >= 1 && (
                  <div className={`px-4 py-4 grid gap-3 border-b border-gray-100 ${sorted.length >= 3 ? 'grid-cols-3' : sorted.length === 2 ? 'grid-cols-2' : 'grid-cols-1 max-w-xs'}`}>
                    {sorted.slice(0, 3).map((s, idx) => {
                      const MedalIcon = idx === 0 ? Crown : Medal;
                      const grade = gradeFromStats(s);
                      return (
                        <div key={s.hunterId} className={`rounded-xl border p-3 ${medalBgs[idx] ?? 'bg-gray-50 border-gray-200'} ${idx === 0 ? 'ring-2 ring-yellow-300/50' : ''}`}>
                          <div className="flex items-center gap-2 mb-2">
                            <MedalIcon className={`w-5 h-5 ${medalColors[idx] ?? 'text-gray-400'}`} />
                            <span className="text-lg font-black text-gray-800">#{idx + 1}</span>
                            <span className={`ml-auto px-1.5 py-0.5 rounded text-[10px] font-bold ${grade.bg} ${grade.text}`}>{grade.grade}</span>
                          </div>
                          <div className="font-semibold text-sm text-gray-900 truncate mb-0.5" title={s.hunterName}>{s.hunterName}</div>
                          <div className="flex items-center gap-1.5 text-[10px] text-gray-500 mb-2">
                            <span className="font-mono">{s.symbol.replace('-USD', '')}</span>
                            <span className={`px-1 py-px rounded font-bold ${s.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              {s.direction === 'LONG' ? '▲ L' : '▼ S'}
                            </span>
                            {s.currentStreak > 0 && (
                              <span className="flex items-center gap-0.5 text-orange-600 font-bold">
                                <Flame className="w-3 h-3" />{s.currentStreak}W
                              </span>
                            )}
                            {s.currentStreak < 0 && (
                              <span className="flex items-center gap-0.5 text-blue-500 font-bold">
                                <Snowflake className="w-3 h-3" />{Math.abs(s.currentStreak)}L
                              </span>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                            <div className="text-gray-500">Score</div>
                            <div className="text-right font-bold text-amber-700">{s.compositeScore.toFixed(1)}</div>
                            <div className="text-gray-500">Win Rate</div>
                            <div className={`text-right font-bold ${s.winRate >= 50 ? 'text-emerald-600' : s.winRate >= 40 ? 'text-amber-600' : 'text-red-500'}`}>{s.winRate.toFixed(0)}%</div>
                            <div className="text-gray-500">P&L</div>
                            <div className={`text-right font-bold ${s.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>{s.totalPnL >= 0 ? '+' : ''}${s.totalPnL.toFixed(2)}</div>
                            <div className="text-gray-500">PF</div>
                            <div className={`text-right font-bold ${s.profitFactor >= 1.5 ? 'text-emerald-600' : s.profitFactor >= 1 ? 'text-amber-600' : 'text-red-500'}`}>{s.profitFactor >= 99 ? '\u221E' : s.profitFactor.toFixed(2)}</div>
                            <div className="text-gray-500">Trades</div>
                            <div className="text-right font-mono text-gray-700">{s.wins}W/{s.losses}L</div>
                            <div className="text-gray-500">Avg Hold</div>
                            <div className="text-right font-mono text-gray-700">{s.avgHoldMins.toFixed(0)}m</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Full ranked table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 border-b border-gray-100">
                      <tr>
                        {['#', 'Hunter', 'Pair', 'Dir', 'Score', 'Win%', 'P.Factor', 'Net P&L', 'W/L', 'Streak', 'Best', 'Worst', 'Hold', 'Grade'].map(h => (
                          <th key={h} className="px-2 py-2 text-left text-[10px] font-bold text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50">
                      {displayed.map((s, idx) => {
                        const grade = gradeFromStats(s);
                        const isTop3 = idx < 3;
                        return (
                          <tr key={s.hunterId} className={`transition-colors ${isTop3 ? 'bg-amber-50/30' : idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/30'} hover:bg-amber-50/50`}>
                            <td className="px-2 py-2">
                              <span className={`font-black ${isTop3 ? 'text-amber-600' : 'text-gray-400'}`}>{idx + 1}</span>
                            </td>
                            <td className="px-2 py-2">
                              <span className="font-semibold text-gray-800 whitespace-nowrap" title={s.hunterName}>
                                {s.hunterName.length > 26 ? s.hunterName.slice(0, 24) + '\u2026' : s.hunterName}
                              </span>
                            </td>
                            <td className="px-2 py-2 font-mono text-gray-600">{s.symbol.replace('-USD', '')}</td>
                            <td className="px-2 py-2">
                              <span className={`px-1 py-0.5 rounded text-[10px] font-bold ${s.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                {s.direction === 'LONG' ? '▲' : '▼'}
                              </span>
                            </td>
                            <td className="px-2 py-2">
                              <div className="flex items-center gap-1.5">
                                <div className="w-10 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${s.compositeScore >= 70 ? 'bg-emerald-500' : s.compositeScore >= 50 ? 'bg-amber-400' : 'bg-red-400'}`}
                                    style={{ width: `${Math.min(s.compositeScore, 100)}%` }}
                                  />
                                </div>
                                <span className="font-bold text-gray-700 w-6 text-right">{s.compositeScore.toFixed(0)}</span>
                              </div>
                            </td>
                            <td className={`px-2 py-2 font-bold ${s.winRate >= 50 ? 'text-emerald-600' : s.winRate >= 40 ? 'text-amber-600' : 'text-red-500'}`}>
                              {s.winRate.toFixed(0)}%
                            </td>
                            <td className={`px-2 py-2 font-bold ${s.profitFactor >= 1.5 ? 'text-emerald-600' : s.profitFactor >= 1 ? 'text-amber-600' : 'text-red-500'}`}>
                              {s.profitFactor >= 99 ? '\u221E' : s.profitFactor.toFixed(2)}
                            </td>
                            <td className={`px-2 py-2 font-bold ${s.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                              {s.totalPnL >= 0 ? '+' : ''}${s.totalPnL.toFixed(2)}
                            </td>
                            <td className="px-2 py-2 font-mono text-gray-600">{s.wins}/{s.losses}</td>
                            <td className="px-2 py-2">
                              {s.currentStreak > 0 ? (
                                <span className="flex items-center gap-0.5 text-orange-600 font-bold whitespace-nowrap">
                                  <Flame className="w-3 h-3" />{s.currentStreak}W
                                </span>
                              ) : s.currentStreak < 0 ? (
                                <span className="flex items-center gap-0.5 text-blue-500 font-bold whitespace-nowrap">
                                  <Snowflake className="w-3 h-3" />{Math.abs(s.currentStreak)}L
                                </span>
                              ) : (
                                <span className="text-gray-300">\u2014</span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-emerald-600 font-mono">
                              {s.bestTrade > 0 ? `+$${s.bestTrade.toFixed(2)}` : '\u2014'}
                            </td>
                            <td className="px-2 py-2 text-red-500 font-mono">
                              {s.worstTrade < 0 ? `-$${Math.abs(s.worstTrade).toFixed(2)}` : '\u2014'}
                            </td>
                            <td className="px-2 py-2 text-gray-500 font-mono">{s.avgHoldMins.toFixed(0)}m</td>
                            <td className="px-2 py-2">
                              <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${grade.bg} ${grade.text}`}>{grade.grade}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Show all / collapse */}
                {sorted.length > 10 && (
                  <div className="px-4 py-2.5 border-t border-gray-100 bg-gray-50">
                    <button
                      onClick={() => setLeaderShowAll(!leaderShowAll)}
                      className="text-xs text-amber-700 font-semibold hover:text-amber-800 flex items-center gap-1 mx-auto"
                    >
                      {leaderShowAll ? (
                        <><ChevronDown className="w-3.5 h-3.5" /> Show Top 10 Only</>
                      ) : (
                        <><ChevronRight className="w-3.5 h-3.5" /> Show All {sorted.length} Bots</>
                      )}
                    </button>
                  </div>
                )}

                {/* Bottom stats stripe */}
                <div className="px-4 py-2.5 border-t border-gray-100 bg-gradient-to-r from-emerald-50 to-blue-50 flex items-center gap-6 text-[10px] flex-wrap">
                  <div className="flex items-center gap-1.5 text-emerald-700 font-semibold">
                    <TrendingUp className="w-3 h-3" />
                    Top Earner: {(() => {
                      const byPnl = [...sorted].sort((a, b) => b.totalPnL - a.totalPnL);
                      return byPnl.length > 0 ? `${byPnl[0].hunterName} (+$${byPnl[0].totalPnL.toFixed(2)})` : '\u2014';
                    })()}
                  </div>
                  <div className="flex items-center gap-1.5 text-orange-600 font-semibold">
                    <Flame className="w-3 h-3" />
                    Hottest Streak: {(() => {
                      const best = [...sorted].reduce((a, b) => b.currentStreak > a.currentStreak ? b : a, sorted[0]);
                      return best && best.currentStreak > 0 ? `${best.hunterName} (${best.currentStreak}W)` : 'None';
                    })()}
                  </div>
                  <div className="flex items-center gap-1.5 text-violet-600 font-semibold">
                    <Target className="w-3 h-3" />
                    Highest WR: {(() => {
                      const best = [...sorted].reduce((a, b) => b.winRate > a.winRate ? b : a, sorted[0]);
                      return best ? `${best.hunterName} (${best.winRate.toFixed(0)}%)` : '\u2014';
                    })()}
                  </div>
                </div>
              </>
            )}
          </div>
        );
      })()}

      {/* ═══════════════════════════════════════════════════════════════════════
          UNDERPERFORMER CLINIC — Diagnose and fix losing hunters
          ═══════════════════════════════════════════════════════════════════════ */}
      {!loading && (() => {
        const filteredTrades = trades.filter(t => t.setupUsed && !t.setupUsed.startsWith('SMOKE_'));
        const underperformers = stats
          .filter(s => s.winRate < 50 && s.totalTrades >= 5)
          .sort((a, b) => a.winRate - b.winRate);

        if (underperformers.length === 0) return null;

        // Build trade lookup by setupUsed
        const tradesBySetup = new Map<string, Trade[]>();
        for (const t of filteredTrades) {
          const key = t.setupUsed ?? 'unknown';
          if (!tradesBySetup.has(key)) tradesBySetup.set(key, []);
          tradesBySetup.get(key)!.push(t);
        }

        const diagnoses = underperformers.map(s =>
          diagnoseUnderperformer(s, tradesBySetup.get(s.hunterId) ?? [])
        );

        const urgencyConfig: Record<string, { label: string; bg: string; text: string; border: string; icon: React.ElementType }> = {
          ARCHIVE:       { label: 'ARCHIVE',       bg: 'bg-red-100',    text: 'text-red-700',    border: 'border-red-300',    icon: CircleSlash },
          MAJOR_SURGERY: { label: 'MAJOR SURGERY', bg: 'bg-orange-100', text: 'text-orange-700', border: 'border-orange-300', icon: OctagonAlert },
          TUNE:          { label: 'NEEDS TUNING',  bg: 'bg-amber-100',  text: 'text-amber-700',  border: 'border-amber-300',  icon: Wrench },
          MONITOR:       { label: 'MONITOR',       bg: 'bg-blue-100',   text: 'text-blue-700',   border: 'border-blue-300',   icon: Activity },
        };

        const recSevConfig: Record<string, { bg: string; text: string; border: string; icon: React.ElementType }> = {
          CRITICAL: { bg: 'bg-red-50',    text: 'text-red-700',    border: 'border-red-200',    icon: XCircle },
          HIGH:     { bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', icon: AlertTriangle },
          MEDIUM:   { bg: 'bg-amber-50',  text: 'text-amber-700',  border: 'border-amber-200',  icon: Info },
          INFO:     { bg: 'bg-blue-50',   text: 'text-blue-700',   border: 'border-blue-200',   icon: Info },
        };

        const archiveCount = diagnoses.filter(d => d.urgency === 'ARCHIVE').length;
        const surgeryCount = diagnoses.filter(d => d.urgency === 'MAJOR_SURGERY').length;
        const totalRecs = diagnoses.reduce((sum, d) => sum + d.recommendations.length, 0);

        return (
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 bg-gradient-to-r from-red-50 via-orange-50 to-amber-50 border-b border-red-100">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-red-100 rounded-lg border border-red-200">
                    <Stethoscope className="w-4 h-4 text-red-600" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-gray-900">Underperformer Clinic</h2>
                    <p className="text-[10px] text-gray-500">
                      {underperformers.length} hunter{underperformers.length !== 1 ? 's' : ''} below 50% win rate (5+ trades) · {totalRecs} optimization{totalRecs !== 1 ? 's' : ''} identified
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[10px]">
                  {archiveCount > 0 && (
                    <span className="flex items-center gap-1 px-2 py-1 rounded-full bg-red-100 text-red-700 font-bold border border-red-200">
                      <CircleSlash className="w-3 h-3" /> {archiveCount} Archive
                    </span>
                  )}
                  {surgeryCount > 0 && (
                    <span className="flex items-center gap-1 px-2 py-1 rounded-full bg-orange-100 text-orange-700 font-bold border border-orange-200">
                      <OctagonAlert className="w-3 h-3" /> {surgeryCount} Surgery
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Diagnosis Cards */}
            <div className="divide-y divide-gray-100">
              {diagnoses.map(diag => {
                const { hunter: h, exitBreakdown: ex, recommendations: recs, urgency } = diag;
                const urg = urgencyConfig[urgency];
                const UrgIcon = urg.icon;
                const grade = gradeFromStats(h);
                const rr = h.avgLossTicks > 0 ? h.avgWinTicks / h.avgLossTicks : 0;

                return (
                  <div key={h.hunterId} className="p-4">
                    {/* Hunter Identity Bar */}
                    <div className="flex items-center gap-3 mb-3 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-1 rounded-lg text-[10px] font-black ${urg.bg} ${urg.text} border ${urg.border} flex items-center gap-1`}>
                          <UrgIcon className="w-3 h-3" /> {urg.label}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${grade.bg} ${grade.text}`}>{grade.grade}</span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="font-bold text-sm text-gray-900 truncate block" title={h.hunterName}>{h.hunterName}</span>
                      </div>
                      <div className="flex items-center gap-2 text-[10px]">
                        <span className="font-mono text-gray-500">{h.symbol.replace('-USD', '')}</span>
                        <span className={`px-1 py-0.5 rounded font-bold ${h.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                          {h.direction === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                        </span>
                        {h.currentStreak < 0 && (
                          <span className="flex items-center gap-0.5 text-blue-500 font-bold">
                            <Snowflake className="w-3 h-3" />{Math.abs(h.currentStreak)}L
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Stats Row */}
                    <div className="grid grid-cols-2 md:grid-cols-8 gap-2 mb-3">
                      {[
                        { label: 'Win Rate', value: `${h.winRate.toFixed(1)}%`, color: 'text-red-500' },
                        { label: 'W/L', value: `${h.wins}/${h.losses}`, color: 'text-gray-700' },
                        { label: 'Net P&L', value: `${h.totalPnL >= 0 ? '+' : ''}$${h.totalPnL.toFixed(2)}`, color: h.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-500' },
                        { label: 'PF', value: h.profitFactor >= 99 ? '\u221E' : h.profitFactor.toFixed(2), color: h.profitFactor >= 1 ? 'text-amber-600' : 'text-red-500' },
                        { label: 'R:R', value: rr > 0 ? `${rr.toFixed(2)}:1` : '\u2014', color: rr >= 1.5 ? 'text-emerald-600' : rr >= 1 ? 'text-amber-600' : 'text-red-500' },
                        { label: 'Avg Hold', value: `${h.avgHoldMins.toFixed(0)}m`, color: 'text-gray-600' },
                        { label: 'Best', value: h.bestTrade > 0 ? `+$${h.bestTrade.toFixed(2)}` : '\u2014', color: 'text-emerald-600' },
                        { label: 'Worst', value: h.worstTrade < 0 ? `-$${Math.abs(h.worstTrade).toFixed(2)}` : '\u2014', color: 'text-red-500' },
                      ].map(({ label, value, color }) => (
                        <div key={label} className="bg-gray-50 rounded-lg px-2 py-1.5">
                          <div className="text-[9px] text-gray-400">{label}</div>
                          <div className={`text-xs font-bold ${color}`}>{value}</div>
                        </div>
                      ))}
                    </div>

                    {/* Exit Reason Breakdown Bar */}
                    <div className="mb-3">
                      <div className="text-[10px] font-bold text-gray-500 uppercase tracking-wide mb-1">Exit Breakdown</div>
                      <div className="flex items-center gap-1">
                        <div className="flex-1 h-3 rounded-full bg-gray-100 overflow-hidden flex">
                          {ex.target > 0 && (
                            <div className="h-full bg-emerald-500" style={{ width: `${(ex.target / h.totalTrades) * 100}%` }} title={`Target: ${ex.target}`} />
                          )}
                          {ex.stop > 0 && (
                            <div className="h-full bg-red-500" style={{ width: `${(ex.stop / h.totalTrades) * 100}%` }} title={`Stop: ${ex.stop}`} />
                          )}
                          {ex.aiCloser > 0 && (
                            <div className="h-full bg-violet-500" style={{ width: `${(ex.aiCloser / h.totalTrades) * 100}%` }} title={`AI Closer: ${ex.aiCloser}`} />
                          )}
                          {ex.manual > 0 && (
                            <div className="h-full bg-gray-400" style={{ width: `${(ex.manual / h.totalTrades) * 100}%` }} title={`Manual: ${ex.manual}`} />
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[9px] text-gray-500 ml-2 flex-shrink-0">
                          {ex.target > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-emerald-500" />{ex.target} target</span>}
                          {ex.stop > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-red-500" />{ex.stop} stop</span>}
                          {ex.aiCloser > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-violet-500" />{ex.aiCloser} AI</span>}
                          {ex.manual > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-gray-400" />{ex.manual} manual</span>}
                        </div>
                      </div>
                    </div>

                    {/* Recommendations */}
                    {recs.length > 0 && (
                      <div className="space-y-2">
                        {recs.map(rec => {
                          const rsev = recSevConfig[rec.severity];
                          const RSevIcon = rsev.icon;
                          return (
                            <div key={rec.id} className={`rounded-lg border ${rsev.border} overflow-hidden`}>
                              <div className={`px-3 py-2 ${rsev.bg}`}>
                                <div className="flex items-start gap-2">
                                  <RSevIcon className={`w-3.5 h-3.5 flex-shrink-0 mt-0.5 ${rsev.text}`} />
                                  <div className="flex-1 min-w-0">
                                    <div className={`text-xs font-bold ${rsev.text}`}>{rec.title}</div>
                                    <p className="text-[11px] text-gray-600 mt-0.5 leading-relaxed">{rec.detail}</p>
                                  </div>
                                </div>
                              </div>
                              <div className="px-3 py-2 bg-white border-t border-gray-100">
                                <div className="flex items-start gap-2">
                                  <Wrench className="w-3 h-3 text-blue-500 flex-shrink-0 mt-0.5" />
                                  <p className="text-[11px] text-blue-800 font-medium leading-relaxed">{rec.action}</p>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* ── Make Improvements Button + Preview ── */}
                    {recs.length > 0 && (() => {
                      const matchedHunter = hunters.find(
                        hu => hu.name === h.hunterId || hu.id === h.hunterId
                      );
                      if (!matchedHunter) return (
                        <div className="mt-3 text-[10px] text-gray-400 italic">
                          Hunter config not found in active fleet — may have been archived or renamed.
                        </div>
                      );

                      const plan = generateImprovements(
                        h, diag, matchedHunter,
                        (tradesBySetup.get(h.hunterId) ?? [])
                      );
                      const isImproved = improvedIds.has(h.hunterId);
                      const isImproving = improvingId === h.hunterId;
                      const hasChanges = plan.paramChanges.length > 0;

                      if (!hasChanges) return null;

                      return (
                        <div className="mt-3">
                          {/* Before/After Preview Table */}
                          <div className="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-lg border border-blue-200 overflow-hidden">
                            <div className="px-3 py-2 border-b border-blue-100 flex items-center gap-2">
                              <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                              <span className="text-[11px] font-bold text-blue-800">AI Recommended Changes</span>
                              <span className="text-[9px] text-blue-500 ml-auto">{plan.paramChanges.length} parameter{plan.paramChanges.length > 1 ? 's' : ''}</span>
                            </div>
                            <div className="divide-y divide-blue-100">
                              {plan.paramChanges.map(pc => (
                                <div key={pc.field} className="px-3 py-2 flex items-center gap-3">
                                  <div className="w-28 flex-shrink-0">
                                    <span className="text-[10px] font-bold text-gray-600">{pc.label}</span>
                                  </div>
                                  <div className="flex items-center gap-2 flex-1 min-w-0">
                                    <span className="px-1.5 py-0.5 bg-red-100 text-red-700 rounded font-mono text-[10px] font-bold border border-red-200">
                                      {pc.before}
                                    </span>
                                    <ArrowRight className="w-3 h-3 text-gray-400 flex-shrink-0" />
                                    <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-700 rounded font-mono text-[10px] font-bold border border-emerald-200">
                                      {pc.after}
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-gray-500 max-w-[200px] truncate flex-shrink-0" title={pc.reason}>
                                    {pc.reason}
                                  </div>
                                </div>
                              ))}
                            </div>

                            {/* One-Click Button */}
                            <div className="px-3 py-2.5 bg-white/60 border-t border-blue-100 flex items-center justify-between">
                              <span className="text-[9px] text-gray-400">
                                Changes apply immediately to the live hunter config
                              </span>
                              <button
                                disabled={isImproving || isImproved}
                                onClick={async () => {
                                  setImprovingId(h.hunterId);
                                  try {
                                    await api.updateHunter(plan.hunterSetupId, plan.changes);
                                    setImprovedIds(prev => new Set(prev).add(h.hunterId));
                                    toast.success(
                                      `${h.hunterName} upgraded — ${plan.paramChanges.length} parameter${plan.paramChanges.length > 1 ? 's' : ''} optimized. Allow 10-15 trades to measure impact.`,
                                      { duration: 6000 },
                                    );
                                    // Refresh hunters
                                    const updated = await api.getHunters();
                                    setHunters(updated.data);
                                  } catch (e: any) {
                                    toast.error(`Failed to update ${h.hunterName}: ${e.message}`);
                                  } finally {
                                    setImprovingId(null);
                                  }
                                }}
                                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                                  isImproved
                                    ? 'bg-emerald-100 text-emerald-700 border border-emerald-200 cursor-default'
                                    : isImproving
                                    ? 'bg-blue-100 text-blue-600 border border-blue-200 cursor-wait'
                                    : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm hover:shadow'
                                }`}
                              >
                                {isImproved ? (
                                  <><CheckCircle2 className="w-3.5 h-3.5" /> Improvements Applied</>
                                ) : isImproving ? (
                                  <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> Applying…</>
                                ) : (
                                  <><Sparkles className="w-3.5 h-3.5" /> Make Improvements</>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {recs.length === 0 && (
                      <div className="text-[11px] text-gray-400 italic">
                        No specific optimizations identified — this hunter may be in a temporary drawdown. Monitor for 5 more trades.
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Summary Footer */}
            <div className="px-4 py-3 bg-gradient-to-r from-gray-50 to-blue-50 border-t border-gray-200">
              <div className="flex items-start gap-2">
                <Lightbulb className="w-4 h-4 text-blue-500 flex-shrink-0 mt-0.5" />
                <div className="text-xs text-gray-700 space-y-1">
                  <p className="font-semibold text-blue-800">Optimization Priority</p>
                  <p>
                    Focus on <strong>CRITICAL</strong> and <strong>HIGH</strong> severity items first — these have the biggest impact.
                    {archiveCount > 0 && <> The {archiveCount} hunter{archiveCount > 1 ? 's' : ''} marked <strong className="text-red-600">ARCHIVE</strong> {archiveCount > 1 ? 'are' : 'is'} actively burning capital and should be disabled immediately.</>}
                    {' '}Most common fixes: widening stops to match ATR, switching MACD_HISTOGRAM to MACD_CROSS, and adding trend direction gates.
                  </p>
                  <p className="text-gray-500">
                    After applying changes, allow 10-15 new trades before re-evaluating. Avoid over-fitting to a small sample.
                  </p>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* v9 Expansion cards */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Zap className="w-4 h-4 text-emerald-500" />
            v9 Fleet Expansion ({V9_CHANGES.length} changes)
          </h2>
        </div>
        <div className="grid grid-cols-1 gap-3">
          {V9_CHANGES.map(change => (
            <div key={change.id} className="border border-emerald-200 rounded-xl overflow-hidden bg-emerald-50">
              <div className="px-4 py-3">
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200">
                    {change.category}
                  </span>
                  <span className="text-xs font-mono text-gray-500">v8 → v9</span>
                </div>
                <p className="text-sm font-semibold text-emerald-800">{change.title}</p>
                <p className="text-xs text-gray-600 mt-1">{change.summary}</p>
              </div>
              <div className="bg-white px-4 py-4 space-y-3 border-t border-emerald-100">
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                    <div className="text-[10px] font-bold text-red-600 uppercase mb-1">Before (v8)</div>
                    <code className="text-xs text-red-700 font-mono">{change.before}</code>
                  </div>
                  <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                    <div className="text-[10px] font-bold text-emerald-600 uppercase mb-1">After (v9)</div>
                    <code className="text-xs text-emerald-700 font-mono">{change.after}</code>
                  </div>
                </div>
                <div>
                  <div className="text-xs font-bold text-gray-600 mb-1 uppercase tracking-wide">Rationale</div>
                  <p className="text-sm text-gray-700 leading-relaxed">{change.rationale}</p>
                </div>
                <div className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                  <Zap className="w-3.5 h-3.5 text-blue-500 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-blue-700">{change.impact}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* v9 1m Hunter Fleet Blueprint */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-gray-50 border-b border-gray-100 flex items-center gap-2">
          <Bot className="w-4 h-4 text-emerald-600" />
          <span className="text-sm font-bold text-gray-900">v9 1m Hunter Blueprint — 12 New Scalpers</span>
          <span className="ml-auto text-xs text-gray-400 font-mono">T1=15tk ($1.50) · Stop=8tk ($0.80) · Trail=5tk · R:R≈1.9:1</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 border-b border-gray-100">
              <tr>
                {['ID','Hunter Name','TF','Condition 1','Condition 2','Condition 3'].map(h => (
                  <th key={h} className="px-3 py-2 text-left text-[10px] font-bold text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {[
                { id:'h21', name:'BTC 1m VWAP Scalp Long',   dir:'L', c1:'VWAP ABOVE',    c2:'RSI > 52',  c3:'MACD_CROSS ↑ (event)' },
                { id:'h22', name:'BTC 1m VWAP Scalp Short',  dir:'S', c1:'VWAP BELOW',    c2:'RSI < 48',  c3:'MACD_CROSS ↓ (event)' },
                { id:'h23', name:'BTC 1m EMA Ride Long',     dir:'L', c1:'EMA9 ABOVE',    c2:'VWAP ABOVE',c3:'MACD_HIST + (state)' },
                { id:'h24', name:'BTC 1m EMA Ride Short',    dir:'S', c1:'EMA9 BELOW',    c2:'VWAP BELOW',c3:'MACD_CROSS ↓ + ATR 5m BEAR' },
                { id:'h25', name:'BTC 1m Trend Pulse Long',  dir:'L', c1:'EMA21 ABOVE',   c2:'RSI > 54',  c3:'MACD_CROSS ↑ (event)' },
                { id:'h26', name:'BTC 1m Trend Pulse Short', dir:'S', c1:'EMA21 BELOW',   c2:'RSI < 46',  c3:'MACD_CROSS ↓ (event)' },
                { id:'h27', name:'ETH 1m VWAP Scalp Long',   dir:'L', c1:'VWAP ABOVE',    c2:'RSI > 52',  c3:'MACD_CROSS ↑ (event)' },
                { id:'h28', name:'ETH 1m VWAP Scalp Short',  dir:'S', c1:'VWAP BELOW',    c2:'RSI < 48',  c3:'MACD_CROSS ↓ (event)' },
                { id:'h29', name:'ETH 1m EMA Ride Long',     dir:'L', c1:'EMA9 ABOVE',    c2:'VWAP ABOVE',c3:'MACD_HIST + (state)' },
                { id:'h30', name:'ETH 1m EMA Ride Short',    dir:'S', c1:'EMA9 BELOW',    c2:'VWAP BELOW',c3:'MACD_HIST − (state)' },
                { id:'h31', name:'ETH 1m Trend Pulse Long',  dir:'L', c1:'EMA21 ABOVE',   c2:'RSI > 54',  c3:'MACD_CROSS ↑ (event)' },
                { id:'h32', name:'ETH 1m Trend Pulse Short', dir:'S', c1:'EMA21 BELOW',   c2:'RSI < 46',  c3:'MACD_CROSS ↓ (event)' },
              ].map((row, i) => (
                <tr key={row.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}>
                  <td className="px-3 py-2 font-mono text-gray-500">{row.id}</td>
                  <td className="px-3 py-2 font-semibold text-gray-800 whitespace-nowrap">{row.name}</td>
                  <td className="px-3 py-2">
                    <span className="px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded font-mono font-bold">1m</span>
                  </td>
                  <td className="px-3 py-2 font-mono text-gray-600 whitespace-nowrap">{row.c1}</td>
                  <td className="px-3 py-2 font-mono text-gray-600 whitespace-nowrap">{row.c2}</td>
                  <td className="px-3 py-2">
                    <span className={`font-mono whitespace-nowrap ${row.c3.includes('CROSS') ? 'text-purple-700 font-semibold' : 'text-amber-700'}`}>
                      {row.c3}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-3 bg-blue-50 border-t border-blue-100 flex items-start gap-2">
          <Activity className="w-3.5 h-3.5 text-blue-500 flex-shrink-0 mt-0.5" />
          <p className="text-xs text-blue-700">
            <span className="font-semibold">Trail safety verified:</span> All 1m hunters use trail=5 ticks. LARGE_CAP categoryFloor=3 ticks.
            Since 5 &gt; 3, trailing stops fire correctly after break-even lock. BE locks at +8 ticks (= stop distance) with a +3-tick buffer.
            Trail fires at ≥3-tick improvements thereafter, reaching T1 at +15 ticks.
          </p>
        </div>
      </div>

      {/* v8 Improvement cards */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Lightbulb className="w-4 h-4 text-amber-500" />
            v8 Signal Quality Fixes ({IMPROVEMENTS.length})
          </h2>
          <div className="flex items-center gap-2 text-xs">
            <span className="flex items-center gap-1 text-red-600 font-semibold">
              <XCircle className="w-3.5 h-3.5" /> {criticalCount} Critical Bugs
            </span>
            <span className="flex items-center gap-1 text-orange-600 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" /> {highCount} High Priority
            </span>
          </div>
        </div>

        <div className="space-y-2">
          {IMPROVEMENTS.map(imp => {
            const sev    = SEV[imp.severity];
            const SevIcon = sev.icon;
            const isOpen = expandedId === imp.id;

            return (
              <div key={imp.id} className={`border rounded-xl overflow-hidden ${sev.border}`}>
                <button
                  onClick={() => setExpandedId(isOpen ? null : imp.id)}
                  className={`w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-opacity-80 transition-colors ${sev.bg}`}
                >
                  <SevIcon className={`w-4 h-4 flex-shrink-0 mt-0.5 ${sev.text}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${sev.bg} ${sev.text} border ${sev.border}`}>
                        {sev.label}
                      </span>
                      <span className="text-xs font-mono text-gray-500">{imp.hunter}</span>
                      {imp.symbols.map(s => (
                        <span key={s} className="text-[10px] px-1 py-0.5 bg-gray-100 text-gray-600 rounded font-mono">
                          {s.replace('-USD', '')}
                        </span>
                      ))}
                    </div>
                    <p className={`text-sm font-semibold mt-0.5 ${sev.text}`}>{imp.title}</p>
                  </div>
                  <div className="flex-shrink-0 mt-0.5">
                    {isOpen ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                  </div>
                </button>

                {isOpen && (
                  <div className="bg-white px-4 py-4 space-y-4 border-t border-gray-100">
                    {/* Problem */}
                    <div>
                      <div className="text-xs font-bold text-red-600 mb-1 uppercase tracking-wide">🔴 The Problem</div>
                      <p className="text-sm text-gray-700 leading-relaxed">{imp.problem}</p>
                    </div>

                    {/* Before / After */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                        <div className="text-[10px] font-bold text-red-600 uppercase mb-1">Before (v7)</div>
                        <code className="text-xs text-red-700 font-mono">{imp.before}</code>
                      </div>
                      <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                        <div className="text-[10px] font-bold text-emerald-600 uppercase mb-1">After (v8)</div>
                        <code className="text-xs text-emerald-700 font-mono">{imp.after}</code>
                      </div>
                    </div>

                    {/* Fix */}
                    <div>
                      <div className="text-xs font-bold text-emerald-600 mb-1 uppercase tracking-wide">✅ The Fix</div>
                      <p className="text-sm text-gray-700 leading-relaxed">{imp.fix}</p>
                    </div>

                    {/* Expected impact */}
                    <div className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                      <Zap className="w-3.5 h-3.5 text-blue-500 flex-shrink-0 mt-0.5" />
                      <p className="text-xs text-blue-700">{imp.expectedImpact}</p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Per-hunter performance table (collapsible) */}
      {stats.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <button
            onClick={() => setShowStats(!showStats)}
            className="w-full flex items-center justify-between px-4 py-3 hover:bg-gray-50 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-gray-400" />
              <span className="text-sm font-bold text-gray-900">Per-Hunter Performance ({stats.length} setups with trade history)</span>
            </div>
            {showStats ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
          </button>

          {showStats && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 border-t border-gray-100">
                  <tr>
                    {['Hunter / Setup', 'Symbol', 'Dir', 'Trades', 'Win%', 'P.Factor', 'Avg Win', 'Avg Loss', 'Net P&L', 'Grade'].map(h => (
                      <th key={h} className="px-3 py-2 text-left text-gray-500 font-semibold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {stats.map(s => {
                    const grade = gradeFromStats(s);
                    return (
                      <tr key={s.hunterId} className="hover:bg-gray-50 transition-colors">
                        <td className="px-3 py-2 font-mono font-medium text-gray-800">{s.hunterName}</td>
                        <td className="px-3 py-2 text-gray-600">{s.symbol.replace('-USD', '')}</td>
                        <td className="px-3 py-2">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            s.direction === 'LONG' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                          }`}>
                            {s.direction === 'LONG' ? '▲' : '▼'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-gray-700">{s.totalTrades}</td>
                        <td className={`px-3 py-2 font-bold ${s.winRate >= 50 ? 'text-emerald-600' : s.winRate >= 40 ? 'text-amber-600' : 'text-red-600'}`}>
                          {s.totalTrades > 0 ? `${s.winRate.toFixed(0)}%` : '—'}
                        </td>
                        <td className={`px-3 py-2 font-bold ${s.profitFactor >= 1.2 ? 'text-emerald-600' : s.profitFactor >= 0.9 ? 'text-amber-600' : 'text-red-600'}`}>
                          {s.totalTrades > 0 ? s.profitFactor.toFixed(2) : '—'}
                        </td>
                        <td className="px-3 py-2 text-emerald-600">
                          {s.wins > 0 ? `+${s.avgWinTicks.toFixed(0)}tk` : '—'}
                        </td>
                        <td className="px-3 py-2 text-red-600">
                          {s.losses > 0 ? `-${s.avgLossTicks.toFixed(0)}tk` : '—'}
                        </td>
                        <td className={`px-3 py-2 font-bold ${s.totalPnL >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                          {s.totalPnL >= 0 ? '+' : ''}${s.totalPnL.toFixed(2)}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${grade.bg} ${grade.text}`}>
                            {grade.grade}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {stats.length === 0 && (
                <div className="py-8 text-center text-sm text-gray-400">No trade history yet — run the Smoke Test or let hunters operate to accumulate data</div>
              )}
            </div>
          )}
        </div>
      )}

      {loading && (
        <div className="text-center py-8 text-sm text-gray-400 flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" /> Loading trade history…
        </div>
      )}

      {/* Key principles */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
          <Bot className="w-4 h-4 text-violet-600" />
          v8 Design Principles
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-gray-600">
          {[
            { icon: Zap, title: 'Event vs. State Entries', desc: 'MACD_CROSS fires once at the momentum turn. MACD_HISTOGRAM fires all day. Events = earlier entries, better R:R.' },
            { icon: ShieldCheck, title: 'Trail Must Exceed Category Floor', desc: 'MEME_HIGH_BETA floor=15tk, MID_CAP floor=8tk. Any trail setting below floor = trail never fires. This was silently broken for DOGE and AVAX.' },
            { icon: Layers, title: '4 Independent Confirmations', desc: 'VWAP + RSI level + EMA structure + MACD direction = 4 independent signals. Any 3-of-3 setup has correlated signals. 4 reduces coincidental alignment.' },
            { icon: TrendingUp, title: 'Macro Before Micro', desc: 'EMA20/50 (macro) must align before EMA9/21 (micro) entries. Buying oversold in a death cross = catching a falling knife. v8 blocks this.' },
            { icon: BarChart3, title: 'Win Rate Floor = Second Circuit Breaker', desc: '40% win rate floor after 5 trades. Consecutive loss limit handles streaks; win rate floor handles persistent underperformers.' },
            { icon: Target, title: 'Trail Width = ATR Fraction', desc: 'BTC 5m ATR ≈ 120 ticks. 20-tick trail = 17% of ATR = inside noise. 30-tick trail = 25% of ATR = barely above noise. Better survivability.' },
          ].map(({ icon: Icon, title, desc }) => (
            <div key={title} className="flex items-start gap-2.5">
              <Icon className="w-4 h-4 text-violet-500 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-gray-800 mb-0.5">{title}</div>
                <div>{desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}