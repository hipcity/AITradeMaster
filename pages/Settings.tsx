import React, { useState, useEffect, useCallback } from 'react';
import { Save, Eye, EyeOff, Wifi, WifiOff, RefreshCw, Plus, X, GripVertical, Settings as SettingsIcon, Shield, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import * as api from '../lib/api';
import { INSTRUMENT_LIST, INSTRUMENTS } from '../data/instruments';
import type { AppSettings, GuardrailSettings, SymbolGuardrail } from '../types/futures';
import { DEFAULT_GUARDRAILS } from '../lib/guardrailEngine';
import { DEFAULT_AI_CLOSER_SETTINGS } from '../context/MarketDataContext';

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!checked)}
      className={`relative w-10 h-5 rounded-full transition-colors ${checked ? 'bg-blue-600' : 'bg-gray-300'}`}
    >
      <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
    </button>
  );
}

const DEFAULT_SETTINGS: AppSettings = {
  watchlist: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'AVAX-USD', 'LINK-USD'],
  defaultSymbol: 'BTC-USD',
  defaultTimeframe: '5m',
  defaultOverlays: { bb: true, ema9: true, ema21: true, sma50: false, sma200: false, vwap: true, volume: true },
  defaultSubchart: 'RSI',
  riskPerTrade: 1.0,
  dailyLossLimit: 2000,
  weeklyLossLimit: 5000,
  maxConcurrentPositions: 3,
  autoHaltOnDailyLimit: true,
  sessionFilter: 'ALWAYS',
  autoPauseHuntersOutsideSession: false,
  timezone: 'UTC',
  notifications: { hunterTriggered: true, aiCloserSignal: true, stopHit: true, targetHit: true, dailyLossWarning: true },
  coinbase: { apiKey: '', connected: false, environment: 'sandbox' },
  aiCloser: DEFAULT_AI_CLOSER_SETTINGS,
  guardrails: DEFAULT_GUARDRAILS,
};

const SECTION_TITLES = ['credentials', 'guardrails', 'aicloser', 'watchlist', 'chart', 'risk', 'session', 'notifications', 'instruments'] as const;
type Section = typeof SECTION_TITLES[number];

