<script lang="ts">
  import { onMount } from 'svelte';
  import { fetchEdgeAudit, type EdgeAuditResponse } from '../insights/api';
  import {
    DAY_SHORT,
    MONTH_NAMES,
    MONTH_SHORT,
    aggregateDaySummary,
    cleanChartSymbol,
    collectEntryAttachments,
    computeGradeBreakdown,
    computeRiskReward,
    computeSetupBreakdown,
    formatIsoDate,
    formatJournalPnl,
    getHeatmapCellStyle,
    isJournalTradeEntry,
    type JournalDaySummary
  } from '../journal/helpers';
  import ExportJournalModal from '../journal/ExportJournalModal.svelte';
  import GradeConfigModal from '../journal/GradeConfigModal.svelte';
  import LogTradeModal from '../journal/LogTradeModal.svelte';
  import { getImageUrl, getImagesDir } from '../notes/api';
  import { formatShortDate, todayNairobiIso, type NoteAttachment } from '../notes/types';
  import {
    computePlaybookEdge,
    deletePlaybookEntry,
    findGradeDefinition,
    formatRMultiple,
    getAllKnownGradeLabels,
    getAllSetupTypes,
    getGradeTone,
    hasCustomGradesForStrategy,
    subscribePlaybook,
    type PlaybookEntry,
    type PlaybookState
  } from '../playbook/store';
  import { appendPreTradeRule } from '../tasks/store';
  import SymbolIcon from '../watchlist/SymbolIcon.svelte';
  import ImageLightbox from './ImageLightbox.svelte';
  import PanelShell from './PanelShell.svelte';

  interface Props {
    theme: 'dark' | 'light';
    activeSymbol: string;
    activeFullSymbol: string;
    fullscreen?: boolean;
    onToggleFullscreen?: () => void;
    onSelectSymbol: (symbol: string, shortName: string) => void;
    onClose: () => void;
  }

  let {
    theme,
    activeSymbol,
    activeFullSymbol: _activeFullSymbol,
    fullscreen = false,
    onToggleFullscreen,
    onSelectSymbol,
    onClose
  }: Props = $props();

  type SourceScope = 'live' | 'paper' | 'all';
  type WideTab = 'trades' | 'stats' | 'notes';

  function parseTodayParts(): { year: number; month: number; day: number } {
    const iso = todayNairobiIso();
    const [y, m, d] = iso.split('-').map(Number);
    if (y && m && d) return { year: y, month: m - 1, day: d };
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
  }

  const todayParts = parseTodayParts();

  let playbookState = $state<PlaybookState>({
    entries: [],
    customSetupTypes: [],
    dayOverrides: {}
  });
  let imagesDir = $state('');

  // Calendar navigation state (preserved across rail <-> fullscreen!)
  let year = $state(todayParts.year);
  let month = $state(todayParts.month); // 0-indexed
  let selectedDay = $state(todayParts.day);
  let showWeekends = $state(false);
  let sourceScope = $state<SourceScope>('live');

  // Wide mode Playbook tables state
  let wideTab = $state<WideTab>('trades');
  let gradeFilter = $state<string>('all');
  let symbolOnlyFilter = $state(false);
  let setupFilter = $state<string>('all');
  let searchQuery = $state('');
  let selectedTradeIds = $state<string[]>([]);

  // Modal & Lightbox state
  let modalState = $state<{ dateIso: string; initialTradeId: string | null } | null>(null);
  let exportModalOpen = $state(false);
  let gradeConfigStrategy = $state<string | null>(null);
  let lightboxState = $state<{ attachments: NoteAttachment[]; index: number; label: string } | null>(
    null
  );

  // AI Edge Audit state
  let edgeAudit = $state<EdgeAuditResponse | null>(null);
  let auditLoading = $state(false);
  let auditError = $state<string | null>(null);
  let auditOpen = $state(false);
  let ruleAddedState = $state<'idle' | 'added' | 'duplicate'>('idle');

  const allSetupTypes = $derived(getAllSetupTypes(playbookState));
  const liveEntries = $derived(playbookState.entries.filter((e) => !e.simulated));
  const simulatedCount = $derived(playbookState.entries.filter((e) => e.simulated).length);

  const scopedEntries = $derived.by(() => {
    if (sourceScope === 'live') return playbookState.entries.filter((e) => !e.simulated);
    if (sourceScope === 'paper') return playbookState.entries.filter((e) => Boolean(e.simulated));
    return playbookState.entries;
  });

  const scopedTradeEntries = $derived(scopedEntries.filter((e) => isJournalTradeEntry(e)));
  const edge = $derived(computePlaybookEdge(scopedTradeEntries, { includeSimulated: sourceScope !== 'live' }));
  const savedNotesEntries = $derived(
    playbookState.entries
      .filter((e) => e.sourceKind === 'note')
      .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt))
  );

  const daysInMonth = $derived(new Date(year, month + 1, 0).getDate());
  const clampedSelectedDay = $derived(Math.min(selectedDay, daysInMonth));
  const selectedDateIso = $derived(formatIsoDate(year, month, clampedSelectedDay));

  // Group entries by YYYY-MM-DD
  const entriesByDate = $derived.by(() => {
    const map = new Map<string, PlaybookEntry[]>();
    for (const e of scopedEntries) {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    // Always include saved notes on their date even when viewing Paper scope
    if (sourceScope === 'paper') {
      for (const n of savedNotesEntries) {
        const list = map.get(n.date) ?? [];
        if (!list.some((x) => x.id === n.id)) {
          list.push(n);
          map.set(n.date, list);
        }
      }
    }
    return map;
  });

  // Compute day summaries for every day in the visible month
  const monthDaySummaries = $derived.by(() => {
    const map = new Map<number, JournalDaySummary>();
    const overrides = playbookState.dayOverrides ?? {};
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = formatIsoDate(year, month, d);
      const list = entriesByDate.get(iso) ?? [];
      map.set(d, aggregateDaySummary(iso, list, overrides[iso]));
    }
    return map;
  });

  const monthStats = $derived.by(() => {
    let winDays = 0;
    let totalTradedDays = 0;
    let netPnl = 0;
    let best: { day: number; pnl: number } | null = null;
    let worst: { day: number; pnl: number } | null = null;

    for (let d = 1; d <= daysInMonth; d++) {
      const s = monthDaySummaries.get(d);
      if (s && s.hasTrades) {
        totalTradedDays += 1;
        netPnl += s.netPnl;
        if (s.netPnl > 0) winDays += 1;
        if (!best || s.netPnl > best.pnl) best = { day: d, pnl: s.netPnl };
        if (!worst || s.netPnl < worst.pnl) worst = { day: d, pnl: s.netPnl };
      }
    }
    return {
      winDays,
      totalTradedDays,
      netPnl: Math.round(netPnl * 100) / 100,
      best,
      worst
    };
  });

  interface CalendarCell {
    key: string;
    spacer: boolean;
    day?: number;
    isWeekend?: boolean;
    summary?: JournalDaySummary;
  }

  const calendarCells = $derived.by((): CalendarCell[] => {
    const cols = showWeekends ? 7 : 5;
    const firstDayJs = new Date(year, month, 1).getDay();
    const firstDayMonIdx = (firstDayJs + 6) % 7;
    const cells: CalendarCell[] = [];

    const leading = showWeekends ? firstDayMonIdx : firstDayMonIdx < 5 ? firstDayMonIdx : 0;
    for (let i = 0; i < leading; i++) {
      cells.push({ key: `lead-${i}`, spacer: true });
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const jsDay = new Date(year, month, day).getDay();
      const isWeekend = jsDay === 0 || jsDay === 6;
      if (!showWeekends && isWeekend) continue;
      cells.push({
        key: `day-${year}-${month}-${day}`,
        spacer: false,
        day,
        isWeekend,
        summary: monthDaySummaries.get(day)
      });
    }

    const rem = cells.length % cols;
    if (rem !== 0) {
      for (let i = 0; i < cols - rem; i++) {
        cells.push({ key: `trail-${i}`, spacer: true });
      }
    }
    return cells;
  });

  const selectedSummary = $derived(
    monthDaySummaries.get(clampedSelectedDay) ??
      aggregateDaySummary(
        selectedDateIso,
        entriesByDate.get(selectedDateIso) ?? [],
        playbookState.dayOverrides?.[selectedDateIso]
      )
  );

  const selectedDateLabel = $derived.by(() => {
    const dt = new Date(year, month, clampedSelectedDay);
    return `${DAY_SHORT[dt.getDay()]} ${MONTH_SHORT[month]} ${clampedSelectedDay}`;
  });

  const footerMetaText = $derived.by(() => {
    const parts: string[] = [];
    if (selectedSummary.primaryAsset) parts.push(selectedSummary.primaryAsset);
    if (selectedSummary.primaryRR) parts.push(selectedSummary.primaryRR);
    if (selectedSummary.chartCount > 0) {
      parts.push(
        `${selectedSummary.chartCount} ${selectedSummary.chartCount === 1 ? 'chart' : 'charts'}`
      );
    }
    if (selectedSummary.linkedNotes.length > 0) {
      parts.push(
        `${selectedSummary.linkedNotes.length} ${selectedSummary.linkedNotes.length === 1 ? 'note' : 'notes'}`
      );
    }
    return parts.join(' · ');
  });

  // Wide mode Playbook ledger & stats
  const knownGradeLabels = $derived(
    getAllKnownGradeLabels(playbookState, scopedTradeEntries, setupFilter)
  );

  const filteredLedgerTrades = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return scopedTradeEntries
      .filter((e) => {
        if (
          gradeFilter !== 'all' &&
          e.grade.trim().toLowerCase() !== gradeFilter.trim().toLowerCase()
        ) {
          return false;
        }
        if (
          symbolOnlyFilter &&
          cleanChartSymbol(e.symbol) !== cleanChartSymbol(activeSymbol)
        ) {
          return false;
        }
        if (setupFilter !== 'all' && e.setupType.toLowerCase() !== setupFilter.toLowerCase()) {
          return false;
        }
        if (q) {
          const hit =
            e.symbol.toLowerCase().includes(q) ||
            e.title.toLowerCase().includes(q) ||
            e.setupType.toLowerCase().includes(q) ||
            e.grade.toLowerCase().includes(q) ||
            e.notes.toLowerCase().includes(q) ||
            e.date.includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
  });

  const setupBreakdown = $derived(computeSetupBreakdown(scopedTradeEntries));
  const gradeBreakdown = $derived(
    computeGradeBreakdown(scopedTradeEntries, playbookState, setupFilter)
  );

  const currentMonthPrefix = $derived(
    `${year}-${String(month + 1).padStart(2, '0')}-`
  );
  const currentMonthEntries = $derived(
    scopedEntries.filter((e) => e.date.startsWith(currentMonthPrefix))
  );
  const selectedIdSet = $derived(new Set(selectedTradeIds));
  const selectedExportEntries = $derived(
    scopedEntries.filter((e) => selectedIdSet.has(e.id))
  );
  const allFilteredSelected = $derived(
    filteredLedgerTrades.length > 0 &&
      filteredLedgerTrades.every((t) => selectedIdSet.has(t.id))
  );

  function toggleSelectTrade(id: string) {
    if (selectedIdSet.has(id)) {
      selectedTradeIds = selectedTradeIds.filter((x) => x !== id);
    } else {
      selectedTradeIds = [...selectedTradeIds, id];
    }
  }

  function toggleSelectAllFiltered() {
    if (allFilteredSelected) {
      const visible = new Set(filteredLedgerTrades.map((t) => t.id));
      selectedTradeIds = selectedTradeIds.filter((id) => !visible.has(id));
    } else {
      const next = new Set(selectedTradeIds);
      for (const t of filteredLedgerTrades) next.add(t.id);
      selectedTradeIds = Array.from(next);
    }
  }

  const allTimeNetPnl = $derived(
    Math.round(
      scopedTradeEntries.reduce(
        (sum, e) => sum + (typeof e.pnlUsd === 'number' && Number.isFinite(e.pnlUsd) ? e.pnlUsd : 0),
        0
      ) * 100
    ) / 100
  );

  onMount(() => {
    const unsub = subscribePlaybook((s) => {
      playbookState = s;
    });
    void getImagesDir().then((dir) => {
      imagesDir = dir;
    });
    return () => {
      unsub();
    };
  });

  function shiftMonth(delta: number) {
    let nextM = month + delta;
    let nextY = year;
    if (nextM < 0) {
      nextM = 11;
      nextY -= 1;
    } else if (nextM > 11) {
      nextM = 0;
      nextY += 1;
    }
    year = nextY;
    month = nextM;
    let d = 1;
    const dim = new Date(nextY, nextM + 1, 0).getDate();
    while (!showWeekends && d < dim && [0, 6].includes(new Date(nextY, nextM, d).getDay())) {
      d += 1;
    }
    selectedDay = d;
  }

  function jumpToDate(iso: string) {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return;
    year = y;
    month = m - 1;
    selectedDay = d;
    const jsDay = new Date(y, m - 1, d).getDay();
    if (!showWeekends && (jsDay === 0 || jsDay === 6)) {
      showWeekends = true;
    }
  }

  function toggleWeekends() {
    showWeekends = !showWeekends;
    if (!showWeekends) {
      const jsDay = new Date(year, month, clampedSelectedDay).getDay();
      if (jsDay === 6) selectedDay = Math.max(1, clampedSelectedDay - 1);
      if (jsDay === 0) selectedDay = Math.max(1, clampedSelectedDay - 2);
    }
  }

  function openLogModal(dateIso = selectedDateIso, initialTradeId: string | null = null) {
    modalState = { dateIso, initialTradeId };
  }

  function handleWindowKeyDown(e: KeyboardEvent) {
    if (modalState || lightboxState || exportModalOpen || gradeConfigStrategy !== null) return;
    const target = e.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
        return;
      }
    }

    const stepDay = (delta: number) => {
      let next = clampedSelectedDay + delta;
      while (next >= 1 && next <= daysInMonth) {
        const jsDay = new Date(year, month, next).getDay();
        if (showWeekends || (jsDay !== 0 && jsDay !== 6)) {
          selectedDay = next;
          return;
        }
        next += delta > 0 ? 1 : -1;
      }
    };

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepDay(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepDay(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepDay(7);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepDay(-7);
    } else if (e.key.toLowerCase() === 'e' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openLogModal(selectedDateIso, null);
    }
  }

  async function runEdgeAudit() {
    if (auditLoading || liveEntries.length === 0) return;
    auditOpen = true;
    auditLoading = true;
    auditError = null;
    ruleAddedState = 'idle';
    try {
      edgeAudit = await fetchEdgeAudit(liveEntries);
    } catch (err) {
      auditError = err instanceof Error ? err.message : 'Unable to audit journal right now';
    }
    auditLoading = false;
  }

  async function injectRuleToPreTradeGate() {
    if (!edgeAudit?.nextWeekRule?.rule) return;
    const res = await appendPreTradeRule(edgeAudit.nextWeekRule.rule);
    ruleAddedState = res.duplicate ? 'duplicate' : res.added ? 'added' : 'idle';
  }

  function formatEntryRR(entry: PlaybookEntry): string {
    const rr = computeRiskReward(
      entry.entryPrice,
      entry.stopLoss,
      entry.takeProfit,
      entry.direction || 'long'
    );
    if (rr.valid && rr.ratioText) return `1:${rr.ratioText}R`;
    return formatRMultiple(entry.rMultiple) || '—';
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

<PanelShell
  {theme}
  title="Journal"
  defaultWidth={470}
  minWidth={390}
  maxWidth={680}
  {fullscreen}
  {onToggleFullscreen}
  {onClose}
>
  {#snippet icon()}
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3" y="2.75" width="14" height="14.5" rx="3.25" />
      <path
        d="M3 6a3.25 3.25 0 0 1 3.25-3.25h.75v14.5h-.75A3.25 3.25 0 0 1 3 14Z"
        style="fill: currentColor; stroke: none;"
      />
      <path d="M9.75 12.25 14 8" />
      <path d="M10.5 8H14v3.5" />
    </svg>
  {/snippet}

  <div class="journal-root" class:light={theme === 'light'} class:fullscreen>
    <!-- Wide Mode Top Stats & Edge Audit Bar -->
    {#if fullscreen}
      <div class="wide-kpi-bar">
        <div class="kpi-strip">
          <div class="kpi-item">
            <span class="kpi-k">All-Time Net P&amp;L</span>
            <span
              class="kpi-v tabular"
              class:pos={allTimeNetPnl > 0}
              class:neg={allTimeNetPnl < 0}
            >
              {formatJournalPnl(allTimeNetPnl)}
            </span>
          </div>
          <span class="kpi-div"></span>
          <div class="kpi-item">
            <span class="kpi-k">Logged Trades</span>
            <span class="kpi-v tabular">{scopedTradeEntries.length}</span>
          </div>
          <span class="kpi-div"></span>
          <div class="kpi-item">
            <span class="kpi-k">Win Rate</span>
            <span class="kpi-v tabular">
              {edge.winRatePct !== null ? `${edge.winRatePct}%` : '—'}
            </span>
          </div>
          <span class="kpi-div"></span>
          <div class="kpi-item">
            <span class="kpi-k">Total R</span>
            <span
              class="kpi-v tabular"
              class:pos={(edge.totalR ?? 0) > 0}
              class:neg={(edge.totalR ?? 0) < 0}
            >
              {edge.totalR !== null ? formatRMultiple(edge.totalR) : '—'}
            </span>
          </div>
          {#if edge.bestSetup}
            <span class="kpi-div"></span>
            <div class="kpi-item">
              <span class="kpi-k">Best Setup</span>
              <span class="kpi-v">{edge.bestSetup}</span>
            </div>
          {/if}
        </div>

        <div class="kpi-controls">
          {#if simulatedCount > 0}
            <div class="scope-seg" role="tablist" aria-label="Trade source scope">
              <button
                type="button"
                class:active={sourceScope === 'live'}
                onclick={() => (sourceScope = 'live')}
              >
                Live
              </button>
              <button
                type="button"
                class:active={sourceScope === 'paper'}
                onclick={() => (sourceScope = 'paper')}
              >
                Paper ({simulatedCount})
              </button>
              <button
                type="button"
                class:active={sourceScope === 'all'}
                onclick={() => (sourceScope = 'all')}
              >
                All
              </button>
            </div>
          {/if}

          <button
            class="audit-btn"
            type="button"
            disabled={scopedEntries.length === 0}
            title="Export journal entries & screenshots"
            onclick={() => (exportModalOpen = true)}
          >
            {selectedExportEntries.length > 0
              ? `Export (${selectedExportEntries.length})`
              : 'Export'}
          </button>

          <button
            class="audit-btn"
            class:active={auditOpen}
            type="button"
            disabled={auditLoading || liveEntries.length === 0}
            onclick={() => void runEdgeAudit()}
          >
            {auditLoading ? 'Auditing…' : 'Audit Edge'}
          </button>

          <button
            class="primary-log-btn"
            type="button"
            onclick={() => openLogModal(selectedDateIso, '__new__')}
          >
            + Log Trade
          </button>
        </div>
      </div>

      {#if auditOpen}
        <div class="audit-drawer">
          <div class="audit-head">
            <strong>AI Edge Diagnosis {#if edgeAudit}· {edgeAudit.analyzedCount} trades{/if}</strong>
            <div class="audit-acts">
              <button type="button" onclick={() => void runEdgeAudit()} disabled={auditLoading}>
                Re-run
              </button>
              <button type="button" onclick={() => (auditOpen = false)}>×</button>
            </div>
          </div>
          {#if auditLoading && !edgeAudit}
            <p class="audit-msg">Analyzing setup expectancy, R-multiples &amp; execution notes…</p>
          {:else if auditError && !edgeAudit}
            <p class="audit-msg">{auditError}</p>
          {:else if edgeAudit}
            <div class="audit-cols">
              <div class="audit-box">
                <span class="ab-k pos">TRUE EDGE</span>
                <div class="ab-h">{edgeAudit.trueEdge.headline}</div>
                <div class="ab-d">{edgeAudit.trueEdge.detail}</div>
              </div>
              <div class="audit-box">
                <span class="ab-k neg">PRIMARY LEAK</span>
                <div class="ab-h">{edgeAudit.primaryLeak.headline}</div>
                <div class="ab-d">{edgeAudit.primaryLeak.detail}</div>
              </div>
              <div class="audit-box">
                <span class="ab-k">NEXT WEEK RULE</span>
                <div class="ab-h">{edgeAudit.nextWeekRule.rule}</div>
                <div class="ab-d">{edgeAudit.nextWeekRule.rationale}</div>
                <button
                  type="button"
                  class="inject-btn"
                  onclick={() => void injectRuleToPreTradeGate()}
                >
                  {ruleAddedState === 'added'
                    ? '✓ Added to Pre-Trade Gate'
                    : ruleAddedState === 'duplicate'
                      ? '✓ Already in Pre-Trade Gate'
                      : '+ Add to Pre-Trade Gate'}
                </button>
              </div>
            </div>
          {/if}
        </div>
      {/if}
    {/if}

    <!-- Main Body: Single Column in Rail / Split Two-Pane in Full Screen -->
    <div class="journal-body">
      <!-- LEFT / PRIMARY: Trading P&L Calendar Shell + Selected Day Details -->
      <div class="calendar-column">
        <section class="calendar-shell" aria-label="Trading P&L Calendar">
          <!-- Calendar Header -->
          <header class="cal-header">
            <div class="month-nav">
              <button
                type="button"
                class="nav-arrow"
                aria-label="Previous month"
                onclick={() => shiftMonth(-1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>

              <h3 class="month-title">{MONTH_NAMES[month]} {year}</h3>

              <button
                type="button"
                class="nav-arrow"
                aria-label="Next month"
                onclick={() => shiftMonth(1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </div>

            <div class="cal-utils">
              {#if !fullscreen && simulatedCount > 0}
                <button
                  type="button"
                  class="util-btn"
                  title="Cycle Live / Paper / All"
                  onclick={() =>
                    (sourceScope =
                      sourceScope === 'live' ? 'paper' : sourceScope === 'paper' ? 'all' : 'live')}
                >
                  {sourceScope === 'live' ? 'Live' : sourceScope === 'paper' ? 'SIM' : 'All'}
                </button>
              {/if}

              <button
                type="button"
                class="util-btn"
                title="Toggle weekend columns"
                onclick={toggleWeekends}
              >
                {showWeekends ? '7D' : '5D'}
              </button>

              {#if !fullscreen}
                <button
                  type="button"
                  class="util-btn"
                  title="Export journal entries & screenshots"
                  disabled={scopedEntries.length === 0}
                  onclick={() => (exportModalOpen = true)}
                >
                  Export
                </button>
                <button
                  type="button"
                  class="rail-log-btn"
                  title="Log trade for selected day (E)"
                  onclick={() => openLogModal(selectedDateIso, null)}
                >
                  + Log Trade
                </button>
              {/if}
            </div>
          </header>

          <!-- Stats Summary Bar -->
          <div class="stats-summary tabular">
            <div class="st-item">
              <span class="st-k">Win days</span>
              <span class="st-v">{monthStats.winDays}/{monthStats.totalTradedDays}</span>
            </div>
            <div class="st-item">
              <span class="st-k">Best</span>
              <span class="st-v">
                {monthStats.best ? formatJournalPnl(monthStats.best.pnl) : '—'}
              </span>
              {#if monthStats.best}
                <span class="st-k">{MONTH_SHORT[month]} {monthStats.best.day}</span>
              {/if}
            </div>
            <div class="st-item">
              <span class="st-k">Worst</span>
              <span class="st-v">
                {monthStats.worst ? formatJournalPnl(monthStats.worst.pnl) : '—'}
              </span>
              {#if monthStats.worst}
                <span class="st-k">{MONTH_SHORT[month]} {monthStats.worst.day}</span>
              {/if}
            </div>
            <div class="st-item net">
              <span class="st-k">Net</span>
              <span
                class="st-v"
                class:pos={monthStats.netPnl > 0}
                class:neg={monthStats.netPnl < 0}
              >
                {monthStats.totalTradedDays > 0 ? formatJournalPnl(monthStats.netPnl) : '$0'}
              </span>
            </div>
          </div>

          <!-- Weekday Column Headers -->
          <div class="weekday-headers" class:cols-7={showWeekends}>
            <div>Mon</div>
            <div>Tue</div>
            <div>Wed</div>
            <div>Thu</div>
            <div>Fri</div>
            {#if showWeekends}
              <div>Sat</div>
              <div>Sun</div>
            {/if}
          </div>

          <!-- Calendar Days Grid -->
          <div
            class="calendar-grid tabular"
            class:cols-7={showWeekends}
            role="grid"
            aria-label="Monthly trading performance"
          >
            {#each calendarCells as cell (cell.key)}
              {#if cell.spacer}
                <div class="day-cell day-empty" aria-hidden="true"></div>
              {:else if cell.day !== undefined}
                {@const sum = cell.summary}
                {@const st = getHeatmapCellStyle(sum, theme)}
                {@const isSelected = clampedSelectedDay === cell.day}
                {@const hasNotes = (sum?.linkedNotes.length ?? 0) > 0}
                <button
                  type="button"
                  role="gridcell"
                  aria-selected={isSelected}
                  class="day-cell"
                  class:bg-hatched={st.hatched}
                  class:is-selected={isSelected}
                  class:weekend-dim={Boolean(cell.isWeekend && !sum?.hasTrades)}
                  style:background-color={st.hatched ? undefined : st.bg}
                  style:border-color={st.border}
                  onclick={() => {
                    if (cell.day !== undefined) selectedDay = cell.day;
                  }}
                  ondblclick={() => {
                    if (cell.day !== undefined) {
                      selectedDay = cell.day;
                      openLogModal(formatIsoDate(year, month, cell.day), null);
                    }
                  }}
                >
                  <div class="cell-top">
                    <span class="day-num" style:color={st.dayText}>{cell.day}</span>
                    {#if hasNotes}
                      <span
                        class="note-dot"
                        title="{sum?.linkedNotes.length} saved note(s) on this day"
                      ></span>
                    {/if}
                  </div>

                  {#if sum?.hasTrades}
                    {@const isPos = sum.netPnl >= 0}
                    <div class="cell-bottom">
                      <div class="pnl-row" style:color={st.pnlText}>
                        <svg class="tri-ic" viewBox="0 0 10 10" fill={st.triangleColor} aria-hidden="true">
                          {#if isPos}
                            <path d="M5 1.5L9 8.5H1L5 1.5Z" />
                          {:else}
                            <path d="M5 8.5L1 1.5H9L5 8.5Z" />
                          {/if}
                        </svg>
                        <span class="pnl-txt">{formatJournalPnl(sum.netPnl)}</span>
                      </div>
                      <div class="trades-txt" style:color={st.tradesText}>
                        {sum.tradesCount} {sum.tradesCount === 1 ? 'trade' : 'trades'}
                      </div>
                    </div>
                  {/if}
                </button>
              {/if}
            {/each}
          </div>

          <!-- Selected Day Footer Bar -->
          <footer class="selected-day-bar tabular">
            <div class="footer-left">
              <span class="ft-date">{selectedDateLabel}</span>
              {#if selectedSummary.holiday}
                <span class="ft-pnl muted">—</span>
                <span class="ft-trades">0 trades</span>
                <span class="ft-badge">{selectedSummary.holidayNote}</span>
              {:else if selectedSummary.hasTrades}
                <span
                  class="ft-pnl"
                  class:pos={selectedSummary.netPnl >= 0}
                  class:neg={selectedSummary.netPnl < 0}
                >
                  {formatJournalPnl(selectedSummary.netPnl)}
                </span>
                <span class="ft-trades">
                  {selectedSummary.tradesCount}
                  {selectedSummary.tradesCount === 1 ? 'trade' : 'trades'}
                </span>
                {#if selectedSummary.winRatePct !== null}
                  <span class="ft-wr">{selectedSummary.winRatePct}% won</span>
                {/if}
                {#if footerMetaText}
                  <button
                    type="button"
                    class="ft-meta-pill"
                    onclick={() => openLogModal(selectedDateIso, null)}
                  >
                    {footerMetaText}
                  </button>
                {/if}
              {:else}
                <span class="ft-pnl muted">$0</span>
                <span class="ft-trades">No trades</span>
                {#if selectedSummary.linkedNotes.length > 0}
                  <span class="ft-badge note-badge">
                    {selectedSummary.linkedNotes.length}
                    {selectedSummary.linkedNotes.length === 1 ? 'note' : 'notes'}
                  </span>
                {/if}
              {/if}
            </div>

            <div class="footer-right">
              <button
                type="button"
                class="ft-action"
                onclick={() => openLogModal(selectedDateIso, null)}
              >
                <span>Edit</span>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
              </button>
            </div>
          </footer>
        </section>

        <!-- Selected Day Trades & Saved Notes Inspector -->
        <div class="day-inspector">
          <div class="insp-head">
            <span class="insp-title">{selectedDateLabel} Activity</span>
            <span class="kbd-inline">Arrows navigate · <span class="mono">E</span> log</span>
          </div>

          {#if selectedSummary.trades.length === 0 && selectedSummary.linkedNotes.length === 0}
            <div class="insp-empty">
              No trades or saved notes on {selectedDateLabel}. Press <strong>E</strong> or click
              <strong>+ Log Trade</strong> to record a trade.
            </div>
          {:else}
            {#each selectedSummary.trades as tr (tr.id)}
              {@const atts = collectEntryAttachments(tr)}
              {@const gTone = getGradeTone(playbookState, tr.grade, tr.setupType)}
              {@const gDesc = findGradeDefinition(playbookState, tr.grade, tr.setupType)?.description}
              <div class="day-card">
                <div class="dc-top">
                  <div class="dc-sym">
                    <SymbolIcon symbol={cleanChartSymbol(tr.symbol)} size={16} />
                    <strong>{tr.symbol}</strong>
                    {#if tr.direction}
                      <span class="dir-tag" class:long={tr.direction === 'long'} class:short={tr.direction === 'short'}>
                        {tr.direction === 'long' ? 'Long' : 'Short'}
                      </span>
                    {/if}
                    <span
                      class="grade-tag tone-{gTone}"
                      title={gDesc || tr.grade}
                    >
                      {tr.grade}
                    </span>
                    {#if tr.simulated}
                      <span class="sim-tag">SIM</span>
                    {/if}
                  </div>

                  <div class="dc-right">
                    {#if typeof tr.pnlUsd === 'number'}
                      <span
                        class="dc-pnl tabular"
                        class:pos={tr.pnlUsd > 0}
                        class:neg={tr.pnlUsd < 0}
                      >
                        {formatJournalPnl(tr.pnlUsd)}
                      </span>
                    {/if}
                    <button
                      type="button"
                      class="dc-btn"
                      title="Open on chart"
                      onclick={() => onSelectSymbol(tr.fullSymbol || cleanChartSymbol(tr.symbol), cleanChartSymbol(tr.symbol))}
                    >
                      Chart
                    </button>
                    <button
                      type="button"
                      class="dc-btn"
                      onclick={() => openLogModal(tr.date, tr.id)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      class="dc-btn danger"
                      aria-label="Delete trade"
                      onclick={() => deletePlaybookEntry(tr.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>

                {#if tr.entryPrice || tr.stopLoss || tr.takeProfit || tr.setupType}
                  <div class="dc-levels mono">
                    {#if tr.setupType}<span class="dc-setup">{tr.setupType}</span>{/if}
                    {#if tr.entryPrice}<span>E: {tr.entryPrice}</span>{/if}
                    {#if tr.stopLoss}<span class="neg">SL: {tr.stopLoss}</span>{/if}
                    {#if tr.takeProfit}<span class="pos">TP: {tr.takeProfit}</span>{/if}
                    <span>R:R {formatEntryRR(tr)}</span>
                  </div>
                {/if}

                {#if tr.notes.trim()}
                  <p class="dc-notes">{tr.notes.trim()}</p>
                {/if}

                {#if atts.length > 0}
                  <div class="dc-thumbs">
                    {#each atts as att, idx (att.id)}
                      <button
                        type="button"
                        class="dc-thumb"
                        onclick={() =>
                          (lightboxState = {
                            attachments: atts,
                            index: idx,
                            label: `${tr.symbol} · ${formatShortDate(tr.date)}`
                          })}
                      >
                        <img src={getImageUrl(att.filename, imagesDir)} alt="Chart screenshot" />
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}

            {#each selectedSummary.linkedNotes as note (note.id)}
              {@const noteAtts = collectEntryAttachments(note)}
              <div class="day-card note-card">
                <div class="dc-top">
                  <div class="dc-sym">
                    <span class="note-pill">NOTE</span>
                    <SymbolIcon symbol={cleanChartSymbol(note.symbol)} size={15} />
                    <strong>{note.title.trim() || note.symbol}</strong>
                  </div>
                  <div class="dc-right">
                    <button
                      type="button"
                      class="dc-btn"
                      title="Log trade using this note & screenshots"
                      onclick={() => openLogModal(note.date, '__new__')}
                    >
                      + Log Trade
                    </button>
                    <button
                      type="button"
                      class="dc-btn danger"
                      aria-label="Remove note from journal"
                      onclick={() => deletePlaybookEntry(note.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>

                {#if note.notes.trim()}
                  <p class="dc-notes">{note.notes.trim()}</p>
                {/if}

                {#if noteAtts.length > 0}
                  <div class="dc-thumbs">
                    {#each noteAtts as att, idx (att.id)}
                      <button
                        type="button"
                        class="dc-thumb"
                        onclick={() =>
                          (lightboxState = {
                            attachments: noteAtts,
                            index: idx,
                            label: `${note.symbol} Note · ${formatShortDate(note.date)}`
                          })}
                      >
                        <img src={getImageUrl(att.filename, imagesDir)} alt="Note screenshot" />
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
      </div>

      <!-- RIGHT PANE (Full-Screen Wide Mode Only): Playbook Tables, Stats & Saved Notes -->
      {#if fullscreen}
        <div class="wide-right-col">
          <div class="wide-tabs-bar">
            <div class="wt-group" role="tablist" aria-label="Journal views">
              <button
                type="button"
                class:active={wideTab === 'trades'}
                onclick={() => (wideTab = 'trades')}
              >
                Trade Log ({scopedTradeEntries.length})
              </button>
              <button
                type="button"
                class:active={wideTab === 'stats'}
                onclick={() => (wideTab = 'stats')}
              >
                Playbook Stats ({setupBreakdown.length})
              </button>
              <button
                type="button"
                class:active={wideTab === 'notes'}
                onclick={() => (wideTab = 'notes')}
              >
                Saved Notes ({savedNotesEntries.length})
              </button>
            </div>

            {#if wideTab === 'trades'}
              <div class="wt-filters">
                <input
                  class="wt-search"
                  type="text"
                  placeholder="Filter symbol, setup, notes…"
                  bind:value={searchQuery}
                />
                <select class="wt-select" bind:value={setupFilter}>
                  <option value="all">All setups</option>
                  {#each allSetupTypes as st (st)}
                    <option value={st}>{st}</option>
                  {/each}
                </select>
              </div>
            {/if}
          </div>

          {#if wideTab === 'trades'}
            <div class="grade-filter-row">
              <div class="gf-pills">
                <button
                  type="button"
                  class:active={gradeFilter === 'all'}
                  onclick={() => (gradeFilter = 'all')}
                >
                  All
                </button>
                {#each knownGradeLabels as gl (gl)}
                  {@const gDef = findGradeDefinition(
                    playbookState,
                    gl,
                    setupFilter !== 'all' ? setupFilter : undefined
                  )}
                  <button
                    type="button"
                    class:active={gradeFilter.toLowerCase() === gl.toLowerCase()}
                    title={gDef?.description || `Filter grade ${gl}`}
                    onclick={() => (gradeFilter = gradeFilter.toLowerCase() === gl.toLowerCase() ? 'all' : gl)}
                  >
                    {gl}
                  </button>
                {/each}
                <span class="gf-sep"></span>
                <button
                  type="button"
                  class:active={symbolOnlyFilter}
                  onclick={() => (symbolOnlyFilter = !symbolOnlyFilter)}
                >
                  {activeSymbol || 'XAUUSD'}
                </button>
              </div>
              <div class="gf-right">
                {#if selectedExportEntries.length > 0}
                  <button
                    type="button"
                    class="gf-sel-clear"
                    onclick={() => (selectedTradeIds = [])}
                  >
                    Clear {selectedExportEntries.length} selected
                  </button>
                {/if}
                <button
                  type="button"
                  class="gf-cfg-btn"
                  title="Configure grades per strategy"
                  onclick={() => (gradeConfigStrategy = setupFilter !== 'all' ? setupFilter : '')}
                >
                  Grades
                </button>
              </div>
            </div>

            <div class="table-wrap">
              {#if filteredLedgerTrades.length === 0}
                <div class="table-empty">
                  No trades match these filters. Click <strong>+ Log Trade</strong> to add an entry.
                </div>
              {:else}
                <table class="jr-table tabular">
                  <thead>
                    <tr>
                      <th class="chk-col">
                        <input
                          type="checkbox"
                          aria-label="Select all filtered trades"
                          checked={allFilteredSelected}
                          onchange={toggleSelectAllFiltered}
                        />
                      </th>
                      <th>Date</th>
                      <th>Asset</th>
                      <th>Dir</th>
                      <th>Setup / Grade</th>
                      <th class="num">R:R</th>
                      <th class="num">Net P&amp;L</th>
                      <th class="num">Charts</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each filteredLedgerTrades as tr (tr.id)}
                      {@const chartCnt = collectEntryAttachments(tr).length}
                      {@const trTone = getGradeTone(playbookState, tr.grade, tr.setupType)}
                      {@const trDesc = findGradeDefinition(playbookState, tr.grade, tr.setupType)?.description}
                      <tr
                        class:selected-row={tr.date === selectedDateIso}
                        onclick={() => jumpToDate(tr.date)}
                      >
                        <td
                          class="chk-col"
                          onclick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            aria-label="Select {tr.symbol} trade on {tr.date}"
                            checked={selectedIdSet.has(tr.id)}
                            onchange={() => toggleSelectTrade(tr.id)}
                          />
                        </td>
                        <td class="mono dim">{tr.date}</td>
                        <td>
                          <div class="tbl-sym">
                            <SymbolIcon symbol={cleanChartSymbol(tr.symbol)} size={16} />
                            <strong>{tr.symbol}</strong>
                            {#if tr.simulated}<span class="sim-tag">SIM</span>{/if}
                          </div>
                        </td>
                        <td>
                          {#if tr.direction}
                            <span
                              class="dir-tag"
                              class:long={tr.direction === 'long'}
                              class:short={tr.direction === 'short'}
                            >
                              {tr.direction === 'long' ? 'Long' : 'Short'}
                            </span>
                          {:else}
                            <span class="dim">—</span>
                          {/if}
                        </td>
                        <td>
                          <div class="tbl-setup">
                            <span>{tr.setupType || '—'}</span>
                            <span
                              class="grade-tag tone-{trTone}"
                              title={trDesc || tr.grade}
                            >
                              {tr.grade}
                            </span>
                          </div>
                        </td>
                        <td class="num mono">{formatEntryRR(tr)}</td>
                        <td
                          class="num bold"
                          class:pos={(tr.pnlUsd ?? 0) > 0}
                          class:neg={(tr.pnlUsd ?? 0) < 0}
                        >
                          {typeof tr.pnlUsd === 'number' ? formatJournalPnl(tr.pnlUsd) : tr.outcome}
                        </td>
                        <td class="num dim">{chartCnt > 0 ? `${chartCnt}/3` : '—'}</td>
                        <td class="num">
                          <button
                            type="button"
                            class="tbl-act"
                            onclick={(e) => {
                              e.stopPropagation();
                              jumpToDate(tr.date);
                              openLogModal(tr.date, tr.id);
                            }}
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              {/if}
            </div>
          {:else if wideTab === 'stats'}
            <div class="table-wrap stats-stack">
              <div class="stats-sec-head">
                <div class="ssh-left">
                  <span class="ssh-title">Performance by Grade</span>
                  <select class="wt-select" bind:value={setupFilter}>
                    <option value="all">All strategies</option>
                    {#each allSetupTypes as st (st)}
                      <option value={st}>{st}</option>
                    {/each}
                  </select>
                </div>
                <button
                  type="button"
                  class="tbl-act"
                  onclick={() => (gradeConfigStrategy = setupFilter !== 'all' ? setupFilter : '')}
                >
                  Configure Grades
                </button>
              </div>

              {#if gradeBreakdown.length === 0}
                <div class="table-empty compact">No graded trades for this selection yet.</div>
              {:else}
                <table class="jr-table tabular">
                  <thead>
                    <tr>
                      <th>Grade</th>
                      <th>Meaning</th>
                      <th class="num">Trades</th>
                      <th class="num">W / L</th>
                      <th class="num">Win Rate</th>
                      <th class="num">Total R</th>
                      <th class="num">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each gradeBreakdown as row (row.grade)}
                      <tr
                        onclick={() => {
                          gradeFilter = row.grade;
                          wideTab = 'trades';
                        }}
                      >
                        <td>
                          <span class="grade-tag tone-{row.tone}">{row.grade}</span>
                        </td>
                        <td class="dim grade-desc-cell">{row.description || '—'}</td>
                        <td class="num">{row.count}</td>
                        <td class="num dim">{row.wins}W / {row.losses}L</td>
                        <td class="num">
                          {row.winRatePct !== null ? `${row.winRatePct}%` : '—'}
                        </td>
                        <td
                          class="num mono"
                          class:pos={(row.totalR ?? 0) > 0}
                          class:neg={(row.totalR ?? 0) < 0}
                        >
                          {row.totalR !== null ? formatRMultiple(row.totalR) : '—'}
                        </td>
                        <td
                          class="num bold"
                          class:pos={row.netPnl > 0}
                          class:neg={row.netPnl < 0}
                        >
                          {formatJournalPnl(row.netPnl)}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              {/if}

              <div class="stats-sec-head second">
                <span class="ssh-title">Performance by Strategy / Setup</span>
              </div>

              {#if setupBreakdown.length === 0}
                <div class="table-empty compact">Log trades with setup types to populate Playbook stats.</div>
              {:else}
                <table class="jr-table tabular">
                  <thead>
                    <tr>
                      <th>Setup Type</th>
                      <th class="num">Trades</th>
                      <th class="num">W / L</th>
                      <th class="num">Win Rate</th>
                      <th class="num">Total R</th>
                      <th class="num">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each setupBreakdown as row (row.setupType)}
                      <tr
                        onclick={() => {
                          setupFilter = row.setupType;
                          gradeFilter = 'all';
                          wideTab = 'trades';
                        }}
                      >
                        <td>
                          <div class="tbl-setup">
                            <strong>{row.setupType}</strong>
                            {#if hasCustomGradesForStrategy(playbookState, row.setupType)}
                              <span class="custom-grd-pill">Custom grades</span>
                            {/if}
                          </div>
                        </td>
                        <td class="num">{row.count}</td>
                        <td class="num dim">{row.wins}W / {row.losses}L</td>
                        <td class="num">
                          {row.winRatePct !== null ? `${row.winRatePct}%` : '—'}
                        </td>
                        <td
                          class="num mono"
                          class:pos={(row.totalR ?? 0) > 0}
                          class:neg={(row.totalR ?? 0) < 0}
                        >
                          {row.totalR !== null ? formatRMultiple(row.totalR) : '—'}
                        </td>
                        <td
                          class="num bold"
                          class:pos={row.netPnl > 0}
                          class:neg={row.netPnl < 0}
                        >
                          {formatJournalPnl(row.netPnl)}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              {/if}
            </div>
          {:else}
            <div class="notes-feed">
              {#if savedNotesEntries.length === 0}
                <div class="table-empty">
                  Star any note inside <strong>Notes</strong> to save it directly into your Journal
                  calendar.
                </div>
              {:else}
                {#each savedNotesEntries as n (n.id)}
                  {@const atts = collectEntryAttachments(n)}
                  <div class="day-card note-card">
                    <div class="dc-top">
                      <div class="dc-sym">
                        <span class="note-pill">NOTE</span>
                        <SymbolIcon symbol={cleanChartSymbol(n.symbol)} size={15} />
                        <strong>{n.title.trim() || n.symbol}</strong>
                        <span class="dim mono">{n.date}</span>
                      </div>
                      <div class="dc-right">
                        <button
                          type="button"
                          class="dc-btn"
                          onclick={() => jumpToDate(n.date)}
                        >
                          Show Day
                        </button>
                        <button
                          type="button"
                          class="dc-btn"
                          onclick={() => {
                            jumpToDate(n.date);
                            openLogModal(n.date, '__new__');
                          }}
                        >
                          + Log Trade
                        </button>
                      </div>
                    </div>
                    {#if n.notes.trim()}
                      <p class="dc-notes">{n.notes.trim()}</p>
                    {/if}
                    {#if atts.length > 0}
                      <div class="dc-thumbs">
                        {#each atts as att, idx (att.id)}
                          <button
                            type="button"
                            class="dc-thumb"
                            onclick={() =>
                              (lightboxState = {
                                attachments: atts,
                                index: idx,
                                label: `${n.symbol} Note · ${formatShortDate(n.date)}`
                              })}
                          >
                            <img src={getImageUrl(att.filename, imagesDir)} alt="Note chart" />
                          </button>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/each}
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</PanelShell>

{#if modalState}
  {@const mEntries = entriesByDate.get(modalState.dateIso) ?? []}
  {@const mTrades = mEntries.filter((e) => isJournalTradeEntry(e))}
  {@const mNotes = mEntries.filter((e) => e.sourceKind === 'note')}
  <LogTradeModal
    {theme}
    dateIso={modalState.dateIso}
    dayTrades={mTrades}
    dayNotes={mNotes}
    dayOverride={playbookState.dayOverrides?.[modalState.dateIso]}
    initialTradeId={modalState.initialTradeId}
    {allSetupTypes}
    {playbookState}
    {imagesDir}
    {activeSymbol}
    gradeConfigOpen={gradeConfigStrategy !== null}
    onConfigureGrades={(st) => (gradeConfigStrategy = st)}
    onClose={() => (modalState = null)}
  />
{/if}

{#if exportModalOpen}
  <ExportJournalModal
    {theme}
    state={playbookState}
    allEntries={scopedEntries}
    filteredEntries={filteredLedgerTrades}
    selectedEntries={selectedExportEntries}
    monthEntries={currentMonthEntries}
    monthLabel={`${MONTH_NAMES[month]} ${year}`}
    onClose={() => (exportModalOpen = false)}
  />
{/if}

{#if gradeConfigStrategy !== null}
  <GradeConfigModal
    {theme}
    state={playbookState}
    {allSetupTypes}
    initialStrategy={gradeConfigStrategy}
    onClose={() => (gradeConfigStrategy = null)}
  />
{/if}

{#if lightboxState}
  <ImageLightbox
    attachments={lightboxState.attachments}
    initialIndex={lightboxState.index}
    {imagesDir}
    metaLabel={lightboxState.label}
    onClose={() => (lightboxState = null)}
  />
{/if}

<style>
  .journal-root {
    --jr-bg: var(--dark-bg-base);
    --jr-shell-top: #111214;
    --jr-shell-bot: #0c0d0f;
    --jr-shell-border: rgba(255, 255, 255, 0.09);
    --jr-card-bg: #111215;
    --jr-border: rgba(255, 255, 255, 0.08);
    --jr-text: #e4e4e7;
    --jr-strong: #f4f4f5;
    --jr-muted: #a1a1aa;
    --jr-dim: #71717a;
    --jr-pos: #34d399;
    --jr-neg: #fb7185;
    --jr-hatch-bg: #181a1e;
    --jr-hatch-line: rgba(255, 255, 255, 0.055);
    --jr-sel-ring: #e4e4e7;

    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--jr-bg);
    color: var(--jr-text);
    overflow: hidden;
  }

  .journal-root.light {
    --jr-bg: #ffffff;
    --jr-shell-top: #ffffff;
    --jr-shell-bot: #f8f9fb;
    --jr-shell-border: #e2e6ee;
    --jr-card-bg: #f8f9fb;
    --jr-border: #e5e8ef;
    --jr-text: #131722;
    --jr-strong: #0f172a;
    --jr-muted: #5d6473;
    --jr-dim: #7c8494;
    --jr-pos: #059669;
    --jr-neg: #e11d48;
    --jr-hatch-bg: #eef0f4;
    --jr-hatch-line: rgba(15, 23, 42, 0.08);
    --jr-sel-ring: #131722;
  }

  /* Wide Top KPI Bar */
  .wide-kpi-bar {
    flex: 0 0 auto;
    padding: 10px 20px;
    border-bottom: 1px solid var(--jr-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }

  .kpi-strip {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
  }

  .kpi-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .kpi-k {
    font-size: 10.5px;
    color: var(--jr-dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .kpi-v {
    font-size: 14px;
    font-weight: 600;
    color: var(--jr-strong);
  }

  .kpi-div {
    width: 1px;
    height: 24px;
    background: var(--jr-border);
  }

  .kpi-controls {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .scope-seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 8px;
    border: 1px solid var(--jr-border);
    background: var(--jr-card-bg);
  }

  .scope-seg button {
    border: 0;
    border-radius: 6px;
    padding: 4px 9px;
    background: transparent;
    color: var(--jr-muted);
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .scope-seg button.active {
    background: var(--jr-strong);
    color: var(--jr-bg);
    font-weight: 600;
  }

  .audit-btn,
  .primary-log-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: 8px;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .audit-btn {
    border: 1px solid var(--jr-border);
    background: transparent;
    color: var(--jr-text);
  }

  .audit-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .primary-log-btn {
    border: 0;
    background: var(--jr-strong);
    color: var(--jr-bg);
  }

  /* AI Edge Audit Drawer */
  .audit-drawer {
    flex: 0 0 auto;
    padding: 12px 20px;
    border-bottom: 1px solid var(--jr-border);
    background: var(--jr-card-bg);
  }

  .audit-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
    font-size: 12.5px;
  }

  .audit-acts {
    display: flex;
    gap: 6px;
  }

  .audit-acts button {
    border: 1px solid var(--jr-border);
    background: transparent;
    color: var(--jr-muted);
    border-radius: 6px;
    padding: 2px 8px;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .audit-msg {
    margin: 0;
    font-size: 12px;
    color: var(--jr-muted);
  }

  .audit-cols {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }

  .audit-box {
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--jr-border);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .ab-k {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: var(--jr-dim);
  }

  .ab-h {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--jr-strong);
  }

  .ab-d {
    font-size: 11.5px;
    color: var(--jr-muted);
    line-height: 1.45;
  }

  .inject-btn {
    align-self: flex-start;
    margin-top: 4px;
    border: 1px solid var(--jr-border);
    background: transparent;
    color: var(--jr-text);
    border-radius: 6px;
    padding: 3px 8px;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  /* Layout Body */
  .journal-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .journal-root.fullscreen .journal-body {
    flex-direction: row;
  }

  .calendar-column {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .journal-root.fullscreen .calendar-column {
    flex: 0 0 56%;
    max-width: 780px;
    padding: 14px 22px 24px;
    border-right: 1px solid var(--jr-border);
  }

  /* Flat Trading P&L Calendar directly on App Background */
  .calendar-shell {
    background: transparent;
    border: 0;
    border-radius: 0;
    padding: 0;
    box-shadow: none;
  }

  .cal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }

  .month-nav {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .nav-arrow {
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--jr-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease;
  }

  .nav-arrow:hover {
    background: rgba(128, 128, 128, 0.14);
    color: var(--jr-strong);
  }

  .nav-arrow svg {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .month-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--jr-strong);
    min-width: 124px;
    text-align: center;
    user-select: none;
  }

  .cal-utils {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .util-btn {
    height: 28px;
    padding: 0 9px;
    border-radius: 8px;
    border: 1px solid var(--jr-border);
    background: rgba(128, 128, 128, 0.06);
    color: var(--jr-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease;
  }

  .util-btn:hover {
    background: rgba(128, 128, 128, 0.14);
    color: var(--jr-strong);
  }

  .rail-log-btn {
    height: 28px;
    padding: 0 11px;
    border: 0;
    border-radius: 8px;
    background: var(--jr-strong);
    color: var(--jr-bg);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 140ms ease;
  }

  .rail-log-btn:hover {
    opacity: 0.9;
  }

  /* Stats Summary Bar */
  .stats-summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    font-size: 12px;
    margin-bottom: 12px;
    padding: 0 2px;
  }

  .st-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .st-item.net {
    margin-left: auto;
  }

  .st-k {
    color: var(--jr-dim);
  }

  .st-v {
    color: var(--jr-strong);
    font-weight: 500;
  }

  /* Weekday Headers & Grid */
  .weekday-headers {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 6px;
    text-align: center;
    font-size: 11px;
    font-weight: 500;
    color: var(--jr-dim);
    user-select: none;
  }

  .weekday-headers.cols-7 {
    grid-template-columns: repeat(7, minmax(0, 1fr));
  }

  .calendar-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }

  .calendar-grid.cols-7 {
    grid-template-columns: repeat(7, minmax(0, 1fr));
  }

  .journal-root.fullscreen .weekday-headers,
  .journal-root.fullscreen .calendar-grid {
    gap: 8px;
  }

  .day-cell {
    position: relative;
    border-radius: 8px;
    padding: 6px 8px;
    min-height: 62px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    text-align: left;
    border: 1px solid transparent;
    cursor: pointer;
    font: inherit;
    transition: border-color 140ms ease, filter 140ms ease, box-shadow 140ms ease;
  }

  .journal-root.fullscreen .day-cell {
    min-height: 74px;
    padding: 8px 10px;
  }

  .day-cell.day-empty {
    background: transparent;
    border-color: transparent;
    cursor: default;
  }

  .day-cell:hover:not(.day-empty) {
    filter: brightness(1.08);
    border-color: rgba(255, 255, 255, 0.22) !important;
  }

  .journal-root.light .day-cell:hover:not(.day-empty) {
    filter: brightness(0.97);
    border-color: rgba(15, 23, 42, 0.25) !important;
  }

  .day-cell.is-selected {
    border-color: var(--jr-sel-ring) !important;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--jr-sel-ring) 45%, transparent);
    z-index: 2;
  }

  .day-cell.weekend-dim {
    opacity: 0.65;
  }

  .bg-hatched {
    background-color: var(--jr-hatch-bg);
    background-image: repeating-linear-gradient(
      -45deg,
      var(--jr-hatch-line) 0px,
      var(--jr-hatch-line) 1.5px,
      transparent 1.5px,
      transparent 6px
    );
  }

  .cell-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }

  .day-num {
    font-size: 11px;
    font-weight: 500;
    line-height: 1;
  }

  .note-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: #f59e0b;
    flex: 0 0 6px;
  }

  .cell-bottom {
    margin-top: auto;
    padding-top: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .pnl-row {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.15;
  }

  .journal-root.fullscreen .pnl-row {
    font-size: 13px;
  }

  .tri-ic {
    width: 7px;
    height: 7px;
    flex: 0 0 7px;
  }

  .pnl-txt {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .trades-txt {
    font-size: 9.5px;
    line-height: 1.15;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .journal-root.fullscreen .trades-txt {
    font-size: 10.5px;
  }

  /* Selected Day Footer Strip */
  .selected-day-bar {
    margin-top: 12px;
    padding: 10px 2px;
    border-top: 1px solid var(--jr-border);
    border-bottom: 1px solid var(--jr-border);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }

  .footer-left {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 11px;
  }

  .ft-date {
    color: var(--jr-strong);
    font-weight: 500;
  }

  .ft-pnl {
    font-weight: 600;
  }

  .ft-pnl.muted {
    color: var(--jr-dim);
  }

  .ft-trades {
    color: var(--jr-muted);
  }

  .ft-wr {
    color: var(--jr-text);
  }

  .ft-meta-pill {
    padding: 2px 7px;
    border-radius: 6px;
    border: 1px solid var(--jr-border);
    background: rgba(128, 128, 128, 0.1);
    color: var(--jr-strong);
    font: inherit;
    font-size: 10.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .ft-badge {
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 10.5px;
    font-weight: 500;
    background: rgba(128, 128, 128, 0.12);
    color: var(--jr-muted);
  }

  .ft-badge.note-badge {
    background: rgba(245, 158, 11, 0.14);
    color: #f59e0b;
  }

  .footer-right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .ft-action {
    border: 0;
    background: transparent;
    color: var(--jr-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    padding: 2px 4px;
  }

  .ft-action:hover {
    color: var(--jr-strong);
  }

  .ft-action svg {
    width: 11px;
    height: 11px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .kbd-inline {
    font-size: 10.5px;
    color: var(--jr-dim);
    user-select: none;
  }

  /* Selected Day Activity Inspector (Flat Hairline Rows) */
  .day-inspector {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .insp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 2px 4px;
  }

  .insp-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--jr-dim);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .insp-empty {
    padding: 14px 4px;
    font-size: 12px;
    color: var(--jr-dim);
  }

  .day-card {
    padding: 11px 4px;
    border-top: 1px solid var(--jr-border);
    background: transparent;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .day-card.note-card {
    padding-left: 10px;
    border-left: 2px solid #f59e0b;
  }

  .dc-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .dc-sym {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 12.5px;
  }

  .dc-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
  }

  .dc-pnl {
    font-size: 12.5px;
    font-weight: 700;
  }

  .dc-btn {
    border: 1px solid var(--jr-border);
    border-radius: 6px;
    background: transparent;
    color: var(--jr-muted);
    padding: 2px 7px;
    font: inherit;
    font-size: 10.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .dc-btn:hover {
    color: var(--jr-strong);
    background: rgba(128, 128, 128, 0.12);
  }

  .dc-btn.danger:hover {
    color: var(--jr-neg);
  }

  .dc-levels {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: 11px;
    color: var(--jr-muted);
  }

  .dc-setup {
    font-family: inherit;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(128, 128, 128, 0.12);
    color: var(--jr-text);
  }

  .dc-notes {
    margin: 0;
    font-size: 12px;
    line-height: 1.48;
    color: var(--jr-muted);
    white-space: pre-wrap;
    display: -webkit-box;
    line-clamp: 4;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .dc-thumbs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }

  .dc-thumb {
    padding: 0;
    border: 1px solid var(--jr-border);
    border-radius: 8px;
    overflow: hidden;
    background: transparent;
    cursor: zoom-in;
    aspect-ratio: 16 / 10;
  }

  .dc-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  /* Badges */
  .dir-tag,
  .grade-tag,
  .sim-tag,
  .note-pill {
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 10px;
    font-weight: 600;
  }

  .dir-tag.long {
    background: rgba(16, 185, 129, 0.16);
    color: var(--jr-pos);
  }

  .dir-tag.short {
    background: rgba(244, 63, 94, 0.16);
    color: var(--jr-neg);
  }

  .grade-tag {
    background: rgba(128, 128, 128, 0.14);
    color: var(--jr-muted);
  }

  .grade-tag.tone-emerald {
    background: rgba(16, 185, 129, 0.16);
    color: var(--jr-pos);
  }

  .grade-tag.tone-blue {
    background: rgba(59, 130, 246, 0.16);
    color: #60a5fa;
  }

  .grade-tag.tone-amber {
    background: rgba(245, 158, 11, 0.16);
    color: #f59e0b;
  }

  .grade-tag.tone-rose {
    background: rgba(244, 63, 94, 0.16);
    color: var(--jr-neg);
  }

  .journal-root.light .grade-tag.tone-blue {
    color: #2563eb;
  }

  .journal-root.light .grade-tag.tone-amber {
    color: #b45309;
  }

  .custom-grd-pill {
    font-size: 10px;
    font-weight: 500;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(41, 98, 255, 0.14);
    color: #60a5fa;
  }

  .journal-root.light .custom-grd-pill {
    color: #2563eb;
  }

  .sim-tag {
    background: rgba(41, 98, 255, 0.16);
    color: #60a5fa;
  }

  .note-pill {
    background: rgba(245, 158, 11, 0.16);
    color: #f59e0b;
  }

  /* Wide Right Column: Playbook Tables & Stats */
  .wide-right-col {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .wide-tabs-bar {
    flex: 0 0 auto;
    padding: 12px 18px 10px;
    border-bottom: 1px solid var(--jr-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }

  .wt-group {
    display: inline-flex;
    gap: 4px;
  }

  .wt-group button {
    border: 0;
    border-radius: 8px;
    padding: 6px 11px;
    background: transparent;
    color: var(--jr-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .wt-group button.active {
    background: rgba(128, 128, 128, 0.16);
    color: var(--jr-strong);
    font-weight: 600;
  }

  .wt-filters {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .wt-search,
  .wt-select {
    height: 28px;
    border-radius: 7px;
    border: 1px solid var(--jr-border);
    background: var(--jr-card-bg);
    color: var(--jr-text);
    padding: 0 9px;
    font: inherit;
    font-size: 11.5px;
    outline: none;
  }

  .wt-search {
    width: 170px;
  }

  .grade-filter-row {
    flex: 0 0 auto;
    padding: 8px 18px;
    border-bottom: 1px solid var(--jr-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .gf-pills,
  .gf-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .gf-sep {
    width: 1px;
    height: 14px;
    background: var(--jr-border);
    margin: 0 2px;
  }

  .grade-filter-row button {
    height: 24px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--jr-border);
    background: transparent;
    color: var(--jr-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .grade-filter-row button.active {
    background: var(--jr-strong);
    color: var(--jr-bg);
    border-color: transparent;
    font-weight: 600;
  }

  .gf-sel-clear {
    border-style: dashed !important;
  }

  .chk-col {
    width: 28px;
    padding-right: 0 !important;
  }

  .chk-col input {
    cursor: pointer;
    accent-color: #2962ff;
  }

  .stats-stack {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .stats-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 18px 2px;
  }

  .stats-sec-head.second {
    padding-top: 14px;
    border-top: 1px solid var(--jr-border);
  }

  .ssh-left {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .ssh-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--jr-muted);
  }

  .grade-desc-cell {
    max-width: 220px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .table-empty.compact {
    padding: 18px;
  }

  .table-wrap,
  .notes-feed {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .notes-feed {
    padding: 14px 18px 24px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .table-empty {
    padding: 44px 24px;
    text-align: center;
    font-size: 12.5px;
    color: var(--jr-dim);
  }

  .jr-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  .jr-table thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--jr-bg);
    border-bottom: 1px solid var(--jr-border);
    padding: 9px 12px;
    text-align: left;
    font-size: 11px;
    font-weight: 600;
    color: var(--jr-dim);
    white-space: nowrap;
  }

  .jr-table tbody td {
    padding: 9px 12px;
    border-bottom: 1px solid var(--jr-border);
    vertical-align: middle;
    white-space: nowrap;
  }

  .jr-table tbody tr {
    cursor: pointer;
    transition: background-color 110ms ease;
  }

  .jr-table tbody tr:hover {
    background: rgba(128, 128, 128, 0.08);
  }

  .jr-table tbody tr.selected-row {
    background: rgba(128, 128, 128, 0.13);
  }

  .tbl-sym,
  .tbl-setup {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .tbl-act {
    border: 1px solid var(--jr-border);
    border-radius: 6px;
    background: transparent;
    color: var(--jr-muted);
    padding: 2px 8px;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .tbl-act:hover {
    color: var(--jr-strong);
  }

  .num {
    text-align: right;
  }

  .bold {
    font-weight: 600;
  }

  .pos {
    color: var(--jr-pos);
  }

  .neg {
    color: var(--jr-neg);
  }

  .dim {
    color: var(--jr-dim);
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }

  .mono {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
</style>
