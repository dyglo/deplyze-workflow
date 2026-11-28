import {
  fetchCalendarWeek,
  getLocalTimeZone,
  getTodayIso,
  getWeekStart,
  type EconomicEvent
} from '../calendar/api';
import type { CountryCode } from '../calendar/flags';
import { playAlertChime, sendDesktopNotification } from '../workspace/storage';
import type { PrepRightPaneMode } from './types';

export interface WatchdogAlert {
  id: string;
  kind: 'imminent_event' | 'release_print';
  symbol: string;
  eventTitle: string;
  country: CountryCode;
  headline: string;
  detail: string;
  ctaLabel: string;
  prompt: string;
  createdAt: string;
}

export interface WatchdogState {
  alerts: WatchdogAlert[];
  nextTodayEvent: string | null;
  lastCheckedAt: string | null;
}

const POLL_INTERVAL_MS = 90_000;
const MAX_ACTIVE_ALERTS = 3;

let state: WatchdogState = {
  alerts: [],
  nextTodayEvent: null,
  lastCheckedAt: null
};

const listeners = new Set<(s: WatchdogState) => void>();
const notifiedImminent = new Set<string>();
const notifiedPrints = new Set<string>();

let pollTimer: ReturnType<typeof setInterval> | null = null;
let checkInFlight = false;
let currentConfig = {
  enabled: true,
  activeSymbol: 'XAUUSD',
  activeInterval: '60',
  windowMins: 30
};

function emit(): void {
  const snap: WatchdogState = {
    alerts: [...state.alerts],
    nextTodayEvent: state.nextTodayEvent,
    lastCheckedAt: state.lastCheckedAt
  };
  for (const fn of listeners) fn(snap);
}

export function getWatchdogSnapshot(): WatchdogState {
  return {
    alerts: [...state.alerts],
    nextTodayEvent: state.nextTodayEvent,
    lastCheckedAt: state.lastCheckedAt
  };
}

export function subscribeWatchdog(fn: (s: WatchdogState) => void): () => void {
  listeners.add(fn);
  fn(getWatchdogSnapshot());
  return () => {
    listeners.delete(fn);
  };
}

export function dismissWatchdogAlert(id: string): void {
  const next = state.alerts.filter((a) => a.id !== id);
  if (next.length === state.alerts.length) return;
  state = { ...state, alerts: next };
  emit();
}

export function detectActiveTradingSession(date = new Date()): string {
  const utcHour = date.getUTCHours();
  if (utcHour >= 0 && utcHour < 7) return 'Asia Session';
  if (utcHour >= 7 && utcHour < 12) return 'London Session';
  if (utcHour >= 12 && utcHour < 16) return 'London / NY Overlap';
  if (utcHour >= 16 && utcHour < 21) return 'NY Session';
  return 'Pre-Asia Session';
}

export function buildPrepSessionPrompt(
  symbol: string,
  fullSymbol: string,
  mode: PrepRightPaneMode = 'same_m15'
): string {
  const short = (symbol || 'XAUUSD').trim().toUpperCase();
  const canonical = (fullSymbol || `OANDA:${short}`).trim();
  const session = detectActiveTradingSession();

  if (mode === 'top_setup_m15') {
    return (
      `Prep my ${session} desk: scan OANDA trapped-crowd setups, switch this active tab in-place to a ` +
      `2-chart side-by-side layout (2-vertical) with ${canonical} on 1h in the left pane and the #1 OANDA ` +
      `trapped-crowd setup on 15m in the right pane (stay in this tab, do NOT modify my Watchlist). ` +
      `Plot 3 to 4 high-conviction calibrated levels on ${short} (key Supply/Resistance, Demand/POI, and Invalidation), ` +
      `check today's High-Impact economic calendar & macro regime, and save a concise 5-line ${session} Game Plan note.`
    );
  }

  return (
    `Prep my ${session} desk for ${short}: switch this active tab in-place to a 2-chart side-by-side layout ` +
    `(2-vertical) with ${canonical} on 1h in the left pane and ${canonical} on 15m in the right pane ` +
    `(stay in this tab, do NOT modify my Watchlist). Plot 3 to 4 high-conviction calibrated levels on ${short} ` +
    `(key Supply/Resistance, Demand/POI, and Invalidation), check today's High-Impact economic calendar & macro regime ` +
    `for ${short}, and save a concise 5-line ${session} Game Plan note.`
  );
}

