import { toRgba, type RgbaColor } from '../settings/chartSettings';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorBoxPrimitive,
  IndicatorCandleColorPrimitive,
  IndicatorComputeContext,
  IndicatorLabelPrimitive,
  IndicatorLinePrimitive,
  IndicatorParamDef,
  IndicatorPrimitives,
  LabelSizeToken,
  LineStrokeStyle,
  OhlcvBar
} from './types';

// Pine Script v5 constants
const BULLISH_LEG = 1;
const BEARISH_LEG = 0;

const BULLISH = +1;
const BEARISH = -1;

// Dark-mode neutral palette from Pine source
const GREEN_HEX = '#FAFAFA';
const RED_HEX = '#A3A3A3';
const GRAY_HEX = '#8A8A8A';
const MONO_BULLISH_HEX = '#B2B5BE';
const MONO_BEARISH_HEX = '#5D606B';

const HISTORICAL = 'Historical';
const PRESENT = 'Present';

const COLORED = 'Colored';
const MONOCHROME = 'Monochrome';

const ALL = 'All';
const BOS = 'BOS';
const CHOCH = 'CHoCH';

const ATR = 'Atr';
const RANGE = 'Cumulative Mean Range';

const CLOSE = 'Close';
const HIGHLOW = 'High/Low';

const SMART_GROUP = 'Smart Money Concepts';
const INTERNAL_GROUP = 'Real Time Internal Structure';
const SWING_GROUP = 'Real Time Swing Structure';
const BLOCKS_GROUP = 'Order Blocks';
const ZONES_GROUP = 'Premium & Discount Zones';

