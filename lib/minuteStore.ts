/**
 * Minute Bar Store — localStorage-based 24/7 crypto minute price history
 * Key format: ch_1m_{symbol}_{YYYY-MM-DD}  (UTC date — crypto is 24/7)
 * Prefix: "ch_" = Crypto Hunter (isolated from futures app "he_" prefix)
 * Records bars continuously, not just during RTH.
 */

export interface MinuteBar {
  t: number;  // Unix ms timestamp at minute boundary (ET minute)
  o: number;  // open
  h: number;  // high
  l: number;  // low
  c: number;  // close
  v: number;  // volume (0 if unavailable)
}

export interface ORBLevels {
  orb15: { high: number; low: number } | null;
  orb30: { high: number; low: number } | null;
  orb45: { high: number; low: number } | null;
  orb60: { high: number; low: number } | null;
  isComplete15: boolean;
  isComplete30: boolean;
  isComplete45: boolean;
  isComplete60: boolean;
}

// ─── UTC Minutes Since Midnight ───────────────────────────────────────────────

function utcMinutesSinceMidnight(): number {
  const now = new Date();
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

// ─── Crypto Session Helpers ───────────────────────────────────────────────────

export type CryptoSessionName = 'ASIA' | 'LONDON' | 'NEW_YORK' | 'OVERNIGHT';

/**
 * Returns which crypto session is currently active (UTC-based).
 *   ASIA        00:00–04:00 UTC  — Korean/Japanese exchanges, lower vol
 *   LONDON      07:00–09:00 UTC  — European institutional flow, breakout window
 *   NEW_YORK    13:00–16:00 UTC  — US session, highest liquidity
 *   OVERNIGHT   all other hours  — quiet accumulation / slow trend
 */
export function getCryptoSessionName(): CryptoSessionName {
  const mins = utcMinutesSinceMidnight();
  if (mins < 4 * 60)                    return 'ASIA';        // 00:00–04:00
  if (mins >= 7 * 60 && mins < 9 * 60)  return 'LONDON';      // 07:00–09:00
  if (mins >= 13 * 60 && mins < 16 * 60) return 'NEW_YORK';   // 13:00–16:00
  return 'OVERNIGHT';
}

/**
 * Returns the UTC timestamp (ms) of the start of the current crypto session.
 * Used for ORB calculations anchored to the session open rather than 9:30 ET.
 */
export function getCryptoSessionStartMs(): number {
  const now = new Date();
  const baseMs = new Date(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()
  ).getTime();
  const session = getCryptoSessionName();
  switch (session) {
    case 'ASIA':     return baseMs + 0;              // 00:00 UTC
    case 'LONDON':   return baseMs + 7 * 3600000;   // 07:00 UTC
    case 'NEW_YORK': return baseMs + 13 * 3600000;  // 13:00 UTC
    // OVERNIGHT: use the last session that ended (or midnight)
    default: {
      const mins = utcMinutesSinceMidnight();
      if (mins < 7 * 60) return baseMs + 4 * 3600000;   // after Asia closed
      if (mins < 13 * 60) return baseMs + 9 * 3600000;  // after London closed
      return baseMs + 16 * 3600000;                       // after NY closed
    }
  }
}

/**
 * Minutes elapsed since the start of the current crypto session.
 * Analogous to sessionMinutesSinceOpen() in the futures version.
 * Returns 0 at the very start of each session.
 */
export function cryptoSessionMinutesSinceOpen(): number {
  const elapsed = Math.floor((Date.now() - getCryptoSessionStartMs()) / 60000);
  return Math.max(0, elapsed);
}

// ─── Eastern Time Helpers (kept for compatibility) ──────────────────────────

function getEasternOffsetMs(): number {
  const now = new Date();
  const year = now.getUTCFullYear();
  // DST start: 2nd Sunday of March
  const mar1 = new Date(Date.UTC(year, 2, 1));
  const dstStart = new Date(Date.UTC(year, 2, 1 + ((7 - mar1.getUTCDay()) % 7) + 7));
  // DST end: 1st Sunday of November
  const nov1 = new Date(Date.UTC(year, 10, 1));
  const dstEnd = new Date(Date.UTC(year, 10, 1 + ((7 - nov1.getUTCDay()) % 7)));
  const isDST = now >= dstStart && now < dstEnd;
  return (isDST ? -4 : -5) * 60 * 60 * 1000;
}

export function toEasternTime(utcMs: number): Date {
  return new Date(utcMs + getEasternOffsetMs());
}

export function todayDateET(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isRTH(): boolean {
  const et  = toEasternTime(Date.now());
  const day  = et.getUTCDay();                              // 0=Sun … 6=Sat
  if (day === 0 || day === 6) return false;                 // weekends are NEVER RTH
  const hhmm = et.getUTCHours() * 60 + et.getUTCMinutes();
  return hhmm >= 9 * 60 + 30 && hhmm < 16 * 60;
}

/**
 * For Crypto Hunter: "is the NY (highest-liquidity) session active?"
 * Used as the crypto equivalent of isRTH() — this determines when bars
 * are built at highest priority and when NY-specific hunters fire.
 */
export function isCryptoNYSession(): boolean {
  const mins = utcMinutesSinceMidnight();
  return mins >= 13 * 60 && mins < 16 * 60;
}

/**
 * Crypto markets are 24/7 — there is no exchange close.
 * Always returns true so guardrail Layer 0 passes.
 */
export function isCryptoMarketOpen(): boolean {
  return true;
}

/** Legacy alias kept for guardrailEngine import compatibility. */
export function isCMEGlobexOpen(): boolean {
  return isCryptoMarketOpen();
}

/**
 * Crypto: returns minutes since current session open.
 * (Replaces the old RTH-based sessionMinutesSinceOpen.)
 */
export function sessionMinutesSinceOpen(): number {
  return cryptoSessionMinutesSinceOpen();
}

/** Returns the UTC ms timestamp of the current minute boundary */
export function currentETMinuteBoundaryMs(): number {
  return Math.floor(Date.now() / 60000) * 60000;
}

// ─── Storage Keys ─────────────────────────────────────────────────────────────
// Prefix "ch_" (Crypto Hunter) keeps these isolated from the futures app's
// "he_" (Hunters Edge) keys, even if both apps ever share a browser origin.

function storageKey(symbol: string, date: string): string {
  return `ch_1m_${symbol}_${date}`;
}

// ─── CRUD ─────────────────────────────────────────────────────────────────────

export function getBarsForDate(symbol: string, date: string): MinuteBar[] {
  try {
    const raw = localStorage.getItem(storageKey(symbol, date));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function getTodaysBars(symbol: string): MinuteBar[] {
  return getBarsForDate(symbol, todayDateET());
}

export function saveBarsForDate(symbol: string, bars: MinuteBar[], date: string): void {
  try {
    localStorage.setItem(storageKey(symbol, date), JSON.stringify(bars));
  } catch {
    // localStorage quota exceeded — prune and retry
    pruneOldBars();
    try { localStorage.setItem(storageKey(symbol, date), JSON.stringify(bars)); } catch { /* ignore */ }
  }
}

export function saveTodaysBars(symbol: string, bars: MinuteBar[]): void {
  saveBarsForDate(symbol, bars, todayDateET());
}

/**
 * Upsert a bar into today's bar list (by timestamp).
 * Returns the updated list.
 */
export function upsertBar(symbol: string, bar: MinuteBar): MinuteBar[] {
  const bars = getTodaysBars(symbol);
  const idx = bars.findIndex(b => b.t === bar.t);
  if (idx >= 0) {
    // Preserve existing per-bar volume if incoming bar has v=0.
    // WS-built bars always carry v=0 (WebSocket sends 24h rolling volume, not
    // per-bar volume). Without this guard, flushing a WS bar overwrites the
    // REST-seeded volume and eventually makes avgBarVolume=0 for all symbols.
    const mergedBar = bar.v === 0 && bars[idx].v > 0
      ? { ...bar, v: bars[idx].v }
      : bar;
    bars[idx] = mergedBar;
  } else {
    bars.push(bar);
    bars.sort((a, b) => a.t - b.t);
  }
  saveTodaysBars(symbol, bars);
  return bars;
}

// ─── Opening Range ─────────────────────────────────────────────────────────

export function computeORB(bars: MinuteBar[], sessionMinute: number): ORBLevels {
  const makeRange = (count: number) => {
    const slice = bars.slice(0, count);
    if (slice.length < count) return null;
    return {
      high: Math.max(...slice.map(b => b.h)),
      low: Math.min(...slice.map(b => b.l)),
    };
  };
  return {
    orb15: makeRange(15),
    orb30: makeRange(30),
    orb45: makeRange(45),
    orb60: makeRange(60),
    isComplete15: sessionMinute >= 15,
    isComplete30: sessionMinute >= 30,
    isComplete45: sessionMinute >= 45,
    isComplete60: sessionMinute >= 60,
  };
}

// ─── Session Summary ──────────────────────────────────────────────────────────

export interface SessionSummary {
  barsCount: number;
  sessionHigh: number;
  sessionLow: number;
  openPrice: number;  // first bar open
  range: number;      // sessionHigh - sessionLow
  direction: 'UP' | 'DOWN' | 'FLAT';
}

export function getSessionSummary(bars: MinuteBar[], currentPrice: number): SessionSummary | null {
  if (bars.length === 0) return null;
  const sessionHigh = Math.max(...bars.map(b => b.h), currentPrice);
  const sessionLow = Math.min(...bars.map(b => b.l), currentPrice);
  const openPrice = bars[0].o;
  return {
    barsCount: bars.length,
    sessionHigh,
    sessionLow,
    openPrice,
    range: sessionHigh - sessionLow,
    direction: currentPrice > openPrice * 1.0005 ? 'UP' : currentPrice < openPrice * 0.9995 ? 'DOWN' : 'FLAT',
  };
}

// ─── Cleanup ──────────────────────────────────────────────────────────────────

export function pruneOldBars(): void {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const toRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith('ch_1m_')) {
      // Extract date: ch_1m_{symbol}_{date} — date is the last part
      const parts = key.split('_');
      const dateStr = parts.slice(-3).join('-').replace(/^.*(\d{4}-\d{2}-\d{2})$/, '$1');
      if (new Date(dateStr).getTime() < cutoff) toRemove.push(key);
    }
  }
  toRemove.forEach(k => localStorage.removeItem(k));
}

/**
 * Merge historical bars (e.g. from /crypto/bars REST response) into today's
 * bar store.  Bars whose minute timestamp already exists are skipped so live
 * in-progress bars always win over history.  Returns the merged + sorted list.
 *
 * Call this on startup BEFORE the first hunter evaluation to immediately
 * bootstrap indicators — without it, hunters are cold for 30+ minutes while
 * bars accumulate tick-by-tick from the WebSocket.
 */
export function seedBarsFromHistory(symbol: string, bars: MinuteBar[]): MinuteBar[] {
  if (bars.length === 0) return getTodaysBars(symbol);
  const existing   = getTodaysBars(symbol);
  const existingTs = new Map(existing.map((b, i) => [b.t, i]));
  const merged     = [...existing];
  for (const bar of bars) {
    const idx = existingTs.get(bar.t);
    if (idx != null) {
      // Bar exists — backfill volume if the existing bar has v=0 and REST has real volume.
      // This fixes the stale-localStorage bug: on page reload, WS-built bars from a
      // previous session keep v=0 forever because seedBarsFromHistory used to skip them.
      if (merged[idx].v === 0 && bar.v > 0) {
        merged[idx] = { ...merged[idx], v: bar.v };
      }
    } else {
      merged.push(bar);
    }
  }
  merged.sort((a, b) => a.t - b.t);
  saveTodaysBars(symbol, merged);
  return merged;
}

/**
 * Merge volume data from REST candles into existing WS-built bars.
 * WS bars always have v=0; this backfills them with real per-bar volume
 * from Coinbase REST candles (which include volume).
 * Only updates bars where existing v === 0 and REST bar has v > 0.
 * Returns the number of bars whose volume was updated.
 */
export function mergeVolumeFromREST(symbol: string, restBars: MinuteBar[]): number {
  if (restBars.length === 0) return 0;
  const existing = getTodaysBars(symbol);
  if (existing.length === 0) return 0;

  const restByTime = new Map<number, number>();
  for (const b of restBars) {
    if (b.v > 0) restByTime.set(b.t, b.v);
  }

  let updated = 0;
  for (const bar of existing) {
    if (bar.v === 0) {
      const restVol = restByTime.get(bar.t);
      if (restVol && restVol > 0) {
        bar.v = restVol;
        updated++;
      }
    }
  }

  if (updated > 0) saveTodaysBars(symbol, existing);
  return updated;
}

// ─── Multi-Timeframe Bar Resampling ──────────────────────────────────────────
/**
 * Aggregates 1-minute bars into N-minute candles.
 * Used to compute 5m / 10m / 15m / 1h indicators for the hunter evaluation
 * engine without fetching additional data from the exchange.
 *
 * Each output candle's timestamp is the OPEN boundary of that N-minute window
 * (floor of the first constituent 1m bar's timestamp to the nearest N minutes).
 *
 * O(n) where n = number of 1m bars. Always sorted ascending.
 */
export function resampleBars(bars: MinuteBar[], periodMins: number): MinuteBar[] {
  if (bars.length === 0 || periodMins <= 1) return bars;
  const periodMs = periodMins * 60_000;
  const groups = new Map<number, MinuteBar[]>();

  for (const bar of bars) {
    const boundary = Math.floor(bar.t / periodMs) * periodMs;
    const g = groups.get(boundary);
    if (g) g.push(bar);
    else groups.set(boundary, [bar]);
  }

  const result: MinuteBar[] = [];
  for (const [t, g] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    result.push({
      t,
      o: g[0].o,
      h: Math.max(...g.map(b => b.h)),
      l: Math.min(...g.map(b => b.l)),
      c: g[g.length - 1].c,
      v: g.reduce((s, b) => s + b.v, 0),
    });
  }
  return result;
}