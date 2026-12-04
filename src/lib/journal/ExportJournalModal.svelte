<script lang="ts">
  import { isTauri } from '@tauri-apps/api/core';
  import { onMount } from 'svelte';
  import type { PlaybookEntry, PlaybookState } from '../playbook/store';
  import {
    collectUniqueScreenshotFilenames,
    exportJournalData,
    type JournalExportFormat
  } from './export';
  import { isJournalTradeEntry } from './helpers';

  interface Props {
    theme: 'dark' | 'light';
    state: PlaybookState;
    allEntries: PlaybookEntry[];
    filteredEntries: PlaybookEntry[];
    selectedEntries: PlaybookEntry[];
    monthEntries: PlaybookEntry[];
    monthLabel: string;
    onClose: () => void;
  }

  type ExportScope = 'all' | 'filtered' | 'selected' | 'month' | 'range';

  let {
    theme,
    state: playbookState,
    allEntries,
    filteredEntries,
    selectedEntries,
    monthEntries,
    monthLabel,
    onClose
  }: Props = $props();

  const desktopMode = isTauri();

  let scope = $state<ExportScope>('all');
  let format = $state<JournalExportFormat>('html');
  let includeScreenshots = $state(true);
  let includeSavedNotes = $state(false);
  let startDate = $state('');
  let endDate = $state('');
  let busy = $state(false);
  let statusNotice = $state<{ kind: 'ok' | 'err'; text: string } | null>(null);

  onMount(() => {
    if (selectedEntries.length > 0) {
      scope = 'selected';
    } else if (filteredEntries.length > 0 && filteredEntries.length < allEntries.length) {
      scope = 'filtered';
    } else {
      scope = 'all';
    }

    const dates = allEntries
      .map((e) => e.date)
      .filter(Boolean)
      .sort();
    if (dates.length > 0) {
      startDate = dates[0];
      endDate = dates[dates.length - 1];
    }
  });

  const savedNotesCount = $derived(
    allEntries.filter((e) => !isJournalTradeEntry(e)).length
  );

  const resolvedEntries = $derived.by((): PlaybookEntry[] => {
    let base: PlaybookEntry[];
    if (scope === 'selected') {
      base = selectedEntries;
    } else if (scope === 'filtered') {
      base = filteredEntries;
    } else if (scope === 'month') {
      base = monthEntries;
    } else if (scope === 'range') {
      base = allEntries.filter((e) => {
        if (startDate && e.date < startDate) return false;
        if (endDate && e.date > endDate) return false;
        return true;
      });
    } else {
      base = allEntries;
    }

    const list = includeSavedNotes ? base : base.filter((e) => isJournalTradeEntry(e));
    return [...list].sort(
      (a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt)
    );
  });

  const screenshotCount = $derived(collectUniqueScreenshotFilenames(resolvedEntries).length);

  const scopeLabel = $derived.by(() => {
    if (scope === 'selected') return `Selected Entries (${resolvedEntries.length})`;
    if (scope === 'filtered') return `Filtered View (${resolvedEntries.length})`;
    if (scope === 'month') return `${monthLabel} (${resolvedEntries.length})`;
    if (scope === 'range') {
      return `${startDate || 'Start'} to ${endDate || 'Present'}`;
    }
    return `All Journal Entries (${resolvedEntries.length})`;
  });

  function handleWindowKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !busy) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  async function handleExport() {
    if (busy || resolvedEntries.length === 0) return;
    busy = true;
    statusNotice = null;
    try {
      const res = await exportJournalData({
        entries: resolvedEntries,
        state: playbookState,
        format,
        includeScreenshots: format !== 'csv' && includeScreenshots,
        scopeLabel
      });
      if (res.path) {
        const shotTxt =
          res.screenshotsCount > 0
            ? ` and ${res.screenshotsCount} screenshot${res.screenshotsCount === 1 ? '' : 's'}`
            : '';
        statusNotice = {
          kind: 'ok',
          text: `Exported ${res.entriesCount} entr${res.entriesCount === 1 ? 'y' : 'ies'}${shotTxt}.`
        };
      }
    } catch (err) {
      statusNotice = { kind: 'err', text: String(err) };
    }
    busy = false;
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="exp-backdrop"
  class:light={theme === 'light'}
  role="dialog"
  aria-modal="true"
  aria-labelledby="expModalTitle"
  tabindex="-1"
  onclick={(e) => {
    if (e.target === e.currentTarget && !busy) onClose();
  }}
>
  <div class="exp-card">
    <div class="exp-head">
      <div>
        <h2 id="expModalTitle" class="exp-title">Export Journal</h2>
        <p class="exp-sub">Export all entries or a specific selection for backup, spreadsheets, or sharing</p>
      </div>
      <button class="close-btn" type="button" aria-label="Close" onclick={onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>

    {#if statusNotice}
      <div class="exp-notice" class:err={statusNotice.kind === 'err'} role="status">
        <span>{statusNotice.text}</span>
        <button type="button" onclick={() => (statusNotice = null)}>×</button>
      </div>
    {/if}

    <div class="exp-body">
      <!-- Scope -->
      <div class="exp-section">
        <span class="sec-lbl">1. What to Export</span>
        <div class="scope-grid">
          <button
            type="button"
            class="scope-chip"
            class:active={scope === 'all'}
            onclick={() => (scope = 'all')}
          >
            <strong>All Entries</strong>
            <span>{allEntries.filter((e) => includeSavedNotes || isJournalTradeEntry(e)).length}</span>
          </button>

          {#if selectedEntries.length > 0}
            <button
              type="button"
              class="scope-chip"
              class:active={scope === 'selected'}
              onclick={() => (scope = 'selected')}
            >
              <strong>Selected</strong>
              <span>{selectedEntries.length}</span>
            </button>
          {/if}

          <button
            type="button"
            class="scope-chip"
            class:active={scope === 'filtered'}
            onclick={() => (scope = 'filtered')}
          >
            <strong>Current Filter</strong>
            <span>{filteredEntries.length}</span>
          </button>

          <button
            type="button"
            class="scope-chip"
            class:active={scope === 'month'}
            onclick={() => (scope = 'month')}
          >
            <strong>{monthLabel}</strong>
            <span>{monthEntries.filter((e) => includeSavedNotes || isJournalTradeEntry(e)).length}</span>
          </button>

          <button
            type="button"
            class="scope-chip"
            class:active={scope === 'range'}
            onclick={() => (scope = 'range')}
          >
            <strong>Date Range</strong>
            <span>Custom</span>
          </button>
        </div>

        {#if scope === 'range'}
          <div class="date-row">
            <label>
              <span>From</span>
              <input type="date" bind:value={startDate} />
            </label>
            <label>
              <span>To</span>
              <input type="date" bind:value={endDate} />
            </label>
          </div>
        {/if}

        {#if savedNotesCount > 0}
          <label class="opt-check">
            <input type="checkbox" bind:checked={includeSavedNotes} />
            <span>Include saved journal notes without P&amp;L ({savedNotesCount})</span>
          </label>
        {/if}
      </div>

      <!-- Format -->
      <div class="exp-section">
        <span class="sec-lbl">2. Format</span>
        <div class="fmt-grid">
          <button
            type="button"
            class="fmt-card"
            class:active={format === 'html'}
            onclick={() => (format = 'html')}
          >
            <div class="fmt-top">
              <strong>Shareable Report</strong>
              <span class="ext">.html</span>
            </div>
            <p>Readable, print/PDF-ready document with stats &amp; embedded chart screenshots.</p>
          </button>

          <button
            type="button"
            class="fmt-card"
            class:active={format === 'csv'}
            onclick={() => (format = 'csv')}
          >
            <div class="fmt-top">
              <strong>Spreadsheet</strong>
              <span class="ext">.csv</span>
            </div>
            <p>Excel &amp; Google Sheets compatible table with P&amp;L, R:R, setup, grade &amp; notes.</p>
          </button>

          <button
            type="button"
            class="fmt-card"
            class:active={format === 'json'}
            onclick={() => (format = 'json')}
          >
            <div class="fmt-top">
              <strong>Structured Data</strong>
              <span class="ext">.json</span>
            </div>
            <p>Full lossless entries, strategy grade definitions, and optional embedded screenshots.</p>
          </button>

          {#if desktopMode}
            <button
              type="button"
              class="fmt-card"
              class:active={format === 'zip'}
              onclick={() => (format = 'zip')}
            >
              <div class="fmt-top">
                <strong>Complete Package</strong>
                <span class="ext">.zip</span>
              </div>
              <p>CSV + JSON + HTML report bundled with full-resolution screenshot image files.</p>
            </button>
          {/if}
        </div>

        {#if format !== 'csv'}
          <label class="opt-check">
            <input type="checkbox" bind:checked={includeScreenshots} />
            <span>
              Include chart screenshots ({screenshotCount} file{screenshotCount === 1 ? '' : 's'})
            </span>
          </label>
        {/if}
      </div>
    </div>

    <div class="exp-foot">
      <span class="exp-summary">
        Ready: <strong>{resolvedEntries.length}</strong> entr{resolvedEntries.length === 1 ? 'y' : 'ies'}
        {#if format !== 'csv' && includeScreenshots && screenshotCount > 0}
          · <strong>{screenshotCount}</strong> screenshot{screenshotCount === 1 ? '' : 's'}
        {/if}
      </span>
      <div class="foot-btns">
        <button type="button" class="btn-ghost" disabled={busy} onclick={onClose}>Cancel</button>
        <button
          type="button"
          class="btn-primary"
          disabled={busy || resolvedEntries.length === 0}
          onclick={() => void handleExport()}
        >
          {busy ? 'Exporting…' : `Export .${format}`}
        </button>
      </div>
    </div>
  </div>
</div>

<style>
  .exp-backdrop {
    --m-bg: var(--dark-bg-glass);
    --m-sub-bg: rgba(255, 255, 255, 0.025);
    --m-inp-bg: var(--dark-bg-input-glass);
    --m-border: var(--dark-border-control);
    --m-border-soft: var(--dark-border-subtle);
    --m-text: var(--dark-text-strong);
    --m-muted: var(--dark-text-soft);
    --m-dim: var(--dark-text-secondary);
    --m-cta-bg: var(--dark-cta-bg);
    --m-cta-fg: var(--dark-cta-fg);
    --m-hover: rgba(255, 255, 255, 0.06);

    position: fixed;
    inset: 0;
    z-index: 240;
    background: rgba(0, 0, 0, 0.38);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .exp-backdrop.light {
    --m-bg: rgba(255, 255, 255, 0.92);
    --m-sub-bg: rgba(15, 23, 42, 0.025);
    --m-inp-bg: rgba(255, 255, 255, 0.82);
    --m-border: #dce0e8;
    --m-border-soft: #e7eaf0;
    --m-text: #131722;
    --m-muted: #5d6473;
    --m-dim: #787b86;
    --m-cta-bg: #131722;
    --m-cta-fg: #ffffff;
    --m-hover: rgba(15, 23, 42, 0.05);
    background: rgba(15, 23, 42, 0.2);
  }

  .exp-card {
    width: 100%;
    max-width: 560px;
    background: var(--m-bg);
    color: var(--m-text);
    border: 1px solid var(--dark-border-glass);
    border-radius: 12px;
    -webkit-backdrop-filter: blur(22px) saturate(135%);
    backdrop-filter: blur(22px) saturate(135%);
    box-shadow: var(--dark-shadow-modal);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .exp-backdrop.light .exp-card {
    border-color: #e0e3eb;
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    backdrop-filter: blur(20px) saturate(140%);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
  }

  .exp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 13px 20px;
    border-bottom: 1px solid var(--m-border-soft);
  }

  .exp-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.2;
  }

  .exp-sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--m-dim);
  }

  .close-btn {
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--m-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
  }

  .close-btn svg {
    width: 16px;
    height: 16px;
    stroke: currentColor;
    stroke-width: 2;
    fill: none;
    stroke-linecap: round;
  }

  .close-btn:hover {
    background: var(--m-hover);
    color: var(--m-text);
  }

  .exp-notice {
    margin: 12px 20px 0;
    padding: 8px 11px;
    border-radius: 9px;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(16, 185, 129, 0.32);
    color: #34d399;
  }

  .exp-notice.err {
    background: rgba(244, 63, 94, 0.12);
    border-color: rgba(244, 63, 94, 0.32);
    color: #fb7185;
  }

  .exp-backdrop.light .exp-notice {
    color: #059669;
  }

  .exp-backdrop.light .exp-notice.err {
    color: #e11d48;
  }

  .exp-notice button {
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 15px;
    cursor: pointer;
  }

  .exp-body {
    padding: 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .exp-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .sec-lbl {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--m-dim);
  }

  .scope-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .scope-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 9px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .scope-chip strong {
    color: var(--m-text);
    font-weight: 500;
  }

  .scope-chip span {
    font-size: 11px;
    color: var(--m-dim);
    font-variant-numeric: tabular-nums;
  }

  .scope-chip.active {
    border-color: transparent;
    background: var(--m-cta-bg);
    color: var(--m-cta-fg);
  }

  .scope-chip.active strong,
  .scope-chip.active span {
    color: var(--m-cta-fg);
    opacity: 0.92;
  }

  .date-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 2px;
  }

  .date-row label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
    color: var(--m-dim);
  }

  .date-row input {
    height: 34px;
    padding: 0 9px;
    border-radius: 9px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    font: inherit;
    font-size: 12px;
  }

  .fmt-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .fmt-card {
    text-align: left;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    font: inherit;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .fmt-card:hover {
    background: var(--m-hover);
  }

  .fmt-card.active {
    border-color: rgba(255, 255, 255, 0.34);
    background: rgba(255, 255, 255, 0.08);
  }

  .exp-backdrop.light .fmt-card.active {
    border-color: #131722;
    background: rgba(19, 23, 34, 0.06);
  }

  .fmt-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 12.5px;
  }

  .ext {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--m-hover);
    color: var(--m-muted);
  }

  .fmt-card p {
    margin: 0;
    font-size: 11.5px;
    color: var(--m-dim);
    line-height: 1.38;
  }

  .opt-check {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    color: var(--m-muted);
    cursor: pointer;
    margin-top: 2px;
  }

  .exp-foot {
    padding: 12px 20px;
    border-top: 1px solid var(--m-border-soft);
    background: var(--m-sub-bg);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .exp-summary {
    font-size: 11.5px;
    color: var(--m-dim);
    font-variant-numeric: tabular-nums;
  }

  .exp-summary strong {
    color: var(--m-text);
  }

  .foot-btns {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .btn-ghost {
    border: 0;
    border-radius: 10px;
    padding: 8px 13px;
    background: transparent;
    color: var(--m-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .btn-ghost:hover:not(:disabled) {
    background: rgba(128, 128, 128, 0.12);
    color: var(--m-text);
  }

  .btn-primary {
    border: 0;
    border-radius: 10px;
    padding: 8px 16px;
    background: var(--m-cta-bg);
    color: var(--m-cta-fg);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-primary:hover:not(:disabled) {
    opacity: 0.9;
  }

  .btn-primary:disabled,
  .btn-ghost:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
