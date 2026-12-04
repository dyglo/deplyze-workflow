<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { formatIndicatorInstanceTitle } from './registry';
  import {
    getPaneIndicatorLegendValues,
    getPaneIndicators,
    removePaneIndicator,
    subscribeBuiltinIndicators,
    subscribeIndicatorLegendValues,
    togglePaneIndicatorVisible
  } from './store';
  import type { AppliedIndicatorInstance, IndicatorLegendValue } from './types';
  import { requestOpenIndicatorSettings } from './uiBus';

  interface Props {
    theme: 'dark' | 'light';
    paneId: string;
    leftToolbarCollapsed?: boolean;
    legendSlot?: { top: number; left: number } | null;
    topOffsetPx?: number;
    onHeightChange?: (heightPx: number) => void;
  }

  let {
    theme,
    paneId,
    leftToolbarCollapsed = false,
    legendSlot = null,
    topOffsetPx = 0,
    onHeightChange
  }: Props = $props();

  let instances = $state<AppliedIndicatorInstance[]>([]);
  let legendVersion = $state(0);

  onMount(() => {
    const unsubStore = subscribeBuiltinIndicators(() => {
      instances = getPaneIndicators(paneId);
    });
    const unsubLegend = subscribeIndicatorLegendValues(() => {
      legendVersion += 1;
    });
    return () => {
      unsubStore();
      unsubLegend();
    };
  });

  $effect(() => {
    const id = paneId;
    instances = getPaneIndicators(id);
  });

  const rows = $derived.by(() => {
    void legendVersion;
    return instances.map((inst) => ({
      inst,
      title: formatIndicatorInstanceTitle(inst),
      values: inst.visible ? getPaneIndicatorLegendValues(paneId, inst.instanceId) : ([] as IndicatorLegendValue[])
    }));
  });

  const topPx = $derived((legendSlot ? legendSlot.top : 70) + topOffsetPx);
  const leftPx = $derived(legendSlot ? legendSlot.left : leftToolbarCollapsed ? 14 : 61);
  const reservedHeightPx = $derived(rows.length > 0 ? rows.length * 22 + 4 : 0);

  let lastReportedHeight = -1;
  $effect(() => {
    const h = reservedHeightPx;
    if (h === lastReportedHeight) return;
    lastReportedHeight = h;
    untrack(() => {
      onHeightChange?.(h);
    });
  });

  onDestroy(() => {
    if (lastReportedHeight !== 0) {
      lastReportedHeight = 0;
      onHeightChange?.(0);
    }
  });
</script>

{#if rows.length > 0}
  <div
    class="builtin-legend"
    class:light={theme === 'light'}
    style:top="{topPx}px"
    style:left="{leftPx}px"
    role="region"
    aria-label="Built-in chart indicators"
  >
    {#each rows as row (row.inst.instanceId)}
      <div class="legend-row" class:muted={!row.inst.visible}>
        <button
          class="legend-title-btn"
          type="button"
          title="Open indicator settings"
          onclick={() => requestOpenIndicatorSettings(paneId, row.inst.instanceId)}
        >
          <span class="legend-fx" aria-hidden="true">fx</span>
          <span class="legend-name">{row.title}</span>
        </button>

        {#if row.values.length > 0}
          <div class="legend-vals">
            {#each row.values as val, vi (vi)}
              <span class="legend-val">
                {#if val.label}<span class="lv-k">{val.label}</span>{/if}
                <span class="lv-v" style:color={theme === 'dark' ? val.color : undefined}>{val.value}</span>
              </span>
            {/each}
          </div>
        {/if}

        <div class="legend-actions">
          <button
            class="la-btn"
            class:always={!row.inst.visible}
            type="button"
            title={row.inst.visible ? 'Hide indicator' : 'Show indicator'}
            aria-label={row.inst.visible ? `Hide ${row.title}` : `Show ${row.title}`}
            onclick={() => togglePaneIndicatorVisible(paneId, row.inst.instanceId)}
          >
            {#if row.inst.visible}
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
            class="la-btn"
            type="button"
            title="Indicator settings"
            aria-label={`Settings for ${row.title}`}
            onclick={() => requestOpenIndicatorSettings(paneId, row.inst.instanceId)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3.2h4a1 1 0 0 1 .9.5l1.9 3.3a1 1 0 0 1 0 1l-1.9 3.3a1 1 0 0 1-.9.5H6a1 1 0 0 1-.9-.5L3.2 8a1 1 0 0 1 0-1l1.9-3.3A1 1 0 0 1 6 3.2Z" />
              <circle cx="8" cy="7.5" r="1.8" />
            </svg>
          </button>

          <button
            class="la-btn danger"
            type="button"
            title="Remove indicator"
            aria-label={`Remove ${row.title}`}
            onclick={() => removePaneIndicator(paneId, row.inst.instanceId)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />
            </svg>
          </button>
        </div>
      </div>
    {/each}
  </div>
{/if}

<style>
  .builtin-legend {
    position: absolute;
    z-index: 7;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    pointer-events: none;
    user-select: none;
    max-width: calc(100% - 140px);
    font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif;
  }

  .legend-row {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 20px;
    padding: 0 5px;
    border-radius: 5px;
    background: rgba(14, 14, 14, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #d1d4dc;
    font-size: 11.5px;
    line-height: 1;
    transition: background-color 110ms ease, border-color 110ms ease, opacity 110ms ease;
  }

  .legend-row:hover {
    background: rgba(24, 24, 24, 0.92);
    border-color: rgba(255, 255, 255, 0.16);
  }

  .builtin-legend.light .legend-row {
    background: rgba(255, 255, 255, 0.84);
    border-color: rgba(19, 23, 34, 0.12);
    color: #131722;
  }

  .builtin-legend.light .legend-row:hover {
    background: rgba(255, 255, 255, 0.96);
    border-color: rgba(19, 23, 34, 0.22);
  }

  .legend-row.muted .legend-title-btn {
    opacity: 0.45;
  }

  .legend-title-btn {
    border: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
  }

  .legend-fx {
    font-size: 10px;
    font-style: italic;
    font-weight: 700;
    color: #a3a3a3;
  }

  .legend-name {
    font-weight: 500;
    white-space: nowrap;
  }

  .legend-vals {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
  }

  .legend-val {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .lv-k {
    opacity: 0.58;
  }

  .lv-v {
    font-weight: 600;
  }

  .legend-actions {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    margin-left: 2px;
  }

  .la-btn {
    width: 17px;
    height: 17px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    opacity: 0.58;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: opacity 100ms ease, background-color 100ms ease, color 100ms ease;
  }

  .legend-row:hover .la-btn,
  .la-btn.always {
    opacity: 0.92;
  }

  .la-btn:hover {
    opacity: 1;
    background: rgba(255, 255, 255, 0.12);
  }

  .builtin-legend.light .la-btn:hover {
    background: rgba(19, 23, 34, 0.08);
  }

  .la-btn.danger:hover {
    color: #f23645;
  }

  .la-btn svg {
    width: 12.5px;
    height: 12.5px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
