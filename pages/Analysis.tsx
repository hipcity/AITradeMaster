import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Search, ChevronDown, RefreshCw, Settings2, X,
  FlaskConical, Info, GripVertical, Timer,
} from 'lucide-react';
import * as api from '../lib/api';
import { PriceChartTV, type SignalLabels, type SubchartKey } from '../components/shared/PriceChartTV';
import { BacktesterPanel } from '../components/shared/BacktesterPanel';
import { INSTRUMENTS, INSTRUMENT_LIST, QUICK_PICKS, formatPrice, getSessionStatus } from '../data/instruments';
import { useMarketData } from '../context/MarketDataContext';
import type { OHLCVBar, Quote } from '../types/futures';

// ─── Timeframes ───────────────────────────────────────────────────────────────

const BAR_TIMEFRAMES = [
  { label: '5m',  value: '5m',  count: 150 },
  { label: '15m', value: '15m', count: 130 },
  { label: '30m', value: '30m', count: 100 },
  { label: '1h',  value: '1h',  count: 100 },
  { label: '4h',  value: '4h',  count: 80  },
  { label: '1D',  value: '1d',  count: 252 },
] as const;

type MainTab = 'chart' | 'backtest';

// ─── Auto-refresh intervals ───────────────────────────────────────────────────

const AUTO_REFRESH_OPTIONS = [5, 10, 15, 30, 60] as const;
type RefreshInterval = typeof AUTO_REFRESH_OPTIONS[number];

// ─── Panel Management ─────────────────────────────────────────────────────────

type PanelId = 'contractSpecs' | 'signalSummary' | 'atrTerrain' | 'aiScore';

const PANEL_DEFS: Record<PanelId, { title: string; emoji: string }> = {
  contractSpecs: { title: 'Contract Specs',        emoji: '📋' },
  signalSummary: { title: 'Signal Summary',        emoji: '📊' },
  atrTerrain:    { title: 'ATR Volatility Terrain',emoji: '📈' },
  aiScore:       { title: 'AI Direction Score',    emoji: '🤖' },
};

const DEFAULT_PANEL_ORDER: PanelId[] = ['contractSpecs', 'signalSummary', 'atrTerrain', 'aiScore'];

function loadPanelOrder(): PanelId[] {
  try {
    const raw = localStorage.getItem('ch_analysis_panel_order');
    if (!raw) return DEFAULT_PANEL_ORDER;
    const parsed: PanelId[] = JSON.parse(raw);
    // ensure all panels are present (handle additions after upgrade)
    const missing = DEFAULT_PANEL_ORDER.filter(id => !parsed.includes(id));
    return [...parsed, ...missing];
  } catch { return DEFAULT_PANEL_ORDER; }
}

function loadCollapsedPanels(): Set<PanelId> {
  try {
    const raw = localStorage.getItem('ch_analysis_panel_collapsed');
    return raw ? new Set(JSON.parse(raw) as PanelId[]) : new Set();
  } catch { return new Set(); }
}

// ─── Math Utilities ───────────────────────────────────────────────────────────

function clamp(v: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, v)); }

function parseTFMinutes(tfValue: string): number {
  const map: Record<string, number> = {
    '1m': 1, '5m': 5, '15m': 15, '30m': 30,
    '1h': 60, '4h': 240, '1d': 1440, '1w': 10080,
  };
  return map[tfValue] ?? 5;
}

function aggregateBars(bars: OHLCVBar[], groupSize: number): OHLCVBar[] {
  if (groupSize <= 1) return bars;
  const result: OHLCVBar[] = [];
  for (let i = 0; i + groupSize <= bars.length; i += groupSize) {
    const g = bars.slice(i, i + groupSize);
    result.push({
      time: g[0].time, open: g[0].open,
      high: Math.max(...g.map(b => b.high)),
      low:  Math.min(...g.map(b => b.low)),
      close: g[g.length - 1].close,
      volume: g.reduce((s, b) => s + b.volume, 0),
    });
  }
  return result;
}

function computeATRSequence(bars: OHLCVBar[], period = 14): number[] {
  if (bars.length < period + 1) return [];
  const tr = bars.map((b, i) =>
    i === 0 ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - bars[i-1].close), Math.abs(b.low - bars[i-1].close))
  );
  const out: number[] = new Array(period - 1).fill(0);
  let atr = tr.slice(0, period).reduce((s, v) => s + v, 0) / period;
  out.push(atr);
  for (let i = period; i < bars.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out.push(atr);
  }
  return out;
}

function calcEMAFull(data: number[], period: number): (number | null)[] {
  if (data.length < period) return new Array(data.length).fill(null);
  const k = 2 / (period + 1);
  const out: (number | null)[] = new Array(period - 1).fill(null);
  let e = data.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(e);
  for (let i = period; i < data.length; i++) { e = data[i] * k + e * (1 - k); out.push(e); }
  return out;
}

function calcSMAFull(data: number[], period: number): (number | null)[] {
  return data.map((_, i) =>
    i < period - 1 ? null : data.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period
  );
}

function calcRSIFull(closes: number[], period = 14): (number | null)[] {
  if (closes.length < period + 1) return new Array(closes.length).fill(null);
  const out: (number | null)[] = new Array(period).fill(null);
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i-1]; if (d > 0) ag += d; else al -= d; }
  ag /= period; al /= period;
  out.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag * (period - 1) + Math.max(0, d)) / period;
    al = (al * (period - 1) + Math.max(0, -d)) / period;
    out.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  }
  return out;
}

// ─── Simple Signals (Signal Summary panel) ────────────────────────────────────

function calcSimpleSignals(bars: OHLCVBar[]) {
  if (bars.length < 30) return null;
  const closes = bars.map(b => b.close);
  const n = closes.length;
  const last = closes[n - 1];
  const e9  = calcEMAFull(closes, 9)[n-1]  as number;
  const e21 = calcEMAFull(closes, 21)[n-1] as number;
  const rsi = calcRSIFull(closes, 14)[n-1] as number;
  const atr = computeATRSequence(bars, 14)[n-1] || 0;
  let cumTPV = 0, cumVol = 0;
  bars.slice(-50).forEach(b => { cumTPV += ((b.high + b.low + b.close) / 3) * b.volume; cumVol += b.volume; });
  const vwap = cumVol > 0 ? cumTPV / cumVol : last;
  const trend = e9 > e21 ? 'Bullish' : e9 < e21 ? 'Bearish' : 'Neutral';
  const aboveVwap = last > vwap;
  const rsiInterp = rsi > 70 ? 'Overbought' : rsi < 30 ? 'Oversold' : 'Neutral';
  return { e9, e21, rsi, atr, vwap, trend, aboveVwap, rsiInterp, last };
}

// ─── Multi-Timeframe ATR ──────────────────────────────────────────────────────

interface ATRTFRow {
  tfMin: number; atr: number; atrPct: number;
  trend: 'expanding' | 'contracting' | 'stable';
  pctChange: number; bars: number; regimeShift: boolean;
}

