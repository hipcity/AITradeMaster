/**
 * coinbaseDataService.ts
 *
 * Direct Coinbase Exchange public API — no auth, no backend required.
 *
 * REST endpoints  → https://api.exchange.coinbase.com
 *   • /products/{id}/candles   — OHLCV bars (max 300 per call)
 *   • /products/{id}/ticker    — best bid/ask + last price
 *   • /products/{id}/stats     — 24h high/low/open/volume
 *   • /products               — all products (for validation)
 *
 * WebSocket       → wss://ws-feed.exchange.coinbase.com
 *   • channel "ticker"         — real-time best-bid/ask + last trade
 *   • auto-reconnect with jitter backoff
 *
 * Symbol format: BTC-USD, ETH-USD, SOL-USD … (already matches our platform)
 */

import type { OHLCVBar } from '../types/futures';
import type { Quote } from '../types/futures';
import { INSTRUMENTS } from '../data/instruments';

const CB_REST = 'https://api.exchange.coinbase.com';
const CB_WSS  = 'wss://ws-feed.exchange.coinbase.com';

// ─── Granularity mapping (seconds per bar) ────────────────────────────────────
const GRAN: Record<string, number> = {
  '1m': 60, '3m': 180, '5m': 300, '15m': 900,
  '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400,
  '6h': 21600, '12h': 43200, '1d': 86400,
};

// Coinbase Exchange actually supports: 60, 300, 900, 3600, 21600, 86400
// We snap anything else to the nearest supported value.
const SUPPORTED_GRAN = [60, 300, 900, 3600, 21600, 86400];
function snapGran(g: number): number {
  return SUPPORTED_GRAN.reduce((best, v) => Math.abs(v - g) < Math.abs(best - g) ? v : best);
}

// ─── REST: OHLCV Bars ─────────────────────────────────────────────────────────

/**
 * Fetch OHLCV candles from Coinbase Exchange.
 * Returns up to `count` bars in ascending time order.
 * Coinbase returns at most 300 candles per call; we batch if needed.
 */
