import type { NoteAttachment } from '../notes/types';
import {
  findGradeDefinition,
  getAllKnownGradeLabels,
  getGradeTone,
  type GradeTone,
  type JournalDayOverride,
  type JournalDirection,
  type PlaybookEntry,
  type PlaybookState
} from '../playbook/store';

export interface JournalAssetItem {
  symbol: string;
  name: string;
  category: string;
}

export const JOURNAL_ASSET_CATALOG: JournalAssetItem[] = [
  // Forex Pairs
  { symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'Forex' },
  { symbol: 'GBP/USD', name: 'British Pound / US Dollar', category: 'Forex' },
  { symbol: 'USD/JPY', name: 'US Dollar / Japanese Yen', category: 'Forex' },
  { symbol: 'GBP/JPY', name: 'British Pound / Japanese Yen', category: 'Forex' },
  { symbol: 'AUD/USD', name: 'Australian Dollar / US Dollar', category: 'Forex' },
  { symbol: 'USD/CAD', name: 'US Dollar / Canadian Dollar', category: 'Forex' },
  { symbol: 'USD/CHF', name: 'US Dollar / Swiss Franc', category: 'Forex' },
  { symbol: 'NZD/USD', name: 'New Zealand Dollar / US Dollar', category: 'Forex' },
  { symbol: 'EUR/JPY', name: 'Euro / Japanese Yen', category: 'Forex' },
  { symbol: 'EUR/GBP', name: 'Euro / British Pound', category: 'Forex' },
  // Commodities
  { symbol: 'XAU/USD', name: 'Gold Spot / US Dollar', category: 'Commodity' },
  { symbol: 'XAG/USD', name: 'Silver Spot / US Dollar', category: 'Commodity' },
  { symbol: 'USOIL', name: 'WTI Crude Oil', category: 'Commodity' },
  { symbol: 'UKOIL', name: 'Brent Crude Oil', category: 'Commodity' },
  { symbol: 'NGAS', name: 'Natural Gas', category: 'Commodity' },
  { symbol: 'HG', name: 'Copper Futures', category: 'Commodity' },
  // Indices
  { symbol: 'NAS100', name: 'Nasdaq 100 Index', category: 'Index' },
  { symbol: 'US30', name: 'Dow Jones 30 Index', category: 'Index' },
  { symbol: 'SPX500', name: 'S&P 500 Index', category: 'Index' },
  { symbol: 'GER40', name: 'DAX 40 Index', category: 'Index' },
  { symbol: 'UK100', name: 'FTSE 100 Index', category: 'Index' },
  // Crypto
  { symbol: 'BTC/USD', name: 'Bitcoin / US Dollar', category: 'Crypto' },
  { symbol: 'ETH/USD', name: 'Ethereum / US Dollar', category: 'Crypto' },
  { symbol: 'SOL/USD', name: 'Solana / US Dollar', category: 'Crypto' },
  { symbol: 'XRP/USD', name: 'Ripple / US Dollar', category: 'Crypto' },
  // Equities
  { symbol: 'NVDA', name: 'NVIDIA Corporation', category: 'Stock' },
  { symbol: 'AAPL', name: 'Apple Inc.', category: 'Stock' },
  { symbol: 'TSLA', name: 'Tesla Inc.', category: 'Stock' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', category: 'Stock' }
];

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const;

export const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const;

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function formatIsoDate(year: number, monthIndex: number, day: number): string {
  const m = String(monthIndex + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

export function cleanChartSymbol(displayAsset: string): string {
  return displayAsset.trim().toUpperCase().replace(/\//g, '');
}

export function formatJournalPnl(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '$0';
  const sign = value > 0 ? '+' : '-';
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const k = abs / 1000;
    const formatted = Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '');
    return `${sign}$${formatted}K`;
  }
  return `${sign}$${Math.round(abs)}`;
}

export function formatPriceDelta(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (val === 0) return '0';
  if (val < 1) return val.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
  return val.toFixed(2).replace(/\.00$/, '');
}

export interface RiskRewardResult {
  valid: boolean;
  reason?: 'incomplete' | 'zero-risk' | 'invalid-side';
  ratio?: number;
  ratioText?: string;
  risk?: number;
  reward?: number;
}

export function computeRiskReward(
  entryVal: string | number | null | undefined,
  slVal: string | number | null | undefined,
  tpVal: string | number | null | undefined,
  direction: JournalDirection
): RiskRewardResult {
  const entry = typeof entryVal === 'number' ? entryVal : parseFloat(String(entryVal ?? ''));
  const sl = typeof slVal === 'number' ? slVal : parseFloat(String(slVal ?? ''));
  const tp = typeof tpVal === 'number' ? tpVal : parseFloat(String(tpVal ?? ''));

  if (!Number.isFinite(entry) || !Number.isFinite(sl) || !Number.isFinite(tp)) {
    return { valid: false, reason: 'incomplete' };
  }

  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (risk === 0) return { valid: false, reason: 'zero-risk' };

  const validSide = direction === 'long' ? sl < entry && tp > entry : sl > entry && tp < entry;
  if (!validSide) {
    return { valid: false, reason: 'invalid-side', risk, reward };
  }

  const ratio = reward / risk;
  const ratioText = ratio.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  return { valid: true, ratio, ratioText, risk, reward };
}

export function collectEntryAttachments(entry: PlaybookEntry): NoteAttachment[] {
  const out: NoteAttachment[] = [];
  const seen = new Set<string>();
  const slots = entry.timeframeScreenshots;
  const ordered = [slots?.htf, slots?.mtf, slots?.ltf, ...(entry.attachments ?? [])];
  for (const att of ordered) {
    if (!att || !att.filename || seen.has(att.filename)) continue;
    seen.add(att.filename);
    out.push(att);
  }
  return out;
}

export function isJournalTradeEntry(entry: PlaybookEntry): boolean {
  if (entry.sourceKind === 'note') {
    return typeof entry.pnlUsd === 'number' && Number.isFinite(entry.pnlUsd);
  }
  return (
    (typeof entry.pnlUsd === 'number' && Number.isFinite(entry.pnlUsd)) ||
    (typeof entry.rMultiple === 'number' && Number.isFinite(entry.rMultiple))
  );
}

export interface JournalDaySummary {
  date: string;
  holiday: boolean;
  holidayNote: string;
  empty: boolean;
  hasTrades: boolean;
  netPnl: number;
  tradesCount: number;
  winRatePct: number | null;
  trades: PlaybookEntry[];
  linkedNotes: PlaybookEntry[];
  chartCount: number;
  primaryAsset: string;
  primaryRR: string | null;
}

export function aggregateDaySummary(
  date: string,
  dayEntries: PlaybookEntry[],
  override?: JournalDayOverride
): JournalDaySummary {
  const linkedNotes = dayEntries.filter((e) => e.sourceKind === 'note');
  const trades = dayEntries.filter((e) => isJournalTradeEntry(e));

  if (override?.status === 'holiday') {
    return {
      date,
      holiday: true,
      holidayNote: override.note || 'Market Closed',
      empty: false,
      hasTrades: false,
      netPnl: 0,
      tradesCount: 0,
      winRatePct: null,
      trades,
      linkedNotes,
      chartCount: 0,
      primaryAsset: '',
      primaryRR: null
    };
  }

  if (override?.status === 'none' || trades.length === 0) {
    return {
      date,
      holiday: false,
      holidayNote: '',
      empty: true,
      hasTrades: false,
      netPnl: 0,
      tradesCount: 0,
      winRatePct: null,
      trades: [],
      linkedNotes,
      chartCount: linkedNotes.reduce((sum, n) => sum + collectEntryAttachments(n).length, 0),
      primaryAsset: '',
      primaryRR: null
    };
  }

  let netPnl = 0;
  let totalTradesCount = 0;
  let weightedWinSum = 0;
  let weightedDenom = 0;
  let chartCount = 0;

  for (const tr of trades) {
    const count =
      typeof tr.tradesCount === 'number' && Number.isFinite(tr.tradesCount) && tr.tradesCount > 0
        ? tr.tradesCount
        : 1;
    totalTradesCount += count;

    if (typeof tr.pnlUsd === 'number' && Number.isFinite(tr.pnlUsd)) {
      netPnl += tr.pnlUsd;
    }

    if (typeof tr.winRatePct === 'number' && Number.isFinite(tr.winRatePct)) {
      weightedWinSum += tr.winRatePct * count;
      weightedDenom += count;
    } else if (typeof tr.pnlUsd === 'number' && Number.isFinite(tr.pnlUsd) && tr.pnlUsd !== 0) {
      weightedWinSum += (tr.pnlUsd > 0 ? 100 : 0) * count;
      weightedDenom += count;
    } else if (tr.outcome === 'Win') {
      weightedWinSum += 100 * count;
      weightedDenom += count;
    } else if (tr.outcome === 'Loss') {
      weightedDenom += count;
    }

    chartCount += collectEntryAttachments(tr).length;
  }

  const primary = trades[0];
  const rr = computeRiskReward(
    primary.entryPrice,
    primary.stopLoss,
    primary.takeProfit,
    primary.direction || ((primary.pnlUsd ?? 0) >= 0 ? 'long' : 'short')
  );

  return {
    date,
    holiday: false,
    holidayNote: '',
    empty: false,
    hasTrades: true,
    netPnl: Math.round(netPnl * 100) / 100,
    tradesCount: totalTradesCount,
    winRatePct: weightedDenom > 0 ? Math.round(weightedWinSum / weightedDenom) : null,
    trades,
    linkedNotes,
    chartCount,
    primaryAsset: primary.symbol || '',
    primaryRR: rr.valid && rr.ratioText ? `1:${rr.ratioText}R` : null
  };
}

export interface CellVisualStyle {
  bg: string;
  border: string;
  dayText: string;
  pnlText: string;
  tradesText: string;
  triangleColor: string;
  hatched: boolean;
}

export function getHeatmapCellStyle(
  summary: JournalDaySummary | undefined,
  theme: 'dark' | 'light'
): CellVisualStyle {
  const isLight = theme === 'light';

  if (!summary || summary.empty) {
    return isLight
      ? {
          bg: '#f6f7f9',
          border: '#e6e9ef',
          dayText: '#7c8494',
          pnlText: '#131722',
          tradesText: '#6a7282',
          triangleColor: '#6a7282',
          hatched: false
        }
      : {
          bg: '#0c0d0e',
          border: 'rgba(255, 255, 255, 0.075)',
          dayText: '#686d76',
          pnlText: '#e4e4e7',
          tradesText: '#686d76',
          triangleColor: '#71717a',
          hatched: false
        };
  }

  if (summary.holiday) {
    return isLight
      ? {
          bg: '',
          border: 'rgba(15, 23, 42, 0.1)',
          dayText: '#6a7282',
          pnlText: '#5d6473',
          tradesText: '#7c8494',
          triangleColor: '#7c8494',
          hatched: true
        }
      : {
          bg: '',
          border: 'rgba(255, 255, 255, 0.07)',
          dayText: '#7a808a',
          pnlText: '#a1a1aa',
          tradesText: '#71717a',
          triangleColor: '#71717a',
          hatched: true
        };
  }

  const pnl = summary.netPnl;
  const abs = Math.abs(pnl);

  if (isLight) {
    if (pnl >= 0) {
      if (abs >= 3800) {
        return {
          bg: '#15803d',
          border: 'rgba(21, 128, 61, 0.35)',
          dayText: 'rgba(255, 255, 255, 0.85)',
          pnlText: '#ffffff',
          tradesText: 'rgba(255, 255, 255, 0.82)',
          triangleColor: '#bbf7d0',
          hatched: false
        };
      }
      if (abs >= 2500) {
        return {
          bg: '#1f9d55',
          border: 'rgba(21, 128, 61, 0.25)',
          dayText: 'rgba(255, 255, 255, 0.84)',
          pnlText: '#ffffff',
          tradesText: 'rgba(255, 255, 255, 0.8)',
          triangleColor: '#dcfce7',
          hatched: false
        };
      }
      if (abs >= 1000) {
        return {
          bg: '#bbf7d0',
          border: 'rgba(22, 163, 74, 0.3)',
          dayText: '#14532d',
          pnlText: '#14532d',
          tradesText: '#166534',
          triangleColor: '#15803d',
          hatched: false
        };
      }
      if (abs >= 600) {
        return {
          bg: '#d1fae5',
          border: 'rgba(16, 185, 129, 0.25)',
          dayText: '#065f46',
          pnlText: '#064e3b',
          tradesText: '#047857',
          triangleColor: '#059669',
          hatched: false
        };
      }
      return {
        bg: '#ecfdf5',
        border: 'rgba(16, 185, 129, 0.22)',
        dayText: '#047857',
        pnlText: '#065f46',
        tradesText: '#059669',
        triangleColor: '#10b981',
        hatched: false
      };
    }

    if (abs >= 3500) {
      return {
        bg: '#be123c',
        border: 'rgba(190, 18, 60, 0.35)',
        dayText: 'rgba(255, 255, 255, 0.84)',
        pnlText: '#ffffff',
        tradesText: 'rgba(255, 255, 255, 0.8)',
        triangleColor: '#fecdd3',
        hatched: false
      };
    }
    if (abs >= 1500) {
      return {
        bg: '#fecdd3',
        border: 'rgba(225, 29, 72, 0.28)',
        dayText: '#881337',
        pnlText: '#881337',
        tradesText: '#9f1239',
        triangleColor: '#e11d48',
        hatched: false
      };
    }
    if (abs >= 900) {
      return {
        bg: '#ffe4e6',
        border: 'rgba(225, 29, 72, 0.22)',
        dayText: '#9f1239',
        pnlText: '#881337',
        tradesText: '#be123c',
        triangleColor: '#e11d48',
        hatched: false
      };
    }
    return {
      bg: '#fff1f2',
      border: 'rgba(244, 63, 94, 0.2)',
      dayText: '#be123c',
      pnlText: '#9f1239',
      tradesText: '#e11d48',
      triangleColor: '#f43f5e',
      hatched: false
    };
  }

  // Exact dark theme heatmap palette from provided Trading P&L Calendar design
  if (pnl >= 0) {
    if (abs >= 3800) {
      return {
        bg: '#377b54',
        border: 'rgba(110, 231, 165, 0.22)',
        dayText: 'rgba(255, 255, 255, 0.78)',
        pnlText: '#ffffff',
        tradesText: 'rgba(255, 255, 255, 0.78)',
        triangleColor: '#bbf7d0',
        hatched: false
      };
    }
    if (abs >= 2500) {
      return {
        bg: '#316a49',
        border: 'rgba(110, 231, 165, 0.16)',
        dayText: 'rgba(255, 255, 255, 0.72)',
        pnlText: '#f4f4f5',
        tradesText: 'rgba(255, 255, 255, 0.72)',
        triangleColor: '#86efac',
        hatched: false
      };
    }
    if (abs >= 1000) {
      return {
        bg: '#233d2e',
        border: 'rgba(74, 222, 128, 0.12)',
        dayText: '#9aa59f',
        pnlText: '#e4e7e5',
        tradesText: '#87948d',
        triangleColor: '#4ade80',
        hatched: false
      };
    }
    if (abs >= 600) {
      return {
        bg: '#1f3327',
        border: 'rgba(74, 222, 128, 0.09)',
        dayText: '#8a948e',
        pnlText: '#dfe3e0',
        tradesText: '#7a857e',
        triangleColor: '#4ade80',
        hatched: false
      };
    }
    return {
      bg: '#1b2921',
      border: 'rgba(74, 222, 128, 0.07)',
      dayText: '#7f8983',
      pnlText: '#d4d8d6',
      tradesText: '#707a74',
      triangleColor: '#4ade80',
      hatched: false
    };
  }

  if (abs >= 3500) {
    return {
      bg: '#9a3f40',
      border: 'rgba(252, 165, 165, 0.22)',
      dayText: 'rgba(255, 255, 255, 0.78)',
      pnlText: '#ffffff',
      tradesText: 'rgba(255, 255, 255, 0.78)',
      triangleColor: '#fecaca',
      hatched: false
    };
  }
  if (abs >= 1500) {
    return {
      bg: '#5b2a2c',
      border: 'rgba(248, 113, 113, 0.14)',
      dayText: '#b59495',
      pnlText: '#f4e6e6',
      tradesText: '#a38283',
      triangleColor: '#f87171',
      hatched: false
    };
  }
  if (abs >= 900) {
    return {
      bg: '#472426',
      border: 'rgba(248, 113, 113, 0.11)',
      dayText: '#9e8284',
      pnlText: '#eadcdc',
      tradesText: '#8f7476',
      triangleColor: '#f87171',
      hatched: false
    };
  }
  return {
    bg: '#321d1e',
    border: 'rgba(248, 113, 113, 0.09)',
    dayText: '#8c7879',
    pnlText: '#ded4d4',
    tradesText: '#7c6a6b',
    triangleColor: '#f87171',
    hatched: false
  };
}

export interface SetupStatRow {
  setupType: string;
  count: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnl: number;
  totalR: number | null;
}

export interface GradeStatRow {
  grade: string;
  description: string;
  tone: GradeTone;
  count: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnl: number;
  totalR: number | null;
}

export function computeGradeBreakdown(
  entries: PlaybookEntry[],
  state?: PlaybookState,
  strategyFilter?: string
): GradeStatRow[] {
  const map = new Map<
    string,
    {
      label: string;
      count: number;
      wins: number;
      losses: number;
      netPnl: number;
      totalR: number;
      rCount: number;
    }
  >();

  for (const e of entries) {
    if (!isJournalTradeEntry(e)) continue;
    if (
      strategyFilter &&
      strategyFilter !== 'all' &&
      e.setupType.trim().toLowerCase() !== strategyFilter.trim().toLowerCase()
    ) {
      continue;
    }
    const label = e.grade.trim() || 'Ungraded';
    const key = label.toLowerCase();
    const cur = map.get(key) ?? {
      label,
      count: 0,
      wins: 0,
      losses: 0,
      netPnl: 0,
      totalR: 0,
      rCount: 0
    };
    cur.count += 1;
    if (e.outcome === 'Win' || (typeof e.pnlUsd === 'number' && e.pnlUsd > 0)) {
      cur.wins += 1;
    } else if (e.outcome === 'Loss' || (typeof e.pnlUsd === 'number' && e.pnlUsd < 0)) {
      cur.losses += 1;
    }
    if (typeof e.pnlUsd === 'number' && Number.isFinite(e.pnlUsd)) {
      cur.netPnl += e.pnlUsd;
    }
    if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
      cur.totalR += e.rMultiple;
      cur.rCount += 1;
    }
    map.set(key, cur);
  }

  const orderIndex = new Map<string, number>();
  if (state) {
    const known = getAllKnownGradeLabels(state, entries, strategyFilter);
    known.forEach((lbl, idx) => orderIndex.set(lbl.toLowerCase(), idx));
  }

  return Array.from(map.entries())
    .map(([key, s]) => {
      const decided = s.wins + s.losses;
      const stratArg = strategyFilter && strategyFilter !== 'all' ? strategyFilter : undefined;
      const def = state ? findGradeDefinition(state, s.label, stratArg) : null;
      const tone: GradeTone = state ? getGradeTone(state, s.label, stratArg) : 'neutral';
      return {
        grade: def?.label || s.label,
        description: def?.description || '',
        tone,
        count: s.count,
        wins: s.wins,
        losses: s.losses,
        winRatePct: decided > 0 ? Math.round((s.wins / decided) * 100) : null,
        netPnl: Math.round(s.netPnl * 100) / 100,
        totalR: s.rCount > 0 ? Math.round(s.totalR * 10) / 10 : null,
        _ord: orderIndex.has(key) ? (orderIndex.get(key) as number) : 999
      };
    })
    .sort((a, b) => a._ord - b._ord || b.count - a.count || b.netPnl - a.netPnl)
    .map(({ _ord: _, ...row }) => row);
}

export function computeSetupBreakdown(entries: PlaybookEntry[]): SetupStatRow[] {
  const map = new Map<
    string,
    { count: number; wins: number; losses: number; netPnl: number; totalR: number; rCount: number }
  >();

  for (const e of entries) {
    if (!isJournalTradeEntry(e)) continue;
    const key = e.setupType.trim() || 'Untagged';
    const cur = map.get(key) ?? {
      count: 0,
      wins: 0,
      losses: 0,
      netPnl: 0,
      totalR: 0,
      rCount: 0
    };
    cur.count += 1;
    if (e.outcome === 'Win' || (typeof e.pnlUsd === 'number' && e.pnlUsd > 0)) {
      cur.wins += 1;
    } else if (e.outcome === 'Loss' || (typeof e.pnlUsd === 'number' && e.pnlUsd < 0)) {
      cur.losses += 1;
    }
    if (typeof e.pnlUsd === 'number' && Number.isFinite(e.pnlUsd)) {
      cur.netPnl += e.pnlUsd;
    }
    if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
      cur.totalR += e.rMultiple;
      cur.rCount += 1;
    }
    map.set(key, cur);
  }

  return Array.from(map.entries())
    .map(([setupType, s]) => {
      const decided = s.wins + s.losses;
      return {
        setupType,
        count: s.count,
        wins: s.wins,
        losses: s.losses,
        winRatePct: decided > 0 ? Math.round((s.wins / decided) * 100) : null,
        netPnl: Math.round(s.netPnl * 100) / 100,
        totalR: s.rCount > 0 ? Math.round(s.totalR * 10) / 10 : null
      };
    })
    .sort((a, b) => b.netPnl - a.netPnl || b.count - a.count);
}