const PARAMS: IndicatorParamDef[] = [
  // Smart Money Concepts
  {
    key: 'mode',
    label: 'Mode',
    type: 'select',
    group: SMART_GROUP,
    section: 'inputs',
    defaultValue: HISTORICAL,
    tooltip: 'Allows to display historical Structure or only the recent ones',
    options: [
      { value: HISTORICAL, label: HISTORICAL },
      { value: PRESENT, label: PRESENT }
    ]
  },
  {
    key: 'style',
    label: 'Style',
    type: 'select',
    group: SMART_GROUP,
    section: 'inputs',
    defaultValue: COLORED,
    tooltip: 'Indicator color theme',
    options: [
      { value: COLORED, label: COLORED },
      { value: MONOCHROME, label: MONOCHROME }
    ]
  },
  {
    key: 'showTrend',
    label: 'Color Candles',
    type: 'bool',
    group: SMART_GROUP,
    section: 'inputs',
    defaultValue: false,
    tooltip: 'Display additional candles with a color reflecting the current trend detected by structure'
  },

  // Real Time Internal Structure
  {
    key: 'showInternals',
    label: 'Show Internal Structure',
    type: 'bool',
    group: INTERNAL_GROUP,
    section: 'inputs',
    defaultValue: true,
    tooltip: 'Display internal market structure'
  },
  {
    key: 'showInternalBull',
    label: 'Bullish Structure',
    type: 'select',
    group: INTERNAL_GROUP,
    section: 'inputs',
    defaultValue: ALL,
    options: [
      { value: ALL, label: ALL },
      { value: BOS, label: BOS },
      { value: CHOCH, label: CHOCH }
    ]
  },
  {
    key: 'showInternalBear',
    label: 'Bearish Structure',
    type: 'select',
    group: INTERNAL_GROUP,
    section: 'inputs',
    defaultValue: ALL,
    options: [
      { value: ALL, label: ALL },
      { value: BOS, label: BOS },
      { value: CHOCH, label: CHOCH }
    ]
  },
  {
    key: 'internalFilterConfluence',
    label: 'Confluence Filter',
    type: 'bool',
    group: INTERNAL_GROUP,
    section: 'inputs',
    defaultValue: false,
    tooltip: 'Filter non significant internal structure breakouts'
  },
  {
    key: 'internalStructureSize',
    label: 'Internal Label Size',
    type: 'select',
    group: INTERNAL_GROUP,
    section: 'inputs',
    defaultValue: 'tiny',
    options: [
      { value: 'tiny', label: 'Tiny' },
      { value: 'small', label: 'Small' },
      { value: 'normal', label: 'Normal' }
    ]
  },

  // Real Time Swing Structure
  {
    key: 'showStructure',
    label: 'Show Swing Structure',
    type: 'bool',
    group: SWING_GROUP,
    section: 'inputs',
    defaultValue: true,
    tooltip: 'Display swing market Structure'
  },
  {
    key: 'showSwingBull',
    label: 'Bullish Structure',
    type: 'select',
    group: SWING_GROUP,
    section: 'inputs',
    defaultValue: ALL,
    options: [
      { value: ALL, label: ALL },
      { value: BOS, label: BOS },
      { value: CHOCH, label: CHOCH }
    ]
  },
  {
    key: 'showSwingBear',
    label: 'Bearish Structure',
    type: 'select',
    group: SWING_GROUP,
    section: 'inputs',
    defaultValue: ALL,
    options: [
      { value: ALL, label: ALL },
      { value: BOS, label: BOS },
      { value: CHOCH, label: CHOCH }
    ]
  },
  {
    key: 'swingStructureSize',
    label: 'Swing Label Size',
    type: 'select',
    group: SWING_GROUP,
    section: 'inputs',
    defaultValue: 'small',
    options: [
      { value: 'tiny', label: 'Tiny' },
      { value: 'small', label: 'Small' },
      { value: 'normal', label: 'Normal' }
    ]
  },
  {
    key: 'showSwings',
    label: 'Show Swings Points',
    type: 'bool',
    group: SWING_GROUP,
    section: 'inputs',
    inlineGroup: 'swings',
    defaultValue: false,
    tooltip: 'Display swing point as labels on the chart'
  },
  {
    key: 'swingsLength',
    label: 'Swings Length',
    type: 'int',
    group: SWING_GROUP,
    section: 'inputs',
    inlineGroup: 'swings',
    defaultValue: 50,
    min: 10,
    max: 500,
    step: 1
  },
  {
    key: 'showHighLowSwings',
    label: 'Show Strong/Weak High/Low',
    type: 'bool',
    group: SWING_GROUP,
    section: 'inputs',
    defaultValue: true,
    tooltip: 'Highlight most recent strong and weak high/low points on the chart'
  },

  // Order Blocks
  {
    key: 'showInternalOrderBlocks',
    label: 'Internal Order Blocks',
    type: 'bool',
    group: BLOCKS_GROUP,
    section: 'inputs',
    inlineGroup: 'iob',
    defaultValue: true,
    tooltip: 'Display internal order blocks on the chart'
  },
  {
    key: 'internalOrderBlocksSize',
    label: 'Max Internal OBs',
    type: 'int',
    group: BLOCKS_GROUP,
    section: 'inputs',
    inlineGroup: 'iob',
    defaultValue: 5,
    min: 1,
    max: 20,
    step: 1
  },
  {
    key: 'showSwingOrderBlocks',
    label: 'Swing Order Blocks',
    type: 'bool',
    group: BLOCKS_GROUP,
    section: 'inputs',
    inlineGroup: 'ob',
    defaultValue: false,
    tooltip: 'Display swing order blocks on the chart'
  },
  {
    key: 'swingOrderBlocksSize',
    label: 'Max Swing OBs',
    type: 'int',
    group: BLOCKS_GROUP,
    section: 'inputs',
    inlineGroup: 'ob',
    defaultValue: 5,
    min: 1,
    max: 20,
    step: 1
  },
  {
    key: 'orderBlockFilter',
    label: 'Order Block Filter',
    type: 'select',
    group: BLOCKS_GROUP,
    section: 'inputs',
    defaultValue: ATR,
    tooltip: 'Method used to filter out volatile order blocks',
    options: [
      { value: ATR, label: ATR },
      { value: RANGE, label: RANGE }
    ]
  },
  {
    key: 'orderBlockMitigation',
    label: 'Order Block Mitigation',
    type: 'select',
    group: BLOCKS_GROUP,
    section: 'inputs',
    defaultValue: HIGHLOW,
    tooltip: 'Select what values to use for order block mitigation',
    options: [
      { value: CLOSE, label: CLOSE },
      { value: HIGHLOW, label: HIGHLOW }
    ]
  },
  {
    key: 'showBullishOrderBlocks',
    label: 'Show Bullish Order Blocks',
    type: 'bool',
    group: BLOCKS_GROUP,
    section: 'inputs',
    defaultValue: true
  },
  {
    key: 'showBearishOrderBlocks',
    label: 'Show Bearish Order Blocks',
    type: 'bool',
    group: BLOCKS_GROUP,
    section: 'inputs',
    defaultValue: true
  },

  // Premium & Discount Zones
  {
    key: 'showPremiumDiscountZones',
    label: 'Premium/Discount Zones',
    type: 'bool',
    group: ZONES_GROUP,
    section: 'inputs',
    defaultValue: false,
    tooltip: 'Display premium, discount, and equilibrium zones on chart'
  },

  // Style / Colors (matching exact Pine dark-mode neutral defaults)
  {
    key: 'internalBullColor',
    label: 'Internal Bullish Structure',
    type: 'color',
    group: INTERNAL_GROUP,
    section: 'style',
    defaultValue: { hex: GREEN_HEX, opacity: 100 }
  },
  {
    key: 'internalBearColor',
    label: 'Internal Bearish Structure',
    type: 'color',
    group: INTERNAL_GROUP,
    section: 'style',
    defaultValue: { hex: RED_HEX, opacity: 100 }
  },
  {
    key: 'swingBullColor',
    label: 'Swing Bullish Structure',
    type: 'color',
    group: SWING_GROUP,
    section: 'style',
    defaultValue: { hex: GREEN_HEX, opacity: 100 }
  },
  {
    key: 'swingBearColor',
    label: 'Swing Bearish Structure',
    type: 'color',
    group: SWING_GROUP,
    section: 'style',
    defaultValue: { hex: RED_HEX, opacity: 100 }
  },
  {
    key: 'internalBullishObColor',
    label: 'Internal Bullish OB Fill',
    type: 'color',
    group: BLOCKS_GROUP,
    section: 'style',
    defaultValue: { hex: GREEN_HEX, opacity: 20 }
  },
  {
    key: 'internalBearishObColor',
    label: 'Internal Bearish OB Fill',
    type: 'color',
    group: BLOCKS_GROUP,
    section: 'style',
    defaultValue: { hex: RED_HEX, opacity: 30 }
  },
  {
    key: 'swingBullishObColor',
    label: 'Swing Bullish OB Fill',
    type: 'color',
    group: BLOCKS_GROUP,
    section: 'style',
    defaultValue: { hex: GREEN_HEX, opacity: 20 }
  },
  {
    key: 'swingBearishObColor',
    label: 'Swing Bearish OB Fill',
    type: 'color',
    group: BLOCKS_GROUP,
    section: 'style',
    defaultValue: { hex: RED_HEX, opacity: 30 }
  },
  {
    key: 'premiumZoneColor',
    label: 'Premium Zone',
    type: 'color',
    group: ZONES_GROUP,
    section: 'style',
    defaultValue: { hex: RED_HEX, opacity: 100 }
  },
  {
    key: 'equilibriumZoneColor',
    label: 'Equilibrium Zone',
    type: 'color',
    group: ZONES_GROUP,
    section: 'style',
    defaultValue: { hex: GRAY_HEX, opacity: 100 }
  },
  {
    key: 'discountZoneColor',
    label: 'Discount Zone',
    type: 'color',
    group: ZONES_GROUP,
    section: 'style',
    defaultValue: { hex: GREEN_HEX, opacity: 100 }
  }
];

