import { toRgba, type RgbaColor } from '../settings/chartSettings';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorBandFillPoint,
  IndicatorBandFillPrimitive,
  IndicatorComputeContext,
  IndicatorLegendValue,
  IndicatorMarkerPrimitive,
  IndicatorParamDef,
  IndicatorPlotPoint,
  IndicatorPlotPrimitive,
  IndicatorPrimitives,
  OhlcvBar
} from './types';

const PRIMARY_GROUP = 'Primary Channel';
const EXIT_GROUP = 'Trailing Exit Channel';
const REGIME_GROUP = 'Breakout Regime';
const COLORS_GROUP = 'Colors';

const EXIT_OFF = 'Off';
const EXIT_ACTIVE = 'Active Stop';
const EXIT_BOTH = 'Both Bands';

const BREAK_CLOSE = 'Close';
const BREAK_WICK = 'Wick';

const PARAMS: IndicatorParamDef[] = [
  // Primary Channel
  {
    key: 'entryLen',
    label: 'Entry Channel Length',
    type: 'int',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: 20,
    min: 2,
    max: 500,
    step: 1
  },
  {
    key: 'shiftOne',
    label: 'Shift Channel by 1 Bar (True Breakout View)',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showMidline',
    label: 'Show 50% Equilibrium Midline',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showFill',
    label: 'Shade Channel Range',
    type: 'bool',
    group: PRIMARY_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Trailing Exit Channel (clean 3-line default: Off)
  {
    key: 'exitMode',
    label: 'Exit Channel Mode',
    type: 'select',
    group: EXIT_GROUP,
    section: 'inputs',
    defaultValue: EXIT_OFF,
    options: [
      { value: EXIT_OFF, label: EXIT_OFF },
      { value: EXIT_ACTIVE, label: EXIT_ACTIVE },
      { value: EXIT_BOTH, label: EXIT_BOTH }
    ]
  },
  {
    key: 'exitLen',
    label: 'Exit / Trail Length',
    type: 'int',
    group: EXIT_GROUP,
    section: 'inputs',
    defaultValue: 10,
    min: 2,
    max: 250,
    step: 1
  },

  // Breakout Regime (off by default)
  {
    key: 'showFlips',
    label: 'Show Regime Breakout Markers',
    type: 'bool',
    group: REGIME_GROUP,
    section: 'inputs',
    defaultValue: false
  },
  {
    key: 'breakMode',
    label: 'Breakout Confirmation',
    type: 'select',
    group: REGIME_GROUP,
    section: 'inputs',
    defaultValue: BREAK_CLOSE,
    options: [
      { value: BREAK_CLOSE, label: BREAK_CLOSE },
      { value: BREAK_WICK, label: BREAK_WICK }
    ]
  },

  // Colors (Pine transparency -> opacity = 100 - transp)
  {
    key: 'upperColor',
    label: 'Upper Channel',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 100 }
  },
  {
    key: 'lowerColor',
    label: 'Lower Channel',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 100 }
  },
  {
    key: 'midColor',
    label: 'Midline (50%)',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#8A8A8A', opacity: 60 }
  },
  {
    key: 'exitColor',
    label: 'Exit / Trail',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 70 }
  },
  {
    key: 'fillColor',
    label: 'Channel Fill',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 5 }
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

/** O(N) monotonic deque rolling highest(high, length), returning NaN for i < length - 1 (exact Pine ta.highest parity) */
function computeRollingHighest(bars: OhlcvBar[], length: number): Float64Array {
  const n = bars.length;
  const out = new Float64Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i++) {
    const minIdx = i - length + 1;
    while (head < tail && dq[head] < minIdx) {
      head++;
    }
    const h = bars[i].high;
    while (head < tail && bars[dq[tail - 1]].high <= h) {
      tail--;
    }
    dq[tail++] = i;
    out[i] = i >= length - 1 ? bars[dq[head]].high : Number.NaN;
  }
  return out;
}

/** O(N) monotonic deque rolling lowest(low, length), returning NaN for i < length - 1 (exact Pine ta.lowest parity) */
function computeRollingLowest(bars: OhlcvBar[], length: number): Float64Array {
  const n = bars.length;
  const out = new Float64Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i++) {
    const minIdx = i - length + 1;
    while (head < tail && dq[head] < minIdx) {
      head++;
    }
    const l = bars[i].low;
    while (head < tail && bars[dq[tail - 1]].low >= l) {
      tail--;
    }
    dq[tail++] = i;
    out[i] = i >= length - 1 ? bars[dq[head]].low : Number.NaN;
  }
  return out;
}

function pushBreak(arr: IndicatorPlotPoint[], bar: OhlcvBar): void {
  if (arr.length > 0 && arr[arr.length - 1].price !== null) {
    arr.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: null });
  }
}

