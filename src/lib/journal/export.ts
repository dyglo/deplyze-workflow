import { isTauri } from '@tauri-apps/api/core';
import {
  exportJournalBundleZip,
  readImageBase64,
  saveTextExport,
  type BundleTextFile
} from '../cloud/api';
import {
  computePlaybookEdge,
  formatRMultiple,
  getDefaultGrades,
  type PlaybookEntry,
  type PlaybookState
} from '../playbook/store';
import {
  collectEntryAttachments,
  computeGradeBreakdown,
  computeRiskReward,
  computeSetupBreakdown,
  formatJournalPnl,
  isJournalTradeEntry
} from './helpers';

export type JournalExportFormat = 'csv' | 'json' | 'html' | 'zip';

export interface JournalExportResult {
  path: string | null;
  entriesCount: number;
  screenshotsCount: number;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getEntrySlotLabeledFilenames(
  entry: PlaybookEntry
): { label: string; filename: string }[] {
  const out: { label: string; filename: string }[] = [];
  const seen = new Set<string>();
  const slots = entry.timeframeScreenshots;
  const push = (label: string, filename: string | undefined) => {
    if (!filename || seen.has(filename)) return;
    seen.add(filename);
    out.push({ label, filename });
  };
  push('HTF', slots?.htf?.filename);
  push('MTF', slots?.mtf?.filename);
  push('LTF', slots?.ltf?.filename);
  for (const att of entry.attachments ?? []) {
    push('Chart', att.filename);
  }
  return out;
}

export function collectUniqueScreenshotFilenames(entries: PlaybookEntry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    for (const att of collectEntryAttachments(e)) {
      if (att.filename && !seen.has(att.filename)) {
        seen.add(att.filename);
        out.push(att.filename);
      }
    }
  }
  return out;
}

export function buildJournalCsv(entries: PlaybookEntry[]): string {
  const headers = [
    'Date',
    'Symbol',
    'Asset Category',
    'Direction',
    'Setup / Strategy',
    'Grade',
    'Outcome',
    'Net PnL (USD)',
    'R Multiple',
    'Planned R:R',
    'Entry Price',
    'Stop Loss',
    'Take Profit',
    'Trades Count',
    'Win Rate (%)',
    'Simulated',
    'Source',
    'Title',
    'Notes',
    'Screenshots'
  ];

  const rows: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const e of entries) {
    const rr = computeRiskReward(
      e.entryPrice,
      e.stopLoss,
      e.takeProfit,
      e.direction || 'long'
    );
    const rrText = rr.valid && rr.ratioText ? `1:${rr.ratioText}` : '';
    const shots = collectEntryAttachments(e)
      .map((a) => a.filename)
      .join('; ');

    const row = [
      e.date,
      e.symbol,
      e.assetCategory ?? '',
      e.direction ? (e.direction === 'long' ? 'Long' : 'Short') : '',
      e.setupType,
      e.grade,
      e.outcome,
      e.pnlUsd ?? '',
      e.rMultiple ?? '',
      rrText,
      e.entryPrice ?? '',
      e.stopLoss ?? '',
      e.takeProfit ?? '',
      e.tradesCount ?? 1,
      e.winRatePct ?? '',
      e.simulated ? 'Yes' : 'No',
      e.sourceKind ?? 'manual',
      e.title,
      e.notes,
      shots
    ];
    rows.push(row.map(escapeCsvCell).join(','));
  }

  // UTF-8 BOM ensures Excel opens Unicode symbols (—, ·, currency) cleanly
  return `\uFEFF${rows.join('\r\n')}`;
}

export function buildJournalJson(
  entries: PlaybookEntry[],
  state: PlaybookState,
  opts: {
    scopeLabel: string;
    embeddedScreenshots?: Record<string, string>;
  }
): string {
  const payload: Record<string, unknown> = {
    app: 'DeplyzeWorkflow',
    exportType: 'journal',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    scope: opts.scopeLabel,
    entriesCount: entries.length,
    defaultGrades: getDefaultGrades(state),
    strategyGrades: state.strategyGrades ?? {},
    customSetupTypes: state.customSetupTypes ?? [],
    dayOverrides: state.dayOverrides ?? {},
    entries
  };

  if (opts.embeddedScreenshots && Object.keys(opts.embeddedScreenshots).length > 0) {
    payload.screenshots = opts.embeddedScreenshots;
  }

  return JSON.stringify(payload, null, 2);
}

