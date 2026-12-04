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
    var objectsUpdateTimer = null;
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
        scheduleClearRestoring(3000);
        scheduleObjectsUpdate(900);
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
                hasApplyOverrides: typeof g.cwc.applyOverrides === 'function'
              }
            },
            '*'
          );
          pushObjectsUpdateNow();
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
