<script lang="ts">
  import { onMount } from 'svelte';
  import {
    getDefaultGrades,
    getGradesForStrategy,
    hasCustomGradesForStrategy,
    inferGradeTone,
    resetStrategyGrades,
    setDefaultGrades,
    setStrategyGrades,
    type GradeDefinition,
    type GradeTone,
    type PlaybookState
  } from '../playbook/store';
  import { makeWorkspaceId } from '../workspace/storage';

  interface Props {
    theme: 'dark' | 'light';
    state: PlaybookState;
    allSetupTypes: string[];
    initialStrategy?: string; // '' = Default (All Strategies)
    onClose: () => void;
  }

  const TONES: GradeTone[] = ['emerald', 'blue', 'amber', 'rose', 'neutral'];

  let {
    theme,
    state: playbookState,
    allSetupTypes,
    initialStrategy = '',
    onClose
  }: Props = $props();

  let selectedStrategy = $state('');
  let draft = $state<GradeDefinition[]>([]);
  let errorMsg = $state<string | null>(null);
  let savedBanner = $state<string | null>(null);

  function loadDraftFor(strategyName: string) {
    selectedStrategy = strategyName;
    const source = strategyName
      ? getGradesForStrategy(playbookState, strategyName)
      : getDefaultGrades(playbookState);
    draft = source.map((g) => ({ ...g, tone: g.tone ?? inferGradeTone(g.label) }));
    errorMsg = null;
    savedBanner = null;
  }

  onMount(() => {
    loadDraftFor(initialStrategy || '');
  });

  const isCustomStrategy = $derived(
    selectedStrategy ? hasCustomGradesForStrategy(playbookState, selectedStrategy) : false
  );

  function addRow() {
    draft = [
      ...draft,
      {
        id: makeWorkspaceId('grd'),
        label: '',
        description: '',
        tone: 'neutral'
      }
    ];
    errorMsg = null;
  }

  function removeRow(id: string) {
    if (draft.length <= 1) return;
    draft = draft.filter((g) => g.id !== id);
    errorMsg = null;
  }

  function moveRow(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= draft.length) return;
    const next = [...draft];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    draft = next;
  }

  function cycleTone(index: number) {
    const cur = draft[index]?.tone ?? 'neutral';
    const nextTone = TONES[(TONES.indexOf(cur) + 1) % TONES.length];
    draft = draft.map((g, i) => (i === index ? { ...g, tone: nextTone } : g));
  }

  function handleResetToDefault() {
    if (!selectedStrategy) return;
    resetStrategyGrades(selectedStrategy);
    const defs = getDefaultGrades(playbookState);
    draft = defs.map((g) => ({ ...g }));
    savedBanner = `"${selectedStrategy}" now inherits Default grades.`;
    errorMsg = null;
  }

  function handleSave() {
    const cleaned: GradeDefinition[] = [];
    const seen = new Set<string>();
    for (const row of draft) {
      const label = row.label.trim().slice(0, 20);
      if (!label) {
        errorMsg = 'Every grade must have a short label (e.g. A+, A, B, C).';
        return;
      }
      const key = label.toLowerCase();
      if (seen.has(key)) {
        errorMsg = `Duplicate grade label "${label}". Each grade must be unique.`;
        return;
      }
      seen.add(key);
      cleaned.push({
        id: row.id || makeWorkspaceId('grd'),
        label,
        description: row.description.trim().slice(0, 140),
        tone: row.tone ?? inferGradeTone(label)
      });
    }

    if (cleaned.length === 0) {
      errorMsg = 'Keep at least one grade.';
      return;
    }

    if (selectedStrategy) {
      setStrategyGrades(selectedStrategy, cleaned);
      savedBanner = `Saved custom grades for "${selectedStrategy}".`;
    } else {
      setDefaultGrades(cleaned);
      savedBanner = 'Saved Default grades.';
    }
    errorMsg = null;
    onClose();
  }

  function handleWindowKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="gc-backdrop"
  class:light={theme === 'light'}
  role="dialog"
  aria-modal="true"
  aria-labelledby="gcTitle"
  tabindex="-1"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="gc-card">
    <div class="gc-head">
      <div>
        <h2 id="gcTitle" class="gc-title">Configure Strategy Grades</h2>
        <p class="gc-sub">Customize grade labels, order, colors, and meanings per strategy</p>
      </div>
      <button class="close-btn" type="button" aria-label="Close" onclick={onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>

    <div class="gc-body">
      <div class="strat-bar">
        <label class="strat-lbl" for="gcStratSelect">Strategy / Setup</label>
        <div class="strat-row">
          <select
            id="gcStratSelect"
            class="strat-select"
            value={selectedStrategy}
            onchange={(e) => loadDraftFor((e.currentTarget as HTMLSelectElement).value)}
          >
            <option value="">Default (All Strategies)</option>
            {#each allSetupTypes as st (st)}
              <option value={st}>
                {st}{hasCustomGradesForStrategy(playbookState, st) ? ' (Custom)' : ''}
              </option>
            {/each}
          </select>

          {#if selectedStrategy && isCustomStrategy}
            <button type="button" class="btn-reset" onclick={handleResetToDefault}>
              Reset to Default
            </button>
          {/if}
        </div>

        {#if selectedStrategy && !isCustomStrategy}
          <p class="inherit-hint">
            Inheriting Default grades. Saving changes will create a custom grade scale for
            <strong>{selectedStrategy}</strong>.
          </p>
        {/if}
      </div>

      {#if errorMsg}
        <div class="gc-alert err" role="alert">{errorMsg}</div>
      {/if}
      {#if savedBanner}
        <div class="gc-alert ok" role="status">{savedBanner}</div>
      {/if}

      <div class="grade-list">
        <div class="gl-head">
          <span>Tone</span>
          <span>Grade</span>
          <span>What It Means</span>
          <span>Order / Del</span>
        </div>

        {#each draft as row, idx (row.id)}
          <div class="gl-row">
            <button
              type="button"
              class="tone-btn tone-{row.tone ?? 'neutral'}"
              title="Change badge color"
              onclick={() => cycleTone(idx)}
            >
              <span class="tone-dot"></span>
            </button>

            <input
              class="lbl-inp"
              type="text"
              maxlength={20}
              placeholder="A+"
              bind:value={row.label}
              oninput={() => (errorMsg = null)}
            />

            <input
              class="desc-inp"
              type="text"
              maxlength={140}
              placeholder="Short description of what this grade means…"
              bind:value={row.description}
            />

            <div class="row-acts">
              <button
                type="button"
                class="act-ic"
                title="Move up"
                disabled={idx === 0}
                onclick={() => moveRow(idx, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                class="act-ic"
                title="Move down"
                disabled={idx === draft.length - 1}
                onclick={() => moveRow(idx, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                class="act-ic danger"
                title="Remove grade"
                disabled={draft.length <= 1}
                onclick={() => removeRow(row.id)}
              >
                ×
              </button>
            </div>
          </div>
        {/each}
      </div>

      <button type="button" class="add-grade-btn" onclick={addRow}>+ Add Grade</button>
    </div>

    <div class="gc-foot">
      <span class="safe-note">Existing journal entries always keep their saved grades.</span>
      <div class="foot-btns">
        <button type="button" class="btn-ghost" onclick={onClose}>Cancel</button>
        <button type="button" class="btn-primary" onclick={handleSave}>Save Grades</button>
      </div>
    </div>
  </div>
</div>

<style>
  .gc-backdrop {
    --m-bg: var(--dark-bg-glass);
    --m-sub-bg: rgba(255, 255, 255, 0.025);
    --m-inp-bg: var(--dark-bg-input-glass);
    --m-border: var(--dark-border-control);
    --m-border-soft: var(--dark-border-subtle);
    --m-text: var(--dark-text-strong);
    --m-muted: var(--dark-text-soft);
    --m-dim: var(--dark-text-secondary);
    --m-cta-bg: var(--dark-cta-bg);
    --m-cta-fg: var(--dark-cta-fg);
    --m-hover: rgba(255, 255, 255, 0.06);

    position: fixed;
    inset: 0;
    z-index: 260;
    background: rgba(0, 0, 0, 0.42);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .gc-backdrop.light {
    --m-bg: rgba(255, 255, 255, 0.92);
    --m-sub-bg: rgba(15, 23, 42, 0.025);
    --m-inp-bg: rgba(255, 255, 255, 0.82);
    --m-border: #dce0e8;
    --m-border-soft: #e7eaf0;
    --m-text: #131722;
    --m-muted: #5d6473;
    --m-dim: #787b86;
    --m-cta-bg: #131722;
    --m-cta-fg: #ffffff;
    --m-hover: rgba(15, 23, 42, 0.05);
    background: rgba(15, 23, 42, 0.24);
  }

  .gc-card {
    width: 100%;
    max-width: 620px;
    max-height: 86vh;
    background: var(--m-bg);
    color: var(--m-text);
    border: 1px solid var(--dark-border-glass);
    border-radius: 12px;
    -webkit-backdrop-filter: blur(22px) saturate(135%);
    backdrop-filter: blur(22px) saturate(135%);
    box-shadow: var(--dark-shadow-modal);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .gc-backdrop.light .gc-card {
    border-color: #e0e3eb;
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    backdrop-filter: blur(20px) saturate(140%);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
  }

  .gc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 13px 20px;
    border-bottom: 1px solid var(--m-border-soft);
  }

  .gc-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.2;
  }

  .gc-sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--m-dim);
  }

  .close-btn {
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--m-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
  }

  .close-btn svg {
    width: 16px;
    height: 16px;
    stroke: currentColor;
    stroke-width: 2;
    fill: none;
    stroke-linecap: round;
  }

  .close-btn:hover {
    background: var(--m-hover);
    color: var(--m-text);
  }

  .gc-body {
    padding: 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
  }

  .strat-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .strat-lbl {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--m-dim);
  }

  .strat-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .strat-select {
    flex: 1;
    height: 36px;
    padding: 0 11px;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    font: inherit;
    font-size: 12.5px;
    outline: none;
  }

  .strat-select option {
    background: #141416;
    color: #f4f4f5;
  }

  .gc-backdrop.light .strat-select option {
    background: #ffffff;
    color: #131722;
  }

  .strat-select:focus {
    border-color: rgba(255, 255, 255, 0.28);
  }

  .gc-backdrop.light .strat-select:focus {
    border-color: #9aa2b2;
  }

  .btn-reset {
    height: 36px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }

  .btn-reset:hover {
    color: var(--m-text);
    background: var(--m-hover);
  }

  .inherit-hint {
    margin: 0;
    font-size: 11.5px;
    color: var(--m-dim);
  }

  .gc-alert {
    padding: 8px 11px;
    border-radius: 9px;
    font-size: 12px;
  }

  .gc-alert.err {
    background: rgba(244, 63, 94, 0.12);
    border: 1px solid rgba(244, 63, 94, 0.32);
    color: #fb7185;
  }

  .gc-alert.ok {
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(16, 185, 129, 0.32);
    color: #34d399;
  }

  .gc-backdrop.light .gc-alert.err {
    color: #e11d48;
  }

  .gc-backdrop.light .gc-alert.ok {
    color: #059669;
  }

  .grade-list {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .gl-head {
    display: grid;
    grid-template-columns: 36px 86px 1fr 86px;
    gap: 8px;
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--m-dim);
    padding: 0 2px;
  }

  .gl-row {
    display: grid;
    grid-template-columns: 36px 86px 1fr 86px;
    gap: 8px;
    align-items: center;
  }

  .tone-btn {
    width: 36px;
    height: 34px;
    border-radius: 9px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .tone-btn:hover {
    background: var(--m-hover);
  }

  .tone-dot {
    width: 11px;
    height: 11px;
    border-radius: 50%;
  }

  .tone-emerald .tone-dot {
    background: #10b981;
  }
  .tone-blue .tone-dot {
    background: #3b82f6;
  }
  .tone-amber .tone-dot {
    background: #f59e0b;
  }
  .tone-rose .tone-dot {
    background: #f43f5e;
  }
  .tone-neutral .tone-dot {
    background: #9ca3af;
  }

  .lbl-inp,
  .desc-inp {
    height: 34px;
    padding: 0 10px;
    border-radius: 9px;
    border: 1px solid var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-text);
    font: inherit;
    font-size: 12.5px;
    min-width: 0;
    outline: none;
  }

  .lbl-inp:focus,
  .desc-inp:focus {
    border-color: rgba(255, 255, 255, 0.28);
  }

  .gc-backdrop.light .lbl-inp:focus,
  .gc-backdrop.light .desc-inp:focus {
    border-color: #9aa2b2;
  }

  .lbl-inp {
    font-weight: 600;
  }

  .row-acts {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }

  .act-ic {
    width: 26px;
    height: 30px;
    border-radius: 8px;
    border: 1px solid var(--m-border-soft);
    background: var(--m-inp-bg);
    color: var(--m-muted);
    font-size: 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .act-ic:hover:not(:disabled) {
    background: var(--m-hover);
    color: var(--m-text);
  }

  .act-ic.danger:hover:not(:disabled) {
    color: #fb7185;
    border-color: rgba(244, 63, 94, 0.4);
  }

  .act-ic:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .add-grade-btn {
    align-self: flex-start;
    height: 32px;
    padding: 0 12px;
    border-radius: 9px;
    border: 1px dashed var(--m-border);
    background: var(--m-inp-bg);
    color: var(--m-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .add-grade-btn:hover {
    background: var(--m-hover);
    color: var(--m-text);
  }

  .gc-foot {
    padding: 12px 20px;
    border-top: 1px solid var(--m-border-soft);
    background: var(--m-sub-bg);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .safe-note {
    font-size: 11px;
    color: var(--m-dim);
  }

  .foot-btns {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .btn-ghost {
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

  .btn-ghost:hover {
    background: rgba(128, 128, 128, 0.12);
    color: var(--m-text);
  }

  .btn-primary {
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

  .btn-primary:hover {
    opacity: 0.9;
  }
</style>
