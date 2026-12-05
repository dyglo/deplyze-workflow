import { toRgba, type RgbaColor } from '../settings/chartSettings';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorBandFillPoint,
  IndicatorBandFillPrimitive,
  IndicatorComputeContext,
  IndicatorLabelPrimitive,
  IndicatorLegendValue,
  IndicatorLinePrimitive,
  IndicatorParamDef,
  IndicatorPlotPoint,
  IndicatorPlotPrimitive,
  IndicatorPrimitives,
  OhlcvBar
} from './types';

const PRIMARY_GROUP = 'Primary VWAP';
const NAKED_GROUP = 'Naked Prior VWAPs';
const SESSION_GROUP = 'Session VWAPs';
const COLORS_GROUP = 'Colors';

const AUTO = 'Auto';
const DAILY = 'Daily';
const WEEKLY = 'Weekly';
const MONTHLY = 'Monthly';

type EffectiveAnchor = 'Daily' | 'Weekly' | 'Monthly';

const PARAMS: IndicatorParamDef[] = [
  // Primary VWAP
  {
    key: 'anchorMode',
    label: 'Primary Anchor',
    type: 'select',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: AUTO,
    options: [
      { value: AUTO, label: AUTO },
      { value: DAILY, label: DAILY },
      { value: WEEKLY, label: WEEKLY },
      { value: MONTHLY, label: MONTHLY }
    ]
  },
  {
    key: 'showBand1',
    label: 'Show ±1σ Bands (Fair Value)',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showBand2',
    label: 'Show ±2σ Bands (Overextension)',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'band1Mult',
    label: 'Band 1 Multiplier',
    type: 'float',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: 1.0,
    min: 0.1,
    max: 5.0,
    step: 0.1
  },
  {
    key: 'band2Mult',
    label: 'Band 2 Multiplier',
    type: 'float',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: 2.0,
    min: 0.1,
    max: 5.0,
    step: 0.1
  },
  {
    key: 'showBandFill',
    label: 'Shade ±1σ Fair Value Zone',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Naked Prior VWAPs
  {
    key: 'showNaked',
    label: 'Show Naked Prior VWAPs',
    type: 'bool',
    group: NAKED_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'maxNaked',
    label: 'Max Active Naked VWAPs',
    type: 'int',
    group: NAKED_GROUP,
    section: 'inputs',
    defaultValue: 5,
    min: 1,
    max: 15,
    step: 1
  },
  {
    key: 'showMitigated',
    label: 'Keep Tagged Historical Rays (Dimmed)',
    type: 'bool',
    group: NAKED_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showNakedLbls',
    label: 'Show Naked VWAP Labels',
    type: 'bool',
    group: NAKED_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Session VWAPs
  {
    key: 'showLondonVwap',
    label: 'London Open VWAP (08:00 LDN · 24h · ≤1H)',
    type: 'bool',
    group: SESSION_GROUP,
    section: 'inputs',
    defaultValue: false
  },
  {
    key: 'showNyVwap',
    label: 'NY Open VWAP (08:00 NY · 24h · ≤1H)',
    type: 'bool',
    group: SESSION_GROUP,
    section: 'inputs',
    defaultValue: false
  },

  // Colors (Pine transparency -> opacity = 100 - transp)
  {
    key: 'vwapColor',
    label: 'Primary VWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 100 }
  },
  {
    key: 'nakedColor',
    label: 'Naked VWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 75 }
  },
  {
    key: 'band1Color',
    label: '±1σ Band',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 55 }
  },
  {
    key: 'band2Color',
    label: '±2σ Band',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#737373', opacity: 45 }
  },
  {
    key: 'bandFillColor',
    label: '±1σ Fill',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 6 }
  },
  {
    key: 'londonColor',
    label: 'London VWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 75 }
  },
  {
    key: 'nyColor',
    label: 'NY VWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#8A8A8A', opacity: 85 }
  }
];

function getBool(inputs: Record<string, boolean | number | string>, key: string, fallback: boolean): boolean {
  const v = inputs[key];
  return typeof v === 'boolean' ? v : fallback;
}

function getInt(
  inputs: Record<string, boolean | number | string>,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const v = inputs[key];
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.max(min, Math.min(max, Math.round(v)));
  }
  return fallback;
}

