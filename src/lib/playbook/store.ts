import { markdownToCleanText } from '../ai/markdown';
import { deleteImageFile, saveImageFromBlob } from '../notes/api';
import { todayNairobiIso, type Note, type NoteAttachment } from '../notes/types';
import { loadWorkspaceJson, makeWorkspaceId, saveWorkspaceJson } from '../workspace/storage';

export type PlaybookGrade = string;
export type GradeTone = 'emerald' | 'blue' | 'amber' | 'rose' | 'neutral';
export type PlaybookOutcome = 'Win' | 'Loss' | 'BE' | 'Missed';
export type JournalDirection = 'long' | 'short';
export type JournalDayStatus = 'traded' | 'none' | 'holiday';

export interface GradeDefinition {
  id: string;
  label: string;
  description: string;
  tone?: GradeTone;
}

export const DEFAULT_GRADE_DEFINITIONS: GradeDefinition[] = [
  {
    id: 'grade-aplus',
    label: 'A+',
    description: 'Textbook setup; all strategy rules & confluences aligned',
    tone: 'emerald'
  },
  {
    id: 'grade-a',
    label: 'A',
    description: 'Strong setup; minor deviation or slight timing imperfection',
    tone: 'blue'
  },
  {
    id: 'grade-b',
    label: 'B',
    description: 'Valid setup; partial confluence or moderate conviction',
    tone: 'amber'
  },
  {
    id: 'grade-c',
    label: 'C',
    description: 'Marginal or off-plan trade; low quality or rule slip',
    tone: 'rose'
  }
];

export interface JournalTimeframeScreenshots {
  htf: NoteAttachment | null;
  mtf: NoteAttachment | null;
  ltf: NoteAttachment | null;
}

export interface JournalDayOverride {
  date: string; // YYYY-MM-DD
  status: 'none' | 'holiday';
  note?: string;
  updatedAt: string;
}

export const DEFAULT_SETUP_TYPES: string[] = [
  'CHoCH Reversal',
  'Liquidity Sweep',
  'Break & Retest',
  'Demand/Supply Tap'
];

export interface PlaybookEntry {
  id: string;
  title: string;
  symbol: string;
  fullSymbol: string;
  assetCategory?: string;
  date: string; // YYYY-MM-DD
  setupType: string;
  grade: PlaybookGrade;
  outcome: PlaybookOutcome;
  rMultiple: number | null;
  direction?: JournalDirection;
  entryPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  pnlUsd?: number | null;
  tradesCount?: number;
  winRatePct?: number | null;
  timeframeScreenshots?: JournalTimeframeScreenshots;
  notes: string;
  attachments: NoteAttachment[];
  sourceNoteId?: string;
  sourcePaperTradeId?: string;
  sourceKind?: 'manual' | 'note' | 'ai' | 'paper';
  simulated?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlaybookState {
  entries: PlaybookEntry[];
  customSetupTypes: string[];
  dayOverrides?: Record<string, JournalDayOverride>;
  defaultGrades?: GradeDefinition[];
  strategyGrades?: Record<string, GradeDefinition[]>;
}

export interface PlaybookEdgeSummary {
  totalLogged: number;
  resolvedCount: number;
  winRatePct: number | null;
  totalR: number | null;
  rCount: number;
  bestSetup: string | null;
}

const STORAGE_KEY = 'playbook';

let storeState: PlaybookState = {
  entries: [],
  customSetupTypes: [],
  dayOverrides: {},
  defaultGrades: DEFAULT_GRADE_DEFINITIONS.map((g) => ({ ...g })),
  strategyGrades: {}
};
let hydrated = false;
let hydrationPromise: Promise<PlaybookState> | null = null;
const listeners = new Set<(s: PlaybookState) => void>();

function emit() {
  for (const fn of listeners) fn(storeState);
}

function normalizeNullableNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function normalizeTimeframeScreenshots(
  raw: Partial<JournalTimeframeScreenshots> | undefined
): JournalTimeframeScreenshots | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const htf = raw.htf && typeof raw.htf.filename === 'string' ? raw.htf : null;
  const mtf = raw.mtf && typeof raw.mtf.filename === 'string' ? raw.mtf : null;
  const ltf = raw.ltf && typeof raw.ltf.filename === 'string' ? raw.ltf : null;
  if (!htf && !mtf && !ltf) return undefined;
  return { htf, mtf, ltf };
}

export function normalizeStrategyKey(setupType: string): string {
  return setupType.trim().toLowerCase();
}

