import { toRgba, type RgbaColor } from '../settings/chartSettings';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorComputeContext,
  IndicatorLabelPrimitive,
  IndicatorLegendValue,
  IndicatorMarkerPrimitive,
  IndicatorParamDef,
  IndicatorPlotPoint,
  IndicatorPlotPrimitive,
  IndicatorPrimitives,
  LineStrokeStyle,
  OhlcvBar
} from './types';

const ANCHORS_GROUP = 'Anchors';
const DISPLAY_GROUP = 'Display';
const COLORS_GROUP = 'Colors';

const SRC_HLC3 = 'HLC3';
const SRC_CLOSE = 'Close';
const SRC_OHLC4 = 'OHLC4';

const PARAMS: IndicatorParamDef[] = [
  // Anchors
  {
    key: 'lookback',
    label: 'Lookback Bars (Match VP Range)',
    type: 'int',
    group: ANCHORS_GROUP,
    section: 'inputs',
    defaultValue: 150,
    min: 10,
    max: 500,
    step: 1
  },
  {
    key: 'srcMode',
    label: 'VWAP Price Source',
    type: 'select',
    group: ANCHORS_GROUP,
    section: 'inputs',
    defaultValue: SRC_HLC3,
    options: [
      { value: SRC_HLC3, label: SRC_HLC3 },
      { value: SRC_CLOSE, label: SRC_CLOSE },
      { value: SRC_OHLC4, label: SRC_OHLC4 }
    ]
  },
  {
    key: 'showHighAvwap',
    label: 'Swing High AVWAP (Sellers Cost Basis)',
    type: 'bool',
    group: ANCHORS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showLowAvwap',
    label: 'Swing Low AVWAP (Buyers Cost Basis)',
    type: 'bool',
    group: ANCHORS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showVolAvwap',
    label: 'High-Volume Spike AVWAP (Event / News)',
    type: 'bool',
    group: ANCHORS_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Display
  {
    key: 'showDots',
    label: 'Show Anchor Origin Dots',
    type: 'bool',
    group: DISPLAY_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showLabels',
    label: 'Show Right-Side Labels',
    type: 'bool',
    group: DISPLAY_GROUP,
    section: 'inputs',
    inlineGroup: 'lbl',
    defaultValue: true
  },
  {
    key: 'labelOffset',
    label: 'Offset (bars)',
    type: 'int',
    group: DISPLAY_GROUP,
    section: 'inputs',
    inlineGroup: 'lbl',
    defaultValue: 2,
    min: 0,
    max: 30,
    step: 1
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'int',
    group: DISPLAY_GROUP,
    section: 'inputs',
    defaultValue: 1,
    min: 1,
    max: 4,
    step: 1
  },

  // Colors (Pine transparency -> opacity = 100 - transp)
  {
    key: 'hiColor',
    label: 'Swing High AVWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 100 }
  },
  {
    key: 'loColor',
    label: 'Swing Low AVWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 100 }
  },
  {
    key: 'volColor',
    label: 'Vol Spike AVWAP',
    type: 'color',
    group: COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#D4D4D4', opacity: 75 }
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

function getSourcePrice(bar: OhlcvBar, srcMode: string): number {
  if (srcMode === SRC_CLOSE) return bar.close;
  if (srcMode === SRC_OHLC4) return (bar.open + bar.high + bar.low + bar.close) * 0.25;
  return (bar.high + bar.low + bar.close) / 3;
}

function buildAvwapCurve(
  bars: OhlcvBar[],
  anchorIdx: number,
  srcMode: string,
  color: string,
  style: LineStrokeStyle,
  width: number
): { plot: IndicatorPlotPrimitive | null; lastVal: number } {
  const pts: IndicatorPlotPoint[] = [];
  let sumPV = 0;
  let sumV = 0;
  let lastVal = Number.NaN;

  for (let i = anchorIdx; i < bars.length; i++) {
    const b = bars[i];
    const p = getSourcePrice(b, srcMode);
    if (!Number.isFinite(p)) continue;
    const v = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    sumPV += p * v;
    sumV += v;
    lastVal = sumV > 0 ? sumPV / sumV : p;
    pts.push({ xIndex: b.tvBarIndex, xTime: b.time, price: lastVal });
  }

  // Exact Pine 1-bar anchor handling when anchor is the latest candle
  if (pts.length === 1 && Number.isFinite(lastVal)) {
    const lastBar = bars[bars.length - 1];
    pts.push({ xIndex: lastBar.tvBarIndex + 1, price: lastVal });
  }

  const plot: IndicatorPlotPrimitive | null =
    pts.length >= 2
      ? {
          points: pts,
          color,
          width,
          style
        }
      : null;

  return { plot, lastVal };
}

function computeAutoAnchoredVwap(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  _ctx: IndicatorComputeContext
): IndicatorPrimitives {
  const n = bars.length;
  if (n === 0) {
    return { boxes: [], lines: [], plots: [], labels: [], markers: [], legendValues: [] };
  }

  const inputs = instance.inputs;
  const styles = instance.styles;

  const lookback = getInt(inputs, 'lookback', 150, 10, 500);
  const srcMode = getSelect(inputs, 'srcMode', SRC_HLC3);
  const showHighAvwap = getBool(inputs, 'showHighAvwap', true);
  const showLowAvwap = getBool(inputs, 'showLowAvwap', true);
  const showVolAvwap = getBool(inputs, 'showVolAvwap', true);

  const showDots = getBool(inputs, 'showDots', true);
  const showLabels = getBool(inputs, 'showLabels', true);
  const labelOffset = getInt(inputs, 'labelOffset', 2, 0, 30);
  const lineWidth = getInt(inputs, 'lineWidth', 1, 1, 4);

  const hiStyle = getStyle(styles, 'hiColor', { hex: '#FAFAFA', opacity: 100 });
  const loStyle = getStyle(styles, 'loColor', { hex: '#A3A3A3', opacity: 100 });
  const volStyle = getStyle(styles, 'volColor', { hex: '#D4D4D4', opacity: 75 });

  const hiRgba = toRgba(hiStyle);
  const loRgba = toRgba(loStyle);
  const volRgba = toRgba(volStyle);

  const effBars = Math.min(lookback, n);
  const startIdx = n - effBars;

  // Scan backward from latest bar to match Pine's exact tie-breaking (strict > / < prefers most recent candle)
  let maxHi = bars[n - 1].high;
  let hiIdx = n - 1;
  let minLo = bars[n - 1].low;
  let loIdx = n - 1;
  let maxVol = Number.isFinite(bars[n - 1].volume) && bars[n - 1].volume > 0 ? bars[n - 1].volume : 0;
  let volIdx = n - 1;

  for (let i = n - 1; i >= startIdx; i--) {
    const b = bars[i];
    const v = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    if (b.high > maxHi) {
      maxHi = b.high;
      hiIdx = i;
    }
    if (b.low < minLo) {
      minLo = b.low;
      loIdx = i;
    }
    if (v > maxVol) {
      maxVol = v;
      volIdx = i;
    }
  }

  const lastBar = bars[n - 1];
  const decimals = inferPriceDecimals(bars, startIdx);

  const plots: IndicatorPlotPrimitive[] = [];
  const markers: IndicatorMarkerPrimitive[] = [];
  const labels: IndicatorLabelPrimitive[] = [];
  const legendValues: IndicatorLegendValue[] = [];

  // Deduplicate Vol Spike AVWAP if identical to active High or Low anchor
  const dupVol = (showHighAvwap && volIdx === hiIdx) || (showLowAvwap && volIdx === loIdx);
  const volActive = showVolAvwap && maxVol > 0 && !dupVol;

  let valHi = Number.NaN;
  let valLo = Number.NaN;
  let valVol = Number.NaN;

  // Compute all active curves; emit Vol Spike (dotted) first, then Low (solid), then High (solid) on top
  let hiPlot: IndicatorPlotPrimitive | null = null;
  let loPlot: IndicatorPlotPrimitive | null = null;
  let volPlot: IndicatorPlotPrimitive | null = null;

  if (showHighAvwap) {
    const res = buildAvwapCurve(bars, hiIdx, srcMode, hiRgba, 'solid', lineWidth);
    hiPlot = res.plot;
    valHi = res.lastVal;
  }
  if (showLowAvwap) {
    const res = buildAvwapCurve(bars, loIdx, srcMode, loRgba, 'solid', lineWidth);
    loPlot = res.plot;
    valLo = res.lastVal;
  }
  if (volActive) {
    const res = buildAvwapCurve(bars, volIdx, srcMode, volRgba, 'dotted', lineWidth);
    volPlot = res.plot;
    valVol = res.lastVal;
  }

  if (volPlot) plots.push(volPlot);
  if (loPlot) plots.push(loPlot);
  if (hiPlot) plots.push(hiPlot);

  // Origin markers & right-side labels
  if (showHighAvwap) {
    if (showDots) {
      const hb = bars[hiIdx];
      markers.push({
        xIndex: hb.tvBarIndex,
        xTime: hb.time,
        yPrice: hb.high,
        offsetPx: -6,
        shape: 'circle',
        color: hiRgba,
        size: 2.8
      });
    }
    if (showLabels && Number.isFinite(valHi)) {
      labels.push({
        xIndex: lastBar.tvBarIndex + labelOffset,
        yPrice: valHi,
        text: `AVWAP H: ${valHi.toFixed(decimals)}`,
        color: hiRgba,
        size: 'tiny',
        anchor: 'right',
        bgColor: null,
        clampRight: true,
        avoidOverlapGroup: 'avwap-right'
      });
    }
    if (Number.isFinite(valHi)) {
      legendValues.push({ label: 'H', value: valHi.toFixed(decimals), color: hiRgba });
    }
  }

  if (showLowAvwap) {
    if (showDots) {
      const lb = bars[loIdx];
      markers.push({
        xIndex: lb.tvBarIndex,
        xTime: lb.time,
        yPrice: lb.low,
        offsetPx: 6,
        shape: 'circle',
        color: loRgba,
        size: 2.8
      });
    }
    if (showLabels && Number.isFinite(valLo)) {
      labels.push({
        xIndex: lastBar.tvBarIndex + labelOffset,
        yPrice: valLo,
        text: `AVWAP L: ${valLo.toFixed(decimals)}`,
        color: loRgba,
        size: 'tiny',
        anchor: 'right',
        bgColor: null,
        clampRight: true,
        avoidOverlapGroup: 'avwap-right'
      });
    }
    if (Number.isFinite(valLo)) {
      legendValues.push({ label: 'L', value: valLo.toFixed(decimals), color: loRgba });
    }
  }

  if (volActive) {
    if (showDots) {
      const vb = bars[volIdx];
      labels.push({
        xIndex: vb.tvBarIndex,
        xTime: vb.time,
        yPrice: vb.high,
        text: 'v',
        color: volRgba,
        size: 'tiny',
        anchor: 'above',
        bgColor: null
      });
    }
    if (showLabels && Number.isFinite(valVol)) {
      labels.push({
        xIndex: lastBar.tvBarIndex + labelOffset,
        yPrice: valVol,
        text: `AVWAP V: ${valVol.toFixed(decimals)}`,
        color: volRgba,
        size: 'tiny',
        anchor: 'right',
        bgColor: null,
        clampRight: true,
        avoidOverlapGroup: 'avwap-right'
      });
    }
    if (Number.isFinite(valVol)) {
      const volLegendColor = toRgba({ hex: volStyle.hex, opacity: Math.max(80, volStyle.opacity) });
      legendValues.push({ label: 'V', value: valVol.toFixed(decimals), color: volLegendColor });
    }
  }

  return {
    boxes: [],
    lines: [],
    plots,
    labels,
    markers,
    legendValues
  };
}

export const AUTO_ANCHORED_VWAP_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'auto-anchored-vwap',
  name: 'Auto-Anchored VWAP',
  shortName: 'Auto AVWAP',
  description:
    'Automatically anchors cumulative VWAP curves to the Swing High (sellers cost basis), Swing Low (buyers cost basis), and High-Volume Spike (event/news) over a configurable lookback range.',
  category: 'Session',
  placement: 'overlay',
  warmupBars: 200,
  getWarmupBars(instance) {
    const lookback = getInt(instance.inputs, 'lookback', 150, 10, 500);
    return Math.min(550, Math.max(170, lookback + 20));
  },
  version: 1,
  params: PARAMS,
  formatTitle(instance) {
    const lookback = getInt(instance.inputs, 'lookback', 150, 10, 500);
    const src = getSelect(instance.inputs, 'srcMode', SRC_HLC3);
    return src === SRC_HLC3 ? `Auto AVWAP (${lookback})` : `Auto AVWAP (${lookback}, ${src})`;
  },
  compute: computeAutoAnchoredVwap
};