function getFloat(
  inputs: Record<string, boolean | number | string>,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const v = inputs[key];
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.max(min, Math.min(max, v));
  }
  return fallback;
}

function getSelect(inputs: Record<string, boolean | number | string>, key: string, fallback: string): string {
  const v = inputs[key];
  return typeof v === 'string' && v ? v : fallback;
}

function getStyle(styles: Record<string, RgbaColor>, key: string, fallback: RgbaColor): RgbaColor {
  const c = styles[key];
  if (c && typeof c.hex === 'string' && typeof c.opacity === 'number') {
    return c;
  }
  return fallback;
}

function inferPriceDecimals(bars: OhlcvBar[], startIdx: number): number {
  const sample = bars[bars.length - 1]?.close ?? 1;
  let maxDecimals = sample >= 1000 ? 2 : sample >= 10 ? 3 : sample >= 1 ? 4 : 5;
  const end = bars.length;
  const from = Math.max(startIdx, end - 50);
  for (let i = from; i < end; i++) {
    const p = bars[i].close;
    if (!Number.isFinite(p)) continue;
    const s = String(p);
    const dot = s.indexOf('.');
    if (dot >= 0) {
      const frac = s.length - dot - 1;
      if (frac > maxDecimals && frac <= 6) {
        maxDecimals = frac;
      }
    }
  }
  return Math.min(6, Math.max(2, maxDecimals));
}

export function parseIntervalSeconds(interval: string, bars: OhlcvBar[]): number {
  const s = String(interval || '').trim().toUpperCase();
  if (/^\d+$/.test(s)) {
    return Math.max(1, parseInt(s, 10) * 60);
  }
  const m = /^(\d+)?([SMHDW])$/.exec(s);
  if (m) {
    const n = m[1] ? Math.max(1, parseInt(m[1], 10)) : 1;
    const unit = m[2];
    if (unit === 'S') return n;
    if (unit === 'H') return n * 3600;
    if (unit === 'D') return n * 86400;
    if (unit === 'W') return n * 604800;
    if (unit === 'M') return n * 2592000;
  }
  // Fallback: infer from median positive step between recent bars
  if (bars.length >= 2) {
    const diffs: number[] = [];
    const start = Math.max(1, bars.length - 30);
    for (let i = start; i < bars.length; i++) {
      const d = bars[i].time - bars[i - 1].time;
      if (d > 0) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      return diffs[Math.floor(diffs.length / 2)];
    }
  }
  return 3600;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const tzFormatters = new Map<string, Intl.DateTimeFormat>();
const tzCache = new Map<string, Map<number, ZonedParts>>();
const MAX_TZ_CACHE_PER_ZONE = 12000;

export function getZonedParts(timeSec: number, timeZone: string): ZonedParts {
  let zoneMap = tzCache.get(timeZone);
  if (!zoneMap) {
    zoneMap = new Map<number, ZonedParts>();
    tzCache.set(timeZone, zoneMap);
  }
  const cached = zoneMap.get(timeSec);
  if (cached) return cached;

  let fmt = tzFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    tzFormatters.set(timeZone, fmt);
  }

  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  const parts = fmt.formatToParts(new Date(timeSec * 1000));
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.type === 'year') year = parseInt(p.value, 10);
    else if (p.type === 'month') month = parseInt(p.value, 10);
    else if (p.type === 'day') day = parseInt(p.value, 10);
    else if (p.type === 'hour') hour = parseInt(p.value, 10) % 24;
    else if (p.type === 'minute') minute = parseInt(p.value, 10);
  }

  const res: ZonedParts = { year, month, day, hour, minute };
  if (zoneMap.size >= MAX_TZ_CACHE_PER_ZONE) {
    zoneMap.clear();
  }
  zoneMap.set(timeSec, res);
  return res;
}

const FX_METALS_FUTURES_EXCHANGES = new Set([
  'OANDA',
  'FX',
  'FX_IDC',
  'FOREXCOM',
  'FXCM',
  'PEPPERSTONE',
  'EIGHTCAP',
  'ICMARKETS',
  'SAXO',
  'CAPITALCOM',
  'TVC',
  'COMEX',
  'NYMEX',
  'CBOT',
  'CME',
  'CME_MINI',
  'ICEUS'
]);