export default function Settings() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeSection, setActiveSection] = useState<Section>('credentials');

  // Coinbase connection form
  const [cbEnvironment, setCbEnvironment] = useState<'sandbox' | 'production'>('sandbox');
  const [cbConnecting, setCbConnecting]   = useState(false);

  // Watchlist
  const [addSymbol, setAddSymbol] = useState('');

  const load = useCallback(async () => {
    try {
      const s = await api.getSettings();
      setSettings(s);
    } catch (err) { console.error(err); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      await api.updateSettings(settings);
      toast.success('Settings saved');
    } catch (err: any) { toast.error(err.message); }
    setSaving(false);
  };

  const connectTT = async () => {
    if (!ttUsername) { toast.error('Enter your TastyTrade username'); return; }
    if (authMode === 'password' && !ttPassword) { toast.error('Enter your password'); return; }
    if (authMode === 'token' && !ttRememberToken) { toast.error('Paste your remember token'); return; }
    if (authMode === 'password' && has2FA && !ttOtp) { toast.error('Enter your 2FA code'); return; }
    setConnecting(true);
    setTtError('');
    try {
      const environment = useSandbox ? 'sandbox' : 'production';
      const { sessionToken, rememberToken: newRT } = await api.tastytradeDirectAuth(
        ttUsername,
        authMode === 'password' ? ttPassword : '',
        authMode === 'token' ? ttRememberToken : '',
        useSandbox,
        authMode === 'password' && has2FA ? ttOtp : undefined
      );
      await api.storeTastytradeSession(ttUsername, sessionToken, newRT, environment);
      toast.success(`✅ Connected to TastyTrade (${environment})`);
      if (newRT) {
        setLastRememberToken(newRT);
        setTtRememberToken(newRT);
      }
      setTtOtp('');
      load();
    } catch (err: any) {
      const msg = err.message || 'Connection failed';
      setTtError(msg);
      toast.error('Connection failed');
    }
    setConnecting(false);
  };

  const disconnectTT = async () => {
    try {
      await api.tastytradeDisconnect();
      toast.success('Disconnected from TastyTrade');
      load();
    } catch (err: any) { toast.error(err.message); }
  };

  const addToWatchlist = () => {
    const sym = addSymbol.toUpperCase().trim();
    if (!sym) return;
    // Crypto pairs are like BTC-USD (no leading slash)
    const formatted = sym.includes('-') ? sym : sym;
    if (settings.watchlist.includes(formatted)) { toast.error('Already in watchlist'); return; }
    if (!INSTRUMENTS[formatted]) { toast.error(`Unknown pair "${formatted}". Try BTC-USD, ETH-USD, SOL-USD, etc.`); return; }
    setSettings(s => ({ ...s, watchlist: [...s.watchlist, formatted] }));
    setAddSymbol('');
  };

  const removeFromWatchlist = (sym: string) => {
    setSettings(s => ({ ...s, watchlist: s.watchlist.filter(w => w !== sym) }));
  };

  const updateOverlay = (key: keyof typeof settings.defaultOverlays, val: boolean) => {
    setSettings(s => ({ ...s, defaultOverlays: { ...s.defaultOverlays, [key]: val } }));
  };

  const updateNotif = (key: keyof typeof settings.notifications, val: boolean) => {
    setSettings(s => ({ ...s, notifications: { ...s.notifications, [key]: val } }));
  };

  if (loading) return <div className="flex items-center justify-center h-full"><RefreshCw className="w-6 h-6 text-blue-500 animate-spin" /></div>;

  const sidebarItems: { id: Section; label: string }[] = [
    { id: 'credentials',   label: '🔑 Coinbase API' },
    { id: 'guardrails',    label: '🛡️ Guardrails' },
    { id: 'aicloser',      label: '🤖 AI Closer' },
    { id: 'watchlist',     label: '👁️ Watchlist' },
    { id: 'chart',         label: '📊 Chart Defaults' },
    { id: 'risk',          label: '⚠️ Risk Management' },
    { id: 'session',       label: '🕐 Session Filters' },
    { id: 'notifications', label: '🔔 Notifications' },
    { id: 'instruments',   label: '₿ Pairs' },
  ];

  return (
    <div className="flex h-full overflow-hidden">
      {/* Settings sidebar */}
      <div className="w-56 bg-white border-r border-gray-200 flex-shrink-0 py-4">
        <div className="px-4 mb-4">
          <h2 className="font-bold text-gray-900 text-sm flex items-center gap-2">
            <SettingsIcon className="w-4 h-4" /> Settings
          </h2>
        </div>
        <nav className="space-y-0.5 px-2">
          {sidebarItems.map(({ id, label }) => (
            <button
              key={id}
              onClick={() => setActiveSection(id)}
              className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                activeSection === id ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      {/* Settings content */}
      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {/* Coinbase API Credentials */}
        {activeSection === 'credentials' && (
          <Section title="Coinbase Advanced Trade API" desc="Connect your Coinbase account for live crypto order routing. API keys are stored as Supabase secrets — never in the browser.">
            {/* Status banner */}
            <div className={`border rounded-xl p-4 mb-5 ${settings.coinbase?.connected ? 'border-green-200 bg-green-50' : 'border-violet-100 bg-violet-50'}`}>
              <div className="flex items-center gap-2">
                {settings.coinbase?.connected
                  ? <><Wifi className="w-4 h-4 text-green-600" /><span className="text-sm font-semibold text-green-700">Connected to Coinbase ({settings.coinbase.environment})</span></>
                  : <><WifiOff className="w-4 h-4 text-violet-500" /><span className="text-sm font-semibold text-violet-700">Not connected — using paper trading simulator</span></>
                }
              </div>
              {settings.coinbase?.connected && settings.coinbase.connectedAt && (
                <div className="text-xs text-green-600 mt-1">
                  Connected {new Date(settings.coinbase.connectedAt).toLocaleString()}
                </div>
              )}
            </div>

            {/* Secrets instruction */}
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-5">
              <div className="flex items-start gap-2">
                <span className="text-amber-500 text-lg flex-shrink-0">⚠️</span>
                <div>
                  <div className="text-sm font-semibold text-amber-800">API keys must be set as Supabase Edge Function secrets</div>
                  <div className="text-xs text-amber-700 mt-1">Run these commands in your terminal:</div>
                  <pre className="mt-2 bg-amber-100 rounded-lg px-3 py-2 text-xs font-mono text-amber-900 whitespace-pre-wrap">
{`supabase secrets set COINBASE_API_KEY=your_key
supabase secrets set COINBASE_API_SECRET=your_secret`}
                  </pre>
                  <div className="text-xs text-amber-700 mt-2">
                    Generate at <strong>Coinbase Advanced Trade → API → New Key</strong>. Permissions needed: <strong>View, Trade</strong>.
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-4 max-w-md">

                {/* Environment selector */}
                <div>
                  <label className="text-xs text-gray-500 font-medium block mb-2">Environment</label>
                  <div className="flex rounded-lg border border-gray-200 overflow-hidden text-sm font-semibold">
                    <button
                      onClick={() => setCbEnvironment('sandbox')}
                      className={`flex-1 py-2.5 transition-colors ${cbEnvironment === 'sandbox' ? 'bg-violet-600 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}
                    >
                      🧪 Sandbox (Paper)
                    </button>
                    <button
                      onClick={() => setCbEnvironment('production')}
                      className={`flex-1 py-2.5 transition-colors ${cbEnvironment === 'production' ? 'bg-violet-600 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}
                    >
                      ⚡ Production (Live)
                    </button>
                  </div>
                  {cbEnvironment === 'production' && (
                    <p className="mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      ⚠️ Production routes <strong>real orders</strong> with real funds. Only use when ready for live crypto trading.
                    </p>
                  )}
                </div>

                <button
                  onClick={async () => {
                    setCbConnecting(true);
                    try {
                      await api.coinbaseConnect(cbEnvironment);
                      toast.success(`✅ Coinbase ${cbEnvironment} connected`);
                      load();
                    } catch (err: any) {
                      toast.error(`Connection failed: ${err.message}`);
                    }
                    setCbConnecting(false);
                  }}
                  disabled={cbConnecting}
                  className="w-full py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-lg text-sm font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {cbConnecting
                    ? <><RefreshCw className="w-4 h-4 animate-spin" /> Connecting...</>
                    : <><Wifi className="w-4 h-4" /> Connect to Coinbase {cbEnvironment}</>
                  }
                </button>

                {settings.coinbase?.connected && (
                  <button
                    onClick={async () => {
                      try { await api.coinbaseDisconnect(); toast.success('Disconnected from Coinbase'); load(); }
                      catch (err: any) { toast.error(err.message); }
                    }}
                    className="w-full py-2.5 border border-red-200 text-red-600 hover:bg-red-50 rounded-lg text-sm font-medium transition-colors"
                  >
                    Disconnect
                  </button>
                )}
              </div>
          </Section>
        )}

        {/* Guardrails — Pre-entry safety rules */}
        {activeSection === 'guardrails' && (() => {
          const gr = settings.guardrails ?? DEFAULT_GUARDRAILS;
          const setGr = (patch: Partial<GuardrailSettings>) =>
            setSettings(s => ({ ...s, guardrails: { ...(s.guardrails ?? DEFAULT_GUARDRAILS), ...patch } }));

          const addSymbolGuardrail = () => {
            const symbols = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'AVAX-USD', 'LINK-USD', 'XRP-USD', 'DOGE-USD', 'BNB-USD'];
            const unused = symbols.find(sym => !gr.symbolGuardrails.some(sg => sg.symbol === sym));
            if (!unused) return;
            setGr({ symbolGuardrails: [...gr.symbolGuardrails, { symbol: unused, enabled: true, maxConcurrent: 2, maxEntriesPerDay: 5, maxLossPerDay: 500 }] });
          };
          const updateSymGuard = (idx: number, patch: Partial<SymbolGuardrail>) =>
            setGr({ symbolGuardrails: gr.symbolGuardrails.map((sg, i) => i === idx ? { ...sg, ...patch } : sg) });
          const removeSymGuard = (idx: number) =>
            setGr({ symbolGuardrails: gr.symbolGuardrails.filter((_, i) => i !== idx) });

          return (
            <Section title="🛡️ Guardrails — Trade Safety Rules" desc="Pre-entry safety checks run before every hunter trigger. Block bad entries, enforce discipline, prevent overtrading.">
              <div className="space-y-5 max-w-2xl">

                <GuardSection title="🌐 Global Entry Controls" desc="Rules applied before any position is entered, regardless of symbol.">
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <NumericField label="Max Concurrent Positions" suffix="" min={1} max={20} value={gr.maxConcurrentPositions} onChange={v => setGr({ maxConcurrentPositions: v })} desc="Hard cap on total open positions" />
                      <NumericField label="Entry Cooldown" suffix="min" min={0} max={60} value={gr.cooldownMins} onChange={v => setGr({ cooldownMins: v })} desc="Wait N min after any close (0 = off)" />
                    </div>
                    <NumericField label="Max Daily Entries (Global)" suffix="trades (0 = unlimited)" min={0} max={100} value={gr.maxDailyEntriesGlobal} onChange={v => setGr({ maxDailyEntriesGlobal: v })} desc="Total entries per day across all hunters" />
                    <SettingRow label="Allow Same-Direction Multiple" desc="Permit multiple LONG or SHORT positions on the same symbol (pyramiding)" right={<Toggle checked={gr.allowSameDirectionMultiple} onChange={v => setGr({ allowSameDirectionMultiple: v })} />} />
                    <SettingRow label="Allow Hedging" desc="Permit opposite-direction positions on same symbol at the same time" right={<Toggle checked={gr.allowHedging} onChange={v => setGr({ allowHedging: v })} />} />
                  </div>
                </GuardSection>

                <GuardSection title="📍 Per-Symbol Guardrails" desc="Independent limits per instrument — override global for specific symbols.">
                  <div className="space-y-3">
                    {gr.symbolGuardrails.length === 0 && (
                      <p className="text-xs text-gray-400 py-2 text-center">No per-symbol rules. Click + Add to create one.</p>
                    )}
                    {gr.symbolGuardrails.map((sg, idx) => (
                      <div key={`${sg.symbol}-${idx}`} className={`border rounded-xl p-3 space-y-2 ${sg.enabled ? 'border-blue-200 bg-blue-50/30' : 'border-gray-200 bg-gray-50'}`}>
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Toggle checked={sg.enabled} onChange={v => updateSymGuard(idx, { enabled: v })} />
                            <select value={sg.symbol} onChange={e => updateSymGuard(idx, { symbol: e.target.value })}
                              className="font-mono font-bold text-blue-700 text-sm bg-transparent border-none outline-none cursor-pointer">
                              {INSTRUMENT_LIST.slice(0, 15).map(i => <option key={i.symbol} value={i.symbol}>{i.symbol}</option>)}
                            </select>
                            <span className="text-xs text-gray-400">{INSTRUMENTS[sg.symbol]?.name}</span>
                          </div>
                          <button onClick={() => removeSymGuard(idx)} className="p-1 text-gray-400 hover:text-red-500"><X className="w-3.5 h-3.5" /></button>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { field: 'maxConcurrent', label: 'Max Concurrent', max: 10 },
                            { field: 'maxEntriesPerDay', label: 'Max/Day', max: 50 },
                            { field: 'maxLossPerDay', label: 'Max Loss/Day $', max: 10000 },
                          ].map(({ field, label, max }) => (
                            <div key={field}>
                              <label className="text-xs text-gray-500 mb-1 block">{label}</label>
                              <input type="number" min={0} max={max} value={(sg as any)[field]}
                                onChange={e => updateSymGuard(idx, { [field]: +e.target.value } as Partial<SymbolGuardrail>)}
                                className="w-full px-2 py-1 border border-gray-200 rounded text-xs font-mono text-center focus:outline-none focus:border-blue-400" />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                    <button onClick={addSymbolGuardrail} className="flex items-center gap-1.5 px-3 py-1.5 border border-dashed border-blue-300 text-blue-600 hover:bg-blue-50 rounded-lg text-xs font-semibold">
                      <Plus className="w-3.5 h-3.5" /> Add Symbol Rule
                    </button>
                  </div>
                </GuardSection>

                <GuardSection title="🔴 Hunter Auto-Pause Rules" desc="Automatically pause individual hunters when performance degrades.">
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <NumericField label="Consecutive Loss Limit" suffix="losses" min={0} max={10} value={gr.consecutiveLossLimit} onChange={v => setGr({ consecutiveLossLimit: v })} desc="Pause hunter after N losses in a row (0 = off)" />
                      <NumericField label="Auto-Resume After" suffix="min (0 = manual)" min={0} max={480} value={gr.autoResumeMins} onChange={v => setGr({ autoResumeMins: v })} desc="Re-enable paused hunter automatically" />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <NumericField label="Win Rate Floor" suffix="% (0 = off)" min={0} max={80} value={gr.winRateFloor} onChange={v => setGr({ winRateFloor: v })} desc="Pause if win rate drops below this %" />
                      <NumericField label="Min Sample Size" suffix="trades" min={3} max={50} value={gr.winRateFloorSampleSize} onChange={v => setGr({ winRateFloorSampleSize: v })} desc="Min trades before evaluating win rate" />
                    </div>
                    <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs text-amber-700">
                      <strong>Tip:</strong> Set consecutive loss limit to <strong>3</strong> with 30-min auto-resume. This halts a setup not working in current conditions without permanently disabling it.
                    </div>
                  </div>
                </GuardSection>

                <GuardSection title="📊 Quality & Volatility Gates" desc="Only enter when market conditions match your setup's requirements.">
                  <div className="space-y-3">
                    <SettingRow label="ATR Volatility Gate" desc="Block entries when market is too quiet (dead) or too wild (news/spike)" right={<Toggle checked={gr.volatilityGateEnabled} onChange={v => setGr({ volatilityGateEnabled: v })} />} />
                    {gr.volatilityGateEnabled && (
                      <div className="ml-4 pl-3 border-l-2 border-blue-200 grid grid-cols-2 gap-3">
                        <NumericField label="Min ATR" suffix="ticks" min={1} max={200} value={gr.volatilityMinATRTicks} onChange={v => setGr({ volatilityMinATRTicks: v })} desc="1m fleet: 8 ticks. 5m-only: 30+" />
                        <NumericField label="Max ATR" suffix="ticks" min={50} max={5000} value={gr.volatilityMaxATRTicks} onChange={v => setGr({ volatilityMaxATRTicks: v })} desc="Above = news spike, avoid" />
                      </div>
                    )}
                    <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
                      <div>
                        <div className="text-sm font-semibold text-gray-700">Min Trend Alignment Score</div>
                        <div className="text-xs text-gray-400">Require N of 3 trend indicators to agree before entering (0 = off)</div>
                      </div>
                      <div className="flex gap-1.5">
                        {[0, 1, 2, 3].map(n => (
                          <button key={n} onClick={() => setGr({ minTrendAlignmentScore: n })}
                            className={`w-9 h-8 rounded-lg text-xs font-bold border transition-colors ${gr.minTrendAlignmentScore === n ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'}`}
                          >{n === 0 ? 'Off' : n + '/3'}</button>
                        ))}
                      </div>
                    </div>
                  </div>
                </GuardSection>

                <GuardSection title="🛡️ Regime Guard — Auto-Block Counter-Trend Entries" desc="Detects the current market regime from EMA trend, VWAP, RSI, and MACD. Automatically blocks LONG entries in bearish regimes and SHORT entries in bullish regimes — so you never accidentally trade against the trend.">
                  <div className="space-y-3">
                    <SettingRow
                      label="Regime Guard Enabled"
                      desc="Master toggle — when ON, the guardrail engine rejects entries that conflict with the detected market regime. Regime is computed per-symbol every evaluation cycle."
                      right={<Toggle checked={gr.regimeGuardrailEnabled ?? true} onChange={v => setGr({ regimeGuardrailEnabled: v })} />}
                    />
                    {(gr.regimeGuardrailEnabled ?? true) && (
                      <div className="ml-4 pl-3 border-l-2 border-red-200 space-y-3">
                        <SettingRow
                          label="Strict Mode Only (Strong Mismatches)"
                          desc={
                            (gr.regimeGuardrailStrictOnly ?? true)
                              ? '✅ Recommended for 1m scalpers — only STRONGLY BEARISH blocks LONGs / STRONGLY BULLISH blocks SHORTs. Allows scalps in ordinary trending markets.'
                              : '⚠️ Max Protection — blocks ALL BEARISH+LONG and BULLISH+SHORT. Caution: deadlocks 1m MACD_CROSS hunters (they fire while regime is still transitioning).'
                          }
                          right={<Toggle checked={gr.regimeGuardrailStrictOnly ?? true} onChange={v => setGr({ regimeGuardrailStrictOnly: v })} />}
                        />
                        <div className="bg-red-50 border border-red-200 rounded-xl px-3 py-2.5 space-y-1.5">
                          <div className="text-xs font-bold text-red-700">🛡️ How Regime Guard Works</div>
                          <div className="text-xs text-red-600 space-y-1">
                            <div>• Regime score combines: EMA trend (±1.5), VWAP position (±0.5), RSI level (±0.5), MACD histogram (±0.5), EMA9/12 bias (±0.25)</div>
                            <div>• Score ≤ −0.5 → <strong>BEARISH</strong> &nbsp;|&nbsp; Score ≤ −2 → <strong>STRONGLY BEARISH</strong></div>
                            <div>• <strong>Strict mode ON (recommended):</strong> only STRONGLY BEARISH blocks LONGs / STRONGLY BULLISH blocks SHORTs</div>
                            <div>• <strong>Strict mode OFF:</strong> regular BEARISH/BULLISH also block — but this deadlocks 1m MACD_CROSS hunters since the cross fires <em>while</em> the regime is still transitioning</div>
                            <div className="pt-0.5 text-red-500">Bear Mirror creates regime-aligned SHORT hunters in one click from any LONG hunter card.</div>
                          </div>
                        </div>
                      </div>
                    )}
                    {!(gr.regimeGuardrailEnabled ?? true) && (
                      <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs text-amber-700">
                        <strong>⚠️ Regime Guard is OFF.</strong> Hunters can trigger even when trading directly against the market trend. This increases the risk of counter-trend losses. Enable this guardrail to have the system protect you automatically.
                      </div>
                    )}
                  </div>
                </GuardSection>

                <GuardSection title="⏰ Time Gate" desc="Restrict trading to specific hours. Never trade outside your edge window.">
                  <div className="space-y-3">
                    <SettingRow label="Time Gate Enabled" desc="Block all hunter entries outside the defined trading window" right={<Toggle checked={gr.timeGateEnabled} onChange={v => setGr({ timeGateEnabled: v })} />} />
                    {gr.timeGateEnabled && (
                      <div className="ml-4 pl-3 border-l-2 border-amber-200 space-y-2">
                        <div className="flex items-center gap-3">
                          <div className="text-xs text-gray-500 w-20">Open (ET)</div>
                          <input type="time" value={gr.tradeStartTime} onChange={e => setGr({ tradeStartTime: e.target.value })}
                            className="px-2 py-1 border border-gray-200 rounded text-xs font-mono focus:outline-none focus:border-blue-400" />
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-xs text-gray-500 w-20">Close (ET)</div>
                          <input type="time" value={gr.tradeEndTime} onChange={e => setGr({ tradeEndTime: e.target.value })}
                            className="px-2 py-1 border border-gray-200 rounded text-xs font-mono focus:outline-none focus:border-blue-400" />
                        </div>
                      </div>
                    )}
                    <NumericField label="Block Opening Range" suffix="min (0 = off)" min={0} max={60} value={gr.blockOpeningMins} onChange={v => setGr({ blockOpeningMins: v })} desc="Block entries during first N minutes of RTH — avoid opening chaos" />
                  </div>
                </GuardSection>

                <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-3 text-xs text-green-800 leading-relaxed space-y-1">
                  <div className="font-bold mb-1">💡 Recommended Starter Config</div>
                  <div>• Max Concurrent: <strong>3</strong> · Cooldown: <strong>5 min</strong> · Max Daily: <strong>10 trades</strong></div>
                  <div>• Consecutive Loss: <strong>3</strong> · Auto-resume: <strong>30 min</strong></div>
                  <div>• ATR Gate: On (50–2000 ticks) · Block Opening: <strong>0 min</strong> (crypto is 24/7)</div>
                  <div>• Per-symbol: max <strong>2 concurrent</strong> · <strong>5/day</strong> · <strong>$500 max loss/day</strong></div>
                  <div>• 🛡️ <strong>Regime Guard: ON</strong> (strict mode: OFF) — auto-blocks counter-trend entries</div>
                </div>
              </div>
            </Section>
          );
        })()}

        {/* AI Closer */}
        {activeSection === 'aicloser' && (() => {
          const ac = settings.aiCloser ?? DEFAULT_SETTINGS.aiCloser;
          const setAc = (patch: Partial<typeof ac>) =>
            setSettings(s => ({ ...s, aiCloser: { ...(s.aiCloser ?? DEFAULT_SETTINGS.aiCloser), ...patch } }));
          return (
            <Section title="AI Closer — Intelligent Exit Engine" desc="Market-aware exit signals driven by 18 configurable rules across momentum, risk, ORB levels, and session structure.">
              <div className="space-y-5 max-w-2xl">

                {/* Global + Mode */}
                <AISubSection title="Core Behavior">
                  <div className="space-y-3">
                    <SettingRow
                      label="Global AI Closer"
                      desc="Master switch — disabling this suppresses all signals immediately across every position"
                      right={<Toggle checked={ac.globalEnabled} onChange={v => setAc({ globalEnabled: v })} />}
                    />
                    <SettingRow
                      label="Execution Mode"
                      desc={ac.mode === 'SIGNAL_ONLY' ? 'Signals appear on the AI Closer tab — you decide whether to act' : 'AI automatically executes closes/scales when high-confidence signals fire'}
                      right={
                        <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs font-semibold flex-shrink-0">
                          <button onClick={() => setAc({ mode: 'SIGNAL_ONLY' })} className={`px-3 py-1.5 transition-colors ${ac.mode === 'SIGNAL_ONLY' ? 'bg-blue-600 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>Signal Only</button>
                          <button onClick={() => setAc({ mode: 'AUTO_EXECUTE' })} className={`px-3 py-1.5 transition-colors ${ac.mode === 'AUTO_EXECUTE' ? 'bg-blue-600 text-white' : 'bg-white text-gray-500 hover:bg-gray-50'}`}>Auto Execute</button>
                        </div>
                      }
                    />
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <NumericField label="Min Hold Time" suffix="min" min={1} max={120} value={ac.minHoldMins} onChange={v => setAc({ minHoldMins: v })} desc="Don't signal before this many minutes" />
                      <NumericField label="Confidence Threshold" suffix="%" min={50} max={95} value={ac.confidenceThreshold} onChange={v => setAc({ confidenceThreshold: v })} desc="Signals below this show as HOLD" />
                    </div>
                    <SettingRow label="Notify on Action" desc="Toast alert whenever AI Closer fires a signal" right={<Toggle checked={ac.notifyOnAction} onChange={v => setAc({ notifyOnAction: v })} />} />
                    <SettingRow label="Enable AI by Default on New Hunters" desc="New hunters will have AI Closer pre-enabled" right={<Toggle checked={ac.defaultNewHunters} onChange={v => setAc({ defaultNewHunters: v })} />} />

                    {/* Signal type checkboxes */}
                    <div className="pt-1">
                      <div className="text-xs font-semibold text-gray-600 mb-2">
                        {ac.mode === 'AUTO_EXECUTE' ? 'Auto-execute these signals' : 'Alert on these signal types'}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {([
                          { key: 'CLOSE_NOW',     label: 'Close Now 🔴',      desc: 'Full position exit' },
                          { key: 'SCALE_OUT',     label: 'Scale Out 50% 🔵',  desc: 'Partial profit take' },
                          { key: 'TIGHTEN_STOP',  label: 'Tighten Stop 🟡',   desc: 'Trail stop closer' },
                          { key: 'REVERSE',       label: 'Reverse ↩️',         desc: 'Close and flip' },
                        ] as const).map(({ key, label, desc }) => (
                          <label key={key} className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer transition-colors ${ac.actOnSignals[key] ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-white'}`}>
                            <input type="checkbox" checked={ac.actOnSignals[key]} onChange={() => setAc({ actOnSignals: { ...ac.actOnSignals, [key]: !ac.actOnSignals[key] } })} className="mt-0.5" />
                            <div><div className="text-xs font-semibold text-gray-800">{label}</div><div className="text-xs text-gray-400">{desc}</div></div>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                </AISubSection>

                {/* Smart Profit Rules */}
                <AISubSection title="📈 Smart Profit Management" color="green">
                  <div className="space-y-3">
                    <SettingRow
                      label="Extend Target on Strong Trend"
                      desc="When EMA9 > EMA21 + above VWAP + RSI 50–70 all align, multiply take-profit target"
                      right={<Toggle checked={ac.extendTargetOnStrongTrend ?? true} onChange={v => setAc({ extendTargetOnStrongTrend: v })} />}
                    />
                    {ac.extendTargetOnStrongTrend && (
                      <div className="ml-4 pl-3 border-l-2 border-green-200">
                        <div className="text-xs text-gray-600 font-medium mb-2">Target extension multiplier</div>
                        <div className="flex gap-2">
                          {[1.25, 1.5, 2.0].map(m => (
                            <button key={m} onClick={() => setAc({ extendTargetMultiplier: m })}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${(ac.extendTargetMultiplier ?? 1.5) === m ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-600 border-gray-200 hover:border-green-300'}`}
                            >×{m}</button>
                          ))}
                        </div>
                        <p className="text-xs text-gray-400 mt-1.5">e.g. ×1.5 on an 8-tick target → don't exit until 12 ticks when trend is strong</p>
                      </div>
                    )}
                    <SettingRow
                      label="Scale Out at First Target"
                      desc="Close 50% at T1, hold the remaining toward T2 only if momentum is still present"
                      right={<Toggle checked={ac.scaleOutAtFirstTarget ?? false} onChange={v => setAc({ scaleOutAtFirstTarget: v })} />}
                    />
                    <SettingRow
                      label="Accept Early Exit on Weak Conviction"
                      desc="Recommend partial exit when market bias score falls below threshold — even in small profit"
                      right={<Toggle checked={ac.acceptEarlyOnWeakConviction ?? false} onChange={v => setAc({ acceptEarlyOnWeakConviction: v })} />}
                    />
                    {ac.acceptEarlyOnWeakConviction && (
                      <div className="ml-4 pl-3 border-l-2 border-amber-200">
                        <NumericField label="Bias threshold (1–10)" suffix="" min={1} max={8} value={ac.weakConvictionBiasThreshold ?? 5} onChange={v => setAc({ weakConvictionBiasThreshold: v })} desc="Scale out if bias score drops below this" />
                      </div>
                    )}
                    <NumericField label="Auto-Trail Stop After N Ticks Profit" suffix="ticks" min={0} max={30} value={ac.autoTrailAfterTicks ?? 0} onChange={v => setAc({ autoTrailAfterTicks: v })} desc="0 = disabled. Starts trailing stop once position gains this many ticks of profit" />
                    <NumericField label="Trail Stop Min Move (ticks)" suffix="ticks" min={0} max={50} value={ac.trailMoveMinTicks ?? 5} onChange={v => setAc({ trailMoveMinTicks: v })} desc="Stop only ratchets when price improves by at least this many ticks — prevents micro-moves every 10s. 0 = move on any improvement. Recommended: 5 large-cap · 10 mid-cap · 15+ MEME/high-beta" />
                  </div>
                </AISubSection>

                {/* Risk & Indicator Rules */}
                <AISubSection title="⚠️ Risk & Indicator Rules" color="red">
                  <div className="space-y-3">
                    <SettingRow
                      label="Exit on EMA 9/12 Cross Against Position"
                      desc="Primary day-trading exit signal — fires when EMA9 crosses EMA12 against your position direction"
                      right={<Toggle checked={ac.exitOnEMA912Cross ?? false} onChange={v => setAc({ exitOnEMA912Cross: v })} />}
                    />
                    {ac.exitOnEMA912Cross && (
                      <div className="ml-4 pl-3 border-l-2 border-red-200">
                        <NumericField label="EMA 9/12 Cross Penalty Weight" suffix="" min={0.5} max={5} value={ac.ema912CrossWeight ?? 2.5} onChange={v => setAc({ ema912CrossWeight: v })} desc="Confidence penalty added when cross fires against position (default 2.5)" />
                      </div>
                    )}
                    <SettingRow
                      label="EMA 20/50 Macro Bias Filter"
                      desc="Secondary bias filter — reduces hold confidence when macro trend (EMA20 vs EMA50) opposes your position. Does NOT directly trigger exit."
                      right={<Toggle checked={ac.ema2050FilterEnabled ?? false} onChange={v => setAc({ ema2050FilterEnabled: v })} />}
                    />
                    {ac.ema2050FilterEnabled && (
                      <div className="ml-4 pl-3 border-l-2 border-red-200">
                        <NumericField label="EMA 20/50 Filter Penalty Weight" suffix="" min={0.5} max={3} value={ac.ema2050FilterWeight ?? 1.0} onChange={v => setAc({ ema2050FilterWeight: v })} desc="Confidence penalty when macro trend opposes position (default 1.0)" />
                      </div>
                    )}
                    <SettingRow
                      label="Honor ORB Levels"
                      desc="Increase exit urgency when price falls below ORB30 low (longs) or above ORB30 high (shorts)"
                      right={<Toggle checked={ac.honorORBLevels ?? true} onChange={v => setAc({ honorORBLevels: v })} />}
                    />
                    <SettingRow
                      label="Exit on VWAP Cross Against Position"
                      desc="Stronger close signal when price crosses VWAP against your trade direction"
                      right={<Toggle checked={ac.exitOnVWAPCross ?? false} onChange={v => setAc({ exitOnVWAPCross: v })} />}
                    />
                    <SettingRow
                      label="Scale Out on MACD Histogram Flip"
                      desc="Recommend 50% scale-out when MACD histogram turns against position while in profit"
                      right={<Toggle checked={ac.scaleOnMACDFlip ?? true} onChange={v => setAc({ scaleOnMACDFlip: v })} />}
                    />
                    <SettingRow
                      label="Exit on RSI Exhaustion"
                      desc="Boost exit confidence when RSI reaches overbought/oversold against your position"
                      right={<Toggle checked={ac.exitOnRSIExhaustion ?? true} onChange={v => setAc({ exitOnRSIExhaustion: v })} />}
                    />
                    {ac.exitOnRSIExhaustion && (
                      <div className="ml-4 pl-3 border-l-2 border-red-200">
                        <NumericField label="RSI Exhaustion Level" suffix="" min={65} max={80} value={ac.rsiExhaustionLevel ?? 74} onChange={v => setAc({ rsiExhaustionLevel: v })} desc="Longs exit above this RSI; shorts exit below (100 − this)" />
                      </div>
                    )}
                    <SettingRow
                      label="Tighten Stop on Bollinger Band Touch"
                      desc="Recommend stop trail when price reaches upper/lower Bollinger Band (mean reversion risk)"
                      right={<Toggle checked={ac.tightenOnBollingerTouch ?? true} onChange={v => setAc({ tightenOnBollingerTouch: v })} />}
                    />
                  </div>
                </AISubSection>

                {/* ATR / Momentum Intelligence */}
                <AISubSection title="📊 ATR & Momentum Intelligence" color="blue">
                  <div className="space-y-3">
                    <SettingRow
                      label="Bonus Target on ATR Expansion"
                      desc="When ATR5 > ATR14 (momentum building), relax exit urgency and apply target multiplier"
                      right={<Toggle checked={ac.bonusOnATRExpansion ?? true} onChange={v => setAc({ bonusOnATRExpansion: v })} />}
                    />
                    {ac.bonusOnATRExpansion && (
                      <div className="ml-4 pl-3 border-l-2 border-blue-200">
                        <div className="text-xs text-gray-600 font-medium mb-2">ATR expansion bonus multiplier</div>
                        <div className="flex gap-2">
                          {[1.1, 1.25, 1.5].map(m => (
                            <button key={m} onClick={() => setAc({ bonusMultiplierATR: m })}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${(ac.bonusMultiplierATR ?? 1.25) === m ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'}`}
                            >×{m}</button>
                          ))}
                        </div>
                      </div>
                    )}
                    <SettingRow
                      label="Exit Faster on ATR Contraction"
                      desc="When ATR5 < ATR14 (market going quiet), recommend earlier exit to protect profits before momentum dies"
                      right={<Toggle checked={ac.exitFasterOnATRContraction ?? true} onChange={v => setAc({ exitFasterOnATRContraction: v })} />}
                    />
                    <SettingRow
                      label="Strong Trend Confidence Bonus"
                      desc="+10% confidence on HOLD signal when EMA trend, VWAP position, and RSI zone all agree with your trade"
                      right={<Toggle checked={ac.strongTrendConfidenceBonus ?? true} onChange={v => setAc({ strongTrendConfidenceBonus: v })} />}
                    />
                  </div>
                </AISubSection>

                {/* Time-Based Rules */}
                <AISubSection title="🕐 Time-Based Rules" color="amber">
                  <div className="space-y-3">
                    <SettingRow
                      label="Power Hour Protection"
                      desc="Issue tighten-stop or close recommendation for open positions after the specified ET time"
                      right={<Toggle checked={ac.powerHourProtection ?? true} onChange={v => setAc({ powerHourProtection: v })} />}
                    />
                    {ac.powerHourProtection && (
                      <div className="ml-4 pl-3 border-l-2 border-amber-200 flex items-center gap-3">
                        <div className="text-xs text-gray-500">Trigger at (ET):</div>
                        <input
                          type="time"
                          value={ac.powerHourCloseTime ?? '15:45'}
                          onChange={e => setAc({ powerHourCloseTime: e.target.value })}
                          className="px-2 py-1 border border-gray-200 rounded text-xs font-mono focus:outline-none focus:border-blue-400"
                        />
                        <span className="text-xs text-gray-400">Eastern Time</span>
                      </div>
                    )}
                    <NumericField
                      label="Max Hold Time"
                      suffix="min (0 = off)"
                      min={0} max={480}
                      value={ac.maxHoldMins ?? 0}
                      onChange={v => setAc({ maxHoldMins: v })}
                      desc="Recommend close for any position held longer than this many minutes"
                    />
                    <SettingRow
                      label="Close Before Market Close"
                      desc="Emit close recommendation for all open positions before 3:55 PM ET"
                      right={<Toggle checked={ac.closeBeforeMarketClose ?? false} onChange={v => setAc({ closeBeforeMarketClose: v })} />}
                    />
                  </div>
                </AISubSection>

                <div className="bg-violet-50 border border-violet-200 rounded-xl px-4 py-3 text-xs text-violet-700 leading-relaxed">
                  <strong>How rules combine:</strong> Each rule modifies an internal score (–10 to +10). The final recommendation is mapped from this score. Multiple rules can compound — e.g. RSI exhaustion + ATR contraction + MACD flip = strong CLOSE NOW signal. Individual hunters also have their own AI toggle on the Hunters tab.
                </div>
              </div>
            </Section>
          );
        })()}

        {/* Watchlist */}
        {activeSection === 'watchlist' && (
          <Section title="Watchlist Configuration" desc="Manage symbols shown in the Market Pulse sidebar. Up to 10 symbols.">
            <div className="space-y-2 mb-4">
              {settings.watchlist.map(sym => (
                <div key={sym} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                  <div>
                    <span className="font-mono font-bold text-blue-700 text-sm">{sym}</span>
                    <span className="text-xs text-gray-400 ml-2">{INSTRUMENTS[sym]?.name || ''}</span>
                  </div>
                  <button onClick={() => removeFromWatchlist(sym)} className="p-1 text-gray-400 hover:text-red-500"><X className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
            {settings.watchlist.length < 10 && (
              <div className="flex gap-2 max-w-xs">
                <input value={addSymbol} onChange={e => setAddSymbol(e.target.value)}
                  placeholder="/ES, /NQ, /CL..."
                  className="flex-1 px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400"
                  onKeyDown={e => e.key === 'Enter' && addToWatchlist()} />
                <button onClick={addToWatchlist} className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700">
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            )}
          </Section>
        )}

        {/* Chart Defaults */}
        {activeSection === 'chart' && (
          <Section title="Default Chart Settings" desc="Set default overlays and timeframe for the Analysis tab.">
            <div className="space-y-4 max-w-md">
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Default Symbol</label>
                <select value={settings.defaultSymbol} onChange={e => setSettings(s => ({ ...s, defaultSymbol: e.target.value }))}
                  className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                  {INSTRUMENT_LIST.map(i => <option key={i.symbol} value={i.symbol}>{i.symbol} — {i.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Default Timeframe</label>
                <select value={settings.defaultTimeframe} onChange={e => setSettings(s => ({ ...s, defaultTimeframe: e.target.value }))}
                  className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                  {['1m', '5m', '15m', '1h', '1d', '1w'].map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Default Overlays</label>
                <div className="grid grid-cols-2 gap-2">
                  {Object.entries(settings.defaultOverlays).map(([key, val]) => (
                    <div key={key} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                      <span className="text-sm text-gray-700">{key.toUpperCase()}</span>
                      <Toggle checked={val} onChange={v => updateOverlay(key as any, v)} />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Default Sub-chart</label>
                <div className="flex gap-2">
                  {['RSI', 'MACD', 'ATR', 'NONE'].map(s => (
                    <button key={s} onClick={() => setSettings(ss => ({ ...ss, defaultSubchart: s }))}
                      className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition-all ${settings.defaultSubchart === s ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Section>
        )}

        {/* Risk Management */}
        {activeSection === 'risk' && (
          <Section title="Risk Management Defaults" desc="Configure default risk parameters for all trades.">
            <div className="grid grid-cols-2 gap-4 max-w-lg">
              {[
                { key: 'riskPerTrade', label: 'Risk per Trade (%)', type: 'number', min: 0.1, max: 10, step: 0.1 },
                { key: 'dailyLossLimit', label: 'Daily Loss Limit ($)', type: 'number', min: 100 },
                { key: 'weeklyLossLimit', label: 'Weekly Loss Limit ($)', type: 'number', min: 500 },
              ].map(({ key, label, type, min, max, step }) => (
                <div key={key}>
                  <label className="text-xs text-gray-500 font-medium block mb-1">{label}</label>
                  <input type={type} min={min} max={max} step={step}
                    value={(settings as any)[key]}
                    onChange={e => setSettings(s => ({ ...s, [key]: +e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm text-gray-900 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-200" />
                </div>
              ))}
            </div>
            <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-xl max-w-lg flex gap-2 items-start text-xs text-blue-700">
              <span className="text-base leading-none mt-0.5">ℹ️</span>
              <span><strong>Max Concurrent Positions</strong> lives in <strong>Guardrails → Global Entry Controls</strong> — a single value enforced by both the client guardrail check and the server's order gate.</span>
            </div>
            <div className="mt-3 flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3 max-w-lg">
              <div>
                <div className="text-sm font-semibold text-gray-700">Auto-halt on Daily Limit</div>
                <div className="text-xs text-gray-400">Prevent new orders when daily loss limit is breached</div>
              </div>
              <Toggle checked={settings.autoHaltOnDailyLimit} onChange={v => setSettings(s => ({ ...s, autoHaltOnDailyLimit: v }))} />
            </div>
          </Section>
        )}

        {/* Session */}
        {activeSection === 'session' && (
          <Section title="Trading Session" desc="Configure active trading session and timezone display.">
            <div className="space-y-4 max-w-md">
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Session Filter</label>
                <div className="flex flex-col gap-2">
                  {[['RTH_ONLY', 'RTH Only (9:30–16:00 ET)'], ['RTH_AND_ETH', 'RTH + ETH'], ['TWENTY_FOUR_HOUR', '24-Hour (all sessions)']].map(([val, label]) => (
                    <label key={val} className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" value={val} checked={settings.sessionFilter === val} onChange={() => setSettings(s => ({ ...s, sessionFilter: val }))} />
                      <span className="text-sm text-gray-700">{label}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
                <div>
                  <div className="text-sm font-semibold text-gray-700">Auto-pause Hunters Outside Session</div>
                  <div className="text-xs text-gray-400">Automatically pause scanning when outside selected session</div>
                </div>
                <Toggle checked={settings.autoPauseHuntersOutsideSession} onChange={v => setSettings(s => ({ ...s, autoPauseHuntersOutsideSession: v }))} />
              </div>
              <div>
                <label className="text-xs text-gray-500 font-medium block mb-2">Display Timezone</label>
                <select value={settings.timezone} onChange={e => setSettings(s => ({ ...s, timezone: e.target.value }))}
                  className="px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-blue-400 bg-white">
                  {['Eastern', 'Central', 'Mountain', 'Pacific', 'UTC'].map(tz => <option key={tz} value={tz}>{tz}</option>)}
                </select>
              </div>
            </div>
          </Section>
        )}

        {/* Notifications */}
        {activeSection === 'notifications' && (
          <Section title="Notification Settings" desc="Control which events trigger desktop and toast notifications.">
            <div className="space-y-2 max-w-md">
              {[
                { key: 'hunterTriggered', label: 'Hunter Triggered', desc: 'Alert when a setup condition is met' },
                { key: 'aiCloserSignal', label: 'AI Closer Signal', desc: 'Alert for CLOSE NOW and REVERSE signals' },
                { key: 'stopHit', label: 'Stop Hit', desc: 'Alert when a stop loss is triggered' },
                { key: 'targetHit', label: 'Target Hit', desc: 'Alert when a profit target is reached' },
                { key: 'dailyLossWarning', label: 'Daily Loss Warning', desc: 'Alert when approaching daily loss limit' },
              ].map(({ key, label, desc }) => (
                <div key={key} className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
                  <div>
                    <div className="text-sm font-semibold text-gray-700">{label}</div>
                    <div className="text-xs text-gray-400">{desc}</div>
                  </div>
                  <Toggle
                    checked={(settings.notifications as any)[key]}
                    onChange={v => updateNotif(key as any, v)}
                  />
                </div>
              ))}
            </div>
          </Section>
        )}

        {/* Instruments */}
        {activeSection === 'instruments' && (
          <Section title="Instruments Manager" desc="View all available futures contracts with tick and point values.">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200">
                    {['Symbol', 'Name', 'Exchange', 'Category', 'Tick Size', 'Tick Value', 'Point Value', 'Margin ~', 'Session'].map(h => (
                      <th key={h} className="px-3 py-2 text-left text-gray-500 font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {INSTRUMENT_LIST.map(inst => (
                    <tr key={inst.symbol} className="border-b border-gray-50 hover:bg-gray-50">
                      <td className="px-3 py-2 font-mono font-bold text-blue-700">{inst.symbol}</td>
                      <td className="px-3 py-2 text-gray-700">{inst.name}</td>
                      <td className="px-3 py-2 text-gray-500">{inst.exchange}</td>
                      <td className="px-3 py-2"><span className="px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded text-xs">{inst.category.replace('_', ' ')}</span></td>
                      <td className="px-3 py-2 font-mono">{inst.tickSize}</td>
                      <td className="px-3 py-2 font-mono text-green-600">${inst.tickValue.toFixed(2)}</td>
                      <td className="px-3 py-2 font-mono">${inst.pointValue.toLocaleString()}</td>
                      <td className="px-3 py-2 font-mono">${inst.typicalMargin.toLocaleString()}</td>
                      <td className="px-3 py-2 text-gray-400">{inst.sessionOpen}–{inst.sessionClose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        )}

        {/* Save button */}
        <div className="flex justify-end pt-2">
          <button onClick={save} disabled={saving}
            className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold disabled:opacity-50 transition-colors">
            <Save className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Section({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5">
      <h3 className="font-bold text-gray-900 mb-1">{title}</h3>
      <p className="text-xs text-gray-400 mb-4">{desc}</p>
      {children}
    </div>
  );
}

function AISubSection({ title, color, children }: { title: string; color?: 'green' | 'red' | 'blue' | 'amber'; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5">
      <h3 className="font-bold text-gray-900 mb-1 flex items-center gap-2">
        {color && <div className={`w-4 h-4 rounded-full ${color === 'green' ? 'bg-green-500' : color === 'red' ? 'bg-red-500' : color === 'blue' ? 'bg-blue-500' : 'bg-amber-500'}`} />}
        {title}
      </h3>
      <p className="text-xs text-gray-400 mb-4">Configure AI Closer rules to optimize exit strategies.</p>
      {children}
    </div>
  );
}

function SettingRow({ label, desc, right }: { label: string; desc: string; right: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
      <div>
        <div className="text-sm font-semibold text-gray-700">{label}</div>
        <div className="text-xs text-gray-400">{desc}</div>
      </div>
      {right}
    </div>
  );
}

function GuardSection({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="bg-gray-50 rounded-xl border border-gray-200 p-4">
      <div className="font-semibold text-gray-900 text-sm mb-0.5">{title}</div>
      <div className="text-xs text-gray-400 mb-3">{desc}</div>
      {children}
    </div>
  );
}

function NumericField({ label, suffix, min, max, value, onChange, desc, step }: { label: string; suffix: string; min: number; max: number; value: number; onChange: (v: number) => void; desc: string; step?: number }) {
  return (
    <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
      <div className="mr-3 min-w-0">
        <div className="text-sm font-semibold text-gray-700">{label}</div>
        <div className="text-xs text-gray-400">{desc}</div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <input
          type="number" min={min} max={max} step={step ?? (min % 1 !== 0 ? 0.1 : 1)}
          value={value}
          onChange={e => onChange(+e.target.value)}
          className="w-20 px-2 py-1.5 bg-white border border-gray-300 rounded-lg text-sm font-mono text-gray-900 text-center focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-200"
        />
        {suffix && <span className="text-xs text-gray-500 flex-shrink-0 max-w-24 leading-tight">{suffix}</span>}
      </div>
    </div>
  );
}