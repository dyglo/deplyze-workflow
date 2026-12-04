import { invoke, isTauri } from '@tauri-apps/api/core';
import { replacePaneIndicators } from '../indicators/store';
import type { AppliedIndicatorInstance } from '../indicators/types';
import { loadWorkspaceJson, saveWorkspaceJson } from '../workspace/storage';

export interface CanonicalDrawingPoint {
  time: number | null;
  price: number | null;
}

export interface CanonicalDrawing {
  id: string;
  type: string;
  toolLabel: string;
  title: string;
  text: string;
  symbol: string;
  visible: boolean;
  locked: boolean;
  color: string | null;
  points: CanonicalDrawingPoint[];
}

export interface CanonicalIndicator {
  id: string;
  name: string;
  shortName: string;
  paneIndex: number;
  visible: boolean;
  inputs?: Record<string, unknown>;
}

export interface CanonicalChartObjects {
  symbol: string;
  interval: string;
  drawings: CanonicalDrawing[];
  indicators: CanonicalIndicator[];
}

export interface ChartObjectTreeItem {
  id: string;
  kind: 'drawing' | 'indicator';
  type: string;
  toolLabel: string;
  title: string;
  customTitle: string;
  text: string;
  symbol: string;
  paneIndex: number;
  visible: boolean;
  locked: boolean;
  color: string | null;
  points: CanonicalDrawingPoint[];
}

export interface ChartObjectTree {
  symbol: string;
  interval: string;
  items: ChartObjectTreeItem[];
  canonical?: CanonicalChartObjects;
}

export interface ActiveObjectTreeState {
  paneId: string | null;
  connected: boolean;
  tree: ChartObjectTree | null;
}

export type ChartObjectAction =
  | { action: 'toggleVisible' | 'setVisible'; id: string; value?: boolean }
  | { action: 'toggleLocked' | 'setLocked'; id: string; value?: boolean }
  | { action: 'rename'; id: string; value: string }
  | { action: 'delete' | 'select'; id: string }
  | { action: 'setAllDrawingsVisible' | 'setAllDrawingsLocked'; value: boolean };

export interface ChartHistoryEntry {
  versionId: string;
  capturedAt: number;
  symbol: string;
  interval: string;
  drawingsCount: number;
  studiesCount: number;
  bytes: number;
}

export interface SerializedLineToolsDTO {
  sources: Array<[string, unknown]>;
  groups: Array<[string, unknown]>;
}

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
  lineToolsDTO?: SerializedLineToolsDTO | null;
  studyTemplate?: Record<string, unknown> | null;
  canonical?: CanonicalChartObjects | null;
  customIndicators?: AppliedIndicatorInstance[] | null;
}

export function snapshotHasCustomState(
  snapshot: PersistedChartSnapshot | null | undefined
): boolean {
  if (!snapshot) return false;
  if (Array.isArray(snapshot.customIndicators) && snapshot.customIndicators.length > 0) return true;
  if (!snapshot.chartState && !snapshot.lineToolsDTO && !snapshot.studyTemplate) return false;
  if (snapshot.drawingsCount > 0 || snapshot.studiesCount > 0) return true;
  if (typeof snapshot.chartStyle === 'number' && snapshot.chartStyle !== 1) return true;
  if (snapshot.hasCustomScale === true) return true;
  return false;
}

export type PersistenceHealth = 'working' | 'initializing' | 'disabled' | 'error';

export interface ChartPersistenceStatus {
  enabled: boolean;
  syncDrawingsAcrossPanes: boolean;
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
  syncDrawingsAcrossPanes?: boolean;
  updatedAt: number;
}

interface PersistenceMeta {
  lastSavedAt: string | null;
  lastSavedPaneId: string | null;
  lastSavedSummary: string | null;
}

interface PaneSummaryInfo {
  symbol: string;
  drawings: number;
  studies: number;
  hasCustom: boolean;
}

