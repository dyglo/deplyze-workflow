import { toRgba, type RgbaColor } from '../settings/chartSettings';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorComputeContext,
  IndicatorLabelPrimitive,
  IndicatorLinePrimitive,
  IndicatorParamDef,
  IndicatorPrimitives,
  IndicatorProfileBarPrimitive,
  IndicatorProfileBarSegment,
  OhlcvBar
} from './types';

const PROFILE_GROUP = 'Profile';
const LEVELS_GROUP = 'Levels';
const BAR_COLORS_GROUP = 'Bar Colors';

const LEFT = 'Left';
const RIGHT = 'Right';
const SINGLE = 'Single';
const UP_DOWN = 'Up/Down';

const PARAMS: IndicatorParamDef[] = [
  // Profile inputs
  {
    key: 'bbars',
    label: 'Number of Bars',
    type: 'int',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: 150,
    min: 1,
    max: 500,
    step: 1
  },
  {
    key: 'cnum',
    label: 'Row Size',
    type: 'int',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: 24,
    min: 5,
    max: 100,
    step: 1
  },
  {
    key: 'percent',
    label: 'Value Area Volume %',
    type: 'float',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: 70.0,
    min: 1,
    max: 100,
    step: 0.5
  },
  {
    key: 'placement',
    label: 'Placement',
    type: 'select',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: RIGHT,
    options: [
      { value: LEFT, label: LEFT },
      { value: RIGHT, label: RIGHT }
    ]
  },
  {
    key: 'widthPct',
    label: 'Profile Width %',
    type: 'int',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: 20,
    min: 5,
    max: 100,
    step: 1
  },
  {
    key: 'rightGap',
    label: 'Right Margin (bars)',
    type: 'int',
    group: PROFILE_GROUP,
    section: 'inputs',
    defaultValue: 4,
    min: 1,
    max: 100,
    step: 1
  },

  // Levels inputs
  {
    key: 'pocWidth',
    label: 'POC Width',
    type: 'int',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: 2,
    min: 1,
    max: 5,
    step: 1
  },
  {
    key: 'showPoc',
    label: 'Show POC Label',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    inlineGroup: 'poc_lbl',
    defaultValue: true
  },
  {
    key: 'labelOffset',
    label: 'Offset (bars)',
    type: 'int',
    group: LEVELS_GROUP,
    section: 'inputs',
    inlineGroup: 'poc_lbl',
    defaultValue: 2,
    min: 0,
    max: 50,
    step: 1
  },
  {
    key: 'showVaLines',
    label: 'Show VAH / VAL Lines',
    type: 'bool',
    group: LEVELS_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Bar Colors mode input
  {
    key: 'colorMode',
    label: 'Bar Color Mode',
    type: 'select',
    group: BAR_COLORS_GROUP,
    section: 'inputs',
    defaultValue: SINGLE,
    options: [
      { value: SINGLE, label: SINGLE },
      { value: UP_DOWN, label: UP_DOWN }
    ]
  },

  // Style — Levels colors (Pine color.new(hex, transp) -> opacity = 100 - transp)
  {
    key: 'pocColor',
    label: 'POC Line / Badge',
    type: 'color',
    group: LEVELS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 100 }
  },
  {
    key: 'pocTextColor',
    label: 'POC Text',
    type: 'color',
    group: LEVELS_GROUP,
    section: 'style',
    defaultValue: { hex: '#0A0A0A', opacity: 100 }
  },
  {
    key: 'vahColor',
    label: 'VAH Color',
    type: 'color',
    group: LEVELS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 55 }
  },
  {
    key: 'valColor',
    label: 'VAL Color',
    type: 'color',
    group: LEVELS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 55 }
  },

  // Style — Bar Colors
  {
    key: 'vaColor',
    label: 'Value Area (Single)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 40 }
  },
  {
    key: 'outVaColor',
    label: 'Outside VA (Single)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#737373', opacity: 20 }
  },
  {
    key: 'vupColor',
    label: 'VA Up (Split)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 45 }
  },
  {
    key: 'vdownColor',
    label: 'VA Down (Split)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 45 }
  },
  {
    key: 'upColor',
    label: 'Out Up (Split)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#FAFAFA', opacity: 18 }
  },
  {
    key: 'downColor',
    label: 'Out Down (Split)',
    type: 'color',
    group: BAR_COLORS_GROUP,
    section: 'style',
    defaultValue: { hex: '#A3A3A3', opacity: 18 }
  }
];

function getBool(inputs: Record<string, boolean | number | string>, key: string, fb: boolean): boolean {
  const v = inputs[key];
  return typeof v === 'boolean' ? v : fb;
}

function getStr(inputs: Record<string, boolean | number | string>, key: string, fb: string): string {
  const v = inputs[key];
  return typeof v === 'string' && v.trim() ? v : fb;
}

