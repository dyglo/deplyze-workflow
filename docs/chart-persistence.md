# Chart Persistence Architecture & Maintenance Reference

> **Status:** Active (Implemented in `0.1.31`, stabilized in `0.1.32`–`0.1.33`, hardened with rolling history, fallback replay, Object Tree, cross-pane sync & AI Copilot canonical archive in `0.1.34`)  
> **Primary Files:** `src-tauri/src/lib.rs`, `src-tauri/src/workspace.rs`, `src/lib/chart/persistenceStore.ts`, `src/lib/chart/ObjectTreeCard.svelte`, `src/lib/Chart.svelte`, `src/lib/panels/TasksPanel.svelte`, `src/lib/panels/SettingsModal.svelte`, `src/lib/ai/actionBus.ts`, `server/src/ai/agent.ts`, `scripts/verify-chart-persistence.mjs`

---

## 1. How Capture and Replay Work

DeplyzeWorkflow embeds TradingView's free hosted widget (`https://s3.tradingview.com/tv.js` → `https://s.tradingview.com/widgetembed/`), which intentionally hardcodes `saveChartEnabled: false` and `is_authenticated: false`, and exposes zero `postMessage` APIs for drawings or user-added studies.

To make drawings, indicators, indicator settings, chart style, and price scale settings persist without changing the chart UI or datafeed, DeplyzeWorkflow uses Tauri v2's `WebviewWindowBuilder::initialization_script_for_all_frames` (`src-tauri/src/lib.rs`) — the same cross-origin frame-injection mechanism already used for `TV_LEGEND_OFFSET_SCRIPT`.

### End-to-End Lifecycle

```
[TradingView Iframe: s.tradingview.com/widgetembed/]
   │  TV_CHART_PERSISTENCE_SCRIPT (runs on document load inside iframe)
   │  1. Waits for window.chartWidgetCollection + mainSeries().bars().size() > 0
   │  2. Subscribes to zero-polling model change events:
   │     - dataSourceCollectionChanged()
   │     - sourcePropertiesChanged()
   │     - panesCollectionChanged()
   │     - onSymbolIntervalChanged()
   │     - undoHistory().onChange()
   │  3. Posts "deplyze:chart-bridge-ready" ───────────────────────────┐
   │                                                                   ▼
   │                                              [Host: src/lib/Chart.svelte]
   │                                              4. Loads saved snapshot from
   │                                                 persistenceStore.ts (RAM cache
   │                                                 or %APPDATA%/workspace/charts/<paneKey>.json)
   │  5. Receives "deplyze:chart-restore" ◄───────┘
   │     - Preserves active app theme (paneProperties / scalesProperties)
   │     - Aligns MainSeries symbol/interval with tabs.json if needed
   │     - Calls await cw.loadContent(stateToLoad, false)
   │       (automatically lazy-loads drawing-tool webpack chunks)
   │     - Re-applies candle/grid overrides (stripping mainSeriesProperties.style)
   │     - Re-attaches model event listeners if cm changed
   │
   │  6. User draws, adds indicators, pans/changes scale/style:
   │     - Model event fires "deplyze:chart-state-changed" ──────────────►
   │                                              7. Debounced (700ms, max-wait 3000ms)
   │                                                 + immediate flush on close / tab-group
   │                                                 switch / layout shrink / blur
   │  8. Receives "deplyze:chart-capture" ◄───────┘
   │     - Calls cw.state({ withData: false,
   │         skipLineToolsFromOtherSymbols: false, skipLineTools: false })
   │     - Replies "deplyze:chart-snapshot" ────────────────────────────►
   │                                              9. Saves atomically via Tauri IPC
   │                                                 chart_state_save -> workspace/charts/<paneKey>.json
```

### Zero-Remount Theme & Settings Updates
Previously, toggling Dark/Light theme or editing candle/grid settings in `SettingsModal.svelte` changed `optionsKey` in `Chart.svelte`, wiping `root.innerHTML = ''` and destroying all in-memory drawings/indicators.
- Now `theme` and `settings` are **excluded** from `optionsKey`.
- Live `theme` changes send `deplyze:chart-apply-theme` → `cwc.applyTheme(...)` + `cwc.applyOverrides(...)` **in place** without tearing down the iframe.
- Live `settings` changes send `deplyze:chart-apply-overrides` → `cwc.applyOverrides(...)` (always stripping `mainSeriesProperties.style` so user chart styles like Heikin Ashi, Bars, or Line are preserved).
- If the live bridge is unavailable, `Chart.svelte` captures a snapshot first and falls back to `fallbackRemountVersion += 1`.

