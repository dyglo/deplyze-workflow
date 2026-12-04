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
      <button class="close-btn" type="button" aria-label="Close" onclick={onClose}>×</button>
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
    --bg: #111316;
    --panel: #171a1f;
    --border: rgba(255, 255, 255, 0.1);
    --text: #e8eaed;
    --muted: #8b919d;
    --hover: rgba(255, 255, 255, 0.06);
    --accent: #2962ff;
    position: fixed;
    inset: 0;
    z-index: 130;
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .gc-backdrop.light {
    --bg: #ffffff;
    --panel: #f6f7f9;
    --border: #dfe3eb;
    --text: #131722;
    --muted: #6a6d78;
    --hover: rgba(15, 23, 42, 0.05);
  }

  .gc-card {
    width: 100%;
    max-width: 620px;
    max-height: 86vh;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.48);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .gc-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 18px 12px;
    border-bottom: 1px solid var(--border);
  }

  .gc-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }

  .gc-sub {
    margin: 3px 0 0;
    font-size: 12px;
    color: var(--muted);
  }

  .close-btn {
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 6px;
  }

  .close-btn:hover {
    background: var(--hover);
    color: var(--text);
  }

  .gc-body {
    padding: 15px 18px;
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
    color: var(--muted);
  }

  .strat-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .strat-select {
    flex: 1;
    height: 34px;
    padding: 0 10px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 13px;
  }

  .btn-reset {
    height: 34px;
    padding: 0 11px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }

  .btn-reset:hover {
    color: var(--text);
    background: var(--hover);
  }

  .inherit-hint {
    margin: 0;
    font-size: 11.5px;
    color: var(--muted);
  }

  .gc-alert {
    padding: 8px 10px;
    border-radius: 7px;
    font-size: 12px;
  }

  .gc-alert.err {
    background: rgba(242, 54, 69, 0.14);
    border: 1px solid rgba(242, 54, 69, 0.35);
    color: #f23645;
  }

  .gc-alert.ok {
    background: rgba(8, 153, 129, 0.14);
    border: 1px solid rgba(8, 153, 129, 0.35);
    color: #089981;
  }

  .grade-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .gl-head {
    display: grid;
    grid-template-columns: 34px 86px 1fr 84px;
    gap: 8px;
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    padding: 0 2px;
  }

  .gl-row {
    display: grid;
    grid-template-columns: 34px 86px 1fr 84px;
    gap: 8px;
    align-items: center;
  }

  .tone-btn {
    width: 34px;
    height: 32px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--panel);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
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
    height: 32px;
    padding: 0 9px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    min-width: 0;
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
    width: 25px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--text);
    font-size: 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .act-ic:hover:not(:disabled) {
    background: var(--hover);
  }

  .act-ic.danger:hover:not(:disabled) {
    color: #f43f5e;
    border-color: rgba(244, 63, 94, 0.4);
  }

  .act-ic:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .add-grade-btn {
    align-self: flex-start;
    height: 30px;
    padding: 0 12px;
    border-radius: 7px;
    border: 1px dashed var(--border);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .add-grade-btn:hover {
    background: var(--hover);
  }

  .gc-foot {
    padding: 12px 18px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .safe-note {
    font-size: 11.5px;
    color: var(--muted);
  }

  .foot-btns {
    display: flex;
    gap: 8px;
  }

  .btn-ghost,
  .btn-primary {
    height: 32px;
    padding: 0 14px;
    border-radius: 7px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .btn-ghost {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--text);
  }

  .btn-primary {
    border: 0;
    background: var(--accent);
    color: #fff;
  }
</style>