function computeInstitutionalDonchian(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  _ctx: IndicatorComputeContext
): IndicatorPrimitives {
  const n = bars.length;
  if (n === 0) {
    return { boxes: [], bandFills: [], lines: [], plots: [], labels: [], markers: [], legendValues: [] };
  }

  const inputs = instance.inputs;
  const styles = instance.styles;

  const entryLen = getInt(inputs, 'entryLen', 20, 2, 500);
  const shiftOne = getBool(inputs, 'shiftOne', true);
  const showMidline = getBool(inputs, 'showMidline', true);
  const showFill = getBool(inputs, 'showFill', true);

  const exitMode = getSelect(inputs, 'exitMode', EXIT_OFF);
  const exitLen = getInt(inputs, 'exitLen', 10, 2, 250);

  const showFlips = getBool(inputs, 'showFlips', false);
  const breakMode = getSelect(inputs, 'breakMode', BREAK_CLOSE);

  const upperStyle = getStyle(styles, 'upperColor', { hex: '#FAFAFA', opacity: 100 });
  const lowerStyle = getStyle(styles, 'lowerColor', { hex: '#A3A3A3', opacity: 100 });
  const midStyle = getStyle(styles, 'midColor', { hex: '#8A8A8A', opacity: 60 });
  const exitStyle = getStyle(styles, 'exitColor', { hex: '#D4D4D4', opacity: 70 });
  const fillStyle = getStyle(styles, 'fillColor', { hex: '#FAFAFA', opacity: 5 });

  const upperRgba = toRgba(upperStyle);
  const lowerRgba = toRgba(lowerStyle);
  const midRgba = toRgba(midStyle);
  const exitRgba = toRgba(exitStyle);
  const fillRgba = toRgba(fillStyle);

  const rawUpper = computeRollingHighest(bars, entryLen);
  const rawLower = computeRollingLowest(bars, entryLen);
  const needExit = exitMode === EXIT_ACTIVE || exitMode === EXIT_BOTH;
  const rawExitUp = needExit ? computeRollingHighest(bars, exitLen) : null;
  const rawExitDn = needExit ? computeRollingLowest(bars, exitLen) : null;

  const upperPts: IndicatorPlotPoint[] = [];
  const lowerPts: IndicatorPlotPoint[] = [];
  const midPts: IndicatorPlotPoint[] = [];
  const fillPts: IndicatorBandFillPoint[] = [];

  const activeTrailPts: IndicatorPlotPoint[] = [];
  const exitUpPts: IndicatorPlotPoint[] = [];
  const exitDnPts: IndicatorPlotPoint[] = [];
  const markers: IndicatorMarkerPrimitive[] = [];

  let bias = 0;
  let lastUpper = Number.NaN;
  let lastLower = Number.NaN;
  let lastMid = Number.NaN;
  let lastActiveTrail = Number.NaN;

  for (let i = 0; i < n; i++) {
    const bar = bars[i];
    const srcIdx = shiftOne ? i - 1 : i;

    const upper = srcIdx >= 0 ? rawUpper[srcIdx] : Number.NaN;
    const lower = srcIdx >= 0 ? rawLower[srcIdx] : Number.NaN;
    const mid = Number.isFinite(upper) && Number.isFinite(lower) ? (upper + lower) * 0.5 : Number.NaN;

    const exitUp = rawExitUp && srcIdx >= 0 ? rawExitUp[srcIdx] : Number.NaN;
    const exitDn = rawExitDn && srcIdx >= 0 ? rawExitDn[srcIdx] : Number.NaN;

    if (Number.isFinite(upper) && Number.isFinite(lower)) {
      upperPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: upper });
      lowerPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: lower });
      if (showMidline) {
        midPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: mid });
      }
      if (showFill) {
        fillPts.push({
          xIndex: bar.tvBarIndex,
          xTime: bar.time,
          upperPrice: upper,
          lowerPrice: lower
        });
      }
      lastUpper = upper;
      lastLower = lower;
      lastMid = mid;
    }

    // Stateful breakout regime: ALWAYS evaluated against prior completed channel rawUpper[i-1] / rawLower[i-1]
    const prevBias = bias;
    const prevRawUp = i > 0 ? rawUpper[i - 1] : Number.NaN;
    const prevRawDn = i > 0 ? rawLower[i - 1] : Number.NaN;

    const breakUp =
      Number.isFinite(prevRawUp) &&
      (breakMode === BREAK_CLOSE ? bar.close > prevRawUp : bar.high > prevRawUp);
    const breakDown =
      Number.isFinite(prevRawDn) &&
      (breakMode === BREAK_CLOSE ? bar.close < prevRawDn : bar.low < prevRawDn);

    let bullFlip = false;
    let bearFlip = false;

    if (breakUp && bias !== 1) {
      bias = 1;
      bullFlip = true;
    } else if (breakDown && bias !== -1) {
      bias = -1;
      bearFlip = true;
    }

    const biasChanged = bias !== prevBias;

    if (exitMode === EXIT_ACTIVE) {
      const activeTrail = bias === 1 ? exitDn : bias === -1 ? exitUp : Number.NaN;
      if (biasChanged) {
        pushBreak(activeTrailPts, bar);
      }
      if (Number.isFinite(activeTrail)) {
        activeTrailPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: activeTrail });
      } else {
        pushBreak(activeTrailPts, bar);
      }
      lastActiveTrail = activeTrail;
    } else if (exitMode === EXIT_BOTH) {
      if (Number.isFinite(exitUp)) {
        exitUpPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: exitUp });
      }
      if (Number.isFinite(exitDn)) {
        exitDnPts.push({ xIndex: bar.tvBarIndex, xTime: bar.time, price: exitDn });
      }
    }

    if (showFlips) {
      if (bullFlip) {
        markers.push({
          xIndex: bar.tvBarIndex,
          xTime: bar.time,
          yPrice: bar.low,
          offsetPx: 8,
          shape: 'triangleUp',
          color: upperRgba,
          size: 3.5
        });
      } else if (bearFlip) {
        markers.push({
          xIndex: bar.tvBarIndex,
          xTime: bar.time,
          yPrice: bar.high,
          offsetPx: -8,
          shape: 'triangleDown',
          color: lowerRgba,
          size: 3.5
        });
      }
    }
  }

  const bandFills: IndicatorBandFillPrimitive[] =
    showFill && fillPts.length >= 2
      ? [{ points: fillPts, fillColor: fillRgba }]
      : [];

  const plots: IndicatorPlotPrimitive[] = [];
  if (showMidline && midPts.length >= 2) {
    plots.push({ points: midPts, color: midRgba, width: 1, style: 'solid' });
  }
  if (exitMode === EXIT_ACTIVE && activeTrailPts.length >= 2) {
    plots.push({ points: activeTrailPts, color: exitRgba, width: 1, style: 'solid', stepped: true });
  } else if (exitMode === EXIT_BOTH) {
    if (exitUpPts.length >= 2) {
      plots.push({ points: exitUpPts, color: exitRgba, width: 1, style: 'solid', stepped: true });
    }
    if (exitDnPts.length >= 2) {
      plots.push({ points: exitDnPts, color: exitRgba, width: 1, style: 'solid', stepped: true });
    }
  }
  if (lowerPts.length >= 2) {
    plots.push({ points: lowerPts, color: lowerRgba, width: 1, style: 'solid' });
  }
  if (upperPts.length >= 2) {
    plots.push({ points: upperPts, color: upperRgba, width: 1, style: 'solid' });
  }

  const decimals = inferPriceDecimals(bars);
  const midLegendColor = toRgba({ hex: midStyle.hex, opacity: Math.max(75, midStyle.opacity) });
  const exitLegendColor = toRgba({ hex: exitStyle.hex, opacity: Math.max(80, exitStyle.opacity) });

  const legendValues: IndicatorLegendValue[] = [];
  if (Number.isFinite(lastUpper)) {
    legendValues.push({ label: 'Upper', value: lastUpper.toFixed(decimals), color: upperRgba });
  }
  if (showMidline && Number.isFinite(lastMid)) {
    legendValues.push({ label: 'Mid', value: lastMid.toFixed(decimals), color: midLegendColor });
  }
  if (Number.isFinite(lastLower)) {
    legendValues.push({ label: 'Lower', value: lastLower.toFixed(decimals), color: lowerRgba });
  }
  if (exitMode === EXIT_ACTIVE && Number.isFinite(lastActiveTrail)) {
    legendValues.push({ label: 'Trail', value: lastActiveTrail.toFixed(decimals), color: exitLegendColor });
  }

  return {
    boxes: [],
    bandFills,
    lines: [],
    plots,
    labels: [],
    markers,
    legendValues
  };
}

