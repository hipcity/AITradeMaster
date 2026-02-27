/**
 * TastyTrade DXLink WebSocket Client
 * Protocol: DXLink 0.1 (dxfeed streaming)
 *
 * Connection flow:
 *  1. Fetch quote-token + DXLink URL from our server (which proxies TastyTrade)
 *  2. Fetch streamer-symbols (DXFeed format like /MES:XCME) from our server
 *  3. Open WebSocket to TastyTrade's DXLink endpoint
 *  4. SETUP → AUTH → CHANNEL_REQUEST → FEED_SETUP → FEED_SUBSCRIPTION
 *  5. Receive FEED_DATA events and dispatch to callbacks
 *  6. Auto-reconnect on drop with exponential backoff + jitter
 *  7. Fall back gracefully — never throws, just reports via onStateChange
 *
 * Reliability hardening (v2):
 *  - Token fetch has a 10 s AbortController timeout (no more hung FETCHING_TOKEN)
 *  - WebSocket open has a 15 s watchdog (no more hung CONNECTING)
 *  - Stale-connection watchdog: if no message arrives for 90 s while CONNECTED,
 *    force-close and reconnect (handles silent TCP teardowns from VPN / NAT)
 *  - Reconnect delay has ±15 % jitter (prevents thundering herd after server restart)
 */

import { projectId, publicAnonKey } from '/utils/supabase/info';

const SERVER_BASE = `https://${projectId}.supabase.co/functions/v1/make-server-6e9e43d3`;

// ─── Types ────────────────────────────────────────────────────────────────────

export type DXFeedState =
  | 'IDLE'
  | 'FETCHING_TOKEN'
  | 'CONNECTING'
  | 'AUTHORIZING'
  | 'CHANNEL_SETUP'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'FAILED';

export interface DXFeedQuote {
  symbol: string;       // TastyTrade symbol (e.g. /MES)
  dxSymbol: string;     // DXFeed symbol (e.g. /MES:XCME)
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  mid: number;
}

export interface DXFeedTrade {
  symbol: string;
  dxSymbol: string;
  price: number;
  size: number;
  dayVolume: number;
  change: number;
}

export interface DXFeedCallbacks {
  onQuote: (q: DXFeedQuote) => void;
  onTrade: (t: DXFeedTrade) => void;
  onStateChange: (state: DXFeedState, detail?: string) => void;
}

// ─── DXFeed symbol mapping ────────────────────────────────────────────────────
// Futures symbols (kept for reference/legacy):
const FUTURES_EXCHANGE_SUFFIX: Record<string, string> = {
  '/ES': ':XCME', '/MES': ':XCME', '/NQ': ':XCME', '/MNQ': ':XCME',
  '/RTY': ':XCME', '/MRY': ':XCME', '/YM': ':XCBT', '/MYM': ':XCBT',
  '/CL': ':NYMEX', '/MCL': ':NYMEX', '/GC': ':NYMEX', '/MGC': ':NYMEX',
  '/SI': ':NYMEX', '/ZN': ':XCBT', '/ZB': ':XCBT', '/ZT': ':XCBT',
  '/NG': ':NYMEX', '/RB': ':NYMEX', '/HO': ':NYMEX',
};

/**
 * Crypto symbol mapping for TastyTrade DXFeed streaming.
 * TastyTrade routes crypto through their CXTALP exchange on DXFeed.
 * Format: <BASE>/<QUOTE>:CXTALP
 * The server-returned streamerSymbols will override these if different.
 */
const CRYPTO_DX_SYMBOLS: Record<string, string> = {
  'BTC-USD':  'BTC/USD:CXTALP',
  'ETH-USD':  'ETH/USD:CXTALP',
  'SOL-USD':  'SOL/USD:CXTALP',
  'AVAX-USD': 'AVAX/USD:CXTALP',
  'LINK-USD': 'LINK/USD:CXTALP',
  'XRP-USD':  'XRP/USD:CXTALP',
  'DOGE-USD': 'DOGE/USD:CXTALP',
  'BNB-USD':  'BNB/USD:CXTALP',
};

