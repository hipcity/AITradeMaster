import { projectId, publicAnonKey } from '/utils/supabase/info';
import type { AccountData, AppSettings, HunterSetup, Order, Position, Quote, Trade, OHLCVBar } from '../types/futures';
import { fetchCoinbaseBars, fetchCoinbaseQuote, fetchCoinbaseBatchQuotes } from './coinbaseDataService';

/**
 * Crypto Hunter — AI Trader
 *
 * API base still points to the existing /futures Hono server while the new
 * /crypto server route (crypto_exchange.tsx) is being built.  Once the backend
 * crypto server is deployed, change this constant to:
 *   `.../make-server-6e9e43d3/crypto`
 *
 * ⚠️  Secrets required in Supabase Edge Function environment:
 *   COINBASE_API_KEY     — Coinbase Advanced Trade API key
 *   COINBASE_API_SECRET  — Coinbase Advanced Trade API secret
 */
const BASE = `https://${projectId}.supabase.co/functions/v1/make-server-6e9e43d3/crypto`;
const HEADERS = { 'Authorization': `Bearer ${publicAnonKey}`, 'Content-Type': 'application/json' };

/** Fetch with a configurable hard timeout so stalled requests never block the poll cycle. */
/**
 * Low-level fetch wrapper with a hard abort timeout.
 * Throws on network error or non-2xx response.
 */
async function req<T>(method: string, path: string, body?: unknown, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: HEADERS,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error((err as any).error || `API error ${res.status}`);
    }
    return res.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * req() with automatic retry for transient network / server errors.
 *
 * Retries up to `maxAttempts` times with exponential back-off.
 * Only retries on:
 *  - Network-level errors (TypeError — fetch failed / connection reset)
 *  - HTTP 5xx responses whose body contains connection-reset keywords
 * Does NOT retry on 4xx (client error) or AbortError (timeout).
 */