const ENABLED_STORAGE_KEY = 'deplyzeworkflow-chart-persistence-enabled';
const SYNC_PANES_STORAGE_KEY = 'deplyzeworkflow-chart-sync-panes';
const META_STORAGE_KEY = 'deplyzeworkflow-chart-persistence-meta';
const PREFS_WORKSPACE_KEY = 'chart_persistence_prefs';
const LOCAL_SNAPSHOT_PREFIX = 'deplyzeworkflow.chart.';

const memoryCache = new Map<string, PersistedChartSnapshot>();
const connectedPanes = new Map<string, string | null>();
const paneSummaries = new Map<string, PaneSummaryInfo>();
const paneObjectTrees = new Map<string, ChartObjectTree>();
const flushers = new Map<string, (reason?: string) => Promise<void>>();
const objectActionHandlers = new Map<
  string,
  (action: ChartObjectAction) => Promise<ChartObjectTree | null>
>();
const paneRestoreHandlers = new Map<
  string,
  (snapshot: PersistedChartSnapshot) => Promise<boolean>
>();
const paneSyncReceivers = new Map<
  string,
  (symbol: string, dto: SerializedLineToolsDTO) => Promise<void>
>();

const statusListeners = new Set<(status: ChartPersistenceStatus) => void>();
const objectTreeListeners = new Set<(state: ActiveObjectTreeState) => void>();

let activePaneId: string | null = null;