export function toDefaultDXSymbol(ttSymbol: string): string {
  // Crypto pairs (contains '-USD' but not a futures slash)
  if (CRYPTO_DX_SYMBOLS[ttSymbol]) return CRYPTO_DX_SYMBOLS[ttSymbol];
  // Legacy futures
  const suffix = FUTURES_EXCHANGE_SUFFIX[ttSymbol] ?? ':XCME';
  return ttSymbol + suffix;
}

// ─── Field indices for COMPACT format ────────────────────────────────────────
const QUOTE_FIELDS  = ['eventType', 'eventSymbol', 'bidPrice', 'askPrice', 'bidSize', 'askSize'];
const TRADE_FIELDS  = ['eventType', 'eventSymbol', 'price', 'size', 'dayVolume', 'change'];

// ─── Timing constants ─────────────────────────────────────────────────────────

const TOKEN_FETCH_TIMEOUT_MS  = 10_000;  // abort token fetch after 10 s
const WS_OPEN_TIMEOUT_MS      = 15_000;  // force-close WS if onopen never fires in 15 s
const STALE_THRESHOLD_MS      = 90_000;  // reconnect if no message arrives for 90 s
const STALE_CHECK_INTERVAL_MS = 30_000;  // check for stale connection every 30 s
const KEEPALIVE_INTERVAL_MS   = 30_000;  // send KEEPALIVE every 30 s
const RECONNECT_BASE_MS       = 1_000;   // initial reconnect delay
const RECONNECT_MAX_MS        = 30_000;  // cap at 30 s
const RECONNECT_JITTER        = 0.15;    // ±15 % jitter

// ─── Client class ─────────────────────────────────────────────────────────────

export class DXFeedClient {
  private ws: WebSocket | null = null;
  private state: DXFeedState = 'IDLE';
  private callbacks: DXFeedCallbacks;

  // Symbol maps
  private dxToTT: Map<string, string> = new Map();
  private ttToDx: Map<string, string> = new Map();
  private subscribedSymbols: Set<string> = new Set();

  // Reconnect state
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = true;
  private channelReady = false;

  // Watchdog timers
  private wsOpenTimer: ReturnType<typeof setTimeout> | null = null;   // fires if WS never opens
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private staleTimer: ReturnType<typeof setInterval> | null = null;   // stale-connection watchdog
  private lastMessageAt = 0;

  constructor(callbacks: DXFeedCallbacks) {
    this.callbacks = callbacks;
  }

  // ─── Public API ──────────────────────────────────────────────────────────────

  async connect(watchlist: string[], streamerSymbolMap?: Record<string, string>): Promise<void> {
    this.shouldReconnect = true;
    this.subscribedSymbols.clear();
    this.dxToTT.clear();
    this.ttToDx.clear();

    for (const ttSym of watchlist) {
      const dxSym = streamerSymbolMap?.[ttSym] ?? toDefaultDXSymbol(ttSym);
      this.ttToDx.set(ttSym, dxSym);
      this.dxToTT.set(dxSym, ttSym);
      this.subscribedSymbols.add(dxSym);
    }

    await this.doConnect();
  }