interface PivotState {
  currentLevel: number;
  lastLevel: number;
  crossed: boolean;
  barTime: number;
  barIndex: number;
  tvBarIndex: number;
}

interface TrailingExtremes {
  top: number;
  bottom: number;
  barTime: number;
  barIndex: number;
  tvBarIndex: number;
  lastTopTime: number;
  lastTopTvIndex: number;
  lastBottomTime: number;
  lastBottomTvIndex: number;
}

interface OrderBlockItem {
  barHigh: number;
  barLow: number;
  barTime: number;
  tvBarIndex: number;
  bias: number;
}

interface StructureRecord {
  line: IndicatorLinePrimitive;
  label: IndicatorLabelPrimitive;
}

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

function getStyleRgba(styles: Record<string, RgbaColor>, key: string, fallback: RgbaColor): RgbaColor {
  const c = styles[key];
  if (c && typeof c.hex === 'string' && typeof c.opacity === 'number') return c;
  return fallback;
}

function withOpacity(c: RgbaColor, opacityPct: number): string {
  return toRgba({ hex: c.hex, opacity: opacityPct });
}

function toSizeToken(raw: string): LabelSizeToken {
  if (raw === 'tiny' || raw === 'small' || raw === 'normal') return raw;
  return 'small';
}

/**
 * Computes exact Pine Script v5 `ta.atr(period)` (Wilder RMA of `ta.tr(true)`).
 */