function readInitialBool(key: string, defaultVal: boolean): boolean {
  if (typeof localStorage === 'undefined') return defaultVal;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultVal;
    return raw === 'true';
  } catch {
    return defaultVal;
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

const initialEnabled = readInitialBool(ENABLED_STORAGE_KEY, true);
const initialSyncPanes = readInitialBool(SYNC_PANES_STORAGE_KEY, false);
const initialMeta = readInitialMeta();

let status: ChartPersistenceStatus = {
  enabled: initialEnabled,
  syncDrawingsAcrossPanes: initialSyncPanes,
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

function extractShortSymbol(symbol: string): string {
  const clean = (symbol || '').trim();
  const idx = clean.indexOf(':');
  return (idx >= 0 ? clean.slice(idx + 1) : clean) || clean || 'Chart';
}

function normalizeSymbolKey(symbol: string): string {
  return extractShortSymbol(symbol).toUpperCase();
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
  for (const listener of statusListeners) {
    try {
      listener(status);
    } catch {
      // ignore subscriber errors
    }
  }
}

function emitActiveObjectTree(): void {
  const snapshot: ActiveObjectTreeState = {
    paneId: activePaneId,
    connected: activePaneId ? connectedPanes.has(activePaneId) : false,
    tree: activePaneId ? (paneObjectTrees.get(activePaneId) ?? null) : null
  };
  for (const listener of objectTreeListeners) {
    try {
      listener(snapshot);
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

function computeAggregateSummary(fallbackPaneId: string, fallbackSnap: PersistedChartSnapshot): string {
  // Prefer the active pane if it has custom drawings/indicators; otherwise sum across all non-empty panes
  const activeSummary = activePaneId ? paneSummaries.get(activePaneId) : undefined;
  if (activeSummary && (activeSummary.drawings > 0 || activeSummary.studies > 0)) {
    const d = activeSummary.drawings;
    const s = activeSummary.studies;
    return `${d} drawing${d === 1 ? '' : 's'}, ${s} indicator${s === 1 ? '' : 's'} · ${extractShortSymbol(activeSummary.symbol)}`;
  }

  let totalDrawings = 0;
  let totalStudies = 0;
  let nonEmptyPanes = 0;
  let singleSymbol = '';
  for (const info of paneSummaries.values()) {
    if (info.drawings > 0 || info.studies > 0) {
      totalDrawings += info.drawings;
      totalStudies += info.studies;
      nonEmptyPanes += 1;
      singleSymbol = info.symbol;
    }
  }
  if (nonEmptyPanes === 1) {
    return `${totalDrawings} drawing${totalDrawings === 1 ? '' : 's'}, ${totalStudies} indicator${totalStudies === 1 ? '' : 's'} · ${extractShortSymbol(singleSymbol)}`;
  }
  if (nonEmptyPanes > 1) {
    return `${totalDrawings} drawing${totalDrawings === 1 ? '' : 's'}, ${totalStudies} indicator${totalStudies === 1 ? '' : 's'} (${nonEmptyPanes} charts)`;
  }

  const d = fallbackSnap.drawingsCount;
  const s = fallbackSnap.studiesCount;
  const sym = paneSummaries.get(fallbackPaneId)?.symbol || fallbackSnap.symbol;
  return `${d} drawing${d === 1 ? '' : 's'}, ${s} indicator${s === 1 ? '' : 's'} · ${extractShortSymbol(sym)}`;
}

export function isChartPersistenceEnabled(): boolean {
  return status.enabled;
}

export function isCrossPaneSyncEnabled(): boolean {
  return status.syncDrawingsAcrossPanes;
}

export function getChartPersistenceStatus(): ChartPersistenceStatus {
  return status;
}

export function subscribeChartPersistenceStatus(
  listener: (next: ChartPersistenceStatus) => void
): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => {
    statusListeners.delete(listener);
  };
}

export function setActiveChartPaneId(paneId: string | null): void {
  if (activePaneId === paneId) return;
  activePaneId = paneId;
  emitActiveObjectTree();
}

export function getActiveChartPaneId(): string | null {
  return activePaneId;
}

export function subscribeActiveObjectTree(
  listener: (state: ActiveObjectTreeState) => void
): () => void {
  objectTreeListeners.add(listener);
  listener({
    paneId: activePaneId,
    connected: activePaneId ? connectedPanes.has(activePaneId) : false,
    tree: activePaneId ? (paneObjectTrees.get(activePaneId) ?? null) : null
  });
  return () => {
    objectTreeListeners.delete(listener);
  };
}

export function updatePaneObjectTree(paneId: string, tree: ChartObjectTree | null): void {
  if (tree) {
    paneObjectTrees.set(paneId, tree);
    const drawings = tree.items.filter((i) => i.kind === 'drawing').length;
    const studies = tree.items.filter((i) => i.kind === 'indicator').length;
    paneSummaries.set(paneId, {
      symbol: tree.symbol,
      drawings,
      studies,
      hasCustom: drawings > 0 || studies > 0
    });
  } else {
    paneObjectTrees.delete(paneId);
  }
  if (paneId === activePaneId) {
    emitActiveObjectTree();
  }
}

export function registerPaneObjectActionHandler(
  paneId: string,
  handler: (action: ChartObjectAction) => Promise<ChartObjectTree | null>
): () => void {
  objectActionHandlers.set(paneId, handler);
  return () => {
    if (objectActionHandlers.get(paneId) === handler) {
      objectActionHandlers.delete(paneId);
    }
  };
}

export async function dispatchActiveObjectAction(
  action: ChartObjectAction
): Promise<ChartObjectTree | null> {
  if (!activePaneId) return null;
  const handler = objectActionHandlers.get(activePaneId);
  if (!handler) return null;
  const nextTree = await handler(action);
  if (nextTree) {
    updatePaneObjectTree(activePaneId, nextTree);
  }
  return nextTree;
}

export function registerPaneRestoreHandler(
  paneId: string,
  handler: (snapshot: PersistedChartSnapshot) => Promise<boolean>
): () => void {
  paneRestoreHandlers.set(paneId, handler);
  return () => {
    if (paneRestoreHandlers.get(paneId) === handler) {
      paneRestoreHandlers.delete(paneId);
    }
  };
}

export function registerPaneSyncReceiver(
  paneId: string,
  receiver: (symbol: string, dto: SerializedLineToolsDTO) => Promise<void>
): () => void {
  paneSyncReceivers.set(paneId, receiver);
  return () => {
    if (paneSyncReceivers.get(paneId) === receiver) {
      paneSyncReceivers.delete(paneId);
    }
  };
}

function broadcastDrawingsToSiblingPanes(
  sourcePaneId: string,
  symbol: string,
  dto: SerializedLineToolsDTO | null | undefined
): void {
  if (!status.syncDrawingsAcrossPanes || !dto || !symbol) return;
  for (const [paneId, receiver] of paneSyncReceivers.entries()) {
    if (paneId === sourcePaneId) continue;
    void receiver(symbol, dto).catch(() => {
      // non-fatal sibling sync error
    });
  }
}

export function getActivePaneCanonicalObjects(): CanonicalChartObjects | null {
  if (activePaneId) {
    const live = paneObjectTrees.get(activePaneId)?.canonical;
    if (live) return live;
    const cached = memoryCache.get(sanitizeChartPaneKey(activePaneId))?.canonical;
    if (cached) return cached;
  }
  return null;
}

export function getCanonicalObjectsForSymbol(symbol: string): CanonicalChartObjects | null {
  const target = normalizeSymbolKey(symbol);
  if (!target) return getActivePaneCanonicalObjects();

  if (activePaneId) {
    const activeTree = paneObjectTrees.get(activePaneId);
    if (activeTree?.canonical && normalizeSymbolKey(activeTree.symbol) === target) {
      return activeTree.canonical;
    }
  }
  for (const tree of paneObjectTrees.values()) {
    if (tree.canonical && normalizeSymbolKey(tree.symbol) === target) {
      return tree.canonical;
    }
  }
  for (const snap of memoryCache.values()) {
    if (snap.canonical && normalizeSymbolKey(snap.symbol) === target) {
      return snap.canonical;
    }
  }
  return getActivePaneCanonicalObjects();
}

export async function hydrateChartPersistencePrefs(): Promise<void> {
  const disk = await loadWorkspaceJson<Partial<PersistencePrefs> | null>(PREFS_WORKSPACE_KEY, null);
  if (disk && typeof disk.enabled === 'boolean') {
    const syncPanes =
      typeof disk.syncDrawingsAcrossPanes === 'boolean'
        ? disk.syncDrawingsAcrossPanes
        : status.syncDrawingsAcrossPanes;
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(ENABLED_STORAGE_KEY, disk.enabled ? 'true' : 'false');
        localStorage.setItem(SYNC_PANES_STORAGE_KEY, syncPanes ? 'true' : 'false');
      } catch {
        // ignore
      }
    }
    setStatus({
      enabled: disk.enabled,
      syncDrawingsAcrossPanes: syncPanes,
      lastError: disk.enabled ? status.lastError : null
    });
  } else {
    void saveWorkspaceJson<PersistencePrefs>(PREFS_WORKSPACE_KEY, {
      enabled: status.enabled,
      syncDrawingsAcrossPanes: status.syncDrawingsAcrossPanes,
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
    syncDrawingsAcrossPanes: status.syncDrawingsAcrossPanes,
    updatedAt: Date.now()
  });
  setStatus({
    enabled,
    lastError: enabled ? status.lastError : null
  });
}

export function setCrossPaneSyncEnabled(enabled: boolean): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SYNC_PANES_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore
    }
  }
  void saveWorkspaceJson<PersistencePrefs>(PREFS_WORKSPACE_KEY, {
    enabled: status.enabled,
    syncDrawingsAcrossPanes: enabled,
    updatedAt: Date.now()
  });
  setStatus({ syncDrawingsAcrossPanes: enabled });
}