  updateWatchlist(watchlist: string[], streamerSymbolMap?: Record<string, string>): void {
    const newSymbols: string[] = [];
    for (const ttSym of watchlist) {
      const dxSym = streamerSymbolMap?.[ttSym] ?? toDefaultDXSymbol(ttSym);
      if (!this.ttToDx.has(ttSym)) {
        this.ttToDx.set(ttSym, dxSym);
        this.dxToTT.set(dxSym, ttSym);
        this.subscribedSymbols.add(dxSym);
        newSymbols.push(dxSym);
      }
    }
    if (newSymbols.length > 0 && this.channelReady) {
      this.sendFeedSubscription(newSymbols, false);
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearAllTimers();
    if (this.ws) {
      this.ws.close(1000, 'Client disconnect');
      this.ws = null;
    }
    this.setState('IDLE');
  }

  get connectionState(): DXFeedState { return this.state; }
  get reconnectCount(): number { return this.reconnectAttempt; }

  // ─── Connection flow ─────────────────────────────────────────────────────────

  private async doConnect(): Promise<void> {
    this.clearHeartbeatTimers();
    this.channelReady = false;

    // ── 1. Fetch DXLink token + URL ──────────────────────────────────────────
    // Try crypto endpoint first; fall back to futures endpoint.
    // Both return the same DXLink token — only streamerSymbols differ.
    this.setState('FETCHING_TOKEN');
    let wsUrl: string;
    let token: string;
    let streamerSymbols: Record<string, string> | undefined;

    const tokenAbort = new AbortController();
    const tokenTimer = setTimeout(() => tokenAbort.abort(), TOKEN_FETCH_TIMEOUT_MS);

    try {
      // Fetch DXLink token from the crypto endpoint.
      // NOTE: This app shares a Supabase project with the futures app. The crypto
      // token endpoint is isolated at /crypto/quote-token — we do NOT fall back
      // to /futures/quote-token to avoid cross-app contamination.
      // If this endpoint fails, DXFeed is unavailable; Coinbase WS handles live data.
      const res = await fetch(`${SERVER_BASE}/crypto/quote-token`, {
        headers: { Authorization: `Bearer ${publicAnonKey}` },
        signal: tokenAbort.signal,
      });

      if (!res || !res.ok) throw new Error(`Token fetch failed: ${res?.status ?? 'no response'}`);
      const data = await res.json();
      wsUrl  = data.wsUrl ?? data['dxlink-url'];
      token  = data.token;
      streamerSymbols = data.streamerSymbols;

      if (!wsUrl || !token) throw new Error('Token response missing wsUrl or token');

      // Apply server-returned symbol mappings (override our defaults)
      if (streamerSymbols) {
        for (const [ttSym, dxSym] of Object.entries(streamerSymbols)) {
          if (typeof dxSym === 'string') {
            this.ttToDx.set(ttSym, dxSym);
            this.dxToTT.set(dxSym, ttSym);
            this.subscribedSymbols.add(dxSym);
          }
        }
      }
    } catch (err) {
      const isTimeout = err instanceof DOMException && err.name === 'AbortError';
      const msg = isTimeout ? `Token fetch timed out after ${TOKEN_FETCH_TIMEOUT_MS / 1000}s` : String(err);
      const isAuthError = msg.includes('401') || msg.includes('Unauthorized');
      if (isAuthError) {
        // Expected: TastyTrade DXFeed is an optional premium upgrade.
        // Coinbase Exchange WS is the primary live feed — no action needed.
        console.info('DXFeed: TastyTrade token unavailable (401) — this is expected. Coinbase WS is the primary live feed.');
      } else {
        console.warn('DXFeed: could not fetch token —', msg);
      }
      this.setState('FAILED', `Token fetch failed: ${msg}`);
      // Only schedule reconnect for non-auth failures — a 401 won't resolve by retrying
      if (this.shouldReconnect && !isAuthError) this.scheduleReconnect();
      return;
    } finally {
      clearTimeout(tokenTimer);
    }

    // ── 2. Open WebSocket ─────────────────────────────────────────────────────
    this.setState('CONNECTING');
    try {
      this.ws = new WebSocket(wsUrl);
    } catch (err) {
      this.setState('FAILED', `WebSocket open failed: ${err}`);
      this.scheduleReconnect();
      return;
    }

    // Watchdog: if onopen hasn't fired in 15 s, force-close and reconnect
    this.wsOpenTimer = setTimeout(() => {
      if (this.state === 'CONNECTING' || this.state === 'AUTHORIZING') {
        console.warn(`DXFeed: WebSocket open timed out after ${WS_OPEN_TIMEOUT_MS / 1000}s — forcing reconnect`);
        this.ws?.close(4000, 'Open timeout');
      }
    }, WS_OPEN_TIMEOUT_MS);

    this.ws.onopen = () => {
      if (this.wsOpenTimer) { clearTimeout(this.wsOpenTimer); this.wsOpenTimer = null; }
      this.reconnectAttempt = 0;
      this.lastMessageAt = Date.now();
      this.setState('AUTHORIZING');
      this.send({ type: 'SETUP', channel: 0, version: '0.1-js/1.0.0', keepaliveTimeout: 60, acceptKeepaliveTimeout: 60 });
      this.send({ type: 'AUTH', channel: 0, token });
    };

    this.ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();  // always refresh the stale watchdog
      try {
        const msg = JSON.parse(ev.data as string);
        this.handleMessage(msg);
      } catch (err) {
        console.warn('DXFeed: message parse error', err, ev.data);
      }
    };

    this.ws.onerror = (ev) => {
      console.warn('DXFeed WebSocket error', ev);
    };

    this.ws.onclose = (ev) => {
      if (this.wsOpenTimer) { clearTimeout(this.wsOpenTimer); this.wsOpenTimer = null; }
      this.clearHeartbeatTimers();
      this.channelReady = false;
      console.log(`DXFeed: WebSocket closed (${ev.code} ${ev.reason})`);
      if (this.shouldReconnect) {
        this.setState('RECONNECTING', `Closed: ${ev.code}`);
        this.scheduleReconnect();
      } else {
        this.setState('IDLE');
      }
    };
  }