function computePineAtr(bars: OhlcvBar[], period: number): Float64Array {
  const n = bars.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  if (n === 0 || period <= 0) return out;

  const tr = new Float64Array(n);
  tr[0] = bars[0].high - bars[0].low;
  for (let i = 1; i < n; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  if (n < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += tr[i];
  }
  let rma = sum / period;
  out[period - 1] = rma;

  const alpha = 1 / period;
  for (let i = period; i < n; i++) {
    rma = alpha * tr[i] + (1 - alpha) * rma;
    out[i] = rma;
  }
  return out;
}

/**
 * Exact Pine Script v5 `ta.cum(ta.tr) / bar_index` volatility measure.
 */
function computePineCumMeanRange(bars: OhlcvBar[]): Float64Array {
  const n = bars.length;
  const out = new Float64Array(n);
  out.fill(NaN);
  let cum = 0;
  for (let i = 0; i < n; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const tr =
      i === 0 ? h - l : Math.max(h - l, Math.abs(h - bars[i - 1].close), Math.abs(l - bars[i - 1].close));
    cum += tr;
    if (i > 0) {
      out[i] = cum / i;
    }
  }
  return out;
}

function createEmptyPivot(): PivotState {
  return {
    currentLevel: NaN,
    lastLevel: NaN,
    crossed: false,
    barTime: 0,
    barIndex: 0,
    tvBarIndex: 0
  };
}

function computeSmcStructureOb(
  bars: OhlcvBar[],
  instance: AppliedIndicatorInstance,
  _ctx: IndicatorComputeContext
): IndicatorPrimitives {
  const empty: IndicatorPrimitives = {
    boxes: [],
    lines: [],
    plots: [],
    labels: [],
    markers: []
  };
  const n = bars.length;
  if (n < 6) return empty;

  const { inputs, styles } = instance;

  // Read inputs matching exact Pine defaults
  const modeInput = getStr(inputs, 'mode', HISTORICAL);
  const styleInput = getStr(inputs, 'style', COLORED);
  const showTrendInput = getBool(inputs, 'showTrend', false);

  const showInternalsInput = getBool(inputs, 'showInternals', true);
  const showInternalBullInput = getStr(inputs, 'showInternalBull', ALL);
  const showInternalBearInput = getStr(inputs, 'showInternalBear', ALL);
  const internalFilterConfluenceInput = getBool(inputs, 'internalFilterConfluence', false);
  const internalStructureSize = toSizeToken(getStr(inputs, 'internalStructureSize', 'tiny'));

  const showStructureInput = getBool(inputs, 'showStructure', true);
  const showSwingBullInput = getStr(inputs, 'showSwingBull', ALL);
  const showSwingBearInput = getStr(inputs, 'showSwingBear', ALL);
  const swingStructureSize = toSizeToken(getStr(inputs, 'swingStructureSize', 'small'));
  const showSwingsInput = getBool(inputs, 'showSwings', false);
  const swingsLengthInput = getInt(inputs, 'swingsLength', 50, 10, 500);
  const showHighLowSwingsInput = getBool(inputs, 'showHighLowSwings', true);

  const showInternalOrderBlocksInput = getBool(inputs, 'showInternalOrderBlocks', true);
  const internalOrderBlocksSizeInput = getInt(inputs, 'internalOrderBlocksSize', 5, 1, 20);
  const showSwingOrderBlocksInput = getBool(inputs, 'showSwingOrderBlocks', false);
  const swingOrderBlocksSizeInput = getInt(inputs, 'swingOrderBlocksSize', 5, 1, 20);
  const orderBlockFilterInput = getStr(inputs, 'orderBlockFilter', ATR);
  const orderBlockMitigationInput = getStr(inputs, 'orderBlockMitigation', HIGHLOW);
  const showBullishOrderBlocksInput = getBool(inputs, 'showBullishOrderBlocks', true);
  const showBearishOrderBlocksInput = getBool(inputs, 'showBearishOrderBlocks', true);

  const showPremiumDiscountZonesInput = getBool(inputs, 'showPremiumDiscountZones', false);

  // Resolve colors (honoring Colored vs Monochrome mode)
  const isMono = styleInput === MONOCHROME;
  const monoBullRgba: RgbaColor = { hex: MONO_BULLISH_HEX, opacity: 100 };
  const monoBearRgba: RgbaColor = { hex: MONO_BEARISH_HEX, opacity: 100 };

  const internalBullRgba = isMono
    ? monoBullRgba
    : getStyleRgba(styles, 'internalBullColor', { hex: GREEN_HEX, opacity: 100 });
  const internalBearRgba = isMono
    ? monoBearRgba
    : getStyleRgba(styles, 'internalBearColor', { hex: RED_HEX, opacity: 100 });
  const swingBullRgba = isMono
    ? monoBullRgba
    : getStyleRgba(styles, 'swingBullColor', { hex: GREEN_HEX, opacity: 100 });
  const swingBearRgba = isMono
    ? monoBearRgba
    : getStyleRgba(styles, 'swingBearColor', { hex: RED_HEX, opacity: 100 });

  const internalBullColor = toRgba(internalBullRgba);
  const internalBearColor = toRgba(internalBearRgba);
  const swingBullColor = toRgba(swingBullRgba);
  const swingBearColor = toRgba(swingBearRgba);

  const internalBullishObRgba = isMono
    ? { hex: MONO_BULLISH_HEX, opacity: 20 }
    : getStyleRgba(styles, 'internalBullishObColor', { hex: GREEN_HEX, opacity: 20 });
  const internalBearishObRgba = isMono
    ? { hex: MONO_BEARISH_HEX, opacity: 20 }
    : getStyleRgba(styles, 'internalBearishObColor', { hex: RED_HEX, opacity: 30 });
  const swingBullishObRgba = isMono
    ? { hex: MONO_BULLISH_HEX, opacity: 20 }
    : getStyleRgba(styles, 'swingBullishObColor', { hex: GREEN_HEX, opacity: 20 });
  const swingBearishObRgba = isMono
    ? { hex: MONO_BEARISH_HEX, opacity: 20 }
    : getStyleRgba(styles, 'swingBearishObColor', { hex: RED_HEX, opacity: 30 });

  const premiumZoneRgba = isMono
    ? monoBearRgba
    : getStyleRgba(styles, 'premiumZoneColor', { hex: RED_HEX, opacity: 100 });
  const equilibriumZoneRgba = getStyleRgba(styles, 'equilibriumZoneColor', {
    hex: GRAY_HEX,
    opacity: 100
  });
  const discountZoneRgba = isMono
    ? monoBullRgba
    : getStyleRgba(styles, 'discountZoneColor', { hex: GREEN_HEX, opacity: 100 });

  // Precompute volatility measure & parsed highs/lows
  const volatilitySeries =
    orderBlockFilterInput === ATR ? computePineAtr(bars, 200) : computePineCumMeanRange(bars);

  const parsedHighs = new Float64Array(n);
  const parsedLows = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const vm = volatilitySeries[i];
    const highVol = Number.isFinite(vm) && b.high - b.low >= 2 * vm;
    parsedHighs[i] = highVol ? b.low : b.high;
    parsedLows[i] = highVol ? b.high : b.low;
  }

  // Mutable Pine state variables
  const swingHigh = createEmptyPivot();
  const swingLow = createEmptyPivot();
  const internalHigh = createEmptyPivot();
  const internalLow = createEmptyPivot();

  let swingTrendBias = 0;
  let internalTrendBias = 0;

  const trailing: TrailingExtremes = {
    top: NaN,
    bottom: NaN,
    barTime: 0,
    barIndex: 0,
    tvBarIndex: 0,
    lastTopTime: 0,
    lastTopTvIndex: 0,
    lastBottomTime: 0,
    lastBottomTvIndex: 0
  };

  const swingOrderBlocks: OrderBlockItem[] = [];
  const internalOrderBlocks: OrderBlockItem[] = [];

  // Two independent leg() state machines (one for swing, one for internal=5)
  let swingLeg = 0;
  let prevSwingLeg = 0;
  let internalLeg = 0;
  let prevInternalLeg = 0;

  // Output accumulators (respecting HISTORICAL vs PRESENT per call-site var semantics)
  const structureHistory: StructureRecord[] = [];
  const presentStructures: Record<string, StructureRecord | null> = {
    intBull: null,
    intBear: null,
    swBull: null,
    swBear: null
  };

  const swingLabelsHistory: IndicatorLabelPrimitive[] = [];
  let presentSwingLowLabel: IndicatorLabelPrimitive | null = null;
  let presentSwingHighLabel: IndicatorLabelPrimitive | null = null;

  const candleColors: IndicatorCandleColorPrimitive[] | undefined = showTrendInput ? [] : undefined;

  function stepLeg(i: number, size: number, currentLegVal: number): number {
    if (i < size) return currentLegVal;
    const pivotIdx = i - size;
    const refHigh = bars[pivotIdx].high;
    const refLow = bars[pivotIdx].low;

    let highestAfter = -Infinity;
    let lowestAfter = Infinity;
    for (let j = i - size + 1; j <= i; j++) {
      if (bars[j].high > highestAfter) highestAfter = bars[j].high;
      if (bars[j].low < lowestAfter) lowestAfter = bars[j].low;
    }

    if (refHigh > highestAfter) {
      return BEARISH_LEG;
    }
    if (refLow < lowestAfter) {
      return BULLISH_LEG;
    }
    return currentLegVal;
  }

  function recordStructure(
    slotKey: 'intBull' | 'intBear' | 'swBull' | 'swBear',
    pivot: PivotState,
    currentBarIndex: number,
    currentTvBarIndex: number,
    tag: string,
    color: string,
    lineStyle: LineStrokeStyle,
    anchor: 'above' | 'below',
    labelSize: LabelSizeToken
  ) {
    const midArrIndex = Math.max(0, Math.min(n - 1, Math.round(0.5 * (pivot.barIndex + currentBarIndex))));
    const midBar = bars[midArrIndex];
    const currentBar = bars[currentBarIndex];
    const rec: StructureRecord = {
      line: {
        x1Index: pivot.tvBarIndex,
        x1Time: pivot.barTime,
        y1Price: pivot.currentLevel,
        x2Index: currentTvBarIndex,
        x2Time: currentBar.time,
        y2Price: pivot.currentLevel,
        color,
        width: 1,
        style: lineStyle
      },
      label: {
        xIndex: midBar ? midBar.tvBarIndex : Math.round(0.5 * (pivot.tvBarIndex + currentTvBarIndex)),
        xTime: midBar ? midBar.time : undefined,
        yPrice: pivot.currentLevel,
        text: tag,
        color,
        size: labelSize,
        anchor
      }
    };
    if (modeInput === PRESENT) {
      presentStructures[slotKey] = rec;
    } else {
      structureHistory.push(rec);
    }
  }

  function storeOrderBlock(pivot: PivotState, currentBarIndex: number, internal: boolean, bias: number) {
    const enabledForTier =
      (!internal && showSwingOrderBlocksInput) || (internal && showInternalOrderBlocksInput);
    const enabledForSide =
      (bias === BULLISH && showBullishOrderBlocksInput) ||
      (bias === BEARISH && showBearishOrderBlocksInput);
    if (!enabledForTier || !enabledForSide) return;

    const startIdx = pivot.barIndex;
    if (startIdx < 0 || startIdx >= currentBarIndex) return;

    let parsedIndex = startIdx;
    if (bias === BEARISH) {
      let maxVal = -Infinity;
      for (let k = startIdx; k < currentBarIndex; k++) {
        if (parsedHighs[k] > maxVal) {
          maxVal = parsedHighs[k];
          parsedIndex = k;
        }
      }
    } else {
      let minVal = Infinity;
      for (let k = startIdx; k < currentBarIndex; k++) {
        if (parsedLows[k] < minVal) {
          minVal = parsedLows[k];
          parsedIndex = k;
        }
      }
    }

    const ob: OrderBlockItem = {
      barHigh: parsedHighs[parsedIndex],
      barLow: parsedLows[parsedIndex],
      barTime: bars[parsedIndex].time,
      tvBarIndex: bars[parsedIndex].tvBarIndex,
      bias
    };
    const list = internal ? internalOrderBlocks : swingOrderBlocks;
    if (list.length >= 100) {
      list.pop();
    }
    list.unshift(ob);
  }

  function deleteMitigatedOrderBlocks(bar: OhlcvBar, internal: boolean) {
    const list = internal ? internalOrderBlocks : swingOrderBlocks;
    if (list.length === 0) return;

    const bearSrc = orderBlockMitigationInput === CLOSE ? bar.close : bar.high;
    const bullSrc = orderBlockMitigationInput === CLOSE ? bar.close : bar.low;

    for (let idx = list.length - 1; idx >= 0; idx--) {
      const ob = list[idx];
      if (ob.bias === BEARISH && bearSrc > ob.barHigh) {
        list.splice(idx, 1);
      } else if (ob.bias === BULLISH && bullSrc < ob.barLow) {
        list.splice(idx, 1);
      }
    }
  }

  function processStructure(i: number, internal: boolean) {
    const bar = bars[i];
    const prevClose = i > 0 ? bars[i - 1].close : NaN;

    let bullishBar = true;
    let bearishBar = true;
    if (internalFilterConfluenceInput) {
      const upperWick = bar.high - Math.max(bar.close, bar.open);
      const pineRightTerm = Math.min(bar.close, bar.open - bar.low);
      bullishBar = upperWick > pineRightTerm;
      bearishBar = upperWick < pineRightTerm;
    }

    const lineStyle: LineStrokeStyle = internal ? 'dashed' : 'solid';
    const labelSize: LabelSizeToken = internal ? internalStructureSize : swingStructureSize;

    // Bullish break (crossover close > high pivot)
    const highPivot = internal ? internalHigh : swingHigh;
    const extraBull = internal
      ? internalHigh.currentLevel !== swingHigh.currentLevel && bullishBar
      : true;
    const bullColor = internal ? internalBullColor : swingBullColor;

    if (
      i > 0 &&
      Number.isFinite(highPivot.currentLevel) &&
      !highPivot.crossed &&
      bar.close > highPivot.currentLevel &&
      prevClose <= highPivot.currentLevel &&
      extraBull
    ) {
      const prevBias = internal ? internalTrendBias : swingTrendBias;
      const tag = prevBias === BEARISH ? CHOCH : BOS;

      highPivot.crossed = true;
      if (internal) internalTrendBias = BULLISH;
      else swingTrendBias = BULLISH;

      const displayCondition = internal
        ? showInternalsInput &&
          (showInternalBullInput === ALL ||
            (showInternalBullInput === BOS && tag !== CHOCH) ||
            (showInternalBullInput === CHOCH && tag === CHOCH))
        : showStructureInput &&
          (showSwingBullInput === ALL ||
            (showSwingBullInput === BOS && tag !== CHOCH) ||
            (showSwingBullInput === CHOCH && tag === CHOCH));

      if (displayCondition) {
        recordStructure(
          internal ? 'intBull' : 'swBull',
          highPivot,
          i,
          bar.tvBarIndex,
          tag,
          bullColor,
          lineStyle,
          'above',
          labelSize
        );
      }

      if ((internal && showInternalOrderBlocksInput) || (!internal && showSwingOrderBlocksInput)) {
        storeOrderBlock(highPivot, i, internal, BULLISH);
      }
    }

    // Bearish break (crossunder close < low pivot)
    const lowPivot = internal ? internalLow : swingLow;
    const extraBear = internal
      ? internalLow.currentLevel !== swingLow.currentLevel && bearishBar
      : true;
    const bearColor = internal ? internalBearColor : swingBearColor;

    if (
      i > 0 &&
      Number.isFinite(lowPivot.currentLevel) &&
      !lowPivot.crossed &&
      bar.close < lowPivot.currentLevel &&
      prevClose >= lowPivot.currentLevel &&
      extraBear
    ) {
      const prevBias = internal ? internalTrendBias : swingTrendBias;
      const tag = prevBias === BULLISH ? CHOCH : BOS;

      lowPivot.crossed = true;
      if (internal) internalTrendBias = BEARISH;
      else swingTrendBias = BEARISH;

      const displayCondition = internal
        ? showInternalsInput &&
          (showInternalBearInput === ALL ||
            (showInternalBearInput === BOS && tag !== CHOCH) ||
            (showInternalBearInput === CHOCH && tag === CHOCH))
        : showStructureInput &&
          (showSwingBearInput === ALL ||
            (showSwingBearInput === BOS && tag !== CHOCH) ||
            (showSwingBearInput === CHOCH && tag === CHOCH));

      if (displayCondition) {
        recordStructure(
          internal ? 'intBear' : 'swBear',
          lowPivot,
          i,
          bar.tvBarIndex,
          tag,
          bearColor,
          lineStyle,
          'below',
          labelSize
        );
      }

      if ((internal && showInternalOrderBlocksInput) || (!internal && showSwingOrderBlocksInput)) {
        storeOrderBlock(lowPivot, i, internal, BEARISH);
      }
    }
  }

  // Main bar-by-bar execution loop (exact Pine Script execution order)
  for (let i = 0; i < n; i++) {
    const bar = bars[i];

    // 1. plotcandle(parsedOpen, high, low, close, ...) uses internalTrend.bias at top of bar
    if (candleColors) {
      candleColors.push({
        xIndex: bar.tvBarIndex,
        xTime: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        color: internalTrendBias === BULLISH ? swingBullColor : swingBearColor
      });
    }

    // 2. updateTrailingExtremes()
    if (showHighLowSwingsInput || showPremiumDiscountZonesInput) {
      if (Number.isFinite(trailing.top)) {
        if (bar.high >= trailing.top) {
          trailing.top = bar.high;
          trailing.lastTopTime = bar.time;
          trailing.lastTopTvIndex = bar.tvBarIndex;
        }
      }
      if (Number.isFinite(trailing.bottom)) {
        if (bar.low <= trailing.bottom) {
          trailing.bottom = bar.low;
          trailing.lastBottomTime = bar.time;
          trailing.lastBottomTvIndex = bar.tvBarIndex;
        }
      }
    }

    // 3. getCurrentStructure(swingsLengthInput, false)
    const nextSwingLeg = stepLeg(i, swingsLengthInput, swingLeg);
    const swingDelta = i === 0 ? 0 : nextSwingLeg - prevSwingLeg;
    prevSwingLeg = nextSwingLeg;
    swingLeg = nextSwingLeg;

    if (swingDelta !== 0 && i >= swingsLengthInput) {
      const pIdx = i - swingsLengthInput;
      const pBar = bars[pIdx];
      if (swingDelta === +1) {
        // pivotLow
        swingLow.lastLevel = swingLow.currentLevel;
        swingLow.currentLevel = pBar.low;
        swingLow.crossed = false;
        swingLow.barTime = pBar.time;
        swingLow.barIndex = pIdx;
        swingLow.tvBarIndex = pBar.tvBarIndex;

        trailing.bottom = swingLow.currentLevel;
        trailing.barTime = swingLow.barTime;
        trailing.barIndex = swingLow.barIndex;
        trailing.tvBarIndex = swingLow.tvBarIndex;
        trailing.lastBottomTime = swingLow.barTime;
        trailing.lastBottomTvIndex = swingLow.tvBarIndex;

        if (showSwingsInput) {
          const lbl: IndicatorLabelPrimitive = {
            xIndex: pBar.tvBarIndex,
            xTime: pBar.time,
            yPrice: swingLow.currentLevel,
            text:
              Number.isFinite(swingLow.lastLevel) && swingLow.currentLevel < swingLow.lastLevel
                ? 'LL'
                : 'HL',
            color: swingBullColor,
            size: 'small',
            anchor: 'below'
          };
          if (modeInput === PRESENT) presentSwingLowLabel = lbl;
          else swingLabelsHistory.push(lbl);
        }
      } else {
        // pivotHigh
        swingHigh.lastLevel = swingHigh.currentLevel;
        swingHigh.currentLevel = pBar.high;
        swingHigh.crossed = false;
        swingHigh.barTime = pBar.time;
        swingHigh.barIndex = pIdx;
        swingHigh.tvBarIndex = pBar.tvBarIndex;

        trailing.top = swingHigh.currentLevel;
        trailing.barTime = swingHigh.barTime;
        trailing.barIndex = swingHigh.barIndex;
        trailing.tvBarIndex = swingHigh.tvBarIndex;
        trailing.lastTopTime = swingHigh.barTime;
        trailing.lastTopTvIndex = swingHigh.tvBarIndex;

        if (showSwingsInput) {
          const lbl: IndicatorLabelPrimitive = {
            xIndex: pBar.tvBarIndex,
            xTime: pBar.time,
            yPrice: swingHigh.currentLevel,
            text:
              Number.isFinite(swingHigh.lastLevel) && swingHigh.currentLevel > swingHigh.lastLevel
                ? 'HH'
                : 'LH',
            color: swingBearColor,
            size: 'small',
            anchor: 'above'
          };
          if (modeInput === PRESENT) presentSwingHighLabel = lbl;
          else swingLabelsHistory.push(lbl);
        }
      }
    }

    // 4. getCurrentStructure(5, true)
    const nextIntLeg = stepLeg(i, 5, internalLeg);
    const intDelta = i === 0 ? 0 : nextIntLeg - prevInternalLeg;
    prevInternalLeg = nextIntLeg;
    internalLeg = nextIntLeg;

    if (intDelta !== 0 && i >= 5) {
      const pIdx = i - 5;
      const pBar = bars[pIdx];
      if (intDelta === +1) {
        internalLow.lastLevel = internalLow.currentLevel;
        internalLow.currentLevel = pBar.low;
        internalLow.crossed = false;
        internalLow.barTime = pBar.time;
        internalLow.barIndex = pIdx;
        internalLow.tvBarIndex = pBar.tvBarIndex;
      } else {
        internalHigh.lastLevel = internalHigh.currentLevel;
        internalHigh.currentLevel = pBar.high;
        internalHigh.crossed = false;
        internalHigh.barTime = pBar.time;
        internalHigh.barIndex = pIdx;
        internalHigh.tvBarIndex = pBar.tvBarIndex;
      }
    }

    // 5. displayStructure(true) & displayStructure(false)
    if (showInternalsInput || showInternalOrderBlocksInput || showTrendInput) {
      processStructure(i, true);
    }
    if (showStructureInput || showSwingOrderBlocksInput || showHighLowSwingsInput) {
      processStructure(i, false);
    }

    // 6. deleteOrderBlocks(true) & deleteOrderBlocks(false)
    if (showInternalOrderBlocksInput) {
      deleteMitigatedOrderBlocks(bar, true);
    }
    if (showSwingOrderBlocksInput) {
      deleteMitigatedOrderBlocks(bar, false);
    }
  }

  // Assemble final primitives (strictly bounded like Pine's max_lines/max_labels = 500)
  const boxes: IndicatorBoxPrimitive[] = [];
  const lines: IndicatorLinePrimitive[] = [];
  const labels: IndicatorLabelPrimitive[] = [];

  const lastBar = bars[n - 1];

  // 1. Order Block boxes (internal & swing, extend.right)
  function emitOrderBlocks(internal: boolean) {
    const list = internal ? internalOrderBlocks : swingOrderBlocks;
    const maxCount = internal ? internalOrderBlocksSizeInput : swingOrderBlocksSizeInput;
    const count = Math.min(maxCount, list.length);
    for (let k = 0; k < count; k++) {
      const ob = list[k];
      const rgba = internal
        ? ob.bias === BEARISH
          ? internalBearishObRgba
          : internalBullishObRgba
        : ob.bias === BEARISH
          ? swingBearishObRgba
          : swingBullishObRgba;
      const colorStr = toRgba(rgba);
      boxes.push({
        leftIndex: ob.tvBarIndex,
        leftTime: ob.barTime,
        rightIndex: lastBar.tvBarIndex,
        rightTime: lastBar.time,
        topPrice: ob.barHigh,
        bottomPrice: ob.barLow,
        fillColor: colorStr,
        borderColor: internal ? null : colorStr,
        borderWidth: internal ? 0 : 1,
        extendRight: true
      });
    }
  }

  if (showInternalOrderBlocksInput) emitOrderBlocks(true);
  if (showSwingOrderBlocksInput) emitOrderBlocks(false);

  // 2. Premium / Discount / Equilibrium zones
  if (
    showPremiumDiscountZonesInput &&
    Number.isFinite(trailing.top) &&
    Number.isFinite(trailing.bottom) &&
    trailing.top > trailing.bottom
  ) {
    const midArrIdx = Math.max(0, Math.min(n - 1, Math.round(0.5 * (trailing.barIndex + (n - 1)))));
    const midZoneBar = bars[midArrIdx];
    const midIdx = midZoneBar ? midZoneBar.tvBarIndex : Math.round(0.5 * (trailing.tvBarIndex + lastBar.tvBarIndex));
    const midTime = midZoneBar ? midZoneBar.time : undefined;
    const premColor = toRgba(premiumZoneRgba);
    const eqColor = toRgba(equilibriumZoneRgba);
    const discColor = toRgba(discountZoneRgba);

    // Premium zone
    boxes.push({
      leftIndex: trailing.tvBarIndex,
      leftTime: trailing.barTime,
      rightIndex: lastBar.tvBarIndex,
      rightTime: lastBar.time,
      topPrice: trailing.top,
      bottomPrice: 0.95 * trailing.top + 0.05 * trailing.bottom,
      fillColor: withOpacity(premiumZoneRgba, 20),
      borderColor: null
    });
    labels.push({
      xIndex: midIdx,
      xTime: midTime,
      yPrice: trailing.top,
      text: 'Premium',
      color: premColor,
      size: 'small',
      anchor: 'above'
    });

    // Equilibrium zone
    const eqLevel = 0.5 * (trailing.top + trailing.bottom);
    boxes.push({
      leftIndex: trailing.tvBarIndex,
      leftTime: trailing.barTime,
      rightIndex: lastBar.tvBarIndex,
      rightTime: lastBar.time,
      topPrice: 0.525 * trailing.top + 0.475 * trailing.bottom,
      bottomPrice: 0.525 * trailing.bottom + 0.475 * trailing.top,
      fillColor: withOpacity(equilibriumZoneRgba, 20),
      borderColor: null
    });
    labels.push({
      xIndex: lastBar.tvBarIndex,
      xTime: lastBar.time,
      yPrice: eqLevel,
      text: 'Equilibrium',
      color: eqColor,
      size: 'small',
      anchor: 'right'
    });

    // Discount zone
    boxes.push({
      leftIndex: trailing.tvBarIndex,
      leftTime: trailing.barTime,
      rightIndex: lastBar.tvBarIndex,
      rightTime: lastBar.time,
      topPrice: 0.95 * trailing.bottom + 0.05 * trailing.top,
      bottomPrice: trailing.bottom,
      fillColor: withOpacity(discountZoneRgba, 20),
      borderColor: null
    });
    labels.push({
      xIndex: midIdx,
      xTime: midTime,
      yPrice: trailing.bottom,
      text: 'Discount',
      color: discColor,
      size: 'small',
      anchor: 'below'
    });
  }

  // 3. Structure BOS / CHoCH lines & labels
  if (modeInput === PRESENT) {
    for (const rec of Object.values(presentStructures)) {
      if (rec) {
        lines.push(rec.line);
        labels.push(rec.label);
      }
    }
  } else {
    const startRec = Math.max(0, structureHistory.length - 480);
    for (let k = startRec; k < structureHistory.length; k++) {
      lines.push(structureHistory[k].line);
      labels.push(structureHistory[k].label);
    }
  }

  // 4. Swing Point labels (HH / LH / LL / HL)
  if (showSwingsInput) {
    if (modeInput === PRESENT) {
      if (presentSwingHighLabel) labels.push(presentSwingHighLabel);
      if (presentSwingLowLabel) labels.push(presentSwingLowLabel);
    } else {
      const startLbl = Math.max(0, swingLabelsHistory.length - 250);
      for (let k = startLbl; k < swingLabelsHistory.length; k++) {
        labels.push(swingLabelsHistory[k]);
      }
    }
  }

  // 5. Strong/Weak High/Low
  if (showHighLowSwingsInput) {
    const rightIndex = lastBar.tvBarIndex + 20;
    if (Number.isFinite(trailing.top)) {
      lines.push({
        x1Index: trailing.lastTopTvIndex,
        x1Time: trailing.lastTopTime,
        y1Price: trailing.top,
        x2Index: rightIndex,
        y2Price: trailing.top,
        color: swingBearColor,
        width: 1,
        style: 'solid'
      });
      labels.push({
        xIndex: rightIndex,
        yPrice: trailing.top,
        text: swingTrendBias === BEARISH ? 'Strong High' : 'Weak High',
        color: swingBearColor,
        size: 'tiny',
        anchor: 'above'
      });
    }
    if (Number.isFinite(trailing.bottom)) {
      lines.push({
        x1Index: trailing.lastBottomTvIndex,
        x1Time: trailing.lastBottomTime,
        y1Price: trailing.bottom,
        x2Index: rightIndex,
        y2Price: trailing.bottom,
        color: swingBullColor,
        width: 1,
        style: 'solid'
      });
      labels.push({
        xIndex: rightIndex,
        yPrice: trailing.bottom,
        text: swingTrendBias === BULLISH ? 'Strong Low' : 'Weak Low',
        color: swingBullColor,
        size: 'tiny',
        anchor: 'below'
      });
    }
  }

  // Compact live status values for the on-chart legend
  const legendValues: IndicatorPrimitives['legendValues'] = [];
  if (swingTrendBias !== 0) {
    legendValues.push({
      label: 'Swing',
      value: swingTrendBias === BULLISH ? 'Bull' : 'Bear',
      color: swingTrendBias === BULLISH ? swingBullColor : swingBearColor
    });
  }
  if (internalTrendBias !== 0) {
    legendValues.push({
      label: 'Int',
      value: internalTrendBias === BULLISH ? 'Bull' : 'Bear',
      color: internalTrendBias === BULLISH ? internalBullColor : internalBearColor
    });
  }
  const activeObCount =
    (showInternalOrderBlocksInput ? Math.min(internalOrderBlocksSizeInput, internalOrderBlocks.length) : 0) +
    (showSwingOrderBlocksInput ? Math.min(swingOrderBlocksSizeInput, swingOrderBlocks.length) : 0);
  if (activeObCount > 0) {
    legendValues.push({
      label: 'OB',
      value: String(activeObCount),
      color: GRAY_HEX
    });
  }

  return {
    boxes,
    lines,
    plots: [],
    labels,
    markers: [],
    candleColors,
    legendValues
  };
}

export const SMC_STRUCTURE_OB_INDICATOR: BuiltinIndicatorDefinition = {
  id: 'smc-structure-ob',
  name: 'SMC - Structure & Order Blocks',
  shortName: 'SMC - Structure & OB',
  description:
    'Internal & Swing BOS/CHoCH market structure, volatility-filtered Internal & Swing Order Blocks, Strong/Weak High/Low, Swing Point labels, and Premium/Discount zones.',
  category: 'Smart Money',
  placement: 'overlay',
  warmupBars: 350,
  version: 1,
  params: PARAMS,
  formatTitle(instance) {
    const mode = getStr(instance.inputs, 'mode', HISTORICAL);
    const len = getInt(instance.inputs, 'swingsLength', 50, 10, 500);
    return `SMC - Structure & OB (${mode === PRESENT ? 'Present' : 'Hist'}, ${len})`;
  },
  compute: computeSmcStructureOb
};
