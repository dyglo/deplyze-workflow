import { getBuiltinIndicator } from './registry';
import type {
  AppliedIndicatorInstance,
  IndicatorComputeContext,
  IndicatorLegendValue,
  IndicatorRenderLayer,
  OhlcvBar
} from './types';

export interface PaneComputeResult {
  layers: IndicatorRenderLayer[];
  legendValuesByInstance: Record<string, IndicatorLegendValue[]>;
}

/**
 * Returns the maximum historical bar warmup required by any active indicator on a pane.
 */
export function getRequiredWarmupBars(instances: AppliedIndicatorInstance[]): number {
  let maxWarmup = 0;
  for (const inst of instances) {
    if (!inst.visible) continue;
    const def = getBuiltinIndicator(inst.indicatorId);
    if (!def) continue;
    const needed = def.getWarmupBars ? def.getWarmupBars(inst) : def.warmupBars;
    if (needed > maxWarmup) {
      maxWarmup = needed;
    }
  }
  return maxWarmup;
}

/**
 * Computes all visible built-in overlay indicator layers for a pane from TradingView's exact bars.
 */
export function computePaneIndicatorLayers(
  bars: OhlcvBar[],
  instances: AppliedIndicatorInstance[],
  ctx: IndicatorComputeContext
): PaneComputeResult {
  const layers: IndicatorRenderLayer[] = [];
  const legendValuesByInstance: Record<string, IndicatorLegendValue[]> = {};

  if (!Array.isArray(bars) || bars.length === 0 || instances.length === 0) {
    return { layers, legendValuesByInstance };
  }

  for (const inst of instances) {
    if (!inst.visible) continue;
    const def = getBuiltinIndicator(inst.indicatorId);
    if (!def) continue;
    try {
      const primitives = def.compute(bars, inst, ctx);
      layers.push({
        instanceId: inst.instanceId,
        indicatorId: inst.indicatorId,
        visible: true,
        primitives
      });
      if (primitives.legendValues && primitives.legendValues.length > 0) {
        legendValuesByInstance[inst.instanceId] = primitives.legendValues;
      }
    } catch (err) {
      console.warn(`[indicators] compute failed for ${inst.indicatorId}:`, err);
    }
  }

  return { layers, legendValuesByInstance };
}