  // ─── Message handler ─────────────────────────────────────────────────────────

  private handleMessage(msg: any): void {
    switch (msg.type) {
      case 'SETUP':
        break;

      case 'AUTH_STATE':
        if (msg.state === 'AUTHORIZED') {
          this.setState('CHANNEL_SETUP');
          this.send({ type: 'CHANNEL_REQUEST', channel: 1, service: 'FEED', parameters: { contract: 'AUTO' } });
        } else if (msg.state === 'UNAUTHORIZED') {
          this.shouldReconnect = false;
          console.info('DXFeed: token rejected (UNAUTHORIZED) — falling back to REST polling. Re-connect TastyTrade in Settings to restore live streaming.');
          this.setState('FAILED', 'Token unauthorized — check TastyTrade connection in Settings');
          if (this.ws) this.ws.close(1000, 'Unauthorized');
        }
        break;

      case 'CHANNEL_OPENED':
        if (msg.channel === 1) {
          this.send({
            type: 'FEED_SETUP',
            channel: 1,
            acceptAggregationPeriod: 0,
            acceptDataFormat: 'COMPACT',
            acceptEventFields: {
              Quote: QUOTE_FIELDS,
              Trade: TRADE_FIELDS,
            },
          });
        }
        break;

      case 'FEED_CONFIG':
        if (msg.channel === 1) {
          this.channelReady = true;
          this.sendFeedSubscription([...this.subscribedSymbols], true);
          this.setState('CONNECTED', `Streaming ${this.subscribedSymbols.size} symbols`);
          this.startHeartbeatTimers();
        }
        break;

      case 'FEED_DATA':
        this.handleFeedData(msg);
        break;

      case 'KEEPALIVE':
        this.send({ type: 'KEEPALIVE', channel: msg.channel ?? 0 });
        break;

      case 'ERROR':
        console.warn('DXFeed server error:', msg);
        break;
    }
  }

  // ─── Feed data parsing ────────────────────────────────────────────────────────