### Multi-Path Fallback Hydration Chain (`0.1.34+`)
If a future TradingView bundle update breaks `cw.loadContent(...)`, `restoreSnapshot()` automatically falls through a 3-tier hydration chain without losing saved drawings or indicators:
1. **Primary (`loadContent`):** `await cw.loadContent(stateToLoad, false)` — restores full chart state (drawings, indicators, chart style, price scale, layout).
2. **Secondary (`restoreState`):** `await cm.restoreState(stateToLoad, false)` — restores directly through `ChartModel` if `ChartWidget.loadContent` changes.
3. **Tertiary (`dto+template`):** `await lineToolsSynchronizer.applyDTO(lineToolsDTO)` + `model.applyStudyTemplate(studyTemplate)` — independently restores all drawings and indicator templates from the v2 snapshot even if full-chart serialization breaks.

### Live Object Tree, Cross-Pane Sync & AI Copilot Synergy (`0.1.34+`)
- **Object Tree (`src/lib/chart/ObjectTreeCard.svelte` inside `TasksPanel.svelte`):** Mirrors TradingView's Object Tree directly inside the Tasks panel (below the Live Pre-Trade Guardrail). Every drawing and indicator on the active chart pane streams in real time via `deplyze:chart-objects-update`, supporting:
  - Per-object **Hide / Show** (eye icon) and **Lock / Unlock** (padlock icon)
  - Inline **Rename** (double-click or pencil button — updates `properties().childs().title`)
  - Click-to-**Select** on the live chart and 1-click **Delete**
  - Batch **Hide/Show all** and **Lock/Unlock all** drawings
  - All Object Tree mutations fire TradingView model events and auto-save cleanly across restarts.
- **Cross-Pane Symbol Drawing Sync (opt-in in Settings → Data & Backup):** When enabled (`syncDrawingsAcrossPanes`), drawing changes on one pane broadcast their serialized `lineToolsDTO` to sibling panes currently displaying the same symbol via `deplyze:chart-sync-drawings` → `lineToolsSynchronizer.applyDTO(...)` without reloading bars or interrupting indicators.
- **Vendor-Independent Canonical Archive + AI Copilot Synergy:** Every v2 snapshot stores a clean `canonical: { symbol, interval, drawings[], indicators[] }` structure alongside TradingView's raw state. `buildWorkspaceSnapshot()` (`src/lib/ai/actionBus.ts`) attaches `userChartObjects` for the active symbol, and `formatWorkspaceSnapshotForPrompt()` (`server/src/ai/agent.ts`) feeds exact user-drawn shapes, titles/labels, price coordinates/zones, visibility/locked flags, and indicators into AI Copilot prompts (e.g., *"Review my drawn supply zone and trendline on XAUUSD"*).

### Safety & Lifecycle Guards
- **Empty-Overwrite Protection (`Chart.svelte`):** Saves are blocked until initial restore finishes (`hasRestored === true`), and an existing non-empty snapshot (`snapshotHasCustomState`) is never overwritten by an empty snapshot unless `hadUserMutationAfterRestore === true`.
- **Svelte 4 → Svelte 5 Prop-Tracking Guard (`Chart.svelte`):** Because `App.svelte` uses Svelte 4 reactivity and mutates `tabsState` on live `quoteUpdate` ticks, reading raw `$props()` like `paneId` directly inside `Chart.svelte`'s mount `$effect` causes Svelte 5 to tear down and recreate every TradingView iframe every ~2 seconds. Always read `paneId`, `theme`, and `settings` via `untrack(...)` inside the mount `$effect` and rely solely on the memoized `$derived` `optionsKey`.
- **Clean-Chart Skip & Settle Window:** Default/empty snapshots (`drawingsCount === 0 && studiesCount === 0 && chartStyle === 1 && !hasCustomScale`) skip calling `cw.loadContent(...)` on mount so untouched charts never flash a loading spinner, and `TV_CHART_PERSISTENCE_SCRIPT` suppresses post-`loadContent` async hydration events for `3000ms`.
- **Graceful Shutdown & Navigation Flushes (`App.svelte`, `tabs.ts`):**
  - Tauri `onCloseRequested` intercepts window close, calls `flushAllCharts(1500)`, then closes cleanly.
  - `selectGroup()`, `closeTab()`, and layout shrinks in `updateLayout()` flush active charts via `flushAllCharts(350)` before unmounting panes.
  - `seedTabPanes()` and `normalizePanes()` in `src/lib/tabs/tabs.ts` preserve pane metadata beyond the shrunk layout count (`MAX_PANE_SLOTS = 8`) so shrinking `4-grid -> 1-single -> 4-grid` restores panes `1..3`.
  - `reopenClosedTab()` preserves the closed tab's original `id` (if unused) so its persisted chart snapshots re-attach automatically.

