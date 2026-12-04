<script module lang="ts">
  export interface ChartQuote {
    symbol: string; // full symbol e.g. OANDA:XAUUSD
    shortName: string; // e.g. XAUUSD
    price: number;
    changePercent: number;
    description?: string;
    interval?: string;
  }

  const TV_INTERVAL_RE = /^(\d+[SMHDW]?|[DWMY])$/i;

  const TV_EMBED_SAFE_MAP: Record<string, string> = {
    'TVC:DJI': 'OANDA:US30USD',
    'DJ:DJI': 'OANDA:US30USD',
    DJI: 'OANDA:US30USD',
    US30: 'OANDA:US30USD',
    'TVC:SPX': 'OANDA:SPX500USD',
    'SP:SPX': 'OANDA:SPX500USD',
    SPX: 'OANDA:SPX500USD',
    US500: 'OANDA:SPX500USD',
    'NASDAQ:NDX': 'OANDA:NAS100USD',
    NDX: 'OANDA:NAS100USD',
    NAS100: 'OANDA:NAS100USD',
    'TVC:DEU40': 'OANDA:DE30EUR',
    'XETR:DAX': 'OANDA:DE30EUR',
    DEU40: 'OANDA:DE30EUR',
    DE40: 'OANDA:DE30EUR',
    DE30: 'OANDA:DE30EUR',
    'TVC:UKX': 'OANDA:UK100GBP',
    'FTSE:UKX': 'OANDA:UK100GBP',
    UKX: 'OANDA:UK100GBP',
    UK100: 'OANDA:UK100GBP',
    'TVC:NI225': 'OANDA:JP225USD',
    NI225: 'OANDA:JP225USD',
    JP225: 'OANDA:JP225USD',
    'TVC:US10Y': 'OANDA:USB10YUSD',
    US10Y: 'OANDA:USB10YUSD'
  };

  function resolveEmbedSafeTvSymbol(raw: string): string {
    const key = (raw || '').trim().toUpperCase();
    return TV_EMBED_SAFE_MAP[key] ?? raw;
  }

  function normalizeInterval(raw: unknown): string | null {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return String(Math.round(raw));
    }
    if (typeof raw === 'string') {
      const cleaned = raw.trim().toUpperCase();
      if (cleaned && TV_INTERVAL_RE.test(cleaned)) {
        return cleaned;
      }
    }
    return null;
  }

  function extractIntervalFromRecord(data: Record<string, unknown> | undefined): string | null {
    if (!data) return null;
    return normalizeInterval(data.interval ?? data.resolution ?? data.timeframe);
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import {
    deletePaneSnapshot,
    isChartPersistenceEnabled,
    loadPaneSnapshot,
    recordPersistenceError,
    registerChartFlusher,
    registerConnectedPane,
    registerPaneObjectActionHandler,
    registerPaneRestoreHandler,
    registerPaneSyncReceiver,
    savePaneSnapshot,
    snapshotHasCustomState,
    unregisterConnectedPane,
    updatePaneObjectTree,
    type ChartObjectAction,
    type ChartObjectTree,
    type PersistedChartSnapshot,
    type SerializedLineToolsDTO
  } from './chart/persistenceStore';
  import {
    computePaneIndicatorLayers,
    getRequiredWarmupBars
  } from './indicators/engine';
  import {
    getPaneIndicators,
    subscribeBuiltinIndicators,
    updatePaneIndicatorLegendValues
  } from './indicators/store';
  import type { AppliedIndicatorInstance, OhlcvBar } from './indicators/types';
  import { loadTradingView, type TvWidgetInstance } from './chart/tvLoader';
  import { toRgba, type ChartSettings } from './settings/chartSettings';

  interface Props {
    theme: 'dark' | 'light';
    settings: ChartSettings;
    paneId: string;
    symbol?: string;
    interval?: string;
    collapseSideToolbarByDefault?: boolean;
    onQuote?: (quote: ChartQuote) => void;
    onInterval?: (interval: string) => void;
  }

  let {
    theme,
    settings,
    paneId,
    symbol = 'OANDA:XAUUSD',
    interval = 'D',
    collapseSideToolbarByDefault = false,
    onQuote,
    onInterval
  }: Props = $props();

  let hostEl: HTMLDivElement | undefined = $state();
  const containerId = $derived(`tv-chart-${paneId.replace(/[^a-zA-Z0-9_-]/g, '_')}`);

  // Track the latest symbol & interval reported by this chart so updating parent state
  // does NOT cause this chart instance to unnecessarily remount, while explicit
  // external switches (e.g. clicking a Watchlist symbol or workspace restore) DO load immediately.
  // svelte-ignore state_referenced_locally
  let mountedSymbol = symbol;
  let lastReportedSymbol: string | null = null;
  let externalSymbolVersion = $state(0);

  // svelte-ignore state_referenced_locally
  let mountedInterval = interval;
  let lastReportedInterval: string | null = null;
  let externalIntervalVersion = $state(0);

  // Fallback remount counter if live theme/overrides bridge is unavailable
  let fallbackRemountVersion = $state(0);

  let widgetIsReady = false;
  let bridgeReady = false;
  let pendingExternalSwitch: { prev: string; until: number } | null = null;

  let activeRequestBridge:
    | (<T>(type: string, payload?: Record<string, unknown>, timeoutMs?: number) => Promise<T>)
    | null = null;
  let activeCaptureAndSave: ((reason: string) => Promise<void>) | null = null;

  function getActiveIframeWindow(): Window | null {
    const iframe = hostEl?.querySelector<HTMLIFrameElement>('iframe');
    return iframe?.contentWindow ?? null;
  }

  $effect(() => {
    if (symbol !== lastReportedSymbol && symbol !== mountedSymbol) {
      const prev = mountedSymbol;
      mountedSymbol = symbol;
      const win = widgetIsReady ? getActiveIframeWindow() : null;
      if (win) {
        try {
          pendingExternalSwitch = { prev, until: Date.now() + 2500 };
          win.postMessage(
            { name: 'set-symbol', data: { symbol: resolveEmbedSafeTvSymbol(symbol) } },
            '*'
          );
          return;
        } catch {
          pendingExternalSwitch = null;
          // fall back to remount below
        }
      }
      externalSymbolVersion += 1;
    }
  });

  $effect(() => {
    if (interval !== lastReportedInterval && interval !== mountedInterval) {
      mountedInterval = interval;
      const win = widgetIsReady ? getActiveIframeWindow() : null;
      if (win) {
        try {
          win.postMessage({ name: 'set-interval', data: { interval } }, '*');
          return;
        } catch {
          // fall back to remount below
        }
      }
      externalIntervalVersion += 1;
    }
  });

  function buildLiveOverrides(
    currentTheme: 'dark' | 'light',
    s: ChartSettings
  ): Record<string, string | number | boolean> {
    const bg = currentTheme === 'dark' ? '#000000' : '#ffffff';
    const transparent = 'rgba(0, 0, 0, 0)';
    const visibleGrid =
      currentTheme === 'dark' ? 'rgba(242, 242, 242, 0.08)' : 'rgba(42, 46, 57, 0.06)';

    const vertGridColor = s.verticalGrid ? visibleGrid : transparent;
    const horzGridColor = s.horizontalGrid ? visibleGrid : transparent;
    const c = s.candles;

    return {
      'paneProperties.backgroundType': 'solid',
      'paneProperties.background': bg,
      'paneProperties.vertGridProperties.color': vertGridColor,
      'paneProperties.horzGridProperties.color': horzGridColor,
      'mainSeriesProperties.candleStyle.barColorsOnPrevClose': c.colorBarsOnPrevClose,
      'mainSeriesProperties.candleStyle.drawBody': c.drawBody,
      'mainSeriesProperties.candleStyle.upColor': c.drawBody ? toRgba(c.bodyUp) : transparent,
      'mainSeriesProperties.candleStyle.downColor': c.drawBody ? toRgba(c.bodyDown) : transparent,
      'mainSeriesProperties.candleStyle.drawBorder': c.drawBorder,
      'mainSeriesProperties.candleStyle.borderUpColor': c.drawBorder
        ? toRgba(c.borderUp)
        : transparent,
      'mainSeriesProperties.candleStyle.borderDownColor': c.drawBorder
        ? toRgba(c.borderDown)
        : transparent,
      'mainSeriesProperties.candleStyle.drawWick': c.drawWick,
      'mainSeriesProperties.candleStyle.wickUpColor': c.drawWick ? toRgba(c.wickUp) : transparent,
      'mainSeriesProperties.candleStyle.wickDownColor': c.drawWick
        ? toRgba(c.wickDown)
        : transparent
    };
  }

  function buildWidgetOptions(
    id: string,
    currentTheme: 'dark' | 'light',
    s: ChartSettings,
    sym: string,
    ivl: string,
    collapseSide: boolean
  ): Record<string, unknown> {
    const bg = currentTheme === 'dark' ? '#000000' : '#ffffff';
    const transparent = 'rgba(0, 0, 0, 0)';
    const visibleGrid =
      currentTheme === 'dark' ? 'rgba(242, 242, 242, 0.08)' : 'rgba(42, 46, 57, 0.06)';

    const overrides: Record<string, string | number | boolean> = {
      ...buildLiveOverrides(currentTheme, s),
      'mainSeriesProperties.style': 1
    };

    const enabledFeatures: string[] = ['use_localstorage_for_settings'];
    if (collapseSide) {
      enabledFeatures.push('hide_left_toolbar_by_default');
    }

    const options: Record<string, unknown> = {
      container_id: id,
      autosize: true,
      symbol: resolveEmbedSafeTvSymbol(sym),
      interval: ivl,
      timezone: 'Africa/Nairobi',
      theme: currentTheme,
      style: '1',
      locale: 'en',
      backgroundColor: bg,
      allow_symbol_change: true,
      hide_volume: true,
      hide_side_toolbar: false,
      save_image: true,
      enabled_features: enabledFeatures,
      overrides
    };

    if (!s.verticalGrid && !s.horizontalGrid) {
      options.gridColor = transparent;
    } else if (s.verticalGrid && s.horizontalGrid) {
      options.gridColor = visibleGrid;
    }

    return options;
  }

  // Re-mount ONLY when containerId, collapseSide, an explicit external symbol/interval change
  // before iframe readiness occurs, or when a live theme/settings fallback remount is required.
  // Theme & candle/grid settings update live inside the iframe without destroying drawings.
  const optionsKey = $derived(
    JSON.stringify({
      containerId,
      collapseSideToolbarByDefault,
      externalSymbolVersion,
      externalIntervalVersion,
      fallbackRemountVersion
    })
  );

  // Live theme and chart settings updater (zero iframe teardown)
  let lastAppliedTheme: 'dark' | 'light' | undefined;
  let lastAppliedSettingsKey: string | undefined;

  function triggerFallbackRemount() {
    const cap = activeCaptureAndSave;
    if (cap) {
      const bump = () => {
        fallbackRemountVersion += 1;
      };
      void cap('pre-remount').then(bump, bump);
    } else {
      fallbackRemountVersion += 1;
    }
  }

  $effect(() => {
    const nextTheme = theme;
    const nextSettings = settings;
    const nextSettingsKey = JSON.stringify(nextSettings);

    if (lastAppliedTheme === undefined || lastAppliedSettingsKey === undefined) {
      lastAppliedTheme = nextTheme;
      lastAppliedSettingsKey = nextSettingsKey;
      return;
    }

    const themeChanged = nextTheme !== lastAppliedTheme;
    const settingsChanged = nextSettingsKey !== lastAppliedSettingsKey;
    if (!themeChanged && !settingsChanged) return;

    lastAppliedTheme = nextTheme;
    lastAppliedSettingsKey = nextSettingsKey;

    const req = activeRequestBridge;
    if (!bridgeReady || !req) {
      triggerFallbackRemount();
      return;
    }

    const overrides = buildLiveOverrides(nextTheme, nextSettings);
    if (themeChanged) {
      void req<{ ok: boolean; error?: string }>(
        'deplyze:chart-apply-theme',
        { theme: nextTheme, overrides },
        5000
      )
        .then((res) => {
          if (!res?.ok) {
            triggerFallbackRemount();
          }
        })
        .catch(() => {
          triggerFallbackRemount();
        });
    } else {
      void req<{ ok: boolean; error?: string }>(
        'deplyze:chart-apply-overrides',
        { overrides },
        3000
      )
        .then((res) => {
          if (!res?.ok) {
            triggerFallbackRemount();
          }
        })
        .catch(() => {
          triggerFallbackRemount();
        });
    }
  });

  $effect(() => {
    const root = hostEl;
    void optionsKey;
    if (!root) return;

    const currentPaneId = untrack(() => paneId);
    const currentOptions = untrack(() =>
      buildWidgetOptions(
        containerId,
        theme,
        settings,
        mountedSymbol,
        mountedInterval,
        collapseSideToolbarByDefault
      )
    );

    let cancelled = false;
    let subscribed = false;
    let hasRestored = false;
    let hadExistingNonEmptySnapshot = false;
    let hadUserMutationAfterRestore = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let infoTimer: ReturnType<typeof setInterval> | undefined;
    let saveDebounceTimer: ReturnType<typeof setTimeout> | undefined;
    let saveMaxWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let saveInFlight = false;
    let saveQueued = false;
    let lastSavedFingerprint = '';
    let reqSeq = 0;
    let widgetInstance: TvWidgetInstance | null = null;
    let syncedBars: OhlcvBar[] = [];
    let syncedBarsSymbol = '';
    let syncedBarsInterval = '';
    let syncedBarsFirstIdx = 0;
    let lastWarmupKey = '';
    let warmupGen = 0;
    let activeBuiltinInstances: AppliedIndicatorInstance[] = getPaneIndicators(currentPaneId);

    const pendingBridgeReqs = new Map<
      number,
      {
        resolve: (value: unknown) => void;
        reject: (reason?: unknown) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    >();

    widgetIsReady = false;
    bridgeReady = false;
    root.innerHTML = '';

    function getIframeWindow(): Window | null {
      const iframe = root?.querySelector<HTMLIFrameElement>('iframe');
      return iframe?.contentWindow ?? null;
    }

    function sendBridgeRequest<T>(
      type: string,
      payload: Record<string, unknown> = {},
      timeoutMs = 4000
    ): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (cancelled) {
          reject(new Error('Chart unmounted'));
          return;
        }
        const win = getIframeWindow();
        if (!win) {
          reject(new Error('Chart iframe window unavailable'));
          return;
        }
        const requestId = ++reqSeq;
        const timer = setTimeout(() => {
          pendingBridgeReqs.delete(requestId);
          reject(new Error(`Bridge timeout (${type})`));
        }, timeoutMs);
        pendingBridgeReqs.set(requestId, {
          resolve: resolve as (value: unknown) => void,
          reject,
          timer
        });
        try {
          win.postMessage({ type, requestId, ...payload }, '*');
        } catch (err) {
          clearTimeout(timer);
          pendingBridgeReqs.delete(requestId);
          reject(err);
        }
      });
    }

    function clearSaveTimers() {
      if (saveDebounceTimer) {
        clearTimeout(saveDebounceTimer);
        saveDebounceTimer = undefined;
      }
      if (saveMaxWaitTimer) {
        clearTimeout(saveMaxWaitTimer);
        saveMaxWaitTimer = undefined;
      }
    }

    function computeFingerprint(snap: PersistedChartSnapshot): string {
      let stateLen = 0;
      let customIndLen = 0;
      try {
        stateLen = JSON.stringify(snap.chartState).length;
      } catch {
        stateLen = 0;
      }
      try {
        customIndLen = snap.customIndicators ? JSON.stringify(snap.customIndicators).length : 0;
      } catch {
        customIndLen = 0;
      }
      return `${snap.symbol}|${snap.interval}|${snap.drawingsCount}|${snap.studiesCount}|${snap.chartStyle ?? ''}|${snap.hasCustomScale ? 1 : 0}|${stateLen}|${customIndLen}`;
    }

    type RawBarTuple = [number, number, number, number, number, number, number?];
    type IncomingBarsPayload = {
      mode?: string;
      symbol?: string;
      interval?: string;
      firstIdx?: number;
      lastIdx?: number;
      bars?: RawBarTuple[];
    };

    function resetSyncedBarsBuffer() {
      syncedBars = [];
      syncedBarsSymbol = '';
      syncedBarsInterval = '';
      syncedBarsFirstIdx = 0;
      lastWarmupKey = '';
      warmupGen += 1;
    }

    function applyIncomingBarsPayload(payload: IncomingBarsPayload | null | undefined): boolean {
      if (!payload || !Array.isArray(payload.bars) || payload.bars.length === 0) return false;
      const nextSym = typeof payload.symbol === 'string' ? payload.symbol : syncedBarsSymbol;
      const nextIvl = typeof payload.interval === 'string' ? payload.interval : syncedBarsInterval;
      const symOrIvlChanged = nextSym !== syncedBarsSymbol || nextIvl !== syncedBarsInterval;
      const firstIdxShifted =
        typeof payload.firstIdx === 'number' &&
        syncedBars.length > 0 &&
        payload.firstIdx !== syncedBarsFirstIdx;

      const isFull =
        payload.mode !== 'delta' ||
        syncedBars.length === 0 ||
        symOrIvlChanged ||
        firstIdxShifted;

      if (symOrIvlChanged) {
        lastWarmupKey = '';
        warmupGen += 1;
      }

      if (isFull) {
        // Build clean, sorted, timestamp-deduplicated OHLCV bar array
        const byTime = new Map<number, OhlcvBar>();
        for (let i = 0; i < payload.bars.length; i++) {
          const r = payload.bars[i];
          const bar: OhlcvBar = {
            tvBarIndex: r[0],
            time: r[1],
            open: r[2],
            high: r[3],
            low: r[4],
            close: r[5],
            volume: typeof r[6] === 'number' ? r[6] : 0
          };
          byTime.set(bar.time, bar);
        }
        const next = Array.from(byTime.values()).sort((a, b) => a.tvBarIndex - b.tvBarIndex);
        // If TradingView reset bars (e.g. after loadContent or TF switch), allow fresh warmup!
        if (next.length < syncedBars.length) {
          lastWarmupKey = '';
          warmupGen += 1;
        }
        syncedBars = next;
        syncedBarsSymbol = nextSym;
        syncedBarsInterval = nextIvl;
        syncedBarsFirstIdx = next.length > 0 ? next[0].tvBarIndex : 0;
        return true;
      }

      // Fast O(1) tail delta merge keyed by tvBarIndex
      for (let i = 0; i < payload.bars.length; i++) {
        const r = payload.bars[i];
        const bar: OhlcvBar = {
          tvBarIndex: r[0],
          time: r[1],
          open: r[2],
          high: r[3],
          low: r[4],
          close: r[5],
          volume: typeof r[6] === 'number' ? r[6] : 0
        };
        let replaced = false;
        for (let k = syncedBars.length - 1; k >= Math.max(0, syncedBars.length - 8); k--) {
          if (syncedBars[k].tvBarIndex === bar.tvBarIndex || syncedBars[k].time === bar.time) {
            syncedBars[k] = bar;
            replaced = true;
            break;
          }
          if (syncedBars[k].tvBarIndex < bar.tvBarIndex) {
            break;
          }
        }
        if (!replaced) {
          if (syncedBars.length === 0 || bar.tvBarIndex > syncedBars[syncedBars.length - 1].tvBarIndex) {
            syncedBars.push(bar);
          }
        }
      }
      return true;
    }

    function requestBarsIfNeeded(force = false) {
      if (cancelled || !bridgeReady || !hasRestored) return;
      const minBars = getRequiredWarmupBars(activeBuiltinInstances);
      const hasVisible = activeBuiltinInstances.some((inst) => inst.visible);
      if (!hasVisible) return;
      if (!force && syncedBars.length >= Math.max(1, minBars)) return;

      const key = `${warmupGen}|${syncedBarsSymbol || mountedSymbol}|${syncedBarsInterval || mountedInterval}|${minBars}|${syncedBars.length === 0 ? 'init' : 'warm'}`;
      if (!force && key === lastWarmupKey) return;
      lastWarmupKey = key;

      void sendBridgeRequest<{ ok?: boolean; payload?: IncomingBarsPayload }>(
        'deplyze:chart-bars-request',
        { minBars },
        4000
      )
        .then((res) => {
          if (cancelled || !res?.ok) return;
          if (applyIncomingBarsPayload(res.payload)) {
            recomputeAndPushIndicators();
          }
        })
        .catch(() => {
          // non-fatal transient bars request error
        });
    }

    function recomputeAndPushIndicators() {
      if (cancelled || !bridgeReady) return;
      const win = getIframeWindow();
      if (!win) return;

      const visibleInstances = activeBuiltinInstances.filter((inst) => inst.visible);
      if (visibleInstances.length === 0) {
        updatePaneIndicatorLegendValues(currentPaneId, {});
        try {
          win.postMessage(
            {
              type: 'deplyze:chart-render-layers',
              symbol: syncedBarsSymbol || mountedSymbol,
              interval: syncedBarsInterval || mountedInterval,
              layers: []
            },
            '*'
          );
        } catch {
          // ignore
        }
        return;
      }

      if (!hasRestored) return;

      requestBarsIfNeeded(false);
      if (syncedBars.length === 0) return;

      const curTheme = untrack(() => theme);
      const computed = computePaneIndicatorLayers(syncedBars, activeBuiltinInstances, {
        symbol: syncedBarsSymbol || mountedSymbol,
        interval: syncedBarsInterval || mountedInterval,
        theme: curTheme
      });
      updatePaneIndicatorLegendValues(currentPaneId, computed.legendValuesByInstance);
      try {
        win.postMessage(
          {
            type: 'deplyze:chart-render-layers',
            symbol: syncedBarsSymbol,
            interval: syncedBarsInterval,
            layers: computed.layers
          },
          '*'
        );
      } catch {
        // ignore cross-origin post errors during teardown
      }
    }

    async function captureAndSave(reason: string): Promise<void> {
      clearSaveTimers();
      if (cancelled || !isChartPersistenceEnabled() || !bridgeReady || !hasRestored) {
        return;
      }
      if (saveInFlight) {
        saveQueued = true;
        return;
      }
      saveInFlight = true;
      try {
        const resp = await sendBridgeRequest<{
          snapshot?: PersistedChartSnapshot;
          error?: string;
        }>('deplyze:chart-capture', {}, 2500);

        if (cancelled) return;
        if (resp?.error || !resp?.snapshot) {
          recordPersistenceError(resp?.error || 'Chart capture returned empty response');
          return;
        }

        const snap = resp.snapshot;
        const paneBuiltins = getPaneIndicators(currentPaneId);
        if (paneBuiltins.length > 0) {
          snap.customIndicators = paneBuiltins;
        }
        const hasCustom = snapshotHasCustomState(snap);

        if (hadExistingNonEmptySnapshot && !hadUserMutationAfterRestore && !hasCustom) {
          return;
        }

        // Skip cluttering disk with untouched empty default charts on automatic saves
        if (!hasCustom && !hadExistingNonEmptySnapshot && reason !== 'manual') {
          return;
        }

        // If user deleted all drawings/studies/custom style on a previously saved pane, clear saved file
        if (!hasCustom && hadExistingNonEmptySnapshot && hadUserMutationAfterRestore && reason !== 'manual') {
          await deletePaneSnapshot(currentPaneId);
          hadExistingNonEmptySnapshot = false;
          lastSavedFingerprint = '';
          return;
        }

        const fp = computeFingerprint(snap);
        if (reason !== 'manual' && fp === lastSavedFingerprint) {
          return;
        }

        const savedOk = await savePaneSnapshot(currentPaneId, snap);
        if (savedOk) {
          lastSavedFingerprint = fp;
          if (hasCustom) {
            hadExistingNonEmptySnapshot = true;
          }
        }
      } catch (err) {
        if (!cancelled) {
          recordPersistenceError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        saveInFlight = false;
        if (saveQueued && !cancelled) {
          saveQueued = false;
          void captureAndSave('queued');
        }
      }
    }

    function scheduleCaptureSave() {
      if (cancelled || !isChartPersistenceEnabled() || !hasRestored) return;
      if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
      saveDebounceTimer = setTimeout(() => {
        void captureAndSave('debounce');
      }, 700);
      if (!saveMaxWaitTimer) {
        saveMaxWaitTimer = setTimeout(() => {
          void captureAndSave('max-wait');
        }, 3000);
      }
    }

    async function restoreSavedState() {
      try {
        if (!isChartPersistenceEnabled()) return;
        const saved = await loadPaneSnapshot(currentPaneId);
        if (cancelled || !saved || !saved.chartState) return;
        const hasCustom = snapshotHasCustomState(saved);
        hadExistingNonEmptySnapshot = hasCustom;
        if (!hasCustom) {
          // Avoid unnecessary TradingView loadContent flash on clean/default charts
          return;
        }
        lastSavedFingerprint = computeFingerprint(saved);
        const currentThemeAndSettings = untrack(() => ({
          t: theme,
          s: settings
        }));
        const res = await sendBridgeRequest<{ ok?: boolean; error?: string }>(
          'deplyze:chart-restore',
          {
            snapshot: saved,
            options: {
              preserveCurrentTheme: true,
              targetSymbol: resolveEmbedSafeTvSymbol(mountedSymbol),
              targetInterval: mountedInterval,
              overrides: buildLiveOverrides(currentThemeAndSettings.t, currentThemeAndSettings.s)
            }
          },
          8000
        );
        if (!cancelled && !res?.ok) {
          recordPersistenceError(res?.error || 'Chart restore returned failure');
        }
      } catch (err) {
        if (!cancelled) {
          recordPersistenceError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          hadUserMutationAfterRestore = false;
          hasRestored = true;
          // After initial chart restore settles, force a clean bar snapshot + warmup request
          // so post-loadContent charts expand identically to fresh charts.
          resetSyncedBarsBuffer();
          requestBarsIfNeeded(true);
        }
      }
    }

    activeRequestBridge = sendBridgeRequest;
    activeCaptureAndSave = captureAndSave;
    const unregisterFlusher = registerChartFlusher(currentPaneId, (reason) =>
      captureAndSave(reason || 'flush')
    );
    const unregisterObjectHandler = registerPaneObjectActionHandler(
      currentPaneId,
      async (action: ChartObjectAction): Promise<ChartObjectTree | null> => {
        if (cancelled || !bridgeReady) return null;
        try {
          const payload: Record<string, unknown> = { action: action.action };
          if ('id' in action) payload.id = action.id;
          if ('value' in action) payload.value = action.value;
          const res = await sendBridgeRequest<{
            ok?: boolean;
            tree?: ChartObjectTree | null;
            error?: string;
          }>('deplyze:chart-object-action', payload, 4000);
          if (res?.ok) {
            hadUserMutationAfterRestore = true;
            scheduleCaptureSave();
            return res.tree ?? null;
          }
          return null;
        } catch {
          return null;
        }
      }
    );
    const unregisterRestoreHandler = registerPaneRestoreHandler(
      currentPaneId,
      async (snap: PersistedChartSnapshot): Promise<boolean> => {
        if (cancelled || !bridgeReady) return false;
        try {
          const cur = untrack(() => ({ t: theme, s: settings }));
          const res = await sendBridgeRequest<{ ok?: boolean; error?: string }>(
            'deplyze:chart-restore',
            {
              snapshot: snap,
              options: {
                preserveCurrentTheme: true,
                targetSymbol: resolveEmbedSafeTvSymbol(mountedSymbol),
                targetInterval: mountedInterval,
                overrides: buildLiveOverrides(cur.t, cur.s)
              }
            },
            8000
          );
          if (res?.ok) {
            hadExistingNonEmptySnapshot = snapshotHasCustomState(snap);
            lastSavedFingerprint = computeFingerprint(snap);
            return true;
          }
          return false;
        } catch {
          return false;
        }
      }
    );
    const unregisterSyncReceiver = registerPaneSyncReceiver(
      currentPaneId,
      async (sym: string, dto: SerializedLineToolsDTO): Promise<void> => {
        if (cancelled || !bridgeReady || !hasRestored) return;
        try {
          await sendBridgeRequest(
            'deplyze:chart-sync-drawings',
            { symbol: sym, lineToolsDTO: dto },
            4000
          );
        } catch {
          // non-fatal sibling sync error
        }
      }
    );
    const unsubscribeBuiltins = subscribeBuiltinIndicators(() => {
      activeBuiltinInstances = getPaneIndicators(currentPaneId);
      recomputeAndPushIndicators();
    });

    function sendQuoteSubscribe() {
      const win = getIframeWindow();
      if (!win) return;
      try {
        win.postMessage(
          JSON.stringify({
            id: Math.floor(Math.random() * 1e9),
            type: 'post',
            name: 'quoteSubscribe',
            data: undefined,
            provider: 'TradingView'
          }),
          '*'
        );
      } catch {
        // Ignore cross-origin post errors during teardown
      }
    }

    function reportIntervalIfChanged(nextInterval: string | null) {
      if (!nextInterval || nextInterval === mountedInterval) return;
      mountedInterval = nextInterval;
      lastReportedInterval = nextInterval;
      onInterval?.(nextInterval);
    }

    function querySymbolInfo() {
      if (cancelled || !widgetInstance?.postMessage) return;
      try {
        widgetInstance.postMessage.get('symbolInfo', {}, (info) => {
          if (cancelled || !info || typeof info !== 'object') return;
          const ivl = normalizeInterval(info.interval);
          if (ivl) {
            reportIntervalIfChanged(ivl);
          }
        });
      } catch {
        // Ignore transient cross-origin errors
      }
    }

    function handleMessage(e: MessageEvent) {
      const win = getIframeWindow();
      if (!win || e.source !== win) return;

      if (e.data && typeof e.data === 'object') {
        const bridgeMsg = e.data as {
          type?: unknown;
          requestId?: unknown;
          buildTime?: unknown;
          message?: unknown;
        };
        if (typeof bridgeMsg.type === 'string' && bridgeMsg.type.startsWith('deplyze:chart-')) {
          if (bridgeMsg.type === 'deplyze:chart-bridge-ready') {
            bridgeReady = true;
            registerConnectedPane(
              currentPaneId,
              typeof bridgeMsg.buildTime === 'string' ? bridgeMsg.buildTime : null
            );
            void restoreSavedState();
            return;
          }
          if (bridgeMsg.type === 'deplyze:chart-bars-sync') {
            if (applyIncomingBarsPayload(bridgeMsg as unknown as IncomingBarsPayload)) {
              recomputeAndPushIndicators();
            }
            return;
          }
          if (bridgeMsg.type === 'deplyze:chart-bridge-error') {
            recordPersistenceError(
              typeof bridgeMsg.message === 'string'
                ? bridgeMsg.message
                : 'Chart persistence bridge unavailable'
            );
            return;
          }
          if (bridgeMsg.type === 'deplyze:chart-state-changed') {
            if (!isChartPersistenceEnabled() || !hasRestored) return;
            hadUserMutationAfterRestore = true;
            scheduleCaptureSave();
            return;
          }
          if (bridgeMsg.type === 'deplyze:chart-objects-update') {
            const tree = (bridgeMsg as { tree?: ChartObjectTree | null }).tree ?? null;
            updatePaneObjectTree(currentPaneId, tree);
            return;
          }
          if (
            typeof bridgeMsg.requestId === 'number' &&
            pendingBridgeReqs.has(bridgeMsg.requestId)
          ) {
            const entry = pendingBridgeReqs.get(bridgeMsg.requestId)!;
            pendingBridgeReqs.delete(bridgeMsg.requestId);
            clearTimeout(entry.timer);
            entry.resolve(bridgeMsg);
          }
          return;
        }
      }

      if (typeof e.data !== 'string') return;

      let msg: { provider?: string; name?: string; data?: Record<string, unknown> };
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }

      if (msg?.provider !== 'TradingView') return;

      if (msg.name === 'widgetReady' && !subscribed) {
        subscribed = true;
        widgetIsReady = true;
        sendQuoteSubscribe();
        querySymbolInfo();
        return;
      }

      const detectedInterval = extractIntervalFromRecord(
        msg.data && typeof msg.data === 'object' ? msg.data : undefined
      );
      if (detectedInterval) {
        reportIntervalIfChanged(detectedInterval);
      }

      if (msg.name === 'quoteUpdate' && msg.data && typeof msg.data === 'object') {
        const d = msg.data;
        const shortName = typeof d.short_name === 'string' ? d.short_name : '';
        const originalName = typeof d.original_name === 'string' ? d.original_name : '';
        const price = typeof d.last_price === 'number' ? d.last_price : NaN;
        const changePercent = typeof d.change_percent === 'number' ? d.change_percent : 0;
        const description = typeof d.description === 'string' ? d.description : undefined;

        if (!shortName) return;

        const fullSymbol = originalName || shortName;

        // Ignore stale in-flight quote ticks from the previous symbol right after an external set-symbol
        if (pendingExternalSwitch) {
          if (Date.now() < pendingExternalSwitch.until && fullSymbol === pendingExternalSwitch.prev) {
            return;
          }
          pendingExternalSwitch = null;
        }

        mountedSymbol = fullSymbol;
        lastReportedSymbol = fullSymbol;

        onQuote?.({
          symbol: fullSymbol,
          shortName,
          price,
          changePercent,
          description,
          interval: detectedInterval ?? undefined
        });
      }
    }

    const handleQuickSync = () => {
      if (widgetIsReady) querySymbolInfo();
      if (bridgeReady && hasRestored && hadUserMutationAfterRestore) {
        void captureAndSave('window-event');
      }
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('blur', handleQuickSync);
    window.addEventListener('beforeunload', handleQuickSync);

    void loadTradingView()
      .then((tv) => {
        if (cancelled || !hostEl) return;
        const instance = new tv.widget(currentOptions);
        widgetInstance = instance;

        if (typeof instance.ready === 'function') {
          instance.ready(() => {
            if (cancelled) return;
            widgetIsReady = true;
            if (!subscribed) {
              subscribed = true;
              sendQuoteSubscribe();
            }
            querySymbolInfo();
          });
        }

        // Poll symbolInfo quietly so timeframe/interval changes persist across restarts
        infoTimer = setInterval(() => {
          if (!cancelled && widgetIsReady) {
            querySymbolInfo();
          }
        }, 2500);

        // Subscribe once the iframe loads (and retry briefly in case widgetReady fired early)
        const iframe = root.querySelector<HTMLIFrameElement>('iframe');
        const kickSubscribe = () => {
          if (cancelled) return;
          sendQuoteSubscribe();
          // One gentle retry after widget model initializes
          pollTimer = setTimeout(() => {
            if (!cancelled) {
              sendQuoteSubscribe();
              querySymbolInfo();
            }
          }, 1800);
        };

        if (iframe) {
          iframe.addEventListener('load', kickSubscribe, { once: true });
        } else {
          pollTimer = setTimeout(kickSubscribe, 1500);
        }
      })
      .catch(() => {
        // Ignore transient offline/unload errors
      });

    return () => {
      cancelled = true;
      widgetIsReady = false;
      bridgeReady = false;
      widgetInstance = null;
      if (activeRequestBridge === sendBridgeRequest) activeRequestBridge = null;
      if (activeCaptureAndSave === captureAndSave) activeCaptureAndSave = null;
      unregisterFlusher();
      unregisterObjectHandler();
      unregisterRestoreHandler();
      unregisterSyncReceiver();
      unsubscribeBuiltins();
      unregisterConnectedPane(currentPaneId);
      clearSaveTimers();
      for (const req of pendingBridgeReqs.values()) {
        clearTimeout(req.timer);
        req.reject(new Error('Chart unmounted'));
      }
      pendingBridgeReqs.clear();
      if (pollTimer) clearTimeout(pollTimer);
      if (infoTimer) clearInterval(infoTimer);
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('blur', handleQuickSync);
      window.removeEventListener('beforeunload', handleQuickSync);
      root.innerHTML = '';
    };
  });
</script>

<div class="chart-shell" aria-label="TradingView chart">
  <div bind:this={hostEl} id={containerId} class="tv-host"></div>
</div>

<style>
  .chart-shell {
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .tv-host {
    width: 100%;
    height: 100%;
  }

  .tv-host :global(iframe) {
    display: block;
    width: 100% !important;
    height: 100% !important;
  }
</style>