  private handleFeedData(msg: any): void {
    const data = msg.data;
    if (!Array.isArray(data)) return;

    for (const record of data) {
      if (!Array.isArray(record) || record.length < 2) continue;

      const eventType = typeof record[0] === 'string' ? record[0] :
                        record[0] === 0 ? 'Quote' :
                        record[0] === 1 ? 'Trade' : null;
      if (!eventType) continue;

      const dxSymbol = record[1] as string;
      const ttSymbol = this.dxToTT.get(dxSymbol) ?? this.resolveFuzzy(dxSymbol);

      if (eventType === 'Quote') {
        const bid     = this.safeNum(record[2]);
        const ask     = this.safeNum(record[3]);
        const bidSize = this.safeNum(record[4]);
        const askSize = this.safeNum(record[5]);
        if (bid <= 0 && ask <= 0) continue;
        this.callbacks.onQuote({
          symbol: ttSymbol, dxSymbol,
          bid, ask, bidSize, askSize,
          mid: (bid + ask) / 2,
        });
      } else if (eventType === 'Trade') {
        const price     = this.safeNum(record[2]);
        const size      = this.safeNum(record[3]);
        const dayVolume = this.safeNum(record[4]);
        const change    = this.safeNum(record[5]);
        if (price <= 0) continue;
        this.callbacks.onTrade({
          symbol: ttSymbol, dxSymbol,
          price, size, dayVolume, change,
        });
      }
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────────

  private sendFeedSubscription(dxSymbols: string[], reset: boolean): void {
    if (!this.channelReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const add = dxSymbols.flatMap(s => [
      { type: 'Quote', symbol: s },
      { type: 'Trade', symbol: s },
    ]);
    this.send({ type: 'FEED_SUBSCRIPTION', channel: 1, reset, add });
  }

  private send(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private setState(state: DXFeedState, detail?: string): void {
    this.state = state;
    this.callbacks.onStateChange(state, detail);
  }

  private safeNum(v: unknown): number {
    const n = Number(v);
    return isFinite(n) ? n : 0;
  }

  private resolveFuzzy(dxSymbol: string): string {
    const base = dxSymbol.split(':')[0];
    return this.dxToTT.get(base) ?? base;
  }

  // ─── Reconnect with jitter ─────────────────────────────────────────────────

  private scheduleReconnect(): void {
    if (!this.shouldReconnect) return;
    this.reconnectAttempt++;
    const base = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempt - 1));
    // ±15 % jitter prevents thundering herd if multiple clients reconnect together
    const jitter = base * RECONNECT_JITTER * (Math.random() * 2 - 1);
    const delay  = Math.round(Math.max(500, base + jitter));
    console.log(`DXFeed: reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})`);
    this.reconnectTimer = setTimeout(() => this.doConnect(), delay);
  }

  // ─── Heartbeat + stale-connection watchdog ────────────────────────────────

  private startHeartbeatTimers(): void {
    this.clearHeartbeatTimers();
    this.lastMessageAt = Date.now();

    // Send KEEPALIVE every 30 s (even if server hasn't asked)
    this.keepaliveTimer = setInterval(() => {
      this.send({ type: 'KEEPALIVE', channel: 0 });
    }, KEEPALIVE_INTERVAL_MS);

    // Stale watchdog: if no message arrives for 90 s while CONNECTED, force reconnect.
    // This catches silent TCP teardowns caused by VPN reconnects, NAT timeouts, etc.
    this.staleTimer = setInterval(() => {
      if (this.state !== 'CONNECTED') return;
      const elapsed = Date.now() - this.lastMessageAt;
      if (elapsed > STALE_THRESHOLD_MS) {
        console.warn(`DXFeed: no message received for ${Math.round(elapsed / 1000)}s — stale connection detected, forcing reconnect`);
        this.ws?.close(4001, 'Stale connection');
      }
    }, STALE_CHECK_INTERVAL_MS);
  }

  private clearHeartbeatTimers(): void {
    if (this.keepaliveTimer) { clearInterval(this.keepaliveTimer);  this.keepaliveTimer = null; }
    if (this.staleTimer)     { clearInterval(this.staleTimer);      this.staleTimer     = null; }
  }

  private clearAllTimers(): void {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.wsOpenTimer)    { clearTimeout(this.wsOpenTimer);    this.wsOpenTimer    = null; }
    this.clearHeartbeatTimers();
  }
}