function isValidGradeTone(val: unknown): val is GradeTone {
  return (
    val === 'emerald' ||
    val === 'blue' ||
    val === 'amber' ||
    val === 'rose' ||
    val === 'neutral'
  );
}

export function inferGradeTone(label: string): GradeTone {
  const norm = label.trim().toUpperCase();
  if (norm === 'A+' || norm === 'S' || norm === 'S+') return 'emerald';
  if (norm === 'A' || norm === 'A-') return 'blue';
  if (norm === 'B+' || norm === 'B' || norm === 'B-') return 'amber';
  if (norm === 'C' || norm === 'C-' || norm === 'D' || norm === 'F' || norm === 'MISTAKE') {
    return 'rose';
  }
  return 'neutral';
}

function normalizeGradeList(raw: unknown): GradeDefinition[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GradeDefinition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<GradeDefinition>;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 20) : '';
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : makeWorkspaceId('grd'),
      label,
      description: typeof rec.description === 'string' ? rec.description.trim().slice(0, 140) : '',
      tone: isValidGradeTone(rec.tone) ? rec.tone : inferGradeTone(label)
    });
  }
  return out;
}

function normalizeStrategyGradesMap(
  raw: unknown
): Record<string, GradeDefinition[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, GradeDefinition[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = normalizeStrategyKey(k);
    if (!cleanKey) continue;
    const list = normalizeGradeList(v);
    if (list.length > 0) {
      out[cleanKey] = list;
    }
  }
  return out;
}

function normalizeEntry(raw: Partial<PlaybookEntry>): PlaybookEntry {
  const nowIso = new Date().toISOString();
  const rawGrade = typeof raw.grade === 'string' ? raw.grade.trim() : '';
  const grade: PlaybookGrade = rawGrade.length > 0 ? rawGrade.slice(0, 24) : 'A+';
  const outcome: PlaybookOutcome =
    raw.outcome === 'Win' ||
    raw.outcome === 'Loss' ||
    raw.outcome === 'BE' ||
    raw.outcome === 'Missed'
      ? raw.outcome
      : 'Win';
  const rMultiple = normalizeNullableNumber(raw.rMultiple);
  const pnlUsd = normalizeNullableNumber(raw.pnlUsd);
  const entryPrice = normalizeNullableNumber(raw.entryPrice);
  const stopLoss = normalizeNullableNumber(raw.stopLoss);
  const takeProfit = normalizeNullableNumber(raw.takeProfit);
  const winRatePct = normalizeNullableNumber(raw.winRatePct);
  const tradesCount =
    typeof raw.tradesCount === 'number' && Number.isFinite(raw.tradesCount) && raw.tradesCount > 0
      ? Math.round(raw.tradesCount)
      : undefined;
  const direction: JournalDirection | undefined =
    raw.direction === 'long' || raw.direction === 'short' ? raw.direction : undefined;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : makeWorkspaceId('pb'),
    title: typeof raw.title === 'string' ? raw.title : '',
    symbol: typeof raw.symbol === 'string' && raw.symbol ? raw.symbol : 'XAUUSD',
    fullSymbol: typeof raw.fullSymbol === 'string' && raw.fullSymbol ? raw.fullSymbol : 'OANDA:XAUUSD',
    assetCategory: typeof raw.assetCategory === 'string' && raw.assetCategory ? raw.assetCategory : undefined,
    date: typeof raw.date === 'string' && raw.date ? raw.date : todayNairobiIso(),
    setupType: typeof raw.setupType === 'string' ? raw.setupType : '',
    grade,
    outcome,
    rMultiple,
    direction,
    entryPrice,
    stopLoss,
    takeProfit,
    pnlUsd,
    tradesCount,
    winRatePct,
    timeframeScreenshots: normalizeTimeframeScreenshots(raw.timeframeScreenshots),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    attachments: Array.isArray(raw.attachments) ? raw.attachments : [],
    sourceNoteId: typeof raw.sourceNoteId === 'string' ? raw.sourceNoteId : undefined,
    sourcePaperTradeId:
      typeof raw.sourcePaperTradeId === 'string' ? raw.sourcePaperTradeId : undefined,
    sourceKind:
      raw.sourceKind === 'note' ||
      raw.sourceKind === 'ai' ||
      raw.sourceKind === 'manual' ||
      raw.sourceKind === 'paper'
        ? raw.sourceKind
        : 'manual',
    simulated: raw.simulated === true || raw.sourceKind === 'paper',
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : nowIso,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : nowIso
  };
}

