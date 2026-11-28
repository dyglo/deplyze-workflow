import { loadWorkspaceJson, makeWorkspaceId, saveWorkspaceJson } from '../workspace/storage';
import type { AiMemoryNote, AiTraderMandate, AiTraderMemory } from './types';

const STORAGE_KEY = 'ai_trader_memory';
const MAX_MEMORIES = 30;

export const DEFAULT_TRADER_MANDATE: AiTraderMandate = {
  maxRiskPerTradePct: 1.0,
  maxDailyLossPct: 3.0,
  minRiskReward: 1.5,
  maxCorrelatedUsdPositions: 2,
  avoidRedFolderMinutes: 30,
  preferredSessions: ['London', 'NY Overlap'],
  preferredInstruments: ['XAUUSD', 'EURUSD', 'USOIL'],
  tradingStyle: 'Intraday Swing · Institutional Flow',
  customRules: [],
  prepRightPaneMode: 'same_m15',
  watchdogEnabled: true
};

function createDefaultMemory(): AiTraderMemory {
  return {
    mandate: { ...DEFAULT_TRADER_MANDATE },
    memories: [],
    updatedAt: new Date().toISOString()
  };
}

let state: AiTraderMemory = createDefaultMemory();
let hydrated = false;
let hydrationPromise: Promise<AiTraderMemory> | null = null;
const listeners = new Set<(m: AiTraderMemory) => void>();

function emit(): void {
  const snap = getAiMemorySnapshot();
  for (const fn of listeners) fn(snap);
}

function persist(): void {
  void saveWorkspaceJson(STORAGE_KEY, state);
}

function normalizeLoaded(raw: Partial<AiTraderMemory> | null): AiTraderMemory {
  const def = createDefaultMemory();
  if (!raw || typeof raw !== 'object') return def;
  const rm: Partial<AiTraderMandate> =
    raw.mandate && typeof raw.mandate === 'object' ? raw.mandate : {};

  const mandate: AiTraderMandate = {
    maxRiskPerTradePct:
      typeof rm.maxRiskPerTradePct === 'number' && Number.isFinite(rm.maxRiskPerTradePct)
        ? Math.max(0.1, Math.min(5, rm.maxRiskPerTradePct))
        : def.mandate.maxRiskPerTradePct,
    maxDailyLossPct:
      typeof rm.maxDailyLossPct === 'number' && Number.isFinite(rm.maxDailyLossPct)
        ? Math.max(0.5, Math.min(15, rm.maxDailyLossPct))
        : def.mandate.maxDailyLossPct,
    minRiskReward:
      typeof rm.minRiskReward === 'number' && Number.isFinite(rm.minRiskReward)
        ? Math.max(0.5, Math.min(10, rm.minRiskReward))
        : def.mandate.minRiskReward,
    maxCorrelatedUsdPositions:
      typeof rm.maxCorrelatedUsdPositions === 'number' && Number.isFinite(rm.maxCorrelatedUsdPositions)
        ? Math.max(1, Math.min(6, Math.round(rm.maxCorrelatedUsdPositions)))
        : def.mandate.maxCorrelatedUsdPositions,
    avoidRedFolderMinutes:
      typeof rm.avoidRedFolderMinutes === 'number' && Number.isFinite(rm.avoidRedFolderMinutes)
        ? Math.max(0, Math.min(180, Math.round(rm.avoidRedFolderMinutes)))
        : def.mandate.avoidRedFolderMinutes,
    preferredSessions: Array.isArray(rm.preferredSessions)
      ? rm.preferredSessions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 5)
      : def.mandate.preferredSessions,
    preferredInstruments: Array.isArray(rm.preferredInstruments)
      ? rm.preferredInstruments.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 8)
      : def.mandate.preferredInstruments,
    tradingStyle:
      typeof rm.tradingStyle === 'string' && rm.tradingStyle.trim()
        ? rm.tradingStyle.trim().slice(0, 80)
        : def.mandate.tradingStyle,
    customRules: Array.isArray(rm.customRules)
      ? rm.customRules.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 10)
      : [],
    prepRightPaneMode:
      rm.prepRightPaneMode === 'top_setup_m15' ? 'top_setup_m15' : 'same_m15',
    watchdogEnabled:
      typeof rm.watchdogEnabled === 'boolean' ? rm.watchdogEnabled : true
  };

  const memories: AiMemoryNote[] = Array.isArray(raw.memories)
    ? raw.memories
        .filter((n): n is AiMemoryNote => Boolean(n && typeof n.text === 'string' && n.text.trim()))
        .slice(0, MAX_MEMORIES)
        .map((n) => ({
          id: typeof n.id === 'string' && n.id ? n.id : makeWorkspaceId('mem'),
          text: n.text.trim().slice(0, 220),
          category:
            n.category === 'lesson' || n.category === 'preference' || n.category === 'edge'
              ? n.category
              : 'rule',
          createdAt: typeof n.createdAt === 'string' && n.createdAt ? n.createdAt : def.updatedAt
        }))
    : [];

  return {
    mandate,
    memories,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : def.updatedAt
  };
}

export async function initAiMemoryStore(): Promise<AiTraderMemory> {
  if (hydrated) return getAiMemorySnapshot();
  if (!hydrationPromise) {
    hydrationPromise = loadWorkspaceJson<Partial<AiTraderMemory> | null>(STORAGE_KEY, null)
      .then((loaded) => {
        state = normalizeLoaded(loaded);
        hydrated = true;
        emit();
        return getAiMemorySnapshot();
      })
      .catch(() => {
        hydrated = true;
        return getAiMemorySnapshot();
      });
  }
  return hydrationPromise;
}

export function getAiMemorySnapshot(): AiTraderMemory {
  return JSON.parse(JSON.stringify(state)) as AiTraderMemory;
}

export function subscribeAiMemory(fn: (m: AiTraderMemory) => void): () => void {
  listeners.add(fn);
  fn(getAiMemorySnapshot());
  if (!hydrated) void initAiMemoryStore();
  return () => {
    listeners.delete(fn);
  };
}

export function updateTraderMandate(patch: Partial<AiTraderMandate>): AiTraderMemory {
  state = normalizeLoaded({
    ...state,
    mandate: {
      ...state.mandate,
      ...patch
    },
    updatedAt: new Date().toISOString()
  });
  emit();
  persist();
  return getAiMemorySnapshot();
}

export function addTraderMemory(
  text: string,
  category: AiMemoryNote['category'] = 'rule'
): AiMemoryNote | null {
  const cleaned = text.trim().slice(0, 220);
  if (!cleaned) return null;
  const dup = state.memories.find((m) => m.text.toLowerCase() === cleaned.toLowerCase());
  if (dup) return dup;
  const note: AiMemoryNote = {
    id: makeWorkspaceId('mem'),
    text: cleaned,
    category,
    createdAt: new Date().toISOString()
  };
  state = {
    ...state,
    memories: [note, ...state.memories].slice(0, MAX_MEMORIES),
    updatedAt: note.createdAt
  };
  emit();
  persist();
  return note;
}

export function removeTraderMemory(id: string): void {
  const next = state.memories.filter((m) => m.id !== id);
  if (next.length === state.memories.length) return;
  state = {
    ...state,
    memories: next,
    updatedAt: new Date().toISOString()
  };
  emit();
  persist();
}

export function restoreAiMemorySnapshot(prev: AiTraderMemory): void {
  state = normalizeLoaded(prev);
  emit();
  persist();
}