export async function fetchCoinbaseBars(
  symbol: string,
  timeframe: string,
  count: number,
): Promise<OHLCVBar[]> {
  const gran = snapGran(GRAN[timeframe] ?? 60);
  const maxPerPage = 300;
  const batches = Math.ceil(count / maxPerPage);
  const endMs = Date.now();
  const allBars: OHLCVBar[] = [];

  for (let b = batches - 1; b >= 0; b--) {
    const batchCount = b === 0 ? count - (batches - 1) * maxPerPage : maxPerPage;
    const batchEndMs   = endMs   - b * maxPerPage * gran * 1000;
    const batchStartMs = batchEndMs - batchCount * gran * 1000;

    const url =
      `${CB_REST}/products/${encodeURIComponent(symbol)}/candles` +
      `?granularity=${gran}` +
      `&start=${new Date(batchStartMs).toISOString()}` +
      `&end=${new Date(batchEndMs).toISOString()}`;

    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Coinbase candles ${res.status}: ${await res.text().catch(() => '')}`);

    const raw: [number, number, number, number, number, number][] = await res.json();
    // Format: [time, low, high, open, close, volume] — DESCENDING — flip it
    const bars = [...raw].reverse().map(([t, low, high, open, close, volume]) => ({
      time:   t * 1000,  // convert to ms
      open,
      high,
      low,
      close,
      volume,
    }));
    allBars.push(...bars);
  }

  // De-duplicate by time (batches can overlap at boundaries)
  const seen = new Set<number>();
  const deduped = allBars.filter(b => { if (seen.has(b.time)) return false; seen.add(b.time); return true; });
  return deduped.sort((a, b) => a.time - b.time).slice(-count);
}

// ─── REST: Quote ──────────────────────────────────────────────────────────────

/** Fetch best bid/ask + 24h stats from Coinbase Exchange (no auth). */
export async function fetchCoinbaseQuote(symbol: string): Promise<Quote> {
  const [tickerRes, statsRes] = await Promise.allSettled([
    fetch(`${CB_REST}/products/${encodeURIComponent(symbol)}/ticker`, { headers: { Accept: 'application/json' } }),
    fetch(`${CB_REST}/products/${encodeURIComponent(symbol)}/stats`,  { headers: { Accept: 'application/json' } }),
  ]);

  const ticker: any = tickerRes.status === 'fulfilled' && tickerRes.value.ok
    ? await tickerRes.value.json() : {};
  const stats: any  = statsRes.status  === 'fulfilled' && statsRes.value.ok
    ? await statsRes.value.json()  : {};

  const last   = parseFloat(ticker.price ?? ticker.ask ?? '0');
  const bid    = parseFloat(ticker.bid   ?? String(last * 0.9999));
  const ask    = parseFloat(ticker.ask   ?? String(last * 1.0001));
  const open24h = parseFloat(stats.open  ?? String(last));
  const high24h = parseFloat(stats.high  ?? String(last));
  const low24h  = parseFloat(stats.low   ?? String(last));
  const vol24h  = parseFloat(stats.volume ?? ticker.volume ?? '0');

  // Use per-instrument tick size from the instruments map (accurate for all pairs)
  const inst = INSTRUMENTS[symbol];
  const tick = inst?.tickSize ?? (last < 1 ? 0.0001 : last < 10 ? 0.001 : 0.01);

  return {
    symbol,
    last,
    bid,
    ask,
    change:     last - open24h,
    changePct:  open24h > 0 ? ((last - open24h) / open24h) * 100 : 0,
    sessionHigh: high24h,
    sessionLow:  low24h,
    volume:      vol24h,
    avgVolume:   vol24h,
    bidSize:     parseFloat(ticker.best_bid_size ?? ticker.size ?? '0'),
    askSize:     parseFloat(ticker.best_ask_size ?? ticker.size ?? '0'),
    tickValue:   tick,
    tickSize:    tick,
  };
}

/** Fetch quotes for multiple symbols (parallel). */
export async function fetchCoinbaseBatchQuotes(symbols: string[]): Promise<Quote[]> {
  const results = await Promise.allSettled(symbols.map(s => fetchCoinbaseQuote(s)));
  return results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
}

// ─── WebSocket: Live Ticker ───────────────────────────────────────────────────

export type CbWsState = 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'FAILED';

export interface CbWsTick {
  symbol:   string;
  price:    number;
  bid:      number;
  ask:      number;
  volume24h: number;
  change:   number;
  changePct: number;
  open24h:  number;
  high24h:  number;
  low24h:   number;
}

export interface CbWsCallbacks {
  onTick:        (tick: CbWsTick) => void;
  onStateChange: (state: CbWsState, detail?: string) => void;
}

const WS_RECONNECT_BASE = 1000;
const WS_RECONNECT_MAX  = 30_000;
const WS_RECONNECT_JITTER = 0.15;

export class CoinbaseWsClient {
  private ws: WebSocket | null = null;
  private state: CbWsState = 'IDLE';
  private products: string[] = [];
  private callbacks: CbWsCallbacks;
  private shouldReconnect = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsOpenTimer:   ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: CbWsCallbacks) {
    this.callbacks = callbacks;
  }

  connect(products: string[]): void {
    this.products = products;
    this.shouldReconnect = true;
    this.doConnect();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearTimers();
    this.ws?.close(1000, 'Client disconnect');
    this.ws = null;
    this.setState('IDLE');
  }

  get connectionState(): CbWsState { return this.state; }

  private doConnect(): void {
    this.setState('CONNECTING');
    try {
      this.ws = new WebSocket(CB_WSS);
    } catch (e) {
      this.setState('FAILED', String(e));
      this.schedule();
      return;
    }

    // 15s watchdog if WS never opens
    this.wsOpenTimer = setTimeout(() => {
      if (this.state === 'CONNECTING') {
        this.ws?.close(4000, 'Open timeout');
      }
    }, 15_000);

    this.ws.onopen = () => {
      if (this.wsOpenTimer) { clearTimeout(this.wsOpenTimer); this.wsOpenTimer = null; }
      this.reconnectAttempt = 0;
      // Subscribe to ticker channel
      this.ws!.send(JSON.stringify({
        type: 'subscribe',
        product_ids: this.products,
        channels: ['ticker'],
      }));
    };

    this.ws.onmessage = (ev) => {
      try {
        // Guard: ev.data must be a non-empty string. Binary frames (Blobs) and
        // undefined data would cause JSON.parse to throw a misleading TypeError.
        if (!ev.data || typeof ev.data !== 'string') return;
        const msg = JSON.parse(ev.data);
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'subscriptions') {
          this.setState('CONNECTED', `Streaming ${this.products.length} pairs`);
        } else if (msg.type === 'ticker') {
          this.handleTicker(msg);
        } else if (msg.type === 'error') {
          console.warn('CoinbaseWs error msg:', msg.message);
        }
      } catch (e) {
        // Only log parse errors for real text frames — suppress repeated Blob/binary noise
        console.warn('CoinbaseWs parse error', e instanceof SyntaxError ? e.message : e);
      }
    };

    this.ws.onerror = (e) => {
      console.warn('CoinbaseWs socket error', e);
    };

    this.ws.onclose = (ev) => {
      if (this.wsOpenTimer) { clearTimeout(this.wsOpenTimer); this.wsOpenTimer = null; }
      if (this.shouldReconnect) {
        this.setState('RECONNECTING', `Closed ${ev.code}`);
        this.schedule();
      } else {
        this.setState('IDLE');
      }
    };
  }

  private handleTicker(msg: any): void {
    const price   = parseFloat(msg.price       ?? '0');
    const bid     = parseFloat(msg.best_bid    ?? String(price));
    const ask     = parseFloat(msg.best_ask    ?? String(price));
    const open24h = parseFloat(msg.open_24h    ?? String(price));
    const high24h = parseFloat(msg.high_24h    ?? String(price));
    const low24h  = parseFloat(msg.low_24h     ?? String(price));
    const vol24h  = parseFloat(msg.volume_24h  ?? '0');
    if (price <= 0) return;

    this.callbacks.onTick({
      symbol:    msg.product_id,
      price, bid, ask,
      volume24h:  vol24h,
      change:     price - open24h,
      changePct:  open24h > 0 ? ((price - open24h) / open24h) * 100 : 0,
      open24h, high24h, low24h,
    });
  }

  private schedule(): void {
    if (!this.shouldReconnect) return;
    this.reconnectAttempt++;
    const base  = Math.min(WS_RECONNECT_MAX, WS_RECONNECT_BASE * Math.pow(2, this.reconnectAttempt - 1));
    const jitter = base * WS_RECONNECT_JITTER * (Math.random() * 2 - 1);
    const delay  = Math.max(500, Math.round(base + jitter));
    this.reconnectTimer = setTimeout(() => this.doConnect(), delay);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.wsOpenTimer)    { clearTimeout(this.wsOpenTimer);    this.wsOpenTimer    = null; }
  }

  private setState(s: CbWsState, detail?: string): void {
    this.state = s;
    this.callbacks.onStateChange(s, detail);
  }
}