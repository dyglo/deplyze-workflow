use tauri::{LogicalPosition, LogicalSize, Manager};

mod ai;
mod capture;
mod cloud;
mod notes;
mod workspace;

const DEFAULT_WINDOW_WIDTH: f64 = 1200.0;
const DEFAULT_WINDOW_HEIGHT: f64 = 760.0;
const MIN_WINDOW_WIDTH: f64 = 900.0;
const MIN_WINDOW_HEIGHT: f64 = 600.0;
const MAX_WORK_AREA_RATIO: f64 = 0.86;

/// Injected into TradingView subframes using a static stylesheet + CSS custom property on
/// `document.documentElement` (never mutating React-owned DOM nodes or running a subtree
/// MutationObserver) so indicator legends stay 100% stable on every tick and crosshair move.
const TV_LEGEND_OFFSET_SCRIPT: &str = r#"
(function () {
  try {
    var host = (window.location && window.location.hostname) || '';
    if (host.indexOf('tradingview.com') === -1 && host.indexOf('tradingview-widget.com') === -1) {
      return;
    }

    var currentOffsetPx = 0;
    var lastTop = -1;
    var lastLeft = -1;
    var observedSeries = null;
    var seriesRo = null;

    // Popover (#overlap-manager-root) & native legend-toggler observer state
    var lastUiStateKey = '';
    var uiStateRaf = null;
    var observedOverlapRoot = null;
    var overlapMo = null;
    var observedSourcesWrap = null;
    var sourcesWrapMo = null;
    var observedTogglerWrap = null;
    var togglerWrapMo = null;
    var observedLegendParent = null;
    var legendParentMo = null;
    var bodyMo = null;

    function ensureStyleSheet() {
      if (document.getElementById('deplyze-paper-gap-style')) return;
      var root = document.head || document.documentElement;
      if (!root) return;
      var style = document.createElement('style');
      style.id = 'deplyze-paper-gap-style';
      style.textContent =
        '[data-qa-id="legend-sources-wrapper"] { margin-top: var(--deplyze-paper-gap, 0px) !important; }';
      root.appendChild(style);
    }

    function setGapPx(px) {
      var next = typeof px === 'number' && isFinite(px) ? Math.max(0, Math.round(px)) : 0;
      if (next === currentOffsetPx) return;
      currentOffsetPx = next;
      ensureStyleSheet();
      if (document.documentElement) {
        document.documentElement.style.setProperty('--deplyze-paper-gap', next + 'px');
      }
    }

    function isTooltipNode(el) {
      if (!el || el.nodeType !== 1) return false;
      var role = (el.getAttribute('role') || '').toLowerCase();
      if (role === 'tooltip') return true;
      var dataRole = (el.getAttribute('data-role') || '').toLowerCase();
      if (dataRole === 'tooltip') return true;
      var cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
      return cls.indexOf('tooltip') !== -1;
    }

    function isNodeVisible(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.hidden) return false;
      try {
        var cs = window.getComputedStyle(el);
        if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.01) {
          return false;
        }
      } catch (_) {}
      return true;
    }

    function collectPopoverRects() {
      var root = document.getElementById('overlap-manager-root');
      if (!root || !root.children || root.children.length === 0) return [];
      var rects = [];
      var seen = {};
      var selectors =
        '[role="treegrid"], [role="menu"], [role="listbox"], [role="dialog"], ' +
        '[data-name="menu-inner"], [data-name="popup-menu-container"], [data-dialog-name], ' +
        '[class*="menuWrap"], [class*="menuBox"], [class*="drawer"], [class*="dialog"], [class*="modal"]';

      var nodes = root.querySelectorAll(selectors);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (isTooltipNode(el) || !isNodeVisible(el)) continue;
        var r = el.getBoundingClientRect();
        if (r.width < 72 || r.height < 44) continue;
        if (r.right <= 0 || r.bottom <= 0) continue;
        var key =
          Math.round(r.left) + ':' + Math.round(r.top) + ':' + Math.round(r.right) + ':' + Math.round(r.bottom);
        if (seen[key]) continue;
        seen[key] = true;
        rects.push({
          l: Math.round(r.left),
          t: Math.round(r.top),
          r: Math.round(r.right),
          b: Math.round(r.bottom)
        });
      }

      // Fallback: inspect direct portal wrappers inside #overlap-manager-root for custom TV popups/flyouts
      if (rects.length === 0) {
        for (var ci = 0; ci < root.children.length; ci++) {
          var child = root.children[ci];
          if (!child || child.nodeType !== 1 || isTooltipNode(child) || !isNodeVisible(child)) continue;
          // Walk one or two levels deep to skip zero-size portal containers
          var probe = [child];
          if (child.children && child.children.length > 0 && child.children.length <= 6) {
            for (var cj = 0; cj < child.children.length; cj++) {
              probe.push(child.children[cj]);
            }
          }
          for (var pi = 0; pi < probe.length; pi++) {
            var cand = probe[pi];
            if (!cand || cand.nodeType !== 1 || isTooltipNode(cand) || !isNodeVisible(cand)) continue;
            var cr = cand.getBoundingClientRect();
            if (cr.width < 88 || cr.height < 52) continue;
            // Ignore full-viewport invisible backdrop wrappers unless they have a real background
            if (cr.width >= window.innerWidth - 4 && cr.height >= window.innerHeight - 4) continue;
            var ckey =
              Math.round(cr.left) + ':' + Math.round(cr.top) + ':' + Math.round(cr.right) + ':' + Math.round(cr.bottom);
            if (seen[ckey]) continue;
            seen[ckey] = true;
            rects.push({
              l: Math.round(cr.left),
              t: Math.round(cr.top),
              r: Math.round(cr.right),
              b: Math.round(cr.bottom)
            });
          }
        }
      }

      // Merge any overlapping/nested popover rects (e.g. menuBox inside menuWrap) so every returned rect
      // is pairwise disjoint for exact CSS clip-path: path(evenodd, ...) cutouts without parity cancellation.
      var merged = true;
      while (merged && rects.length > 1) {
        merged = false;
        for (var a = 0; a < rects.length && !merged; a++) {
          for (var b = a + 1; b < rects.length; b++) {
            var ra = rects[a];
            var rb = rects[b];
            if (ra.l <= rb.r + 2 && ra.r >= rb.l - 2 && ra.t <= rb.b + 2 && ra.b >= rb.t - 2) {
              ra.l = Math.min(ra.l, rb.l);
              ra.t = Math.min(ra.t, rb.t);
              ra.r = Math.max(ra.r, rb.r);
              ra.b = Math.max(ra.b, rb.b);
              rects.splice(b, 1);
              merged = true;
              break;
            }
          }
        }
      }

      return rects;
    }

    function readLegendToggleState() {
      var wrap = document.querySelector('[data-qa-id="legend-sources-wrapper"]');
      var toggler =
        document.querySelector('[data-qa-id="legend-toggler"]') ||
        document.querySelector('[data-name="legend-toggle-button"]');
      var hasNativeToggler = false;
      if (toggler && isNodeVisible(toggler)) {
        var tr = toggler.getBoundingClientRect();
        hasNativeToggler = tr.width > 4 && tr.height > 4;
      }
      var legendCollapsed = false;
      if (wrap && typeof wrap.className === 'string' && wrap.className.indexOf('closed-') !== -1) {
        legendCollapsed = true;
      } else if (toggler) {
        var lbl = String(toggler.getAttribute('aria-label') || toggler.title || '').toLowerCase();
        if (lbl.indexOf('show') === 0) {
          legendCollapsed = true;
        }
      }
      return { hasNativeToggler: hasNativeToggler, legendCollapsed: legendCollapsed, wrap: wrap };
    }

    function reportTvUiStateNow() {
      uiStateRaf = null;
      if (!window.parent || window.parent === window) return;
      attachUiObservers();
      var lg = readLegendToggleState();
      var rects = collectPopoverRects();
      var rKey = '';
      for (var i = 0; i < rects.length; i++) {
        rKey += rects[i].l + ',' + rects[i].t + ',' + rects[i].r + ',' + rects[i].b + ';';
      }
      var stateKey = (lg.hasNativeToggler ? '1' : '0') + '|' + (lg.legendCollapsed ? '1' : '0') + '|' + rKey;
      if (stateKey === lastUiStateKey) return;
      lastUiStateKey = stateKey;
      window.parent.postMessage(
        {
          type: 'deplyze:tv-ui-state',
          hasNativeToggler: lg.hasNativeToggler,
          legendCollapsed: lg.legendCollapsed,
          popoverRects: rects
        },
        '*'
      );
    }

    function scheduleTvUiStateReport() {
      if (uiStateRaf !== null) return;
      uiStateRaf = window.requestAnimationFrame(reportTvUiStateNow);
    }

    function attachUiObservers() {
      if (typeof MutationObserver === 'undefined') return;

      // 1. Observe #overlap-manager-root for dropdowns, drawing flyouts, context menus & modals
      var overlap = document.getElementById('overlap-manager-root');
      if (overlap && overlap !== observedOverlapRoot) {
        if (overlapMo) overlapMo.disconnect();
        observedOverlapRoot = overlap;
        overlapMo = new MutationObserver(scheduleTvUiStateReport);
        overlapMo.observe(overlap, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden']
        });
      }

      // 2. Observe [data-qa-id="legend-sources-wrapper"] class & direct children (NEVER subtree -> zero tick overhead)
      var wrap = document.querySelector('[data-qa-id="legend-sources-wrapper"]');
      if (wrap && wrap !== observedSourcesWrap) {
        if (sourcesWrapMo) sourcesWrapMo.disconnect();
        observedSourcesWrap = wrap;
        sourcesWrapMo = new MutationObserver(scheduleTvUiStateReport);
        sourcesWrapMo.observe(wrap, {
          attributes: true,
          attributeFilter: ['class'],
          childList: true
        });
      }

      // 2b. Observe [data-qa-id="legend-toggler-wrapper"] so dynamically added/removed studies (e.g. loadContent)
      //     immediately update hasNativeToggler without ever observing ticking .sources-* price spans
      var togglerWrap = document.querySelector('[data-qa-id="legend-toggler-wrapper"]');
      if (togglerWrap && togglerWrap !== observedTogglerWrap) {
        if (togglerWrapMo) togglerWrapMo.disconnect();
        observedTogglerWrap = togglerWrap;
        togglerWrapMo = new MutationObserver(scheduleTvUiStateReport);
        togglerWrapMo.observe(togglerWrap, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'aria-label', 'title']
        });
      }

      // 3. Observe parent of legend-series-item (direct children only) so adding/removing all native studies updates hasNativeToggler
      var seriesEl =
        document.querySelector('[data-qa-id="legend-series-item"]') ||
        document.querySelector('[data-name="legend-series-item"]');
      var parentEl = seriesEl && seriesEl.parentElement ? seriesEl.parentElement : null;
      if (parentEl && parentEl !== observedLegendParent) {
        if (legendParentMo) legendParentMo.disconnect();
        observedLegendParent = parentEl;
        legendParentMo = new MutationObserver(scheduleTvUiStateReport);
        legendParentMo.observe(parentEl, { childList: true });
      }

      // 4. Observe document.body direct children once so lazy-mounted #overlap-manager-root is caught immediately
      if (!bodyMo && document.body) {
        bodyMo = new MutationObserver(function () {
          if (document.getElementById('overlap-manager-root') !== observedOverlapRoot) {
            attachUiObservers();
            scheduleTvUiStateReport();
          }
        });
        bodyMo.observe(document.body, { childList: true });
      }
    }

    // Immediate sync when user clicks native legend toggler or opens/closes any menu
    document.addEventListener(
      'click',
      function (ev) {
        var target = ev && ev.target && ev.target.closest ? ev.target : null;
        if (target && target.closest('[data-qa-id="legend-toggler"], [data-name="legend-toggle-button"]')) {
          scheduleTvUiStateReport();
          window.setTimeout(reportTvUiStateNow, 60);
        }
      },
      true
    );

    function reportSeriesSlot(forceReady) {
      if (!window.parent || window.parent === window) return;
      attachUiObservers();
      scheduleTvUiStateReport();
      var seriesEl =
        document.querySelector('[data-qa-id="legend-series-item"]') ||
        document.querySelector('[data-name="legend-series-item"]');
      if (!seriesEl) {
        if (forceReady) {
          window.parent.postMessage({ type: 'deplyze:tv-ready' }, '*');
        }
        return;
      }

      if (observedSeries !== seriesEl && typeof ResizeObserver !== 'undefined') {
        if (seriesRo) seriesRo.disconnect();
        observedSeries = seriesEl;
        seriesRo = new ResizeObserver(function () {
          reportSeriesSlot(false);
        });
        seriesRo.observe(seriesEl);
      }

      var r = seriesEl.getBoundingClientRect();
      if (r.width > 20 && r.height > 10) {
        var nextTop = Math.round(r.bottom + 3);
        var nextLeft = Math.round(r.left);
        if (forceReady || nextTop !== lastTop || nextLeft !== lastLeft) {
          lastTop = nextTop;
          lastLeft = nextLeft;
          window.parent.postMessage(
            {
              type: forceReady ? 'deplyze:tv-ready' : 'deplyze:legend-slot',
              top: nextTop,
              left: nextLeft
            },
            '*'
          );
        }
      } else if (forceReady) {
        window.parent.postMessage({ type: 'deplyze:tv-ready' }, '*');
      }
    }

    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (typeof d === 'string') {
        try {
          d = JSON.parse(d);
        } catch (_) {
          return;
        }
      }
      if (!d || d.type !== 'deplyze:paper-dock') return;
      setGapPx(d.offsetPx);
    });

    window.addEventListener('resize', function () {
      reportSeriesSlot(false);
    });

    function init() {
      ensureStyleSheet();
      attachUiObservers();
      if (document.documentElement && currentOffsetPx > 0) {
        document.documentElement.style.setProperty('--deplyze-paper-gap', currentOffsetPx + 'px');
      }
      var attempts = 0;
      function waitForLegend() {
        var el =
          document.querySelector('[data-qa-id="legend-series-item"]') ||
          document.querySelector('[data-name="legend-series-item"]');
        if (el) {
          reportSeriesSlot(true);
          return;
        }
        attempts += 1;
        if (attempts < 24) {
          window.setTimeout(waitForLegend, 250);
        } else {
          reportSeriesSlot(true);
        }
      }
      waitForLegend();
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
      init();
    }
  } catch (_) {}
})();
"#;