const US_EQUITIES_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'CBOE']);

export type RolloverCalendar = 'ny17' | 'ny00' | 'utc';

export function resolveRolloverCalendar(symbol: string): RolloverCalendar {
  const s = String(symbol || '').trim().toUpperCase();
  const colon = s.indexOf(':');
  if (colon <= 0) return 'utc';
  const exchange = s.slice(0, colon);
  if (FX_METALS_FUTURES_EXCHANGES.has(exchange)) return 'ny17';
  if (US_EQUITIES_EXCHANGES.has(exchange)) return 'ny00';
  return 'utc';
}

export function getPeriodKey(timeSec: number, anchor: EffectiveAnchor, calendar: RolloverCalendar): number {
  if (calendar === 'utc') {
    if (anchor === DAILY) {
      return Math.floor(timeSec / 86400);
    }
    if (anchor === WEEKLY) {
      // 1970-01-01 was Thursday (+3 days from Monday) -> increments every Monday 00:00 UTC
      return Math.floor((timeSec + 3 * 86400) / 604800);
    }
    const d = new Date(timeSec * 1000);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  }

  const ny = getZonedParts(timeSec, 'America/New_York');
  const shiftHours = calendar === 'ny17' ? 7 : 0;
  // Adding +7 hours to NY local wall-clock time shifts 17:00 NY -> 00:00 of the next trading day (DST-safe)
  const shiftedMs = Date.UTC(ny.year, ny.month - 1, ny.day, ny.hour + shiftHours, ny.minute);
  if (anchor === DAILY) {
    return Math.floor(shiftedMs / 86400000);
  }
  if (anchor === WEEKLY) {
    const dayNum = Math.floor(shiftedMs / 86400000);
    return Math.floor((dayNum + 3) / 7);
  }
  const shiftedDate = new Date(shiftedMs);
  return shiftedDate.getUTCFullYear() * 12 + shiftedDate.getUTCMonth();
}

interface ActiveNakedRay {
  x1Index: number;
  x1Time: number;
  price: number;
}

function pushBreak(arr: IndicatorPlotPoint[], bar: OhlcvBar): void {
  if (arr.length > 0 && arr[arr.length - 1].price !== null) {
    arr.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: null });
  }
}

