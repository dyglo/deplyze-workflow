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
      <button class="close-btn" type="button" aria-label="Close" onclick={onClose}>×</button>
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
    --bg: #111316;
    --panel: #171a1f;
    --border: rgba(255, 255, 255, 0.1);
    --text: #e8eaed;
    --muted: #8b919d;
    --hover: rgba(255, 255, 255, 0.06);
    --accent: #2962ff;
    position: fixed;
    inset: 0;
    z-index: 120;
    background: rgba(0, 0, 0, 0.64);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .exp-backdrop.light {
    --bg: #ffffff;
    --panel: #f6f7f9;
    --border: #dfe3eb;
    --text: #131722;
    --muted: #6a6d78;
    --hover: rgba(15, 23, 42, 0.05);
  }

  .exp-card {
    width: 100%;
    max-width: 560px;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .exp-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 18px 12px;
    border-bottom: 1px solid var(--border);
  }

  .exp-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }

  .exp-sub {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted);
  }

  .close-btn {
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 6px;
  }

  .close-btn:hover {
    background: var(--hover);
    color: var(--text);
  }

  .exp-notice {
    margin: 12px 18px 0;
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: rgba(8, 153, 129, 0.14);
    border: 1px solid rgba(8, 153, 129, 0.35);
    color: #089981;
  }

  .exp-notice.err {
    background: rgba(242, 54, 69, 0.14);
    border-color: rgba(242, 54, 69, 0.35);
    color: #f23645;
  }

  .exp-notice button {
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 15px;
    cursor: pointer;
  }

  .exp-body {
    padding: 16px 18px;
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
    color: var(--muted);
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
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }

  .scope-chip span {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .scope-chip.active {
    border-color: var(--accent);
    background: rgba(41, 98, 255, 0.14);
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
    color: var(--muted);
  }

  .date-row input {
    height: 32px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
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
    padding: 10px 11px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .fmt-card:hover {
    border-color: rgba(41, 98, 255, 0.45);
  }

  .fmt-card.active {
    border-color: var(--accent);
    background: rgba(41, 98, 255, 0.12);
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
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--hover);
    color: var(--muted);
  }

  .fmt-card p {
    margin: 0;
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.38;
  }

  .opt-check {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    color: var(--text);
    cursor: pointer;
    margin-top: 2px;
  }

  .exp-foot {
    padding: 12px 18px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .exp-summary {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .exp-summary strong {
    color: var(--text);
  }

  .foot-btns {
    display: flex;
    gap: 8px;
  }

  .btn-ghost,
  .btn-primary {
    height: 32px;
    padding: 0 14px;
    border-radius: 7px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .btn-ghost {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--text);
  }

  .btn-primary {
    border: 0;
    background: var(--accent);
    color: #fff;
  }

  .btn-primary:disabled,
  .btn-ghost:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