export async function initPlaybookStore(): Promise<PlaybookState> {
  if (hydrated) return storeState;
  if (!hydrationPromise) {
    hydrationPromise = loadWorkspaceJson<PlaybookState>(STORAGE_KEY, {
      entries: [],
      customSetupTypes: [],
      dayOverrides: {}
    })
      .then((loaded) => {
        const diskEntries = Array.isArray(loaded?.entries)
          ? loaded.entries.map((e) => normalizeEntry(e))
          : [];
        const diskCustom = Array.isArray(loaded?.customSetupTypes)
          ? loaded.customSetupTypes.filter((t) => typeof t === 'string' && t.trim().length > 0)
          : [];
        const diskOverrides: Record<string, JournalDayOverride> =
          loaded?.dayOverrides && typeof loaded.dayOverrides === 'object'
            ? { ...loaded.dayOverrides }
            : {};
        const diskDefaultGrades = normalizeGradeList(loaded?.defaultGrades);
        const diskStrategyGrades = normalizeStrategyGradesMap(loaded?.strategyGrades);

        // Merge any entries added in memory before hydration resolved
        const memIds = new Set(storeState.entries.map((e) => e.id));
        const mergedEntries = [
          ...storeState.entries,
          ...diskEntries.filter((e) => !memIds.has(e.id))
        ];
        const mergedCustom = Array.from(
          new Set([...storeState.customSetupTypes, ...diskCustom])
        );
        const mergedOverrides = {
          ...diskOverrides,
          ...(storeState.dayOverrides ?? {})
        };

        storeState = {
          entries: mergedEntries,
          customSetupTypes: mergedCustom,
          dayOverrides: mergedOverrides,
          defaultGrades:
            diskDefaultGrades.length > 0
              ? diskDefaultGrades
              : DEFAULT_GRADE_DEFINITIONS.map((g) => ({ ...g })),
          strategyGrades: {
            ...diskStrategyGrades,
            ...(storeState.strategyGrades ?? {})
          }
        };
        hydrated = true;
        emit();
        return storeState;
      })
      .catch(() => {
        hydrated = true;
        return storeState;
      });
  }
  return hydrationPromise;
}

export async function loadPlaybookState(): Promise<PlaybookState> {
  return initPlaybookStore();
}

export function getPlaybookSnapshot(): PlaybookState {
  return storeState;
}

export function subscribePlaybook(fn: (s: PlaybookState) => void): () => void {
  listeners.add(fn);
  fn(storeState);
  if (!hydrated) void initPlaybookStore();
  return () => {
    listeners.delete(fn);
  };
}

function commit(next: PlaybookState) {
  storeState = next;
  emit();
  void saveWorkspaceJson(STORAGE_KEY, storeState);
}