/// Injected into TradingView subframes to bridge chart state capture, replay, live theme/override
/// updates, and model-change notifications via `window.parent.postMessage` (zero DOM mutation,
/// zero polling after initial readiness).
const TV_CHART_PERSISTENCE_SCRIPT: &str = r##"
(function () {
  try {
    var host = (window.location && window.location.hostname) || '';
    if (host.indexOf('tradingview.com') === -1 && host.indexOf('tradingview-widget.com') === -1) {
      return;
    }
    if (!window.parent || window.parent === window) {
      return;
    }

    var subscribedModel = null;
    var subscribedSeries = null;
    var subscribedTimeScale = null;
    var subscribedPriceScale = null;
    var subscribedPane0 = null;
    var isRestoring = false;
    var restoreClearTimer = null;
    var objectsUpdateTimer = null;
    var barsSyncTimer = null;
    var readyDispatched = false;
    var lastBarsMeta = null;
    var warmupAttemptsByKey = {};
    var indicatorLayers = [];
    var overlayLayersMeta = { symbol: '', interval: '' };
    var overlayCanvas = null;
    var overlayRafId = null;
    var overlayLastPaintStats = {
      layers: 0,
      boxes: 0,
      lines: 0,
      plots: 0,
      labels: 0,
      markers: 0,
      candleColors: 0,
      canvasWidth: 0,
      canvasHeight: 0,
      belowTopCanvas: false
    };

    function getGraph() {
      try {
        var cwc = window.chartWidgetCollection;
        if (!cwc || !cwc.activeChartWidget) return null;
        var cw =
          typeof cwc.activeChartWidget.value === 'function'
            ? cwc.activeChartWidget.value()
            : null;
        if (!cw || typeof cw.model !== 'function') return null;
        if (typeof cw.hasModel === 'function' && !cw.hasModel()) return null;
        var model = cw.model();
        if (!model || typeof model.model !== 'function') return null;
        var cm = model.model();
        var ms = typeof model.mainSeries === 'function' ? model.mainSeries() : null;
        if (!cm || !ms) return null;
        return { cwc: cwc, cw: cw, model: model, cm: cm, ms: ms };
      } catch (_) {
        return null;
      }
    }

    function isChartReady() {
      var g = getGraph();
      if (!g || !g.ms) return false;
      try {
        var bars = g.ms.bars && g.ms.bars();
        return Boolean(bars && typeof bars.size === 'function' && bars.size() > 0);
      } catch (_) {
        return false;
      }
    }

    function scheduleClearRestoring(delayMs) {
      if (restoreClearTimer !== null) {
        window.clearTimeout(restoreClearTimer);
      }
      restoreClearTimer = window.setTimeout(function () {
        restoreClearTimer = null;
        isRestoring = false;
      }, delayMs);
    }

    function attachEvents(g) {
      if (!g || !g.cm || subscribedModel === g.cm) return;
      subscribedModel = g.cm;

      var notify = function (source, detail) {
        scheduleObjectsUpdate(180);
        if (isRestoring) return;
        try {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-state-changed',
              source: source,
              detail: detail || null,
              at: Date.now()
            },
            '*'
          );
        } catch (_) {}
      };

      try {
        if (g.cm.dataSourceCollectionChanged) {
          g.cm.dataSourceCollectionChanged().subscribe(null, function () {
            notify('dataSourceCollectionChanged');
          });
        }
      } catch (_) {}

      try {
        if (g.cm.sourcePropertiesChanged) {
          g.cm.sourcePropertiesChanged().subscribe(null, function (src) {
            var id = null;
            try {
              id = src && typeof src.id === 'function' ? src.id() : null;
            } catch (_) {}
            notify('sourcePropertiesChanged', id);
          });
        }
      } catch (_) {}

      try {
        if (g.cm.panesCollectionChanged) {
          g.cm.panesCollectionChanged().subscribe(null, function () {
            notify('panesCollectionChanged');
          });
        }
      } catch (_) {}

      try {
        if (g.cm.onSymbolIntervalChanged) {
          g.cm.onSymbolIntervalChanged().subscribe(null, function () {
            var sym = null;
            var ivl = null;
            try {
              sym = g.ms.symbol();
              ivl = g.ms.interval();
            } catch (_) {}
            indicatorLayers = [];
            overlayLayersMeta = { symbol: '', interval: '' };
            lastBarsMeta = null;
            warmupAttemptsByKey = {};
            renderOverlayCanvasNow();
            scheduleBarsSync(180, true);
            notify('onSymbolIntervalChanged', { symbol: sym, interval: ivl });
          });
        }
      } catch (_) {}

      attachIndicatorDataAndViewportListeners(g);

      try {
        var uh = g.model.undoHistory && g.model.undoHistory();
        if (uh && uh.onChange) {
          uh.onChange().subscribe(null, function () {
            var text = null;
            try {
              var stack = uh.undoStack && uh.undoStack();
              var head = stack && stack.head && stack.head();
              text = head && head.text ? String(head.text()) : null;
            } catch (_) {}
            notify('undoHistory.onChange', text);
          });
        }
      } catch (_) {}
    }

    function attachIndicatorDataAndViewportListeners(g) {
      if (!g) return;
      try {
        if (g.ms && subscribedSeries !== g.ms) {
          subscribedSeries = g.ms;
          if (typeof g.ms.dataUpdated === 'function') {
            g.ms.dataUpdated().subscribe(null, function () {
              scheduleBarsSync(75, false);
              scheduleOverlayRender();
            });
          }
        }
      } catch (_) {}

      try {
        var ts = g.cm && typeof g.cm.timeScale === 'function' ? g.cm.timeScale() : null;
        if (ts && subscribedTimeScale !== ts) {
          subscribedTimeScale = ts;
          if (typeof ts.onScroll === 'function') {
            ts.onScroll().subscribe(null, scheduleOverlayRender);
          }
          if (typeof ts.barSpacingChanged === 'function') {
            ts.barSpacingChanged().subscribe(null, scheduleOverlayRender);
          }
          if (typeof ts.visibleBarsStrictRangeChanged === 'function') {
            ts.visibleBarsStrictRangeChanged().subscribe(null, scheduleOverlayRender);
          } else if (typeof ts.onVisibleRangeChanged === 'function') {
            ts.onVisibleRangeChanged().subscribe(null, scheduleOverlayRender);
          }
          if (typeof ts.rightOffsetChanged === 'function') {
            ts.rightOffsetChanged().subscribe(null, scheduleOverlayRender);
          }
        }
      } catch (_) {}

      try {
        var panes = g.model && typeof g.model.panes === 'function' ? g.model.panes() : [];
        var pane0 = panes && panes[0] ? panes[0] : null;
        if (pane0 && subscribedPane0 !== pane0) {
          subscribedPane0 = pane0;
          if (typeof pane0.onSizeChanged === 'function') {
            pane0.onSizeChanged().subscribe(null, scheduleOverlayRender);
          }
        }
        var ps = pane0 && typeof pane0.defaultPriceScale === 'function' ? pane0.defaultPriceScale() : null;
        if (ps && subscribedPriceScale !== ps) {
          subscribedPriceScale = ps;
          if (typeof ps.priceRangeChanged === 'function') {
            ps.priceRangeChanged().subscribe(null, scheduleOverlayRender);
          }
          if (typeof ps.modeChanged === 'function') {
            ps.modeChanged().subscribe(null, scheduleOverlayRender);
          }
          if (typeof ps.internalHeightChanged === 'function') {
            ps.internalHeightChanged().subscribe(null, scheduleOverlayRender);
          }
        }
      } catch (_) {}
    }

    function expectedIntervalSeconds(ivl) {
      var s = String(ivl || '').trim().toUpperCase();
      if (!s) return 0;
      if (/^\d+$/.test(s)) return Number(s) * 60;
      if (/^\d+S$/.test(s)) return Number(s.slice(0, -1));
      if (/^\d+H$/.test(s)) return Number(s.slice(0, -1)) * 3600;
      if (s === 'D' || s === '1D') return 86400;
      if (s === 'W' || s === '1W') return 604800;
      if (s === 'M' || s === '1M') return 2592000;
      return 0;
    }

    function measureBarStepSec(bars, firstIdx, lastIdx) {
      var minDiff = Infinity;
      var start = Math.max(firstIdx + 1, lastIdx - 12);
      for (var i = start; i <= lastIdx; i++) {
        var cur = bars.valueAt(i);
        var prev = bars.valueAt(i - 1);
        if (cur && prev && typeof cur[0] === 'number' && typeof prev[0] === 'number') {
          var d = cur[0] - prev[0];
          if (d > 0 && d < minDiff) minDiff = d;
        }
      }
      return isFinite(minDiff) ? minDiff : 0;
    }

    function isIntervalBarMismatch(ivl, barStepSec) {
      var expected = expectedIntervalSeconds(ivl);
      if (expected <= 0 || barStepSec <= 0) return false;
      // Reject stale bars from another timeframe (e.g. 15m=900s bars while interval already says 60=3600s)
      if (barStepSec < expected * 0.5) return true;
      if (expected <= 86400 && barStepSec > expected * 3.5) return true;
      return false;
    }

    function extractSeriesBarsPayload(g, forceFull) {
      if (!g || !g.ms || typeof g.ms.bars !== 'function') return null;
      var bars = g.ms.bars();
      if (!bars || typeof bars.size !== 'function' || bars.size() === 0) return null;
      var firstIdx = typeof bars.firstIndex === 'function' ? bars.firstIndex() : null;
      var lastIdx = typeof bars.lastIndex === 'function' ? bars.lastIndex() : null;
      if (typeof firstIdx !== 'number' || typeof lastIdx !== 'number' || lastIdx < firstIdx) {
        return null;
      }

      var sym = '';
      var ivl = '';
      try { sym = String(g.ms.symbol() || ''); } catch (_) {}
      try { ivl = String(g.ms.interval() || ''); } catch (_) {}

      var firstRow = bars.valueAt(firstIdx);
      var lastRow = bars.valueAt(lastIdx);
      if (!firstRow || !lastRow || typeof firstRow[0] !== 'number' || typeof lastRow[0] !== 'number') {
        return null;
      }
      var firstTime = firstRow[0];
      var lastTime = lastRow[0];
      var barStepSec = measureBarStepSec(bars, firstIdx, lastIdx);
      if (isIntervalBarMismatch(ivl, barStepSec)) {
        return null;
      }

      var prevTailRow =
        lastBarsMeta && typeof lastBarsMeta.lastIdx === 'number'
          ? bars.valueAt(lastBarsMeta.lastIdx)
          : null;
      var tailTimeMatches = Boolean(
        prevTailRow && lastBarsMeta && prevTailRow[0] === lastBarsMeta.lastTime
      );

      var canDelta =
        !forceFull &&
        lastBarsMeta &&
        lastBarsMeta.symbol === sym &&
        lastBarsMeta.interval === ivl &&
        lastBarsMeta.firstIdx === firstIdx &&
        lastBarsMeta.firstTime === firstTime &&
        lastBarsMeta.barStepSec === barStepSec &&
        lastIdx >= lastBarsMeta.lastIdx &&
        lastIdx - lastBarsMeta.lastIdx <= 2 &&
        bars.size() >= lastBarsMeta.count &&
        bars.size() - lastBarsMeta.count <= 2 &&
        tailTimeMatches;

      var startIdx = canDelta ? Math.max(firstIdx, lastBarsMeta.lastIdx - 1) : firstIdx;
      var tuples = [];
      for (var idx = startIdx; idx <= lastIdx; idx++) {
        var row = bars.valueAt(idx);
        if (!row || row.length < 5) continue;
        var t = row[0];
        var o = row[1];
        var h = row[2];
        var l = row[3];
        var c = row[4];
        var v = row.length > 5 && typeof row[5] === 'number' && isFinite(row[5]) ? row[5] : 0;
        if (
          typeof t === 'number' && isFinite(t) &&
          typeof o === 'number' && isFinite(o) &&
          typeof h === 'number' && isFinite(h) &&
          typeof l === 'number' && isFinite(l) &&
          typeof c === 'number' && isFinite(c)
        ) {
          tuples.push([idx, t, o, h, l, c, v]);
        }
      }

      lastBarsMeta = {
        symbol: sym,
        interval: ivl,
        firstIdx: firstIdx,
        lastIdx: lastIdx,
        firstTime: firstTime,
        lastTime: lastTime,
        barStepSec: barStepSec,
        count: bars.size()
      };

      return {
        mode: canDelta ? 'delta' : 'full',
        symbol: sym,
        interval: ivl,
        firstIdx: firstIdx,
        lastIdx: lastIdx,
        firstTime: firstTime,
        lastTime: lastTime,
        totalBars: bars.size(),
        bars: tuples
      };
    }

    function pushBarsSyncNow(forceFull) {
      var g = getGraph();
      if (!g) return;
      attachIndicatorDataAndViewportListeners(g);
      try {
        var payload = extractSeriesBarsPayload(g, Boolean(forceFull));
        if (payload && payload.bars.length > 0) {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-bars-sync',
              mode: payload.mode,
              symbol: payload.symbol,
              interval: payload.interval,
              firstIdx: payload.firstIdx,
              lastIdx: payload.lastIdx,
              totalBars: payload.totalBars,
              bars: payload.bars
            },
            '*'
          );
        }
      } catch (_) {}
    }

    function scheduleBarsSync(delayMs, forceFull) {
      if (forceFull) {
        if (barsSyncTimer !== null) {
          window.clearTimeout(barsSyncTimer);
          barsSyncTimer = null;
        }
        barsSyncTimer = window.setTimeout(function () {
          barsSyncTimer = null;
          pushBarsSyncNow(true);
        }, typeof delayMs === 'number' ? delayMs : 60);
        return;
      }
      if (barsSyncTimer !== null) return;
      barsSyncTimer = window.setTimeout(function () {
        barsSyncTimer = null;
        pushBarsSyncNow(false);
      }, typeof delayMs === 'number' ? delayMs : 75);
    }

    function requestBarsWarmup(g, minBars) {
      if (!g || !g.ms || typeof g.ms.bars !== 'function') return false;
      var target = typeof minBars === 'number' && isFinite(minBars) ? Math.min(2000, Math.max(0, Math.round(minBars))) : 0;
      if (target <= 0) return false;
      var bars = g.ms.bars();
      var currentCount = bars && typeof bars.size === 'function' ? bars.size() : 0;
      if (currentCount <= 0 || currentCount >= target) return false;
      if (typeof g.ms.requestMoreData !== 'function') return false;
      try {
        if (typeof g.ms.requestMoreDataAvailable === 'function' && !g.ms.requestMoreDataAvailable()) {
          return false;
        }
      } catch (_) {}

      var key = String(g.ms.symbol() || '') + '|' + String(g.ms.interval() || '');
      var attempts = warmupAttemptsByKey[key] || 0;
      if (attempts >= 3) return false;
      warmupAttemptsByKey[key] = attempts + 1;

      var needed = Math.max(300, Math.min(1000, target - currentCount + 150));
      try {
        g.ms.requestMoreData(needed);
        return true;
      } catch (_) {
        return false;
      }
    }

    function ensureOverlayCanvas(g) {
      if (!g || !g.cw || typeof g.cw.paneWidgets !== 'function') return null;
      var pws = g.cw.paneWidgets();
      var pw0 = pws && pws[0] ? pws[0] : null;
      if (!pw0) return null;

      var mainCanvas =
        (pw0._canvasBinding && (pw0._canvasBinding.canvasElement || pw0._canvasBinding.canvas)) ||
        (typeof pw0.canvas === 'function' ? pw0.canvas() : null) ||
        null;
      var topCanvas =
        (pw0._topCanvasBinding && (pw0._topCanvasBinding.canvasElement || pw0._topCanvasBinding.canvas)) ||
        (typeof pw0.topCanvas === 'function' ? pw0.topCanvas() : null) ||
        null;
      var parent =
        (topCanvas && topCanvas.parentElement) ||
        (mainCanvas && mainCanvas.parentElement) ||
        pw0._div ||
        null;
      if (!parent) return null;

      if ((!mainCanvas || !topCanvas) && parent.querySelectorAll) {
        var tvCanvases = [];
        var allC = parent.querySelectorAll('canvas');
        for (var ci = 0; ci < allC.length; ci++) {
          if (!allC[ci].hasAttribute('data-deplyze-indicators-canvas')) {
            tvCanvases.push(allC[ci]);
          }
        }
        if (!mainCanvas && tvCanvases.length >= 1) mainCanvas = tvCanvases[0];
        if (!topCanvas && tvCanvases.length >= 2) topCanvas = tvCanvases[tvCanvases.length - 1];
      }

      if (!overlayCanvas) {
        overlayCanvas = document.createElement('canvas');
        overlayCanvas.setAttribute('data-deplyze-indicators-canvas', '1');
        overlayCanvas.style.position = 'absolute';
        overlayCanvas.style.top = '0';
        overlayCanvas.style.left = '0';
        overlayCanvas.style.width = '100%';
        overlayCanvas.style.height = '100%';
        overlayCanvas.style.pointerEvents = 'none';
        overlayCanvas.style.background = 'transparent';
      }

      var belowTop = false;
      if (topCanvas && topCanvas.parentElement === parent) {
        if (overlayCanvas.parentElement !== parent || overlayCanvas.nextSibling !== topCanvas) {
          parent.insertBefore(overlayCanvas, topCanvas);
        }
        belowTop = overlayCanvas.nextSibling === topCanvas;
      } else if (overlayCanvas.parentElement !== parent) {
        parent.appendChild(overlayCanvas);
      }

      var cssW = (mainCanvas && mainCanvas.clientWidth) || parent.clientWidth || 0;
      var cssH = (mainCanvas && mainCanvas.clientHeight) || parent.clientHeight || 0;
      return { canvas: overlayCanvas, cssW: cssW, cssH: cssH, belowTop: belowTop };
    }

    function labelFontForSize(sizeToken) {
      var px = sizeToken === 'tiny' ? 10 : sizeToken === 'normal' ? 13 : 11.5;
      return '600 ' + px + 'px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
    }

    function applyLineDash(ctx, style) {
      if (style === 'dashed') {
        ctx.setLineDash([4, 4]);
      } else if (style === 'dotted') {
        ctx.setLineDash([1.5, 2.5]);
      } else {
        ctx.setLineDash([]);
      }
    }

    function renderOverlayCanvasNow() {
      overlayRafId = null;
      var g = getGraph();
      if (!g) return;
      attachIndicatorDataAndViewportListeners(g);

      var target = ensureOverlayCanvas(g);
      if (!target || target.cssW < 10 || target.cssH < 10) return;

      var canvas = target.canvas;
      var cssW = target.cssW;
      var cssH = target.cssH;
      var dpr = Math.min(window.devicePixelRatio || 1, 3);
      var backingW = Math.max(1, Math.round(cssW * dpr));
      var backingH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
      }

      var ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      var stats = {
        layers: 0,
        boxes: 0,
        profileBars: 0,
        bandFills: 0,
        lines: 0,
        plots: 0,
        labels: 0,
        markers: 0,
        candleColors: 0,
        canvasWidth: cssW,
        canvasHeight: cssH,
        belowTopCanvas: target.belowTop
      };

      if (!Array.isArray(indicatorLayers) || indicatorLayers.length === 0) {
        overlayLastPaintStats = stats;
        return;
      }

      // Guard: refuse to paint layers computed for a different symbol/timeframe than currently active
      var curSym = '';
      var curIvl = '';
      try { curSym = String(g.ms.symbol() || ''); } catch (_) {}
      try { curIvl = String(g.ms.interval() || ''); } catch (_) {}
      if (
        (overlayLayersMeta.symbol && curSym && overlayLayersMeta.symbol !== curSym) ||
        (overlayLayersMeta.interval && curIvl && overlayLayersMeta.interval !== curIvl)
      ) {
        overlayLastPaintStats = stats;
        return;
      }

      var ts = g.cm && typeof g.cm.timeScale === 'function' ? g.cm.timeScale() : null;
      var panes = g.model && typeof g.model.panes === 'function' ? g.model.panes() : [];
      var pane0 = panes && panes[0] ? panes[0] : null;
      var ps = pane0 && typeof pane0.defaultPriceScale === 'function' ? pane0.defaultPriceScale() : null;
      if (!ts || !ps || typeof ts.indexToCoordinate !== 'function' || typeof ps.priceToCoordinate !== 'function') {
        overlayLastPaintStats = stats;
        return;
      }

      var firstVal = null;
      try {
        firstVal = typeof g.ms.firstValue === 'function' ? g.ms.firstValue() : null;
      } catch (_) {}
      var bars = typeof g.ms.bars === 'function' ? g.ms.bars() : null;
      var lastIdx = bars && typeof bars.lastIndex === 'function' ? bars.lastIndex() : null;
      var lastIdxCoord = typeof lastIdx === 'number' ? ts.indexToCoordinate(lastIdx) : null;
      var barSpacing = typeof ts.barSpacing === 'function' ? ts.barSpacing() : 6;
      var hasTpi = typeof ts.timePointToIndex === 'function';

      function xOf(barIndex, barTime) {
        if (hasTpi && typeof barTime === 'number' && isFinite(barTime) && barTime > 0) {
          try {
            var resolvedIdx = ts.timePointToIndex(barTime);
            if (typeof resolvedIdx === 'number' && isFinite(resolvedIdx)) {
              var rx = ts.indexToCoordinate(resolvedIdx);
              if (typeof rx === 'number' && isFinite(rx)) return rx;
            }
          } catch (_) {}
        }
        if (typeof barIndex !== 'number' || !isFinite(barIndex)) return NaN;
        var x = ts.indexToCoordinate(barIndex);
        if (typeof x === 'number' && isFinite(x)) return x;
        if (typeof lastIdx === 'number' && typeof lastIdxCoord === 'number' && isFinite(lastIdxCoord)) {
          return lastIdxCoord + (barIndex - lastIdx) * barSpacing;
        }
        return NaN;
      }

      function yOf(price) {
        if (typeof price !== 'number' || !isFinite(price)) return NaN;
        var y = ps.priceToCoordinate(price, firstVal);
        return typeof y === 'number' && isFinite(y) ? y : NaN;
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, cssW, cssH);
      ctx.clip();

      for (var li = 0; li < indicatorLayers.length; li++) {
        var layer = indicatorLayers[li];
        if (!layer || layer.visible === false || !layer.primitives) continue;
        var prim = layer.primitives;
        stats.layers += 1;

        // 1. Optional trend-colored candle overlay (when Color Candles is enabled)
        if (Array.isArray(prim.candleColors) && prim.candleColors.length > 0) {
          var bodyW = Math.max(1, Math.floor(barSpacing * 0.72));
          if (bodyW > 2 && bodyW % 2 === 0) bodyW -= 1;
          var halfW = Math.floor(bodyW / 2);
          for (var ci = 0; ci < prim.candleColors.length; ci++) {
            var cc = prim.candleColors[ci];
            var cx = xOf(cc.xIndex, cc.xTime);
            if (!isFinite(cx) || cx < -bodyW - 4 || cx > cssW + bodyW + 4) continue;
            var yh = yOf(cc.high);
            var yl = yOf(cc.low);
            var yo = yOf(cc.open);
            var yc = yOf(cc.close);
            if (!isFinite(yh) || !isFinite(yl) || !isFinite(yo) || !isFinite(yc)) continue;
            var rx = Math.round(cx);
            ctx.strokeStyle = cc.color;
            ctx.fillStyle = cc.color;
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(rx + 0.5, Math.round(yh));
            ctx.lineTo(rx + 0.5, Math.round(yl));
            ctx.stroke();
            var bTop = Math.min(yo, yc);
            var bH = Math.max(1, Math.abs(yc - yo));
            ctx.fillRect(rx - halfW, Math.round(bTop), bodyW, Math.round(bH));
            stats.candleColors += 1;
          }
        }

        // 2. Boxes (Order Blocks, Premium/Discount/Equilibrium zones)
        if (Array.isArray(prim.boxes)) {
          for (var bi = 0; bi < prim.boxes.length; bi++) {
            var b = prim.boxes[bi];
            var bx1 = xOf(b.leftIndex, b.leftTime);
            var bx2 = b.extendRight ? cssW : xOf(b.rightIndex, b.rightTime);
            var byTop = yOf(b.topPrice);
            var byBot = yOf(b.bottomPrice);
            if (!isFinite(bx1) || !isFinite(bx2) || !isFinite(byTop) || !isFinite(byBot)) continue;
            var left = Math.min(bx1, bx2);
            var right = Math.max(bx1, bx2);
            if (right < 0 || left > cssW) continue;
            var top = Math.min(byTop, byBot);
            var bot = Math.max(byTop, byBot);
            if (bot < 0 || top > cssH) continue;
            var cLeft = Math.max(-2, left);
            var cRight = Math.min(cssW + 2, right);
            var cTop = Math.max(-2, top);
            var cBot = Math.min(cssH + 2, bot);
            var w = Math.max(1, cRight - cLeft);
            var h = Math.max(1, cBot - cTop);

            if (b.fillColor) {
              ctx.fillStyle = b.fillColor;
              ctx.fillRect(cLeft, cTop, w, h);
            }
            if (b.borderColor) {
              ctx.strokeStyle = b.borderColor;
              ctx.lineWidth = typeof b.borderWidth === 'number' && b.borderWidth > 0 ? b.borderWidth : 1;
              ctx.setLineDash([]);
              ctx.strokeRect(Math.round(cLeft) + 0.5, Math.round(cTop) + 0.5, Math.max(1, Math.round(w) - 1), Math.max(1, Math.round(h) - 1));
            }
            stats.boxes += 1;
          }
        }

        // 2b. Floating-point Volume Profile / Horizontal Histogram Bars (strictly below lines & badges)
        if (Array.isArray(prim.profileBars) && prim.profileBars.length > 0) {
          for (var pbi = 0; pbi < prim.profileBars.length; pbi++) {
            var pb = prim.profileBars[pbi];
            if (!pb || !Array.isArray(pb.segments) || pb.segments.length === 0) continue;
            var pyTop = yOf(pb.topPrice);
            var pyBot = yOf(pb.bottomPrice);
            if (!isFinite(pyTop) || !isFinite(pyBot)) continue;
            var rawTop = Math.min(pyTop, pyBot);
            var rawBot = Math.max(pyTop, pyBot);
            if (rawBot < 0 || rawTop > cssH) continue;

            var rawH = rawBot - rawTop;
            var gap = rawH >= 4 ? Math.max(1, Math.min(2, rawH * 0.1)) : 0;
            var drawTop = rawTop + gap * 0.5;
            var drawH = Math.max(1, rawH - gap);

            var maxPct = typeof pb.maxWidthPct === 'number' && isFinite(pb.maxWidthPct) ? pb.maxWidthPct : 20;
            if (pb.align === 'leftAnchor') {
              var anchorX = xOf(pb.anchorIndex, pb.anchorTime);
              if (!isFinite(anchorX)) continue;
              var maxBarsW =
                typeof pb.maxWidthBars === 'number' && isFinite(pb.maxWidthBars) && pb.maxWidthBars > 0
                  ? pb.maxWidthBars * barSpacing
                  : cssW * (maxPct / 100);
              var maxLeftPx = Math.max(4, Math.min(cssW * 0.85, maxBarsW));
              var cursorX = anchorX;
              for (var sgi = 0; sgi < pb.segments.length; sgi++) {
                var segL = pb.segments[sgi];
                if (!segL || !(segL.ratio > 0)) continue;
                var segW = Math.max(1, segL.ratio * maxLeftPx);
                var segLeft = Math.max(-2, cursorX);
                var segRight = Math.min(cssW + 2, cursorX + segW);
                if (segRight > segLeft) {
                  ctx.fillStyle = segL.color;
                  ctx.fillRect(segLeft, drawTop, segRight - segLeft, drawH);
                }
                cursorX += segW;
              }
            } else {
              // Right-edge VPVR spine pinned cleanly against the plot right edge (growing leftward)
              var extraMarginBars =
                typeof pb.rightMarginBars === 'number' && isFinite(pb.rightMarginBars) && pb.rightMarginBars > 4
                  ? pb.rightMarginBars - 4
                  : 0;
              var marginPx = Math.min(cssW * 0.25, extraMarginBars * Math.max(2, barSpacing * 0.5));
              var spineX = cssW - marginPx;
              var maxRightPx = Math.max(16, Math.min(spineX - 4, cssW * (maxPct / 100)));
              var cursorR = spineX;
              for (var sgr = 0; sgr < pb.segments.length; sgr++) {
                var segR = pb.segments[sgr];
                if (!segR || !(segR.ratio > 0)) continue;
                var segRW = Math.max(1, segR.ratio * maxRightPx);
                var segRRight = Math.min(cssW + 2, cursorR);
                var segRLeft = Math.max(-2, cursorR - segRW);
                if (segRRight > segRLeft) {
                  ctx.fillStyle = segR.color;
                  ctx.fillRect(segRLeft, drawTop, segRRight - segRLeft, drawH);
                }
                cursorR -= segRW;
              }
            }
            stats.profileBars += 1;
          }
        }

        // 2c. Band Fill Polygons (VWAP ±1σ fair value zone, channels, clouds — strictly below curves/lines)
        if (Array.isArray(prim.bandFills) && prim.bandFills.length > 0) {
          for (var bfi = 0; bfi < prim.bandFills.length; bfi++) {
            var bf = prim.bandFills[bfi];
            if (!bf || !bf.fillColor || !Array.isArray(bf.points) || bf.points.length < 2) continue;
            var run = [];
            var flushBandRun = function () {
              if (run.length < 2) {
                run.length = 0;
                return;
              }
              var minX = Infinity;
              var maxX = -Infinity;
              var minY = Infinity;
              var maxY = -Infinity;
              for (var ri = 0; ri < run.length; ri++) {
                var rp = run[ri];
                if (rp.x < minX) minX = rp.x;
                if (rp.x > maxX) maxX = rp.x;
                if (rp.yu < minY) minY = rp.yu;
                if (rp.yl < minY) minY = rp.yl;
                if (rp.yu > maxY) maxY = rp.yu;
                if (rp.yl > maxY) maxY = rp.yl;
              }
              if (maxX >= -4 && minX <= cssW + 4 && maxY >= -4 && minY <= cssH + 4) {
                ctx.fillStyle = bf.fillColor;
                ctx.beginPath();
                ctx.moveTo(run[0].x, run[0].yu);
                for (var u = 1; u < run.length; u++) {
                  ctx.lineTo(run[u].x, run[u].yu);
                }
                for (var d = run.length - 1; d >= 0; d--) {
                  ctx.lineTo(run[d].x, run[d].yl);
                }
                ctx.closePath();
                ctx.fill();
                stats.bandFills += 1;
              }
              run.length = 0;
            };

            for (var bfpi = 0; bfpi < bf.points.length; bfpi++) {
              var bfp = bf.points[bfpi];
              if (!bfp) {
                flushBandRun();
                continue;
              }
              var bfx = xOf(bfp.xIndex, bfp.xTime);
              var bfyu = yOf(bfp.upperPrice);
              var bfyl = yOf(bfp.lowerPrice);
              if (!isFinite(bfx) || !isFinite(bfyu) || !isFinite(bfyl)) {
                flushBandRun();
                continue;
              }
              run.push({ x: bfx, yu: bfyu, yl: bfyl });
            }
            flushBandRun();
          }
        }

        // 3. Continuous / Segmented / Stepped Polylines (VWAP, bands, Donchian, trailing stops)
        if (Array.isArray(prim.plots)) {
          for (var pi = 0; pi < prim.plots.length; pi++) {
            var pl = prim.plots[pi];
            if (!pl || !Array.isArray(pl.points) || pl.points.length < 2) continue;
            var isStepped = pl.stepped === true;
            ctx.lineJoin = isStepped ? 'miter' : 'round';
            ctx.lineCap = isStepped ? 'butt' : 'round';
            ctx.strokeStyle = pl.color || '#FAFAFA';
            ctx.lineWidth = typeof pl.width === 'number' ? pl.width : 1.5;
            applyLineDash(ctx, pl.style || 'solid');
            ctx.beginPath();
            var started = false;
            var segPoints = 0;
            var drewAny = false;
            var prevPy = NaN;
            for (var pti = 0; pti < pl.points.length; pti++) {
              var pt = pl.points[pti];
              if (!pt || pt.price === null || typeof pt.price !== 'number') {
                started = false;
                segPoints = 0;
                prevPy = NaN;
                continue;
              }
              var px = xOf(pt.xIndex, pt.xTime);
              var py = yOf(pt.price);
              if (!isFinite(px) || !isFinite(py)) {
                started = false;
                segPoints = 0;
                prevPy = NaN;
                continue;
              }
              if (!started) {
                ctx.moveTo(px, py);
                started = true;
                segPoints = 1;
                prevPy = py;
              } else {
                if (isStepped && isFinite(prevPy)) {
                  ctx.lineTo(px, prevPy);
                }
                ctx.lineTo(px, py);
                segPoints += 1;
                prevPy = py;
                if (segPoints >= 2) drewAny = true;
              }
            }
            if (drewAny) {
              ctx.stroke();
              stats.plots += 1;
            }
          }
        }

        // 4. Lines (BOS/CHoCH, Strong/Weak High/Low)
        if (Array.isArray(prim.lines)) {
          for (var lni = 0; lni < prim.lines.length; lni++) {
            var ln = prim.lines[lni];
            var lx1 = xOf(ln.x1Index, ln.x1Time);
            var lx2 = ln.extendRight ? cssW : xOf(ln.x2Index, ln.x2Time);
            var ly1 = yOf(ln.y1Price);
            var ly2 = yOf(ln.y2Price);
            if (!isFinite(lx1) || !isFinite(lx2) || !isFinite(ly1) || !isFinite(ly2)) continue;
            if (Math.max(lx1, lx2) < -4 || Math.min(lx1, lx2) > cssW + 4) continue;
            if (Math.max(ly1, ly2) < -4 || Math.min(ly1, ly2) > cssH + 4) continue;

            ctx.strokeStyle = ln.color || '#FAFAFA';
            ctx.lineWidth = typeof ln.width === 'number' ? ln.width : 1;
            applyLineDash(ctx, ln.style || 'solid');
            ctx.beginPath();
            if (Math.abs(ly1 - ly2) < 0.25) {
              var crispY = Math.round(ly1) + 0.5;
              ctx.moveTo(Math.max(-4, lx1), crispY);
              ctx.lineTo(Math.min(cssW + 4, lx2), crispY);
            } else {
              ctx.moveTo(lx1, ly1);
              ctx.lineTo(lx2, ly2);
            }
            ctx.stroke();
            stats.lines += 1;
          }
        }

        // 5. Markers
        if (Array.isArray(prim.markers)) {
          ctx.setLineDash([]);
          for (var mi = 0; mi < prim.markers.length; mi++) {
            var mk = prim.markers[mi];
            var mx = xOf(mk.xIndex, mk.xTime);
            var baseMy = yOf(mk.yPrice);
            var my = baseMy + (typeof mk.offsetPx === 'number' && isFinite(mk.offsetPx) ? mk.offsetPx : 0);
            if (!isFinite(mx) || !isFinite(my) || mx < -10 || mx > cssW + 10 || my < -10 || my > cssH + 10) continue;
            var r = typeof mk.size === 'number' ? mk.size : 3.5;
            ctx.fillStyle = mk.color || '#FAFAFA';
            ctx.beginPath();
            if (mk.shape === 'triangleUp') {
              ctx.moveTo(mx, my - r);
              ctx.lineTo(mx - r, my + r);
              ctx.lineTo(mx + r, my + r);
              ctx.closePath();
            } else if (mk.shape === 'triangleDown') {
              ctx.moveTo(mx, my + r);
              ctx.lineTo(mx - r, my - r);
              ctx.lineTo(mx + r, my - r);
              ctx.closePath();
            } else if (mk.shape === 'diamond') {
              ctx.moveTo(mx, my - r);
              ctx.lineTo(mx + r, my);
              ctx.lineTo(mx, my + r);
              ctx.lineTo(mx - r, my);
              ctx.closePath();
            } else {
              ctx.arc(mx, my, r, 0, Math.PI * 2);
            }
            ctx.fill();
            stats.markers += 1;
          }
        }

        // 6. Labels (BOS, CHoCH, Strong/Weak High/Low, HH/LH/LL/HL, Premium/Discount/Equilibrium, nVWAP, Auto AVWAP)
        if (Array.isArray(prim.labels)) {
          ctx.setLineDash([]);
          // Pre-resolve vertical collision offsets (~12px) for grouped right-side labels (e.g. Auto AVWAP H/L/V)
          var resolvedLabelY = {};
          var overlapGroups = {};
          for (var gbi = 0; gbi < prim.labels.length; gbi++) {
            var glb = prim.labels[gbi];
            if (!glb || !glb.text || !glb.avoidOverlapGroup) continue;
            var gty = yOf(glb.yPrice);
            if (!isFinite(gty) || gty < -20 || gty > cssH + 20) continue;
            var gKey = String(glb.avoidOverlapGroup);
            if (!overlapGroups[gKey]) overlapGroups[gKey] = [];
            overlapGroups[gKey].push({ idx: gbi, y: gty });
          }
          for (var ogk in overlapGroups) {
            if (!Object.prototype.hasOwnProperty.call(overlapGroups, ogk)) continue;
            var grp = overlapGroups[ogk];
            if (grp.length < 2) continue;
            grp.sort(function (a, b) {
              return a.y - b.y;
            });
            var minGap = 12;
            var topBound = 10;
            var botBound = Math.max(topBound, cssH - 10);
            grp[0].y = Math.max(topBound, Math.min(botBound, grp[0].y));
            for (var gi = 1; gi < grp.length; gi++) {
              if (grp[gi].y < grp[gi - 1].y + minGap) {
                grp[gi].y = grp[gi - 1].y + minGap;
              }
            }
            if (grp[grp.length - 1].y > botBound) {
              grp[grp.length - 1].y = botBound;
              for (var gj = grp.length - 2; gj >= 0; gj--) {
                if (grp[gj].y > grp[gj + 1].y - minGap) {
                  grp[gj].y = Math.max(topBound, grp[gj + 1].y - minGap);
                }
              }
            }
            for (var gk = 0; gk < grp.length; gk++) {
              resolvedLabelY[grp[gk].idx] = grp[gk].y;
            }
          }

          for (var lbi = 0; lbi < prim.labels.length; lbi++) {
            var lb = prim.labels[lbi];
            if (!lb || !lb.text) continue;
            var tx = xOf(lb.xIndex, lb.xTime);
            var ty = typeof resolvedLabelY[lbi] === 'number' ? resolvedLabelY[lbi] : yOf(lb.yPrice);
            if (!isFinite(tx) || !isFinite(ty)) continue;
            if (ty < -20 || ty > cssH + 20) continue;

            ctx.font = labelFontForSize(lb.size);
            var metrics = ctx.measureText(lb.text);
            var textW = metrics.width;

            var anchor = lb.anchor || 'above';
            var drawX = tx;
            var drawY = ty;
            if (anchor === 'above') {
              ctx.textAlign = 'center';
              ctx.textBaseline = 'bottom';
              drawY = ty - 3;
              // Keep right-extended labels (like Strong/Weak High) inside visible right edge
              if (tx > cssW - textW * 0.5 - 6 && tx <= cssW + 240) {
                ctx.textAlign = 'right';
                drawX = cssW - 6;
              }
            } else if (anchor === 'below') {
              ctx.textAlign = 'center';
              ctx.textBaseline = 'top';
              drawY = ty + 3;
              if (tx > cssW - textW * 0.5 - 6 && tx <= cssW + 240) {
                ctx.textAlign = 'right';
                drawX = cssW - 6;
              }
            } else if (anchor === 'right') {
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              drawX = tx + 5;
              if (drawX + textW > cssW - 6 && (lb.clampRight === true || tx <= cssW + 240)) {
                ctx.textAlign = 'right';
                drawX = cssW - 6;
              }
            } else if (anchor === 'left') {
              ctx.textAlign = 'right';
              ctx.textBaseline = 'middle';
              drawX = tx - 5;
            } else if (anchor === 'rightEdge') {
              // Right-aligned cleanly inside plot right edge (e.g. active nVWAP / nW-VWAP labels)
              // Skip if the level's origin candle is still in the future relative to the visible viewport
              if (tx > cssW - 4) continue;
              ctx.textAlign = 'right';
              ctx.textBaseline = 'bottom';
              drawX = cssW - 6;
              drawY = ty - 2;
            } else {
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
            }

            if (lb.bgColor) {
              var padX = 6;
              var boxH = lb.size === 'tiny' ? 16 : lb.size === 'normal' ? 21 : 18;
              var boxW = textW + padX * 2;
              var boxX =
                ctx.textAlign === 'center'
                  ? drawX - boxW / 2
                  : ctx.textAlign === 'right'
                    ? drawX - boxW
                    : drawX - padX;
              var boxY =
                ctx.textBaseline === 'bottom'
                  ? drawY - boxH
                  : ctx.textBaseline === 'top'
                    ? drawY
                    : drawY - boxH / 2;

              // Clamp pill badge cleanly inside visible plot bounds so POC badges never clip off-screen
              if (boxX + boxW > cssW - 6) boxX = cssW - boxW - 6;
              if (boxX < 6) boxX = 6;
              if (boxY + boxH > cssH - 6) boxY = cssH - boxH - 6;
              if (boxY < 6) boxY = 6;

              var rBadge = 3.5;
              ctx.fillStyle = lb.bgColor;
              ctx.beginPath();
              ctx.moveTo(boxX + rBadge, boxY);
              ctx.lineTo(boxX + boxW - rBadge, boxY);
              ctx.quadraticCurveTo(boxX + boxW, boxY, boxX + boxW, boxY + rBadge);
              ctx.lineTo(boxX + boxW, boxY + boxH - rBadge);
              ctx.quadraticCurveTo(boxX + boxW, boxY + boxH, boxX + boxW - rBadge, boxY + boxH);
              ctx.lineTo(boxX + rBadge, boxY + boxH);
              ctx.quadraticCurveTo(boxX, boxY + boxH, boxX, boxY + boxH - rBadge);
              ctx.lineTo(boxX, boxY + rBadge);
              ctx.quadraticCurveTo(boxX, boxY, boxX + rBadge, boxY);
              ctx.closePath();
              ctx.fill();

              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = lb.color || '#0A0A0A';
              ctx.fillText(lb.text, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
              stats.labels += 1;
              continue;
            }

            if (drawX + textW < -20 || drawX - textW > cssW + 20) continue;

            ctx.fillStyle = lb.color || '#FAFAFA';
            ctx.fillText(lb.text, drawX, drawY);
            stats.labels += 1;
          }
        }
      }

      ctx.restore();
      overlayLastPaintStats = stats;
    }

    function scheduleOverlayRender() {
      if (overlayRafId !== null) return;
      overlayRafId = window.requestAnimationFrame(renderOverlayCanvasNow);
    }

    window.addEventListener('resize', scheduleOverlayRender);

    function stripSeriesStyle(overrides) {
      if (!overrides || typeof overrides !== 'object') return null;
      var out = {};
      var hasKeys = false;
      for (var k in overrides) {
        if (!Object.prototype.hasOwnProperty.call(overrides, k)) continue;
        if (k === 'mainSeriesProperties.style') continue;
        out[k] = overrides[k];
        hasKeys = true;
      }
      return hasKeys ? out : null;
    }

    function countSources(chartState) {
      var drawingsCount = 0;
      var studiesCount = 0;
      var panes = (chartState && Array.isArray(chartState.panes)) ? chartState.panes : [];
      for (var i = 0; i < panes.length; i++) {
        var sources = (panes[i] && Array.isArray(panes[i].sources)) ? panes[i].sources : [];
        for (var j = 0; j < sources.length; j++) {
          var s = sources[j];
          if (!s || typeof s.type !== 'string') continue;
          if (s.type.indexOf('LineTool') === 0) {
            drawingsCount += 1;
          } else if (s.type === 'Study') {
            studiesCount += 1;
          }
        }
      }
      return { drawingsCount: drawingsCount, studiesCount: studiesCount };
    }

    var TOOL_LABELS = {
      LineToolTrendLine: 'Trendline',
      LineToolRay: 'Ray',
      LineToolInfoLine: 'Info Line',
      LineToolExtended: 'Extended Line',
      LineToolTrendAngle: 'Trend Angle',
      LineToolHorzLine: 'Horizontal Line',
      LineToolHorzRay: 'Horizontal Ray',
      LineToolVertLine: 'Vertical Line',
      LineToolCrossLine: 'Cross Line',
      LineToolParallelChannel: 'Parallel Channel',
      LineToolFlatBottom: 'Flat Top/Bottom',
      LineToolDisjointAngle: 'Disjoint Channel',
      LineToolRegressionTrend: 'Regression Trend',
      LineToolRectangle: 'Rectangle',
      LineToolRotatedRectangle: 'Rotated Rectangle',
      LineToolPath: 'Path',
      LineToolCircle: 'Circle',
      LineToolEllipse: 'Ellipse',
      LineToolPolyline: 'Polyline',
      LineToolTriangle: 'Triangle',
      LineToolArc: 'Arc',
      LineToolBrush: 'Brush',
      LineToolHighlighter: 'Highlighter',
      LineToolArrow: 'Arrow',
      LineToolArrowMarkLeft: 'Arrow Mark Left',
      LineToolArrowMarkRight: 'Arrow Mark Right',
      LineToolArrowMarkUp: 'Arrow Mark Up',
      LineToolArrowMarkDown: 'Arrow Mark Down',
      LineToolText: 'Text',
      LineToolTextAbsolute: 'Anchored Text',
      LineToolNote: 'Note',
      LineToolNoteAbsolute: 'Anchored Note',
      LineToolCallout: 'Callout',
      LineToolComment: 'Comment',
      LineToolPriceLabel: 'Price Label',
      LineToolFlagMark: 'Flag Mark',
      LineToolFibRetracement: 'Fib Retracement',
      LineToolTrendBasedFibExtension: 'Fib Extension',
      LineToolFibChannel: 'Fib Channel',
      LineToolFibTimeZone: 'Fib Time Zone',
      LineToolRiskRewardLong: 'Long Position',
      LineToolRiskRewardShort: 'Short Position',
      LineToolPriceRange: 'Price Range',
      LineToolDateRange: 'Date Range',
      LineToolDateAndPriceRange: 'Date & Price Range',
      LineToolBarsPattern: 'Bars Pattern',
      LineToolGhostFeed: 'Ghost Feed',
      LineToolPrediction: 'Forecast',
      LineToolHeadAndShoulders: 'Head & Shoulders',
      LineToolElliottImpulse: 'Elliott Impulse',
      LineToolElliottCorrection: 'Elliott Correction',
      LineTool5PointsPattern: 'XABCD Pattern',
      LineToolCypherPattern: 'Cypher Pattern',
      LineToolABCD: 'ABCD Pattern'
    };

    function friendlyToolName(typeName) {
      if (!typeName || typeof typeName !== 'string') return 'Drawing';
      if (TOOL_LABELS[typeName]) return TOOL_LABELS[typeName];
      var stripped = typeName.replace(/^LineTool/, '');
      return stripped.replace(/([a-z])([A-Z])/g, '$1 $2').trim() || 'Drawing';
    }

    function normalizeSymKey(sym) {
      var s = String(sym || '').trim().toUpperCase();
      var idx = s.indexOf(':');
      return idx >= 0 ? s.slice(idx + 1) : s;
    }

    function formatStudyDisplayName(src, state) {
      try {
        if (typeof src.title === 'function') {
          var t = src.title(0, false, false);
          if (typeof t === 'string' && t.trim()) return t.trim();
        }
      } catch (_) {}
      var desc = (state && state.metaInfo && (state.metaInfo.shortDescription || state.metaInfo.description)) || 'Indicator';
      var inputs = state && state.state && state.state.inputs ? state.state.inputs : null;
      if (inputs && typeof inputs === 'object') {
        var vals = [];
        for (var k in inputs) {
          if (!Object.prototype.hasOwnProperty.call(inputs, k)) continue;
          var v = inputs[k];
          if (typeof v === 'number' || (typeof v === 'string' && v.length <= 12)) {
            vals.push(String(v));
            if (vals.length >= 3) break;
          }
        }
        if (vals.length > 0) return desc + ' (' + vals.join(', ') + ')';
      }
      return desc;
    }

    function extractObjectTree(g) {
      if (!g) return null;
      var panes = g.model.panes();
      var items = [];
      var canonicalDrawings = [];
      var canonicalIndicators = [];

      for (var pi = 0; pi < panes.length; pi++) {
        var pane = panes[pi];
        var sources = pane.dataSources ? pane.dataSources() : [];
        for (var si = 0; si < sources.length; si++) {
          var src = sources[si];
          var state = null;
          try {
            state = src.state ? src.state(false) : null;
          } catch (_) {}
          if (!state || !state.type || state.type === 'MainSeries') continue;

          var props = null;
          try {
            props = src.properties && src.properties().childs ? src.properties().childs() : null;
          } catch (_) {}

          if (state.type.indexOf('LineTool') === 0) {
            var actualSym = true;
            try {
              if (typeof src.isActualSymbol === 'function') {
                actualSym = Boolean(src.isActualSymbol());
              }
            } catch (_) {}
            if (!actualSym) continue;

            var vis = props && props.visible && typeof props.visible.value === 'function'
              ? Boolean(props.visible.value())
              : (state.state ? state.state.visible !== false : true);
            var locked = props && props.frozen && typeof props.frozen.value === 'function'
              ? Boolean(props.frozen.value())
              : Boolean(state.state && state.state.frozen === true);
            var customTitle = '';
            try {
              if (props && props.title && typeof props.title.value === 'function') {
                customTitle = String(props.title.value() || '').trim();
              } else if (state.state && typeof state.state.title === 'string') {
                customTitle = state.state.title.trim();
              }
            } catch (_) {}
            var textVal = state.state && typeof state.state.text === 'string' ? state.state.text.trim() : '';
            var toolLabel = friendlyToolName(state.type);
            var displayTitle = customTitle || textVal || toolLabel;
            var color = (state.state && (state.state.linecolor || state.state.color || state.state.textcolor)) || null;
            var pts = [];
            if (Array.isArray(state.points)) {
              for (var k = 0; k < state.points.length; k++) {
                var p = state.points[k];
                if (p && typeof p === 'object') {
                  pts.push({
                    time: typeof p.time_t === 'number' ? p.time_t : (typeof p.time === 'number' ? p.time : null),
                    price: typeof p.price === 'number' ? p.price : null
                  });
                }
              }
            }
            var drawingItem = {
              id: state.id,
              kind: 'drawing',
              type: state.type,
              toolLabel: toolLabel,
              title: displayTitle,
              customTitle: customTitle,
              text: textVal,
              symbol: (state.state && state.state.symbol) || g.ms.symbol(),
              paneIndex: pi,
              visible: vis,
              locked: locked,
              color: color,
              points: pts
            };
            items.push(drawingItem);
            canonicalDrawings.push({
              id: drawingItem.id,
              type: drawingItem.type,
              toolLabel: drawingItem.toolLabel,
              title: drawingItem.title,
              text: drawingItem.text,
              symbol: drawingItem.symbol,
              visible: drawingItem.visible,
              locked: drawingItem.locked,
              color: drawingItem.color,
              points: drawingItem.points
            });
          } else if (state.type === 'Study') {
            var sVis = props && props.visible && typeof props.visible.value === 'function'
              ? Boolean(props.visible.value())
              : (state.state ? state.state.visible !== false : true);
            var name = formatStudyDisplayName(src, state);
            var shortName = (state.metaInfo && (state.metaInfo.shortDescription || state.metaInfo.description)) || name;
            var studyItem = {
              id: state.id,
              kind: 'indicator',
              type: 'Study',
              toolLabel: shortName,
              title: name,
              customTitle: '',
              text: '',
              symbol: g.ms.symbol(),
              paneIndex: pi,
              visible: sVis,
              locked: false,
              color: null,
              points: []
            };
            items.push(studyItem);
            canonicalIndicators.push({
              id: state.id,
              name: name,
              shortName: shortName,
              paneIndex: pi,
              visible: sVis,
              inputs: (state.state && state.state.inputs) || {}
            });
          }
        }
      }

      return {
        symbol: g.ms.symbol(),
        interval: g.ms.interval(),
        items: items,
        canonical: {
          symbol: g.ms.symbol(),
          interval: g.ms.interval(),
          drawings: canonicalDrawings,
          indicators: canonicalIndicators
        }
      };
    }

    function pushObjectsUpdateNow() {
      var g = getGraph();
      if (!g) return;
      try {
        var tree = extractObjectTree(g);
        if (tree) {
          window.parent.postMessage({ type: 'deplyze:chart-objects-update', tree: tree }, '*');
        }
      } catch (_) {}
    }

    function scheduleObjectsUpdate(delayMs) {
      if (objectsUpdateTimer !== null) {
        window.clearTimeout(objectsUpdateTimer);
      }
      objectsUpdateTimer = window.setTimeout(function () {
        objectsUpdateTimer = null;
        pushObjectsUpdateNow();
      }, typeof delayMs === 'number' ? delayMs : 150);
    }

    function getSynchronizer(g) {
      if (!g || !g.cw) return null;
      try {
        if (typeof g.cw.lineToolsSynchronizer === 'function') {
          return g.cw.lineToolsSynchronizer();
        }
        return g.cw._lineToolsSynchronizer || null;
      } catch (_) {
        return null;
      }
    }

    function serializeLineToolsDTO(g, chartState) {
      var sourcesArr = [];
      var groupsArr = [];
      try {
        var raw = null;
        if (typeof g.cw.lineToolsAndGroupsDTO === 'function') {
          raw = g.cw.lineToolsAndGroupsDTO();
        } else if (typeof g.cm.lineToolsAndGroupsDTO === 'function') {
          raw = g.cm.lineToolsAndGroupsDTO();
        } else {
          var sync = getSynchronizer(g);
          if (sync && typeof sync.getDTO === 'function') {
            raw = sync.getDTO();
          }
        }
        if (raw) {
          if (raw.sources && typeof raw.sources.forEach === 'function') {
            raw.sources.forEach(function (val, key) {
              sourcesArr.push([key, val]);
            });
          }
          if (raw.groups && typeof raw.groups.forEach === 'function') {
            raw.groups.forEach(function (val, key) {
              groupsArr.push([key, val]);
            });
          }
        }
      } catch (_) {}

      // Fallback synthesis from chartState when direct DTO getter isn't exposed
      if (sourcesArr.length === 0 && chartState && Array.isArray(chartState.panes)) {
        try {
          for (var pi = 0; pi < chartState.panes.length; pi++) {
            var pane = chartState.panes[pi];
            if (!pane || !Array.isArray(pane.sources)) continue;
            for (var si = 0; si < pane.sources.length; si++) {
              var s = pane.sources[si];
              if (s && typeof s.type === 'string' && s.type.indexOf('LineTool') === 0 && s.id) {
                var sym = (s.state && s.state.symbol) || (g.ms ? g.ms.symbol() : '');
                sourcesArr.push([
                  s.id,
                  {
                    id: s.id,
                    ownerSource: null,
                    symbol: sym,
                    currencyId: null,
                    unitId: null,
                    state: JSON.parse(JSON.stringify(s))
                  }
                ]);
              }
            }
          }
        } catch (_) {}
      }

      if (sourcesArr.length === 0 && groupsArr.length === 0) return null;
      return { sources: sourcesArr, groups: groupsArr };
    }

    function captureStudyTemplate(g) {
      var fns = [
        function () { return typeof g.cm.studyTemplate === 'function' ? g.cm.studyTemplate(false, false, false) : null; },
        function () { return typeof g.model.studyTemplate === 'function' ? g.model.studyTemplate(false, false) : null; },
        function () { return typeof g.cw.studyTemplate === 'function' ? g.cw.studyTemplate() : null; }
      ];
      for (var i = 0; i < fns.length; i++) {
        try {
          var tpl = fns[i]();
          if (tpl && typeof tpl === 'object') return tpl;
        } catch (_) {}
      }
      return null;
    }

    function deserializeLineToolsDTO(serialized, filterSymbol, ownerSourceId) {
      if (!serialized || typeof serialized !== 'object') return null;
      var targetKey = filterSymbol ? normalizeSymKey(filterSymbol) : null;
      var sourcesMap = new Map();
      if (Array.isArray(serialized.sources)) {
        for (var i = 0; i < serialized.sources.length; i++) {
          var pair = serialized.sources[i];
          if (!Array.isArray(pair) || pair.length < 2) continue;
          var entry = JSON.parse(JSON.stringify(pair[1]));
          var entrySym =
            (entry && entry.symbol) ||
            (entry && entry.state && entry.state.state && entry.state.state.symbol) ||
            '';
          if (targetKey && entrySym && normalizeSymKey(entrySym) !== targetKey) continue;
          if (entry && ownerSourceId) {
            entry.ownerSource = ownerSourceId;
          }
          sourcesMap.set(pair[0], entry);
        }
      }
      var groupsMap = new Map();
      if (Array.isArray(serialized.groups)) {
        for (var j = 0; j < serialized.groups.length; j++) {
          var gPair = serialized.groups[j];
          if (!Array.isArray(gPair) || gPair.length < 2) continue;
          groupsMap.set(gPair[0], JSON.parse(JSON.stringify(gPair[1])));
        }
      }
      return { sources: sourcesMap, groups: groupsMap };
    }

    function captureSnapshot() {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready');
      if (typeof g.cw.state !== 'function') {
        throw new Error('ChartWidget.state() method unavailable');
      }
      var chartState = g.cw.state({
        withData: false,
        skipLineToolsFromOtherSymbols: false,
        skipLineTools: false
      });
      var counts = countSources(chartState);
      var themeName = null;
      try {
        themeName = g.cm.getThemeNameIfStdTheme ? g.cm.getThemeNameIfStdTheme() : null;
      } catch (_) {}
      var chartStyle = null;
      try {
        chartStyle = g.ms.properties().childs().style.value();
      } catch (_) {}
      var hasCustomScale = false;
      try {
        var panes = g.model.panes();
        if (panes && panes[0] && panes[0].defaultPriceScale) {
          var ps = panes[0].defaultPriceScale();
          var psProps = ps && ps.properties && ps.properties().childs ? ps.properties().childs() : null;
          if (psProps) {
            hasCustomScale = Boolean(
              (psProps.log && psProps.log.value()) ||
                (psProps.percentage && psProps.percentage.value()) ||
                (psProps.isInverted && psProps.isInverted.value()) ||
                (psProps.autoScale && psProps.autoScale.value() === false)
            );
          }
        }
      } catch (_) {}
      var lineToolsDTO = serializeLineToolsDTO(g, chartState);
      var studyTemplate = captureStudyTemplate(g);
      var tree = extractObjectTree(g);
      return {
        schemaVersion: 2,
        capturedAt: Date.now(),
        symbol: g.ms.symbol(),
        interval: g.ms.interval(),
        themeName: themeName,
        chartStyle: chartStyle,
        hasCustomScale: hasCustomScale,
        buildTime: typeof window.BUILD_TIME === 'string' ? window.BUILD_TIME : null,
        drawingsCount: counts.drawingsCount,
        studiesCount: counts.studiesCount,
        chartState: chartState,
        lineToolsDTO: lineToolsDTO,
        studyTemplate: studyTemplate,
        canonical: tree ? tree.canonical : null
      };
    }

    async function restoreSnapshot(snapshot, options) {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready for restore');
      if (!snapshot || (!snapshot.chartState && !snapshot.lineToolsDTO && !snapshot.studyTemplate)) {
        throw new Error('Invalid snapshot payload');
      }

      isRestoring = true;
      indicatorLayers = [];
      overlayLayersMeta = { symbol: '', interval: '' };
      lastBarsMeta = null;
      warmupAttemptsByKey = {};
      renderOverlayCanvasNow();
      if (restoreClearTimer !== null) {
        window.clearTimeout(restoreClearTimer);
        restoreClearTimer = null;
      }

      try {
        var opts = options || {};
        var stateToLoad = snapshot.chartState ? JSON.parse(JSON.stringify(snapshot.chartState)) : null;

        if (stateToLoad && opts.preserveCurrentTheme && stateToLoad.chartProperties) {
          try {
            var curPaneProps = g.cm.properties().childs().paneProperties.state();
            var curScalesProps = g.cm.properties().childs().scalesProperties.state();
            stateToLoad.chartProperties.paneProperties = curPaneProps;
            stateToLoad.chartProperties.scalesProperties = curScalesProps;
          } catch (_) {}
        }

        if (
          stateToLoad &&
          (opts.targetSymbol || opts.targetInterval) &&
          Array.isArray(stateToLoad.panes) &&
          stateToLoad.panes[0] &&
          Array.isArray(stateToLoad.panes[0].sources)
        ) {
          for (var i = 0; i < stateToLoad.panes[0].sources.length; i++) {
            var src = stateToLoad.panes[0].sources[i];
            if (src && src.type === 'MainSeries' && src.state) {
              if (typeof opts.targetSymbol === 'string' && opts.targetSymbol.trim()) {
                src.state.symbol = opts.targetSymbol.trim();
              }
              if (typeof opts.targetInterval === 'string' && opts.targetInterval.trim()) {
                src.state.interval = opts.targetInterval.trim();
              }
              break;
            }
          }
        }

        // Multi-path fallback hydration chain for resilience against TradingView bundle changes
        var restorePath = null;
        var lastErr = null;
        if (stateToLoad && typeof g.cw.loadContent === 'function') {
          try {
            await g.cw.loadContent(stateToLoad, false);
            restorePath = 'loadContent';
          } catch (e1) {
            lastErr = e1;
          }
        }
        if (!restorePath && stateToLoad && typeof g.cm.restoreState === 'function') {
          try {
            g.cm.restoreState(stateToLoad);
            restorePath = 'restoreState';
          } catch (e2) {
            lastErr = e2;
          }
        }
        if (!restorePath && (snapshot.lineToolsDTO || snapshot.studyTemplate)) {
          try {
            var sync = getSynchronizer(g);
            var mainSeriesId = null;
            try {
              mainSeriesId = g.ms && typeof g.ms.id === 'function' ? g.ms.id() : null;
            } catch (_) {}
            var didDto = false;
            var didTpl = false;
            if (snapshot.lineToolsDTO && sync && typeof sync.applyDTO === 'function') {
              var dto = deserializeLineToolsDTO(snapshot.lineToolsDTO, null, mainSeriesId);
              if (dto) {
                await sync.applyDTO(dto);
                didDto = true;
              }
            }
            if (snapshot.studyTemplate) {
              if (typeof g.cm.applyStudyTemplate === 'function') {
                g.cm.applyStudyTemplate(snapshot.studyTemplate);
                didTpl = true;
              } else if (typeof g.model.applyStudyTemplate === 'function') {
                g.model.applyStudyTemplate(snapshot.studyTemplate, 'Restore');
                didTpl = true;
              } else if (typeof g.cw.applyStudyTemplate === 'function') {
                g.cw.applyStudyTemplate(snapshot.studyTemplate, 'Restore');
                didTpl = true;
              }
            }
            if (didDto || didTpl) {
              restorePath = 'dto+template';
            }
          } catch (e3) {
            lastErr = e3;
          }
        }
        if (!restorePath) {
          throw lastErr || new Error('All restore paths failed');
        }

        var cleanedOverrides = stripSeriesStyle(opts.overrides);
        if (cleanedOverrides && typeof g.cwc.applyOverrides === 'function') {
          try {
            g.cwc.applyOverrides(cleanedOverrides);
          } catch (_) {}
        }

        var updated = getGraph();
        if (updated) {
          attachEvents(updated);
        }
        lastBarsMeta = null;
        warmupAttemptsByKey = {};
        scheduleClearRestoring(3000);
        scheduleObjectsUpdate(900);
        scheduleBarsSync(650, true);
        scheduleOverlayRender();
        return { ok: true, restorePath: restorePath };
      } catch (err) {
        scheduleClearRestoring(200);
        throw err;
      }
    }

    function findSourceById(g, id) {
      var panes = g.model.panes();
      for (var pi = 0; pi < panes.length; pi++) {
        var sources = panes[pi].dataSources ? panes[pi].dataSources() : [];
        for (var si = 0; si < sources.length; si++) {
          var s = sources[si];
          try {
            if (s && typeof s.id === 'function' && s.id() === id) return s;
          } catch (_) {}
        }
      }
      return null;
    }

    function setModelProp(g, prop, val, title) {
      if (!prop) return false;
      try {
        if (typeof g.model.setProperty === 'function') {
          g.model.setProperty(prop, val, title || 'Update property');
          return true;
        }
      } catch (_) {}
      try {
        if (typeof prop.setValue === 'function') {
          prop.setValue(val);
          return true;
        }
      } catch (_) {}
      return false;
    }

    function applyObjectAction(action, id, value) {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready');

      if (action === 'setAllDrawingsVisible' || action === 'setAllDrawingsLocked') {
        var flag = Boolean(value);
        var propKey = action === 'setAllDrawingsVisible' ? 'visible' : 'frozen';
        var panes = g.model.panes();
        for (var pi = 0; pi < panes.length; pi++) {
          var sources = panes[pi].dataSources ? panes[pi].dataSources() : [];
          for (var si = 0; si < sources.length; si++) {
            var s = sources[si];
            var st = null;
            try { st = s.state ? s.state(false) : null; } catch (_) {}
            if (!st || !st.type || st.type.indexOf('LineTool') !== 0) continue;
            var actual = true;
            try { if (typeof s.isActualSymbol === 'function') actual = Boolean(s.isActualSymbol()); } catch (_) {}
            if (!actual) continue;
            var ch = s.properties && s.properties().childs ? s.properties().childs() : null;
            if (ch && ch[propKey]) {
              setModelProp(g, ch[propKey], flag, action);
            }
          }
        }
        var batchTree = extractObjectTree(g);
        scheduleObjectsUpdate(60);
        return { ok: true, tree: batchTree };
      }

      var src = findSourceById(g, id);
      if (!src) throw new Error('Chart object not found: ' + id);
      var childs = src.properties && src.properties().childs ? src.properties().childs() : null;

      if (action === 'toggleVisible' || action === 'setVisible') {
        if (!childs || !childs.visible) throw new Error('Visibility property unavailable');
        var nextVis = action === 'setVisible' ? Boolean(value) : !Boolean(childs.visible.value());
        setModelProp(g, childs.visible, nextVis, 'Change visibility');
      } else if (action === 'toggleLocked' || action === 'setLocked') {
        if (!childs || !childs.frozen) throw new Error('Lock property unavailable');
        var nextLock = action === 'setLocked' ? Boolean(value) : !Boolean(childs.frozen.value());
        setModelProp(g, childs.frozen, nextLock, 'Lock/Unlock');
      } else if (action === 'rename') {
        var nextName = String(value == null ? '' : value).trim();
        if (childs && childs.title) {
          setModelProp(g, childs.title, nextName, 'Rename drawing');
        } else if (childs && childs.text) {
          setModelProp(g, childs.text, nextName, 'Rename drawing');
        } else {
          throw new Error('Title property unavailable on this object');
        }
      } else if (action === 'delete') {
        if (typeof g.cm.removeSource === 'function') {
          g.cm.removeSource(src);
        } else if (typeof g.model.removeSource === 'function') {
          g.model.removeSource(src, true);
        } else {
          throw new Error('removeSource unavailable');
        }
      } else if (action === 'select') {
        try {
          if (typeof g.model.selectionMacro === 'function') {
            g.model.selectionMacro(function (selection) {
              if (selection && typeof selection.clear === 'function') selection.clear();
              if (selection && typeof selection.addSourceToSelection === 'function') {
                selection.addSourceToSelection(src);
              }
            });
          } else if (g.model.selection && typeof g.model.selection === 'function') {
            var sel = g.model.selection();
            if (sel && typeof sel.set === 'function') sel.set([src]);
          }
        } catch (_) {}
      } else {
        throw new Error('Unknown object action: ' + action);
      }

      var updatedTree = extractObjectTree(g);
      scheduleObjectsUpdate(60);
      return { ok: true, tree: updatedTree };
    }

    async function syncDrawingsLive(symbol, rawDto) {
      var g = getGraph();
      if (!g) return { ok: false, skipped: true };
      if (normalizeSymKey(g.ms.symbol()) !== normalizeSymKey(symbol)) {
        return { ok: true, skipped: true };
      }
      var sync = getSynchronizer(g);
      if (!sync || typeof sync.applyDTO !== 'function') {
        return { ok: false, error: 'lineToolsSynchronizer.applyDTO unavailable' };
      }
      var mainSeriesId = null;
      try {
        mainSeriesId = g.ms && typeof g.ms.id === 'function' ? g.ms.id() : null;
      } catch (_) {}
      var dto = deserializeLineToolsDTO(rawDto, symbol, mainSeriesId);
      if (!dto) return { ok: true, skipped: true };

      isRestoring = true;
      indicatorLayers = [];
      overlayLayersMeta = { symbol: '', interval: '' };
      lastBarsMeta = null;
      warmupAttemptsByKey = {};
      renderOverlayCanvasNow();
      if (restoreClearTimer !== null) {
        window.clearTimeout(restoreClearTimer);
        restoreClearTimer = null;
      }
      try {
        await sync.applyDTO(dto);
        scheduleClearRestoring(1200);
        scheduleObjectsUpdate(250);
        return { ok: true };
      } catch (err) {
        scheduleClearRestoring(200);
        throw err;
      }
    }

    async function applyThemeLive(themeName, overrides) {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready for theme update');
      if (typeof g.cwc.applyTheme !== 'function') {
        throw new Error('ChartWidgetCollection.applyTheme() unavailable');
      }

      isRestoring = true;
      indicatorLayers = [];
      overlayLayersMeta = { symbol: '', interval: '' };
      lastBarsMeta = null;
      warmupAttemptsByKey = {};
      renderOverlayCanvasNow();
      if (restoreClearTimer !== null) {
        window.clearTimeout(restoreClearTimer);
        restoreClearTimer = null;
      }

      try {
        var isLight = themeName === 'light';
        var baseTheme = g.cm.theme ? g.cm.theme() : {};
        var themeObj = {
          chartProperties: {
            paneProperties: {
              backgroundType: 'solid',
              background: isLight ? '#ffffff' : '#000000',
              vertGridProperties: {
                color: isLight ? 'rgba(42, 46, 57, 0.06)' : 'rgba(242, 242, 242, 0.08)'
              },
              horzGridProperties: {
                color: isLight ? 'rgba(42, 46, 57, 0.06)' : 'rgba(242, 242, 242, 0.08)'
              },
              crossHairProperties: { color: '#758696' },
              separatorColor: isLight ? '#e0e3eb' : '#2a2e39'
            },
            scalesProperties: {
              textColor: isLight ? '#131722' : '#d1d4dc',
              lineColor: isLight ? 'rgba(42, 46, 57, 0.14)' : 'rgba(242, 242, 242, 0.14)',
              backgroundColor: isLight ? '#ffffff' : '#000000'
            }
          },
          mainSourceProperties: baseTheme.mainSourceProperties,
          sessions: baseTheme.sessions,
          version: 3
        };

        await g.cwc.applyTheme({
          theme: themeObj,
          themeName: isLight ? 'light' : 'dark',
          standardTheme: true,
          onlyActiveChart: false,
          restoreNonThemeDefaults: false,
          noUndo: true
        });

        var cleanedOverrides = stripSeriesStyle(overrides);
        if (cleanedOverrides && typeof g.cwc.applyOverrides === 'function') {
          g.cwc.applyOverrides(cleanedOverrides);
        }

        scheduleClearRestoring(400);
        return { ok: true };
      } catch (err) {
        scheduleClearRestoring(200);
        throw err;
      }
    }

    function applyOverridesLive(overrides) {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready for overrides');
      if (typeof g.cwc.applyOverrides !== 'function') {
        throw new Error('ChartWidgetCollection.applyOverrides() unavailable');
      }
      var cleaned = stripSeriesStyle(overrides);
      if (cleaned) {
        isRestoring = true;
        try {
          g.cwc.applyOverrides(cleaned);
        } finally {
          scheduleClearRestoring(250);
        }
      }
      return { ok: true };
    }

    function inspectSummary() {
      var g = getGraph();
      if (!g) return null;
      var panes = g.model.panes();
      var drawings = [];
      var studies = [];
      var paneSummaries = [];

      for (var pi = 0; pi < panes.length; pi++) {
        var pane = panes[pi];
        var ps = pane.defaultPriceScale && pane.defaultPriceScale();
        var psProps = ps && ps.properties && ps.properties().childs ? ps.properties().childs() : null;
        paneSummaries.push({
          paneIndex: pi,
          log: psProps && psProps.log ? psProps.log.value() : null,
          autoScale: psProps && psProps.autoScale ? psProps.autoScale.value() : null,
          percentage: psProps && psProps.percentage ? psProps.percentage.value() : null,
          inverted: psProps && psProps.isInverted ? psProps.isInverted.value() : null
        });

        var sources = pane.dataSources ? pane.dataSources() : [];
        for (var si = 0; si < sources.length; si++) {
          var src = sources[si];
          var state = null;
          try {
            state = src.state ? src.state(false) : null;
          } catch (_) {}
          if (!state || !state.type) continue;
          if (state.type.indexOf('LineTool') === 0) {
            var actualSym = true;
            try {
              if (typeof src.isActualSymbol === 'function') {
                actualSym = Boolean(src.isActualSymbol());
              }
            } catch (_) {}
            drawings.push({
              id: state.id,
              type: state.type,
              paneIndex: pi,
              symbol: state.state && state.state.symbol,
              isActualSymbol: actualSym,
              points: state.points,
              linecolor: state.state && (state.state.linecolor || state.state.color),
              linewidth: state.state && state.state.linewidth,
              text: state.state && state.state.text,
              backgroundColor: state.state && state.state.backgroundColor,
              visible: state.state && state.state.visible
            });
          } else if (state.type === 'Study') {
            var stylesSummary = {};
            if (state.state && state.state.styles) {
              for (var sk in state.state.styles) {
                if (state.state.styles[sk] && state.state.styles[sk].color) {
                  stylesSummary[sk] = state.state.styles[sk].color;
                }
              }
            }
            studies.push({
              id: state.id,
              paneIndex: pi,
              metaId: state.metaInfo && state.metaInfo.id,
              shortDescription: state.metaInfo && state.metaInfo.shortDescription,
              inputs: state.state && state.state.inputs,
              styles: stylesSummary,
              visible: state.state && state.state.visible
            });
          }
        }
      }

      var fullState = g.cw.state({
        withData: false,
        skipLineToolsFromOtherSymbols: false,
        skipLineTools: false
      });
      var counts = countSources(fullState);
      var actualCount = 0;
      for (var di = 0; di < drawings.length; di++) {
        if (drawings[di].isActualSymbol) actualCount += 1;
      }
      var msProps = g.ms.properties().childs();
      return {
        symbol: g.ms.symbol(),
        interval: g.ms.interval(),
        chartStyle: msProps.style.value(),
        themeName: g.cm.getThemeNameIfStdTheme ? g.cm.getThemeNameIfStdTheme() : null,
        bgColor: g.cm.properties().childs().paneProperties.childs().background.value(),
        buildTime: typeof window.BUILD_TIME === 'string' ? window.BUILD_TIME : null,
        paneCount: panes.length,
        panes: paneSummaries,
        visibleDrawingsCount: drawings.length,
        actualSymbolDrawingsCount: actualCount,
        allStateLineToolsCount: counts.drawingsCount,
        studiesCount: studies.length,
        drawings: drawings,
        studies: studies
      };
    }

    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
      if (d.type === 'deplyze:chart-capture') {
        try {
          var snap = captureSnapshot();
          window.parent.postMessage(
            { type: 'deplyze:chart-snapshot', requestId: d.requestId, snapshot: snap },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            { type: 'deplyze:chart-snapshot', requestId: d.requestId, error: String(err) },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-restore') {
        restoreSnapshot(d.snapshot, d.options)
          .then(function (res) {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-restore-result',
                requestId: d.requestId,
                ok: true,
                restorePath: res && res.restorePath ? res.restorePath : 'loadContent'
              },
              '*'
            );
          })
          .catch(function (err) {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-restore-result',
                requestId: d.requestId,
                ok: false,
                error: String(err)
              },
              '*'
            );
          });
      } else if (d.type === 'deplyze:chart-objects-get') {
        try {
          var gObj = getGraph();
          window.parent.postMessage(
            {
              type: 'deplyze:chart-objects-result',
              requestId: d.requestId,
              ok: true,
              tree: gObj ? extractObjectTree(gObj) : null
            },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-objects-result',
              requestId: d.requestId,
              ok: false,
              error: String(err)
            },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-object-action') {
        try {
          var actRes = applyObjectAction(d.action, d.id, d.value);
          window.parent.postMessage(
            {
              type: 'deplyze:chart-object-action-result',
              requestId: d.requestId,
              ok: true,
              tree: actRes.tree
            },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-object-action-result',
              requestId: d.requestId,
              ok: false,
              error: String(err)
            },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-sync-drawings') {
        syncDrawingsLive(d.symbol, d.lineToolsDTO)
          .then(function (syncRes) {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-sync-result',
                requestId: d.requestId,
                ok: Boolean(syncRes && syncRes.ok)
              },
              '*'
            );
          })
          .catch(function (err) {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-sync-result',
                requestId: d.requestId,
                ok: false,
                error: String(err)
              },
              '*'
            );
          });
      } else if (d.type === 'deplyze:chart-apply-theme') {
        applyThemeLive(d.theme, d.overrides)
          .then(function () {
            window.parent.postMessage(
              { type: 'deplyze:chart-theme-result', requestId: d.requestId, ok: true },
              '*'
            );
          })
          .catch(function (err) {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-theme-result',
                requestId: d.requestId,
                ok: false,
                error: String(err)
              },
              '*'
            );
          });
      } else if (d.type === 'deplyze:chart-apply-overrides') {
        try {
          applyOverridesLive(d.overrides);
          window.parent.postMessage(
            { type: 'deplyze:chart-overrides-result', requestId: d.requestId, ok: true },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-overrides-result',
              requestId: d.requestId,
              ok: false,
              error: String(err)
            },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-bars-request') {
        try {
          var gBars = getGraph();
          if (!gBars) {
            window.parent.postMessage(
              { type: 'deplyze:chart-bars-result', requestId: d.requestId, ok: false, error: 'Chart graph not ready' },
              '*'
            );
          } else {
            attachIndicatorDataAndViewportListeners(gBars);
            var warmupRequested = requestBarsWarmup(gBars, d.minBars);
            var barsPayload = extractSeriesBarsPayload(gBars, true);
            window.parent.postMessage(
              {
                type: 'deplyze:chart-bars-result',
                requestId: d.requestId,
                ok: true,
                warmupRequested: warmupRequested,
                payload: barsPayload
              },
              '*'
            );
          }
        } catch (err) {
          window.parent.postMessage(
            { type: 'deplyze:chart-bars-result', requestId: d.requestId, ok: false, error: String(err) },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-render-layers') {
        try {
          indicatorLayers = Array.isArray(d.layers) ? d.layers : [];
          overlayLayersMeta = {
            symbol: typeof d.symbol === 'string' ? d.symbol : '',
            interval: typeof d.interval === 'string' ? d.interval : ''
          };
          renderOverlayCanvasNow();
          if (typeof d.requestId === 'number') {
            window.parent.postMessage(
              {
                type: 'deplyze:chart-render-result',
                requestId: d.requestId,
                ok: true,
                stats: overlayLastPaintStats
              },
              '*'
            );
          }
        } catch (err) {
          if (typeof d.requestId === 'number') {
            window.parent.postMessage(
              { type: 'deplyze:chart-render-result', requestId: d.requestId, ok: false, error: String(err) },
              '*'
            );
          }
        }
      } else if (d.type === 'deplyze:chart-overlay-inspect') {
        try {
          var gOv = getGraph();
          var tsOv = gOv && gOv.cm && typeof gOv.cm.timeScale === 'function' ? gOv.cm.timeScale() : null;
          var panesOv = gOv && gOv.model && typeof gOv.model.panes === 'function' ? gOv.model.panes() : [];
          var psOv = panesOv && panesOv[0] && typeof panesOv[0].defaultPriceScale === 'function' ? panesOv[0].defaultPriceScale() : null;
          var barsOv = gOv && gOv.ms && typeof gOv.ms.bars === 'function' ? gOv.ms.bars() : null;
          window.parent.postMessage(
            {
              type: 'deplyze:chart-overlay-inspect-result',
              requestId: d.requestId,
              ok: true,
              info: {
                hasChartWidgetCollection: Boolean(window.chartWidgetCollection),
                hasMainSeriesBars: Boolean(barsOv && typeof barsOv.size === 'function' && barsOv.size() > 0),
                hasIndexToCoordinate: Boolean(tsOv && typeof tsOv.indexToCoordinate === 'function'),
                hasPriceToCoordinate: Boolean(psOv && typeof psOv.priceToCoordinate === 'function'),
                barsCount: barsOv && typeof barsOv.size === 'function' ? barsOv.size() : 0,
                overlayCanvasMounted: Boolean(overlayCanvas && overlayCanvas.isConnected),
                stats: overlayLastPaintStats
              }
            },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            { type: 'deplyze:chart-overlay-inspect-result', requestId: d.requestId, ok: false, error: String(err) },
            '*'
          );
        }
      } else if (d.type === 'deplyze:chart-inspect') {
        try {
          window.parent.postMessage(
            { type: 'deplyze:chart-inspect-result', requestId: d.requestId, summary: inspectSummary() },
            '*'
          );
        } catch (err) {
          window.parent.postMessage(
            { type: 'deplyze:chart-inspect-result', requestId: d.requestId, error: String(err) },
            '*'
          );
        }
      }
    });

    var readyAttempts = 0;
    function waitReady() {
      if (isChartReady()) {
        if (readyDispatched) return;
        readyDispatched = true;
        var g = getGraph();
        attachEvents(g);
        try {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-bridge-ready',
              symbol: g.ms.symbol(),
              interval: g.ms.interval(),
              buildTime: typeof window.BUILD_TIME === 'string' ? window.BUILD_TIME : null,
              capabilities: {
                hasState: typeof g.cw.state === 'function',
                hasLoadContent: typeof g.cw.loadContent === 'function',
                hasRestoreState: typeof g.cm.restoreState === 'function',
                hasSynchronizer: Boolean(getSynchronizer(g)),
                hasApplyTheme: typeof g.cwc.applyTheme === 'function',
                hasApplyOverrides: typeof g.cwc.applyOverrides === 'function',
                hasMainSeriesBars: Boolean(g.ms && typeof g.ms.bars === 'function'),
                hasIndexToCoordinate: Boolean(g.cm && typeof g.cm.timeScale === 'function' && typeof g.cm.timeScale().indexToCoordinate === 'function'),
                hasPriceToCoordinate: Boolean(g.model && g.model.panes()[0] && typeof g.model.panes()[0].defaultPriceScale === 'function' && typeof g.model.panes()[0].defaultPriceScale().priceToCoordinate === 'function')
              }
            },
            '*'
          );
          pushObjectsUpdateNow();
          pushBarsSyncNow(true);
        } catch (_) {}
        return;
      }
      readyAttempts += 1;
      var hasCollection = Boolean(window.chartWidgetCollection);
      if (readyAttempts < 150) {
        window.setTimeout(waitReady, 200);
      } else if (hasCollection && readyAttempts < 270) {
        // Collection exists; hidden/throttled tab or slow symbol is still loading bars.
        window.setTimeout(waitReady, 1000);
      } else if (!hasCollection) {
        try {
          window.parent.postMessage(
            {
              type: 'deplyze:chart-bridge-error',
              code: 'GRAPH_UNAVAILABLE',
              message:
                'TradingView chartWidgetCollection not found after 30s (TradingView may have updated its embed bundle).'
            },
            '*'
          );
        } catch (_) {}
      }
    }

    waitReady();
  } catch (err) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          {
            type: 'deplyze:chart-bridge-error',
            code: 'BRIDGE_INIT_ERROR',
            message: String(err)
          },
          '*'
        );
      }
    } catch (_) {}
  }
})();
"##;

