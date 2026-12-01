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

    function reportSeriesSlot(forceReady) {
      if (!window.parent || window.parent === window) return;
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
    var isRestoring = false;
    var restoreClearTimer = null;
    var readyDispatched = false;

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
            notify('onSymbolIntervalChanged', { symbol: sym, interval: ivl });
          });
        }
      } catch (_) {}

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
      return {
        schemaVersion: 1,
        capturedAt: Date.now(),
        symbol: g.ms.symbol(),
        interval: g.ms.interval(),
        themeName: themeName,
        chartStyle: chartStyle,
        hasCustomScale: hasCustomScale,
        buildTime: typeof window.BUILD_TIME === 'string' ? window.BUILD_TIME : null,
        drawingsCount: counts.drawingsCount,
        studiesCount: counts.studiesCount,
        chartState: chartState
      };
    }

    async function restoreSnapshot(snapshot, options) {
      var g = getGraph();
      if (!g) throw new Error('Chart graph not ready for restore');
      if (typeof g.cw.loadContent !== 'function') {
        throw new Error('ChartWidget.loadContent() method unavailable');
      }
      if (!snapshot || !snapshot.chartState) {
        throw new Error('Invalid snapshot payload');
      }

      isRestoring = true;
      if (restoreClearTimer !== null) {
        window.clearTimeout(restoreClearTimer);
        restoreClearTimer = null;
      }

      try {
        var opts = options || {};
        var stateToLoad = JSON.parse(JSON.stringify(snapshot.chartState));

        if (opts.preserveCurrentTheme && stateToLoad.chartProperties) {
          try {
            var curPaneProps = g.cm.properties().childs().paneProperties.state();
            var curScalesProps = g.cm.properties().childs().scalesProperties.state();
            stateToLoad.chartProperties.paneProperties = curPaneProps;
            stateToLoad.chartProperties.scalesProperties = curScalesProps;
          } catch (_) {}
        }

        if (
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

        await g.cw.loadContent(stateToLoad, false);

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
        scheduleClearRestoring(3000);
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
          .then(function () {
            window.parent.postMessage(
              { type: 'deplyze:chart-restore-result', requestId: d.requestId, ok: true },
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
                hasApplyTheme: typeof g.cwc.applyTheme === 'function',
                hasApplyOverrides: typeof g.cwc.applyOverrides === 'function'
              }
            },
            '*'
          );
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
            workspace::notify_desktop,
            cloud::cloud_workspace_stats,
            cloud::cloud_pick_folder,
            cloud::cloud_sync_to_folder,
            cloud::cloud_restore_from_folder,
            cloud::cloud_export_zip,
            cloud::cloud_import_zip,
            cloud::cloud_save_text_export,
            cloud::cloud_read_image_base64,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
