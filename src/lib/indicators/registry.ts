import type { RgbaColor } from '../settings/chartSettings';
import { makeWorkspaceId } from '../workspace/storage';
import { AUTO_ANCHORED_VWAP_INDICATOR } from './autoAnchoredVwap';
import { INSTITUTIONAL_DONCHIAN_INDICATOR } from './institutionalDonchian';
import { INSTITUTIONAL_VWAP_INDICATOR } from './institutionalVwap';
import { SESSIONS_AND_LEVELS_INDICATOR } from './sessionsAndLevels';
import { SMC_STRUCTURE_OB_INDICATOR } from './smcStructureOb';
import { VOLUME_PROFILE_FIXED_RANGE_INDICATOR } from './volumeProfileFixedRange';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorDefinition,
  IndicatorCategory
} from './types';

export const BUILTIN_INDICATORS: readonly BuiltinIndicatorDefinition[] = [
  SMC_STRUCTURE_OB_INDICATOR,
  VOLUME_PROFILE_FIXED_RANGE_INDICATOR,
  INSTITUTIONAL_VWAP_INDICATOR,
  INSTITUTIONAL_DONCHIAN_INDICATOR,
  AUTO_ANCHORED_VWAP_INDICATOR,
  SESSIONS_AND_LEVELS_INDICATOR
];

const BY_ID = new Map<string, BuiltinIndicatorDefinition>(
  BUILTIN_INDICATORS.map((def) => [def.id, def])
);

export const INDICATOR_CATEGORIES: readonly IndicatorCategory[] = [
  'Smart Money',
  'Structure & Levels',
  'Trend & MA',
  'Volatility',
  'Session'
];

export function getBuiltinIndicator(id: string): BuiltinIndicatorDefinition | undefined {
  return BY_ID.get(id);
}

export function buildDefaultParams(def: BuiltinIndicatorDefinition): {
  inputs: Record<string, boolean | number | string>;
  styles: Record<string, RgbaColor>;
} {
  const inputs: Record<string, boolean | number | string> = {};
  const styles: Record<string, RgbaColor> = {};
  for (const p of def.params) {
    if (p.type === 'color') {
      styles[p.key] = { hex: p.defaultValue.hex, opacity: p.defaultValue.opacity };
    } else {
      inputs[p.key] = p.defaultValue;
    }
  }
  return { inputs, styles };
}

export function createDefaultIndicatorInstance(
  def: BuiltinIndicatorDefinition
): AppliedIndicatorInstance {
  const { inputs, styles } = buildDefaultParams(def);
  return {
    instanceId: makeWorkspaceId('ind'),
    indicatorId: def.id,
    visible: true,
    inputs,
    styles,
    createdAt: Date.now()
  };
}

export function formatIndicatorInstanceTitle(instance: AppliedIndicatorInstance): string {
  const def = getBuiltinIndicator(instance.indicatorId);
  if (!def) return instance.indicatorId;
  return def.formatTitle ? def.formatTitle(instance) : def.shortName;
}

export function normalizeIndicatorInstance(
  raw: Partial<AppliedIndicatorInstance> | null | undefined
): AppliedIndicatorInstance | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.indicatorId !== 'string' || !BY_ID.has(raw.indicatorId)) return null;
  const def = BY_ID.get(raw.indicatorId)!;
  const defaults = buildDefaultParams(def);

  const inputs: Record<string, boolean | number | string> = { ...defaults.inputs };
  const styles: Record<string, RgbaColor> = { ...defaults.styles };

  const rawInputs = raw.inputs && typeof raw.inputs === 'object' ? raw.inputs : {};
  const rawStyles = raw.styles && typeof raw.styles === 'object' ? raw.styles : {};

  for (const p of def.params) {
    if (p.type === 'color') {
      const c = (rawStyles as Record<string, unknown>)[p.key] as Partial<RgbaColor> | undefined;
      if (c && typeof c.hex === 'string' && typeof c.opacity === 'number' && Number.isFinite(c.opacity)) {
        styles[p.key] = {
          hex: c.hex.trim().toUpperCase(),
          opacity: Math.max(0, Math.min(100, Math.round(c.opacity)))
        };
      }
    } else if (p.type === 'bool') {
      const v = (rawInputs as Record<string, unknown>)[p.key];
      if (typeof v === 'boolean') inputs[p.key] = v;
    } else if (p.type === 'int' || p.type === 'float') {
      const v = (rawInputs as Record<string, unknown>)[p.key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        let clamped = p.type === 'int' ? Math.round(v) : v;
        if (typeof p.min === 'number') clamped = Math.max(p.min, clamped);
        if (typeof p.max === 'number') clamped = Math.min(p.max, clamped);
        inputs[p.key] = clamped;
      }
    } else if (p.type === 'select') {
      const v = (rawInputs as Record<string, unknown>)[p.key];
      if (typeof v === 'string' && p.options.some((opt) => opt.value === v)) {
        inputs[p.key] = v;
      }
    }
  }

  return {
    instanceId:
      typeof raw.instanceId === 'string' && raw.instanceId.trim()
        ? raw.instanceId.trim()
        : makeWorkspaceId('ind'),
    indicatorId: def.id,
    visible: raw.visible !== false,
    inputs,
    styles,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : Date.now()
  };
}