fn configure_startup_window(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let work_area = monitor.work_area();
        let wa_w = (work_area.size.width as f64) / scale;
        let wa_h = (work_area.size.height as f64) / scale;
        let wa_x = (work_area.position.x as f64) / scale;
        let wa_y = (work_area.position.y as f64) / scale;

        let target_w = (wa_w * MAX_WORK_AREA_RATIO)
            .round()
            .min(DEFAULT_WINDOW_WIDTH)
            .max(MIN_WINDOW_WIDTH.min(wa_w));
        let target_h = (wa_h * MAX_WORK_AREA_RATIO)
            .round()
            .min(DEFAULT_WINDOW_HEIGHT)
            .max(MIN_WINDOW_HEIGHT.min(wa_h));

        let pos_x = (wa_x + (wa_w - target_w) / 2.0).round();
        let pos_y = (wa_y + (wa_h - target_h) / 2.0).round();

        let _ = window.set_size(LogicalSize::new(target_w, target_h));
        let _ = window.set_position(LogicalPosition::new(pos_x, pos_y));
    } else {
        let _ = window.center();
    }

    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if app.get_webview_window("main").is_none() {
                if let Some(win_cfg) = app.config().app.windows.first() {
                    let _ = tauri::WebviewWindowBuilder::from_config(app, win_cfg)?
                        .initialization_script_for_all_frames(TV_LEGEND_OFFSET_SCRIPT)
                        .initialization_script_for_all_frames(TV_CHART_PERSISTENCE_SCRIPT)
                        .build()?;
                }
            }
            let _ = workspace::ensure_windows_aumid(app.handle());
            configure_startup_window(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notes::notes_load,
            notes::notes_save,
            notes::notes_get_images_dir,
            notes::notes_save_image_bytes,
            notes::notes_copy_image_file,
            notes::notes_delete_image,
            capture::capture_chart_region,
            ai::ai_chats_load,
            ai::ai_chats_save,
            workspace::workspace_load_json,
            workspace::workspace_save_json,
            workspace::chart_state_load,
            workspace::chart_state_save,
            workspace::chart_state_delete,
            workspace::chart_state_list,
            workspace::chart_state_history_list,
            workspace::chart_state_history_load,
            workspace::notify_desktop,
            cloud::cloud_workspace_stats,
            cloud::cloud_detect_onedrive,
            cloud::cloud_inspect_folder_backup,
            cloud::cloud_pick_folder,
            cloud::cloud_sync_to_folder,
            cloud::cloud_restore_from_folder,
            cloud::cloud_export_zip,
            cloud::cloud_import_zip,
            cloud::cloud_save_text_export,
            cloud::journal_export_bundle_zip,
            cloud::cloud_read_image_base64,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