export function buildJournalHtmlReport(
  entries: PlaybookEntry[],
  state: PlaybookState,
  opts: {
    scopeLabel: string;
    imageSrcMap: Map<string, string>;
  }
): string {
  const trades = entries.filter((e) => isJournalTradeEntry(e));
  const notesOnly = entries.filter((e) => !isJournalTradeEntry(e));
  const edge = computePlaybookEdge(trades, { includeSimulated: true });
  const netPnl =
    Math.round(
      trades.reduce(
        (sum, e) =>
          sum + (typeof e.pnlUsd === 'number' && Number.isFinite(e.pnlUsd) ? e.pnlUsd : 0),
        0
      ) * 100
    ) / 100;
  const setupRows = computeSetupBreakdown(trades);
  const gradeRows = computeGradeBreakdown(trades, state);

  const renderShots = (entry: PlaybookEntry): string => {
    const labeled = getEntrySlotLabeledFilenames(entry);
    const items: string[] = [];
    for (const item of labeled) {
      const src = opts.imageSrcMap.get(item.filename);
      if (!src) continue;
      items.push(
        `<figure class="shot-card"><img src="${src}" alt="${escapeHtml(entry.symbol)} ${escapeHtml(item.label)}" /><figcaption>${escapeHtml(item.label)}</figcaption></figure>`
      );
    }
    return items.length > 0 ? `<div class="shots">${items.join('')}</div>` : '';
  };

  const gradeTableHtml =
    gradeRows.length === 0
      ? ''
      : `
      <h2>Performance by Grade</h2>
      <table>
        <thead>
          <tr><th>Grade</th><th>Description</th><th class="num">Trades</th><th class="num">W / L</th><th class="num">Win Rate</th><th class="num">Total R</th><th class="num">Net P&amp;L</th></tr>
        </thead>
        <tbody>
          ${gradeRows
            .map(
              (r) => `
              <tr>
                <td><span class="badge tone-${escapeHtml(r.tone)}">${escapeHtml(r.grade)}</span></td>
                <td class="muted">${escapeHtml(r.description || '—')}</td>
                <td class="num">${r.count}</td>
                <td class="num muted">${r.wins}W / ${r.losses}L</td>
                <td class="num">${r.winRatePct !== null ? `${r.winRatePct}%` : '—'}</td>
                <td class="num ${r.totalR !== null && r.totalR > 0 ? 'pos' : r.totalR !== null && r.totalR < 0 ? 'neg' : ''}">${r.totalR !== null ? escapeHtml(formatRMultiple(r.totalR)) : '—'}</td>
                <td class="num bold ${r.netPnl > 0 ? 'pos' : r.netPnl < 0 ? 'neg' : ''}">${escapeHtml(formatJournalPnl(r.netPnl))}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

  const setupTableHtml =
    setupRows.length === 0
      ? ''
      : `
      <h2>Performance by Strategy / Setup</h2>
      <table>
        <thead>
          <tr><th>Strategy / Setup</th><th class="num">Trades</th><th class="num">W / L</th><th class="num">Win Rate</th><th class="num">Total R</th><th class="num">Net P&amp;L</th></tr>
        </thead>
        <tbody>
          ${setupRows
            .map(
              (r) => `
              <tr>
                <td><strong>${escapeHtml(r.setupType)}</strong></td>
                <td class="num">${r.count}</td>
                <td class="num muted">${r.wins}W / ${r.losses}L</td>
                <td class="num">${r.winRatePct !== null ? `${r.winRatePct}%` : '—'}</td>
                <td class="num ${r.totalR !== null && r.totalR > 0 ? 'pos' : r.totalR !== null && r.totalR < 0 ? 'neg' : ''}">${r.totalR !== null ? escapeHtml(formatRMultiple(r.totalR)) : '—'}</td>
                <td class="num bold ${r.netPnl > 0 ? 'pos' : r.netPnl < 0 ? 'neg' : ''}">${escapeHtml(formatJournalPnl(r.netPnl))}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

  const renderEntryCard = (e: PlaybookEntry): string => {
    const rr = computeRiskReward(
      e.entryPrice,
      e.stopLoss,
      e.takeProfit,
      e.direction || 'long'
    );
    const rrStr = rr.valid && rr.ratioText ? `1:${rr.ratioText}R` : formatRMultiple(e.rMultiple);
    const pnlStr = typeof e.pnlUsd === 'number' ? formatJournalPnl(e.pnlUsd) : '';
    const pnlCls = (e.pnlUsd ?? 0) > 0 ? 'pos' : (e.pnlUsd ?? 0) < 0 ? 'neg' : '';
    const levels = [
      e.entryPrice != null ? `Entry ${e.entryPrice}` : '',
      e.stopLoss != null ? `SL ${e.stopLoss}` : '',
      e.takeProfit != null ? `TP ${e.takeProfit}` : '',
      rrStr ? `R:R ${rrStr}` : ''
    ]
      .filter(Boolean)
      .join(' · ');

    return `
      <article class="card">
        <div class="card-head">
          <div class="card-tags">
            <span class="sym">${escapeHtml(e.symbol)}</span>
            ${e.direction ? `<span class="dir ${e.direction}">${e.direction === 'long' ? 'Long' : 'Short'}</span>` : ''}
            <span class="badge">${escapeHtml(e.grade)}</span>
            ${e.setupType ? `<span class="tag">${escapeHtml(e.setupType)}</span>` : ''}
            ${e.simulated ? `<span class="tag">SIM</span>` : ''}
          </div>
          <div class="meta">
            ${pnlStr ? `<strong class="${pnlCls}">${escapeHtml(pnlStr)}</strong> · ` : ''}
            <span>${escapeHtml(e.outcome)}</span> · <span>${escapeHtml(e.date)}</span>
          </div>
        </div>
        <h3>${escapeHtml(e.title.trim() || `${e.symbol} Trade`)}</h3>
        ${levels ? `<div class="levels">${escapeHtml(levels)}</div>` : ''}
        ${e.notes.trim() ? `<p class="body">${escapeHtml(e.notes.trim())}</p>` : ''}
        ${renderShots(e)}
      </article>`;
  };

  const entriesHtml =
    trades.length === 0
      ? `<p class="muted">No trade entries in this selection.</p>`
      : trades.map(renderEntryCard).join('\n');

  const notesHtml =
    notesOnly.length === 0
      ? ''
      : `<h2>Saved Journal Notes (${notesOnly.length})</h2>${notesOnly.map(renderEntryCard).join('\n')}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DeplyzeWorkflow Trading Journal — ${escapeHtml(opts.scopeLabel)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #131722; background: #f8f9fb; margin: 0; padding: 32px 20px; line-height: 1.5; }
  .wrap { max-width: 920px; margin: 0 auto; }
  header { margin-bottom: 22px; padding-bottom: 14px; border-bottom: 1px solid #e0e3eb; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
  h1 { margin: 0 0 4px; font-size: 22px; letter-spacing: -0.02em; }
  .period { color: #6a6d78; font-size: 13px; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 16px 0 24px; }
  .stat { background: #fff; border: 1px solid #e0e3eb; border-radius: 10px; padding: 12px 14px; }
  .stat-k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #6a6d78; }
  .stat-v { font-size: 18px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #6a6d78; margin: 26px 0 10px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e0e3eb; border-radius: 10px; overflow: hidden; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { padding: 9px 12px; border-bottom: 1px solid #edf0f5; text-align: left; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #6a6d78; background: #fafbfd; }
  tr:last-child td { border-bottom: none; }
  .num { text-align: right; }
  .bold { font-weight: 700; }
  .pos { color: #15803d; }
  .neg { color: #be123c; }
  .muted { color: #6a6d78; }
  .card { background: #fff; border: 1px solid #e0e3eb; border-radius: 10px; padding: 14px 16px; margin-bottom: 12px; page-break-inside: avoid; }
  .card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 6px; flex-wrap: wrap; }
  .card-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sym { font-weight: 700; font-size: 13.5px; }
  .dir { padding: 1px 7px; border-radius: 5px; font-size: 11px; font-weight: 600; }
  .dir.long { background: #dcfce7; color: #166534; }
  .dir.short { background: #ffe4e6; color: #9f1239; }
  .badge, .tag { display: inline-block; padding: 1px 7px; border-radius: 5px; font-size: 11px; font-weight: 600; background: #eef1f7; color: #131722; }
  .badge.tone-emerald { background: #dcfce7; color: #166534; }
  .badge.tone-blue { background: #dbeafe; color: #1d4ed8; }
  .badge.tone-amber { background: #fef3c7; color: #92400e; }
  .badge.tone-rose { background: #ffe4e6; color: #9f1239; }
  .meta { font-size: 12.5px; color: #6a6d78; font-variant-numeric: tabular-nums; }
  .card h3 { margin: 0 0 4px; font-size: 15px; }
  .levels { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #525866; margin-bottom: 8px; }
  .body { margin: 0; font-size: 13.5px; white-space: pre-wrap; color: #2b303d; }
  .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; margin-top: 12px; }
  .shot-card { margin: 0; border: 1px solid #e0e3eb; border-radius: 8px; overflow: hidden; background: #fafbfd; }
  .shot-card img { width: 100%; display: block; }
  .shot-card figcaption { padding: 4px 8px; font-size: 11px; font-weight: 600; color: #6a6d78; border-top: 1px solid #edf0f5; }
  @media print { body { background: #fff; padding: 0; } .card, .stat, table { box-shadow: none; } }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>DeplyzeWorkflow Trading Journal</h1>
        <div class="period">${escapeHtml(opts.scopeLabel)}</div>
      </div>
      <div class="period">Exported ${escapeHtml(new Date().toISOString().slice(0, 10))}</div>
    </header>
    <section class="stats">
      <div class="stat"><div class="stat-k">Net P&amp;L</div><div class="stat-v ${netPnl > 0 ? 'pos' : netPnl < 0 ? 'neg' : ''}">${escapeHtml(formatJournalPnl(netPnl))}</div></div>
      <div class="stat"><div class="stat-k">Logged Trades</div><div class="stat-v">${trades.length}</div></div>
      <div class="stat"><div class="stat-k">Win Rate</div><div class="stat-v">${edge.winRatePct !== null ? `${edge.winRatePct}%` : '—'}</div></div>
      <div class="stat"><div class="stat-k">Total R</div><div class="stat-v">${edge.totalR !== null ? escapeHtml(formatRMultiple(edge.totalR)) : '—'}</div></div>
    </section>
    ${gradeTableHtml}
    ${setupTableHtml}
    <h2>Trade Entries (${trades.length})</h2>
    ${entriesHtml}
    ${notesHtml}
  </div>
</body>
</html>`;
}