function getInt(
  inputs: Record<string, boolean | number | string>,
  key: string,
  fb: number,
  min: number,
  max: number
): number {
  const v = inputs[key];
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.min(max, Math.max(min, Math.round(v)));
  }
  return fb;
}

function getFloat(
  inputs: Record<string, boolean | number | string>,
  key: string,
  fb: number,
  min: number,
  max: number
): number {
  const v = inputs[key];
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.min(max, Math.max(min, v));
  }
  return fb;
}

function getStyleRgba(styles: Record<string, RgbaColor>, key: string, fallback: RgbaColor): RgbaColor {
  const c = styles[key];
  if (c && typeof c.hex === 'string' && typeof c.opacity === 'number') return c;
  return fallback;
}

/**
 * Exact Pine Script v5 `get_vol` overlap distribution helper.
 */
function getVol(
  y11: number,
  y12: number,
  y21: number,
  y22: number,
  height: number,
  vol: number
): number {
  if (!(height > 0) || !(vol > 0)) return 0;
  const hi1 = Math.max(y11, y12);
  const lo1 = Math.min(y11, y12);
  const hi2 = Math.max(y21, y22);
  const lo2 = Math.min(y21, y22);
  const overlap = Math.max(Math.min(hi1, hi2) - Math.max(lo1, lo2), 0);
  const res = (overlap * vol) / height;
  return Number.isFinite(res) ? res : 0;
}

/**
 * Infers instrument display precision from active bars (emulates Pine's `round_to_mintick`).
 */
function inferPriceDecimals(bars: OhlcvBar[], startIdx: number): number {
  let maxDec = 0;
  const sampleEnd = bars.length;
  const sampleStart = Math.max(startIdx, sampleEnd - 40);
  for (let i = sampleStart; i < sampleEnd; i++) {
    const prices = [bars[i].open, bars[i].high, bars[i].low, bars[i].close];
    for (let p = 0; p < prices.length; p++) {
      const val = prices[p];
      if (!Number.isFinite(val)) continue;
      const s = val.toFixed(6).replace(/0+$/, '');
      const dot = s.indexOf('.');
      const dec = dot >= 0 ? s.length - dot - 1 : 0;
      if (dec > maxDec) maxDec = dec;
    }
  }
  if (maxDec > 0) return Math.min(5, Math.max(2, maxDec));
  const ref = bars[bars.length - 1]?.close ?? 100;
  return ref < 20 ? 5 : ref < 500 ? 3 : 2;
}