function calcMultiTFATR(bars: OHLCVBar[], currentTFValue: string): ATRTFRow[] {
  const baseTFMin = parseTFMinutes(currentTFValue);
  return [1, 2, 3, 6].map(mult => {
    const tfMin = baseTFMin * mult;
    const aggBars = mult === 1 ? bars : aggregateBars(bars, mult);
    if (aggBars.length < 16) return { tfMin, atr: 0, atrPct: 0, trend: 'stable' as const, pctChange: 0, bars: aggBars.length, regimeShift: false };
    const seq = computeATRSequence(aggBars, 14);
    if (seq.filter(v => v > 0).length < 7) return { tfMin, atr: 0, atrPct: 0, trend: 'stable' as const, pctChange: 0, bars: aggBars.length, regimeShift: false };
    const last = aggBars[aggBars.length - 1].close;
    const curATR  = seq[seq.length - 1];
    const prev5   = seq[seq.length - 6];
    const prev10  = seq[Math.max(0, seq.length - 11)];
    const pctChange = prev5 > 0 ? ((curATR - prev5) / prev5) * 100 : 0;
    const prevChange = prev5 > 0 && prev10 > 0 ? ((prev5 - prev10) / prev10) * 100 : 0;
    const regimeShift = (prevChange > 3 && pctChange < -3) || (prevChange < -3 && pctChange > 3);
    const trend: ATRTFRow['trend'] = Math.abs(pctChange) < 3 ? 'stable' : pctChange > 0 ? 'expanding' : 'contracting';
    return { tfMin, atr: curATR, atrPct: last > 0 ? (curATR / last) * 100 : 0, trend, pctChange, bars: aggBars.length, regimeShift };
  });
}

// ─── AI Direction Score ───────────────────────────────────────────────────────

interface AIScoreComponent { score: number; label: string; }
interface AIScoreResult {
  total: number; label: string; confidence: number;
  components: {
    emaStructure: AIScoreComponent; momentum: AIScoreComponent;
    rsiRegime: AIScoreComponent; vwapConviction: AIScoreComponent;
    volumeConviction: AIScoreComponent; regimeStrength: AIScoreComponent;
  };
  insight: string; relVol: number; adxProxy: number; atrExpanding: boolean;
}

function calcAITrendScore(bars: OHLCVBar[]): AIScoreResult | null {
  if (bars.length < 55) return null;
  const closes = bars.map(b => b.close);
  const n = closes.length;
  const last = closes[n - 1];

  // 1. EMA Structure (20%)
  const e9  = calcEMAFull(closes, 9)[n-1]  as number;
  const e21 = calcEMAFull(closes, 21)[n-1] as number;
  const s50 = calcSMAFull(closes, 50)[n-1] as number;
  const ema9Arr = calcEMAFull(closes, 9);
  const e9Slope = last > 0 ? ((ema9Arr[n-1] as number) - (ema9Arr[n-5] as number)) / last : 0;
  const bullStack = e9 > e21 && e21 > s50;
  const bearStack = e9 < e21 && e21 < s50;
  let emaScore =
    bullStack ? 80 + clamp(e9Slope * 3000, 0, 12) :
    bearStack ? 20 + clamp(e9Slope * 3000, -12, 0) :
    e9 > e21  ? 62 + clamp(e9Slope * 2000, -8, 8) :
    e9 < e21  ? 38 + clamp(e9Slope * 2000, -8, 8) : 50;
  emaScore = clamp(emaScore, 0, 100);
  const emaLabel = bullStack ? 'Full bull stack (9>21>50)' : bearStack ? 'Full bear stack (9<21<50)' : e9 > e21 ? 'EMA9>21, SMA50 mixed' : 'EMA9<21, bearish';

  // 2. Momentum (18%)
  const atrArr = computeATRSequence(bars, 14);
  const atr = atrArr[n-1] || 1;
  const roc10 = (last - closes[n - 11]) / (atr * Math.sqrt(10));
  const roc5now = closes[n-1] - closes[n-6];
  const roc5prev = closes[n-6] - closes[n-11];
  const accel = (roc5now - roc5prev) / atr;
  let consec = 0;
  for (let i = n-1; i > n-7 && i > 0; i--) { if (closes[i] > closes[i-1]) consec++; else break; }
  if (consec === 0) for (let i = n-1; i > n-7 && i > 0; i--) { if (closes[i] < closes[i-1]) consec--; else break; }
  const momentumScore = clamp(50 + roc10 * 20 + accel * 5 + consec * 5, 0, 100);
  const momentumLabel = `ROC ${roc10 > 0 ? '+' : ''}${(roc10 * 10).toFixed(1)}σ · ${consec > 0 ? consec + ' consec ↑' : consec < 0 ? Math.abs(consec) + ' consec ↓' : 'mixed closes'}`;

  // 3. RSI Regime (15%)
  const rsiArr = calcRSIFull(closes, 14);
  const rsiNow  = (rsiArr[n-1]  ?? 50) as number;
  const rsiPrev = (rsiArr[n-6]  ?? rsiNow) as number;
  const rsiSlope = rsiNow - rsiPrev;
  let rsiScore = rsiNow >= 50
    ? clamp(50 + (rsiNow - 50) * 0.7 - (rsiNow > 75 ? 8 : 0) + (rsiSlope > 3 ? 6 : rsiSlope < -3 ? -6 : 0), 0, 100)
    : clamp(50 - (50 - rsiNow) * 0.7 - (rsiNow < 25 ? 5 : 0) + (rsiSlope > 3 ? 6 : rsiSlope < -3 ? -6 : 0), 0, 100);
  const rsiLabel = `RSI ${rsiNow.toFixed(0)} · ${rsiSlope > 2 ? '↑ rising' : rsiSlope < -2 ? '↓ falling' : '→ flat'}`;

  // 4. VWAP Conviction (12%)
  const vwapWindow = Math.min(60, n);
  let cumTPV = 0, cumVol = 0;
  for (let i = n - vwapWindow; i < n; i++) {
    const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
    cumTPV += tp * bars[i].volume; cumVol += bars[i].volume;
  }
  const vwap = cumVol > 0 ? cumTPV / cumVol : last;
  const vwapDist = (last - vwap) / atr;
  let vwapConsec = 0;
  for (let i = n-1; i >= Math.max(0, n-10); i--) { if (bars[i].close > vwap) vwapConsec++; else break; }
  if (vwapConsec === 0) for (let i = n-1; i >= Math.max(0, n-10); i--) { if (bars[i].close < vwap) vwapConsec--; else break; }
  const vwapScore = clamp(50 + vwapDist * 18 + vwapConsec * 3, 0, 100);
  const vwapLabel = `${vwapDist >= 0 ? '+' : ''}${vwapDist.toFixed(2)} ATR from VWAP · ${Math.abs(vwapConsec)}bars ${vwapConsec >= 0 ? 'above' : 'below'}`;

  // 5. Volume Conviction (20%)
  const volumes = bars.map(b => b.volume);
  const avgRecent = volumes.slice(-10).reduce((s, v) => s + v, 0) / 10;
  const base40 = volumes.slice(-50, -10);
  const avgBase = base40.length > 5 ? base40.reduce((s, v) => s + v, 0) / base40.length : avgRecent;
  const relVol = avgRecent / (avgBase || 1);
  let upVol = 0, downVol = 0;
  for (let i = n - 10; i < n; i++) {
    const prev = i > 0 ? closes[i-1] : closes[i];
    if (closes[i] > prev) upVol += bars[i].volume;
    else if (closes[i] < prev) downVol += bars[i].volume;
  }
  const dirVol = (upVol + downVol) > 0 ? (upVol - downVol) / (upVol + downVol) : 0;
  const avg5now  = volumes.slice(-5).reduce((s, v) => s + v, 0) / 5;
  const avg5prev = volumes.slice(-10, -5).reduce((s, v) => s + v, 0) / 5;
  const volAccel = avg5now / (avg5prev || 1);
  const relVolAmp = clamp(relVol, 0.55, 1.55);
  const volumeScore = clamp(50 + dirVol * 35 * relVolAmp + clamp((volAccel - 1) * 10, -8, 10), 0, 100);
  const volLabel = `${relVol.toFixed(2)}x rvol · ${dirVol > 0.1 ? '↑ buy-side' : dirVol < -0.1 ? '↓ sell-side' : '= neutral'}`;

  // 6. Regime Strength / ADX (15%)
  let plusDM = 0, minusDM = 0, trSum = 0;
  for (let i = Math.max(1, n-14); i < n; i++) {
    const up = bars[i].high - bars[i-1].high;
    const dn = bars[i-1].low - bars[i].low;
    if (up   > Math.max(dn, 0)) plusDM  += up;
    if (dn   > Math.max(up, 0)) minusDM += dn;
    trSum += Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i-1].close), Math.abs(bars[i].low - bars[i-1].close));
  }
  const plusDI  = trSum > 0 ? plusDM  / trSum * 100 : 50;
  const minusDI = trSum > 0 ? minusDM / trSum * 100 : 50;
  const adxProxy = Math.abs(plusDI - minusDI) / ((plusDI + minusDI) || 1);
  const atrRecent5 = atrArr.slice(-5).filter(v => v > 0).reduce((s, v) => s + v, 0) / Math.max(1, atrArr.slice(-5).filter(v => v > 0).length);
  const atrBase25  = atrArr.slice(-30, -5).filter(v => v > 0);
  const atrBaseAvg = atrBase25.length > 0 ? atrBase25.reduce((s, v) => s + v, 0) / atrBase25.length : atrRecent5;
  const atrRatio   = atrBaseAvg > 0 ? atrRecent5 / atrBaseAvg : 1;
  const atrExpanding = atrRatio > 1.05;
  const dmBull = plusDM > minusDM;
  const regimeScore = clamp((dmBull ? 50 + adxProxy * 35 : 50 - adxProxy * 35) + (atrExpanding ? 10 : atrRatio < 0.95 ? -5 : 0), 0, 100);
  const regimeLabel = `ADX≈${(adxProxy * 100).toFixed(0)} · ATR ${atrExpanding ? '▲ expand' : atrRatio < 0.95 ? '▼ compress' : '= stable'}`;

  // Composite
  const total = Math.round(emaScore * 0.20 + momentumScore * 0.18 + rsiScore * 0.15 + vwapScore * 0.12 + volumeScore * 0.20 + regimeScore * 0.15);
  const confidence = Math.round(Math.abs(total - 50) * 2);
  const label = total >= 72 ? 'Strong Bull' : total >= 58 ? 'Bull Bias' : total >= 43 ? 'Neutral' : total >= 28 ? 'Bear Bias' : 'Strong Bear';

  return {
    total, label, confidence,
    components: {
      emaStructure:    { score: Math.round(emaScore),      label: emaLabel },
      momentum:        { score: Math.round(momentumScore), label: momentumLabel },
      rsiRegime:       { score: Math.round(rsiScore),      label: rsiLabel },
      vwapConviction:  { score: Math.round(vwapScore),     label: vwapLabel },
      volumeConviction:{ score: Math.round(volumeScore),   label: volLabel },
      regimeStrength:  { score: Math.round(regimeScore),   label: regimeLabel },
    },
    insight: buildInsight(total, relVol, atrExpanding, adxProxy, rsiNow, vwapDist),
    relVol, adxProxy, atrExpanding,
  };
}

