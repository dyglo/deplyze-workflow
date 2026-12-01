<script lang="ts">
  import { onMount, tick } from 'svelte';
  import {
    dispatchActiveObjectAction,
    subscribeActiveObjectTree,
    type ActiveObjectTreeState,
    type ChartObjectTreeItem
  } from './persistenceStore';

  interface Props {
    theme: 'dark' | 'light';
    activeSymbol: string;
    activeFullSymbol?: string;
  }

  let { theme, activeSymbol, activeFullSymbol = '' }: Props = $props();

  let treeState = $state<ActiveObjectTreeState>({
    paneId: null,
    connected: false,
    tree: null
  });
  let selectedId = $state<string | null>(null);
  let editingId = $state<string | null>(null);
  let editingText = $state('');
  let renameInputEl = $state<HTMLInputElement | null>(null);
  let busyId = $state<string | null>(null);

  onMount(() => {
    const unsub = subscribeActiveObjectTree((next) => {
      treeState = next;
    });
    return () => {
      unsub();
    };
  });

  const items = $derived(treeState.tree?.items ?? []);
  const indicators = $derived(items.filter((i) => i.kind === 'indicator'));
  const drawings = $derived(items.filter((i) => i.kind === 'drawing'));
  const totalCount = $derived(indicators.length + drawings.length);

  const allDrawingsHidden = $derived(
    drawings.length > 0 && drawings.every((d) => !d.visible)
  );
  const allDrawingsLocked = $derived(
    drawings.length > 0 && drawings.every((d) => d.locked)
  );

  const seriesHeader = $derived.by(() => {
    const rawSym = treeState.tree?.symbol || activeFullSymbol || activeSymbol || 'XAUUSD';
    const parts = rawSym.split(':');
    const exchange = parts.length > 1 ? parts[0] : '';
    const ticker = parts.length > 1 ? parts.slice(1).join(':') : parts[0];
    const tf = formatInterval(treeState.tree?.interval || '');
    return {
      ticker: ticker || activeSymbol || 'Chart',
      exchange,
      tf
    };
  });

  function formatInterval(raw: string): string {
    const s = (raw || '').trim().toUpperCase();
    if (!s) return '';
    if (s === 'D' || s === '1D') return '1D';
    if (s === 'W' || s === '1W') return '1W';
    if (s === 'M' || s === '1M') return '1M';
    if (/^\d+$/.test(s)) {
      const mins = Number(s);
      if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
      return `${mins}m`;
    }
    return s.toLowerCase();
  }

  function iconKind(item: ChartObjectTreeItem): string {
    if (item.kind === 'indicator') return 'indicator';
    const t = `${item.type} ${item.toolLabel}`.toLowerCase();
    if (t.includes('horz') || t.includes('horizontal')) return 'horz';
    if (t.includes('vert') || t.includes('vertical')) return 'vert';
    if (t.includes('rect') || t.includes('box') || t.includes('range') || t.includes('zone')) {
      return 'rect';
    }
    if (t.includes('fib')) return 'fib';
    if (t.includes('channel') || t.includes('pitchfork')) return 'channel';
    if (t.includes('text') || t.includes('note') || t.includes('callout') || t.includes('label')) {
      return 'text';
    }
    if (t.includes('riskreward') || t.includes('position')) return 'position';
    if (t.includes('circle') || t.includes('ellipse') || t.includes('arc')) return 'circle';
    if (t.includes('brush') || t.includes('highlighter') || t.includes('path') || t.includes('curve')) {
      return 'brush';
    }
    return 'trend';
  }

  async function runAction(
    id: string | null,
    fn: () => Promise<unknown>
  ) {
    busyId = id ?? '__batch__';
    try {
      await fn();
    } finally {
      if (busyId === (id ?? '__batch__')) {
        busyId = null;
      }
    }
  }

  function handleSelect(item: ChartObjectTreeItem) {
    if (editingId === item.id) return;
    selectedId = item.id;
    void dispatchActiveObjectAction({ action: 'select', id: item.id });
  }

  function handleToggleVisible(item: ChartObjectTreeItem, e: MouseEvent) {
    e.stopPropagation();
    void runAction(item.id, () =>
      dispatchActiveObjectAction({ action: 'toggleVisible', id: item.id })
    );
  }

  function handleToggleLocked(item: ChartObjectTreeItem, e: MouseEvent) {
    e.stopPropagation();
    void runAction(item.id, () =>
      dispatchActiveObjectAction({ action: 'toggleLocked', id: item.id })
    );
  }

  function handleDelete(item: ChartObjectTreeItem, e: MouseEvent) {
    e.stopPropagation();
    if (selectedId === item.id) selectedId = null;
    if (editingId === item.id) editingId = null;
    void runAction(item.id, () =>
      dispatchActiveObjectAction({ action: 'delete', id: item.id })
    );
  }

  async function startRename(item: ChartObjectTreeItem, e?: MouseEvent) {
    if (e) e.stopPropagation();
    if (item.kind !== 'drawing') return;
    editingId = item.id;
    editingText = item.customTitle || item.title || item.toolLabel;
    await tick();
    renameInputEl?.focus();
    renameInputEl?.select();
  }

  function cancelRename() {
    editingId = null;
    editingText = '';
  }

  function commitRename(item: ChartObjectTreeItem) {
    if (editingId !== item.id) return;
    const nextTitle = editingText.trim();
    editingId = null;
    editingText = '';
    if (nextTitle === (item.customTitle || item.title)) return;
    void runAction(item.id, () =>
      dispatchActiveObjectAction({ action: 'rename', id: item.id, value: nextTitle })
    );
  }

  function handleToggleAllVisible() {
    if (drawings.length === 0) return;
    const nextVisible = allDrawingsHidden;
    void runAction(null, () =>
      dispatchActiveObjectAction({ action: 'setAllDrawingsVisible', value: nextVisible })
    );
  }

  function handleToggleAllLocked() {
    if (drawings.length === 0) return;
    const nextLocked = !allDrawingsLocked;
    void runAction(null, () =>
      dispatchActiveObjectAction({ action: 'setAllDrawingsLocked', value: nextLocked })
    );
  }