---

## 2. Internal TradingView Dependencies & Tested Build

### Tested TradingView Build (Verified Live)
- **Script Loader:** `https://s3.tradingview.com/tv.js` (`21,309` bytes)
- **Widget Host:** `https://s.tradingview.com/widgetembed/` (`89,605` bytes)
- **Tested `window.BUILD_TIME`:** `2026-11-30T20:34:17` (also verified against `2026-11-27T19:46:09`)
- **Observed Production Bundles:** `embed_advanced_chart.003bc3bc9552e68c822c.js`, `23433.b871c71890bd8ce9f2d8.js` (and prior `23433.51b40f72701f58bbdde6.js`)

### Exact Internal Symbols Used by `TV_CHART_PERSISTENCE_SCRIPT`

| Internal Symbol / Method | Owner | Purpose |
| :--- | :--- | :--- |
| `window.chartWidgetCollection` | Global (`cwc`) | Root chart collection inside `widgetembed/` iframe |
| `cwc.activeChartWidget.value()` | `ChartWidgetCollection` | Retrieves active `ChartWidget` (`cw`) |
| `cw.hasModel()` | `ChartWidget` | Boot guard — prevents `Value is null` throw when calling `cw.model()` early |
| `cw.model()` | `ChartWidget` | Returns `ChartUndoModel` (`model`) |
| `model.model()` | `ChartUndoModel` | Returns inner `ChartModel` (`cm`) |
| `model.mainSeries()` | `ChartUndoModel` | Returns primary series (`ms`) for `symbol()`, `interval()`, `bars().size()`, `properties().childs().style.value()` |
| `cw.state({ withData: false, skipLineToolsFromOtherSymbols: false, skipLineTools: false })` | `ChartWidget` | Serializes all panes, drawings (across all symbols), studies + inputs/styles, chart style, price scale, and properties |
| `cw.loadContent(stateToLoad, false)` | `ChartWidget` | Primary full-state hydration + lazy-loads drawing-tool webpack chunks |
| `cm.restoreState(stateToLoad, false)` | `ChartModel` | Secondary fallback hydration path if `cw.loadContent` changes |
| `cw.lineToolsSynchronizer()` (`getDTO` / `applyDTO`) | `ChartWidget` | Tertiary drawing fallback hydration + live cross-pane drawing sync |
| `model.studyTemplate()` / `model.applyStudyTemplate()` | `ChartUndoModel` | Tertiary indicator fallback capture & hydration |
| `pane.dataSources()` / `model.selection()` / `model.removeSource()` | `ChartUndoModel` | Powers Object Tree live inspection, selection, visibility, lock, rename, and delete |
| `cwc.applyTheme(...)` | `ChartWidgetCollection` | Switches dark/light theme in-place without reloading the iframe |
| `cwc.applyOverrides(...)` | `ChartWidgetCollection` | Applies candle/grid property overrides without reloading |
| `cm.properties().childs().paneProperties.state()` & `.scalesProperties.state()` | `ChartModel` | Reads active theme background/grid/scale properties when `preserveCurrentTheme: true` is active |
| `cm.theme()` / `cm.getThemeNameIfStdTheme()` | `ChartModel` | Reads base theme sub-objects (`mainSourceProperties`, `sessions`) and current standard theme name |
| `cm.dataSourceCollectionChanged()` | `ChartModel` | Event: drawing or study added/removed |
| `cm.sourcePropertiesChanged()` | `ChartModel` | Event: drawing/study/series style, text, or input edited |
| `cm.panesCollectionChanged()` | `ChartModel` | Event: indicator sub-pane added/removed |
| `cm.onSymbolIntervalChanged()` | `ChartModel` | Event: symbol or timeframe changed inside chart |
| `model.undoHistory().onChange()` | `ChartUndoModel` | Event: drawing moved/resized, scale toggled, chart style changed |
| `window.BUILD_TIME` | Global | Reported in bridge ready payload and saved snapshots for diagnostics |