function buildInsight(total: number, relVol: number, atrExpanding: boolean, adxProxy: number, rsi: number, vwapDist: number): string {
  if (total >= 72) {
    if (relVol > 1.3 && atrExpanding) return '🔥 Strong conviction: elevated volume + expanding volatility confirm bull trend.';
    if (adxProxy > 0.5) return '💪 Trending strongly bullish — high directional dominance. Ride the trend.';
    return '🟢 Multiple signals bullish-aligned — long entries on pullbacks to EMA9 are favoured.';
  }
  if (total >= 58) {
    if (rsi > 60 && vwapDist > 0) return '📈 Bull bias: RSI momentum + above VWAP. Watch for volume confirmation.';
    return '🔼 Moderate bullish lean — reduce size until volume confirms the bias.';
  }
  if (total >= 43) {
    if (atrExpanding) return '⚡ Neutral with expanding vol — breakout potential building, no edge yet.';
    if (relVol < 0.7) return '😴 Low participation + no trend. Chop — reduce size or stand aside.';
    return '🟡 Mixed signals — look for indicator convergence before committing.';
  }
  if (total >= 28) {
    if (relVol > 1.3 && atrExpanding) return '🔥 Bearish conviction: high volume + expanding vol confirm downtrend.';
    return '🔽 Moderate bear lean — short failed rallies, tight stops.';
  }
  return '🔴 Strong bearish alignment across all factors — trend, momentum & volume point lower.';
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Analysis() {
  const { quotes: liveQuotes, isLive } = useMarketData();

  const [mainTab,       setMainTab]       = useState<MainTab>('chart');
  const [symbol,        setSymbol]        = useState('BTC-USD');
  const [tfIdx,         setTfIdx]         = useState(0);
  const [overlays,      setOverlays]      = useState({ bb: true, ema9: true, ema21: true, sma50: false, sma200: false, vwap: true, volume: true, sr: false });
  const [signalLabels,  setSignalLabels]  = useState<SignalLabels>({ emaCross: false, vwapCross: false, macdCross: false, buyArrows: false, sellArrows: false });
  const [activeSubcharts, setActiveSubcharts] = useState<SubchartKey[]>(['RSI']);
  const [bars,          setBars]          = useState<OHLCVBar[]>([]);
  const [quote,         setQuote]         = useState<Quote | null>(null);
  const [loading,       setLoading]       = useState(true);
  const [refreshing,    setRefreshing]    = useState(false);
  const [loadError,     setLoadError]     = useState<string | null>(null);
  const [searchOpen,    setSearchOpen]    = useState(false);
  const [searchQuery,   setSearchQuery]   = useState('');
  const [settingsOpen,  setSettingsOpen]  = useState(false);
  const [visibleBars,   setVisibleBars]   = useState(100);
  const [showFormula,   setShowFormula]   = useState(false);

  // Auto-refresh state
  const [autoRefresh,       setAutoRefresh]       = useState(false);
  const [refreshInterval,   setRefreshInterval]   = useState<RefreshInterval>(15);
  const [intervalOpen,      setIntervalOpen]      = useState(false);
  const [refreshCountdown,  setRefreshCountdown]  = useState<number>(0);
  const autoRefreshTimer    = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownTimer      = useRef<ReturnType<typeof setInterval> | null>(null);
  const intervalDropdownRef = useRef<HTMLDivElement>(null);

  // Panel management — persisted to localStorage
  const [panelOrder,      setPanelOrder]      = useState<PanelId[]>(loadPanelOrder);
  const [collapsedPanels, setCollapsedPanels] = useState<Set<PanelId>>(loadCollapsedPanels);
  const [dragOverPanel,   setDragOverPanel]   = useState<PanelId | null>(null);
  const [draggingId,      setDraggingId]      = useState<PanelId | null>(null);
  const draggingPanel = useRef<PanelId | null>(null);

  const settingsRef = useRef<HTMLDivElement>(null);
  const tf = BAR_TIMEFRAMES[tfIdx];

  // Persist panel state
  useEffect(() => { localStorage.setItem('ch_analysis_panel_order', JSON.stringify(panelOrder)); }, [panelOrder]);
  useEffect(() => { localStorage.setItem('ch_analysis_panel_collapsed', JSON.stringify([...collapsedPanels])); }, [collapsedPanels]);

  const togglePanel = (id: PanelId) =>
    setCollapsedPanels(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const handlePanelDrop = (targetId: PanelId) => {
    const fromId = draggingPanel.current;
    if (!fromId || fromId === targetId) { setDragOverPanel(null); return; }
    setPanelOrder(prev => {
      const arr = [...prev];
      const fi = arr.indexOf(fromId);
      const ti = arr.indexOf(targetId);
      arr.splice(fi, 1);
      arr.splice(ti, 0, fromId);
      return arr;
    });
    draggingPanel.current = null;
    setDraggingId(null);
    setDragOverPanel(null);
  };

  const toggleSubchart = (key: SubchartKey) =>
    setActiveSubcharts(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);

  const liveQuote = liveQuotes[symbol];

  // Clear stale data when symbol or timeframe changes so the loading spinner
  // shows for the new instrument instead of displaying old bars.
  const prevSymRef = useRef(symbol);
  const prevTfRef  = useRef(tf.value);
  useEffect(() => {
    if (prevSymRef.current !== symbol || prevTfRef.current !== tf.value) {
      setBars([]);
      setQuote(null);
      setLoadError(null);
      prevSymRef.current = symbol;
      prevTfRef.current  = tf.value;
    }
  }, [symbol, tf.value]);

  const loadData = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    setRefreshing(true);
    setLoadError(null);
    try {
      const [b, q] = await Promise.all([api.getBars(symbol, tf.value, tf.count), api.getQuote(symbol)]);
      if (b.length === 0) {
        console.warn(`No bars returned for ${symbol} (${tf.value})`);
        setLoadError(`No chart data available for ${symbol}. The pair may not be supported on Coinbase Exchange.`);
      }
      setBars(b); setQuote(q);
    } catch (err) {
      console.error('Analysis load err:', err);
      setLoadError(`Failed to load data for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (isInitial) setLoading(false);
    setRefreshing(false);
  }, [symbol, tf.value, tf.count]);

  useEffect(() => { loadData(true); }, [loadData]);

  // ── Auto-refresh logic ────────────────────────────────────────────────────
  useEffect(() => {
    if (autoRefreshTimer.current) clearInterval(autoRefreshTimer.current);
    if (countdownTimer.current)   clearInterval(countdownTimer.current);

    if (!autoRefresh) {
      setRefreshCountdown(0);
      return;
    }

    setRefreshCountdown(refreshInterval);

    countdownTimer.current = setInterval(() => {
      setRefreshCountdown(prev => (prev <= 1 ? refreshInterval : prev - 1));
    }, 1000);

    autoRefreshTimer.current = setInterval(() => {
      loadData(false);
      setRefreshCountdown(refreshInterval);
    }, refreshInterval * 1000);

    return () => {
      if (autoRefreshTimer.current) clearInterval(autoRefreshTimer.current);
      if (countdownTimer.current)   clearInterval(countdownTimer.current);
    };
  }, [autoRefresh, refreshInterval, loadData]);

  // Close interval dropdown on outside click
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (intervalDropdownRef.current && !intervalDropdownRef.current.contains(e.target as Node))
        setIntervalOpen(false);
    };
    if (intervalOpen) document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [intervalOpen]);

  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) setSettingsOpen(false);
    };
    if (settingsOpen) document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [settingsOpen]);

  const inst          = INSTRUMENTS[symbol];
  const signals       = useMemo(() => calcSimpleSignals(bars), [bars]);
  const aiScore       = useMemo(() => calcAITrendScore(bars),  [bars]);
  const multiTFATR    = useMemo(() => calcMultiTFATR(bars, tf.value), [bars, tf.value]);
  const sessionStatus = getSessionStatus(symbol);
  const displayQuote  = liveQuote ?? quote;

  const filteredInst = INSTRUMENT_LIST.filter(i =>
    searchQuery === '' ||
    i.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
    i.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const overlayLabels: Record<string, string> = { bb: 'BB', ema9: 'EMA9', ema21: 'EMA21', sma50: 'SMA50', sma200: 'SMA200', vwap: 'VWAP', volume: 'Vol', sr: 'S/R' };
  const overlayColors: Record<string, string> = { ema9: 'amber', ema21: 'red', sma50: 'cyan', sma200: 'green', bb: 'violet', vwap: 'blue', volume: 'gray', sr: 'orange' };

  // ── Panel content map ─────────────────────────────────────────────────────
  const panelContent: Record<PanelId, React.ReactNode> = {
    contractSpecs: inst ? (
      <div className="space-y-1.5">
        {([
          ['Symbol',     inst.symbol],
          ['Name',       inst.name],
          ['Exchange',   inst.exchange],
          ['Tick Size',  String(inst.tickSize)],
          ['Tick Value', `$${inst.tickValue.toFixed(2)}`],
          ['Point Val',  `$${inst.pointValue.toLocaleString()}`],
          ['Margin ~',   `$${inst.typicalMargin.toLocaleString()}`],
          ['Session',    `${inst.sessionOpen}–${inst.sessionClose} ET`],
          ['Status',     sessionStatus],
        ] as [string, string][]).map(([k, v]) => (
          <div key={k} className="flex items-center justify-between text-xs">
            <span className="text-gray-400">{k}</span>
            <span className={`font-semibold font-mono text-right truncate max-w-32 ${
              k === 'Status' ? (v === 'RTH' ? 'text-green-600' : v === 'ETH' ? 'text-amber-500' : 'text-gray-400') : 'text-gray-900'}`}>{v}</span>
          </div>
        ))}
      </div>
    ) : <p className="text-xs text-gray-400 py-1">No instrument data.</p>,

    signalSummary: signals ? (
      <div className="space-y-2">
        <SRow label="Trend"   value={signals.trend} color={signals.trend === 'Bullish' ? 'green' : signals.trend === 'Bearish' ? 'red' : 'gray'} />
        <SRow label="RSI 14"  value={`${signals.rsi.toFixed(1)} — ${signals.rsiInterp}`} color={signals.rsiInterp === 'Overbought' ? 'red' : signals.rsiInterp === 'Oversold' ? 'green' : 'gray'} />
        <SRow label="VWAP"    value={signals.aboveVwap ? 'Above ↑' : 'Below ↓'} color={signals.aboveVwap ? 'green' : 'red'} />
        <SRow label="ATR 14"  value={`${formatPrice(signals.atr, symbol)} (${(signals.atr / (inst?.tickSize ?? 0.25)).toFixed(0)} tks)`} color="gray" />
        <SRow label="EMA 9"   value={formatPrice(signals.e9, symbol)}  color={signals.e9 > signals.e21 ? 'green' : 'red'} />
        <SRow label="EMA 21"  value={formatPrice(signals.e21, symbol)} color="gray" />
        <SRow label="EMA9/21" value={signals.e9 > signals.e21 ? '✅ Bull cross' : '🔴 Bear cross'} color={signals.e9 > signals.e21 ? 'green' : 'red'} />
      </div>
    ) : <p className="text-xs text-gray-400 py-1">Insufficient bars.</p>,

    atrTerrain: <ATRTrendContent rows={multiTFATR} baseTFLabel={tf.label} />,

    aiScore: aiScore ? (
      <AIScoreContent score={aiScore} showFormula={showFormula} onToggleFormula={() => setShowFormula(f => !f)} />
    ) : (
      <p className="text-xs text-gray-400 py-1">{bars.length < 55 ? 'Need ≥55 bars to compute.' : 'Computing…'}</p>
    ),
  };

  return (
    <div className="flex flex-col h-full">
      {/* ── Top Bar ── */}
      <div className="bg-white border-b border-gray-200 px-5 py-2.5 flex items-center gap-3 flex-shrink-0 flex-wrap">
        {/* Symbol picker */}
        <div className="relative flex-shrink-0">
          <button onClick={() => setSearchOpen(!searchOpen)}
            className="flex items-center gap-2 px-3 py-1.5 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg text-sm font-semibold min-w-28">
            <span className="font-mono text-blue-700">{symbol}</span>
            <ChevronDown className="w-3 h-3 text-gray-400" />
          </button>
          {searchOpen && (
            <div className="absolute top-full left-0 mt-1 w-72 bg-white border border-gray-200 rounded-xl shadow-xl z-50">
              <div className="p-2">
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                  <input autoFocus value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search symbol or name…"
                    className="w-full pl-8 pr-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-gray-50 focus:outline-none focus:border-blue-400" />
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-gray-50">
                {filteredInst.slice(0, 25).map(i => (
                  <button key={i.symbol} onClick={() => { setSymbol(i.symbol); setSearchOpen(false); setSearchQuery(''); }}
                    className={`w-full flex items-center justify-between px-3 py-2 hover:bg-blue-50 text-left ${i.symbol === symbol ? 'bg-blue-50' : ''}`}>
                    <div>
                      <span className="font-mono font-bold text-blue-700 text-sm">{i.symbol}</span>
                      <span className="text-xs text-gray-500 ml-2">{i.name}</span>
                    </div>
                    <span className="text-xs text-gray-400">{i.exchange}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Quick picks */}
        <div className="flex gap-1 flex-shrink-0">
          {QUICK_PICKS.map(sym => (
            <button key={sym} onClick={() => setSymbol(sym)}
              className={`px-2.5 py-1 rounded-md text-xs font-mono font-semibold transition-all ${sym === symbol ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
              {sym}
            </button>
          ))}
        </div>

        {/* Live price */}
        {displayQuote && (
          <div className="flex items-center gap-2 pl-3 border-l border-gray-200">
            <span className="text-lg font-bold font-mono text-gray-900">{formatPrice(displayQuote.last, symbol)}</span>
            <span className={`text-sm font-mono font-semibold ${displayQuote.change >= 0 ? 'text-green-600' : 'text-red-500'}`}>
              {displayQuote.change >= 0 ? '+' : ''}{formatPrice(displayQuote.change, symbol)}{' '}
              ({displayQuote.changePct >= 0 ? '+' : ''}{displayQuote.changePct.toFixed(3)}%)
            </span>
            <span className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold ${isLive ? 'bg-green-50 text-green-700' : 'bg-gray-50 text-gray-400'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-green-500 animate-pulse' : 'bg-gray-300'}`} />
              {isLive ? 'Live' : '5s'}
            </span>
          </div>
        )}

        {/* Tab switcher */}
        <div className="flex gap-1 ml-auto bg-gray-100 rounded-lg p-0.5">
          <button onClick={() => setMainTab('chart')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${mainTab === 'chart' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            📊 Chart
          </button>
          <button onClick={() => setMainTab('backtest')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all flex items-center gap-1.5 ${mainTab === 'backtest' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            <FlaskConical size={12} /> Backtester
          </button>
        </div>

        {/* Settings gear (chart only) */}
        {mainTab === 'chart' && (
          <div className="relative" ref={settingsRef}>
            <button onClick={() => setSettingsOpen(!settingsOpen)}
              className={`p-1.5 rounded-md transition-colors ${settingsOpen ? 'bg-blue-50 text-blue-600' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-50'}`}>
              <Settings2 className="w-4 h-4" />
            </button>
            {settingsOpen && (
              <div className="absolute top-full right-0 mt-2 w-80 bg-white border border-gray-200 rounded-xl shadow-2xl z-50">
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
                  <span className="font-semibold text-sm text-gray-900">Chart Settings</span>
                  <button onClick={() => setSettingsOpen(false)} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
                </div>
                <div className="p-4 space-y-4">
                  {/* Overlays */}
                  <div>
                    <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Overlays</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {Object.entries(overlays).map(([key, val]) => {
                        const color = overlayColors[key] ?? 'gray';
                        const dotClass = color === 'amber' ? 'bg-amber-400' : color === 'red' ? 'bg-red-400' : color === 'cyan' ? 'bg-cyan-400' : color === 'green' ? 'bg-green-500' : color === 'violet' ? 'bg-violet-500' : color === 'blue' ? 'bg-blue-500' : color === 'orange' ? 'bg-orange-500' : 'bg-gray-400';
                        return (
                          <label key={key} className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-pointer transition-colors select-none ${val ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
                            <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${dotClass}`} />
                            <span className="text-xs font-semibold text-gray-700">{overlayLabels[key]}</span>
                            <input type="checkbox" checked={val} onChange={() => setOverlays(o => ({ ...o, [key]: !o[key as keyof typeof o] }))} className="ml-auto" />
                          </label>
                        );
                      })}
                    </div>
                    {overlays.sr && (
                      <div className="mt-2 px-2.5 py-1.5 bg-orange-50 border border-orange-100 rounded-lg text-[10px] text-orange-700 leading-snug">
                        🟥 <b>Red</b> = Resistance · 🟩 <b>Green</b> = Support<br/>
                        Line thickness = touch strength. Dashed = 1–2 touches, Solid ≥ 3.
                      </div>
                    )}
                  </div>
                  {/* Cross Signals */}
                  <div>
                    <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Cross Signals</div>
                    <div className="space-y-1.5">
                      {([
                        { key: 'emaCross',   label: 'EMA 9/21 Cross',  desc: 'E↑/E↓ arrows on candles',   dotColor: 'bg-amber-400' },
                        { key: 'vwapCross',  label: 'VWAP Cross',      desc: 'V↑/V↓ circles on candles',  dotColor: 'bg-blue-500'  },
                        { key: 'macdCross',  label: 'MACD Cross',      desc: 'M↑/M↓ arrows on candles',   dotColor: 'bg-sky-500'   },
                        { key: 'buyArrows',  label: 'Buy Arrows',      desc: 'Show bullish entries',       dotColor: 'bg-green-500' },
                        { key: 'sellArrows', label: 'Sell Arrows',     desc: 'Show bearish entries',       dotColor: 'bg-red-500'   },
                      ] as const).map(({ key, label, desc, dotColor }) => (
                        <label key={key} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg border cursor-pointer transition-colors select-none ${signalLabels[key] ? 'border-indigo-200 bg-indigo-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
                          <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${dotColor}`} />
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-semibold text-gray-800">{label}</div>
                            <div className="text-xs text-gray-400">{desc}</div>
                          </div>
                          <input type="checkbox" checked={signalLabels[key]} onChange={() => setSignalLabels(s => ({ ...s, [key]: !s[key] }))} />
                        </label>
                      ))}
                    </div>
                  </div>
                  {/* Sub-charts */}
                  <div>
                    <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Sub-Charts</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {([
                        { key: 'RSI'   as SubchartKey, label: 'RSI 14',       dot: 'bg-violet-500', desc: 'Relative Strength' },
                        { key: 'MACD'  as SubchartKey, label: 'MACD 12/26/9', dot: 'bg-blue-500',   desc: 'Avg Convergence'   },
                        { key: 'ATR'   as SubchartKey, label: 'ATR 14',       dot: 'bg-amber-500',  desc: 'Avg True Range'    },
                        { key: 'STOCH' as SubchartKey, label: 'Stoch 14,3',   dot: 'bg-emerald-500',desc: 'Stochastic %K/%D'  },
                      ]).map(({ key, label, dot, desc }) => {
                        const active = activeSubcharts.includes(key);
                        return (
                          <button key={key} onClick={() => toggleSubchart(key)}
                            className={`flex items-start gap-2 px-2.5 py-2 rounded-lg border text-left transition-all ${active ? 'border-indigo-300 bg-indigo-50' : 'border-gray-200 bg-white hover:border-indigo-200 hover:bg-gray-50'}`}>
                            <div className={`w-2 h-2 rounded-full mt-0.5 flex-shrink-0 ${dot} ${active ? 'opacity-100' : 'opacity-40'}`} />
                            <div className="min-w-0">
                              <div className={`text-xs font-semibold leading-tight ${active ? 'text-indigo-700' : 'text-gray-600'}`}>{label}</div>
                              <div className="text-[10px] text-gray-400 leading-tight mt-0.5">{desc}</div>
                            </div>
                            {active && <span className="ml-auto text-[10px] font-bold text-indigo-500 mt-0.5">ON</span>}
                          </button>
                        );
                      })}
                    </div>
                    {activeSubcharts.length > 0 && (
                      <button onClick={() => setActiveSubcharts([])}
                        className="mt-1.5 w-full text-[10px] text-gray-400 hover:text-red-500 transition-colors text-right pr-1">
                        Clear all
                      </button>
                    )}
                  </div>
                  {/* Visible Bars */}
                  <div>
                    <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Visible Bars</div>
                    <div className="flex gap-1.5">
                      {[50, 100, 150, 200].map(n => (
                        <button key={n} onClick={() => setVisibleBars(n)}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-all ${visibleBars === n ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <button onClick={() => loadData(false)} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-md">
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>

        {/* ── Auto-Refresh control ── */}
        <div className="flex items-center flex-shrink-0">
          {/* Toggle button */}
          <button
            onClick={() => setAutoRefresh(r => !r)}
            title={autoRefresh ? 'Turn off auto refresh' : 'Turn on auto refresh'}
            className={`flex items-center gap-1.5 pl-2.5 pr-2.5 py-1.5 rounded-l-lg border text-xs font-semibold transition-all ${
              autoRefresh
                ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:text-gray-800'
            }`}
          >
            <Timer className="w-3.5 h-3.5 flex-shrink-0" />
            {autoRefresh ? (
              <span className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-200 animate-pulse flex-shrink-0" />
                <span className="tabular-nums">{refreshCountdown}s</span>
              </span>
            ) : (
              <span>Auto Refresh</span>
            )}
          </button>

          {/* Interval picker */}
          <div className="relative" ref={intervalDropdownRef}>
            <button
              onClick={() => setIntervalOpen(o => !o)}
              title="Set refresh interval"
              className={`flex items-center gap-0.5 pl-1.5 pr-2 py-1.5 rounded-r-lg border-t border-b border-r text-xs font-semibold transition-all ${
                autoRefresh
                  ? 'bg-blue-500 text-blue-100 border-blue-500 hover:bg-blue-600'
                  : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50 hover:text-gray-700'
              }`}
            >
              {refreshInterval}s
              <ChevronDown className={`w-3 h-3 ml-0.5 transition-transform ${intervalOpen ? 'rotate-180' : ''}`} />
            </button>

            {intervalOpen && (
              <div className="absolute top-full right-0 mt-1 w-32 bg-white border border-gray-200 rounded-xl shadow-xl z-50 overflow-hidden">
                <div className="px-3 py-2 border-b border-gray-100">
                  <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Interval</span>
                </div>
                {AUTO_REFRESH_OPTIONS.map(sec => (
                  <button
                    key={sec}
                    onClick={() => {
                      setRefreshInterval(sec);
                      setIntervalOpen(false);
                      if (autoRefresh) setRefreshCountdown(sec);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs font-semibold transition-colors hover:bg-blue-50 ${
                      sec === refreshInterval ? 'text-blue-600 bg-blue-50' : 'text-gray-700'
                    }`}
                  >
                    <span>{sec} seconds</span>
                    {sec === refreshInterval && (
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-500 flex-shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Backtest tab ── */}
      {mainTab === 'backtest' && (
        <div className="flex-1 overflow-hidden p-4">
          <BacktesterPanel bars={bars} symbol={symbol} />
        </div>
      )}

      {/* ── Chart tab ── */}
      {mainTab === 'chart' && (
        <>
          {/* ── Active + Timeframe sub-bar (merged) ── */}
          <div className="bg-white border-b border-gray-100 px-4 py-1.5 flex items-center gap-2 flex-shrink-0 flex-wrap">
            {/* Active overlays */}
            <span className="text-xs text-gray-400 font-medium flex-shrink-0">Active:</span>
            {Object.entries(overlays).filter(([, v]) => v).map(([key]) => (
              <span key={key} className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs rounded font-semibold flex-shrink-0">
                {overlayLabels[key]}
              </span>
            ))}
            {Object.entries(signalLabels).filter(([, v]) => v).map(([key]) => (
              <span key={key} className="px-2 py-0.5 bg-indigo-50 text-indigo-700 text-xs rounded font-semibold border border-indigo-100 flex-shrink-0">
                {key === 'emaCross' ? 'EMA✕' : key === 'vwapCross' ? 'VWAP✕' : key === 'buyArrows' ? '▲Buy' : '▼Sell'}
              </span>
            ))}

            {/* Separator */}
            <div className="w-px h-4 bg-gray-200 mx-1 flex-shrink-0" />

            {/* Timeframe selector — moved here from top bar */}
            <div className="flex gap-0.5 bg-gray-100 rounded-lg p-0.5 flex-shrink-0">
              {BAR_TIMEFRAMES.map((t, i) => (
                <button key={t.label} onClick={() => setTfIdx(i)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-all ${
                    i === tfIdx ? 'bg-white text-blue-700 shadow-sm font-bold' : 'text-gray-500 hover:text-gray-700'}`}>
                  {t.label}
                </button>
              ))}
            </div>

            {/* Candle count */}
            <span className="ml-auto text-xs text-gray-400 flex-shrink-0">{bars.length} candles</span>
          </div>

          <div className="flex flex-1 overflow-hidden">
            {/* Chart Area */}
            <div className="flex-1 p-4 overflow-y-auto min-w-0">
              {loading && bars.length === 0 ? (
                <div className="flex items-center justify-center h-80">
                  <RefreshCw className="w-6 h-6 text-blue-500 animate-spin" />
                </div>
              ) : loadError && bars.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-80 gap-3">
                  <div className="text-red-500 text-sm font-medium text-center max-w-md">{loadError}</div>
                  <button onClick={() => loadData(true)} className="px-4 py-1.5 bg-blue-600 text-white text-xs rounded-lg hover:bg-blue-700">
                    Retry
                  </button>
                </div>
              ) : (
                <div className="bg-white rounded-xl border border-gray-200 p-4">
                  <PriceChartTV
                    bars={bars} symbol={symbol} timeframe={tf.value}
                    overlays={overlays} subcharts={activeSubcharts}
                    signalLabels={signalLabels} visibleBars={visibleBars}
                    height={activeSubcharts.length === 0 ? 480 : activeSubcharts.length === 1 ? 540 : activeSubcharts.length === 2 ? 620 : activeSubcharts.length === 3 ? 700 : 780}
                  />
                </div>
              )}
            </div>

            {/* ── Right Sidebar — collapsible + reorderable ── */}
            <div className="w-72 bg-gray-50 border-l border-gray-200 overflow-y-auto flex-shrink-0 p-3 space-y-2">

              {/* Hint shown only when no panels are collapsed */}
              <p className="text-[9px] text-gray-300 text-center select-none px-1">
                Drag <GripVertical className="inline w-2.5 h-2.5" /> to reorder · click chevron to collapse
              </p>

              {panelOrder.map(panelId => {
                const def = PANEL_DEFS[panelId];
                const isCollapsed = collapsedPanels.has(panelId);
                const isDragOver  = dragOverPanel === panelId;

                return (
                  <SidebarPanel
                    key={panelId}
                    id={panelId}
                    title={def.title}
                    emoji={def.emoji}
                    collapsed={isCollapsed}
                    isDragging={draggingId === panelId}
                    isDragOver={isDragOver}
                    onToggle={() => togglePanel(panelId)}
                    onDragStart={() => { draggingPanel.current = panelId; setDraggingId(panelId); }}
                    onDragOver={() => setDragOverPanel(panelId)}
                    onDragEnd={() => { draggingPanel.current = null; setDraggingId(null); setDragOverPanel(null); }}
                    onDrop={() => handlePanelDrop(panelId)}
                  >
                    {panelContent[panelId]}
                  </SidebarPanel>
                );
              })}

              {/* Backtest shortcut — not a draggable panel, always at bottom */}
              <button onClick={() => setMainTab('backtest')}
                className="w-full py-2.5 border-2 border-dashed border-blue-200 text-blue-600 hover:border-blue-400 hover:bg-blue-50 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 mt-1">
                <FlaskConical size={14} />
                Run Strategy Backtest on {symbol}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── SRow ─────────────────────────────────────────────────────────────────────

function SRow({ label, value, color }: { label: string; value: string; color: string }) {
  const colors: Record<string, string> = { green: 'text-green-600', red: 'text-red-500', gray: 'text-gray-700' };
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-gray-400">{label}</span>
      <span className={`font-semibold ${colors[color] || colors.gray}`}>{value}</span>
    </div>
  );
}

// ─── SidebarPanel ─────────────────────────────────────────────────────────────

interface SidebarPanelProps {
  id: string;
  title: string;
  emoji?: string;
  collapsed: boolean;
  isDragging: boolean;
  isDragOver: boolean;
  onToggle: () => void;
  onDragStart: () => void;
  onDragOver: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
  children: React.ReactNode;
}

function SidebarPanel({ title, emoji, collapsed, isDragging, isDragOver, onToggle, onDragStart, onDragOver, onDragEnd, onDrop, children }: SidebarPanelProps) {
  // We control `draggable` imperatively so that ONLY a mousedown on the
  // header row can initiate a drag — avoiding accidental drags from content.
  const panelRef = useRef<HTMLDivElement>(null);

  const enableDrag  = () => { if (panelRef.current) panelRef.current.draggable = true; };
  const disableDrag = () => { if (panelRef.current) panelRef.current.draggable = false; };

  return (
    <div
      ref={panelRef}
      // draggable starts false; header mousedown flips it to true
      onDragStart={e => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragOver={e => { e.preventDefault(); onDragOver(); }}
      onDragEnd={() => { disableDrag(); onDragEnd(); }}
      onDrop={e => { e.preventDefault(); disableDrag(); onDrop(); }}
      className={`rounded-xl border bg-white transition-all duration-150 ${
        isDragOver ? 'border-blue-400 ring-2 ring-blue-100 shadow-md' : 'border-gray-200'
      } ${isDragging ? 'opacity-40 scale-[0.98]' : ''}`}
    >
      {/* Header — the only zone that enables dragging */}
      <div
        className="flex items-center gap-2 px-3 py-2.5 cursor-grab active:cursor-grabbing select-none"
        onMouseDown={enableDrag}
        onMouseUp={disableDrag}
      >
        <GripVertical className="w-3.5 h-3.5 text-gray-300 flex-shrink-0" />
        {emoji && <span className="text-sm leading-none">{emoji}</span>}
        <span className="text-xs font-semibold text-gray-700 flex-1 truncate">{title}</span>
        <button
          onClick={e => { e.stopPropagation(); onToggle(); }}
          onMouseDown={e => e.stopPropagation()} // don't activate drag from the collapse button
          className="p-0.5 rounded hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
        >
          <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${collapsed ? '-rotate-90' : ''}`} />
        </button>
      </div>

      {/* Content — mousedown here must NOT enable drag */}
      {!collapsed && (
        <div
          className="px-3 pb-3 border-t border-gray-100 pt-2.5"
          onMouseDown={e => e.stopPropagation()}
        >
          {children}
        </div>
      )}
    </div>
  );
}

// ─── ATR Volatility Terrain content ───────────────────────────────────────────

function formatTFLabel(minutes: number): string {
  if (minutes < 60)   return `${minutes}m`;
  if (minutes < 1440) { const h = Math.floor(minutes / 60); const m = minutes % 60; return m > 0 ? `${h}h${m}m` : `${h}h`; }
  return `${Math.round(minutes / 1440)}d`;
}

function ATRTrendContent({ rows, baseTFLabel }: { rows: ATRTFRow[]; baseTFLabel: string }) {
  const anyExpanding   = rows.some(r => r.trend === 'expanding');
  const anyContracting = rows.some(r => r.trend === 'contracting' && !anyExpanding);
  const regimeShifts   = rows.filter(r => r.regimeShift);

  return (
    <div>
      {/* Global badge */}
      {(anyExpanding || anyContracting) && (
        <div className={`mb-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
          anyExpanding ? 'bg-amber-50 border-amber-200 text-amber-600' : 'bg-sky-50 border-sky-200 text-sky-600'}`}>
          {anyExpanding ? '🔥 Vol Expanding' : '❄️ Vol Compressing'}
        </div>
      )}

      {/* Column headers */}
      <div className="flex items-center gap-1 px-1 mb-1">
        <span className="text-[9px] text-gray-400 w-8">TF</span>
        <span className="text-[9px] text-gray-400 w-14 text-right">ATR</span>
        <span className="text-[9px] text-gray-400 w-14 text-right">5-bar Δ</span>
        <span className="text-[9px] text-gray-400 flex-1 text-right">Regime</span>
      </div>

      <div className="space-y-1">
        {rows.map(row => {
          if (row.bars < 15 || row.atr === 0) {
            return (
              <div key={row.tfMin} className="flex items-center gap-1 px-1.5 py-1.5 rounded-lg bg-gray-50">
                <span className="font-mono font-bold text-[10px] text-gray-400 w-8">{formatTFLabel(row.tfMin)}</span>
                <span className="text-[9px] text-gray-300 flex-1 text-center">need more bars</span>
              </div>
            );
          }
          const isExp = row.trend === 'expanding';
          const isCon = row.trend === 'contracting';
          const icon  = isExp ? '▲' : isCon ? '▼' : '═';
          const rowBg = isExp ? 'bg-amber-50 border border-amber-100' : isCon ? 'bg-sky-50 border border-sky-100' : 'bg-gray-50 border border-gray-100';
          const tc    = isExp ? 'text-amber-600' : isCon ? 'text-sky-500' : 'text-gray-400';
          const regLbl = row.regimeShift ? '↺ Shift'
            : isExp && row.pctChange > 12 ? '🔥 Hot'
            : isExp ? '↑ Rising'
            : isCon && row.pctChange < -12 ? '❄️ Cold'
            : isCon ? '↓ Cool' : '═ Flat';
          return (
            <div key={row.tfMin} className={`flex items-center gap-1 px-1.5 py-1.5 rounded-lg ${rowBg}`}>
              <span className={`font-mono font-bold text-[11px] w-8 ${tc}`}>{formatTFLabel(row.tfMin)}</span>
              <span className="font-mono text-[11px] text-gray-800 w-14 text-right font-semibold">
                {row.atr < 1 ? row.atr.toFixed(4) : row.atr.toFixed(2)}
              </span>
              <span className={`font-mono text-[10px] font-bold w-14 text-right ${tc}`}>
                {icon} {row.pctChange > 0 ? '+' : ''}{row.pctChange.toFixed(1)}%
              </span>
              <span className={`text-[10px] font-semibold flex-1 text-right ${row.regimeShift ? 'text-purple-600 font-bold' : tc}`}>{regLbl}</span>
            </div>
          );
        })}
      </div>

      {regimeShifts.length > 0 && (
        <div className="mt-2 px-2 py-1.5 bg-purple-50 border border-purple-200 rounded-lg">
          <span className="text-[10px] text-purple-700 font-semibold">
            ↺ Regime shift at {regimeShifts.map(r => formatTFLabel(r.tfMin)).join(', ')} — ATR direction reversed vs prior window.
          </span>
        </div>
      )}
      <p className="mt-2 text-[9px] text-gray-400 leading-tight">
        ATR(14) on {baseTFLabel}×[1,2,3,6] aggregated bars. Expansion = breakout risk. Compression = range ahead.
      </p>
    </div>
  );
}

// ─── AI Direction Score content ───────────────────────────────────────────────

const COMP_META: Array<{ key: keyof AIScoreResult['components']; label: string; weight: string; desc: string }> = [
  { key: 'emaStructure',    label: 'EMA Stack',   weight: '20%', desc: 'EMA9/EMA21/SMA50 alignment + EMA9 5-bar slope' },
  { key: 'momentum',        label: 'Momentum',    weight: '18%', desc: 'ATR-normalised ROC, acceleration, consec closes' },
  { key: 'rsiRegime',       label: 'RSI Regime',  weight: '15%', desc: 'RSI position vs 50 + 5-bar slope direction' },
  { key: 'vwapConviction',  label: 'VWAP',        weight: '12%', desc: 'VWAP distance in ATR units + bar streak' },
  { key: 'volumeConviction',label: 'Volume',       weight: '20%', desc: 'Rel. vol × directional vol ratio × acceleration' },
  { key: 'regimeStrength',  label: 'Regime/ADX',  weight: '15%', desc: '±DM directional dominance + ATR expansion bonus' },
];

function AIScoreContent({ score, showFormula, onToggleFormula }: { score: AIScoreResult; showFormula: boolean; onToggleFormula: () => void }) {
  const { total, label, confidence, components, insight, relVol, adxProxy, atrExpanding } = score;

  const isStrongBull = total >= 72;
  const isBull       = total >= 58;
  const isNeutral    = total >= 43;
  const isBear       = total >= 28;

  const pill = isStrongBull ? 'bg-green-100 border-green-300 text-green-700'
    : isBull    ? 'bg-lime-100 border-lime-300 text-lime-700'
    : isNeutral ? 'bg-amber-100 border-amber-300 text-amber-700'
    : isBear    ? 'bg-orange-100 border-orange-300 text-orange-700'
    : 'bg-red-100 border-red-300 text-red-700';

  const barFill = isStrongBull ? '#22c55e' : isBull ? '#84cc16' : isNeutral ? '#f59e0b' : isBear ? '#f97316' : '#ef4444';

  function compColor(s: number) {
    return s >= 68 ? '#22c55e' : s >= 55 ? '#84cc16' : s >= 45 ? '#d1d5db' : s >= 32 ? '#fb923c' : '#ef4444';
  }

  return (
    <div>
      {/* Big score */}
      <div className={`rounded-xl border p-3 mb-3 ${pill}`}>
        <div className="flex items-end justify-center gap-1">
          <span className="text-4xl font-black font-mono leading-none">{total}</span>
          <span className="text-base font-semibold opacity-60 mb-0.5">/100</span>
        </div>
        <div className="text-center text-sm font-bold mt-0.5">{label}</div>
        <div className="relative mt-2.5 h-3 bg-white/50 rounded-full overflow-hidden">
          <div className="absolute h-full rounded-full transition-all duration-500" style={{ width: `${total}%`, backgroundColor: barFill }} />
          <div className="absolute top-0 bottom-0 w-px bg-gray-400/40" style={{ left: '50%' }} />
        </div>
        <div className="flex justify-between text-[9px] opacity-60 mt-0.5 px-0.5"><span>Bear</span><span>50</span><span>Bull</span></div>
        <div className="mt-2 flex items-center justify-center gap-2 text-[10px] opacity-75">
          <span>Conf <strong>{confidence}%</strong></span>
          <span>·</span><span>Vol <strong>{relVol.toFixed(2)}x</strong></span>
          <span>·</span><span>ADX≈<strong>{(adxProxy * 100).toFixed(0)}</strong></span>
          <span>·</span><span>ATR <strong>{atrExpanding ? '▲' : '▼'}</strong></span>
        </div>
      </div>

      {/* Component breakdown */}
      <div className="space-y-2 mb-3">
        {COMP_META.map(({ key, label: lbl, weight }) => {
          const comp = components[key];
          return (
            <div key={key} title={comp.label}>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-gray-500 w-20 flex-shrink-0 leading-tight">{lbl}</span>
                <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all duration-300" style={{ width: `${comp.score}%`, backgroundColor: compColor(comp.score) }} />
                </div>
                <span className="text-[10px] font-mono font-bold text-gray-700 w-6 text-right">{comp.score}</span>
                <span className="text-[9px] text-gray-300 w-7 text-right">{weight}</span>
              </div>
              <p className="text-[9px] text-gray-400 ml-[88px] leading-tight truncate mt-0.5">{comp.label}</p>
            </div>
          );
        })}
      </div>

      {/* Insight */}
      <div className="pt-2.5 border-t border-gray-100 text-[11px] text-gray-600 leading-snug mb-2.5">
        {insight}
      </div>

      {/* Formula toggle */}
      <button onClick={onToggleFormula}
        className="flex items-center gap-1 text-[10px] text-gray-400 hover:text-blue-500 transition-colors mb-1">
        <Info className="w-3 h-3" />
        {showFormula ? 'Hide formula' : 'Show formula'}
      </button>

      {showFormula && (
        <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg space-y-1.5">
          <p className="text-[10px] font-bold text-blue-700 mb-1">Weighted Formula (0–100)</p>
          {COMP_META.map(({ label: lbl, weight, desc }) => (
            <div key={lbl} className="flex items-start gap-1.5">
              <span className="text-[9px] font-bold text-blue-500 w-6 mt-0.5 flex-shrink-0">{weight}</span>
              <p className="text-[9px] text-blue-700 leading-tight"><strong>{lbl}:</strong> {desc}</p>
            </div>
          ))}
          <p className="text-[9px] text-blue-500 border-t border-blue-200 pt-1.5 mt-1">50 = neutral · &gt;50 = bullish · &lt;50 = bearish</p>
        </div>
      )}
    </div>
  );
}