function computeInstitutionalVwap(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  ctx: IndicatorComputeContext
): IndicatorPrimitives {
  if (bars.length === 0) {
    return { boxes: [], bandFills: [], lines: [], plots: [], labels: [], markers: [], legendValues: [] };
  }

  const inputs = instance.inputs;
  const styles = instance.styles;

  const anchorMode = getSelect(inputs, 'anchorMode', AUTO);
  const showBand1 = getBool(inputs, 'showBand1', true);
  const showBand2 = getBool(inputs, 'showBand2', true);
  const band1Mult = getFloat(inputs, 'band1Mult', 1.0, 0.1, 5.0);
  const band2Mult = getFloat(inputs, 'band2Mult', 2.0, 0.1, 5.0);
  const showBandFill = getBool(inputs, 'showBandFill', true);

  const showNaked = getBool(inputs, 'showNaked', true);
  const maxNaked = getInt(inputs, 'maxNaked', 5, 1, 15);
  const showMitigated = getBool(inputs, 'showMitigated', true);
  const showNakedLbls = getBool(inputs, 'showNakedLbls', true);

  const showLondonVwap = getBool(inputs, 'showLondonVwap', false);
  const showNyVwap = getBool(inputs, 'showNyVwap', false);

  const vwapStyle = getStyle(styles, 'vwapColor', { hex: '#FAFAFA', opacity: 100 });
  const nakedStyle = getStyle(styles, 'nakedColor', { hex: '#D4D4D4', opacity: 75 });
  const band1Style = getStyle(styles, 'band1Color', { hex: '#A3A3A3', opacity: 55 });
  const band2Style = getStyle(styles, 'band2Color', { hex: '#737373', opacity: 45 });
  const bandFillStyle = getStyle(styles, 'bandFillColor', { hex: '#FAFAFA', opacity: 6 });
  const londonStyle = getStyle(styles, 'londonColor', { hex: '#D4D4D4', opacity: 75 });
  const nyStyle = getStyle(styles, 'nyColor', { hex: '#8A8A8A', opacity: 85 });

  const vwapRgba = toRgba(vwapStyle);
  const nakedRgba = toRgba(nakedStyle);
  const mitigatedNakedRgba = toRgba({
    hex: nakedStyle.hex,
    opacity: nakedStyle.opacity === 0 ? 0 : Math.min(nakedStyle.opacity, 28)
  });
  const band1Rgba = toRgba(band1Style);
  const band2Rgba = toRgba(band2Style);
  const bandFillRgba = toRgba(bandFillStyle);
  const londonRgba = toRgba(londonStyle);
  const nyRgba = toRgba(nyStyle);

  // Resolve effective anchor (Pine: anchorMode == 'Auto' ? (tfSec >= 14400 ? 'Weekly' : 'Daily') : anchorMode)
  const tfSec = parseIntervalSeconds(ctx.interval, bars);
  const effAnchor: EffectiveAnchor =
    anchorMode === AUTO
      ? tfSec >= 14400
        ? WEEKLY
        : DAILY
      : anchorMode === MONTHLY
        ? MONTHLY
        : anchorMode === WEEKLY
          ? WEEKLY
          : DAILY;

  const allowSessions = tfSec <= 3600;
  const computeLondon = allowSessions && showLondonVwap;
  const computeNy = allowSessions && showNyVwap;
  const calendar = resolveRolloverCalendar(ctx.symbol);

  // Primary VWAP accumulators
  let prevPeriodKey: number | null = null;
  let sumPV = 0;
  let sumV = 0;
  let sumP2V = 0;
  let curVwap = Number.NaN;
  let upper1 = Number.NaN;
  let lower1 = Number.NaN;

  // Segmented polylines & ±1σ band fills (cleanly broken on every reset -> zero vertical rollover lines)
  const vwapPts: IndicatorPlotPoint[] = [];
  const up1Pts: IndicatorPlotPoint[] = [];
  const dn1Pts: IndicatorPlotPoint[] = [];
  const up2Pts: IndicatorPlotPoint[] = [];
  const dn2Pts: IndicatorPlotPoint[] = [];
  const bandFills: IndicatorBandFillPrimitive[] = [];
  let currentBandFillPts: IndicatorBandFillPoint[] = [];

  // Naked prior VWAPs
  const activeRays: ActiveNakedRay[] = [];
  const mitigatedLines: IndicatorLinePrimitive[] = [];

  // 24h Anchored Session VWAPs (DST-safe, ≤1H)
  let lastLdnDay: number | null = null;
  let ldnSumPV = 0;
  let ldnSumV = 0;
  const ldnPts: IndicatorPlotPoint[] = [];

  let lastNyDay: number | null = null;
  let nySumPV = 0;
  let nySumV = 0;
  const nyPts: IndicatorPlotPoint[] = [];

  const flushBandFill = () => {
    if (showBand1 && showBandFill && currentBandFillPts.length >= 2) {
      bandFills.push({
        points: currentBandFillPts,
        fillColor: bandFillRgba
      });
    }
    currentBandFillPts = [];
  };

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const src = (bar.high + bar.low + bar.close) / 3;
    const vol = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;

    const periodKey = getPeriodKey(bar.time, effAnchor, calendar);
    const isReset = prevPeriodKey !== null && periodKey !== prevPeriodKey;
    prevPeriodKey = periodKey;

    const closingVwap = curVwap;

    if (isReset || i === 0) {
      if (isReset) {
        pushBreak(vwapPts, bar);
        if (showBand1) {
          pushBreak(up1Pts, bar);
          pushBreak(dn1Pts, bar);
        }
        if (showBand2) {
          pushBreak(up2Pts, bar);
          pushBreak(dn2Pts, bar);
        }
        flushBandFill();
      }
      sumPV = src * vol;
      sumV = vol;
      sumP2V = src * src * vol;
    } else {
      sumPV += src * vol;
      sumV += vol;
      sumP2V += src * src * vol;
    }

    curVwap = sumV > 0 ? sumPV / sumV : src;
    const variance = sumV > 0 ? Math.max(sumP2V / sumV - curVwap * curVwap, 0) : 0;
    const stdev = Math.sqrt(variance);

    upper1 = curVwap + band1Mult * stdev;
    lower1 = curVwap - band1Mult * stdev;
    const upper2 = curVwap + band2Mult * stdev;
    const lower2 = curVwap - band2Mult * stdev;

    vwapPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: curVwap });
    if (showBand1) {
      up1Pts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: upper1 });
      dn1Pts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: lower1 });
      if (showBandFill) {
        currentBandFillPts.push({
          xIndex: bar.tvBarIndex,
          xTime: bar.time,
          upperPrice: upper1,
          lowerPrice: lower1
        });
      }
    }
    if (showBand2) {
      up2Pts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: upper2 });
      dn2Pts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: lower2 });
    }

    // Naked (unmitigated) prior VWAP rays
    if (showNaked) {
      if (isReset && i > 0 && Number.isFinite(closingVwap)) {
        activeRays.push({
          x1Index: bar.tvBarIndex,
          x1Time: bar.time,
          price: closingVwap
        });
        if (activeRays.length > maxNaked) {
          activeRays.shift();
        }
      }

      for (let k = activeRays.length - 1; k >= 0; k--) {
        const ray = activeRays[k];
        const lvl = ray.price;
        const tagged = bar.low <= lvl && bar.high >= lvl;
        const tooOld = bar.tvBarIndex - ray.x1Index > 4500;

        if (tagged || tooOld) {
          if (showMitigated && tagged) {
            mitigatedLines.push({
              x1Index: ray.x1Index,
              x1Time: ray.x1Time,
              y1Price: lvl,
              x2Index: bar.tvBarIndex,
              x2Time: bar.time,
              y2Price: lvl,
              color: mitigatedNakedRgba,
              width: 1,
              style: 'dotted',
              extendRight: false
            });
          }
          activeRays.splice(k, 1);
        }
      }
    }

    // London Open VWAP (08:00 Europe/London, 24h continuous, ≤1H)
    if (computeLondon) {
      const ldn = getZonedParts(bar.time, 'Europe/London');
      const ldnDay = ldn.year * 10000 + ldn.month * 100 + ldn.day;
      const ldnMins = ldn.hour * 60 + ldn.minute;
      const londonStart = ldnMins >= 480 && (lastLdnDay === null || ldnDay !== lastLdnDay);
      if (londonStart) {
        if (lastLdnDay !== null) {
          pushBreak(ldnPts, bar);
        }
        lastLdnDay = ldnDay;
        ldnSumPV = src * vol;
        ldnSumV = vol;
        const ldnVwap = ldnSumV > 0 ? ldnSumPV / ldnSumV : src;
        ldnPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: ldnVwap });
      } else if (lastLdnDay !== null) {
        ldnSumPV += src * vol;
        ldnSumV += vol;
        const ldnVwap = ldnSumV > 0 ? ldnSumPV / ldnSumV : src;
        ldnPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: ldnVwap });
      }
    }

    // NY Open VWAP (08:00 America/New_York, 24h continuous, ≤1H)
    if (computeNy) {
      const ny = getZonedParts(bar.time, 'America/New_York');
      const nyDay = ny.year * 10000 + ny.month * 100 + ny.day;
      const nyMins = ny.hour * 60 + ny.minute;
      const nyStart = nyMins >= 480 && (lastNyDay === null || nyDay !== lastNyDay);
      if (nyStart) {
        if (lastNyDay !== null) {
          pushBreak(nyPts, bar);
        }
        lastNyDay = nyDay;
        nySumPV = src * vol;
        nySumV = vol;
        const nyVwap = nySumV > 0 ? nySumPV / nySumV : src;
        nyPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: nyVwap });
      } else if (lastNyDay !== null) {
        nySumPV += src * vol;
        nySumV += vol;
        const nyVwap = nySumV > 0 ? nySumPV / nySumV : src;
        nyPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: nyVwap });
      }
    }
  }

  flushBandFill();

  // Emit plots in clean paint order: ±2σ -> ±1σ -> Session VWAPs -> Primary VWAP on top
  const plots: IndicatorPlotPrimitive[] = [];
  if (showBand2) {
    if (up2Pts.length >= 2) {
      plots.push({ points: up2Pts, color: band2Rgba, width: 1, style: 'solid' });
    }
    if (dn2Pts.length >= 2) {
      plots.push({ points: dn2Pts, color: band2Rgba, width: 1, style: 'solid' });
    }
  }
  if (showBand1) {
    if (up1Pts.length >= 2) {
      plots.push({ points: up1Pts, color: band1Rgba, width: 1, style: 'solid' });
    }
    if (dn1Pts.length >= 2) {
      plots.push({ points: dn1Pts, color: band1Rgba, width: 1, style: 'solid' });
    }
  }
  if (computeLondon && ldnPts.length >= 2) {
    plots.push({ points: ldnPts, color: londonRgba, width: 1, style: 'solid' });
  }
  if (computeNy && nyPts.length >= 2) {
    plots.push({ points: nyPts, color: nyRgba, width: 1, style: 'solid' });
  }
  if (vwapPts.length >= 2) {
    plots.push({ points: vwapPts, color: vwapRgba, width: 2, style: 'solid' });
  }

  // Emit mitigated rays first, then active naked rays + right-edge labels
  const lines: IndicatorLinePrimitive[] = mitigatedLines.slice();
  const labels: IndicatorLabelPrimitive[] = [];
  const lastBar = bars[bars.length - 1];
  const decimals = inferPriceDecimals(bars, 0);

  if (showNaked && activeRays.length > 0) {
    const prefix = effAnchor === WEEKLY ? 'nW-VWAP ' : effAnchor === MONTHLY ? 'nM-VWAP ' : 'nVWAP ';
    for (let i = 0; i < activeRays.length; i++) {
      const ray = activeRays[i];
      lines.push({
        x1Index: ray.x1Index,
        x1Time: ray.x1Time,
        y1Price: ray.price,
        x2Index: lastBar.tvBarIndex + 5,
        y2Price: ray.price,
        color: nakedRgba,
        width: 1,
        style: 'dotted',
        extendRight: true
      });

      if (showNakedLbls) {
        labels.push({
          xIndex: ray.x1Index,
          xTime: ray.x1Time,
          yPrice: ray.price,
          text: `${prefix}${ray.price.toFixed(decimals)}`,
          color: nakedRgba,
          size: 'tiny',
          anchor: 'rightEdge',
          bgColor: null
        });
      }
    }
  }

  // On-chart legend values: active anchor (W / D / M), live VWAP, +1σ, -1σ
  const anchorBadge = effAnchor === WEEKLY ? 'W' : effAnchor === MONTHLY ? 'M' : 'D';
  const band1LegendColor = toRgba({
    hex: band1Style.hex,
    opacity: Math.max(75, band1Style.opacity)
  });
  const legendValues: IndicatorLegendValue[] = Number.isFinite(curVwap)
    ? [
        { value: anchorBadge, color: vwapRgba },
        { label: 'VWAP', value: curVwap.toFixed(decimals), color: vwapRgba },
        { label: '+1σ', value: upper1.toFixed(decimals), color: band1LegendColor },
        { label: '-1σ', value: lower1.toFixed(decimals), color: band1LegendColor }
      ]
    : [];

  return {
    boxes: [],
    bandFills,
    lines,
    plots,
    labels,
    markers: [],
    legendValues
  };
}

export const INSTITUTIONAL_VWAP_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'institutional-vwap',
  name: 'Institutional VWAP',
  shortName: 'Inst VWAP',
  description:
    'Auto-anchored Institutional VWAP (Weekly ≥4H / Daily <4H) with ±1σ/±2σ volume-weighted bands, shaded fair-value zone, unmitigated Naked Prior VWAP rays, and DST-safe 24h London & NY Open VWAPs.',
  category: 'Session',
  placement: 'overlay',
  warmupBars: 600,
  version: 1,
  params: PARAMS,
  formatTitle(instance) {
    const anchor = getSelect(instance.inputs, 'anchorMode', AUTO);
    return anchor === AUTO ? 'Inst VWAP' : `Inst VWAP (${anchor})`;
  },
  compute: computeInstitutionalVwap
};