---

## 3. Saved File Format & Disk Locations

### Disk Paths (Windows)
- **Per-pane chart snapshots:**  
  `%APPDATA%\com.deplyze.workflow\workspace\charts\<paneKey>.json`  
  *(where `<paneKey>` is sanitized from `paneId`, e.g. `tab-abc123-slot-0.json`, max 96 ASCII `[A-Za-z0-9_-]` chars)*
- **Rolling per-pane version history (last 8 non-empty saves):**  
  `%APPDATA%\com.deplyze.workflow\workspace\charts\.history\<paneKey>\<timestampMs>-<seq>.json`  
  *(restorable in 1 click from **Settings → Data & Backup → Rollback** via `chart_state_history_list` / `chart_state_history_load`)*
- **Persistence preference & kill-switch:**  
  `%APPDATA%\com.deplyze.workflow\workspace\chart_persistence_prefs.json`
- **Fast synchronous UI cache/meta (`localStorage`):**  
  - `deplyzeworkflow-chart-persistence-enabled` (`"true"` | `"false"`)
  - `deplyzeworkflow-chart-sync-panes` (`"true"` | `"false"`)
  - `deplyzeworkflow-chart-persistence-meta` (`{ lastSavedAt, lastSavedPaneId, lastSavedSummary }`)

