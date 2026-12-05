import { toRgba, type RgbaColor } from '../settings/chartSettings';
import {
  getPeriodKey,
  getZonedParts,
  parseIntervalSeconds,
  resolveRolloverCalendar
} from './institutionalVwap';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorComputeContext,
  IndicatorLabelPrimitive,
  IndicatorLegendValue,
  IndicatorLinePrimitive,
  IndicatorParamDef,
  IndicatorPrimitives,
  LineStrokeStyle,
  OhlcvBar
} from './types';

const SESSIONS_GROUP = 'Session Highs & Lows';
const LEVELS_GROUP = 'Key Liquidity Levels';
const DISPLAY_GROUP = 'Display';
const COLORS_GROUP = 'Colors';

const PARAMS: IndicatorParamDef[] = [
  // Session Highs & Lows
  {
    key: 'showAsia',
    label: 'Asia High / Low (09:00–16:00 Tokyo · ≤1H)',
    type: 'bool',
    group: SESSIONS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showLondon',
    label: 'London High / Low (08:00–16:30 LDN · ≤1H)',
    type: 'bool',
    group: SESSIONS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showNy',
    label: 'NY High / Low (08:00–17:00 NY · ≤1H)',
    type: 'bool',
    group: SESSIONS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showSweptRays',
    label: 'Keep Swept Session Rays (Dimmed)',
    type: 'bool',
    group: SESSIONS_GROUP,
    section: 'inputs',
    defaultValue: false
  },
  {
    key: 'maxSessRays',
    label: 'Max Active Unswept Session Rays',
    type: 'int',
    group: SESSIONS_GROUP,
    section: 'inputs',
    defaultValue: 6,
    min: 2,
    max: 20,
    step: 1
  },

  // Key Liquidity Levels
  {
    key: 'showPdhPdl',
    label: 'Show PDH / PDL (Previous Day High/Low)',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showDayOpen',
    label: 'Show Daily Open (DO · ≤1H)',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showPwhPwl',
    label: 'Show PWH / PWL (Previous Week High/Low)',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showWeekOpen',
    label: 'Show Weekly Open (WO)',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Display
  {
    key: 'labelOffset',
    label: 'Right Label Offset (bars)',
    type: 'int',
    group: DISPLAY_GROUP,
    section: 'inputs',
    defaultValue: 4,
    min: 1,
    max: 25,
    step: 1
  },

  // Colors (Pine transparency -> opacity = 100 - transp)
  {
    key: 'pwColor',
    label: 'PWH / PWL',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 100 }
  },
  {
    key: 'pdColor',
    label: 'PDH / PDL',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 100 }
  },
  {
    key: 'openColor',
    label: 'Daily / Weekly Open',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#8A8A8A', opacity: 70 }
  },
  {
    key: 'asiaColor',
    label: 'Asia H/L',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 75 }
  },
  {
    key: 'londonColor',
    label: 'London H/L',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 65 }
  },
  {
    key: 'nyColor',
    label: 'NY H/L',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 65 }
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

function getStyle(styles: Record<string, RgbaColor>, key: string, fallback: RgbaColor): RgbaColor {
  const c = styles[key];
  if (c && typeof c.hex === 'string' && typeof c.opacity === 'number') {
    return c;
  }
  return fallback;
}

function dimStyle(c: RgbaColor, targetOpacity: number): string {
  return toRgba({
    hex: c.hex,
    opacity: c.opacity === 0 ? 0 : Math.min(c.opacity, targetOpacity)
  });
}

