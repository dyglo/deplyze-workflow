import { invoke, isTauri } from '@tauri-apps/api/core';
import { loadWorkspaceJson, saveWorkspaceJson } from '../workspace/storage';

export interface PersistedChartSnapshot {
  schemaVersion: number;
  capturedAt: number;
  symbol: string;
  interval: string;
  themeName?: string | null;
  chartStyle?: number | null;
  hasCustomScale?: boolean;
  buildTime?: string | null;
  drawingsCount: number;
  studiesCount: number;
  chartState: Record<string, unknown>;
}

export function snapshotHasCustomState(
  snapshot: PersistedChartSnapshot | null | undefined
): boolean {
  if (!snapshot || !snapshot.chartState) return false;
  if (snapshot.drawingsCount > 0 || snapshot.studiesCount > 0) return true;
  if (typeof snapshot.chartStyle === 'number' && snapshot.chartStyle !== 1) return true;
  if (snapshot.hasCustomScale === true) return true;
  return false;
}

export type PersistenceHealth = 'working' | 'initializing' | 'disabled' | 'error';

export interface ChartPersistenceStatus {
  enabled: boolean;
  health: PersistenceHealth;
  connectedPanes: number;
  savedPanesCount: number;
  lastSavedAt: string | null;
  lastSavedPaneId: string | null;
  lastSavedSummary: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  tvBuildTime: string | null;
}

interface PersistencePrefs {
  enabled: boolean;
  updatedAt: number;
}

interface PersistenceMeta {
  lastSavedAt: string | null;
  lastSavedPaneId: string | null;
  lastSavedSummary: string | null;
}

const ENABLED_STORAGE_KEY = 'deplyzeworkflow-chart-persistence-enabled';
const META_STORAGE_KEY = 'deplyzeworkflow-chart-persistence-meta';
const PREFS_WORKSPACE_KEY = 'chart_persistence_prefs';
const LOCAL_SNAPSHOT_PREFIX = 'deplyzeworkflow.chart.';

const memoryCache = new Map<string, PersistedChartSnapshot>();
const connectedPanes = new Map<string, string | null>();
const flushers = new Map<string, (reason?: string) => Promise<void>>();
const listeners = new Set<(status: ChartPersistenceStatus) => void>();

function readInitialEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    return localStorage.getItem(ENABLED_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function readInitialMeta(): PersistenceMeta {
  if (typeof localStorage === 'undefined') {
    return { lastSavedAt: null, lastSavedPaneId: null, lastSavedSummary: null };
  }
  try {
    const raw = localStorage.getItem(META_STORAGE_KEY);
    if (!raw) return { lastSavedAt: null, lastSavedPaneId: null, lastSavedSummary: null };
    const parsed = JSON.parse(raw) as Partial<PersistenceMeta>;
    return {
      lastSavedAt: typeof parsed.lastSavedAt === 'string' ? parsed.lastSavedAt : null,
      lastSavedPaneId: typeof parsed.lastSavedPaneId === 'string' ? parsed.lastSavedPaneId : null,
      lastSavedSummary: typeof parsed.lastSavedSummary === 'string' ? parsed.lastSavedSummary : null
    };
  } catch {
    return { lastSavedAt: null, lastSavedPaneId: null, lastSavedSummary: null };
  }
}

const initialEnabled = readInitialEnabled();
const initialMeta = readInitialMeta();

let status: ChartPersistenceStatus = {
  enabled: initialEnabled,
  health: initialEnabled ? 'initializing' : 'disabled',
  connectedPanes: 0,
  savedPanesCount: 0,
  lastSavedAt: initialMeta.lastSavedAt,
  lastSavedPaneId: initialMeta.lastSavedPaneId,
  lastSavedSummary: initialMeta.lastSavedSummary,
  lastError: null,
  lastErrorAt: null,
  tvBuildTime: null
};

export function sanitizeChartPaneKey(paneId: string): string {
  const clean = (paneId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return clean || 'default';
}

function recomputeHealth(next: ChartPersistenceStatus): PersistenceHealth {
  if (!next.enabled) return 'disabled';
  if (next.lastError) return 'error';
  if (next.connectedPanes > 0) return 'working';
  return 'initializing';
}

function setStatus(patch: Partial<ChartPersistenceStatus>): void {
  const merged: ChartPersistenceStatus = { ...status, ...patch };
  merged.health = recomputeHealth(merged);
  status = merged;
  for (const listener of listeners) {
    try {
      listener(status);
    } catch {
      // ignore subscriber errors
    }
  }
}

function writeMetaToLocalStorage(meta: PersistenceMeta): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // ignore storage quota errors
  }
}

