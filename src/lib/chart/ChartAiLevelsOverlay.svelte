<script lang="ts">
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { onMount, untrack } from 'svelte';
  import {
    clearSymbolAiLevels,
    removeAiLevel,
    subscribeAiLevels,
    toggleSymbolLevelsVisible,
    type AiChartLevelsState
  } from '../ai/levelsStore';
  import type { AiChartLevel, AiLevelKind } from '../ai/types';
  import { formatPaperPrice, normalizeSymbolKey } from '../paper/instruments';
  import { subscribePaperQuotes } from '../paper/store';
  import type { PaperLiveQuote } from '../paper/types';
  import { getApiBaseUrl } from '../workspace/storage';

  interface Props {
    theme: 'dark' | 'light';
    symbol: string;
    shortName: string;
    interval?: string;
    leftToolbarCollapsed?: boolean;
  }

  let {
    theme,
    symbol,
    shortName,
    interval = '60',
    leftToolbarCollapsed = false
  }: Props = $props();

  const PLOT_TOP_PX = 44;
  const PLOT_BOTTOM_PX = 68;
  const RIGHT_AXIS_PX = 64;

  let levelsState = $state<AiChartLevelsState>({
    bySymbol: {},
    hiddenSymbols: {},
    updatedAt: ''
  });
  let quotes = $state<Record<string, PaperLiveQuote>>({});

  let hostEl: HTMLDivElement | undefined = $state();
  let paneHeight = $state(540);
  let visibleBarHigh = $state<number | null>(null);
  let visibleBarLow = $state<number | null>(null);
  let detectedLastPriceY = $state<number | null>(null);
  let detectedAtPrice = $state<number | null>(null);
  let manualOffsetY = $state(0);
  let draggingOffset = $state(false);
  let dragStartY = 0;
  let dragStartOffset = 0;

  const symKey = $derived(normalizeSymbolKey(symbol || shortName));
  const levels = $derived<AiChartLevel[]>(symKey ? (levelsState.bySymbol[symKey] ?? []) : []);
  const isHidden = $derived(Boolean(symKey && levelsState.hiddenSymbols[symKey]));
  const liveQuote = $derived(symKey ? (quotes[symKey] ?? null) : null);
  const leftInsetPx = $derived(leftToolbarCollapsed ? 8 : 56);

  // Fetch visible bar high/low whenever symbol or interval changes while levels are active
  let lastFetchKey = '';
  $effect(() => {
    const hasLevels = levels.length > 0 && !isHidden;
    const key = `${symKey}:${interval}`;
    if (!hasLevels || !symKey || key === lastFetchKey) return;
    lastFetchKey = key;
    untrack(() => {
      detectedLastPriceY = null;
      detectedAtPrice = null;
      manualOffsetY = 0;
    });
    void fetchVisibleBarRange(symbol, interval);
  });

  async function fetchVisibleBarRange(sym: string, ivl: string) {
    try {
      const base = getApiBaseUrl();
      const url = `${base}/api/quotes/bars?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(ivl)}`;
      const res = await fetch(url);
      if (!res.ok) return;
      const json = (await res.json()) as {
        bars?: { high: number; low: number; close: number }[];
      };
      const bars = json.bars ?? [];
      if (bars.length < 3) return;
      let hi = -Infinity;
      let lo = Infinity;
      for (const b of bars) {
        if (Number.isFinite(b.high) && b.high > hi) hi = b.high;
        if (Number.isFinite(b.low) && b.low < lo) lo = b.low;
      }
      if (hi > lo && Number.isFinite(hi) && Number.isFinite(lo)) {
        visibleBarHigh = hi;
        visibleBarLow = lo;
      }
    } catch {
      // fallback to level/quote bounds
    }
  }

  let detectInFlight = false;
  async function detectLivePriceYOnAxis() {
    if (!isTauri() || detectInFlight || !hostEl || levels.length === 0 || isHidden) return;
    const snapPrice = liveQuote?.last ?? null;
    if (!snapPrice || !Number.isFinite(snapPrice) || snapPrice <= 0) return;

    const rect = hostEl.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 160) return;

    detectInFlight = true;
    try {
      const stripW = 56;
      const captured = await invoke<{
        dataUrl: string;
        width: number;
        height: number;
      }>('capture_chart_region', {
        region: {
          x: Math.max(0, rect.right - stripW - 2),
          y: Math.max(0, rect.top),
          width: stripW,
          height: rect.height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight
        }
      });

      if (!captured?.dataUrl) return;

      const img = new Image();
      const loaded = await new Promise<boolean>((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = captured.dataUrl;
      });
      if (!loaded || img.width < 8 || img.height < 60) return;

      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const { data, width: cw, height: ch } = ctx.getImageData(0, 0, img.width, img.height);

      const minY = Math.round(ch * 0.09);
      const maxY = Math.round(ch * 0.88);
      let bestRow = -1;
      let bestScore = 0;

      for (let y = minY; y < maxY; y++) {
        let coloredCount = 0;
        for (let x = 2; x < cw - 2; x++) {
          const idx = (y * cw + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const isTvGreen = g > 115 && g > r + 40 && b > 80 && r < 75;
          const isTvRed = r > 180 && r > g + 70 && r > b + 65 && g < 95;
          if (isTvGreen || isTvRed) coloredCount += 1;
        }
        if (coloredCount >= cw * 0.32 && coloredCount > bestScore) {
          bestScore = coloredCount;
          bestRow = y;
        }
      }

      if (bestRow >= minY) {
        let topR = bestRow;
        let botR = bestRow;
        while (topR > minY && topR > bestRow - 14) {
          let cnt = 0;
          for (let x = 2; x < cw - 2; x++) {
            const idx = ((topR - 1) * cw + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            if ((g > 115 && g > r + 40 && r < 75) || (r > 180 && r > g + 70 && g < 95)) cnt++;
          }
          if (cnt >= cw * 0.25) topR--;
          else break;
        }
        while (botR < maxY && botR < bestRow + 14) {
          let cnt = 0;
          for (let x = 2; x < cw - 2; x++) {
            const idx = ((botR + 1) * cw + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            if ((g > 115 && g > r + 40 && r < 75) || (r > 180 && r > g + 70 && g < 95)) cnt++;
          }
          if (cnt >= cw * 0.25) botR++;
          else break;
        }
        const centerRatio = (topR + botR) / 2 / ch;
        detectedLastPriceY = Math.round(centerRatio * rect.height);
        detectedAtPrice = snapPrice;
      }
    } catch {
      // non-fatal fallback
    } finally {
      detectInFlight = false;
    }
  }

  let lastCalibratedKey = '';
  $effect(() => {
    const count = levels.length;
    const key = `${symKey}:${interval}:${count}`;
    if (count > 0 && !isHidden && hostEl) {
      untrack(() => {
        paneHeight = hostEl?.clientHeight || 540;
      });
      if (key !== lastCalibratedKey) {
        lastCalibratedKey = key;
        const t = setTimeout(() => {
          void detectLivePriceYOnAxis();
        }, 750);
        return () => clearTimeout(t);
      }
    }
  });

  onMount(() => {
    const unsubLevels = subscribeAiLevels((s) => {
      levelsState = s;
    });
    const unsubQuotes = subscribePaperQuotes((q) => {
      quotes = q;
    });

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined' && hostEl) {
      ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr && cr.height > 100) {
          paneHeight = cr.height;
        }
      });
      ro.observe(hostEl);
    }

    return () => {
      unsubLevels();
      unsubQuotes();
      ro?.disconnect();
    };
  });

  const axisScale = $derived.by(() => {
    const plotH = Math.max(140, paneHeight - PLOT_TOP_PX - PLOT_BOTTOM_PX);
    const refPrices = levels.map((l) => l.price).filter((p) => Number.isFinite(p) && p > 0);
    const curPrice = liveQuote?.last ?? refPrices[0] ?? 100;

    let hi =
      visibleBarHigh !== null && Number.isFinite(visibleBarHigh)
        ? Math.max(visibleBarHigh, curPrice)
        : Math.max(curPrice, ...refPrices) * 1.006;
    let lo =
      visibleBarLow !== null && Number.isFinite(visibleBarLow)
        ? Math.min(visibleBarLow, curPrice)
        : Math.min(curPrice, ...refPrices) * 0.994;

    const rawSpan = Math.max(curPrice * 0.004, hi - lo);
    const pad = rawSpan * 0.1;
    hi += pad;
    lo -= pad;

    const pxPerPrice = plotH / Math.max(1e-9, hi - lo);

    let anchorPrice = curPrice;
    let anchorY = PLOT_TOP_PX + (hi - curPrice) * pxPerPrice;
    if (
      detectedLastPriceY !== null &&
      detectedAtPrice !== null &&
      detectedAtPrice > 0 &&
      detectedLastPriceY >= PLOT_TOP_PX &&
      detectedLastPriceY <= paneHeight - PLOT_BOTTOM_PX
    ) {
      anchorPrice = detectedAtPrice;
      anchorY = detectedLastPriceY;
    }

    const priceToY = (price: number): number => {
      return anchorY + (anchorPrice - price) * pxPerPrice + manualOffsetY;
    };

    return {
      priceToY,
      minY: PLOT_TOP_PX + 8,
      maxY: paneHeight - PLOT_BOTTOM_PX - 8
    };
  });

  function kindColor(kind: AiLevelKind): string {
    switch (kind) {
      case 'support':
        return '#089981';
      case 'resistance':
        return '#f23645';
      case 'poi':
        return '#7c5cff';
      case 'invalidation':
        return '#f59e0b';
      case 'entry':
        return '#2962ff';
      case 'target':
        return '#10b981';
    }
  }

  function kindShortBadge(kind: AiLevelKind): string {
    switch (kind) {
      case 'support':
        return 'SUP';
      case 'resistance':
        return 'RES';
      case 'poi':
        return 'POI';
      case 'invalidation':
        return 'INV';
      case 'entry':
        return 'ENT';
      case 'target':
        return 'TGT';
    }
  }

  const mappedLevels = $derived.by(() => {
    const visibleItems: Array<{
      level: AiChartLevel;
      y: number;
      zoneTop: number | null;
      zoneHeight: number | null;
      color: string;
    }> = [];
    const aboveItems: AiChartLevel[] = [];
    const belowItems: AiChartLevel[] = [];

    for (const lv of levels) {
      const y = axisScale.priceToY(lv.price);
      if (y < axisScale.minY) {
        aboveItems.push(lv);
        continue;
      }
      if (y > axisScale.maxY) {
        belowItems.push(lv);
        continue;
      }

      let zoneTop: number | null = null;
      let zoneHeight: number | null = null;
      if (
        typeof lv.zoneLow === 'number' &&
        typeof lv.zoneHigh === 'number' &&
        lv.zoneHigh > lv.zoneLow
      ) {
        const yHi = Math.max(axisScale.minY, axisScale.priceToY(lv.zoneHigh));
        const yLo = Math.min(axisScale.maxY, axisScale.priceToY(lv.zoneLow));
        if (yLo - yHi >= 3) {
          zoneTop = yHi;
          zoneHeight = yLo - yHi;
        }
      }

      visibleItems.push({
        level: lv,
        y,
        zoneTop,
        zoneHeight,
        color: kindColor(lv.kind)
      });
    }

    // De-overlap nearby left label tags vertically while keeping horizontal lines at exact price Y
    visibleItems.sort((a, b) => a.y - b.y);
    const tagged = visibleItems.map((it) => ({ ...it, labelOffsetY: 0, clearTopLeftDock: false }));
    const MIN_TAG_GAP_PX = 22;
    let lastTagY = -Infinity;
    for (const it of tagged) {
      const targetTagY = Math.max(it.y, lastTagY + MIN_TAG_GAP_PX);
      it.labelOffsetY = Math.min(28, targetTagY - it.y);
      lastTagY = it.y + it.labelOffsetY;
      // Avoid overlapping TradingView's top-left Paper SELL/BUY order pills (~y < 142px)
      it.clearTopLeftDock = it.y + it.labelOffsetY < 142;
    }

    return { visibleItems: tagged, aboveItems, belowItems };
  });

  function onNudgeDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    draggingOffset = true;
    dragStartY = e.clientY;
    dragStartOffset = manualOffsetY;

    const onMove = (ev: PointerEvent) => {
      manualOffsetY = Math.round(dragStartOffset + (ev.clientY - dragStartY));
    };
    const onUp = (ev: PointerEvent) => {
      draggingOffset = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      try {
        if (target.hasPointerCapture(ev.pointerId)) {
          target.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function recalibrateNow() {
    manualOffsetY = 0;
    lastFetchKey = '';
    void fetchVisibleBarRange(symbol, interval);
    void detectLivePriceYOnAxis();
  }
</script>

<div bind:this={hostEl} class="ai-levels-overlay" class:light={theme === 'light'}>
  {#if levels.length > 0}
    <!-- Floating HUD control pill -->
    <div class="ai-levels-hud" style:right="{RIGHT_AXIS_PX + 10}px">
      <span class="hud-spark" aria-hidden="true">✦</span>
      <span class="hud-count">{levels.length} AI {levels.length === 1 ? 'Level' : 'Levels'}</span>
      <button
        class="hud-btn drag"
        type="button"
        title="Drag vertically to align levels with scrolled price axis"
        onpointerdown={onNudgeDown}
      >
        ↕
      </button>
      <button
        class="hud-btn"
        type="button"
        title="Auto-calibrate to live price axis"
        onclick={recalibrateNow}
      >
        ⌖
      </button>
      <button
        class="hud-btn"
        type="button"
        title={isHidden ? 'Show AI levels' : 'Hide AI levels'}
        onclick={() => toggleSymbolLevelsVisible(symbol)}
      >
        {isHidden ? 'Show' : 'Hide'}
      </button>
      <button
        class="hud-btn close"
        type="button"
        title="Clear all AI levels on this symbol"
        aria-label="Clear AI levels"
        onclick={() => clearSymbolAiLevels(symbol)}
      >
        ×
      </button>
    </div>

    {#if !isHidden}
      <!-- Off-screen upper levels badge -->
      {#if mappedLevels.aboveItems.length > 0}
        <div
          class="offscreen-strip top"
          style:left="{leftInsetPx + 10}px"
          style:top="{PLOT_TOP_PX + 4}px"
        >
          {#each mappedLevels.aboveItems.slice(0, 3) as lv (lv.id)}
            <span class="offscreen-pill" style:--lv-color={kindColor(lv.kind)} title={lv.note || lv.label}>
              ↑ {lv.label} {formatPaperPrice(lv.price, symbol)}
            </span>
          {/each}
        </div>
      {/if}

      <!-- Visible horizontal lines & POI zone bands -->
      {#each mappedLevels.visibleItems as item (item.level.id)}
        {#if item.zoneTop !== null && item.zoneHeight !== null}
          <div
            class="level-zone"
            style:top="{item.zoneTop}px"
            style:height="{item.zoneHeight}px"
            style:left="{leftInsetPx}px"
            style:right="{RIGHT_AXIS_PX}px"
            style:--lv-color={item.color}
          ></div>
        {/if}

        <div
          class="level-row"
          class:dotted={item.level.kind === 'invalidation'}
          style:top="{item.y}px"
          style:left="{leftInsetPx}px"
          style:right="{RIGHT_AXIS_PX}px"
          style:--lv-color={item.color}
        >
          <div class="level-line"></div>
          <div
            class="level-tag-left"
            class:clear-dock={item.clearTopLeftDock}
            style:transform={item.labelOffsetY ? `translateY(${item.labelOffsetY}px)` : undefined}
            title={item.level.note || `${item.level.label} @ ${item.level.price}`}
          >
            <span class="lt-badge">{kindShortBadge(item.level.kind)}</span>
            <span class="lt-label">{item.level.label}</span>
            <button
              class="lt-del"
              type="button"
              aria-label="Remove level"
              title="Remove this level"
              onclick={() => removeAiLevel(symbol, item.level.id)}
            >
              ×
            </button>
          </div>
          <div class="level-tag-price" title={item.level.note || item.level.label}>
            {formatPaperPrice(item.level.price, symbol)}
          </div>
        </div>
      {/each}

      <!-- Off-screen lower levels badge -->
      {#if mappedLevels.belowItems.length > 0}
        <div
          class="offscreen-strip bottom"
          style:left="{leftInsetPx + 10}px"
          style:bottom="{PLOT_BOTTOM_PX + 4}px"
        >
          {#each mappedLevels.belowItems.slice(0, 3) as lv (lv.id)}
            <span class="offscreen-pill" style:--lv-color={kindColor(lv.kind)} title={lv.note || lv.label}>
              ↓ {lv.label} {formatPaperPrice(lv.price, symbol)}
            </span>
          {/each}
        </div>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .ai-levels-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
    z-index: 6;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  }

  .ai-levels-hud {
    position: absolute;
    top: 46px;
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 6px 3px 8px;
    border-radius: 7px;
    border: 1px solid rgba(124, 92, 255, 0.38);
    background: rgba(18, 22, 31, 0.88);
    color: #e4e7ef;
    backdrop-filter: blur(8px);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
    font-size: 11px;
    user-select: none;
    z-index: 8;
  }

  .ai-levels-overlay.light .ai-levels-hud {
    background: rgba(255, 255, 255, 0.92);
    color: #131722;
    border-color: rgba(124, 92, 255, 0.34);
    box-shadow: 0 4px 14px rgba(19, 23, 34, 0.12);
  }

  .hud-spark {
    color: #7c5cff;
    font-size: 11px;
    line-height: 1;
  }

  .hud-count {
    font-weight: 600;
    margin-right: 2px;
  }

  .hud-btn {
    height: 20px;
    padding: 0 5px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    opacity: 0.78;
    font: inherit;
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .hud-btn:hover {
    opacity: 1;
    background: rgba(124, 92, 255, 0.16);
  }

  .hud-btn.drag {
    cursor: ns-resize;
  }

  .hud-btn.close:hover {
    color: #f23645;
    background: rgba(242, 54, 69, 0.14);
  }

  .level-zone {
    position: absolute;
    background: color-mix(in srgb, var(--lv-color) 11%, transparent);
    border-top: 1px dashed color-mix(in srgb, var(--lv-color) 35%, transparent);
    border-bottom: 1px dashed color-mix(in srgb, var(--lv-color) 35%, transparent);
    pointer-events: none;
  }

  .level-row {
    position: absolute;
    height: 0;
    pointer-events: none;
  }

  .level-line {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    border-top: 1.5px dashed color-mix(in srgb, var(--lv-color) 82%, transparent);
  }

  .level-row.dotted .level-line {
    border-top-style: dotted;
  }

  .level-tag-left {
    position: absolute;
    left: 10px;
    top: -10px;
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 20px;
    padding: 0 5px 0 4px;
    border-radius: 4px;
    background: rgba(16, 20, 29, 0.9);
    border: 1px solid color-mix(in srgb, var(--lv-color) 55%, transparent);
    color: #eef1f7;
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.24);
  }

  .level-tag-left.clear-dock {
    left: 242px;
  }

  .ai-levels-overlay.light .level-tag-left {
    background: rgba(255, 255, 255, 0.94);
    color: #131722;
    box-shadow: 0 2px 6px rgba(19, 23, 34, 0.1);
  }

  .lt-badge {
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.03em;
    color: #ffffff;
    background: var(--lv-color);
  }

  .lt-label {
    max-width: 170px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .lt-del {
    width: 14px;
    height: 14px;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    opacity: 0.55;
    font-size: 12px;
    line-height: 1;
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .lt-del:hover {
    opacity: 1;
    color: #f23645;
    background: rgba(242, 54, 69, 0.15);
  }

  .level-tag-price {
    position: absolute;
    right: 2px;
    top: -10px;
    height: 20px;
    padding: 0 6px;
    border-radius: 4px;
    background: var(--lv-color);
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    display: inline-flex;
    align-items: center;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
  }

  .offscreen-strip {
    position: absolute;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    pointer-events: none;
  }

  .offscreen-pill {
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 10px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    background: rgba(16, 20, 29, 0.85);
    color: #eef1f7;
    border: 1px solid color-mix(in srgb, var(--lv-color) 55%, transparent);
  }

  .ai-levels-overlay.light .offscreen-pill {
    background: rgba(255, 255, 255, 0.92);
    color: #131722;
  }
</style>
