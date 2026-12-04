import type { RgbaColor } from '../settings/chartSettings';
import { loadWorkspaceJson, saveWorkspaceJson } from '../workspace/storage';

function sanitizeChartPaneKey(paneId: string): string {
  const clean = (paneId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return clean || 'default';
}
import {
  buildDefaultParams,
  createDefaultIndicatorInstance,
  getBuiltinIndicator,
  normalizeIndicatorInstance
} from './registry';
import type {
  AppliedIndicatorInstance,
  BuiltinIndicatorsState,
  IndicatorLegendValue
} from './types';

const LOCAL_STORAGE_KEY = 'deplyzeworkflow-builtin-indicators';
const WORKSPACE_KEY = 'builtin_indicators';

function createDefaultState(): BuiltinIndicatorsState {
  return {
    schemaVersion: 1,
    byPane: {},
    favorites: ['smc-structure-ob'],
    updatedAt: 0
  };
}

function normalizeState(
  raw: Partial<BuiltinIndicatorsState> | null | undefined
): BuiltinIndicatorsState | null {
  if (!raw || typeof raw !== 'object') return null;
  const byPane: Record<string, AppliedIndicatorInstance[]> = {};
  if (raw.byPane && typeof raw.byPane === 'object') {
    for (const [rawPaneKey, list] of Object.entries(raw.byPane)) {
      if (!Array.isArray(list)) continue;
      const paneKey = sanitizeChartPaneKey(rawPaneKey);
      const valid = list
        .map((item) => normalizeIndicatorInstance(item))
        .filter((item): item is AppliedIndicatorInstance => item !== null);
      if (valid.length > 0) {
        byPane[paneKey] = valid;
      }
    }
  }
  const favorites = Array.isArray(raw.favorites)
    ? Array.from(
        new Set(
          raw.favorites.filter(
            (id): id is string => typeof id === 'string' && Boolean(getBuiltinIndicator(id))
          )
        )
      )
    : ['smc-structure-ob'];

  return {
    schemaVersion: 1,
    byPane,
    favorites,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
  };
}

function loadInitialState(): BuiltinIndicatorsState {
  if (typeof localStorage === 'undefined') return createDefaultState();
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw) as Partial<BuiltinIndicatorsState>;
    return normalizeState(parsed) ?? createDefaultState();
  } catch {
    return createDefaultState();
  }
}

let state: BuiltinIndicatorsState = loadInitialState();
const listeners = new Set<(next: BuiltinIndicatorsState) => void>();

// Ephemeral latest computed legend values per (paneKey -> instanceId -> values[])
const legendValuesByPane = new Map<string, Map<string, IndicatorLegendValue[]>>();
const legendListeners = new Set<() => void>();

function emitState() {
  for (const fn of listeners) {
    try {
      fn(state);
    } catch {
      // ignore subscriber errors
    }
  }
}

function emitLegend() {
  for (const fn of legendListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function persistState(next: BuiltinIndicatorsState) {
  state = next;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  void saveWorkspaceJson(WORKSPACE_KEY, next);
  emitState();
}

export async function hydrateBuiltinIndicatorsFromWorkspace(): Promise<void> {
  const hasLocal =
    typeof localStorage !== 'undefined' && Boolean(localStorage.getItem(LOCAL_STORAGE_KEY));
  const diskRaw = await loadWorkspaceJson<Partial<BuiltinIndicatorsState> | null>(
    WORKSPACE_KEY,
    null
  );
  const disk = normalizeState(diskRaw);
  if (disk) {
    if (!hasLocal || disk.updatedAt > state.updatedAt) {
      state = disk;
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(disk));
        } catch {
          // ignore
        }
      }
      emitState();
    }
    return;
  }
  if (Object.keys(state.byPane).length > 0) {
    void saveWorkspaceJson(WORKSPACE_KEY, state);
  }
}

export function getBuiltinIndicatorsSnapshot(): BuiltinIndicatorsState {
  return state;
}

export function subscribeBuiltinIndicators(
  listener: (next: BuiltinIndicatorsState) => void
): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function getPaneIndicators(paneId: string): AppliedIndicatorInstance[] {
  const key = sanitizeChartPaneKey(paneId);
  return state.byPane[key] ?? [];
}

export function getPaneIndicatorById(
  paneId: string,
  instanceId: string
): AppliedIndicatorInstance | null {
  return getPaneIndicators(paneId).find((item) => item.instanceId === instanceId) ?? null;
}

export function addPaneIndicator(
  paneId: string,
  indicatorId: string
): AppliedIndicatorInstance | null {
  const def = getBuiltinIndicator(indicatorId);
  if (!def) return null;
  const key = sanitizeChartPaneKey(paneId);
  const created = createDefaultIndicatorInstance(def);
  const current = state.byPane[key] ?? [];
  persistState({
    ...state,
    byPane: {
      ...state.byPane,
      [key]: [...current, created]
    },
    updatedAt: Date.now()
  });
  return created;
}