function extractShortSymbol(symbol: string): string {
  const clean = (symbol || '').trim();
  const idx = clean.indexOf(':');
  return (idx >= 0 ? clean.slice(idx + 1) : clean) || clean || 'Chart';
}

function formatSummary(snapshot: PersistedChartSnapshot): string {
  const d = snapshot.drawingsCount;
  const s = snapshot.studiesCount;
  const dText = `${d} drawing${d === 1 ? '' : 's'}`;
  const sText = `${s} indicator${s === 1 ? '' : 's'}`;
  return `${dText}, ${sText} · ${extractShortSymbol(snapshot.symbol)}`;
}

export function isChartPersistenceEnabled(): boolean {
  return status.enabled;
}

export function getChartPersistenceStatus(): ChartPersistenceStatus {
  return status;
}

export function subscribeChartPersistenceStatus(
  listener: (next: ChartPersistenceStatus) => void
): () => void {
  listeners.add(listener);
  listener(status);
  return () => {
    listeners.delete(listener);
  };
}

export async function hydrateChartPersistencePrefs(): Promise<void> {
  const disk = await loadWorkspaceJson<Partial<PersistencePrefs> | null>(PREFS_WORKSPACE_KEY, null);
  if (disk && typeof disk.enabled === 'boolean') {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(ENABLED_STORAGE_KEY, disk.enabled ? 'true' : 'false');
      } catch {
        // ignore
      }
    }
    setStatus({
      enabled: disk.enabled,
      lastError: disk.enabled ? status.lastError : null
    });
  } else {
    void saveWorkspaceJson<PersistencePrefs>(PREFS_WORKSPACE_KEY, {
      enabled: status.enabled,
      updatedAt: Date.now()
    });
  }
  await refreshSavedPanesCount();
}

export function setChartPersistenceEnabled(enabled: boolean): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore
    }
  }
  void saveWorkspaceJson<PersistencePrefs>(PREFS_WORKSPACE_KEY, {
    enabled,
    updatedAt: Date.now()
  });
  setStatus({
    enabled,
    lastError: enabled ? status.lastError : null
  });
}

export function registerConnectedPane(paneId: string, buildTime?: string | null): void {
  connectedPanes.set(paneId, buildTime ?? null);
  setStatus({
    connectedPanes: connectedPanes.size,
    tvBuildTime: buildTime ?? status.tvBuildTime,
    lastError: null
  });
}

export function unregisterConnectedPane(paneId: string): void {
  connectedPanes.delete(paneId);
  setStatus({
    connectedPanes: connectedPanes.size
  });
}

export function recordPersistenceError(message: string): void {
  const clean = (message || 'Unknown persistence error').trim();
  setStatus({
    lastError: clean,
    lastErrorAt: new Date().toISOString()
  });
}

export async function refreshSavedPanesCount(): Promise<number> {
  if (isTauri()) {
    try {
      const keys = await invoke<string[]>('chart_state_list');
      const count = Array.isArray(keys) ? keys.length : 0;
      setStatus({ savedPanesCount: count });
      return count;
    } catch {
      return status.savedPanesCount;
    }
  }
  if (typeof localStorage !== 'undefined') {
    let count = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LOCAL_SNAPSHOT_PREFIX)) count += 1;
      }
    } catch {
      // ignore
    }
    setStatus({ savedPanesCount: count });
    return count;
  }
  return 0;
}

