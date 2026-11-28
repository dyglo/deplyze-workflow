import { normalizeSymbolKey } from '../paper/instruments';
import { normalizeSymbolInput } from '../watchlist/store';
import { loadWorkspaceJson, makeWorkspaceId, saveWorkspaceJson } from '../workspace/storage';
import type { AiChartLevel, AiLevelKind } from './types';

const STORAGE_KEY = 'ai_chart_levels';
const MAX_LEVELS_PER_SYMBOL = 14;

export interface AiChartLevelsState {
  bySymbol: Record<string, AiChartLevel[]>;
  hiddenSymbols: Record<string, boolean>;
  updatedAt: string;
}

function createDefaultLevelsState(): AiChartLevelsState {
  return {
    bySymbol: {},
    hiddenSymbols: {},
    updatedAt: new Date().toISOString()
  };
}

let state: AiChartLevelsState = createDefaultLevelsState();
let hydrated = false;
let hydrationPromise: Promise<AiChartLevelsState> | null = null;
const listeners = new Set<(s: AiChartLevelsState) => void>();

function emit(): void {
  const snap = getAiLevelsSnapshot();
  for (const fn of listeners) fn(snap);
}

function persist(): void {
  void saveWorkspaceJson(STORAGE_KEY, state);
}

export async function initAiLevelsStore(): Promise<AiChartLevelsState> {
  if (hydrated) return getAiLevelsSnapshot();
  if (!hydrationPromise) {
    hydrationPromise = loadWorkspaceJson<Partial<AiChartLevelsState> | null>(STORAGE_KEY, null)
      .then((loaded) => {
        if (loaded && typeof loaded === 'object') {
          state = {
            bySymbol: loaded.bySymbol && typeof loaded.bySymbol === 'object' ? loaded.bySymbol : {},
            hiddenSymbols:
              loaded.hiddenSymbols && typeof loaded.hiddenSymbols === 'object'
                ? loaded.hiddenSymbols
                : {},
            updatedAt:
              typeof loaded.updatedAt === 'string' && loaded.updatedAt
                ? loaded.updatedAt
                : new Date().toISOString()
          };
        }
        hydrated = true;
        emit();
        return getAiLevelsSnapshot();
      })
      .catch(() => {
        hydrated = true;
        return getAiLevelsSnapshot();
      });
  }
  return hydrationPromise;
}

export function getAiLevelsSnapshot(): AiChartLevelsState {
  return JSON.parse(JSON.stringify(state)) as AiChartLevelsState;
}

export function subscribeAiLevels(fn: (s: AiChartLevelsState) => void): () => void {
  listeners.add(fn);
  fn(getAiLevelsSnapshot());
  if (!hydrated) void initAiLevelsStore();
  return () => {
    listeners.delete(fn);
  };
}

export function getSymbolAiLevels(symbol: string): AiChartLevel[] {
  const key = normalizeSymbolKey(symbol);
  if (!key) return [];
  return state.bySymbol[key] ? [...state.bySymbol[key]] : [];
}

export function setSymbolAiLevels(
  symbol: string,
  levels: Array<{
    price: number;
    zoneLow?: number | null;
    zoneHigh?: number | null;
    kind: AiLevelKind;
    label: string;
    note?: string;
  }>,
  mode: 'replace' | 'append' | 'clear' = 'replace'
): AiChartLevel[] {
  const norm = normalizeSymbolInput(symbol);
  const key = normalizeSymbolKey(norm.symbol || symbol);
  if (!key) return [];

  const nowIso = new Date().toISOString();
  if (mode === 'clear') {
    const nextBy = { ...state.bySymbol };
    delete nextBy[key];
    const nextHidden = { ...state.hiddenSymbols };
    delete nextHidden[key];
    state = { bySymbol: nextBy, hiddenSymbols: nextHidden, updatedAt: nowIso };
    emit();
    persist();
    return [];
  }

  const created: AiChartLevel[] = levels
    .filter((l) => typeof l.price === 'number' && Number.isFinite(l.price) && l.price > 0)
    .map((l) => ({
      id: makeWorkspaceId('lvl'),
      symbol: norm.symbol,
      shortName: norm.shortName,
      price: l.price,
      zoneLow: typeof l.zoneLow === 'number' && Number.isFinite(l.zoneLow) ? l.zoneLow : null,
      zoneHigh: typeof l.zoneHigh === 'number' && Number.isFinite(l.zoneHigh) ? l.zoneHigh : null,
      kind: l.kind,
      label: l.label.trim().slice(0, 42) || l.kind.toUpperCase(),
      note: l.note?.trim().slice(0, 120),
      createdAt: nowIso
    }));

  const prevList = state.bySymbol[key] ?? [];
  const nextList =
    mode === 'append'
      ? [...prevList, ...created].slice(-MAX_LEVELS_PER_SYMBOL)
      : created.slice(0, MAX_LEVELS_PER_SYMBOL);

  const nextHidden = { ...state.hiddenSymbols };
  delete nextHidden[key]; // Reveal immediately when AI plots new levels

  state = {
    bySymbol: { ...state.bySymbol, [key]: nextList },
    hiddenSymbols: nextHidden,
    updatedAt: nowIso
  };
  emit();
  persist();
  return nextList;
}

export function removeAiLevel(symbol: string, levelId: string): void {
  const key = normalizeSymbolKey(symbol);
  const prev = state.bySymbol[key];
  if (!prev) return;
  const next = prev.filter((l) => l.id !== levelId);
  const nextBy = { ...state.bySymbol };
  if (next.length === 0) {
    delete nextBy[key];
  } else {
    nextBy[key] = next;
  }
  state = { ...state, bySymbol: nextBy, updatedAt: new Date().toISOString() };
  emit();
  persist();
}

export function clearSymbolAiLevels(symbol: string): void {
  setSymbolAiLevels(symbol, [], 'clear');
}

export function toggleSymbolLevelsVisible(symbol: string): boolean {
  const key = normalizeSymbolKey(symbol);
  if (!key) return true;
  const nextHidden = !Boolean(state.hiddenSymbols[key]);
  state = {
    ...state,
    hiddenSymbols: { ...state.hiddenSymbols, [key]: nextHidden },
    updatedAt: new Date().toISOString()
  };
  emit();
  persist();
  return !nextHidden;
}

export function restoreAiLevelsSnapshot(prev: AiChartLevelsState): void {
  state = JSON.parse(JSON.stringify(prev)) as AiChartLevelsState;
  emit();
  persist();
}
