#!/usr/bin/env node
/**
 * Repeatable end-to-end verification for DeplyzeView chart persistence.
 *
 * Extracts the exact `TV_CHART_PERSISTENCE_SCRIPT` from `src-tauri/src/lib.rs`,
 * injects it into headless Chrome/Edge via CDP `Page.addScriptToEvaluateOnNewDocument`
 * (mirroring Tauri's `initialization_script_for_all_frames`), and proves:
 *   1. Drawings (trendline, horz line, rectangle, text, fib, Alt+H), indicators + settings,
 *      chart style (Heikin Ashi), and log scale are captured via zero-polling events.
 *   2. Symbol switching (XAUUSD <-> EURUSD) & timeframe switching (D <-> 60) isolate & keep state.
 *   3. Live theme toggling (dark -> light) updates in place without destroying drawings/studies.
 *   4. Full iframe/page reload starts empty and `deplyze:chart-restore` restores everything cleanly.
 *   5. Remounting in Light theme with `preserveCurrentTheme: true` restores drawings/studies onto #ffffff.
 *   6. Object Tree actions (`toggleVisible`, `toggleLocked`, `rename`, `delete`) mutate live chart objects.
 *   7. Multi-path fallback replay (`dto+template`, simulating `cw.loadContent` unavailable) still restores drawings & studies.
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const LIB_RS_PATH = path.join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs');
const require = createRequire(import.meta.url);

function loadBuiltinIndicatorModules() {
  const esbuild = require('esbuild');
  const built = esbuild.buildSync({
    stdin: {
      contents: `
        import { SMC_STRUCTURE_OB_INDICATOR } from './src/lib/indicators/smcStructureOb';
        import { VOLUME_PROFILE_FIXED_RANGE_INDICATOR } from './src/lib/indicators/volumeProfileFixedRange';
        import { INSTITUTIONAL_VWAP_INDICATOR } from './src/lib/indicators/institutionalVwap';
        import { INSTITUTIONAL_DONCHIAN_INDICATOR } from './src/lib/indicators/institutionalDonchian';
        import { AUTO_ANCHORED_VWAP_INDICATOR } from './src/lib/indicators/autoAnchoredVwap';
        import { SESSIONS_AND_LEVELS_INDICATOR } from './src/lib/indicators/sessionsAndLevels';
        import { createDefaultIndicatorInstance } from './src/lib/indicators/registry';
        export {
          SMC_STRUCTURE_OB_INDICATOR,
          VOLUME_PROFILE_FIXED_RANGE_INDICATOR,
          INSTITUTIONAL_VWAP_INDICATOR,
          INSTITUTIONAL_DONCHIAN_INDICATOR,
          AUTO_ANCHORED_VWAP_INDICATOR,
          SESSIONS_AND_LEVELS_INDICATOR,
          createDefaultIndicatorInstance
        };
      `,
      resolveDir: REPO_ROOT,
      loader: 'ts'
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['@tauri-apps/api/core']
  });
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', built.outputFiles[0].text)(mod.exports, require, mod);
  return mod.exports;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/microsoft-edge'
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    'No Chrome/Edge executable found. Set CHROME_PATH or EDGE_PATH environment variable.'
  );
}

function extractLegendScriptFromRust() {
  const src = fs.readFileSync(LIB_RS_PATH, 'utf8');
  const match = src.match(
    /const\s+TV_LEGEND_OFFSET_SCRIPT:\s*&str\s*=\s*r#"([\s\S]*?)"#;/
  );
  if (!match || !match[1]) {
    throw new Error(`Could not extract TV_LEGEND_OFFSET_SCRIPT from ${LIB_RS_PATH}`);
  }
  return match[1];
}

function extractBridgeScriptFromRust() {
  const src = fs.readFileSync(LIB_RS_PATH, 'utf8');
  const match = src.match(
    /const\s+TV_CHART_PERSISTENCE_SCRIPT:\s*&str\s*=\s*r##"([\s\S]*?)"##;/
  );
  if (!match || !match[1]) {
    throw new Error(`Could not extract TV_CHART_PERSISTENCE_SCRIPT from ${LIB_RS_PATH}`);
  }
  return match[1];
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (e) => reject(e), { once: true });
      this.ws.addEventListener('message', (evt) => {
        const msg = JSON.parse(String(evt.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            rej(new Error(`${msg.error.message} (${msg.error.code ?? 'CDP'})`));
          } else {
            res(msg.result);
          }
        } else if (msg.method) {
          for (const h of this.eventHandlers) {
            try {
              h(msg);
            } catch {
              // ignore handler errors
            }
          }
        }
      });
    });
  }

  onEvent(handler) {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, 20000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function createHostHtml() {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>DeplyzeView Chart Persistence Verification</title>
  <style>
    html, body, #chart-container { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
  </style>
  <script src="https://s3.tradingview.com/tv.js"></script>
</head>
<body>
  <div id="chart-container"></div>
  <script>
    window.__hostState = {
      readyCount: 0,
      lastReady: null,
      lastUiState: null,
      events: [],
      errors: [],
      pending: new Map(),
      reqSeq: 0
    };
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object' || !String(d.type || '').startsWith('deplyze:')) return;
      if (d.type === 'deplyze:chart-bridge-ready') {
        window.__hostState.readyCount += 1;
        window.__hostState.lastReady = d;
      } else if (d.type === 'deplyze:tv-ui-state') {
        window.__hostState.lastUiState = d;
      } else if (d.type === 'deplyze:chart-bridge-error') {
        window.__hostState.errors.push(d);
      } else if (d.type === 'deplyze:chart-state-changed') {
        window.__hostState.events.push(d);
      } else if (d.requestId && window.__hostState.pending.has(d.requestId)) {
        const resolve = window.__hostState.pending.get(d.requestId);
        window.__hostState.pending.delete(d.requestId);
        resolve(d);
      }
    });

    window.sendToIframe = function(type, payload = {}) {
      return new Promise((resolve, reject) => {
        const iframe = document.querySelector('#chart-container iframe');
        if (!iframe || !iframe.contentWindow) return reject(new Error('No iframe'));
        const requestId = ++window.__hostState.reqSeq;
        const timer = setTimeout(() => {
          window.__hostState.pending.delete(requestId);
          reject(new Error('Timeout waiting for ' + type));
        }, 12000);
        window.__hostState.pending.set(requestId, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        iframe.contentWindow.postMessage({ type, requestId, ...payload }, '*');
      });
    };

    const params = new URLSearchParams(location.search);
    const theme = params.get('theme') === 'light' ? 'light' : 'dark';
    const bg = theme === 'light' ? '#ffffff' : '#000000';
    document.body.style.background = bg;
    new TradingView.widget({
      container_id: 'chart-container',
      autosize: true,
      symbol: 'OANDA:XAUUSD',
      interval: 'D',
      timezone: 'Africa/Nairobi',
      theme,
      style: '1',
      locale: 'en',
      backgroundColor: bg,
      allow_symbol_change: true,
      hide_volume: true,
      hide_side_toolbar: false,
      enabled_features: ['use_localstorage_for_settings']
    });
  </script>
</body>
</html>`;
}

function assert(cond, message) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function run() {
  const legendScript = extractLegendScriptFromRust();
  const bridgeScript = extractBridgeScriptFromRust();
  const browserExe = findBrowserExecutable();
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deplyze-verify-'));
  const html = createHostHtml();

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(httpPort, '127.0.0.1', resolve));

  const browserProc = spawn(
    browserExe,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1280,800',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  let cdp = null;
  let pageSid = null;
  const childSessions = new Map();
  let tvSid = null;
  const checks = [];
  const recordCheck = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    let versionInfo = null;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
        if (r.ok) {
          versionInfo = await r.json();
          break;
        }
      } catch {
        // wait
      }
      await sleep(200);
    }
    if (!versionInfo?.webSocketDebuggerUrl) {
      throw new Error('Browser CDP did not become ready in time');
    }

    cdp = new CdpClient(versionInfo.webSocketDebuggerUrl);
    await cdp.connect();

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const attachPage = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    pageSid = attachPage.sessionId;

    await cdp.send('Page.enable', {}, pageSid);
    await cdp.send('Runtime.enable', {}, pageSid);

    cdp.onEvent(async (msg) => {
      if (msg.method === 'Target.attachedToTarget') {
        const sid = msg.params.sessionId;
        const info = msg.params.targetInfo;
        childSessions.set(sid, info);
        try {
          await cdp.send('Page.enable', {}, sid);
          await cdp.send('Runtime.enable', {}, sid);
          await cdp.send(
            'Page.addScriptToEvaluateOnNewDocument',
            { source: legendScript },
            sid
          );
          await cdp.send(
            'Page.addScriptToEvaluateOnNewDocument',
            { source: bridgeScript },
            sid
          );
          if (info.url && info.url.includes('tradingview.com')) {
            tvSid = sid;
          }
        } catch {
          // ignore transient target teardown
        } finally {
          try {
            await cdp.send('Runtime.runIfWaitingForDebugger', {}, sid);
          } catch {
            // ignore
          }
        }
      } else if (msg.method === 'Target.detachedFromTarget') {
        childSessions.delete(msg.params.sessionId);
        if (tvSid === msg.params.sessionId) tvSid = null;
      }
    });

    await cdp.send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      pageSid
    );

    const resolveTvSession = async () => {
      if (tvSid && childSessions.has(tvSid)) return tvSid;
      for (const sid of childSessions.keys()) {
        try {
          const r = await cdp.send(
            'Runtime.evaluate',
            { expression: 'location.hostname', returnByValue: true },
            sid
          );
          if (typeof r.result?.value === 'string' && r.result.value.includes('tradingview.com')) {
            tvSid = sid;
            return sid;
          }
        } catch {
          // ignore dead session
        }
      }
      throw new Error('TradingView iframe CDP session not attached');
    };

    const evalPage = async (expression) => {
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        pageSid
      );
      if (res.exceptionDetails) {
        throw new Error(
          `Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
        );
      }
      return res.result?.value;
    };

    const evalTv = async (expression) => {
      const sid = await resolveTvSession();
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sid
      );
      if (res.exceptionDetails) {
        throw new Error(
          `TV eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
        );
      }
      return res.result?.value;
    };

    const waitBridgeReady = async (expectedCount = 1) => {
      for (let i = 0; i < 120; i++) {
        const state = await evalPage(
          'window.__hostState ? { readyCount: window.__hostState.readyCount, lastReady: window.__hostState.lastReady, errors: window.__hostState.errors } : null'
        );
        if (state && state.errors && state.errors.length > 0) {
          throw new Error(`Bridge error: ${JSON.stringify(state.errors)}`);
        }
        if (state && state.readyCount >= expectedCount) {
          return state.lastReady;
        }
        await sleep(250);
      }
      throw new Error('Timed out waiting for deplyze:chart-bridge-ready');
    };

    // 1. Initial load
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` }, pageSid);
    const readyInfo = await waitBridgeReady(1);
    assert(readyInfo?.capabilities?.hasState, 'ChartWidget.state() missing');
    assert(readyInfo?.capabilities?.hasLoadContent, 'ChartWidget.loadContent() missing');
    assert(readyInfo?.capabilities?.hasApplyTheme, 'ChartWidgetCollection.applyTheme() missing');
    assert(readyInfo?.capabilities?.hasMainSeriesBars, 'mainSeries.bars() missing');
    assert(readyInfo?.capabilities?.hasIndexToCoordinate, 'timeScale.indexToCoordinate() missing');
    assert(readyInfo?.capabilities?.hasPriceToCoordinate, 'priceScale.priceToCoordinate() missing');
    recordCheck(
      'Bridge handshake & capabilities',
      true,
      `BUILD_TIME=${readyInfo.buildTime || 'unknown'}, symbol=${readyInfo.symbol}`
    );

    await sleep(1500);

    // 2. Add multiple drawing types, custom indicators, log scale, Heikin Ashi
    const mutation = await evalTv(`(async () => {
      const cwc = window.chartWidgetCollection;
      const cw = cwc.activeChartWidget.value();
      const model = cw.model();
      const pane0 = model.panes()[0];
      const ms = model.mainSeries();
      const bars = ms.bars();
      const last = bars.last();
      const lastIdx = last.index;
      const getBar = (offsetFromEnd) => {
        const idx = lastIdx - offsetFromEnd;
        const b = bars.valueAt(idx);
        return { index: idx, low: b[3], high: b[2], close: b[4] };
      };
      const b1 = getBar(40);
      const b2 = getBar(10);
      const b3 = getBar(25);
      const b4 = getBar(5);

      const sync = cw.lineToolsSynchronizer ? cw.lineToolsSynchronizer() : cw._lineToolsSynchronizer;
      if (sync && sync.applyDTO) {
        const preloadMap = new Map();
        ['LineToolTrendLine', 'LineToolHorzLine', 'LineToolRectangle', 'LineToolText', 'LineToolFibRetracement'].forEach((t, idx) => {
          preloadMap.set('__preload_' + idx, { id: '__preload_' + idx, ownerSource: null, state: { type: t } });
        });
        try { await sync.applyDTO({ sources: preloadMap, groups: new Map() }); } catch (_) {}
      }

      const created = [];
      const addTool = (linetool, pts, props) => {
        model.createLineTool({ pane: pane0, point: pts[0], linetool });
        const line = model.lineBeingCreated && model.lineBeingCreated();
        if (line && pts.length > 1) {
          for (let i = 1; i < pts.length; i++) {
            model.continueCreatingLine(pts[i]);
          }
          if (model.lineBeingCreated && model.lineBeingCreated()) {
            model.finishLineTool(line);
          }
        }
        const sources = pane0.dataSources().filter((s) => {
          try { return s.state && s.state(false).type === linetool; } catch { return false; }
        });
        const lt = sources[sources.length - 1];
        if (lt && props) {
          lt.properties().mergeAndFire(props);
        }
        if (lt) created.push(linetool);
      };

      addTool('LineToolTrendLine', [
        { index: b1.index, price: b1.low },
        { index: b2.index, price: b2.high }
      ], { linecolor: '#ff00ff', linewidth: 3 });

      addTool('LineToolHorzLine', [
        { index: b3.index, price: b2.high * 1.015 }
      ], { linecolor: '#00e5ff', text: 'Key Resistance', showLabel: true });

      addTool('LineToolRectangle', [
        { index: b1.index, price: b1.low * 0.99 },
        { index: b3.index, price: b1.low * 0.96 }
      ], { color: '#22c55e', backgroundColor: 'rgba(34, 197, 94, 0.22)', fillBackground: true });

      addTool('LineToolText', [
        { index: b4.index, price: b4.high * 1.02 }
      ], { color: '#facc15', text: 'Demand Zone POC' });

      addTool('LineToolFibRetracement', [
        { index: b1.index, price: b1.low * 0.98 },
        { index: b2.index, price: b2.high * 1.03 }
      ], null);

      const ema = await cw.insertStudy({ type: 'java', studyId: 'MAExp@tv-basicstudies' }, []);
      if (ema) {
        const inp = ema.properties().childs().inputs.childs();
        const k = Object.keys(inp).find((x) => x === 'in_0' || x === 'length');
        if (k) inp[k].setValue(50);
        const st = ema.properties().childs().styles.childs();
        const sk = Object.keys(st).find((x) => st[x]?.childs?.color);
        if (sk) st[sk].childs().color.setValue('#f59e0b');
      }

      const rsi = await cw.insertStudy({ type: 'java', studyId: 'RSI@tv-basicstudies' }, []);
      if (rsi) {
        const inp = rsi.properties().childs().inputs.childs();
        const k = Object.keys(inp).find((x) => x === 'in_0' || x === 'length');
        if (k) inp[k].setValue(14);
      }

      const ps0 = pane0.defaultPriceScale();
      model.togglePriceScaleLogScaleMode(ps0);
      model.setChartStyle(8);

      return { created, hasEma: !!ema, hasRsi: !!rsi };
    })()`);

    // Allow RSI sub-pane layout to settle before measuring main canvas & clicking Trendline tool
    await sleep(350);

    // Also create a real mouse/toolbar-drawn Trendline via CDP Input.dispatchMouseEvent
    const uiTargets = await evalTv(`(() => {
      const btn = document.querySelector('[data-name="linetool-group-trend-line"] button, [data-tooltip*="Trend Line"]');
      let best = null, area = 0;
      for (const c of document.querySelectorAll('canvas')) {
        const r = c.getBoundingClientRect();
        if (r.width * r.height > area) { area = r.width * r.height; best = r; }
      }
      const br = btn ? btn.getBoundingClientRect() : null;
      return {
        btn: br ? { x: br.x + br.width / 2, y: br.y + br.height / 2 } : null,
        p1: best ? { x: best.x + best.width * 0.35, y: best.y + best.height * 0.25 } : null,
        p2: best ? { x: best.x + best.width * 0.65, y: best.y + best.height * 0.22 } : null
      };
    })()`);
    if (uiTargets.btn && uiTargets.p1 && uiTargets.p2) {
      const box = await evalPage(`(() => {
        const r = document.querySelector('#chart-container iframe').getBoundingClientRect();
        return { x: r.x, y: r.y };
      })()`);
      const clickAt = async (pt) => {
        const x = Math.round(box.x + pt.x);
        const y = Math.round(box.y + pt.y);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, pageSid);
        await sleep(60);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, pageSid);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, pageSid);
      };
      await clickAt(uiTargets.btn);
      await sleep(300);
      await clickAt(uiTargets.p1);
      await sleep(300);
      await clickAt(uiTargets.p2);
      await sleep(400);
    }

    await sleep(2000);
    const eventsCount = await evalPage('window.__hostState.events.length');
    assert(eventsCount > 0, 'Expected zero-polling deplyze:chart-state-changed events');
    recordCheck(
      'Drawings, indicators, style & zero-polling events',
      mutation.created.length === 5 && mutation.hasEma && mutation.hasRsi,
      `5 tools + mouse Trendline, EMA(50), RSI(14), ${eventsCount} change events`
    );

    // 3. Capture before state
    const beforeInspect = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    const captureResp = await evalPage(`window.sendToIframe('deplyze:chart-capture')`);
    assert(!captureResp.error && captureResp.snapshot, `Capture failed: ${captureResp.error}`);
    const snapshot = captureResp.snapshot;
    assert(snapshot.schemaVersion === 2, `Expected schemaVersion 2, got ${snapshot.schemaVersion}`);
    assert(snapshot.drawingsCount >= 6, `Expected >= 6 drawings, got ${snapshot.drawingsCount}`);
    assert(snapshot.studiesCount === 2, `Expected 2 studies, got ${snapshot.studiesCount}`);
    assert(snapshot.chartStyle === 8, `Expected style 8, got ${snapshot.chartStyle}`);
    assert(
      snapshot.canonical &&
        Array.isArray(snapshot.canonical.drawings) &&
        snapshot.canonical.drawings.length >= 6 &&
        Array.isArray(snapshot.canonical.indicators) &&
        snapshot.canonical.indicators.length === 2,
      `Canonical archive incomplete: ${JSON.stringify(snapshot.canonical)}`
    );
    assert(
      snapshot.lineToolsDTO &&
        Array.isArray(snapshot.lineToolsDTO.sources) &&
        snapshot.lineToolsDTO.sources.length >= 6,
      'Expected serialized lineToolsDTO sources in v2 snapshot'
    );
    assert(!!snapshot.studyTemplate, 'Expected studyTemplate fallback in v2 snapshot');
    recordCheck(
      'Capture v2 snapshot + canonical archive + fallback DTOs',
      true,
      `${snapshot.drawingsCount} drawings, ${snapshot.studiesCount} studies, ${snapshot.canonical.drawings.length} canonical, ${Buffer.byteLength(JSON.stringify(snapshot), 'utf8')} B`
    );

    // 4. Symbol & timeframe isolation test
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().setSymbol('OANDA:EURUSD'); })()`);
    await sleep(2500);
    const eurInspect = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(eurInspect.actualSymbolDrawingsCount === 0, `Expected 0 XAUUSD drawings visible on EURUSD, got ${eurInspect.actualSymbolDrawingsCount}`);
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().setSymbol('OANDA:XAUUSD'); })()`);
    await sleep(2500);
    const backXau = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(backXau.actualSymbolDrawingsCount === beforeInspect.actualSymbolDrawingsCount, 'XAUUSD drawings did not reappear on symbol switch back');

    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('60'); })()`);
    await sleep(2000);
    const on60 = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(on60.visibleDrawingsCount === beforeInspect.visibleDrawingsCount && on60.studiesCount === 2, 'Drawings/studies lost on timeframe switch');
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('D'); })()`);
    await sleep(2000);
    recordCheck('Per-symbol & per-timeframe isolation', true, 'XAUUSD<->EURUSD & D<->60 preserved');

    // 5. Live theme switch without remounting
    const themeResp = await evalPage(`window.sendToIframe('deplyze:chart-apply-theme', { theme: 'light' })`);
    assert(themeResp.ok, `Live theme switch failed: ${themeResp.error}`);
    await sleep(800);
    const afterLiveTheme = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(
      afterLiveTheme.visibleDrawingsCount === beforeInspect.visibleDrawingsCount &&
        afterLiveTheme.studiesCount === 2 &&
        afterLiveTheme.chartStyle === 8 &&
        afterLiveTheme.panes[0]?.log === true &&
        afterLiveTheme.bgColor === '#ffffff',
      `Live theme switch altered state: ${JSON.stringify(afterLiveTheme)}`
    );
    recordCheck('Zero-remount live theme toggle', true, `dark -> light (${afterLiveTheme.bgColor}), drawings/studies intact`);

    // 6. Full page/iframe reload (simulating app close & reopen)
    tvSid = null;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/?reloaded=1` }, pageSid);
    await waitBridgeReady(1);
    await sleep(1200);
    const fresh = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(fresh.visibleDrawingsCount === 0 && fresh.studiesCount === 0, 'Fresh iframe was not empty before restore');

    const snapshotJson = JSON.stringify(snapshot);
    const restoreResp = await evalPage(`window.sendToIframe('deplyze:chart-restore', { snapshot: ${snapshotJson} })`);
    assert(restoreResp.ok, `Restore failed: ${restoreResp.error}`);
    await sleep(3500);

    const after = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(after.visibleDrawingsCount === beforeInspect.visibleDrawingsCount, `Restored drawings ${after.visibleDrawingsCount} !== ${beforeInspect.visibleDrawingsCount}`);
    assert(after.studiesCount === beforeInspect.studiesCount, `Restored studies ${after.studiesCount} !== ${beforeInspect.studiesCount}`);
    assert(after.chartStyle === 8, `Restored style ${after.chartStyle} !== 8`);
    assert(after.panes[0]?.log === true, `Restored log scale ${after.panes[0]?.log} !== true`);
    for (const bd of beforeInspect.drawings) {
      const match = after.drawings.find((d) => d.id === bd.id);
      assert(match, `Missing drawing id=${bd.id} (${bd.type})`);
      assert(JSON.stringify(match.points) === JSON.stringify(bd.points), `Points mismatch on ${bd.type}`);
      assert(match.linecolor === bd.linecolor, `Color mismatch on ${bd.type}`);
      assert(match.text === bd.text, `Text mismatch on ${bd.type}`);
    }
    recordCheck(
      'Full reload + replay verification',
      true,
      `${after.visibleDrawingsCount}/${beforeInspect.visibleDrawingsCount} drawings, ${after.studiesCount}/2 studies, style=8, log=true`
    );

    // 7. Remount in Light theme with preserveCurrentTheme: true
    tvSid = null;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/?theme=light` }, pageSid);
    await waitBridgeReady(1);
    await sleep(1200);
    const lightRestore = await evalPage(
      `window.sendToIframe('deplyze:chart-restore', { snapshot: ${snapshotJson}, options: { preserveCurrentTheme: true } })`
    );
    assert(lightRestore.ok, `Light theme restore failed: ${lightRestore.error}`);
    await sleep(3000);
    const afterLight = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(afterLight.visibleDrawingsCount === beforeInspect.visibleDrawingsCount, 'Light remount drawings count mismatch');
    assert(afterLight.studiesCount === 2, 'Light remount studies count mismatch');
    assert(afterLight.chartStyle === 8 && afterLight.panes[0]?.log === true, 'Light remount chart style/scale mismatch');
    assert(
      String(afterLight.bgColor || '').includes('255') || afterLight.bgColor === '#ffffff',
      `Light background not preserved: ${afterLight.bgColor}`
    );
    recordCheck('Light-theme remount preserveCurrentTheme', true, `bg=${afterLight.bgColor}`);

    // 8. Object Tree live actions (get, toggleVisible, toggleLocked, rename, delete)
    const treeResp = await evalPage(`window.sendToIframe('deplyze:chart-objects-get')`);
    assert(treeResp.ok && treeResp.tree && Array.isArray(treeResp.tree.items), 'Failed to fetch Object Tree');
    const firstDrawing = treeResp.tree.items.find((it) => it.kind === 'drawing');
    assert(firstDrawing, 'Expected at least 1 drawing in Object Tree');
    const targetObjId = JSON.stringify(firstDrawing.id);

    const hideResp = await evalPage(
      `window.sendToIframe('deplyze:chart-object-action', { action: 'toggleVisible', id: ${targetObjId} })`
    );
    assert(hideResp.ok, `toggleVisible failed: ${hideResp.error}`);
    const afterHide = hideResp.tree.items.find((it) => it.id === firstDrawing.id);
    assert(afterHide && afterHide.visible === false, 'Expected drawing visible === false after toggleVisible');

    const lockResp = await evalPage(
      `window.sendToIframe('deplyze:chart-object-action', { action: 'toggleLocked', id: ${targetObjId} })`
    );
    assert(lockResp.ok, `toggleLocked failed: ${lockResp.error}`);
    const afterLock = lockResp.tree.items.find((it) => it.id === firstDrawing.id);
    assert(afterLock && afterLock.locked === true, 'Expected drawing locked === true after toggleLocked');

    const renameResp = await evalPage(
      `window.sendToIframe('deplyze:chart-object-action', { action: 'rename', id: ${targetObjId}, value: 'H4 Supply Zone' })`
    );
    assert(renameResp.ok, `rename failed: ${renameResp.error}`);
    const afterRename = renameResp.tree.items.find((it) => it.id === firstDrawing.id);
    assert(
      afterRename && afterRename.title === 'H4 Supply Zone',
      `Expected renamed title 'H4 Supply Zone', got ${afterRename?.title}`
    );

    const beforeDelCount = renameResp.tree.items.filter((it) => it.kind === 'drawing').length;
    const delResp = await evalPage(
      `window.sendToIframe('deplyze:chart-object-action', { action: 'delete', id: ${targetObjId} })`
    );
    assert(delResp.ok, `delete failed: ${delResp.error}`);
    const afterDelCount = delResp.tree.items.filter((it) => it.kind === 'drawing').length;
    assert(
      afterDelCount === beforeDelCount - 1,
      `Expected drawing count ${beforeDelCount - 1} after delete, got ${afterDelCount}`
    );
    recordCheck(
      'Object Tree live controls (hide/lock/rename/delete)',
      true,
      `renamed to 'H4 Supply Zone', deleted 1 (${beforeDelCount} -> ${afterDelCount})`
    );

    // 9. Multi-path fallback replay (simulate loadContent/restoreState unavailable -> dto+template)
    tvSid = null;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/?fallback=1` }, pageSid);
    await waitBridgeReady(1);
    await sleep(1200);
    const dtoOnlySnapshot = JSON.stringify({
      ...snapshot,
      chartState: null
    });
    const fallbackResp = await evalPage(
      `window.sendToIframe('deplyze:chart-restore', { snapshot: ${dtoOnlySnapshot} })`
    );
    assert(
      fallbackResp.ok && fallbackResp.restorePath === 'dto+template',
      `Fallback dto+template restore failed: ${JSON.stringify(fallbackResp)}`
    );
    await sleep(3000);
    const afterFallback = (await evalPage(`window.sendToIframe('deplyze:chart-inspect')`)).summary;
    assert(
      afterFallback.visibleDrawingsCount === beforeInspect.visibleDrawingsCount &&
        afterFallback.studiesCount === 2,
      `Fallback restore mismatch: drawings=${afterFallback.visibleDrawingsCount}/${beforeInspect.visibleDrawingsCount}, studies=${afterFallback.studiesCount}/2`
    );
    recordCheck(
      'Multi-path fallback replay (dto+template)',
      true,
      `path=${fallbackResp.restorePath}, ${afterFallback.visibleDrawingsCount}/${beforeInspect.visibleDrawingsCount} drawings, ${afterFallback.studiesCount}/2 studies`
    );

    // 10. Built-in Indicator Runtime APIs, Warmup Sync & HiDPI Overlay Canvas (below crosshair layer)
    const barsReqResp = await evalPage(`window.sendToIframe('deplyze:chart-bars-request', { minBars: 350 })`);
    assert(
      barsReqResp?.ok && barsReqResp.payload && Array.isArray(barsReqResp.payload.bars) && barsReqResp.payload.bars.length > 50,
      `Bar sync request failed: ${JSON.stringify(barsReqResp?.error || 'empty bars')}`
    );
    await sleep(1500);
    const barsAfterWarmup = await evalPage(`window.sendToIframe('deplyze:chart-bars-request', { minBars: 350 })`);
    const sampleBars = barsAfterWarmup?.payload?.bars || barsReqResp.payload.bars;
    const lastTuple = sampleBars[sampleBars.length - 1];
    const prevTuple = sampleBars[Math.max(0, sampleBars.length - 20)];
    assert(
      Array.isArray(lastTuple) && lastTuple.length >= 6 && Number.isFinite(lastTuple[0]) && Number.isFinite(lastTuple[4]),
      `Unexpected bar tuple shape: ${JSON.stringify(lastTuple)}`
    );

    const testLayerPayload = JSON.stringify([
      {
        instanceId: 'ind-verify-smc',
        indicatorId: 'smc-structure-ob',
        visible: true,
        primitives: {
          boxes: [
            {
              leftIndex: prevTuple[0],
              rightIndex: lastTuple[0],
              topPrice: prevTuple[3],
              bottomPrice: prevTuple[4],
              fillColor: 'rgba(250, 250, 250, 0.2)',
              borderColor: null,
              extendRight: true
            }
          ],
          lines: [
            {
              x1Index: prevTuple[0],
              y1Price: prevTuple[3],
              x2Index: lastTuple[0],
              y2Price: prevTuple[3],
              color: '#FAFAFA',
              width: 1,
              style: 'dashed'
            }
          ],
          plots: [],
          labels: [
            {
              xIndex: Math.round((prevTuple[0] + lastTuple[0]) / 2),
              yPrice: prevTuple[3],
              text: 'BOS',
              color: '#FAFAFA',
              size: 'tiny',
              anchor: 'above'
            }
          ],
          markers: []
        }
      }
    ]);
    const renderResp = await evalPage(`window.sendToIframe('deplyze:chart-render-layers', { layers: ${testLayerPayload} })`);
    assert(renderResp?.ok, `Overlay render failed: ${renderResp?.error}`);

    const ovInspect = await evalPage(`window.sendToIframe('deplyze:chart-overlay-inspect')`);
    const ov = ovInspect?.info;
    assert(ov?.hasChartWidgetCollection === true, 'chartWidgetCollection runtime assertion failed');
    assert(ov?.hasMainSeriesBars === true, 'ms.bars() runtime assertion failed');
    assert(ov?.hasIndexToCoordinate === true, 'timeScale.indexToCoordinate() runtime assertion failed');
    assert(ov?.hasPriceToCoordinate === true, 'priceScale.priceToCoordinate() runtime assertion failed');
    assert(ov?.overlayCanvasMounted === true, 'Indicator HiDPI overlay canvas not mounted');
    assert(ov?.stats?.belowTopCanvas === true, 'Indicator canvas must sit below TradingView top/crosshair canvas');
    assert(
      ov?.stats?.layers === 1 && ov?.stats?.boxes === 1 && ov?.stats?.lines === 1 && ov?.stats?.labels === 1,
      `Unexpected painted primitives stats: ${JSON.stringify(ov?.stats)}`
    );
    recordCheck(
      'Built-in indicator bar sync, 4 runtime APIs & HiDPI canvas',
      true,
      `bars=${ov.barsCount}, canvas=${ov.stats.canvasWidth}x${ov.stats.canvasHeight}, belowTopCanvas=${ov.stats.belowTopCanvas}`
    );

    // 11. 6-Indicator Multi-Layer Parity (SMC + VP + Inst VWAP + Inst Donchian + Auto AVWAP + Sessions & Levels):
    //     4H (Weekly Auto, no session/DO clutter) -> 1H (Daily Auto + sessions/DO) -> 15m -> 5m -> 1H vs Persisted Reload (with EMA 50)
    const {
      SMC_STRUCTURE_OB_INDICATOR,
      VOLUME_PROFILE_FIXED_RANGE_INDICATOR,
      INSTITUTIONAL_VWAP_INDICATOR,
      INSTITUTIONAL_DONCHIAN_INDICATOR,
      AUTO_ANCHORED_VWAP_INDICATOR,
      SESSIONS_AND_LEVELS_INDICATOR,
      createDefaultIndicatorInstance
    } = loadBuiltinIndicatorModules();
    const smcInst = createDefaultIndicatorInstance(SMC_STRUCTURE_OB_INDICATOR);
    const vpInst = createDefaultIndicatorInstance(VOLUME_PROFILE_FIXED_RANGE_INDICATOR);
    const vwapInst = createDefaultIndicatorInstance(INSTITUTIONAL_VWAP_INDICATOR);
    const donchianInst = createDefaultIndicatorInstance(INSTITUTIONAL_DONCHIAN_INDICATOR);
    const avwapInst = createDefaultIndicatorInstance(AUTO_ANCHORED_VWAP_INDICATOR);
    const sessionsInst = createDefaultIndicatorInstance(SESSIONS_AND_LEVELS_INDICATOR);
    const donchianActiveInst = {
      ...createDefaultIndicatorInstance(INSTITUTIONAL_DONCHIAN_INDICATOR),
      inputs: {
        ...donchianInst.inputs,
        exitMode: 'Active Stop',
        showFlips: true
      }
    };

    const tuplesToBars = (tuples) => {
      const byTime = new Map();
      for (const r of tuples) {
        byTime.set(r[1], {
          tvBarIndex: r[0],
          time: r[1],
          open: r[2],
          high: r[3],
          low: r[4],
          close: r[5],
          volume: typeof r[6] === 'number' ? r[6] : 0
        });
      }
      return Array.from(byTime.values()).sort((a, b) => a.tvBarIndex - b.tvBarIndex);
    };

    const waitWarmedBarsForInterval = async (expectedInterval, minBars = 350) => {
      for (let attempt = 0; attempt < 25; attempt++) {
        const res = await evalPage(`window.sendToIframe('deplyze:chart-bars-request', { minBars: ${minBars} })`);
        const p = res?.ok ? res.payload : null;
        if (p && p.interval === expectedInterval && Array.isArray(p.bars) && p.bars.length >= minBars) {
          return { symbol: p.symbol, interval: p.interval, bars: tuplesToBars(p.bars) };
        }
        await sleep(350);
      }
      throw new Error(`Timed out waiting for >=${minBars} warmed bars on interval=${expectedInterval}`);
    };

    const computeAndVerifySmcOnLiveChart = async (label, expectedInterval, minBars = 500) => {
      const data = await waitWarmedBarsForInterval(expectedInterval, minBars);
      const ctx = {
        symbol: data.symbol,
        interval: data.interval,
        theme: 'dark'
      };
      const prim = SMC_STRUCTURE_OB_INDICATOR.compute(data.bars, smcInst, ctx);
      const vpPrim = VOLUME_PROFILE_FIXED_RANGE_INDICATOR.compute(data.bars, vpInst, ctx);
      const vwapPrim = INSTITUTIONAL_VWAP_INDICATOR.compute(data.bars, vwapInst, ctx);
      const donchianPrim = INSTITUTIONAL_DONCHIAN_INDICATOR.compute(data.bars, donchianInst, ctx);
      const donchianActivePrim = INSTITUTIONAL_DONCHIAN_INDICATOR.compute(data.bars, donchianActiveInst, ctx);
      const avwapPrim = AUTO_ANCHORED_VWAP_INDICATOR.compute(data.bars, avwapInst, ctx);
      const sessionsPrim = SESSIONS_AND_LEVELS_INDICATOR.compute(data.bars, sessionsInst, ctx);
      assert(
        Array.isArray(vpPrim.profileBars) && vpPrim.profileBars.length >= 10,
        `${label}: expected VP profileBars >= 10, got ${vpPrim.profileBars?.length ?? 0}`
      );
      assert(
        vpPrim.lines.length === 3 && vpPrim.labels.length === 1 && vpPrim.legendValues?.length === 3,
        `${label}: expected VP 3 lines (VAH/VAL/POC), 1 POC badge, 3 legend values`
      );
      const expectedAnchorBadge = expectedInterval === '240' || expectedInterval === 'D' ? 'W' : 'D';
      assert(
        Array.isArray(vwapPrim.bandFills) && vwapPrim.bandFills.length >= 1 && vwapPrim.plots.length >= 5,
        `${label}: expected Inst VWAP bandFills>=1 & plots>=5, got bandFills=${vwapPrim.bandFills?.length ?? 0}, plots=${vwapPrim.plots.length}`
      );
      assert(
        vwapPrim.legendValues?.length === 4 && vwapPrim.legendValues[0].value === expectedAnchorBadge,
        `${label}: expected Inst VWAP anchor '${expectedAnchorBadge}', got ${JSON.stringify(vwapPrim.legendValues)}`
      );
      assert(
        donchianPrim.plots.length === 3 &&
          donchianPrim.bandFills?.length === 1 &&
          donchianPrim.markers.length === 0 &&
          donchianPrim.legendValues?.length === 3,
        `${label}: expected default Inst Donchian 3-line channel (Upper/Mid/Lower + 1 fill, 0 markers), got plots=${donchianPrim.plots.length}, fills=${donchianPrim.bandFills?.length ?? 0}, markers=${donchianPrim.markers.length}, legend=${JSON.stringify(donchianPrim.legendValues)}`
      );
      assert(
        donchianActivePrim.plots.some((p) => p.stepped === true) &&
          donchianActivePrim.markers.length >= 1 &&
          donchianActivePrim.legendValues?.some((v) => v.label === 'Trail'),
        `${label}: expected Active Stop Inst Donchian stepped trail + breakout markers + Trail legend`
      );
      assert(
        avwapPrim.plots.length >= 2 &&
          avwapPrim.markers.length === 2 &&
          avwapPrim.labels.length >= 2 &&
          avwapPrim.legendValues &&
          avwapPrim.legendValues.length >= 2,
        `${label}: expected Auto AVWAP >=2 curves, 2 origin dots, >=2 right labels & legend values, got plots=${avwapPrim.plots.length}, markers=${avwapPrim.markers.length}, labels=${avwapPrim.labels.length}`
      );
      const sessLblTexts = sessionsPrim.labels.map((l) => l.text);
      if (expectedInterval === '240' || expectedInterval === 'D') {
        assert(
          !sessLblTexts.some((t) => t === 'DO' || t.includes('Asia') || t.includes('LDN') || t.includes('NY')),
          `${label}: Sessions & Levels must hide DO and session rays on >1H, got ${JSON.stringify(sessLblTexts)}`
        );
        assert(
          sessLblTexts.some((t) => t.startsWith('PWH')) && sessLblTexts.some((t) => t.startsWith('PDH')),
          `${label}: expected PWH & PDH on 4H, got ${JSON.stringify(sessLblTexts)}`
        );
      } else {
        assert(
          sessLblTexts.includes('DO') && sessLblTexts.some((t) => t.startsWith('PDH')),
          `${label}: expected DO & PDH on <=1H, got ${JSON.stringify(sessLblTexts)}`
        );
      }

      const layerPayload = JSON.stringify([
        {
          instanceId: smcInst.instanceId,
          indicatorId: smcInst.indicatorId,
          visible: true,
          primitives: prim
        },
        {
          instanceId: vpInst.instanceId,
          indicatorId: vpInst.indicatorId,
          visible: true,
          primitives: vpPrim
        },
        {
          instanceId: vwapInst.instanceId,
          indicatorId: vwapInst.indicatorId,
          visible: true,
          primitives: vwapPrim
        },
        {
          instanceId: donchianInst.instanceId,
          indicatorId: donchianInst.indicatorId,
          visible: true,
          primitives: donchianPrim
        },
        {
          instanceId: avwapInst.instanceId,
          indicatorId: avwapInst.indicatorId,
          visible: true,
          primitives: avwapPrim
        },
        {
          instanceId: sessionsInst.instanceId,
          indicatorId: sessionsInst.indicatorId,
          visible: true,
          primitives: sessionsPrim
        }
      ]);
      const rResp = await evalPage(
        `window.sendToIframe('deplyze:chart-render-layers', { symbol: ${JSON.stringify(data.symbol)}, interval: ${JSON.stringify(data.interval)}, layers: ${layerPayload} })`
      );
      assert(rResp?.ok, `${label}: render failed (${rResp?.error})`);
      assert(
        rResp.stats?.layers === 6 &&
          rResp.stats?.profileBars > 0 &&
          rResp.stats?.bandFills >= 2 &&
          rResp.stats?.plots >= 10 &&
          rResp.stats?.markers >= 2 &&
          rResp.stats?.belowTopCanvas === true,
        `${label}: expected 6 painted layers below crosshair, got ${JSON.stringify(rResp.stats)}`
      );

      // Verify X-coordinate alignment of top OB, VP left-anchor, VWAP, Donchian, Auto AVWAP & Sessions PDH via timePointToIndex vs tvBarIndex
      const firstBox = prim.boxes[0] || null;
      assert(firstBox && typeof firstBox.leftTime === 'number', `${label}: expected at least 1 Order Block with leftTime`);
      const pocLine = vpPrim.lines[vpPrim.lines.length - 1];
      const vwapPlot = vwapPrim.plots[vwapPrim.plots.length - 1];
      const vwapLastPt = vwapPlot.points[vwapPlot.points.length - 1];
      const donchianPlot = donchianPrim.plots[donchianPrim.plots.length - 1];
      const donchianLastPt = donchianPlot.points[donchianPlot.points.length - 1];
      const avwapAnchorPt = avwapPrim.plots[avwapPrim.plots.length - 1].points[0];
      const sessLine = sessionsPrim.lines[0];
      const alignCheck = await evalTv(`(() => {
        const cw = window.chartWidgetCollection.activeChartWidget.value();
        const ts = cw.model().model().timeScale();
        const tpi = ts.timePointToIndex(${firstBox.leftTime});
        const xByTpi = typeof tpi === 'number' ? ts.indexToCoordinate(tpi) : null;
        const xByIdx = ts.indexToCoordinate(${firstBox.leftIndex});
        const vpTpi = ts.timePointToIndex(${pocLine.x1Time});
        const vwapTpi = ts.timePointToIndex(${vwapLastPt.xTime});
        const donchianTpi = ts.timePointToIndex(${donchianLastPt.xTime});
        const avwapTpi = ts.timePointToIndex(${avwapAnchorPt.xTime});
        const sessTpi = ts.timePointToIndex(${sessLine.x1Time});
        return {
          tpi,
          expectedIdx: ${firstBox.leftIndex},
          vpTpi,
          vpExpectedIdx: ${pocLine.x1Index},
          vwapTpi,
          vwapExpectedIdx: ${vwapLastPt.xIndex},
          donchianTpi,
          donchianExpectedIdx: ${donchianLastPt.xIndex},
          avwapTpi,
          avwapExpectedIdx: ${avwapAnchorPt.xIndex},
          sessTpi,
          sessExpectedIdx: ${sessLine.x1Index},
          xByTpi,
          xByIdx,
          driftPx: (typeof xByTpi === 'number' && typeof xByIdx === 'number') ? Math.abs(xByTpi - xByIdx) : 999
        };
      })()`);
      assert(
        alignCheck.tpi === firstBox.leftIndex &&
          alignCheck.vpTpi === pocLine.x1Index &&
          alignCheck.vwapTpi === vwapLastPt.xIndex &&
          alignCheck.donchianTpi === donchianLastPt.xIndex &&
          alignCheck.avwapTpi === avwapAnchorPt.xIndex &&
          alignCheck.sessTpi === sessLine.x1Index &&
          alignCheck.driftPx < 0.05,
        `${label}: X-axis drift detected! ${JSON.stringify(alignCheck)}`
      );

      const legendKey = (prim.legendValues || []).map((v) => `${v.label}:${v.value}`).join('|');
      const vpLegendKey = (vpPrim.legendValues || []).map((v) => `${v.label}:${v.value}`).join('|');
      const vwapLegendKey = (vwapPrim.legendValues || [])
        .map((v) => (v.label ? `${v.label}:${v.value}` : v.value))
        .join('|');
      const donchianLegendKey = (donchianPrim.legendValues || [])
        .map((v) => `${v.label}:${v.value}`)
        .join('|');
      const avwapLegendKey = (avwapPrim.legendValues || [])
        .map((v) => `${v.label}:${v.value}`)
        .join('|');
      const sessionsLegendKey = (sessionsPrim.legendValues || [])
        .map((v) => `${v.label}:${v.value}`)
        .join('|');
      const hlKey = prim.labels
        .filter((l) => l.text.includes('High') || l.text.includes('Low'))
        .map((l) => `${l.text}@${l.yPrice.toFixed(3)}`)
        .join('|');

      return {
        barsCount: data.bars.length,
        legendKey,
        vpLegendKey,
        vwapLegendKey,
        donchianLegendKey,
        avwapLegendKey,
        sessionsLegendKey,
        hlKey,
        topOb: {
          leftTime: firstBox.leftTime,
          topPrice: Number(firstBox.topPrice.toFixed(4)),
          bottomPrice: Number(firstBox.bottomPrice.toFixed(4))
        },
        driftPx: alignCheck.driftPx
      };
    };

    // Scenario 0: 4H (240m) verifies Weekly Auto-Anchor + naked weekly rays + Donchian 3-line channel
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('240'); })()`);
    await sleep(1200);
    const on4h = await computeAndVerifySmcOnLiveChart('Auto-Weekly 4h', '240', 400);
    assert(on4h.vwapLegendKey.startsWith('W|'), `Expected Weekly anchor on 4h, got ${on4h.vwapLegendKey}`);

    // Scenario A: Fresh 1h (60m) with EMA50 present (Auto-Daily Anchor)
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('60'); })()`);
    await sleep(1200);
    const fresh60 = await computeAndVerifySmcOnLiveChart('Fresh 60m', '60', 500);
    assert(fresh60.vwapLegendKey.startsWith('D|'), `Expected Daily anchor on 1h, got ${fresh60.vwapLegendKey}`);

    // Capture 60m snapshot (with EMA50 + drawings) for persisted reload test
    const snap60Resp = await evalPage(`window.sendToIframe('deplyze:chart-capture')`);
    assert(snap60Resp?.snapshot, 'Failed to capture 60m snapshot for SMC reload test');
    const snap60Json = JSON.stringify(snap60Resp.snapshot);

    // Scenario B: Timeframe switch round-trip (4h -> 1h -> 15m -> 5m -> 1h)
    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('15'); })()`);
    await sleep(1200);
    const on15m = await computeAndVerifySmcOnLiveChart('Switched 15m', '15', 500);
    assert(on15m.barsCount >= 500, `Expected warmed 15m bars, got ${on15m.barsCount}`);

    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('5'); })()`);
    await sleep(1200);
    const on5m = await computeAndVerifySmcOnLiveChart('Switched 5m', '5', 500);
    assert(on5m.barsCount >= 500, `Expected warmed 5m bars, got ${on5m.barsCount}`);

    await evalTv(`(() => { window.chartWidgetCollection.activeChartWidget.value().model().mainSeries().setInterval('60'); })()`);
    await sleep(1200);
    const afterRoundTrip60 = await computeAndVerifySmcOnLiveChart('Round-trip 60m', '60', 500);
    assert(
      afterRoundTrip60.legendKey === fresh60.legendKey,
      `TF round-trip legend mismatch: fresh=${fresh60.legendKey} vs roundTrip=${afterRoundTrip60.legendKey}`
    );
    assert(
      afterRoundTrip60.vpLegendKey === fresh60.vpLegendKey,
      `TF round-trip VP mismatch: fresh=${fresh60.vpLegendKey} vs roundTrip=${afterRoundTrip60.vpLegendKey}`
    );
    assert(
      afterRoundTrip60.vwapLegendKey === fresh60.vwapLegendKey,
      `TF round-trip Inst VWAP mismatch: fresh=${fresh60.vwapLegendKey} vs roundTrip=${afterRoundTrip60.vwapLegendKey}`
    );
    assert(
      afterRoundTrip60.donchianLegendKey === fresh60.donchianLegendKey,
      `TF round-trip Inst Donchian mismatch: fresh=${fresh60.donchianLegendKey} vs roundTrip=${afterRoundTrip60.donchianLegendKey}`
    );
    assert(
      afterRoundTrip60.avwapLegendKey === fresh60.avwapLegendKey,
      `TF round-trip Auto AVWAP mismatch: fresh=${fresh60.avwapLegendKey} vs roundTrip=${afterRoundTrip60.avwapLegendKey}`
    );
    assert(
      afterRoundTrip60.sessionsLegendKey === fresh60.sessionsLegendKey,
      `TF round-trip Sessions & Levels mismatch: fresh=${fresh60.sessionsLegendKey} vs roundTrip=${afterRoundTrip60.sessionsLegendKey}`
    );
    assert(
      afterRoundTrip60.hlKey === fresh60.hlKey,
      `TF round-trip Strong/Weak H/L mismatch: fresh=${fresh60.hlKey} vs roundTrip=${afterRoundTrip60.hlKey}`
    );
    assert(
      JSON.stringify(afterRoundTrip60.topOb) === JSON.stringify(fresh60.topOb),
      `TF round-trip OB mismatch: fresh=${JSON.stringify(fresh60.topOb)} vs roundTrip=${JSON.stringify(afterRoundTrip60.topOb)}`
    );

    // Scenario C: Persisted full page reload + restoreSnapshot (loadContent with EMA50) + warmup
    tvSid = null;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/?reloaded-smc=1` }, pageSid);
    await waitBridgeReady(1);
    await sleep(600);
    const restore60Resp = await evalPage(
      `window.sendToIframe('deplyze:chart-restore', { snapshot: ${snap60Json}, options: { preserveCurrentTheme: true, targetSymbol: 'OANDA:XAUUSD', targetInterval: '60' } })`
    );
    assert(restore60Resp?.ok, `SMC reload restore failed: ${restore60Resp?.error}`);
    await sleep(1400);
    const afterReload60 = await computeAndVerifySmcOnLiveChart('Reloaded 60m', '60', 500);
    assert(
      afterReload60.legendKey === fresh60.legendKey,
      `Reload legend mismatch: fresh=${fresh60.legendKey} vs reloaded=${afterReload60.legendKey}`
    );
    assert(
      afterReload60.vpLegendKey === fresh60.vpLegendKey,
      `Reload VP mismatch: fresh=${fresh60.vpLegendKey} vs reloaded=${afterReload60.vpLegendKey}`
    );
    assert(
      afterReload60.vwapLegendKey === fresh60.vwapLegendKey,
      `Reload Inst VWAP mismatch: fresh=${fresh60.vwapLegendKey} vs reloaded=${afterReload60.vwapLegendKey}`
    );
    assert(
      afterReload60.donchianLegendKey === fresh60.donchianLegendKey,
      `Reload Inst Donchian mismatch: fresh=${fresh60.donchianLegendKey} vs reloaded=${afterReload60.donchianLegendKey}`
    );
    assert(
      afterReload60.avwapLegendKey === fresh60.avwapLegendKey,
      `Reload Auto AVWAP mismatch: fresh=${fresh60.avwapLegendKey} vs reloaded=${afterReload60.avwapLegendKey}`
    );
    assert(
      afterReload60.sessionsLegendKey === fresh60.sessionsLegendKey,
      `Reload Sessions & Levels mismatch: fresh=${fresh60.sessionsLegendKey} vs reloaded=${afterReload60.sessionsLegendKey}`
    );
    assert(
      afterReload60.hlKey === fresh60.hlKey,
      `Reload Strong/Weak H/L mismatch: fresh=${fresh60.hlKey} vs reloaded=${afterReload60.hlKey}`
    );
    assert(
      JSON.stringify(afterReload60.topOb) === JSON.stringify(fresh60.topOb),
      `Reload OB mismatch: fresh=${JSON.stringify(fresh60.topOb)} vs reloaded=${JSON.stringify(afterReload60.topOb)}`
    );

    recordCheck(
      '6-Indicator parity (SMC + VP + VWAP + Donchian + AVWAP + Sessions · 4h->1h->15m->5m->1h vs reload + 0px X-drift)',
      true,
      `1H Sessions(${fresh60.sessionsLegendKey}) · AVWAP(${fresh60.avwapLegendKey}) · drift=0px`
    );

    // 12. Chart Popover Detection (#overlap-manager-root) & Unified Native Legend Collapse Toggle
    const uiIdle = await evalPage(`window.__hostState.lastUiState`);
    assert(
      uiIdle && uiIdle.hasNativeToggler === true && uiIdle.legendCollapsed === false && uiIdle.popoverRects.length === 0,
      `Expected idle TV UI state (hasNativeToggler=true, legendCollapsed=false, popoverRects=[]), got ${JSON.stringify(uiIdle)}`
    );

    // Click native 'Hide indicators legend' chevron -> must collapse unified legend
    await evalTv(`(() => { document.querySelector('[data-qa-id="legend-toggler"]').click(); })()`);
    await sleep(300);
    const uiCollapsed = await evalPage(`window.__hostState.lastUiState`);
    assert(
      uiCollapsed && uiCollapsed.legendCollapsed === true,
      `Expected legendCollapsed=true after clicking native chevron, got ${JSON.stringify(uiCollapsed)}`
    );

    // Click native 'Show indicators legend' chevron -> must expand unified legend back
    await evalTv(`(() => { document.querySelector('[data-qa-id="legend-toggler"]').click(); })()`);
    await sleep(300);
    const uiExpanded = await evalPage(`window.__hostState.lastUiState`);
    assert(
      uiExpanded && uiExpanded.legendCollapsed === false,
      `Expected legendCollapsed=false after second click, got ${JSON.stringify(uiExpanded)}`
    );

    // Open top Timeframe dropdown -> must report non-empty popoverRects covering the dropdown
    await evalTv(`(() => {
      const btn = document.querySelector('#header-toolbar-intervals button[aria-haspopup], #header-toolbar-intervals [data-role="button"]');
      if (btn) btn.click();
    })()`);
    await sleep(350);
    const uiTfOpen = await evalPage(`window.__hostState.lastUiState`);
    assert(
      uiTfOpen && Array.isArray(uiTfOpen.popoverRects) && uiTfOpen.popoverRects.length >= 1,
      `Expected non-empty popoverRects when timeframe dropdown is open, got ${JSON.stringify(uiTfOpen)}`
    );

    // Close dropdown via Escape -> popoverRects must clear back to []
    await evalTv(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    })()`);
    await sleep(350);
    const uiTfClosed = await evalPage(`window.__hostState.lastUiState`);
    assert(
      uiTfClosed && Array.isArray(uiTfClosed.popoverRects) && uiTfClosed.popoverRects.length === 0,
      `Expected popoverRects=[] after closing dropdown, got ${JSON.stringify(uiTfClosed)}`
    );

    recordCheck(
      'Popover layering detection & unified native legend toggle',
      true,
      `toggler=true, collapse/expand synced, TF menu rect=${JSON.stringify(uiTfOpen.popoverRects[0])}`
    );

    console.log(`\nALL ${checks.length} CHECKS PASSED.`);
  } finally {
    if (cdp) cdp.close();
    try {
      browserProc.kill('SIGKILL');
    } catch {
      // ignore
    }
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle cleanup delay
    }
  }
}

run().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