function inferPriceDecimals(bars: OhlcvBar[]): number {
  const sample = bars[bars.length - 1]?.close ?? 1;
  let maxDecimals = sample >= 1000 ? 2 : sample >= 10 ? 3 : sample >= 1 ? 4 : 5;
  const end = bars.length;
  const from = Math.max(0, end - 50);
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

interface ActiveSessionRay {
  x1Index: number;
  x1Time: number;
  price: number;
  isHigh: boolean;
  tag: string;
  style: RgbaColor;
  rgba: string;
}

interface SessionTracker {
  inPrev: boolean;
  prevDay: number;
  hi: number;
  hiIdx: number;
  hiTime: number;
  lo: number;
  loIdx: number;
  loTime: number;
}

function createTracker(): SessionTracker {
  return {
    inPrev: false,
    prevDay: -1,
    hi: Number.NaN,
    hiIdx: Number.NaN,
    hiTime: 0,
    lo: Number.NaN,
    loIdx: Number.NaN,
    loTime: 0
  };
}

function computeSessionsAndLevels(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  ctx: IndicatorComputeContext
): IndicatorPrimitives {
  const n = bars.length;
  if (n === 0) {
    return { boxes: [], lines: [], plots: [], labels: [], markers: [], legendValues: [] };
  }

  const inputs = instance.inputs;
  const styles = instance.styles;

  const showAsia = getBool(inputs, 'showAsia', true);
  const showLondon = getBool(inputs, 'showLondon', true);
  const showNy = getBool(inputs, 'showNy', true);
  const showSweptRays = getBool(inputs, 'showSweptRays', false);
  const maxSessRays = getInt(inputs, 'maxSessRays', 6, 2, 20);

  const showPdhPdl = getBool(inputs, 'showPdhPdl', true);
  const showDayOpen = getBool(inputs, 'showDayOpen', true);
  const showPwhPwl = getBool(inputs, 'showPwhPwl', true);
  const showWeekOpen = getBool(inputs, 'showWeekOpen', true);
  const labelOffset = getInt(inputs, 'labelOffset', 4, 1, 25);

  const pwStyle = getStyle(styles, 'pwColor', { hex: '#FAFAFA', opacity: 100 });
  const pdStyle = getStyle(styles, 'pdColor', { hex: '#D4D4D4', opacity: 100 });
  const openStyle = getStyle(styles, 'openColor', { hex: '#8A8A8A', opacity: 70 });
  const asiaStyle = getStyle(styles, 'asiaColor', { hex: '#FAFAFA', opacity: 75 });
  const londonStyle = getStyle(styles, 'londonColor', { hex: '#D4D4D4', opacity: 65 });
  const nyStyle = getStyle(styles, 'nyColor', { hex: '#A3A3A3', opacity: 65 });

  const pwRgba = toRgba(pwStyle);
  const pdRgba = toRgba(pdStyle);
  const openRgba = toRgba(openStyle);
  const asiaRgba = toRgba(asiaStyle);
  const londonRgba = toRgba(londonStyle);
  const nyRgba = toRgba(nyStyle);

  const tfSec = parseIntervalSeconds(ctx.interval, bars);
  const allowSessions = tfSec <= 3600;
  const calendar = resolveRolloverCalendar(ctx.symbol);

  // Daily key level state (exact wick anchors for PDH/PDL, body open for DO)
  let prevDayKey: number | null = null;
  let curDayHigh = bars[0].high;
  let curDayHighIdx = bars[0].tvBarIndex;
  let curDayHighTime = bars[0].time;
  let curDayLow = bars[0].low;
  let curDayLowIdx = bars[0].tvBarIndex;
  let curDayLowTime = bars[0].time;
  let dayOpen = bars[0].open;
  let dayStartIdx = bars[0].tvBarIndex;
  let dayStartTime = bars[0].time;

  let pdh = Number.NaN;
  let pdhIdx = Number.NaN;
  let pdhTime = 0;
  let pdl = Number.NaN;
  let pdlIdx = Number.NaN;
  let pdlTime = 0;
  let pdhSwept = false;
  let pdlSwept = false;

  // Weekly key level state (exact wick anchors for PWH/PWL, body open for WO)
  let prevWeekKey: number | null = null;
  let curWeekHigh = bars[0].high;
  let curWeekHighIdx = bars[0].tvBarIndex;
  let curWeekHighTime = bars[0].time;
  let curWeekLow = bars[0].low;
  let curWeekLowIdx = bars[0].tvBarIndex;
  let curWeekLowTime = bars[0].time;
  let weekOpen = bars[0].open;
  let weekStartIdx = bars[0].tvBarIndex;
  let weekStartTime = bars[0].time;

  let pwh = Number.NaN;
  let pwhIdx = Number.NaN;
  let pwhTime = 0;
  let pwl = Number.NaN;
  let pwlIdx = Number.NaN;
  let pwlTime = 0;
  let pwhSwept = false;
  let pwlSwept = false;

  // Unmitigated & swept session liquidity rays
  const activeRays: ActiveSessionRay[] = [];
  const sweptSessionLines: IndicatorLinePrimitive[] = [];

  const asiaTracker = createTracker();
  const londonTracker = createTracker();
  const nyTracker = createTracker();

  const addSessionRay = (
    curBarIdx: number,
    x1Idx: number,
    x1Time: number,
    price: number,
    isHigh: boolean,
    tag: string,
    style: RgbaColor,
    rgba: string
  ) => {
    if (!allowSessions || !Number.isFinite(x1Idx) || !Number.isFinite(price) || curBarIdx - x1Idx >= 4500) {
      return;
    }
    activeRays.push({ x1Index: x1Idx, x1Time, price, isHigh, tag, style, rgba });
    if (activeRays.length > maxSessRays) {
      activeRays.shift();
    }
  };

  const stepSession = (
    tracker: SessionTracker,
    bar: OhlcvBar,
    enabled: boolean,
    tz: string,
    startMins: number,
    endMins: number,
    hiTag: string,
    loTag: string,
    style: RgbaColor,
    rgba: string
  ) => {
    if (!allowSessions || !enabled) return;
    const z = getZonedParts(bar.time, tz);
    const dayId = z.year * 10000 + z.month * 100 + z.day;
    const mins = z.hour * 60 + z.minute;
    const inSess = mins >= startMins && mins < endMins;

    if (inSess && (!tracker.inPrev || dayId !== tracker.prevDay)) {
      // If a holiday/weekend jumped straight from an active session into the next day's session, flush previous rays first
      if (tracker.inPrev && dayId !== tracker.prevDay) {
        addSessionRay(bar.tvBarIndex, tracker.hiIdx, tracker.hiTime, tracker.hi, true, hiTag, style, rgba);
        addSessionRay(bar.tvBarIndex, tracker.loIdx, tracker.loTime, tracker.lo, false, loTag, style, rgba);
      }
      tracker.hi = bar.high;
      tracker.hiIdx = bar.tvBarIndex;
      tracker.hiTime = bar.time;
      tracker.lo = bar.low;
      tracker.loIdx = bar.tvBarIndex;
      tracker.loTime = bar.time;
      tracker.prevDay = dayId;
    } else if (inSess) {
      if (bar.high > tracker.hi) {
        tracker.hi = bar.high;
        tracker.hiIdx = bar.tvBarIndex;
        tracker.hiTime = bar.time;
      }
      if (bar.low < tracker.lo) {
        tracker.lo = bar.low;
        tracker.loIdx = bar.tvBarIndex;
        tracker.loTime = bar.time;
      }
    } else if (tracker.inPrev && !inSess) {
      addSessionRay(bar.tvBarIndex, tracker.hiIdx, tracker.hiTime, tracker.hi, true, hiTag, style, rgba);
      addSessionRay(bar.tvBarIndex, tracker.loIdx, tracker.loTime, tracker.lo, false, loTag, style, rgba);
    }
    tracker.inPrev = inSess;
  };

  for (let i = 0; i < n; i++) {
    const bar = bars[i];

    // Daily rollover
    const dayKey = getPeriodKey(bar.time, 'Daily', calendar);
    const isNewDay = prevDayKey !== null && dayKey !== prevDayKey;
    prevDayKey = dayKey;

    if (isNewDay && i > 0) {
      pdh = curDayHigh;
      pdhIdx = curDayHighIdx;
      pdhTime = curDayHighTime;
      pdl = curDayLow;
      pdlIdx = curDayLowIdx;
      pdlTime = curDayLowTime;
      pdhSwept = false;
      pdlSwept = false;

      curDayHigh = bar.high;
      curDayHighIdx = bar.tvBarIndex;
      curDayHighTime = bar.time;
      curDayLow = bar.low;
      curDayLowIdx = bar.tvBarIndex;
      curDayLowTime = bar.time;
      dayOpen = bar.open;
      dayStartIdx = bar.tvBarIndex;
      dayStartTime = bar.time;
    } else if (i > 0) {
      if (bar.high > curDayHigh) {
        curDayHigh = bar.high;
        curDayHighIdx = bar.tvBarIndex;
        curDayHighTime = bar.time;
      }
      if (bar.low < curDayLow) {
        curDayLow = bar.low;
        curDayLowIdx = bar.tvBarIndex;
        curDayLowTime = bar.time;
      }
    }

    if (Number.isFinite(pdh) && bar.high >= pdh) pdhSwept = true;
    if (Number.isFinite(pdl) && bar.low <= pdl) pdlSwept = true;

    // Weekly rollover
    const weekKey = getPeriodKey(bar.time, 'Weekly', calendar);
    const isNewWeek = prevWeekKey !== null && weekKey !== prevWeekKey;
    prevWeekKey = weekKey;

    if (isNewWeek && i > 0) {
      pwh = curWeekHigh;
      pwhIdx = curWeekHighIdx;
      pwhTime = curWeekHighTime;
      pwl = curWeekLow;
      pwlIdx = curWeekLowIdx;
      pwlTime = curWeekLowTime;
      pwhSwept = false;
      pwlSwept = false;

      curWeekHigh = bar.high;
      curWeekHighIdx = bar.tvBarIndex;
      curWeekHighTime = bar.time;
      curWeekLow = bar.low;
      curWeekLowIdx = bar.tvBarIndex;
      curWeekLowTime = bar.time;
      weekOpen = bar.open;
      weekStartIdx = bar.tvBarIndex;
      weekStartTime = bar.time;
    } else if (i > 0) {
      if (bar.high > curWeekHigh) {
        curWeekHigh = bar.high;
        curWeekHighIdx = bar.tvBarIndex;
        curWeekHighTime = bar.time;
      }
      if (bar.low < curWeekLow) {
        curWeekLow = bar.low;
        curWeekLowIdx = bar.tvBarIndex;
        curWeekLowTime = bar.time;
      }
    }

    if (Number.isFinite(pwh) && bar.high >= pwh) pwhSwept = true;
    if (Number.isFinite(pwl) && bar.low <= pwl) pwlSwept = true;

    // DST-safe Session High/Low tracking (≤1H only)
    if (allowSessions) {
      // Asia: 09:00–16:00 Asia/Tokyo
      stepSession(asiaTracker, bar, showAsia, 'Asia/Tokyo', 540, 960, 'Asia H', 'Asia L', asiaStyle, asiaRgba);
      // London: 08:00–16:30 Europe/London
      stepSession(londonTracker, bar, showLondon, 'Europe/London', 480, 990, 'LDN H', 'LDN L', londonStyle, londonRgba);
      // New York: 08:00–17:00 America/New_York
      stepSession(nyTracker, bar, showNy, 'America/New_York', 480, 1020, 'NY H', 'NY L', nyStyle, nyRgba);

      // Update & sweep-check active session rays
      for (let k = activeRays.length - 1; k >= 0; k--) {
        const ray = activeRays[k];
        const swept = ray.isHigh ? bar.high >= ray.price : bar.low <= ray.price;
        const stale = bar.tvBarIndex - ray.x1Index > 4500;
        if (swept || stale) {
          if (showSweptRays && swept) {
            sweptSessionLines.push({
              x1Index: ray.x1Index,
              x1Time: ray.x1Time,
              y1Price: ray.price,
              x2Index: bar.tvBarIndex,
              x2Time: bar.time,
              y2Price: ray.price,
              color: dimStyle(ray.style, 22),
              width: 1,
              style: 'dotted',
              extendRight: false
            });
          }
          activeRays.splice(k, 1);
        }
      }
    }
  }

  const lastBar = bars[n - 1];
  const decimals = inferPriceDecimals(bars);
  const mergeTolerance = Math.pow(10, -decimals) * 2.0001;

  const lines: IndicatorLinePrimitive[] = sweptSessionLines.slice();
  const labels: IndicatorLabelPrimitive[] = [];

  const pushKeyLevel = (
    x1Idx: number,
    x1Time: number,
    lvl: number,
    txt: string,
    style: RgbaColor,
    lineStyle: LineStrokeStyle,
    swept: boolean
  ) => {
    if (!Number.isFinite(lvl) || !Number.isFinite(x1Idx)) return;
    const cEff = swept ? dimStyle(style, 32) : toRgba(style);
    const lblTxt = swept ? `${txt} (x)` : txt;
    lines.push({
      x1Index: x1Idx,
      x1Time,
      y1Price: lvl,
      x2Index: lastBar.tvBarIndex + labelOffset,
      y2Price: lvl,
      color: cEff,
      width: 1,
      style: lineStyle,
      extendRight: false
    });
    labels.push({
      xIndex: lastBar.tvBarIndex + labelOffset,
      yPrice: lvl,
      text: lblTxt,
      color: cEff,
      size: 'tiny',
      anchor: 'right',
      bgColor: null,
      clampRight: true,
      avoidOverlapGroup: 'sessions-levels-right'
    });
  };

  if (showPwhPwl) {
    pushKeyLevel(pwhIdx, pwhTime, pwh, 'PWH', pwStyle, 'solid', pwhSwept);
    pushKeyLevel(pwlIdx, pwlTime, pwl, 'PWL', pwStyle, 'solid', pwlSwept);
  }
  if (showWeekOpen) {
    pushKeyLevel(weekStartIdx, weekStartTime, weekOpen, 'WO', openStyle, 'dotted', false);
  }
  if (showPdhPdl) {
    pushKeyLevel(pdhIdx, pdhTime, pdh, 'PDH', pdStyle, 'dashed', pdhSwept);
    pushKeyLevel(pdlIdx, pdlTime, pdl, 'PDL', pdStyle, 'dashed', pdlSwept);
  }
  if (showDayOpen && allowSessions) {
    pushKeyLevel(dayStartIdx, dayStartTime, dayOpen, 'DO', openStyle, 'dotted', false);
  }

  // Emit active unswept session rays & merge identical-price session labels ('LDN L / NY L')
  if (allowSessions && activeRays.length > 0) {
    const mergedLvls: number[] = [];
    const mergedTags: string[] = [];
    const mergedCols: string[] = [];

    for (let i = 0; i < activeRays.length; i++) {
      const ray = activeRays[i];
      lines.push({
        x1Index: ray.x1Index,
        x1Time: ray.x1Time,
        y1Price: ray.price,
        x2Index: lastBar.tvBarIndex + labelOffset,
        y2Price: ray.price,
        color: ray.rgba,
        width: 1,
        style: 'dotted',
        extendRight: false
      });

      let foundIdx = -1;
      for (let j = 0; j < mergedLvls.length; j++) {
        if (Math.abs(mergedLvls[j] - ray.price) <= mergeTolerance) {
          foundIdx = j;
          break;
        }
      }
      if (foundIdx >= 0) {
        if (!mergedTags[foundIdx].includes(ray.tag)) {
          mergedTags[foundIdx] = `${mergedTags[foundIdx]} / ${ray.tag}`;
        }
      } else {
        mergedLvls.push(ray.price);
        mergedTags.push(ray.tag);
        mergedCols.push(ray.rgba);
      }
    }

    for (let j = 0; j < mergedLvls.length; j++) {
      labels.push({
        xIndex: lastBar.tvBarIndex + labelOffset,
        yPrice: mergedLvls[j],
        text: mergedTags[j],
        color: mergedCols[j],
        size: 'tiny',
        anchor: 'right',
        bgColor: null,
        clampRight: true,
        avoidOverlapGroup: 'sessions-levels-right'
      });
    }
  }

  // On-chart legend values: active PDH, PDL, PWH, PWL prices
  const legendValues: IndicatorLegendValue[] = [];
  if (showPdhPdl) {
    if (Number.isFinite(pdh)) {
      legendValues.push({ label: 'PDH', value: pdh.toFixed(decimals), color: pdhSwept ? dimStyle(pdStyle, 55) : pdRgba });
    }
    if (Number.isFinite(pdl)) {
      legendValues.push({ label: 'PDL', value: pdl.toFixed(decimals), color: pdlSwept ? dimStyle(pdStyle, 55) : pdRgba });
    }
  }
  if (showPwhPwl) {
    if (Number.isFinite(pwh)) {
      legendValues.push({ label: 'PWH', value: pwh.toFixed(decimals), color: pwhSwept ? dimStyle(pwStyle, 55) : pwRgba });
    }
    if (Number.isFinite(pwl)) {
      legendValues.push({ label: 'PWL', value: pwl.toFixed(decimals), color: pwlSwept ? dimStyle(pwStyle, 55) : pwRgba });
    }
  }

  return {
    boxes: [],
    lines,
    plots: [],
    labels,
    markers: [],
    legendValues
  };
}

export const SESSIONS_AND_LEVELS_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'sessions-and-levels',
  name: 'Sessions & Key Levels',
  shortName: 'Sessions & Levels',
  description:
    'Pure-line key liquidity levels (PWH/PWL, WO, PDH/PDL, DO) and DST-safe Asia, London & NY session High/Low rays with exact wick anchoring, sweep detection, and automatic >1H timeframe hygiene.',
  category: 'Session',
  placement: 'overlay',
  warmupBars: 600,
  version: 1,
  params: PARAMS,
  formatTitle() {
    return 'Sessions & Levels';
  },
  compute: computeSessionsAndLevels
};