export function registerConnectedPane(paneId: string, buildTime?: string | null): void {
  connectedPanes.set(paneId, buildTime ?? null);
  setStatus({
    connectedPanes: connectedPanes.size,
    tvBuildTime: buildTime ?? status.tvBuildTime,
    lastError: null
  });
  if (paneId === activePaneId) {
    emitActiveObjectTree();
  }
}

export function unregisterConnectedPane(paneId: string): void {
  connectedPanes.delete(paneId);
  paneObjectTrees.delete(paneId);
  setStatus({
    connectedPanes: connectedPanes.size
  });
  if (paneId === activePaneId) {
    emitActiveObjectTree();
  }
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
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (!parsed.chartState && !parsed.lineToolsDTO && !parsed.studyTemplate)
    ) {
      return null;
    }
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
      chartState: (parsed.chartState ?? {}) as Record<string, unknown>,
      lineToolsDTO: parsed.lineToolsDTO ?? null,
      studyTemplate: parsed.studyTemplate ?? null,
      canonical: parsed.canonical ?? null,
      customIndicators: Array.isArray(parsed.customIndicators) ? parsed.customIndicators : null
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
          paneSummaries.set(paneId, {
            symbol: parsed.symbol,
            drawings: parsed.drawingsCount,
            studies: parsed.studiesCount,
            hasCustom: snapshotHasCustomState(parsed)
          });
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
  snapshot: PersistedChartSnapshot,
  options?: { broadcastSync?: boolean }
): Promise<boolean> {
  if (!status.enabled) return false;
  const key = sanitizeChartPaneKey(paneId);
  memoryCache.set(key, snapshot);
  paneSummaries.set(paneId, {
    symbol: snapshot.symbol,
    drawings: snapshot.drawingsCount,
    studies: snapshot.studiesCount,
    hasCustom: snapshotHasCustomState(snapshot)
  });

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
  const summary = computeAggregateSummary(paneId, snapshot);
  writeMetaToLocalStorage({
    lastSavedAt: nowIso,
    lastSavedPaneId: activePaneId || paneId,
    lastSavedSummary: summary
  });

  setStatus({
    lastSavedAt: nowIso,
    lastSavedPaneId: activePaneId || paneId,
    lastSavedSummary: summary,
    lastError: null,
    lastErrorAt: null
  });
  void refreshSavedPanesCount();

  if (options?.broadcastSync !== false && snapshot.lineToolsDTO) {
    broadcastDrawingsToSiblingPanes(paneId, snapshot.symbol, snapshot.lineToolsDTO);
  }
  return true;
}