### Upgrade, Cloud Sync & Backup Behavior
- **NSIS Upgrades (`src-tauri/windows/installer.nsi`):** Upgrading to a newer version overwrites the app binary in place without uninstalling (`PageReinstall`), preserving `%APPDATA%\com.deplyze.workflow\workspace\` completely.
- **Cloud Auto-Sync & Zip Backup (`src-tauri/src/cloud.rs`):** `ALLOWED_ROOTS = &["notes", "ai", "workspace"]` recursively syncs and zips all subdirectories under `workspace/` (ignoring `*.tmp`), so `workspace/charts/*.json`, `.history/`, and `chart_persistence_prefs.json` are automatically backed up and restored.
- **Atomic Writes (`src-tauri/src/workspace.rs`):** Writes go through `SAVE_LOCK` + `.tmp` + `fs::rename` (`chart_state_load`, `chart_state_save`, `chart_state_delete`, `chart_state_list`, `chart_state_history_list`, `chart_state_history_load`).

### Snapshot JSON Schema (`schemaVersion: 2`, backwards-compatible with `v1`)
```json
{
  "schemaVersion": 2,
  "capturedAt": 1796116980000,
  "symbol": "OANDA:XAUUSD",
  "interval": "D",
  "themeName": "dark",
  "chartStyle": 8,
  "hasCustomScale": true,
  "buildTime": "2026-11-30T20:34:17",
  "drawingsCount": 5,
  "studiesCount": 2,
  "chartState": { "panes": [], "timeScale": {}, "chartProperties": {}, "version": 3 },
  "lineToolsDTO": { "sources": [["id", {}]], "groups": [] },
  "studyTemplate": { "panes": [] },
  "canonical": {
    "symbol": "OANDA:XAUUSD",
    "interval": "D",
    "drawings": [
      {
        "id": "abc123",
        "type": "LineToolRectangle",
        "toolLabel": "Rectangle",
        "title": "H4 Supply Zone",
        "text": "OB",
        "symbol": "OANDA:XAUUSD",
        "visible": true,
        "locked": false,
        "color": "#22c55e",
        "points": [{ "time": 1732924800, "price": 3695.5 }, { "time": 1733011200, "price": 3668.0 }]
      }
    ],
    "indicators": [
      { "id": "stu1", "name": "EMA (50, close)", "shortName": "EMA", "paneIndex": 0, "visible": true }
    ]
  }
}
```

---

## 4. How to Turn Persistence Off

1. **In the App UI:** Open **Settings** → **Data & Backup** → under **Chart Persistence**, uncheck **"Save drawings, indicators & chart state"**.
   - Takes effect immediately, stops capturing/restoring snapshots, and persists the off-state to `chart_persistence_prefs.json` and `localStorage`.
   - Existing `.json` files in `workspace/charts/` are left intact on disk in case you turn persistence back on later.
2. **Outside the UI (Config Override):** Set `"enabled": false` in `%APPDATA%\com.deplyze.workflow\workspace\chart_persistence_prefs.json` (and set `localStorage['deplyzeworkflow-chart-persistence-enabled'] = 'false'` in DevTools if already open).

---

## 5. Investigation Evidence Summary

Five parallel investigation tracks tested every possible persistence route empirically before implementation:

| Track | What Was Tested | Hard Evidence / Outcome |
| :--- | :--- | :--- |
| **1. Native `widgetembed/` Storage & Flags** | Live inspection of all 25 TradingView embed bundles + persistent-profile headless Chrome restart tests (`use_localstorage_for_settings`, `save_chart_properties_to_local_storage`, `header_saveload`, `study_templates`, `doNotStoreSettings`). | **FAILED:** `save_chart_properties_to_local_storage` is already on by default; `header_saveload`/`study_templates` crash the top toolbar (`TypeError` in `19630.*.js`); `LineToolsSynchronizer` aborts whenever `!window.is_authenticated \|\| layoutId === ""`; `tv.js` forces `defStyle = 1` on every mount. After restart, `lineTools=0`, `studies=0`, `style=1`, `log=false`. |
| **2. Exposed Interfaces & `postMessage`** | Live inspection of `tv.js`, `embed-widget-advanced-chart.js`, and `tv-wc-bridge` v1 (`wc: 1`) + CDP probing of all inbound/outbound messages. | **PARTIAL:** Exposed IPC has zero drawing read/write APIs and zero read APIs for user-edited indicators/scale. (`embed-widget-advanced-chart.js` also silently drops `overrides`/`enabled_features` and crashes on object `studies_overrides`.) `tv-wc-bridge` v1 enables live theme switching, but cannot read/restore drawings across restarts. |
| **3. WebView2 Storage & App Lifecycle** | Read-only LevelDB/SQLite forensics of `EBWebView\Default`, NSIS `installer.nsi` audit, and full Svelte/Tauri teardown audit. | **INFRASTRUCTURE ONLY:** WebView2 does *not* wipe storage (`s.tradingview.com` had 20 preference keys surviving since `2026-11-23`), and NSIS upgrades preserve both `$APPDATA` and `$LOCALAPPDATA`. Found 5 app teardown/ID bugs (tab group switch unmount, theme/settings remount, `seedTabPanes` deleting shrunk panes, `reopenClosedTab` minting new IDs, missing close flush). |
| **4. Frame-Injection Capture & Replay** | Live CDP `Page.addScriptToEvaluateOnNewDocument` proof-of-concept on `s.tradingview.com/widgetembed/` (mirroring `lib.rs` `initialization_script_for_all_frames`). | **SUCCEEDED (100%):** Captured 7 drawings (including real mouse/hotkey shapes), EMA 50 + RSI 14, Heikin Ashi (`8`), and Log scale (~27 KB JSON), destroyed & reloaded the page/iframe, and restored 7/7 drawings, 2/2 studies, style, scale, multi-symbol isolation, and live dark↔light theme switching in ~340ms. |
| **5. Alternative Surfaces & ToS Audit** | Live HTTP header checks + guest tests on `tradingview.com/chart/`, repo datafeed audit, and TradingView `policies/` legal audit. | `tradingview.com/chart/` sends `frame-ancestors 'none'`, requires login, caps Free tier at 2 indicators / 1 layout + ads, and breaks Svelte overlays via WebView2 HWND airspace. Self-hosted Advanced Charts requires a company/desktop license + streaming/equities datafeed; `klinecharts` changes the chart surface. Option A was explicitly chosen by the user. |

---

## 6. Terms of Use Caveat

By selecting **Option A**, this persistence bridge uses `initialization_script_for_all_frames` inside `https://s.tradingview.com/widgetembed/` to invoke TradingView's internal `window.chartWidgetCollection` methods (`state()`, `loadContent()`, `applyTheme()`, `applyOverrides()`) that are not part of TradingView's public widget API.

- Under TradingView's published Terms of Use (`tradingview.com/policies/`):
  - **§2:** TradingView gives no backward-compatibility guarantee for internal/widget behavior and can change bundles at any time without notice.
  - **§3 & §4:** Content/widgets are licensed for display-only use without unauthorized modification, derivative works, or unapproved commercial usage.
  - **§12(a), §12(b), §12(e):** Prohibits accessing/deriving non-public interfaces, data structures, or models, circumventing feature limits (`saveChartEnabled: false`), or distributing software that does so.
- This is strictly a client-side local persistence bridge (no credential spoofing, paywall bypass, or extra TradingView server requests), and the user explicitly accepted this ToS/maintenance tradeoff over switching to a different chart surface or licensing Advanced Charts.

---

## 7. Runbook: When TradingView Changes Its Code

### Step 1 — Confirm TradingView Changed Something
1. Check **Settings → Data & Backup → Chart Persistence**:
   - Look for `Error` status or `Waiting for chart…` stuck after the chart loads.
   - Typical symptom: `TradingView chartWidgetCollection not found after 30s` (`GRAPH_UNAVAILABLE`), `ChartWidget.state() method unavailable`, or `ChartWidget.loadContent() method unavailable`.
   - Status and any error details are shown exclusively inside **Settings → Data & Backup**.
2. Run the repeatable automated verification script from the repo root:
   ```powershell
   npm run verify:chart-persistence
   ```
   - If the failure is caused by an upstream TradingView bundle change, this script will fail cleanly on the exact broken capability (e.g., `Bridge handshake`, `Capture snapshot`, `Full reload + replay`, or `Zero-remount live theme toggle`) and print the live `BUILD_TIME` and error details.

### Step 2 — Find What Changed in TradingView's Bundle
1. Fetch the live `https://s3.tradingview.com/tv.js` and `https://s.tradingview.com/widgetembed/` HTML to inspect the new `window.BUILD_TIME` and hashed `embed_advanced_chart.<hash>.js` / `23433.<hash>.js` bundle URLs.
2. Open headless Chrome/Edge with DevTools or a quick CDP snippet (reusing `scripts/verify-chart-persistence.mjs` as a template) attached to the `s.tradingview.com` iframe target:
   - Check whether `window.chartWidgetCollection` moved or was renamed (search the new `embed_advanced_chart.*.js` bundle for `ChartWidgetCollection`, `saveChartEnabled`, `publishedChartsEnabled`).
   - If `cwc` exists, inspect `Object.getOwnPropertyNames(Object.getPrototypeOf(cw))` and `Object.getOwnPropertyNames(Object.getPrototypeOf(cwc))` to see if `state`, `loadContent`, `applyTheme`, `applyOverrides`, `activeChartWidget`, `hasModel`, or `model` changed signatures or names.
   - If `cw.loadContent` changed, inspect `ChartModel.restoreState` and `lineToolsSynchronizer` (`getDTO` / `applyDTO`) in `23433.*.js` as fallback hydration paths.
   - Check `window.BUILD_TIME` and `chartState` schema (`panes`, `sources`, `chartProperties`, `version`) for any new required fields.

### Step 3 — Fix `TV_CHART_PERSISTENCE_SCRIPT` Safely
1. Update `TV_CHART_PERSISTENCE_SCRIPT` in `src-tauri/src/lib.rs` (remember: keep the `r##"..."##` raw string delimiter so `"#hex"` color strings never break compilation).
2. Keep existing saved user files in `%APPDATA%\com.deplyze.workflow\workspace\charts\*.json` **backwards compatible**:
   - Do not break parsing of `schemaVersion: 1` snapshots; if TradingView changed the inner `chartState` schema, normalize/upgrade `stateToLoad` inside `restoreSnapshot()` rather than invalidating saved user drawings.
3. Update `scripts/verify-chart-persistence.mjs` ONLY if the test setup itself (e.g., programmatic study/drawing helper in step 2 of the test) relied on an internal TradingView helper that changed.

### Step 4 — Verify the Fix End-to-End
Run the full verification suite before releasing:
```powershell
npm run verify:chart-persistence; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cargo check --manifest-path src-tauri/Cargo.toml; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
Then verify manually in the desktop app (`npm run tauri:dev` or built binary):
1. Draw multiple tools (Trendline, Horizontal Line, Rectangle, Text, Fib) + add 2 indicators with custom settings + change chart style/log scale.
2. Check **Settings → Data & Backup** shows **Working** and a fresh **Last saved** timestamp.
3. Toggle Light/Dark theme, switch layouts (`1-single` ↔ `2-vertical` ↔ `4-grid`), switch tabs and tab groups, close and reopen the app — confirm every drawing, indicator, and chart setting comes back intact.
4. Update the tested `window.BUILD_TIME` and bundle hashes in Section 2 of this document.
