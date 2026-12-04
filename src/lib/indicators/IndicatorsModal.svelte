<script lang="ts">
  import { onMount } from 'svelte';
  import { BUILTIN_INDICATORS, formatIndicatorInstanceTitle } from './registry';
  import {
    addPaneIndicator,
    getBuiltinIndicatorsSnapshot,
    getPaneIndicators,
    removePaneIndicator,
    subscribeBuiltinIndicators,
    toggleFavoriteIndicator,
    togglePaneIndicatorVisible
  } from './store';
  import type { AppliedIndicatorInstance, BuiltinIndicatorsState } from './types';

  interface Props {
    theme: 'dark' | 'light';
    paneId: string;
    activeSymbol?: string;
    onOpenSettings: (paneId: string, instanceId: string) => void;
    onClose: () => void;
  }

  let { theme, paneId, activeSymbol = '', onOpenSettings, onClose }: Props = $props();

  let storeState = $state<BuiltinIndicatorsState>(getBuiltinIndicatorsSnapshot());
  let query = $state('');
  let searchInputEl = $state<HTMLInputElement | null>(null);

  onMount(() => {
    const unsub = subscribeBuiltinIndicators((next) => {
      storeState = next;
    });
    searchInputEl?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  });

  const activeInstances = $derived.by((): AppliedIndicatorInstance[] => {
    void storeState;
    return getPaneIndicators(paneId);
  });

  const instancesByDefId = $derived.by(() => {
    const map: Record<string, AppliedIndicatorInstance[]> = {};
    for (const inst of activeInstances) {
      if (!map[inst.indicatorId]) map[inst.indicatorId] = [];
      map[inst.indicatorId].push(inst);
    }
    return map;
  });

  const filteredDefs = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const list = BUILTIN_INDICATORS.filter((def) => {
      if (!q) return true;
      return (
        def.name.toLowerCase().includes(q) ||
        def.shortName.toLowerCase().includes(q) ||
        def.category.toLowerCase().includes(q)
      );
    });
    // Keep favorites sorted first
    return [...list].sort((a, b) => {
      const af = storeState.favorites.includes(a.id) ? 0 : 1;
      const bf = storeState.favorites.includes(b.id) ? 0 : 1;
      return af - bf;
    });
  });

  function handleRowClick(indicatorId: string) {
    const applied = instancesByDefId[indicatorId] ?? [];
    if (applied.length === 0) {
      addPaneIndicator(paneId, indicatorId);
    } else {
      onOpenSettings(paneId, applied[0].instanceId);
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="ind-backdrop" class:light={theme === 'light'} onclick={onClose}>
  <div
    class="ind-modal"
    class:light={theme === 'light'}
    role="dialog"
    aria-modal="true"
    aria-label="Indicators"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <header class="ind-head">
      <div class="ind-title-group">
        <h2>Indicators</h2>
        {#if activeSymbol}
          <span class="ind-sym">{activeSymbol}</span>
        {/if}
      </div>
      <button class="ind-close" type="button" aria-label="Close" onclick={onClose}>
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <path d="m4.5 4.5 9 9M13.5 4.5l-9 9" />
        </svg>
      </button>
    </header>

    <div class="ind-search-wrap">
      <div class="ind-search-bar">
        <svg class="search-ico" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="8" cy="8" r="5" />
          <path d="m12 12 3.2 3.2" />
        </svg>
        <input
          bind:this={searchInputEl}
          type="text"
          placeholder="Search"
          bind:value={query}
        />
        {#if query}
          <button class="clear-q" type="button" aria-label="Clear search" onclick={() => (query = '')}>
            ×
          </button>
        {/if}
      </div>
    </div>

    <div class="ind-col-head">NAME</div>

    <div class="ind-list" role="list">
      {#if filteredDefs.length === 0}
        <div class="empty-msg">No indicators found for "{query}"</div>
      {:else}
        {#each filteredDefs as def (def.id)}
          {@const isFav = storeState.favorites.includes(def.id)}
          {@const applied = instancesByDefId[def.id] ?? []}
          {@const primary = applied[0] ?? null}
          {@const isHidden = primary !== null && !primary.visible}
          <div
            class="ind-row"
            class:applied={primary !== null}
            class:is-hidden={isHidden}
            role="button"
            tabindex="0"
            onclick={() => handleRowClick(def.id)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleRowClick(def.id);
              }
            }}
          >
            <button
              class="star-btn"
              class:fav={isFav}
              type="button"
              title={isFav ? 'Remove from favorites' : 'Favorite'}
              aria-label={isFav ? 'Remove from favorites' : 'Favorite'}
              onclick={(e) => {
                e.stopPropagation();
                toggleFavoriteIndicator(def.id);
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m8 2.2 1.8 3.6 4 .6-2.9 2.8.7 4L8 11.3 4.4 13.2l.7-4-2.9-2.8 4-.6Z" />
              </svg>
            </button>

            <span class="row-name">{def.name}</span>

            {#if primary}
              <span class="row-status" class:hidden-pill={isHidden}>
                {#if isHidden}
                  Hidden
                {:else if applied.length > 1}
                  {applied.length} active
                {:else}
                  <span class="active-dot" aria-hidden="true"></span>
                {/if}
              </span>
            {/if}

            <div class="row-actions" class:keep-visible={isHidden}>
              {#if primary}
                <button
                  class="act-btn"
                  class:pin={isHidden}
                  type="button"
                  title={isHidden ? 'Show on chart' : 'Hide on chart'}
                  aria-label={isHidden ? `Show ${def.name}` : `Hide ${def.name}`}
                  onclick={(e) => {
                    e.stopPropagation();
                    togglePaneIndicatorVisible(paneId, primary.instanceId);
                  }}
                >
                  {#if isHidden}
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

                <button
                  class="act-btn"
                  type="button"
                  title="Settings"
                  aria-label={`Settings for ${def.name}`}
                  onclick={(e) => {
                    e.stopPropagation();
                    onOpenSettings(paneId, primary.instanceId);
                  }}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M6 3.2h4a1 1 0 0 1 .9.5l1.9 3.3a1 1 0 0 1 0 1l-1.9 3.3a1 1 0 0 1-.9.5H6a1 1 0 0 1-.9-.5L3.2 8a1 1 0 0 1 0-1l1.9-3.3A1 1 0 0 1 6 3.2Z" />
                    <circle cx="8" cy="7.5" r="1.8" />
                  </svg>
                </button>

                <button
                  class="act-btn"
                  type="button"
                  title="Add another copy"
                  aria-label={`Add another ${def.name}`}
                  onclick={(e) => {
                    e.stopPropagation();
                    addPaneIndicator(paneId, def.id);
                  }}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M8 3.5v9M3.5 8h9" />
                  </svg>
                </button>

                <button
                  class="act-btn danger"
                  type="button"
                  title="Remove from chart"
                  aria-label={`Remove ${def.name}`}
                  onclick={(e) => {
                    e.stopPropagation();
                    removePaneIndicator(paneId, primary.instanceId);
                  }}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
                  </svg>
                </button>
              {:else}
                <span class="add-hint">+ Add</span>
              {/if}
            </div>
          </div>

          {#if applied.length > 1}
            {#each applied.slice(1) as extra (extra.instanceId)}
              {@const extraHidden = !extra.visible}
              <div
                class="ind-subrow"
                class:is-hidden={extraHidden}
                role="button"
                tabindex="0"
                onclick={() => onOpenSettings(paneId, extra.instanceId)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenSettings(paneId, extra.instanceId);
                  }
                }}
              >
                <span class="subrow-name">{formatIndicatorInstanceTitle(extra)}</span>
                <div class="row-actions" class:keep-visible={extraHidden}>
                  <button
                    class="act-btn"
                    class:pin={extraHidden}
                    type="button"
                    title={extraHidden ? 'Show' : 'Hide'}
                    onclick={(e) => {
                      e.stopPropagation();
                      togglePaneIndicatorVisible(paneId, extra.instanceId);
                    }}
                  >
                    {#if extraHidden}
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
                  <button
                    class="act-btn"
                    type="button"
                    title="Settings"
                    onclick={(e) => {
                      e.stopPropagation();
                      onOpenSettings(paneId, extra.instanceId);
                    }}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M6 3.2h4a1 1 0 0 1 .9.5l1.9 3.3a1 1 0 0 1 0 1l-1.9 3.3a1 1 0 0 1-.9.5H6a1 1 0 0 1-.9-.5L3.2 8a1 1 0 0 1 0-1l1.9-3.3A1 1 0 0 1 6 3.2Z" />
                      <circle cx="8" cy="7.5" r="1.8" />
                    </svg>
                  </button>
                  <button
                    class="act-btn danger"
                    type="button"
                    title="Remove"
                    onclick={(e) => {
                      e.stopPropagation();
                      removePaneIndicator(paneId, extra.instanceId);
                    }}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
                    </svg>
                  </button>
                </div>
              </div>
            {/each}
          {/if}
        {/each}
      {/if}
    </div>
  </div>
</div>

<style>
  .ind-backdrop {
    position: fixed;
    inset: 0;
    z-index: 210;
    background: rgba(0, 0, 0, 0.42);
    display: grid;
    place-items: center;
    padding: 20px;
  }

  .ind-backdrop.light {
    background: rgba(19, 23, 34, 0.24);
  }

  .ind-modal {
    --im-bg: var(--dark-bg-glass, rgba(18, 18, 18, 0.86));
    --im-border: var(--dark-border-glass, rgba(255, 255, 255, 0.12));
    --im-divider: var(--dark-border-subtle, rgba(255, 255, 255, 0.08));
    --im-text: var(--dark-text-strong, #f2f2f2);
    --im-muted: var(--dark-text-secondary, #8c8c8c);
    --im-hover: var(--dark-hover-strong, rgba(255, 255, 255, 0.08));
    --im-input-bg: var(--dark-bg-input-glass, rgba(16, 16, 16, 0.65));
    --im-input-border: var(--dark-border-control, rgba(255, 255, 255, 0.16));
    --im-shadow: var(--dark-shadow-modal, 0 20px 56px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.1));

    width: min(560px, 92vw);
    max-height: min(460px, 78vh);
    min-height: 290px;
    border-radius: 12px;
    color: var(--im-text);
    background: var(--im-bg);
    -webkit-backdrop-filter: blur(22px) saturate(135%);
    backdrop-filter: blur(22px) saturate(135%);
    box-shadow: var(--im-shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    user-select: none;
  }

  .ind-modal.light {
    --im-bg: #ffffff;
    --im-border: #e0e3eb;
    --im-divider: #ebebeb;
    --im-text: #131722;
    --im-muted: #787b86;
    --im-hover: rgba(0, 0, 0, 0.045);
    --im-input-bg: #ffffff;
    --im-input-border: #d8dce6;
    --im-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  .ind-head {
    height: 54px;
    flex: 0 0 54px;
    padding: 0 18px 0 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .ind-title-group {
    display: flex;
    align-items: baseline;
    gap: 10px;
  }

  .ind-head h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--im-text);
  }

  .ind-sym {
    font-size: 12px;
    font-weight: 500;
    color: var(--im-muted);
  }

  .ind-close {
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--im-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .ind-close:hover {
    color: var(--im-text);
    background: var(--im-hover);
  }

  .ind-close svg {
    width: 16px;
    height: 16px;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
  }

  .ind-search-wrap {
    padding: 0 20px 14px;
    border-bottom: 1px solid var(--im-divider);
  }

  .ind-search-bar {
    height: 36px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--im-input-border);
    background: var(--im-input-bg);
    display: flex;
    align-items: center;
    gap: 9px;
    transition: border-color 120ms ease;
  }

  .ind-search-bar:focus-within {
    border-color: color-mix(in srgb, var(--im-text) 42%, transparent);
  }

  .search-ico {
    width: 16px;
    height: 16px;
    flex: 0 0 16px;
    fill: none;
    stroke: var(--im-muted);
    stroke-width: 1.5;
    stroke-linecap: round;
  }

  .ind-search-bar input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--im-text);
    font: inherit;
    font-size: 13.5px;
    outline: none;
  }

  .ind-search-bar input::placeholder {
    color: var(--im-muted);
  }

  .clear-q {
    border: 0;
    background: transparent;
    color: var(--im-muted);
    font-size: 16px;
    line-height: 1;
    padding: 0 4px;
    cursor: pointer;
  }

  .clear-q:hover {
    color: var(--im-text);
  }

  .ind-col-head {
    padding: 11px 22px 6px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    color: var(--im-muted);
  }

  .ind-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 2px 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .ind-row,
  .ind-subrow {
    height: 38px;
    padding: 0 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 9px;
    cursor: pointer;
    outline: none;
    transition: background-color 110ms ease;
  }

  .ind-subrow {
    height: 32px;
    padding-left: 38px;
    font-size: 12.5px;
    color: var(--im-muted);
  }

  .ind-row:hover,
  .ind-row:focus-visible,
  .ind-subrow:hover,
  .ind-subrow:focus-visible {
    background: var(--im-hover);
  }

  .ind-row.is-hidden .row-name,
  .ind-subrow.is-hidden .subrow-name {
    opacity: 0.48;
  }

  .star-btn {
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--im-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
    flex: 0 0 22px;
    opacity: 0.45;
    transition: opacity 110ms ease, color 110ms ease;
  }

  .ind-row:hover .star-btn,
  .star-btn.fav {
    opacity: 1;
  }

  .star-btn.fav {
    color: var(--im-text);
  }

  .star-btn.fav svg {
    fill: currentColor;
  }

  .star-btn svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linejoin: round;
  }

  .row-name,
  .subrow-name {
    flex: 1;
    min-width: 0;
    font-size: 13.5px;
    font-weight: 400;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .subrow-name {
    font-size: 12.5px;
  }

  .row-status {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    font-size: 11px;
    color: var(--im-muted);
    transition: opacity 110ms ease;
  }

  .ind-row:hover .row-status {
    display: none;
  }

  .active-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--im-text);
    opacity: 0.8;
  }

  .hidden-pill {
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid var(--im-divider);
    font-size: 10.5px;
  }

  .row-actions {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity 110ms ease;
  }

  .ind-row:hover .row-actions,
  .ind-row:focus-within .row-actions,
  .ind-subrow:hover .row-actions,
  .ind-subrow:focus-within .row-actions,
  .row-actions.keep-visible {
    opacity: 1;
  }

  .row-actions.keep-visible .act-btn:not(.pin) {
    opacity: 0;
  }

  .ind-row:hover .row-actions.keep-visible .act-btn,
  .ind-subrow:hover .row-actions.keep-visible .act-btn {
    opacity: 1;
  }

  .add-hint {
    padding: 3px 9px;
    border-radius: 6px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--im-text);
    background: var(--im-hover);
  }

  .act-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--im-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background-color 110ms ease, color 110ms ease, opacity 110ms ease;
  }

  .act-btn:hover {
    color: var(--im-text);
    background: var(--im-hover);
  }

  .act-btn.pin {
    color: var(--im-text);
  }

  .act-btn.danger:hover {
    color: #f23645;
  }

  .act-btn svg {
    width: 14.5px;
    height: 14.5px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .empty-msg {
    padding: 36px 12px;
    text-align: center;
    font-size: 13px;
    color: var(--im-muted);
  }
</style>