export async function deletePaneSnapshot(paneId: string): Promise<void> {
  const key = sanitizeChartPaneKey(paneId);
  memoryCache.delete(key);
  paneSummaries.delete(paneId);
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

export async function listPaneHistory(paneId: string): Promise<ChartHistoryEntry[]> {
  if (!isTauri()) return [];
  const key = sanitizeChartPaneKey(paneId);
  try {
    const list = await invoke<ChartHistoryEntry[]>('chart_state_history_list', { paneKey: key });
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function listActivePaneHistory(): Promise<{
  paneId: string | null;
  entries: ChartHistoryEntry[];
}> {
  if (!activePaneId) return { paneId: null, entries: [] };
  const entries = await listPaneHistory(activePaneId);
  return { paneId: activePaneId, entries };
}

export async function restorePaneHistoryVersion(
  paneId: string,
  versionId: string
): Promise<boolean> {
  if (!isTauri()) return false;
  const key = sanitizeChartPaneKey(paneId);
  try {
    const raw = await invoke<string | null>('chart_state_history_load', {
      paneKey: key,
      versionId
    });
    if (!raw) return false;
    const snap = parseSnapshot(raw);
    if (!snap) return false;
    const restorer = paneRestoreHandlers.get(paneId);
    if (!restorer) return false;
    const ok = await restorer(snap);
    if (ok) {
      if (Array.isArray(snap.customIndicators)) {
        replacePaneIndicators(paneId, snap.customIndicators);
      }
      await savePaneSnapshot(paneId, snap, { broadcastSync: false });
    }
    return ok;
  } catch (err) {
    recordPersistenceError(`History restore failed: ${String(err)}`);
    return false;
  }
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
