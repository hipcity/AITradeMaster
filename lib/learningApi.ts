/**
 * Crypto Hunter — Learning Engine API client
 * All calls go through the Hono edge function.
 */

import { projectId, publicAnonKey } from '/utils/supabase/info';

const BASE = `https://${projectId}.supabase.co/functions/v1/make-server-6e9e43d3/crypto/learn`;

const headers = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${publicAnonKey}`,
});

async function post<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: headers(),
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: headers() });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as T;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Recommendation {
  id: string;
  type: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  current: string;
  recommended: string;
  reason: string;
  impact: string;
  confidence: number;
  applied?: boolean;
  appliedAt?: string;
}

export interface HunterLearningState {
  id: string;
  hunter_id: string;
  hunter_name: string;
  symbol: string;
  direction: string;
  total_trades_analyzed: number;
  win_rate: number;
  avg_win_pnl: number;
  avg_loss_pnl: number;
  profit_factor: number;
  avg_hold_mins_win: number;
  avg_hold_mins_loss: number;
  target_hit_rate: number;
  stop_hit_rate: number;
  best_session: string | null;
  best_hours: number[];
  hour_stats: Record<string, { wins: number; total: number; pnl: number }>;
  session_stats: Record<string, { wins: number; total: number; pnl: number }>;
  exit_reason_stats: Record<string, number>;
  optimal_stop_ticks: number | null;
  optimal_target_ticks: number | null;
  optimal_max_hold_mins: number | null;
  /** MFE: avg peak ticks reached by losing trades before reversing */
  avg_loser_mfe: number | null;
  /** MFE: avg peak ticks reached by winning trades */
  avg_winner_mfe: number | null;
  /** % of losing trades that went into profit before reversing (had MFE > 0) */
  loss_reversal_rate: number;
  /** # of losing trades with recorded MFE data */
  losers_with_mfe_count: number;
  recommendations: Recommendation[];
  grade: string;
  confidence_level: string;
  last_analyzed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncResult {
  synced: number;
  perHunter: Record<string, number>;
  message: string;
}

export interface AnalyzeAllResult {
  success: boolean;
  analyzed: number;
  results: Array<{
    hunterId: string;
    hunterName: string;
    grade: string;
    trades: number;
    winRate: number;
    recommendations: number;
    error?: string;
  }>;
}

// ─── API calls ────────────────────────────────────────────────────────────────

/** Step 1: Ingest closed trades → analysis table */
export const syncTrades = () =>
  post<SyncResult>('/sync-trades');

/** Step 2a: Analyze all active hunters */
export const analyzeAll = () =>
  post<AnalyzeAllResult>('/analyze-all');

/** Step 2b: Analyze one specific hunter */
export const analyzeHunter = (hunterId: string) =>
  post<{ success: boolean; state: HunterLearningState }>(`/analyze/${hunterId}`);

/** Get all learning states (for the overview page) */
export const getOverview = () =>
  get<{ data: HunterLearningState[] }>('/overview');

/** Get learning state for one hunter */
export const getInsights = (hunterId: string) =>
  get<{ data: HunterLearningState | null }>(`/insights/${hunterId}`);

/** Get raw trade analysis records for a hunter */
export const getTradeHistory = (hunterId: string) =>
  get<{ data: any[] }>(`/trades/${hunterId}`);

/** Apply a recommendation to a hunter's settings */
export const applyRecommendation = (hunterId: string, recommendationId: string) =>
  post<{ success: boolean; applied: boolean; changes: Record<string, any>; manualNote?: string }>(
    `/apply/${hunterId}`,
    { recommendationId },
  );

/**
 * Convenience: sync trades then analyze a specific hunter.
 * Called automatically after every trade close. Fire-and-forget safe — rejects
 * are caught internally so they never bubble up to the UI.
 */
export const autoAnalyze = async (hunterId: string): Promise<void> => {
  try {
    await post<SyncResult>('/sync-trades');
    await post<{ success: boolean; state: HunterLearningState }>(`/analyze/${hunterId}`);
  } catch (e) {
    console.warn('autoAnalyze failed (non-fatal):', e);
  }
};