export const INSTITUTIONAL_DONCHIAN_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'institutional-donchian',
  name: 'Institutional Donchian Channel',
  shortName: 'Inst Donchian',
  description:
    'Shifted N-bar Donchian breakout channel with 50% equilibrium midline, subtle range shading, optional stepped Active Stop / Both Bands trailing exit channel, and stateful Close/Wick regime breakout markers.',
  category: 'Trend & MA',
  placement: 'overlay',
  warmupBars: 550,
  getWarmupBars(instance) {
    const entryLen = getInt(instance.inputs, 'entryLen', 20, 2, 500);
    const exitLen = getInt(instance.inputs, 'exitLen', 10, 2, 250);
    return Math.min(650, Math.max(550, Math.max(entryLen, exitLen) + 80));
  },
  version: 1,
  params: PARAMS,
  formatTitle(instance) {
    const entryLen = getInt(instance.inputs, 'entryLen', 20, 2, 500);
    const exitMode = getSelect(instance.inputs, 'exitMode', EXIT_OFF);
    if (exitMode !== EXIT_OFF) {
      const exitLen = getInt(instance.inputs, 'exitLen', 10, 2, 250);
      return `Inst Donchian (${entryLen}, ${exitLen})`;
    }
    return `Inst Donchian (${entryLen})`;
  },
  compute: computeInstitutionalDonchian
};