function computeVolumeProfileFixedRange(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  _ctx: IndicatorComputeContext
): IndicatorPrimitives {
  const empty: IndicatorPrimitives = {
    boxes: [],
    profileBars: [],
    lines: [],
    plots: [],
    labels: [],
    markers: []
  };
  const n = bars.length;
  if (n < 1) return empty;

  const { inputs, styles } = instance;

  const bbars = getInt(inputs, 'bbars', 150, 1, 500);
  const cnum = getInt(inputs, 'cnum', 24, 5, 100);
  const percent = getFloat(inputs, 'percent', 70.0, 1, 100);
  const placement = getStr(inputs, 'placement', RIGHT);
  const widthPct = getInt(inputs, 'widthPct', 20, 5, 100);
  const rightGap = getInt(inputs, 'rightGap', 4, 1, 100);

  const pocWidth = getInt(inputs, 'pocWidth', 2, 1, 5);
  const showPoc = getBool(inputs, 'showPoc', true);
  const labelOffset = getInt(inputs, 'labelOffset', 2, 0, 50);
  const showVaLines = getBool(inputs, 'showVaLines', true);
  const colorMode = getStr(inputs, 'colorMode', SINGLE);

  const pocColor = toRgba(getStyleRgba(styles, 'pocColor', { hex: '#FAFAFA', opacity: 100 }));
  const pocTextColor = toRgba(getStyleRgba(styles, 'pocTextColor', { hex: '#0A0A0A', opacity: 100 }));
  const vahColor = toRgba(getStyleRgba(styles, 'vahColor', { hex: '#FAFAFA', opacity: 55 }));
  const valColor = toRgba(getStyleRgba(styles, 'valColor', { hex: '#A3A3A3', opacity: 55 }));

  const vaColor = toRgba(getStyleRgba(styles, 'vaColor', { hex: '#FAFAFA', opacity: 40 }));
  const outVaColor = toRgba(getStyleRgba(styles, 'outVaColor', { hex: '#737373', opacity: 20 }));
  const vupColor = toRgba(getStyleRgba(styles, 'vupColor', { hex: '#FAFAFA', opacity: 45 }));
  const vdownColor = toRgba(getStyleRgba(styles, 'vdownColor', { hex: '#A3A3A3', opacity: 45 }));
  const upColor = toRgba(getStyleRgba(styles, 'upColor', { hex: '#FAFAFA', opacity: 18 }));
  const downColor = toRgba(getStyleRgba(styles, 'downColor', { hex: '#A3A3A3', opacity: 18 }));

  const effBars = Math.min(bbars, n);
  const startIdx = n - effBars;
  const leftAnchorBar = bars[startIdx];
  const lastBar = bars[n - 1];

  let top = bars[startIdx].high;
  let bot = bars[startIdx].low;
  for (let i = startIdx + 1; i < n; i++) {
    if (bars[i].high > top) top = bars[i].high;
    if (bars[i].low < bot) bot = bars[i].low;
  }

  const priceRange = top - bot;
  if (!(priceRange > 0) || !Number.isFinite(priceRange)) return empty;

  const step = priceRange / cnum;
  const levels = new Float64Array(cnum + 1);
  for (let x = 0; x <= cnum; x++) {
    levels[x] = bot + step * x;
  }

  // volumes[0..cnum-1] = up volume, volumes[cnum..2*cnum-1] = down volume
  const volumes = new Float64Array(cnum * 2);

  for (let i = startIdx; i < n; i++) {
    const bar = bars[i];
    const v = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;
    if (v <= 0) continue;

    const h = bar.high;
    const l = bar.low;
    const o = bar.open;
    const c = bar.close;
    const itsgreen = c >= o;

    const bodyTop = Math.max(c, o);
    const bodyBot = Math.min(c, o);
    const topwick = h - bodyTop;
    const bottomwick = bodyBot - l;
    const body = bodyTop - bodyBot;
    const denom = 2.0 * topwick + 2.0 * bottomwick + body;

    if (denom <= 0.0) {
      const bucket = Math.min(Math.max(Math.floor((c - bot) / step), 0), cnum - 1);
      const idx = itsgreen ? bucket : bucket + cnum;
      volumes[idx] += v;
    } else {
      const bodyvol = (body * v) / denom;
      const topwickvol = (2.0 * topwick * v) / denom;
      const bottomwickvol = (2.0 * bottomwick * v) / denom;

      for (let x = 0; x < cnum; x++) {
        const lvlLo = levels[x];
        const lvlHi = levels[x + 1];
        const bVol = getVol(lvlLo, lvlHi, bodyBot, bodyTop, body, bodyvol);
        const twVol = getVol(lvlLo, lvlHi, bodyTop, h, topwick, topwickvol) * 0.5;
        const bwVol = getVol(lvlLo, lvlHi, bodyBot, l, bottomwick, bottomwickvol) * 0.5;

        volumes[x] += (itsgreen ? bVol : 0.0) + twVol + bwVol;
        volumes[x + cnum] += (itsgreen ? 0.0 : bVol) + twVol + bwVol;
      }
    }
  }

  const totalvols = new Float64Array(cnum);
  let maxvol = 0;
  let sumvol = 0;
  let poc = 0;
  for (let x = 0; x < cnum; x++) {
    const t = volumes[x] + volumes[x + cnum];
    totalvols[x] = t;
    sumvol += t;
    if (t > maxvol) {
      maxvol = t;
      poc = x;
    }
  }

  if (!(maxvol > 0) || !(sumvol > 0)) return empty;

  // Exact 2-row Value Area expansion (u1 + u2 vs d1 + d2) across empty LVN gaps
  const totalmax = (sumvol * percent) / 100.0;
  let vaTotal = totalvols[poc];
  let up = poc;
  let down = poc;

  while (vaTotal < totalmax && (up < cnum - 1 || down > 0)) {
    const canUp = up < cnum - 1;
    const canDown = down > 0;
    const u1 = up + 1 < cnum ? totalvols[up + 1] : 0.0;
    const u2 = up + 2 < cnum ? totalvols[up + 2] : 0.0;
    const d1 = down - 1 >= 0 ? totalvols[down - 1] : 0.0;
    const d2 = down - 2 >= 0 ? totalvols[down - 2] : 0.0;

    if (canUp && (!canDown || u1 + u2 >= d1 + d2)) {
      if (up + 1 < cnum) {
        vaTotal += u1;
        up += 1;
      }
      if (vaTotal < totalmax && up + 1 < cnum) {
        vaTotal += u2;
        up += 1;
      }
    } else if (canDown) {
      if (down - 1 >= 0) {
        vaTotal += d1;
        down -= 1;
      }
      if (vaTotal < totalmax && down - 1 >= 0) {
        vaTotal += d2;
        down -= 1;
      }
    }
  }

  const maxWidthBars = Math.max(1, effBars * (widthPct / 100.0));
  const isLeft = placement === LEFT;
  const isSingle = colorMode === SINGLE;

  const profileBars: IndicatorProfileBarPrimitive[] = [];
  for (let x = 0; x < cnum; x++) {
    const rowTot = totalvols[x];
    if (!(rowTot > 0)) continue;

    const inVa = x >= down && x <= up;
    const segments: IndicatorProfileBarSegment[] = [];

    if (isSingle) {
      segments.push({
        ratio: rowTot / maxvol,
        color: inVa ? vaColor : outVaColor
      });
    } else {
      const upRatio = volumes[x] / maxvol;
      const downRatio = volumes[x + cnum] / maxvol;
      // Spine-outward ordering: Up sits next to the flat spine (left edge in Left mode, right edge in Right mode), Down extends outward
      if (upRatio > 0) {
        segments.push({ ratio: upRatio, color: inVa ? vupColor : upColor });
      }
      if (downRatio > 0) {
        segments.push({ ratio: downRatio, color: inVa ? vdownColor : downColor });
      }
    }

    if (segments.length === 0) continue;

    profileBars.push({
      topPrice: levels[x + 1],
      bottomPrice: levels[x],
      align: isLeft ? 'leftAnchor' : 'rightEdge',
      anchorIndex: isLeft ? leftAnchorBar.tvBarIndex : undefined,
      anchorTime: isLeft ? leftAnchorBar.time : undefined,
      maxWidthPct: widthPct,
      maxWidthBars,
      rightMarginBars: rightGap,
      segments
    });
  }

  const pocLevel = (levels[poc] + levels[poc + 1]) * 0.5;
  const vahLevel = levels[up + 1];
  const valLevel = levels[down];
  const decimals = inferPriceDecimals(bars, startIdx);

  const lines: IndicatorLinePrimitive[] = [];
  // Emit VAH & VAL first, then POC on top so POC is never obscured
  if (showVaLines) {
    lines.push({
      x1Index: leftAnchorBar.tvBarIndex,
      x1Time: leftAnchorBar.time,
      y1Price: vahLevel,
      x2Index: lastBar.tvBarIndex,
      x2Time: lastBar.time,
      y2Price: vahLevel,
      color: vahColor,
      width: 1,
      style: 'dashed',
      extendRight: true
    });
    lines.push({
      x1Index: leftAnchorBar.tvBarIndex,
      x1Time: leftAnchorBar.time,
      y1Price: valLevel,
      x2Index: lastBar.tvBarIndex,
      x2Time: lastBar.time,
      y2Price: valLevel,
      color: valColor,
      width: 1,
      style: 'dashed',
      extendRight: true
    });
  }

  lines.push({
    x1Index: leftAnchorBar.tvBarIndex,
    x1Time: leftAnchorBar.time,
    y1Price: pocLevel,
    x2Index: lastBar.tvBarIndex,
    x2Time: lastBar.time,
    y2Price: pocLevel,
    color: pocColor,
    width: pocWidth,
    style: 'solid',
    extendRight: true
  });

  const labels: IndicatorLabelPrimitive[] = [];
  if (showPoc) {
    labels.push({
      xIndex: lastBar.tvBarIndex + labelOffset,
      yPrice: pocLevel,
      text: `POC: ${pocLevel.toFixed(decimals)}`,
      color: pocTextColor,
      bgColor: pocColor,
      size: 'small',
      anchor: 'right'
    });
  }

  const legendValues: IndicatorPrimitives['legendValues'] = [
    { label: 'POC', value: pocLevel.toFixed(decimals), color: pocColor },
    { label: 'VAH', value: vahLevel.toFixed(decimals), color: vahColor },
    { label: 'VAL', value: valLevel.toFixed(decimals), color: valColor }
  ];

  return {
    boxes: [],
    profileBars,
    lines,
    plots: [],
    labels,
    markers: [],
    legendValues
  };
}

export const VOLUME_PROFILE_FIXED_RANGE_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'vp-fixed-range',
  name: 'Volume Profile / Fixed Range',
  shortName: 'VP Fixed Range',
  description:
    'Fixed-lookback Volume Profile histogram with Point of Control (POC), 2-row Value Area High/Low (VAH/VAL), Single or Up/Down split bars, and Left/Right placement.',
  category: 'Structure & Levels',
  placement: 'overlay',
  warmupBars: 200,
  getWarmupBars(instance) {
    const bbars = getInt(instance.inputs, 'bbars', 150, 1, 500);
    return Math.min(520, Math.max(170, bbars + 20));
  },
  version: 1,
  params: PARAMS,
  formatTitle(instance) {
    const bbars = getInt(instance.inputs, 'bbars', 150, 1, 500);
    const cnum = getInt(instance.inputs, 'cnum', 24, 5, 100);
    const pct = getFloat(instance.inputs, 'percent', 70.0, 1, 100);
    return `VP Fixed Range (${bbars}, ${cnum}, ${Math.round(pct)}%)`;
  },
  compute: computeVolumeProfileFixedRange
};