export async function exportJournalData(params: {
  entries: PlaybookEntry[];
  state: PlaybookState;
  format: JournalExportFormat;
  includeScreenshots: boolean;
  scopeLabel: string;
}): Promise<JournalExportResult> {
  const { entries, state, format, includeScreenshots, scopeLabel } = params;
  const dateStamp = new Date().toISOString().slice(0, 10);
  const stem = `DeplyzeWorkflow-Journal-${dateStamp}`;
  const shotFilenames = includeScreenshots ? collectUniqueScreenshotFilenames(entries) : [];

  if (format === 'csv') {
    const csv = buildJournalCsv(entries);
    const path = await saveTextExport(`${stem}.csv`, csv, 'csv', 'Export Journal (CSV)');
    return { path, entriesCount: entries.length, screenshotsCount: 0 };
  }

  if (format === 'json') {
    const embedded: Record<string, string> = {};
    let loadedShots = 0;
    if (includeScreenshots && shotFilenames.length > 0) {
      for (const fn of shotFilenames) {
        const uri = await readImageBase64(fn);
        if (uri) {
          embedded[fn] = uri;
          loadedShots += 1;
        }
      }
    }
    const json = buildJournalJson(entries, state, {
      scopeLabel,
      embeddedScreenshots: loadedShots > 0 ? embedded : undefined
    });
    const path = await saveTextExport(`${stem}.json`, json, 'json', 'Export Journal (JSON)');
    return { path, entriesCount: entries.length, screenshotsCount: loadedShots };
  }

  if (format === 'html') {
    const imageSrcMap = new Map<string, string>();
    if (includeScreenshots && shotFilenames.length > 0) {
      for (const fn of shotFilenames) {
        const uri = await readImageBase64(fn);
        if (uri) imageSrcMap.set(fn, uri);
      }
    }
    const html = buildJournalHtmlReport(entries, state, { scopeLabel, imageSrcMap });
    const path = await saveTextExport(`${stem}.html`, html, 'html', 'Export Journal Report (HTML)');
    return { path, entriesCount: entries.length, screenshotsCount: imageSrcMap.size };
  }

  // ZIP bundle: journal.csv + journal.json + report.html (referencing screenshots/<fn>) + raw screenshot files
  if (!isTauri()) {
    // Web fallback: save standalone HTML with whatever is available
    const html = buildJournalHtmlReport(entries, state, {
      scopeLabel,
      imageSrcMap: new Map()
    });
    const path = await saveTextExport(`${stem}.html`, html, 'html', 'Export Journal Report (HTML)');
    return { path, entriesCount: entries.length, screenshotsCount: 0 };
  }

  const relImageMap = new Map<string, string>();
  for (const fn of shotFilenames) {
    relImageMap.set(fn, `screenshots/${encodeURIComponent(fn)}`);
  }

  const files: BundleTextFile[] = [
    { name: 'journal.csv', content: buildJournalCsv(entries) },
    { name: 'journal.json', content: buildJournalJson(entries, state, { scopeLabel }) },
    {
      name: 'report.html',
      content: buildJournalHtmlReport(entries, state, {
        scopeLabel,
        imageSrcMap: relImageMap
      })
    }
  ];

  const res = await exportJournalBundleZip(`${stem}.zip`, files, shotFilenames);
  return {
    path: res?.path ?? null,
    entriesCount: entries.length,
    screenshotsCount: res ? Math.max(0, res.fileCount - files.length) : 0
  };
}