async function reqWithRetry<T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 8000,
  maxAttempts = 3,
  baseDelayMs = 200,
  /** When true, timeouts are retried too (cold-start use-case). Default: false. */
  retryOnTimeout = false,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await req<T>(method, path, body, timeoutMs);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout   = msg.startsWith('Request timed out');
      const isClientErr = msg.startsWith('API error 4');
      // Retry on: network errors, connection resets, 502/503, and (optionally) timeouts.
      // Never retry 4xx — those are caller bugs, not transient failures.
      const isTransient =
        !isClientErr && (
          (isTimeout && retryOnTimeout) ||
          err instanceof TypeError ||           // fetch network error
          msg.includes('connection reset') ||
          msg.includes('Failed to fetch') ||
          msg.includes('NetworkError') ||
          msg.includes('503') ||               // service unavailable
          msg.includes('502')                  // bad gateway
        );
      if (!isTransient || attempt === maxAttempts) break;
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      console.warn(`API ${method} ${path}: transient error (attempt ${attempt}/${maxAttempts}): ${msg}. Retrying in ${delay}ms…`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

// ─── HEALTH ──────────────────────────────────────────────────────────────────
export const healthCheck = () => req<{ status: string }>('GET', '/health');

// ─── COINBASE CONNECTION ──────────────────────────────────────────────────────
// ⚠️  COINBASE_API_KEY and COINBASE_API_SECRET must be set as Supabase secrets.
// Run: supabase secrets set COINBASE_API_KEY=your_key COINBASE_API_SECRET=your_secret

export const coinbaseStatus = () =>
  req<{ connected: boolean; environment: string; connectedAt: string | null }>('GET', '/coinbase/status');

export const coinbaseConnect = (environment: 'sandbox' | 'production') =>
  req<{ success: boolean; message: string }>('POST', '/coinbase/connect', { environment });

export const coinbaseDisconnect = () =>
  req<{ success: boolean }>('POST', '/coinbase/disconnect');

export const getCoinbaseBalances = () =>
  req<{ data: { totalUSD: number; available: number; positions: number } }>('GET', '/coinbase/balances');

// ─── ACTIVE CONTRACTS (crypto: just returns the spot pair info) ───────────────

export interface ActiveContractInfo {
  activeContract: string;
  expiresAt: string;
  expiryLabel: string;
  description: string;
  streamerSymbol: string;
  connected: boolean;
}

export const getActiveContracts = async (): Promise<{ data: Record<string, ActiveContractInfo>; source: string }> =>
  req('GET', '/active-contracts');

// ─── COINBASE LIVE ORDERS ─────────────────────────────────────────────────────

export const placeCoinbaseOrder = async (params: {
  symbol: string; direction: 'LONG' | 'SHORT'; quantity: number;
  orderType?: string; limitPrice?: number;
}): Promise<{ success: boolean; cbOrderId: string; estimatedFillPrice: number; orderId: string; message: string }> =>
  req('POST', '/orders/coinbase', params);

// ─── QUOTES ──────────────────────────────────────────────────────────────────
export const getQuote = async (symbol: string): Promise<Quote> => {
  // Try backend first; fall back to direct Coinbase Exchange public API
  try {
    const encoded = encodeURIComponent(symbol);
    const res = await req<{ data: Quote }>('GET', `/quotes/${encoded}`, undefined, 5000);
    if (res.data && res.data.last > 0) return res.data;
  } catch { /* fall through to Coinbase direct */ }
  return fetchCoinbaseQuote(symbol);
};

export const getBatchQuotes = async (symbols: string[]): Promise<Quote[]> => {
  // Try backend first; fall back to direct Coinbase Exchange public API
  try {
    const res = await req<{ data: Quote[] }>('POST', '/quotes/batch', { symbols }, 8000);
    if (Array.isArray(res.data) && res.data.length > 0) return res.data;
  } catch { /* fall through to Coinbase direct */ }
  return fetchCoinbaseBatchQuotes(symbols);
};

// ─── BARS ───────────────────────────────────────────────────────────────────
export const getBars = async (symbol: string, timeframe: string, count = 200): Promise<OHLCVBar[]> => {
  // Try backend first; fall back to direct Coinbase Exchange public API
  try {
    const encoded = encodeURIComponent(symbol);
    const res = await req<{ data: OHLCVBar[] }>('GET', `/bars/${encoded}?timeframe=${timeframe}&count=${count}`, undefined, 6000);
    if (Array.isArray(res.data) && res.data.length > 0) return res.data;
  } catch { /* fall through to Coinbase direct */ }
  return fetchCoinbaseBars(symbol, timeframe, count);
};

// ─── ACCOUNT ─────────────────────────────────────────────────────────────────
export const getAccount = async (): Promise<AccountData> => {
  const res = await req<{ data: AccountData }>('GET', '/account');
  return res.data;
};

export const resetAccount = async (): Promise<AccountData> => {
  const res = await req<{ success: boolean; account: AccountData }>('POST', '/account/reset');
  return res.account;
};

// ─── POSITIONS ────────────────────────────────────────────────────────────────
export const getPositions = async (): Promise<Position[]> => {
  // Allow up to 20 s — cold-start KV init (now one mget batch) + parallel
  // Coinbase ticker fetches (3 s each) can total ~10–16 s on a frozen worker.
  // Increased from 15 s → 20 s to stop spurious "timed out after 15s" errors
  // during Supabase edge-function cold starts.
  const res = await req<{ data: Position[] }>('GET', '/positions', undefined, 20000);
  return res.data;
};

export const closePosition = async (
  id: string,
  exitReason?: 'STOP_HIT' | 'TARGET_HIT' | 'AI_CLOSER' | 'MANUAL',
): Promise<{ realizedPnL: number; exitPrice: number; trade: Trade }> => {
  const path = exitReason ? `/positions/${id}?reason=${exitReason}` : `/positions/${id}`;
  // Close involves multiple sequential KV ops + live price fetch on the server.
  // 8s default is too tight — use 15s timeout with retry (cold-start resilience).
  return reqWithRetry('DELETE', path, undefined, 15000, 3, 300, true);
};

export const updatePosition = async (id: string, updates: Partial<Position>): Promise<Position | null> => {
  const res = await req<{ success: boolean; position: Position | null; alreadyClosed?: boolean }>('PATCH', `/positions/${id}`, updates);
  // alreadyClosed means the position was already removed from KV (race with close).
  // Return null so callers can handle it gracefully instead of throwing.
  return res.position ?? null;
};

export const partialClosePosition = async (
  id: string,
  quantity: number,
): Promise<{ realizedPnL: number; exitPrice: number; closedQty: number; remainingQty: number; trade: Trade; position: Position }> =>
  // Scale-out has the same server-side weight as a full close.
  reqWithRetry('POST', `/positions/${id}/scale-out`, { quantity }, 15000, 3, 300, true);

/** Emergency: force-close every open position at the current market price.
 *  Records each as a FORCE_CLOSE trade so the archive stays consistent.
 *  Use when orphaned positions have filled all concurrent slots. */
export const forceCloseAllPositions = async (): Promise<{
  closed: number; totalPnL: number; positions: { id: string; symbol: string; exitPrice: number; realizedPnL: number }[];
}> => req('POST', '/positions/force-close-all', {}, 20_000);

// ─── ORDERS ──────────────────────────────────────────────────────────────────
export const getOrders = async (): Promise<Order[]> => {
  // Retry-enabled: connection resets on Supabase PostgREST are transient
  const res = await reqWithRetry<{ data: Order[] }>('GET', '/orders');
  return res.data;
};

export const placeOrder = async (params: {
  symbol: string; direction: 'LONG' | 'SHORT'; quantity: number;
  orderType: string; limitPrice?: number; stopPrice?: number;
  stopPrice2?: number; targetPrice?: number; stopTicks?: number;
  target1Ticks?: number; marginRequired?: number; setupUsed?: string;
  hunterId?: string;
  /** Execution route — PAPER_INTERNAL (default), COINBASE_PAPER, or COINBASE_LIVE */
  executionMode?: 'PAPER_INTERNAL' | 'COINBASE_PAPER' | 'COINBASE_LIVE';
}): Promise<{ order?: Order; position?: Position; fillPrice?: number; cbOrderId?: string; warnings?: string[]; skipped?: boolean; reason?: string }> => {
  const timeoutMs = params.executionMode && params.executionMode !== 'PAPER_INTERNAL' ? 35000 : 8000;
  return req('POST', '/orders', params, timeoutMs);
};

export const cancelOrder = async (id: string): Promise<void> => {
  await req('DELETE', `/orders/${id}`);
};

// ─── TRADES ─────────────────────────────────────────────────────────────────
export const getTrades = async (): Promise<Trade[]> => {
  // Server has a 6 s DB guard + 2 s MFE guard = 8 s worst-case response.
  // 10 s client timeout gives 2 s headroom. 2 attempts with retryOnTimeout
  // covers cold-start alignment. Default limit lowered to 200 server-side.
  const res = await reqWithRetry<{ data: Trade[] }>('GET', '/trades', undefined, 10000, 2, 500, true);
  return res.data;
};

export const deleteTrade = async (id: string): Promise<{ rowsDeleted: number; warning?: string }> => {
  return req<{ success: boolean; rowsDeleted: number; warning?: string }>('DELETE', `/trades/${id}`);
};

// ─── HUNTERS ────────────────────────────────────────────────────────────────

/**
 * Ping /warmup to heat the Edge Function worker before loading the hunters blob.
 * The warmup endpoint does NO KV/DB work — it just absorbs the Deno cold-start
 * cost (module init, TLS handshake) so the subsequent hunters fetch is fast.
 * Fire-and-forget: we don't throw on failure — a warm worker skips this anyway.
 */
export const warmupEdgeFunction = async (timeoutMs = 8_000): Promise<void> => {
  try {
    await req<unknown>('GET', '/warmup', undefined, timeoutMs);
  } catch {
    // Non-fatal: the worker may already be warm, or the warmup itself timed out.
    // Either way the subsequent hunters fetch will still work.
  }
};

export const getHunters = async (): Promise<{ data: HunterSetup[] }> =>
  // retryOnTimeout=true: cold-start timeouts are transient — the worker warms up
  // and a second attempt succeeds.  15 s per attempt × 3 attempts with 1 s gaps
  // covers the full 25-45 s Supabase cold-start window without a single 66 s hang.
  reqWithRetry<{ data: HunterSetup[] }>('GET', '/hunters', undefined, 15_000, 3, 1_000, true);

export const resetHuntersToDefaults = async (): Promise<{ success: boolean; message: string; total: number; defaultHunters: number; userHunters: number }> =>
  req('POST', '/hunters/reset-defaults');

export const createHunter = async (hunter: Omit<HunterSetup, 'id' | 'createdAt' | 'completedPnL'>): Promise<HunterSetup> => {
  const res = await req<{ success: boolean; hunter: HunterSetup }>('POST', '/hunters', hunter);
  return res.hunter;
};

export const updateHunter = async (id: string, updates: Partial<HunterSetup>): Promise<HunterSetup> => {
  // Retry-enabled: KV read-modify-write can hit a transient connection reset.
  // Timeout per attempt: 20 s — the PUT handler does two sequential KV round-trips.
  const res = await reqWithRetry<{ success: boolean; hunter: HunterSetup }>('PUT', `/hunters/${id}`, updates, 20_000, 2, 500);
  return res.hunter;
};

export const deleteHunter = async (id: string): Promise<void> => {
  await req('DELETE', `/hunters/${id}`);
};

// ─── HUNTER ANALYTICS ────────────────────────────────────────────────────────

export interface HunterAnalytics {
  hunterId: string;
  hunterName: string;
  symbol: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgPnL: number;
  totalPnL: number;
  profitFactor: number;
  avgHoldMins: number;
  maxDrawdown: number;
  rating: string;
  scorePnLCorr: number;
  sessionBreakdown: Array<{
    session: string; trades: number; wins: number;
    winRatePct: number; avgPnL: number; totalPnL: number;
  }>;
  closeReasonBreakdown: Array<{
    reason: string; count: number; winRatePct: number; avgPnL: number;
  }>;
  scoreBuckets: Array<{
    bucket: string; trades: number; winRatePct: number; avgPnL: number; totalPnL: number;
  }>;
  tradeLog: Array<{
    id: string; symbol: string; direction: string;
    quantity: number;
    entryPrice: number; exitPrice: number;
    entryTime: string; exitTime: string;
    durationMins: number; realizedPnL: number; ticksCaptured: number;
    exitReason: string; entryBiasScore: number | null; session: string;
  }>;
}

export const getHunterAnalytics = async (hunterId: string): Promise<HunterAnalytics> =>
  req<HunterAnalytics>('GET', `/hunters/${hunterId}/analytics`);

// ─── SETTINGS ────────────────────────────────────────────────────────────────
export const getSettings = async (): Promise<AppSettings> => {
  const res = await req<{ data: AppSettings }>('GET', '/settings');
  return res.data;
};

export const updateSettings = async (updates: Partial<AppSettings>): Promise<AppSettings> => {
  const res = await req<{ success: boolean; settings: AppSettings }>('PUT', '/settings', updates);
  return res.settings;
};

// ─── SIGNAL TAPE ─────────────────────────────────────────────────────────────
import type { TapeEvent } from '../types/futures';

export const getTapeEvents = async (limit = 100): Promise<TapeEvent[]> => {
  const res = await reqWithRetry<{ data: TapeEvent[] }>('GET', `/tape?limit=${limit}`, undefined, 15000, 3, 300, true);
  return res.data ?? [];
};

export const postTapeEvent = async (event: TapeEvent): Promise<void> => {
  await reqWithRetry('POST', '/tape/event', event, 15000, 3, 300, true);
};

export const postTapeEventsBatch = async (events: TapeEvent[]): Promise<void> => {
  if (events.length === 0) return;
  await reqWithRetry('POST', '/tape/batch', { events }, 15000, 3, 300, true);
};

export const clearTapeEvents = async (): Promise<void> => {
  await reqWithRetry('DELETE', '/tape', undefined, 15000, 3, 300, true);
};

// ─── POSITION SYNC (from Coinbase live account) ───────────────────────────────

export const syncPositions = async (): Promise<{
  success: boolean;
  cbPositionCount: number;
  kvPositionCount: number;
  added: string[];
  removed: string[];
  updated: string[];
}> => req('POST', '/positions/sync');

// ─── Legacy TastyTrade stubs (kept so any remaining imports don't break) ──────
/** @deprecated Use coinbaseStatus() instead */
export const tastytradeStatus = coinbaseStatus;
/** @deprecated Use coinbaseDisconnect() instead */
export const tastytradeDisconnect = coinbaseDisconnect;
/** @deprecated No-op for crypto */
export const storeTastytradeSession = async (..._args: unknown[]) => ({ success: true });
/** @deprecated No-op for crypto */
export const tastytradeDirectAuth = async (..._args: unknown[]): Promise<{ sessionToken: string; rememberToken: string | null }> => {
  throw new Error('TastyTrade auth not available in Crypto Hunter. Use Coinbase API keys.');
};
export const getTastytradeAccounts = async () => ({ connected: false, accounts: [] });
export const refreshTastytradeAccounts = async () => ({ success: false });
export const getTastytradeBalances = getCoinbaseBalances;
export const placeTastytradeOrder = placeCoinbaseOrder;
export const pollTastytradeOrderFill = async (id: string) => ({ ttOrderId: id, status: 'FILLED', filled: true, filledPrice: null });

/** Recalculate all stored trade P&Ls using the correct lot-size formula and rebuild account balance */
export const recalcPnL = async (): Promise<{
  success: boolean; totalTrades: number; updatedCount: number;
  newTotalPnL: number; newBalance: number;
}> => req('POST', '/account/recalc-pnl', {});

// ─── AI TRADEMASTER ──────────────────────────────────────────────────────────
import type { AITraderConfig } from '../types/futures';

export const getAITraderConfigs = async (): Promise<Record<string, AITraderConfig>> => {
  const res = await reqWithRetry<{ data: Record<string, AITraderConfig> }>('GET', '/ai-trader/configs', undefined, 10000, 2, 500, true);
  return res.data ?? {};
};

export const updateAITraderConfig = async (symbol: string, config: Partial<AITraderConfig>): Promise<AITraderConfig> => {
  const res = await req<{ success: boolean; config: AITraderConfig }>('PUT', `/ai-trader/configs/${encodeURIComponent(symbol)}`, config);
  return res.config;
};

export const deleteAITraderConfig = async (symbol: string): Promise<void> => {
  await req('DELETE', `/ai-trader/configs/${encodeURIComponent(symbol)}`);
};

export const getAITraderTrades = async (): Promise<any[]> => {
  const res = await reqWithRetry<{ data: any[] }>('GET', '/ai-trader/trades', undefined, 10000, 2, 500, true);
  return res.data ?? [];
};

export const recordAITraderTrade = async (trade: any): Promise<void> => {
  await req('POST', '/ai-trader/trades', trade);
};

export const getAITraderScoreboard = async (): Promise<{
  aiTrader: { totalTrades: number; wins: number; losses: number; winRate: number; totalPnL: number; avgPnL: number; profitFactor: number };
  hunters: { totalTrades: number; wins: number; losses: number; winRate: number; totalPnL: number; avgPnL: number; profitFactor: number };
}> => {
  return reqWithRetry<any>('GET', '/ai-trader/scoreboard', undefined, 12000, 2, 500, true);
};