function inferRelevantCountriesForSymbol(symbol: string): Set<CountryCode> {
  const s = (symbol || '').toUpperCase().replace(/[^A-Z]/g, '');
  const set = new Set<CountryCode>();

  if (
    s.includes('USD') ||
    s.includes('XAU') ||
    s.includes('XAG') ||
    s.includes('OIL') ||
    s.includes('WTI') ||
    s.includes('SPX') ||
    s.includes('NAS') ||
    s.includes('DXY') ||
    s.includes('US30') ||
    s.includes('BTC')
  ) {
    set.add('US');
  }
  if (s.includes('EUR')) {
    set.add('EU');
    set.add('DE');
  }
  if (s.includes('GBP') || s.includes('UK100')) set.add('GB');
  if (s.includes('JPY') || s.includes('JP225') || s.includes('NI225')) set.add('JP');
  if (s.includes('AUD')) set.add('AU');
  if (s.includes('NZD')) set.add('NZ');
  if (s.includes('CAD')) set.add('CA');
  if (s.includes('CHF')) set.add('CH');

  if (set.size === 0) set.add('US');
  return set;
}

function formatIntervalShort(iv: string): string {
  const raw = (iv || '60').trim().toUpperCase();
  if (raw === '1') return '1m';
  if (raw === '5') return '5m';
  if (raw === '15') return '15m';
  if (raw === '30') return '30m';
  if (raw === '60') return '1h';
  if (raw === '240') return '4h';
  if (raw === 'D') return '1D';
  return iv || '1h';
}

function pushWatchdogAlert(alert: WatchdogAlert, notifyOs: boolean): void {
  const exists = state.alerts.some((a) => a.id === alert.id);
  if (exists) return;
  state = {
    ...state,
    alerts: [alert, ...state.alerts].slice(0, MAX_ACTIVE_ALERTS)
  };
  emit();
  if (notifyOs) {
    playAlertChime();
    void sendDesktopNotification(alert.headline, alert.detail);
  }
}