export function removePaneIndicator(paneId: string, instanceId: string): boolean {
  const key = sanitizeChartPaneKey(paneId);
  const current = state.byPane[key] ?? [];
  const nextList = current.filter((item) => item.instanceId !== instanceId);
  if (nextList.length === current.length) return false;
  const nextByPane = { ...state.byPane };
  if (nextList.length > 0) {
    nextByPane[key] = nextList;
  } else {
    delete nextByPane[key];
  }
  legendValuesByPane.get(key)?.delete(instanceId);
  persistState({
    ...state,
    byPane: nextByPane,
    updatedAt: Date.now()
  });
  emitLegend();
  return true;
}

export function setPaneIndicatorVisible(
  paneId: string,
  instanceId: string,
  visible: boolean
): boolean {
  const key = sanitizeChartPaneKey(paneId);
  const current = state.byPane[key] ?? [];
  let changed = false;
  const nextList = current.map((item) => {
    if (item.instanceId !== instanceId) return item;
    if (item.visible === visible) return item;
    changed = true;
    return { ...item, visible };
  });
  if (!changed) return false;
  persistState({
    ...state,
    byPane: {
      ...state.byPane,
      [key]: nextList
    },
    updatedAt: Date.now()
  });
  return true;
}

export function togglePaneIndicatorVisible(paneId: string, instanceId: string): boolean {
  const existing = getPaneIndicatorById(paneId, instanceId);
  if (!existing) return false;
  return setPaneIndicatorVisible(paneId, instanceId, !existing.visible);
}

export function updatePaneIndicatorConfig(
  paneId: string,
  instanceId: string,
  patch: {
    inputs?: Record<string, boolean | number | string>;
    styles?: Record<string, RgbaColor>;
    visible?: boolean;
  }
): boolean {
  const key = sanitizeChartPaneKey(paneId);
  const current = state.byPane[key] ?? [];
  let changed = false;
  const nextList = current.map((item) => {
    if (item.instanceId !== instanceId) return item;
    changed = true;
    const merged = normalizeIndicatorInstance({
      ...item,
      visible: typeof patch.visible === 'boolean' ? patch.visible : item.visible,
      inputs: patch.inputs ? { ...item.inputs, ...patch.inputs } : item.inputs,
      styles: patch.styles ? { ...item.styles, ...patch.styles } : item.styles
    });
    return merged ?? item;
  });
  if (!changed) return false;
  persistState({
    ...state,
    byPane: {
      ...state.byPane,
      [key]: nextList
    },
    updatedAt: Date.now()
  });
  return true;
}

export function resetPaneIndicatorDefaults(paneId: string, instanceId: string): boolean {
  const existing = getPaneIndicatorById(paneId, instanceId);
  if (!existing) return false;
  const def = getBuiltinIndicator(existing.indicatorId);
  if (!def) return false;
  const defaults = buildDefaultParams(def);
  return updatePaneIndicatorConfig(paneId, instanceId, {
    inputs: defaults.inputs,
    styles: defaults.styles
  });
}

export function replacePaneIndicators(
  paneId: string,
  instances: AppliedIndicatorInstance[]
): void {
  const key = sanitizeChartPaneKey(paneId);
  const normalized = instances
    .map((item) => normalizeIndicatorInstance(item))
    .filter((item): item is AppliedIndicatorInstance => item !== null);
  const nextByPane = { ...state.byPane };
  if (normalized.length > 0) {
    nextByPane[key] = normalized;
  } else {
    delete nextByPane[key];
  }
  persistState({
    ...state,
    byPane: nextByPane,
    updatedAt: Date.now()
  });
}

export function toggleFavoriteIndicator(indicatorId: string): void {
  if (!getBuiltinIndicator(indicatorId)) return;
  const exists = state.favorites.includes(indicatorId);
  const nextFavs = exists
    ? state.favorites.filter((id) => id !== indicatorId)
    : [...state.favorites, indicatorId];
  persistState({
    ...state,
    favorites: nextFavs,
    updatedAt: Date.now()
  });
}

export function updatePaneIndicatorLegendValues(
  paneId: string,
  valuesMap: Record<string, IndicatorLegendValue[]>
): void {
  const key = sanitizeChartPaneKey(paneId);
  const map = new Map<string, IndicatorLegendValue[]>();
  for (const [id, vals] of Object.entries(valuesMap)) {
    map.set(id, vals);
  }
  legendValuesByPane.set(key, map);
  emitLegend();
}

export function getPaneIndicatorLegendValues(
  paneId: string,
  instanceId: string
): IndicatorLegendValue[] {
  const key = sanitizeChartPaneKey(paneId);
  return legendValuesByPane.get(key)?.get(instanceId) ?? [];
}

export function subscribeIndicatorLegendValues(listener: () => void): () => void {
  legendListeners.add(listener);
  return () => {
    legendListeners.delete(listener);
  };
}