</script>

<div class="ot-card" class:light={theme === 'light'}>
  <div class="ot-head">
    <div class="ot-head-left">
      <span class="ot-title">Object Tree</span>
      {#if totalCount > 0}
        <span class="ot-count">{totalCount}</span>
      {/if}
    </div>

    {#if drawings.length > 0}
      <div class="ot-batch">
        <button
          class="ot-icon-btn"
          class:active={allDrawingsLocked}
          type="button"
          title={allDrawingsLocked ? 'Unlock all drawings' : 'Lock all drawings'}
          aria-label={allDrawingsLocked ? 'Unlock all drawings' : 'Lock all drawings'}
          disabled={busyId !== null}
          onclick={handleToggleAllLocked}
        >
          {#if allDrawingsLocked}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="3.5" y="7.5" width="9" height="6" rx="1.4" />
              <path d="M5.5 7.5V5.3a2.5 2.5 0 0 1 5 0v2.2" />
            </svg>
          {:else}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="3.5" y="7.5" width="9" height="6" rx="1.4" />
              <path d="M5.5 7.5V5.3a2.5 2.5 0 0 1 4.8-1" />
            </svg>
          {/if}
        </button>

        <button
          class="ot-icon-btn"
          class:active={allDrawingsHidden}
          type="button"
          title={allDrawingsHidden ? 'Show all drawings' : 'Hide all drawings'}
          aria-label={allDrawingsHidden ? 'Show all drawings' : 'Hide all drawings'}
          disabled={busyId !== null}
          onclick={handleToggleAllVisible}
        >
          {#if allDrawingsHidden}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
              <path d="m3 3 10 10" />
            </svg>
          {:else}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
              <circle cx="8" cy="8" r="1.7" />
            </svg>
          {/if}
        </button>
      </div>
    {/if}
  </div>

  <!-- Series root row (matches TradingView Object Tree top row) -->
  <div class="ot-series-row">
    <span class="ot-glyph series" aria-hidden="true">
      <svg viewBox="0 0 16 16">
        <path d="M5 3v10M11 3v10" />
        <rect x="3.7" y="5.5" width="2.6" height="4.5" rx="0.5" fill="currentColor" stroke="none" />
        <rect x="9.7" y="6.2" width="2.6" height="4.2" rx="0.5" />
      </svg>
    </span>
    <span class="ot-series-label">
      <strong>{seriesHeader.ticker}</strong>{#if seriesHeader.exchange}<span class="ot-series-meta"> · {seriesHeader.exchange}</span>{/if}{#if seriesHeader.tf}<span class="ot-series-meta">, {seriesHeader.tf}</span>{/if}
    </span>
  </div>

  {#if !treeState.connected && totalCount === 0}
    <div class="ot-empty">Connecting to chart…</div>
  {:else if totalCount === 0}
    <div class="ot-empty">
      Draw on the chart or add an indicator to inspect, rename, lock, or toggle it here.
    </div>
  {:else}
    <div class="ot-list" role="tree" aria-label="Chart objects">
      {#each indicators as item (item.id)}
        <div
          class="ot-row"
          class:hidden-item={!item.visible}
          class:selected={selectedId === item.id}
          role="treeitem"
          aria-selected={selectedId === item.id}
          tabindex="0"
          onclick={() => handleSelect(item)}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleSelect(item);
            }
          }}
        >
          <span class="ot-glyph indicator" aria-hidden="true">
            <svg viewBox="0 0 16 16">
              <path d="M2 10.5c1.7-3.5 3.4-5 5-3s3.2 3.2 7-3" />
            </svg>
          </span>
          <span class="ot-label" title={item.title}>{item.title}</span>
          <div class="ot-actions">
            <button
              class="ot-icon-btn"
              class:always-show={!item.visible}
              class:active={!item.visible}
              type="button"
              title={item.visible ? 'Hide indicator' : 'Show indicator'}
              aria-label={item.visible ? `Hide ${item.title}` : `Show ${item.title}`}
              onclick={(e) => handleToggleVisible(item, e)}
            >
              {#if item.visible}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
                  <circle cx="8" cy="8" r="1.7" />
                </svg>
              {:else}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
                  <path d="m3 3 10 10" />
                </svg>
              {/if}
            </button>
            <button
              class="ot-icon-btn danger"
              type="button"
              title="Remove indicator"
              aria-label={`Remove ${item.title}`}
              onclick={(e) => handleDelete(item, e)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 4.5h9M6.2 4.5V3.3c0-.4.3-.8.8-.8h2c.5 0 .8.4.8.8v1.2M5 4.5l.6 8.2c0 .4.4.8.8.8h3.2c.4 0 .8-.4.8-.8l.6-8.2" />
              </svg>
            </button>
          </div>
        </div>
      {/each}

      {#each drawings as item (item.id)}
        {@const glyph = iconKind(item)}
        <div
          class="ot-row"
          class:hidden-item={!item.visible}
          class:selected={selectedId === item.id}
          role="treeitem"
          aria-selected={selectedId === item.id}
          tabindex="0"
          onclick={() => handleSelect(item)}
          ondblclick={(e) => void startRename(item, e)}
          onkeydown={(e) => {
            if (editingId === item.id) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleSelect(item);
            } else if (e.key === 'F2') {
              e.preventDefault();
              void startRename(item);
            }
          }}
        >
          <span class="ot-glyph" aria-hidden="true">
            {#if glyph === 'rect'}
              <svg viewBox="0 0 16 16">
                <rect x="3" y="4" width="10" height="8" rx="0.8" />
                <circle cx="3" cy="4" r="1" fill="currentColor" stroke="none" />
                <circle cx="13" cy="12" r="1" fill="currentColor" stroke="none" />
              </svg>
            {:else if glyph === 'horz'}
              <svg viewBox="0 0 16 16">
                <path d="M2 8h12" />
                <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
              </svg>
            {:else if glyph === 'vert'}
              <svg viewBox="0 0 16 16">
                <path d="M8 2v12" />
                <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
              </svg>
            {:else if glyph === 'fib'}
              <svg viewBox="0 0 16 16">
                <path d="M2.5 3.5h11M2.5 7h11M2.5 10.5h11M2.5 13h11" />
              </svg>
            {:else if glyph === 'channel'}
              <svg viewBox="0 0 16 16">
                <path d="M2.5 10.5 11.5 3M4.5 13 13.5 5.5" />
              </svg>
            {:else if glyph === 'text'}
              <svg viewBox="0 0 16 16">
                <path d="M3.5 4h9M8 4v8.5M6 12.5h4" />
              </svg>
            {:else if glyph === 'position'}
              <svg viewBox="0 0 16 16">
                <rect x="3" y="3" width="10" height="5" />
                <rect x="3" y="8" width="10" height="5" />
              </svg>
            {:else if glyph === 'circle'}
              <svg viewBox="0 0 16 16">
                <circle cx="8" cy="8" r="4.8" />
              </svg>
            {:else if glyph === 'brush'}
              <svg viewBox="0 0 16 16">
                <path d="M3 12.5c2-4 4-6.5 6-4.5s2.5 1 4-4" />
              </svg>
            {:else}
              <svg viewBox="0 0 16 16">
                <path d="M3.2 12.8 12.8 3.2" />
                <circle cx="3.2" cy="12.8" r="1.3" fill="currentColor" stroke="none" />
                <circle cx="12.8" cy="3.2" r="1.3" fill="currentColor" stroke="none" />
              </svg>
            {/if}
          </span>

          {#if editingId === item.id}
            <input
              bind:this={renameInputEl}
              class="ot-rename-input"
              type="text"
              bind:value={editingText}
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRename(item);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              onblur={() => commitRename(item)}
            />
          {:else}
            <span class="ot-label" title={`${item.title} (${item.toolLabel}) · Double-click to rename`}>
              {item.title}
            </span>
          {/if}

          <div class="ot-actions">
            {#if editingId !== item.id}
              <button
                class="ot-icon-btn"
                type="button"
                title="Rename drawing"
                aria-label={`Rename ${item.title}`}
                onclick={(e) => void startRename(item, e)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M10.8 3.2 12.8 5.2 6 12H4v-2l6.8-6.8Z" />
                </svg>
              </button>
            {/if}

            <button
              class="ot-icon-btn"
              class:always-show={item.locked}
              class:active={item.locked}
              type="button"
              title={item.locked ? 'Unlock drawing' : 'Lock drawing'}
              aria-label={item.locked ? `Unlock ${item.title}` : `Lock ${item.title}`}
              onclick={(e) => handleToggleLocked(item, e)}
            >
              {#if item.locked}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="3.5" y="7.5" width="9" height="6" rx="1.4" />
                  <path d="M5.5 7.5V5.3a2.5 2.5 0 0 1 5 0v2.2" />
                </svg>
              {:else}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="3.5" y="7.5" width="9" height="6" rx="1.4" />
                  <path d="M5.5 7.5V5.3a2.5 2.5 0 0 1 4.8-1" />
                </svg>
              {/if}
            </button>

            <button
              class="ot-icon-btn"
              class:always-show={!item.visible}
              class:active={!item.visible}
              type="button"
              title={item.visible ? 'Hide drawing' : 'Show drawing'}
              aria-label={item.visible ? `Hide ${item.title}` : `Show ${item.title}`}
              onclick={(e) => handleToggleVisible(item, e)}
            >
              {#if item.visible}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
                  <circle cx="8" cy="8" r="1.7" />
                </svg>
              {:else}
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4Z" />
                  <path d="m3 3 10 10" />
                </svg>
              {/if}
            </button>

            <button
              class="ot-icon-btn danger"
              type="button"
              title="Delete drawing"
              aria-label={`Delete ${item.title}`}
              onclick={(e) => handleDelete(item, e)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 4.5h9M6.2 4.5V3.3c0-.4.3-.8.8-.8h2c.5 0 .8.4.8.8v1.2M5 4.5l.6 8.2c0 .4.4.8.8.8h3.2c.4 0 .8-.4.8-.8l.6-8.2" />
              </svg>
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .ot-card {
    padding: 12px;
    border-radius: 11px;
    border: 1px solid var(--tk-border, #2a2e39);
    background: var(--tk-card, #1e222d);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .ot-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .ot-head-left {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .ot-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--tk-text, #d1d4dc);
  }

  .ot-count {
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 10.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--tk-secondary, #868993);
    background: var(--tk-surface, #131722);
  }

  .ot-batch {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .ot-series-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 6px;
    border-radius: 7px;
    background: var(--tk-surface, #131722);
    border: 1px solid var(--tk-border-soft, rgba(255, 255, 255, 0.06));
  }

  .ot-series-label {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    color: var(--tk-text, #d1d4dc);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ot-series-meta {
    font-weight: 400;
    color: var(--tk-secondary, #868993);
  }

  .ot-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 280px;
    overflow-y: auto;
    scrollbar-width: thin;
  }

  .ot-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 29px;
    padding: 3px 5px 3px 8px;
    border-radius: 7px;
    cursor: pointer;
    user-select: none;
    transition: background-color 110ms ease, opacity 110ms ease;
    outline: none;
  }

  .ot-row:hover,
  .ot-row:focus-visible {
    background: var(--tk-hover, rgba(255, 255, 255, 0.05));
  }

  .ot-row.selected {
    background: rgba(41, 98, 255, 0.14);
  }

  .ot-card.light .ot-row.selected {
    background: rgba(41, 98, 255, 0.1);
  }

  .ot-row.hidden-item .ot-glyph,
  .ot-row.hidden-item .ot-label {
    opacity: 0.45;
  }

  .ot-glyph {
    width: 15px;
    height: 15px;
    flex: 0 0 15px;
    display: grid;
    place-items: center;
    color: var(--tk-secondary, #868993);
  }

  .ot-glyph.series {
    color: var(--tk-text, #d1d4dc);
  }

  .ot-glyph svg {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.45;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .ot-label {
    flex: 1;
    min-width: 0;
    font-size: 12.2px;
    line-height: 1.3;
    color: var(--tk-text, #d1d4dc);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ot-rename-input {
    flex: 1;
    min-width: 0;
    height: 22px;
    padding: 0 6px;
    border-radius: 5px;
    border: 1px solid #2962ff;
    background: var(--tk-surface, #131722);
    color: var(--tk-text, #d1d4dc);
    font: inherit;
    font-size: 12px;
    outline: none;
  }

  .ot-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
  }

  .ot-icon-btn {
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--tk-secondary, #868993);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: opacity 110ms ease, color 110ms ease, background-color 110ms ease;
  }

  .ot-row .ot-icon-btn {
    opacity: 0;
  }

  .ot-row:hover .ot-icon-btn,
  .ot-row:focus-within .ot-icon-btn,
  .ot-row .ot-icon-btn.always-show {
    opacity: 1;
  }

  .ot-icon-btn svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.45;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .ot-icon-btn:hover:not(:disabled) {
    color: var(--tk-text, #d1d4dc);
    background: var(--tk-hover, rgba(255, 255, 255, 0.08));
  }

  .ot-icon-btn.active {
    color: #2962ff;
  }

  .ot-icon-btn.danger:hover:not(:disabled) {
    color: #f23645;
  }

  .ot-icon-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .ot-empty {
    padding: 14px 8px 10px;
    text-align: center;
    font-size: 11.5px;
    line-height: 1.42;
    color: var(--tk-secondary, #868993);
  }
</style>
