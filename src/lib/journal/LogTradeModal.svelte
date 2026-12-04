<script lang="ts">
  import { onMount } from 'svelte';
  import ImageLightbox from '../panels/ImageLightbox.svelte';
  import {
    deleteImageFile,
    getImageUrl,
    saveImageFromBlob
  } from '../notes/api';
  import type { NoteAttachment } from '../notes/types';
  import {
    DEFAULT_SETUP_TYPES,
    addCustomSetupType,
    clearJournalDayOverride,
    deletePlaybookEntry,
    getGradesForStrategy,
    inferGradeTone,
    isImageReferencedByPlaybook,
    setJournalDayOverride,
    upsertPlaybookEntry,
    type GradeDefinition,
    type JournalDayOverride,
    type JournalDayStatus,
    type JournalDirection,
    type JournalTimeframeScreenshots,
    type PlaybookEntry,
    type PlaybookGrade,
    type PlaybookOutcome,
    type PlaybookState
  } from '../playbook/store';
  import SymbolIcon from '../watchlist/SymbolIcon.svelte';
  import { makeWorkspaceId } from '../workspace/storage';
  import {
    DAY_SHORT,
    JOURNAL_ASSET_CATALOG,
    MONTH_SHORT,
    cleanChartSymbol,
    collectEntryAttachments,
    computeRiskReward,
    formatJournalPnl,
    formatPriceDelta
  } from './helpers';

  interface Props {
    theme: 'dark' | 'light';
    dateIso: string; // YYYY-MM-DD
    dayTrades: PlaybookEntry[];
    dayNotes: PlaybookEntry[];
    dayOverride?: JournalDayOverride;
    initialTradeId: string | null; // null = create new trade or edit first if none specified
    allSetupTypes: string[];
    playbookState: PlaybookState;
    imagesDir: string;
    activeSymbol: string;
    gradeConfigOpen?: boolean;
    onConfigureGrades?: (strategyName: string) => void;
    onClose: () => void;
  }

  let {
    theme,
    dateIso,
    dayTrades,
    dayNotes,
    dayOverride = undefined,
    initialTradeId,
    allSetupTypes,
    playbookState,
    imagesDir,
    activeSymbol,
    gradeConfigOpen = false,
    onConfigureGrades,
    onClose
  }: Props = $props();

  type SlotKey = 'htf' | 'mtf' | 'ltf';

  let modalStatus = $state<JournalDayStatus>('traded');
  let selectedTradeId = $state<string | null>(null);
  let assetSearch = $state('');
  let assetCategory = $state('');
  let assetDropdownOpen = $state(false);
  let direction = $state<JournalDirection>('long');
  let entryStr = $state('');
  let slStr = $state('');
  let tpStr = $state('');
  let pnlStr = $state('');
  let tradesStr = $state('1');
  let winRateStr = $state('100');
  let setupType = $state(DEFAULT_SETUP_TYPES[0]);
  let grade = $state<PlaybookGrade>('A+');
  let notesStr = $state('');
  let draftSlots = $state<JournalTimeframeScreenshots>({ htf: null, mtf: null, ltf: null });
  let sourceKind = $state<'manual' | 'note' | 'ai' | 'paper'>('manual');
  let sourceNoteId = $state<string | undefined>(undefined);
  let simulated = $state(false);
  let dragSlot = $state<SlotKey | null>(null);
  let customSetupOpen = $state(false);
  let customSetupDraft = $state('');
  let noteImportedBanner = $state<string | null>(null);

  let assetWrapEl: HTMLDivElement | undefined = $state();
  let fileInputs: Record<SlotKey, HTMLInputElement | undefined> = {
    htf: undefined,
    mtf: undefined,
    ltf: undefined
  };

  let lightboxState = $state<{ attachments: NoteAttachment[]; index: number; label: string } | null>(
    null
  );

  const dateSubtitle = $derived.by(() => {
    const [y, m, d] = dateIso.split('-').map(Number);
    if (!y || !m || !d) return dateIso;
    const dt = new Date(y, m - 1, d);
    return `${DAY_SHORT[dt.getDay()]}, ${MONTH_SHORT[m - 1]} ${d}, ${y}`;
  });

  const rr = $derived(computeRiskReward(entryStr, slStr, tpStr, direction));

  const strategyGrades = $derived(getGradesForStrategy(playbookState, setupType));

  const displayGrades = $derived.by((): (GradeDefinition & { legacy?: boolean })[] => {
    const list: (GradeDefinition & { legacy?: boolean })[] = strategyGrades.map((g) => ({ ...g }));
    const cur = grade.trim();
    if (cur && !list.some((g) => g.label.toLowerCase() === cur.toLowerCase())) {
      list.push({
        id: `legacy-${cur}`,
        label: cur,
        description: 'Preserved grade from existing entry',
        tone: inferGradeTone(cur),
        legacy: true
      });
    }
    return list;
  });

  const activeGradeDef = $derived(
    displayGrades.find((g) => g.label.toLowerCase() === grade.trim().toLowerCase()) ?? null
  );

  const chartCount = $derived(
    [draftSlots.htf, draftSlots.mtf, draftSlots.ltf].filter(Boolean).length
  );

  const filteredAssets = $derived.by(() => {
    const q = assetSearch.trim().toLowerCase();
    return JOURNAL_ASSET_CATALOG.filter(
      (item) =>
        !q ||
        item.symbol.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
    );
  });

  function loadTradeIntoForm(tr: PlaybookEntry) {
    selectedTradeId = tr.id;
    assetSearch = tr.symbol || '';
    assetCategory = tr.assetCategory || '';
    direction = tr.direction || ((tr.pnlUsd ?? 0) < 0 ? 'short' : 'long');
    entryStr = tr.entryPrice !== null && tr.entryPrice !== undefined ? String(tr.entryPrice) : '';
    slStr = tr.stopLoss !== null && tr.stopLoss !== undefined ? String(tr.stopLoss) : '';
    tpStr = tr.takeProfit !== null && tr.takeProfit !== undefined ? String(tr.takeProfit) : '';
    pnlStr = tr.pnlUsd !== null && tr.pnlUsd !== undefined ? String(tr.pnlUsd) : '';
    tradesStr = String(tr.tradesCount ?? 1);
    winRateStr =
      tr.winRatePct !== null && tr.winRatePct !== undefined
        ? String(tr.winRatePct)
        : tr.outcome === 'Loss'
          ? '0'
          : '100';
    setupType = tr.setupType || allSetupTypes[0] || DEFAULT_SETUP_TYPES[0];
    grade = tr.grade || 'A+';
    notesStr = tr.notes || '';
    sourceKind = tr.sourceKind ?? 'manual';
    sourceNoteId = tr.sourceNoteId;
    simulated = Boolean(tr.simulated);

    const existingSlots = tr.timeframeScreenshots;
    if (existingSlots) {
      draftSlots = {
        htf: existingSlots.htf ?? null,
        mtf: existingSlots.mtf ?? null,
        ltf: existingSlots.ltf ?? null
      };
    } else {
      const flat = tr.attachments ?? [];
      draftSlots = {
        htf: flat[0] ?? null,
        mtf: flat[1] ?? null,
        ltf: flat[2] ?? null
      };
    }
    noteImportedBanner = null;
  }

  function resetForNewTrade() {
    selectedTradeId = null;
    const matchedCat = JOURNAL_ASSET_CATALOG.find(
      (a) => cleanChartSymbol(a.symbol) === cleanChartSymbol(activeSymbol)
    );
    assetSearch = matchedCat ? matchedCat.symbol : activeSymbol || '';
    assetCategory = matchedCat?.category || '';
    direction = 'long';
    entryStr = '';
    slStr = '';
    tpStr = '';
    pnlStr = '';
    tradesStr = '1';
    winRateStr = '100';
    setupType = allSetupTypes[0] || DEFAULT_SETUP_TYPES[0];
    grade = getGradesForStrategy(playbookState, setupType)[0]?.label ?? 'A+';
    notesStr = '';
    draftSlots = { htf: null, mtf: null, ltf: null };
    sourceKind = 'manual';
    sourceNoteId = undefined;
    simulated = false;
    noteImportedBanner = null;
  }

  onMount(() => {
    if (initialTradeId === '__new__') {
      modalStatus = 'traded';
      resetForNewTrade();
    } else if (initialTradeId) {
      const target = dayTrades.find((t) => t.id === initialTradeId);
      modalStatus = 'traded';
      if (target) {
        loadTradeIntoForm(target);
      } else {
        resetForNewTrade();
      }
    } else if (dayOverride?.status === 'holiday') {
      modalStatus = 'holiday';
      resetForNewTrade();
    } else if (dayOverride?.status === 'none') {
      modalStatus = 'none';
      resetForNewTrade();
    } else if (dayTrades.length > 0) {
      modalStatus = 'traded';
      loadTradeIntoForm(dayTrades[0]);
    } else {
      modalStatus = 'traded';
      resetForNewTrade();
    }

    const onDocPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (assetDropdownOpen && assetWrapEl && t && !assetWrapEl.contains(t)) {
        assetDropdownOpen = false;
      }
    };
    window.addEventListener('pointerdown', onDocPointerDown);
    return () => {
      window.removeEventListener('pointerdown', onDocPointerDown);
    };
  });

  function handleWindowKeyDown(e: KeyboardEvent) {
    if (lightboxState || gradeConfigOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (assetDropdownOpen) {
        assetDropdownOpen = false;
      } else {
        onClose();
      }
    }
  }

  function selectAsset(symbol: string, category: string) {
    assetSearch = symbol;
    assetCategory = category;
    assetDropdownOpen = false;
  }

  function importFromSavedNote(note: PlaybookEntry) {
    if (note.symbol) {
      const matched = JOURNAL_ASSET_CATALOG.find(
        (a) => cleanChartSymbol(a.symbol) === cleanChartSymbol(note.symbol)
      );
      assetSearch = matched ? matched.symbol : note.symbol;
      assetCategory = matched?.category || note.assetCategory || '';
    }
    const header = note.title.trim() ? `${note.title.trim()}\n` : '';
    const content = `${header}${note.notes.trim()}`.trim();
    if (content) {
      notesStr = notesStr.trim() ? `${notesStr.trim()}\n\n${content}` : content;
    }

    const noteAtts = collectEntryAttachments(note);
    if (noteAtts.length > 0) {
      const nextSlots = { ...draftSlots };
      const keys: SlotKey[] = ['htf', 'mtf', 'ltf'];
      let idx = 0;
      for (const k of keys) {
        if (!nextSlots[k] && noteAtts[idx]) {
          nextSlots[k] = { ...noteAtts[idx] };
          idx += 1;
        }
      }
      draftSlots = nextSlots;
    }

    sourceNoteId = note.sourceNoteId;
    noteImportedBanner = `Imported "${note.title.trim() || note.symbol}"`;
  }

  async function attachFileToSlot(slotKey: SlotKey, file: File) {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const tempId = selectedTradeId || makeWorkspaceId('jr');
      const att = await saveImageFromBlob(file, tempId, dateIso, file.name);
      draftSlots = { ...draftSlots, [slotKey]: att };
    } catch {
      // ignore unsupported image
    }
  }

  function handlePaste(e: ClipboardEvent) {
    if (modalStatus !== 'traded' || lightboxState || gradeConfigOpen) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length === 0) return;
    e.preventDefault();
    const order: SlotKey[] = ['htf', 'mtf', 'ltf'];
    let fileIdx = 0;
    for (const slotKey of order) {
      if (!draftSlots[slotKey] && files[fileIdx]) {
        void attachFileToSlot(slotKey, files[fileIdx]);
        fileIdx += 1;
      }
    }
    if (fileIdx === 0 && files[0]) {
      void attachFileToSlot('ltf', files[0]);
    }
  }

  function removeSlot(slotKey: SlotKey) {
    const existing = draftSlots[slotKey];
    draftSlots = { ...draftSlots, [slotKey]: null };
    if (
      existing &&
      sourceKind !== 'note' &&
      !sourceNoteId &&
      !isImageReferencedByPlaybook(existing.filename, selectedTradeId ?? undefined)
    ) {
      void deleteImageFile(existing.filename).catch(() => {
        // ignore
      });
    }
  }

  function openSlotLightbox(slotKey: SlotKey) {
    const ordered: { key: SlotKey; att: NoteAttachment }[] = [];
    (['htf', 'mtf', 'ltf'] as SlotKey[]).forEach((k) => {
      const a = draftSlots[k];
      if (a) ordered.push({ key: k, att: a });
    });
    const idx = ordered.findIndex((o) => o.key === slotKey);
    if (idx === -1) return;
    lightboxState = {
      attachments: ordered.map((o) => o.att),
      index: idx,
      label: `${(assetSearch || activeSymbol || 'Trade').toUpperCase()} · ${slotKey.toUpperCase()} Chart`
    };
  }

  function submitCustomSetup() {
    const added = addCustomSetupType(customSetupDraft);
    if (added) setupType = added;
    customSetupDraft = '';
    customSetupOpen = false;
  }

  function handleDeleteCurrentTrade() {
    if (!selectedTradeId) return;
    deletePlaybookEntry(selectedTradeId);
    onClose();
  }

  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();

    if (modalStatus === 'holiday') {
      setJournalDayOverride(dateIso, 'holiday', 'Market Closed');
      onClose();
      return;
    }

    if (modalStatus === 'none') {
      setJournalDayOverride(dateIso, 'none');
      onClose();
      return;
    }

    clearJournalDayOverride(dateIso);

    const pnlNum = parseFloat(pnlStr);
    const pnlUsd = Number.isFinite(pnlNum) ? Math.round(pnlNum * 100) / 100 : 0;
    const countNum = parseInt(tradesStr, 10);
    const tradesCount = Number.isFinite(countNum) && countNum > 0 ? countNum : 1;
    const wrNum = parseInt(winRateStr, 10);
    const winRatePct = Number.isFinite(wrNum)
      ? Math.min(100, Math.max(0, wrNum))
      : pnlUsd > 0
        ? 100
        : pnlUsd < 0
          ? 0
          : 50;

    const entryNum = parseFloat(entryStr);
    const slNum = parseFloat(slStr);
    const tpNum = parseFloat(tpStr);

    const outcome: PlaybookOutcome = pnlUsd > 0.004 ? 'Win' : pnlUsd < -0.004 ? 'Loss' : 'BE';
    const computedR =
      rr.valid && typeof rr.ratio === 'number'
        ? pnlUsd < 0
          ? -1
          : Math.round(rr.ratio * 100) / 100
        : null;

    const existing = selectedTradeId
      ? dayTrades.find((t) => t.id === selectedTradeId)
      : undefined;

    const cleanSym = assetSearch.trim().toUpperCase() || activeSymbol || 'XAUUSD';
    const attachmentsList = [draftSlots.htf, draftSlots.mtf, draftSlots.ltf].filter(
      (a): a is NoteAttachment => Boolean(a)
    );
    const nowIso = new Date().toISOString();

    const record: PlaybookEntry = {
      id: existing?.id ?? makeWorkspaceId('jr'),
      title:
        existing?.title?.trim() ||
        `${cleanSym} ${direction === 'long' ? 'Long' : 'Short'}${setupType ? ` · ${setupType}` : ''}`,
      symbol: cleanSym,
      fullSymbol: cleanChartSymbol(cleanSym),
      assetCategory: assetCategory || existing?.assetCategory,
      date: dateIso,
      setupType: setupType || DEFAULT_SETUP_TYPES[0],
      grade,
      outcome,
      rMultiple: existing?.rMultiple ?? computedR,
      direction,
      entryPrice: Number.isFinite(entryNum) ? entryNum : null,
      stopLoss: Number.isFinite(slNum) ? slNum : null,
      takeProfit: Number.isFinite(tpNum) ? tpNum : null,
      pnlUsd,
      tradesCount,
      winRatePct,
      timeframeScreenshots: {
        htf: draftSlots.htf,
        mtf: draftSlots.mtf,
        ltf: draftSlots.ltf
      },
      notes: notesStr.trim(),
      attachments: attachmentsList,
      sourceNoteId,
      sourceKind: existing?.sourceKind ?? 'manual',
      simulated,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso
    };

    upsertPlaybookEntry(record);
    onClose();
  }

  const SLOT_META: { key: SlotKey; code: string; label: string; hint: string; optional?: boolean }[] = [
    { key: 'htf', code: 'HTF', label: 'Higher Timeframe', hint: 'Click, paste or drop (D1 / 4H)' },
    { key: 'mtf', code: 'MTF', label: 'Medium Timeframe', hint: 'Click, paste or drop (1H / 15M)' },
    {
      key: 'ltf',
      code: 'LTF',
      label: 'Lower Timeframe',
      hint: 'Click, paste or drop (5M / 1M)',
      optional: true
    }
  ];