function parseSnapshot(raw: string): PersistedChartSnapshot | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedChartSnapshot>;
    if (!parsed || typeof parsed !== 'object' || !parsed.chartState) return null;
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
      capturedAt: typeof parsed.capturedAt === 'number' ? parsed.capturedAt : Date.now(),
      symbol: typeof parsed.symbol === 'string' ? parsed.symbol : '',
      interval: typeof parsed.interval === 'string' ? parsed.interval : 'D',
      themeName: typeof parsed.themeName === 'string' ? parsed.themeName : null,
      chartStyle: typeof parsed.chartStyle === 'number' ? parsed.chartStyle : null,
      hasCustomScale: parsed.hasCustomScale === true,
      buildTime: typeof parsed.buildTime === 'string' ? parsed.buildTime : null,
      drawingsCount: typeof parsed.drawingsCount === 'number' ? parsed.drawingsCount : 0,
      studiesCount: typeof parsed.studiesCount === 'number' ? parsed.studiesCount : 0,
      chartState: parsed.chartState
    };
  } catch {
    return null;
  }
}

export async function loadPaneSnapshot(paneId: string): Promise<PersistedChartSnapshot | null> {
  const key = sanitizeChartPaneKey(paneId);
  const cached = memoryCache.get(key);
  if (cached) return cached;

  if (isTauri()) {
    try {
      const raw = await invoke<string | null>('chart_state_load', { paneKey: key });
      if (raw) {
        const parsed = parseSnapshot(raw);
        if (parsed) {
          memoryCache.set(key, parsed);
          return parsed;
        }
      }
      return null;
    } catch (err) {
      recordPersistenceError(`Load failed (${key}): ${String(err)}`);
      return null;
    }
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`${LOCAL_SNAPSHOT_PREFIX}${key}`);
      if (raw) {
        const parsed = parseSnapshot(raw);
        if (parsed) {
          memoryCache.set(key, parsed);
          return parsed;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export async function savePaneSnapshot(
  paneId: string,
  snapshot: PersistedChartSnapshot
): Promise<boolean> {
  if (!status.enabled) return false;
  const key = sanitizeChartPaneKey(paneId);
  memoryCache.set(key, snapshot);

  let serialized = '';
  try {
    serialized = JSON.stringify(snapshot);
  } catch (err) {
    recordPersistenceError(`Serialize failed (${key}): ${String(err)}`);
    return false;
  }

  if (isTauri()) {
    try {
      await invoke('chart_state_save', { paneKey: key, content: serialized });
    } catch (err) {
      recordPersistenceError(`Save failed (${key}): ${String(err)}`);
      return false;
    }
  } else if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`${LOCAL_SNAPSHOT_PREFIX}${key}`, serialized);
    } catch (err) {
      recordPersistenceError(`Local save failed (${key}): ${String(err)}`);
      return false;
    }
  }

  const nowIso = new Date().toISOString();
  const summary = formatSummary(snapshot);
  writeMetaToLocalStorage({
    lastSavedAt: nowIso,
    lastSavedPaneId: paneId,
    lastSavedSummary: summary
  });

  setStatus({
    lastSavedAt: nowIso,
    lastSavedPaneId: paneId,
    lastSavedSummary: summary,
    lastError: null,
    lastErrorAt: null
  });
  void refreshSavedPanesCount();
  return true;
}

export async function deletePaneSnapshot(paneId: string): Promise<void> {
  const key = sanitizeChartPaneKey(paneId);
  memoryCache.delete(key);
  if (isTauri()) {
    try {
      await invoke('chart_state_delete', { paneKey: key });
    } catch {
      // ignore
    }
  } else if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(`${LOCAL_SNAPSHOT_PREFIX}${key}`);
    } catch {
      // ignore
    }
  }
  void refreshSavedPanesCount();
}

export function registerChartFlusher(
  paneId: string,
  flusher: (reason?: string) => Promise<void>
): () => void {
  flushers.set(paneId, flusher);
  return () => {
    if (flushers.get(paneId) === flusher) {
      flushers.delete(paneId);
    }
  };
}

export async function flushAllCharts(timeoutMs = 1500, reason = 'flush'): Promise<void> {
  if (!status.enabled || flushers.size === 0) return;
  const tasks = Array.from(flushers.values()).map((fn) =>
    fn(reason).catch(() => {
      // Errors are already recorded via recordPersistenceError
    })
  );
  const allDone = Promise.all(tasks).then(() => undefined);
  const timer = new Promise<void>((resolve) => setTimeout(resolve, timeoutMs));
  await Promise.race([allDone, timer]);
}