export function getAllSetupTypes(state: PlaybookState): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of [...DEFAULT_SETUP_TYPES, ...state.customSetupTypes]) {
    const clean = name.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  for (const entry of state.entries) {
    const clean = entry.setupType.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function addCustomSetupType(name: string): string {
  const clean = name.trim().slice(0, 36);
  if (!clean) return '';
  const all = getAllSetupTypes(storeState);
  const existing = all.find((t) => t.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  commit({
    ...storeState,
    customSetupTypes: [...storeState.customSetupTypes, clean]
  });
  return clean;
}

export function upsertPlaybookEntry(entry: PlaybookEntry): void {
  const normalized = normalizeEntry(entry);
  const exists = storeState.entries.some((e) => e.id === normalized.id);
  const entries = exists
    ? storeState.entries.map((e) => (e.id === normalized.id ? normalized : e))
    : [normalized, ...storeState.entries];
  commit({ ...storeState, entries });
}

export function getDefaultGrades(state: PlaybookState = storeState): GradeDefinition[] {
  const list = state.defaultGrades;
  if (Array.isArray(list) && list.length > 0) return list;
  return DEFAULT_GRADE_DEFINITIONS;
}

export function hasCustomGradesForStrategy(
  state: PlaybookState,
  setupType: string | undefined
): boolean {
  const key = normalizeStrategyKey(setupType ?? '');
  if (!key) return false;
  const list = state.strategyGrades?.[key];
  return Array.isArray(list) && list.length > 0;
}

export function getGradesForStrategy(
  state: PlaybookState,
  setupType?: string
): GradeDefinition[] {
  const key = normalizeStrategyKey(setupType ?? '');
  if (key) {
    const custom = state.strategyGrades?.[key];
    if (Array.isArray(custom) && custom.length > 0) return custom;
  }
  return getDefaultGrades(state);
}

export function findGradeDefinition(
  state: PlaybookState,
  gradeLabel: string,
  setupType?: string
): GradeDefinition | null {
  const target = gradeLabel.trim().toLowerCase();
  if (!target) return null;

  if (setupType) {
    const stratHit = getGradesForStrategy(state, setupType).find(
      (g) => g.label.trim().toLowerCase() === target
    );
    if (stratHit) return stratHit;
  }

  const defHit = getDefaultGrades(state).find((g) => g.label.trim().toLowerCase() === target);
  if (defHit) return defHit;

  if (state.strategyGrades) {
    for (const list of Object.values(state.strategyGrades)) {
      const hit = list.find((g) => g.label.trim().toLowerCase() === target);
      if (hit) return hit;
    }
  }
  return null;
}

export function getGradeTone(
  state: PlaybookState,
  gradeLabel: string,
  setupType?: string
): GradeTone {
  const def = findGradeDefinition(state, gradeLabel, setupType);
  if (def?.tone) return def.tone;
  return inferGradeTone(gradeLabel);
}

export function getAllKnownGradeLabels(
  state: PlaybookState,
  entries: PlaybookEntry[] = state.entries,
  setupType?: string
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };

  if (setupType && setupType !== 'all') {
    for (const g of getGradesForStrategy(state, setupType)) push(g.label);
  } else {
    for (const g of getDefaultGrades(state)) push(g.label);
    if (state.strategyGrades) {
      for (const list of Object.values(state.strategyGrades)) {
        for (const g of list) push(g.label);
      }
    }
  }

  for (const e of entries) {
    if (
      setupType &&
      setupType !== 'all' &&
      normalizeStrategyKey(e.setupType) !== normalizeStrategyKey(setupType)
    ) {
      continue;
    }
    push(e.grade);
  }
  return out;
}

export function setDefaultGrades(grades: GradeDefinition[]): void {
  const normalized = normalizeGradeList(grades);
  if (normalized.length === 0) return;
  commit({
    ...storeState,
    defaultGrades: normalized
  });
}

export function setStrategyGrades(setupType: string, grades: GradeDefinition[]): void {
  const key = normalizeStrategyKey(setupType);
  if (!key) {
    setDefaultGrades(grades);
    return;
  }
  const normalized = normalizeGradeList(grades);
  if (normalized.length === 0) return;
  const nextMap = { ...(storeState.strategyGrades ?? {}), [key]: normalized };
  commit({
    ...storeState,
    strategyGrades: nextMap
  });
}

export function resetStrategyGrades(setupType: string): void {
  const key = normalizeStrategyKey(setupType);
  if (!key || !storeState.strategyGrades || !storeState.strategyGrades[key]) return;
  const nextMap = { ...storeState.strategyGrades };
  delete nextMap[key];
  commit({
    ...storeState,
    strategyGrades: nextMap
  });
}

export function isImageReferencedByPlaybook(
  filename: string,
  excludeEntryId?: string
): boolean {
  if (!filename) return false;
  for (const entry of storeState.entries) {
    if (excludeEntryId && entry.id === excludeEntryId) continue;
    const slots = entry.timeframeScreenshots;
    if (
      slots?.htf?.filename === filename ||
      slots?.mtf?.filename === filename ||
      slots?.ltf?.filename === filename
    ) {
      return true;
    }
    if (entry.attachments?.some((a) => a.filename === filename)) {
      return true;
    }
  }
  return false;
}

export function deletePlaybookEntry(id: string): void {
  const target = storeState.entries.find((e) => e.id === id);
  const nextEntries = storeState.entries.filter((e) => e.id !== id);
  commit({
    ...storeState,
    entries: nextEntries
  });

  if (target && target.sourceKind !== 'note' && !target.sourceNoteId) {
    const filenames = new Set<string>();
    const slots = target.timeframeScreenshots;
    if (slots?.htf?.filename) filenames.add(slots.htf.filename);
    if (slots?.mtf?.filename) filenames.add(slots.mtf.filename);
    if (slots?.ltf?.filename) filenames.add(slots.ltf.filename);
    for (const a of target.attachments ?? []) {
      if (a.filename) filenames.add(a.filename);
    }
    for (const fn of filenames) {
      if (!isImageReferencedByPlaybook(fn, id)) {
        void deleteImageFile(fn).catch(() => {
          // ignore
        });
      }
    }
  }
}

export function setJournalDayOverride(
  date: string,
  status: 'none' | 'holiday',
  note?: string
): void {
  const nextOverrides = { ...(storeState.dayOverrides ?? {}) };
  nextOverrides[date] = {
    date,
    status,
    note: note?.trim() || (status === 'holiday' ? 'Market Closed' : undefined),
    updatedAt: new Date().toISOString()
  };
  commit({
    ...storeState,
    dayOverrides: nextOverrides
  });
}

export function clearJournalDayOverride(date: string): void {
  if (!storeState.dayOverrides || !storeState.dayOverrides[date]) return;
  const nextOverrides = { ...storeState.dayOverrides };
  delete nextOverrides[date];
  commit({
    ...storeState,
    dayOverrides: nextOverrides
  });
}

export function hasPlaybookEntryForNote(noteId: string): boolean {
  return storeState.entries.some((e) => e.sourceNoteId === noteId);
}

export async function saveNoteToPlaybook(note: Note): Promise<PlaybookEntry> {
  await initPlaybookStore();
  const nowIso = new Date().toISOString();
  const existing = storeState.entries.find((e) => e.sourceNoteId === note.id);
  const entry: PlaybookEntry = existing
    ? {
        ...existing,
        title: note.title.trim() || existing.title || `${note.symbol} Setup`,
        symbol: note.symbol || existing.symbol,
        fullSymbol: note.fullSymbol || existing.fullSymbol,
        notes: note.body || existing.notes,
        attachments: note.attachments.map((a) => ({ ...a })),
        updatedAt: nowIso
      }
    : {
        id: makeWorkspaceId('pb'),
        title: note.title.trim() || `${note.symbol || 'Trade'} Setup`,
        symbol: note.symbol || 'XAUUSD',
        fullSymbol: note.fullSymbol || note.symbol || 'OANDA:XAUUSD',
        date: note.date || todayNairobiIso(),
        setupType: DEFAULT_SETUP_TYPES[0],
        grade: 'A+',
        outcome: 'Win',
        rMultiple: null,
        notes: note.body,
        attachments: note.attachments.map((a) => ({ ...a })),
        sourceNoteId: note.id,
        sourceKind: 'note',
        createdAt: nowIso,
        updatedAt: nowIso
      };
  upsertPlaybookEntry(entry);
  return entry;
}

export const saveNoteToJournal = saveNoteToPlaybook;

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma === -1) return null;
    const header = dataUrl.slice(0, comma);
    const base64 = dataUrl.slice(comma + 1);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

export async function saveAiAnalysisToPlaybook(params: {
  symbol: string;
  fullSymbol: string;
  prompt: string;
  analysis: string;
  chartDataUrl?: string | null;
}): Promise<PlaybookEntry> {
  await initPlaybookStore();
  const nowIso = new Date().toISOString();
  const date = todayNairobiIso();
  const entryId = makeWorkspaceId('pb');
  const attachments: NoteAttachment[] = [];

  if (params.chartDataUrl) {
    const blob = dataUrlToBlob(params.chartDataUrl);
    if (blob) {
      try {
        const attachment = await saveImageFromBlob(
          blob,
          entryId,
          date,
          `${params.symbol}-playbook.jpg`
        );
        attachments.push(attachment);
      } catch {
        // Non-fatal: still save playbook text entry
      }
    }
  }

  const cleanPrompt = params.prompt.trim().slice(0, 68);
  const title = cleanPrompt ? cleanPrompt : `${params.symbol} AI Setup`;

  const entry: PlaybookEntry = {
    id: entryId,
    title,
    symbol: params.symbol || 'XAUUSD',
    fullSymbol: params.fullSymbol || params.symbol || 'OANDA:XAUUSD',
    date,
    setupType: DEFAULT_SETUP_TYPES[0],
    grade: 'A+',
    outcome: 'Win',
    rMultiple: null,
    notes: markdownToCleanText(params.analysis),
    attachments,
    sourceKind: 'ai',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  upsertPlaybookEntry(entry);
  return entry;
}

export async function savePaperTradeToPlaybook(params: {
  tradeId: string;
  symbol: string;
  fullSymbol: string;
  side: 'long' | 'short';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  realizedPnl: number;
  realizedR: number | null;
  closeReason: string;
  closedAt: string;
  setupType?: string;
  grade?: PlaybookGrade;
  notes?: string;
}): Promise<PlaybookEntry> {
  await initPlaybookStore();
  const existing = storeState.entries.find((e) => e.sourcePaperTradeId === params.tradeId);
  if (existing) return existing;

  const nowIso = new Date().toISOString();
  const outcome: PlaybookOutcome =
    params.realizedPnl > 0.005 ? 'Win' : params.realizedPnl < -0.005 ? 'Loss' : 'BE';
  const grade: PlaybookGrade = params.grade ?? (outcome === 'Win' ? 'A+' : outcome === 'Loss' ? 'B' : 'B');
  const dirLabel = params.side === 'long' ? 'Long' : 'Short';
  const pnlSign = params.realizedPnl >= 0 ? '+' : '';
  const summaryLines = [
    `[SIMULATED — Paper Ledger]`,
    `${dirLabel} ${params.quantity} ${params.symbol} | Entry ${params.entryPrice} -> Exit ${params.exitPrice}`,
    `Realized PnL: ${pnlSign}${params.realizedPnl.toFixed(2)} USD${params.realizedR !== null ? ` (${formatRMultiple(params.realizedR)})` : ''}`,
    `Exit reason: ${params.closeReason}`
  ];
  if (params.notes?.trim()) {
    summaryLines.push('', params.notes.trim());
  }

  const entry: PlaybookEntry = {
    id: makeWorkspaceId('pb'),
    title: `${params.symbol} ${dirLabel} (Paper)`,
    symbol: params.symbol,
    fullSymbol: params.fullSymbol || params.symbol,
    date: params.closedAt.slice(0, 10) || todayNairobiIso(),
    setupType: params.setupType?.trim() || DEFAULT_SETUP_TYPES[0],
    grade,
    outcome,
    rMultiple: params.realizedR,
    direction: params.side,
    entryPrice: params.entryPrice,
    pnlUsd: Math.round(params.realizedPnl * 100) / 100,
    tradesCount: 1,
    winRatePct: outcome === 'Win' ? 100 : outcome === 'Loss' ? 0 : 50,
    notes: summaryLines.join('\n'),
    attachments: [],
    sourcePaperTradeId: params.tradeId,
    sourceKind: 'paper',
    simulated: true,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  upsertPlaybookEntry(entry);
  return entry;
}

export function computePlaybookEdge(
  entries: PlaybookEntry[],
  opts?: { includeSimulated?: boolean }
): PlaybookEdgeSummary {
  const filtered = opts?.includeSimulated ? entries : entries.filter((e) => !e.simulated);
  let wins = 0;
  let losses = 0;
  let resolvedCount = 0;
  let totalR = 0;
  let rCount = 0;

  const setupStats = new Map<string, { totalR: number; wins: number; count: number }>();

  for (const e of filtered) {
    if (e.outcome === 'Win') {
      wins += 1;
      resolvedCount += 1;
    } else if (e.outcome === 'Loss') {
      losses += 1;
      resolvedCount += 1;
    } else if (e.outcome === 'BE') {
      resolvedCount += 1;
    }

    if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
      totalR += e.rMultiple;
      rCount += 1;
    }

    const setup = e.setupType.trim();
    if (setup) {
      const cur = setupStats.get(setup) ?? { totalR: 0, wins: 0, count: 0 };
      cur.count += 1;
      if (e.outcome === 'Win') cur.wins += 1;
      if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
        cur.totalR += e.rMultiple;
      }
      setupStats.set(setup, cur);
    }
  }

  const decided = wins + losses;
  const winRatePct = decided > 0 ? Math.round((wins / decided) * 100) : null;

  let bestSetup: string | null = null;
  let bestScore = -Infinity;
  let bestWins = -1;
  for (const [name, stat] of setupStats.entries()) {
    const score = stat.totalR !== 0 ? stat.totalR : stat.wins;
    if (score > bestScore || (score === bestScore && stat.wins > bestWins)) {
      bestScore = score;
      bestWins = stat.wins;
      bestSetup = name;
    }
  }

  return {
    totalLogged: filtered.length,
    resolvedCount,
    winRatePct,
    totalR: rCount > 0 ? Number(totalR.toFixed(1)) : null,
    rCount,
    bestSetup: filtered.length > 0 ? bestSetup : null
  };
}

export function formatRMultiple(r: number | null): string {
  if (typeof r !== 'number' || !Number.isFinite(r)) return '';
  const sign = r > 0 ? '+' : '';
  const formatted = Number.isInteger(r) ? `${r}` : r.toFixed(1);
  return `${sign}${formatted}R`;
}