</script>

<svelte:window onkeydown={handleWindowKeyDown} onpaste={handlePaste} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="modal-backdrop"
  class:light={theme === 'light'}
  role="dialog"
  aria-modal="true"
  aria-labelledby="jrModalTitle"
  tabindex="-1"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="modal-card" class:compact={modalStatus !== 'traded'}>
    <!-- Top Header -->
    <div class="modal-head">
      <div class="head-left">
        <h2 id="jrModalTitle" class="modal-title">
          {selectedTradeId ? 'Edit Trade' : 'Log Trade'}
        </h2>
        <p class="modal-sub">{dateSubtitle}</p>
      </div>

      <div class="head-right">
        <div class="status-seg" role="tablist" aria-label="Day status">
          <button
            type="button"
            class="seg-btn"
            class:active={modalStatus === 'traded'}
            onclick={() => (modalStatus = 'traded')}
          >
            Traded
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={modalStatus === 'none'}
            onclick={() => (modalStatus = 'none')}
          >
            No Trades
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={modalStatus === 'holiday'}
            onclick={() => (modalStatus = 'holiday')}
          >
            Closed
          </button>
        </div>

        <button class="close-btn" type="button" aria-label="Close modal" onclick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Multi-Trade Day Selector Strip + Saved Notes Import Bar -->
    {#if modalStatus === 'traded' && (dayTrades.length > 0 || dayNotes.length > 0)}
      <div class="context-strip">
        {#if dayTrades.length > 0}
          <div class="trade-pills">
            {#each dayTrades as tr, idx (tr.id)}
              <button
                type="button"
                class="tr-pill"
                class:active={selectedTradeId === tr.id}
                onclick={() => loadTradeIntoForm(tr)}
              >
                <span class="tr-idx">#{idx + 1}</span>
                <span class="tr-sym">{tr.symbol}</span>
                <span
                  class="tr-pnl"
                  class:pos={(tr.pnlUsd ?? 0) > 0}
                  class:neg={(tr.pnlUsd ?? 0) < 0}
                >
                  {formatJournalPnl(tr.pnlUsd ?? 0)}
                </span>
              </button>
            {/each}
            <button
              type="button"
              class="tr-pill add-tr"
              class:active={selectedTradeId === null}
              onclick={resetForNewTrade}
            >
              + Add Trade
            </button>
          </div>
        {/if}

        {#if dayNotes.length > 0}
          <div class="note-import-row">
            <span class="ni-label">
              {noteImportedBanner ? noteImportedBanner : `Saved note (${dayNotes.length}):`}
            </span>
            {#each dayNotes.slice(0, 2) as dn (dn.id)}
              <button
                type="button"
                class="ni-btn"
                title="Import note text, symbol & charts into this trade"
                onclick={() => importFromSavedNote(dn)}
              >
                Import “{dn.title.trim() || dn.symbol}”
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <form onsubmit={handleSubmit}>
      {#if modalStatus !== 'traded'}
        <div class="non-traded-body">
          <p>
            {#if modalStatus === 'holiday'}
              This day will be marked as Market Closed with a diagonal-hatched tile.
            {:else}
              This day will be marked with no trades recorded on the heatmap.
            {/if}
          </p>
        </div>
      {:else}
        <div class="form-grid">
          <!-- LEFT COLUMN -->
          <div class="left-col">
            <!-- Row 1: Searchable Asset Picker + Direction -->
            <div class="row-asset-dir">
              <div class="asset-field" bind:this={assetWrapEl}>
                <label class="f-lbl" for="jrAssetSearch">Asset / Pair / Commodity</label>
                <div class="asset-input-wrap">
                  <svg class="search-ic" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  <input
                    id="jrAssetSearch"
                    class="f-input with-search"
                    type="text"
                    autocomplete="off"
                    placeholder="Search EUR/USD, XAU/USD, NAS100..."
                    bind:value={assetSearch}
                    onfocus={() => (assetDropdownOpen = true)}
                    oninput={() => {
                      assetCategory = '';
                      assetDropdownOpen = true;
                    }}
                  />
                  {#if assetCategory}
                    <span class="cat-chip">{assetCategory}</span>
                  {/if}
                </div>

                {#if assetDropdownOpen}
                  <div class="asset-dropdown">
                    {#if filteredAssets.length === 0 && assetSearch.trim()}
                      <button
                        type="button"
                        class="dd-opt"
                        onclick={() => selectAsset(assetSearch.trim().toUpperCase(), 'Custom')}
                      >
                        <span>Use custom ticker <strong class="mono">{assetSearch.trim().toUpperCase()}</strong></span>
                        <span class="dd-cat">Custom</span>
                      </button>
                    {:else}
                      {#each filteredAssets as item (item.symbol)}
                        <button
                          type="button"
                          class="dd-opt"
                          onclick={() => selectAsset(item.symbol, item.category)}
                        >
                          <span class="dd-left">
                            <SymbolIcon symbol={cleanChartSymbol(item.symbol)} size={16} />
                            <strong class="mono">{item.symbol}</strong>
                            <span class="dd-name">{item.name}</span>
                          </span>
                          <span class="dd-cat">{item.category}</span>
                        </button>
                      {/each}
                    {/if}
                  </div>
                {/if}
              </div>

              <div class="dir-field">
                <span class="f-lbl">Direction</span>
                <div class="dir-toggle">
                  <button
                    type="button"
                    class="dir-btn long"
                    class:active={direction === 'long'}
                    onclick={() => (direction = 'long')}
                  >
                    Long
                  </button>
                  <button
                    type="button"
                    class="dir-btn short"
                    class:active={direction === 'short'}
                    onclick={() => (direction = 'short')}
                  >
                    Short
                  </button>
                </div>
              </div>
            </div>

            <!-- Row 2: Entry / SL / TP -->
            <div class="grid-3">
              <div>
                <label class="f-lbl" for="jrEntry">Entry Price</label>
                <input
                  id="jrEntry"
                  class="f-input mono"
                  type="number"
                  step="any"
                  placeholder="0.0000"
                  bind:value={entryStr}
                />
              </div>
              <div>
                <label class="f-lbl sl-lbl" for="jrSl">Stop Loss (SL)</label>
                <input
                  id="jrSl"
                  class="f-input mono sl-inp"
                  type="number"
                  step="any"
                  placeholder="0.0000"
                  bind:value={slStr}
                />
              </div>
              <div>
                <label class="f-lbl tp-lbl" for="jrTp">Take Profit (TP)</label>
                <input
                  id="jrTp"
                  class="f-input mono tp-inp"
                  type="number"
                  step="any"
                  placeholder="0.0000"
                  bind:value={tpStr}
                />
              </div>
            </div>

            <!-- Auto R:R Banner -->
            <div class="rr-banner">
              <div class="rr-left">
                <span class="rr-k">RISK : REWARD</span>
                {#if rr.valid}
                  <span
                    class="rr-val mono"
                    class:good={(rr.ratio ?? 0) >= 2}
                    class:ok={(rr.ratio ?? 0) >= 1 && (rr.ratio ?? 0) < 2}
                    class:poor={(rr.ratio ?? 0) < 1}
                  >
                    1 : {rr.ratioText}
                  </span>
                {:else if rr.reason === 'invalid-side'}
                  <span class="rr-warn">
                    {direction === 'long' ? 'SL < Entry < TP' : 'TP < Entry < SL'}
                  </span>
                {:else}
                  <span class="rr-val mono muted">—</span>
                {/if}
              </div>

              <div class="rr-right mono">
                <span>Risk: <strong>{rr.risk !== undefined ? formatPriceDelta(rr.risk) : '—'}</strong></span>
                <span class="rr-sep">|</span>
                <span>Reward: <strong>{rr.reward !== undefined ? formatPriceDelta(rr.reward) : '—'}</strong></span>
              </div>
            </div>

            <!-- Row 3: Daily Outcome Metrics -->
            <div class="grid-3">
              <div>
                <label class="f-lbl" for="jrPnl">Net P&amp;L (USD)</label>
                <input
                  id="jrPnl"
                  class="f-input tabular"
                  type="number"
                  step="any"
                  placeholder="e.g. 1250 or -693"
                  bind:value={pnlStr}
                />
              </div>
              <div>
                <label class="f-lbl" for="jrTrades">Trades</label>
                <input
                  id="jrTrades"
                  class="f-input tabular"
                  type="number"
                  min="1"
                  step="1"
                  placeholder="1"
                  bind:value={tradesStr}
                />
              </div>
              <div>
                <label class="f-lbl" for="jrWr">Win Rate (%)</label>
                <input
                  id="jrWr"
                  class="f-input tabular"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  placeholder="e.g. 65"
                  bind:value={winRateStr}
                />
              </div>
            </div>

            <!-- Row 4: Compact Setup & Grade -->
            <div class="setup-grade-row">
              <div class="setup-col">
                <label class="f-lbl" for="jrSetup">Setup Type</label>
                {#if customSetupOpen}
                  <div class="custom-setup-row">
                    <input
                      class="f-input"
                      type="text"
                      maxlength={36}
                      placeholder="New setup name..."
                      bind:value={customSetupDraft}
                      onkeydown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitCustomSetup();
                        }
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          customSetupOpen = false;
                        }
                      }}
                    />
                    <button type="button" class="mini-ok" onclick={submitCustomSetup}>Add</button>
                  </div>
                {:else}
                  <div class="setup-sel-wrap">
                    <select id="jrSetup" class="f-input" bind:value={setupType}>
                      {#each allSetupTypes as st (st)}
                        <option value={st}>{st}</option>
                      {/each}
                    </select>
                    <button
                      type="button"
                      class="mini-plus"
                      title="Add custom setup type"
                      onclick={() => (customSetupOpen = true)}
                    >
                      +
                    </button>
                  </div>
                {/if}
              </div>

              <div class="grade-col">
                <div class="grade-lbl-row">
                  <span class="f-lbl">Grade</span>
                  {#if onConfigureGrades}
                    <button
                      type="button"
                      class="grade-cfg-link"
                      title="Configure grades for {setupType || 'this strategy'}"
                      onclick={() => onConfigureGrades(setupType)}
                    >
                      Configure
                    </button>
                  {/if}
                </div>
                <div class="grade-seg">
                  {#each displayGrades as g (g.id)}
                    {@const tone = g.tone ?? inferGradeTone(g.label)}
                    <button
                      type="button"
                      class="grade-btn tone-{tone}"
                      class:active={grade.toLowerCase() === g.label.toLowerCase()}
                      class:legacy={Boolean(g.legacy)}
                      title={g.description || g.label}
                      onclick={() => (grade = g.label)}
                    >
                      {g.label}
                    </button>
                  {/each}
                </div>
                {#if activeGradeDef?.description}
                  <div class="grade-desc-hint">{activeGradeDef.description}</div>
                {/if}
              </div>
            </div>

            <!-- Row 5: Notes -->
            <div>
              <label class="f-lbl" for="jrNotes">Notes</label>
              <textarea
                id="jrNotes"
                class="f-textarea"
                rows={3}
                placeholder="Confluence, session context, execution discipline, emotions..."
                bind:value={notesStr}
              ></textarea>
            </div>
          </div>

          <!-- RIGHT COLUMN: HTF / MTF / LTF Chart Screenshots -->
          <div class="right-col">
            <div class="charts-head">
              <span class="f-lbl">Chart Screenshots <span class="muted-hint">(2–3 timeframes)</span></span>
              <span class="chart-cnt mono" class:ready={chartCount >= 2}>{chartCount}/3</span>
            </div>

            <div class="slots-stack">
              {#each SLOT_META as slot (slot.key)}
                {@const att = draftSlots[slot.key]}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                  class="chart-slot"
                  class:filled={Boolean(att)}
                  class:drag-over={dragSlot === slot.key}
                  role="button"
                  tabindex="0"
                  onclick={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    fileInputs[slot.key]?.click();
                  }}
                  onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputs[slot.key]?.click();
                    }
                  }}
                  ondragover={(e) => {
                    e.preventDefault();
                    dragSlot = slot.key;
                  }}
                  ondragleave={() => {
                    if (dragSlot === slot.key) dragSlot = null;
                  }}
                  ondrop={(e) => {
                    e.preventDefault();
                    dragSlot = null;
                    const f = e.dataTransfer?.files?.[0];
                    if (f) void attachFileToSlot(slot.key, f);
                  }}
                >
                  <input
                    bind:this={fileInputs[slot.key]}
                    type="file"
                    accept="image/*"
                    class="hidden-inp"
                    onchange={(e) => {
                      const inp = e.currentTarget as HTMLInputElement;
                      const f = inp.files?.[0];
                      if (f) void attachFileToSlot(slot.key, f);
                      inp.value = '';
                    }}
                  />

                  {#if att}
                    <img
                      class="slot-img"
                      src={getImageUrl(att.filename, imagesDir)}
                      alt="{slot.code} chart screenshot"
                    />
                    <span class="slot-badge mono">{slot.code}</span>
                    <div class="slot-overlay">
                      <button
                        type="button"
                        class="ov-btn view"
                        onclick={() => openSlotLightbox(slot.key)}
                      >
                        View
                      </button>
                      <button
                        type="button"
                        class="ov-btn del"
                        onclick={() => removeSlot(slot.key)}
                      >
                        Remove
                      </button>
                    </div>
                  {:else}
                    <div class="slot-empty">
                      <div class="slot-empty-top">
                        <span class="code-pill mono">{slot.code}</span>
                        <span class="slot-lbl">{slot.label}</span>
                        {#if slot.optional}
                          <span class="opt-txt">(Optional)</span>
                        {/if}
                      </div>
                      <span class="slot-hint">{slot.hint}</span>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        </div>
      {/if}

      <!-- Footer -->
      <div class="modal-foot">
        <div class="foot-left">
          {#if selectedTradeId && modalStatus === 'traded'}
            <button type="button" class="del-trade-btn" onclick={handleDeleteCurrentTrade}>
              Delete Trade
            </button>
          {:else}
            <span class="foot-tip">Tip: Paste (Ctrl+V) or drop 2–3 screenshots onto HTF, MTF, or LTF</span>
          {/if}
        </div>

        <div class="foot-actions">
          <button type="button" class="btn-cancel" onclick={onClose}>Cancel</button>
          <button type="submit" class="btn-save">
            {modalStatus === 'traded' ? (selectedTradeId ? 'Update Trade' : 'Save Trade') : 'Save Day'}
          </button>
        </div>
      </div>
    </form>
  </div>
</div>

{#if lightboxState}
  <ImageLightbox
    attachments={lightboxState.attachments}
    initialIndex={lightboxState.index}
    {imagesDir}
    metaLabel={lightboxState.label}
    onClose={() => (lightboxState = null)}
  />
{/if}

<style>
  .modal-backdrop {
    --m-bg: var(--dark-bg-glass);
    --m-sub-bg: rgba(255, 255, 255, 0.025);
    --m-inp-bg: var(--dark-bg-input-glass);
    --m-dd-bg: var(--dark-bg-glass-strong);
    --m-border: var(--dark-border-control);
    --m-border-soft: var(--dark-border-subtle);
    --m-text: var(--dark-text-strong);
    --m-muted: var(--dark-text-soft);
    --m-dim: var(--dark-text-secondary);
    --m-cta-bg: var(--dark-cta-bg);
    --m-cta-fg: var(--dark-cta-fg);

    position: fixed;
    inset: 0;
    z-index: 220;
    background: rgba(0, 0, 0, 0.34);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .modal-backdrop.light {
    --m-bg: rgba(255, 255, 255, 0.92);
    --m-sub-bg: rgba(15, 23, 42, 0.025);
    --m-inp-bg: rgba(255, 255, 255, 0.82);
    --m-dd-bg: rgba(255, 255, 255, 0.98);
    --m-border: #dce0e8;
    --m-border-soft: #e7eaf0;
    --m-text: #131722;
    --m-muted: #5d6473;
    --m-dim: #787b86;
    --m-cta-bg: #131722;
    --m-cta-fg: #ffffff;
    background: rgba(15, 23, 42, 0.2);
  }

  .modal-card {
    width: 100%;
    max-width: 860px;
    border-radius: 12px;
    background: var(--m-bg);
    color: var(--m-text);
    border: 1px solid var(--dark-border-glass);
    -webkit-backdrop-filter: blur(22px) saturate(135%);
    backdrop-filter: blur(22px) saturate(135%);
    box-shadow: var(--dark-shadow-modal);
    overflow: visible;
  }

  .modal-backdrop.light .modal-card {
    border-color: #e0e3eb;
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    backdrop-filter: blur(20px) saturate(140%);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
  }

  .modal-card.compact {
    max-width: 440px;
  }

  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 13px 20px;
    border-bottom: 1px solid var(--m-border-soft);
  }

  .modal-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.2;
  }

  .modal-sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--m-dim);
  }

  .head-right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .status-seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    border-radius: 11px;
    background: var(--m-inp-bg);
    border: 1px solid var(--m-border-soft);
    gap: 2px;
  }

  .seg-btn {
    border: 0;
    border-radius: 8px;
    padding: 4px 11px;
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--m-muted);
    background: transparent;
    cursor: pointer;
    transition: background-color 140ms ease, color 140ms ease;
  }

  .seg-btn:hover {
    color: var(--m-text);
  }

  .seg-btn.active {
    background: var(--m-cta-bg);
    color: var(--m-cta-fg);
    font-weight: 600;
  }

  .close-btn {
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--m-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .close-btn:hover {
    background: rgba(128, 128, 128, 0.14);
    color: var(--m-text);
  }

  .close-btn svg {
    width: 15px;
    height: 15px;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }

  /* Context Strip (Multi-trade tabs & Saved Note Import) */
  .context-strip {
    padding: 8px 20px;
    border-bottom: 1px solid var(--m-border-soft);
    background: var(--m-sub-bg);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .trade-pills {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .tr-pill {
    height: 26px;
    padding: 0 9px;
    border-radius: 8px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
  }

  .tr-pill.active {
    border-color: var(--m-text);
    color: var(--m-text);
    font-weight: 600;
  }

  .tr-idx {
    opacity: 0.6;
  }

  .tr-pnl {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }

  .tr-pnl.pos {
    color: #34d399;
  }

  .tr-pnl.neg {
    color: #fb7185;
  }

  .modal-backdrop.light .tr-pnl.pos {
    color: #059669;
  }

  .modal-backdrop.light .tr-pnl.neg {
    color: #e11d48;
  }

  .tr-pill.add-tr {
    border-style: dashed;
  }

  .note-import-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .ni-label {
    font-size: 11px;
    color: var(--m-dim);
  }

  .ni-btn {
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid rgba(245, 158, 11, 0.35);
    background: rgba(245, 158, 11, 0.12);
    color: #fbbf24;
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .modal-backdrop.light .ni-btn {
    color: #b45309;
    background: #fef3c7;
    border-color: #fcd34d;
  }

  .non-traded-body {
    padding: 32px 24px;
    text-align: center;
    font-size: 13px;
    color: var(--m-muted);
  }

  .non-traded-body p {
    margin: 0;
  }

  /* Two-Column Workspace */
  .form-grid {
    padding: 18px 20px;
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: 20px;
  }

  .left-col {
    display: flex;
    flex-direction: column;
    gap: 11px;
  }

  .f-lbl {
    display: block;
    font-size: 11px;
    font-weight: 500;
    color: var(--m-muted);
    margin-bottom: 4px;
  }

  .sl-lbl {
    color: #fb7185;
  }

  .tp-lbl {
    color: #34d399;
  }

  .modal-backdrop.light .sl-lbl {
    color: #e11d48;
  }

  .modal-backdrop.light .tp-lbl {
    color: #059669;
  }

  .row-asset-dir {
    display: grid;
    grid-template-columns: minmax(0, 8fr) minmax(0, 4fr);
    gap: 10px;
  }

  .asset-field {
    position: relative;
  }

  .asset-input-wrap {
    position: relative;
  }

  .search-ic {
    width: 14px;
    height: 14px;
    position: absolute;
    left: 10px;
    top: 50%;
    transform: translateY(-50%);
    fill: none;
    stroke: var(--m-dim);
    stroke-width: 2;
    pointer-events: none;
  }

  .f-input {
    width: 100%;
    height: 36px;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    padding: 0 11px;
    font: inherit;
    font-size: 12.5px;
    outline: none;
    transition: border-color 140ms ease;
  }

  .f-input:focus {
    border-color: var(--m-muted);
  }

  .f-input.with-search {
    padding-left: 31px;
    padding-right: 68px;
  }

  .f-input.sl-inp {
    border-color: rgba(244, 63, 94, 0.3);
  }

  .f-input.tp-inp {
    border-color: rgba(16, 185, 129, 0.3);
  }

  .cat-chip {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 9.5px;
    font-weight: 500;
    background: rgba(128, 128, 128, 0.14);
    color: var(--m-muted);
    pointer-events: none;
  }

  .asset-dropdown {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + 6px);
    z-index: 60;
    max-height: 210px;
    overflow-y: auto;
    border-radius: 12px;
    background: var(--m-dd-bg);
    border: 1px solid var(--m-border);
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.48);
    padding: 5px;
  }

  .dd-opt {
    width: 100%;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--m-text);
    padding: 6px 8px;
    font: inherit;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    text-align: left;
  }

  .dd-opt:hover {
    background: rgba(128, 128, 128, 0.14);
  }

  .dd-left {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .dd-name {
    font-size: 11px;
    color: var(--m-dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dd-cat {
    flex: 0 0 auto;
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 9.5px;
    background: rgba(128, 128, 128, 0.12);
    color: var(--m-muted);
  }

  .dir-toggle {
    height: 36px;
    padding: 3px;
    border-radius: 10px;
    background: var(--m-inp-bg);
    border: 1px solid var(--m-border);
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
  }

  .dir-btn {
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--m-dim);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .dir-btn.long.active {
    background: rgba(16, 185, 129, 0.18);
    color: #34d399;
    border-color: rgba(16, 185, 129, 0.35);
  }

  .dir-btn.short.active {
    background: rgba(244, 63, 94, 0.18);
    color: #fb7185;
    border-color: rgba(244, 63, 94, 0.35);
  }

  .modal-backdrop.light .dir-btn.long.active {
    color: #059669;
  }

  .modal-backdrop.light .dir-btn.short.active {
    color: #e11d48;
  }

  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }

  .rr-banner {
    border-radius: 10px;
    background: var(--m-sub-bg);
    border: 1px solid var(--m-border-soft);
    padding: 8px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-variant-numeric: tabular-nums;
  }

  .rr-left {
    display: flex;
    align-items: center;
    gap: 9px;
  }

  .rr-k {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    color: var(--m-dim);
  }

  .rr-val {
    font-size: 13.5px;
    font-weight: 700;
  }

  .rr-val.good {
    color: #34d399;
  }

  .rr-val.ok {
    color: #fbbf24;
  }

  .rr-val.poor {
    color: #fb7185;
  }

  .modal-backdrop.light .rr-val.good {
    color: #059669;
  }

  .modal-backdrop.light .rr-val.ok {
    color: #d97706;
  }

  .modal-backdrop.light .rr-val.poor {
    color: #e11d48;
  }

  .rr-val.muted {
    color: var(--m-dim);
  }

  .rr-warn {
    font-size: 11px;
    font-weight: 600;
    color: #f59e0b;
  }

  .rr-right {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 11px;
    color: var(--m-dim);
  }

  .rr-right strong {
    color: var(--m-text);
    font-weight: 500;
  }

  .rr-sep {
    opacity: 0.35;
  }

  .setup-grade-row {
    display: grid;
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: 10px;
  }

  .setup-sel-wrap,
  .custom-setup-row {
    display: flex;
    gap: 6px;
  }

  .mini-plus,
  .mini-ok {
    height: 36px;
    padding: 0 11px;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }

  .grade-lbl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .grade-cfg-link {
    border: 0;
    background: transparent;
    color: var(--m-muted);
    font: inherit;
    font-size: 10.5px;
    font-weight: 500;
    cursor: pointer;
    padding: 0;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .grade-cfg-link:hover {
    color: var(--m-text);
  }

  .grade-seg {
    min-height: 36px;
    padding: 3px;
    border-radius: 10px;
    background: var(--m-inp-bg);
    border: 1px solid var(--m-border);
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }

  .grade-btn {
    flex: 1 1 auto;
    min-width: 34px;
    min-height: 28px;
    padding: 0 7px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--m-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .grade-btn.legacy {
    border: 1px dashed var(--m-border);
  }

  .grade-btn.active {
    background: var(--m-cta-bg);
    color: var(--m-cta-fg);
  }

  .grade-btn.active.tone-emerald {
    background: rgba(16, 185, 129, 0.22);
    color: #34d399;
  }

  .grade-btn.active.tone-blue {
    background: rgba(59, 130, 246, 0.22);
    color: #60a5fa;
  }

  .grade-btn.active.tone-amber {
    background: rgba(245, 158, 11, 0.22);
    color: #fbbf24;
  }

  .grade-btn.active.tone-rose {
    background: rgba(244, 63, 94, 0.22);
    color: #fb7185;
  }

  .modal-backdrop.light .grade-btn.active.tone-emerald {
    color: #059669;
  }

  .modal-backdrop.light .grade-btn.active.tone-blue {
    color: #2563eb;
  }

  .modal-backdrop.light .grade-btn.active.tone-amber {
    color: #d97706;
  }

  .modal-backdrop.light .grade-btn.active.tone-rose {
    color: #e11d48;
  }

  .grade-desc-hint {
    margin-top: 4px;
    font-size: 11px;
    color: var(--m-muted);
    line-height: 1.35;
  }

  .f-textarea {
    width: 100%;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    padding: 8px 11px;
    font: inherit;
    font-size: 12.5px;
    line-height: 1.5;
    resize: none;
    outline: none;
  }

  .f-textarea:focus {
    border-color: var(--m-muted);
  }

  /* Right Column: HTF / MTF / LTF Slots */
  .right-col {
    display: flex;
    flex-direction: column;
  }

  .charts-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
  }

  .muted-hint {
    color: var(--m-dim);
  }

  .chart-cnt {
    font-size: 11px;
    color: var(--m-dim);
  }

  .chart-cnt.ready {
    color: #34d399;
  }

  .slots-stack {
    flex: 1;
    display: grid;
    grid-template-rows: repeat(3, 1fr);
    gap: 10px;
  }

  .chart-slot {
    position: relative;
    min-height: 108px;
    border-radius: 12px;
    border: 1px dashed var(--m-border);
    background: var(--m-inp-bg);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease;
  }

  .chart-slot.filled {
    border-style: solid;
  }

  .chart-slot.drag-over {
    border-color: #34d399;
    background: rgba(16, 185, 129, 0.08);
  }

  .hidden-inp {
    display: none;
  }

  .slot-empty {
    text-align: center;
    padding: 10px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }

  .slot-empty-top {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .code-pill {
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 10px;
    font-weight: 600;
    background: rgba(128, 128, 128, 0.16);
    color: var(--m-text);
  }

  .slot-lbl {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--m-muted);
  }

  .opt-txt {
    font-size: 10px;
    color: var(--m-dim);
  }

  .slot-hint {
    font-size: 10.5px;
    color: var(--m-dim);
  }

  .slot-img {
    width: 100%;
    height: 100%;
    position: absolute;
    inset: 0;
    object-fit: cover;
  }

  .slot-badge {
    position: absolute;
    top: 8px;
    left: 8px;
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 10px;
    font-weight: 600;
    background: rgba(0, 0, 0, 0.72);
    color: #f4f4f5;
    border: 1px solid rgba(255, 255, 255, 0.16);
  }

  .slot-overlay {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.56);
    opacity: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    transition: opacity 140ms ease;
  }

  .chart-slot:hover .slot-overlay {
    opacity: 1;
  }

  .ov-btn {
    padding: 5px 10px;
    border: 0;
    border-radius: 7px;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    color: #ffffff;
    cursor: pointer;
  }

  .ov-btn.view {
    background: rgba(255, 255, 255, 0.2);
  }

  .ov-btn.del {
    background: rgba(244, 63, 94, 0.85);
  }

  /* Footer */
  .modal-foot {
    padding: 12px 20px;
    border-top: 1px solid var(--m-border-soft);
    background: var(--m-sub-bg);
    border-radius: 0 0 12px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .foot-tip {
    font-size: 11px;
    color: var(--m-dim);
  }

  .del-trade-btn {
    border: 1px solid rgba(244, 63, 94, 0.35);
    background: rgba(244, 63, 94, 0.1);
    color: #fb7185;
    padding: 6px 11px;
    border-radius: 9px;
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .foot-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .btn-cancel {
    border: 0;
    border-radius: 10px;
    padding: 8px 13px;
    background: transparent;
    color: var(--m-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .btn-cancel:hover {
    background: rgba(128, 128, 128, 0.12);
    color: var(--m-text);
  }

  .btn-save {
    border: 0;
    border-radius: 10px;
    padding: 8px 16px;
    background: var(--m-cta-bg);
    color: var(--m-cta-fg);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .mono {
    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