async function runWatchdogCheck(): Promise<void> {
  if (!currentConfig.enabled || checkInFlight) return;
  checkInFlight = true;
  try {
    const tz = getLocalTimeZone();
    const todayIso = getTodayIso(tz);
    const weekStart = getWeekStart(todayIso);
    const nowSec = Math.floor(Date.now() / 1000);
    const sym = currentConfig.activeSymbol || 'XAUUSD';
    const ivLabel = formatIntervalShort(currentConfig.activeInterval);
    const countries = inferRelevantCountriesForSymbol(sym);
    const windowMins = Math.max(5, Math.min(60, currentConfig.windowMins || 15));

    // Fetch cached calendar week; force refresh if a known event is right around release time
    const week = await fetchCalendarWeek(weekStart, tz, { force: false });
    const todayEvents: EconomicEvent[] = (week.eventsByDate[todayIso] ?? []).filter(
      (ev) => ev.impact === 'high' && countries.has(ev.country)
    );

    // Track next upcoming high-impact event today for calm status display
    const upcoming = todayEvents
      .filter((ev) => ev.ts > nowSec)
      .sort((a, b) => a.ts - b.ts);
    const nextTodayEvent =
      upcoming.length > 0
        ? `[${upcoming[0].country}] ${upcoming[0].title} · ${upcoming[0].time}`
        : null;

    // Check if any event just passed within 15 min without an actual yet -> force one refresh to catch live print
    const needsLivePrintRefresh = todayEvents.some(
      (ev) => ev.ts <= nowSec && nowSec - ev.ts <= 15 * 60 && !ev.actual
    );
    const freshTodayEvents = needsLivePrintRefresh
      ? ((await fetchCalendarWeek(weekStart, tz, { force: true })).eventsByDate[todayIso] ?? []).filter(
          (ev) => ev.impact === 'high' && countries.has(ev.country)
        )
      : todayEvents;

    for (const ev of freshTodayEvents) {
      const diffSec = ev.ts - nowSec;

      // Trigger 1: Imminent High-Impact Release (1..windowMins ahead)
      if (diffSec > 0 && diffSec <= windowMins * 60) {
        const key = `imm:${ev.id}:${todayIso}`;
        if (!notifiedImminent.has(key)) {
          notifiedImminent.add(key);
          const mins = Math.max(1, Math.round(diffSec / 60));
          const stats = [
            ev.forecast ? `Fcst ${ev.forecast}` : null,
            ev.prior ? `Prior ${ev.prior}` : null
          ]
            .filter(Boolean)
            .join(' · ');

          pushWatchdogAlert(
            {
              id: key,
              kind: 'imminent_event',
              symbol: sym,
              eventTitle: ev.title,
              country: ev.country,
              headline: `${ev.country} ${ev.title} in ${mins}m`,
              detail: `${stats ? `${stats} · ` : ''}Affects ${sym} (${ev.time})`,
              ctaLabel: 'Event Brief',
              prompt:
                `High-impact release ${ev.title} (${ev.country}) drops in ~${mins} minutes ` +
                `(${stats || 'no consensus listed'}). Give me a crisp 4-bullet transmission brief for ${sym} (${ivLabel}): ` +
                `Hot vs Cold print reaction, key invalidation level, and whether to wait out the initial spike.`,
              createdAt: new Date().toISOString()
            },
            true
          );
        }
      }

      // Trigger 2: Fresh Post-Release Actual Print (within last 20 minutes)
      if (diffSec <= 0 && Math.abs(diffSec) <= 20 * 60 && ev.actual && ev.actual.trim()) {
        const key = `print:${ev.id}:${ev.actual.trim()}`;
        if (!notifiedPrints.has(key)) {
          notifiedPrints.add(key);
          const fcstStr = ev.forecast ? ` vs Fcst ${ev.forecast}` : '';
          const priorStr = ev.prior ? ` (Prior ${ev.prior})` : '';

          pushWatchdogAlert(
            {
              id: key,
              kind: 'release_print',
              symbol: sym,
              eventTitle: ev.title,
              country: ev.country,
              headline: `${ev.country} ${ev.title} printed ${ev.actual}`,
              detail: `Actual ${ev.actual}${fcstStr}${priorStr} · ${sym}`,
              ctaLabel: 'Explain Print',
              prompt:
                `${ev.title} (${ev.country}) just printed Actual ${ev.actual}${fcstStr}${priorStr}. ` +
                `Give me a sharp 4-bullet transmission impact brief on ${sym} (${ivLabel}): ` +
                `surprise direction, USD/yields impulse, and the immediate levels to watch right now.`,
              createdAt: new Date().toISOString()
            },
            true
          );
        }
      }
    }

    state = {
      ...state,
      nextTodayEvent,
      lastCheckedAt: new Date().toISOString()
    };
    emit();
  } catch {
    // Non-fatal silent background poll
  } finally {
    checkInFlight = false;
  }
}

export function configureMacroWatchdog(cfg: {
  enabled: boolean;
  activeSymbol: string;
  activeInterval?: string;
  windowMins?: number;
}): void {
  const prevEnabled = currentConfig.enabled;
  const prevSymbol = currentConfig.activeSymbol;
  currentConfig = {
    enabled: cfg.enabled,
    activeSymbol: cfg.activeSymbol || 'XAUUSD',
    activeInterval: cfg.activeInterval || '60',
    windowMins: Math.max(5, Math.min(60, cfg.windowMins ?? 15))
  };

  if (!cfg.enabled) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (state.alerts.length > 0 || state.nextTodayEvent !== null) {
      state = { ...state, alerts: [], nextTodayEvent: null };
      emit();
    }
    return;
  }

  if (!pollTimer) {
    pollTimer = setInterval(() => {
      void runWatchdogCheck();
    }, POLL_INTERVAL_MS);
  }

  if (!prevEnabled || prevSymbol !== currentConfig.activeSymbol) {
    void runWatchdogCheck();
  }
}

export function stopMacroWatchdog(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
