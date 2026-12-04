import type { RgbaColor } from '../settings/chartSettings';

export interface OhlcvBar {
  /** Exact TradingView PlotList index (`bars.firstIndex()..bars.lastIndex()`). Immune to scroll-back shifting. */
  tvBarIndex: number;
  /** Unix timestamp in seconds UTC */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type IndicatorCategory =
  | 'Smart Money'
  | 'Structure & Levels'
  | 'Trend & MA'
  | 'Volatility'
  | 'Session';

export type IndicatorParamValue = boolean | number | string | RgbaColor;

export interface IndicatorParamOption {
  value: string;
  label: string;
}

export interface IndicatorParamBase {
  key: string;
  label: string;
  group: string;
  section: 'inputs' | 'style';
  tooltip?: string;
  /** Optional inline pairing key so compact checkbox + int/select sit on one row like Pine Script */
  inlineGroup?: string;
}

export interface IndicatorBoolParam extends IndicatorParamBase {
  type: 'bool';
  defaultValue: boolean;
}

export interface IndicatorIntParam extends IndicatorParamBase {
  type: 'int';
  defaultValue: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface IndicatorFloatParam extends IndicatorParamBase {
  type: 'float';
  defaultValue: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface IndicatorSelectParam extends IndicatorParamBase {
  type: 'select';
  defaultValue: string;
  options: IndicatorParamOption[];
}

export interface IndicatorColorParam extends IndicatorParamBase {
  type: 'color';
  defaultValue: RgbaColor;
}

export type IndicatorParamDef =
  | IndicatorBoolParam
  | IndicatorIntParam
  | IndicatorFloatParam
  | IndicatorSelectParam
  | IndicatorColorParam;

export type LineStrokeStyle = 'solid' | 'dashed' | 'dotted';
export type LabelAnchorStyle = 'above' | 'below' | 'right' | 'left' | 'center';
export type LabelSizeToken = 'tiny' | 'small' | 'normal';

export interface IndicatorLinePrimitive {
  x1Index: number;
  x1Time?: number;
  y1Price: number;
  x2Index: number;
  x2Time?: number;
  y2Price: number;
  color: string;
  width?: number;
  style?: LineStrokeStyle;
  extendRight?: boolean;
}

export interface IndicatorBoxPrimitive {
  leftIndex: number;
  leftTime?: number;
  rightIndex: number;
  rightTime?: number;
  topPrice: number;
  bottomPrice: number;
  fillColor: string;
  borderColor?: string | null;
  borderWidth?: number;
  extendRight?: boolean;
}

export interface IndicatorLabelPrimitive {
  xIndex: number;
  xTime?: number;
  yPrice: number;
  text: string;
  color: string;
  size: LabelSizeToken;
  anchor: LabelAnchorStyle;
  bgColor?: string | null;
}

export interface IndicatorPlotPoint {
  xIndex: number;
  xTime?: number;
  price: number;
}

export interface IndicatorPlotPrimitive {
  points: IndicatorPlotPoint[];
  color: string;
  width?: number;
  style?: LineStrokeStyle;
}

export interface IndicatorMarkerPrimitive {
  xIndex: number;
  xTime?: number;
  yPrice: number;
  shape: 'circle' | 'triangleUp' | 'triangleDown' | 'diamond';
  color: string;
  size?: number;
}

export interface IndicatorCandleColorPrimitive {
  xIndex: number;
  xTime?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  color: string;
}

export interface IndicatorProfileBarSegment {
  /** Fraction of profile max width in [0..1] */
  ratio: number;
  color: string;
}

export interface IndicatorProfileBarPrimitive {
  topPrice: number;
  bottomPrice: number;
  /** 'rightEdge' pins spine to plot right edge (growing left like VPVR); 'leftAnchor' grows right from anchor candle */
  align: 'rightEdge' | 'leftAnchor';
  anchorIndex?: number;
  anchorTime?: number;
  /** Max profile width as % of plot width (used in rightEdge mode) */
  maxWidthPct: number;
  /** Max profile width in bars (used in leftAnchor mode so bars scale with candle zoom) */
  maxWidthBars?: number;
  /** Right margin in bars (default 4 renders flush VPVR spine; >4 offsets leftward from right edge) */
  rightMarginBars?: number;
  /** Ordered segments outward from the spine (e.g. [single] or [up, down]) */
  segments: IndicatorProfileBarSegment[];
}

export interface IndicatorLegendValue {
  label?: string;
  value: string;
  color?: string;
}

export interface IndicatorPrimitives {
  boxes: IndicatorBoxPrimitive[];
  profileBars?: IndicatorProfileBarPrimitive[];
  lines: IndicatorLinePrimitive[];
  plots: IndicatorPlotPrimitive[];
  labels: IndicatorLabelPrimitive[];
  markers: IndicatorMarkerPrimitive[];
  candleColors?: IndicatorCandleColorPrimitive[];
  legendValues?: IndicatorLegendValue[];
}

export interface IndicatorComputeContext {
  symbol: string;
  interval: string;
  theme: 'dark' | 'light';
}

export interface AppliedIndicatorInstance {
  instanceId: string;
  indicatorId: string;
  visible: boolean;
  inputs: Record<string, boolean | number | string>;
  styles: Record<string, RgbaColor>;
  createdAt: number;
}

export interface IndicatorRenderLayer {
  instanceId: string;
  indicatorId: string;
  visible: boolean;
  primitives: IndicatorPrimitives;
}

export interface BuiltinIndicatorDefinition {
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: IndicatorCategory;
  placement: 'overlay';
  /** Minimum historical bars requested via `mainSeries.requestMoreData()` on load */
  warmupBars: number;
  /** Optional dynamic warmup bar calculator based on user inputs (e.g. VP Number of Bars) */
  getWarmupBars?: (instance: AppliedIndicatorInstance) => number;
  version: number;
  params: IndicatorParamDef[];
  formatTitle?: (instance: AppliedIndicatorInstance) => string;
  compute: (
    bars: OhlcvBar[],
    instance: AppliedIndicatorInstance,
    ctx: IndicatorComputeContext
  ) => IndicatorPrimitives;
}

export interface BuiltinIndicatorsState {
  schemaVersion: number;
  /** Keyed by `sanitizeChartPaneKey(paneId)` */
  byPane: Record<string, AppliedIndicatorInstance[]>;
  favorites: string[];
  updatedAt: number;
}
