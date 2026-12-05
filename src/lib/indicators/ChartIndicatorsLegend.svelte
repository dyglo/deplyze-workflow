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

  interface TvPopoverRect {
    l: number;
    t: number;
    r: number;
    b: number;
  }

  interface Props {
    theme: 'dark' | 'light';
    paneId: string;
    leftToolbarCollapsed?: boolean;
    legendSlot?: { top: number; left: number } | null;
    topOffsetPx?: number;
    popoverRects?: TvPopoverRect[];
    hasNativeToggler?: boolean;
    nativeLegendCollapsed?: boolean;
    onHeightChange?: (heightPx: number) => void;
  }

  let {
    theme,
    paneId,
    leftToolbarCollapsed = false,
    legendSlot = null,
    topOffsetPx = 0,
    popoverRects = [],
    hasNativeToggler = false,
    nativeLegendCollapsed = false,
    onHeightChange
  }: Props = $props();

  let instances = $state<AppliedIndicatorInstance[]>([]);
  let legendVersion = $state(0);
  let localCollapsed = $state(false);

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

  // Keep local fallback collapse state synced if native TV toggler appears/disappears
  $effect(() => {
    if (hasNativeToggler) {
      localCollapsed = nativeLegendCollapsed;
    }
  });

  const isCollapsed = $derived(hasNativeToggler ? nativeLegendCollapsed : localCollapsed);

  const topPx = $derived((legendSlot ? legendSlot.top : 70) + topOffsetPx);
  const leftPx = $derived(legendSlot ? legendSlot.left : leftToolbarCollapsed ? 14 : 61);
  const reservedHeightPx = $derived(rows.length > 0 && !isCollapsed ? rows.length * 22 + 4 : 0);

  const popoverClipPath = $derived.by(() => {
    if (!popoverRects || popoverRects.length === 0) return '';
    const holes: string[] = [];
    for (const p of popoverRects) {
      const x1 = Math.round(p.l - leftPx - 1);
      const y1 = Math.round(p.t - topPx - 1);
      const x2 = Math.round(p.r - leftPx + 1);
      const y2 = Math.round(p.b - topPx + 1);
      if (x2 <= -8 || y2 <= -8) continue;
      holes.push(`M${x1} ${y1} H${x2} V${y2} H${x1} Z`);
    }
    if (holes.length === 0) return '';
    return `path(evenodd, "M-16 -16 H4000 V4000 H-16 Z ${holes.join(' ')}")`;
  });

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

{#if rows.length > 0 && (!isCollapsed || !hasNativeToggler)}
  <div
    class="builtin-legend"
    class:light={theme === 'light'}
    style:top="{topPx}px"
    style:left="{leftPx}px"
    style:clip-path={popoverClipPath || undefined}
    role="region"
    aria-label="Built-in chart indicators"
  >
    {#if !isCollapsed}
      {#each rows as row (row.inst.instanceId)}
        <div class="legend-row" class:muted={!row.inst.visible}>
          <button
            class="legend-title-btn"
            type="button"
            title="Open indicator settings"
            onclick={() => requestOpenIndicatorSettings(paneId, row.inst.instanceId)}
          >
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
    {/if}

    {#if !hasNativeToggler}
      <button
        class="fallback-toggler"
        class:collapsed={isCollapsed}
        type="button"
        title={isCollapsed ? 'Show indicators legend' : 'Hide indicators legend'}
        aria-label={isCollapsed ? 'Show indicators legend' : 'Hide indicators legend'}
        onclick={() => (localCollapsed = !localCollapsed)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 7.5 6 4 9.5 7.5" />
        </svg>
      </button>
    {/if}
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

  .fallback-toggler {
    pointer-events: auto;
    margin-top: 2px;
    width: 29px;
    height: 21px;
    padding: 0;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(18, 18, 18, 0.85);
    color: #b2b5be;
    display: grid;
    place-items: center;
    cursor: pointer;
    transition: background-color 110ms ease, border-color 110ms ease, color 110ms ease;
  }

  .fallback-toggler:hover {
    background: rgba(34, 34, 34, 0.96);
    border-color: rgba(255, 255, 255, 0.24);
    color: #fafafa;
  }

  .builtin-legend.light .fallback-toggler {
    background: rgba(255, 255, 255, 0.9);
    border-color: rgba(19, 23, 34, 0.16);
    color: #434651;
  }

  .builtin-legend.light .fallback-toggler:hover {
    background: #ffffff;
    color: #131722;
  }

  .fallback-toggler svg {
    width: 11px;
    height: 11px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 120ms ease;
  }

  .fallback-toggler.collapsed svg {
    transform: rotate(180deg);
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
