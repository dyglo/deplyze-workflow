<script lang="ts">
  import { onMount } from 'svelte';
  import ColorPickerPopover from '../panels/ColorPickerPopover.svelte';
  import { toRgba, type RgbaColor } from '../settings/chartSettings';
  import { getBuiltinIndicator } from './registry';
  import {
    getPaneIndicatorById,
    resetPaneIndicatorDefaults,
    subscribeBuiltinIndicators,
    updatePaneIndicatorConfig
  } from './store';
  import type { AppliedIndicatorInstance, IndicatorParamDef } from './types';

  interface Props {
    theme: 'dark' | 'light';
    paneId: string;
    instanceId: string;
    onClose: () => void;
  }

  let { theme, paneId, instanceId, onClose }: Props = $props();

  let activeTab = $state<'inputs' | 'style'>('inputs');
  let current = $state<AppliedIndicatorInstance | null>(null);
  let initialSnapshot: {
    inputs: Record<string, boolean | number | string>;
    styles: Record<string, RgbaColor>;
    visible: boolean;
  } | null = null;

  let openPicker = $state<{ key: string; rect: DOMRect } | null>(null);

  const def = $derived(current ? getBuiltinIndicator(current.indicatorId) : undefined);

  onMount(() => {
    const first = getPaneIndicatorById(paneId, instanceId);
    if (first) {
      const clonedStyles: Record<string, RgbaColor> = {};
      for (const [k, v] of Object.entries(first.styles)) {
        clonedStyles[k] = { hex: v.hex, opacity: v.opacity };
      }
      initialSnapshot = {
        inputs: { ...first.inputs },
        styles: clonedStyles,
        visible: first.visible
      };
    }

    const unsub = subscribeBuiltinIndicators(() => {
      const next = getPaneIndicatorById(paneId, instanceId);
      current = next;
      if (!next) onClose();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !openPicker) {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  });

  type ParamRow =
    | { kind: 'single'; param: IndicatorParamDef }
    | { kind: 'inline'; params: IndicatorParamDef[] };

  interface ParamGroupBlock {
    group: string;
    rows: ParamRow[];
  }

  function groupParams(section: 'inputs' | 'style'): ParamGroupBlock[] {
    if (!def) return [];
    const list = def.params.filter((p) => p.section === section);
    const groups: ParamGroupBlock[] = [];
    const byGroup = new Map<string, ParamGroupBlock>();

    let i = 0;
    while (i < list.length) {
      const p = list[i];
      let block = byGroup.get(p.group);
      if (!block) {
        block = { group: p.group, rows: [] };
        byGroup.set(p.group, block);
        groups.push(block);
      }

      if (p.inlineGroup) {
        const inlineKey = p.inlineGroup;
        const grouped: IndicatorParamDef[] = [p];
        let j = i + 1;
        while (j < list.length && list[j].group === p.group && list[j].inlineGroup === inlineKey) {
          grouped.push(list[j]);
          j++;
        }
        block.rows.push(grouped.length > 1 ? { kind: 'inline', params: grouped } : { kind: 'single', param: p });
        i = j;
      } else {
        block.rows.push({ kind: 'single', param: p });
        i++;
      }
    }
    return groups;
  }

  const inputGroups = $derived(groupParams('inputs'));
  const styleGroups = $derived(groupParams('style'));

  function setInput(key: string, value: boolean | number | string) {
    updatePaneIndicatorConfig(paneId, instanceId, { inputs: { [key]: value } });
  }

  function setStyleColor(key: string, color: RgbaColor) {
    updatePaneIndicatorConfig(paneId, instanceId, { styles: { [key]: color } });
  }

  function openColorPicker(key: string, e: MouseEvent) {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openPicker = openPicker?.key === key ? null : { key, rect };
  }

  function handleResetDefaults() {
    openPicker = null;
    resetPaneIndicatorDefaults(paneId, instanceId);
  }

  function handleCancel() {
    openPicker = null;
    if (initialSnapshot) {
      updatePaneIndicatorConfig(paneId, instanceId, {
        inputs: initialSnapshot.inputs,
        styles: initialSnapshot.styles,
        visible: initialSnapshot.visible
      });
    }
    onClose();
  }

  function handleOk() {
    openPicker = null;
    onClose();
  }
</script>

{#if current && def}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="cfg-backdrop" class:light={theme === 'light'} onclick={handleOk}>
    <div
      class="cfg-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`${def.name} Settings`}
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <header class="cfg-head">
        <div>
          <h2>{def.name}</h2>
          <span class="cfg-sub">{def.shortName} · Built-in Indicator</span>
        </div>
        <button class="cfg-close" type="button" aria-label="Close" onclick={handleCancel}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>

      <div class="cfg-tabs" role="tablist">
        <button
          class="cfg-tab"
          class:active={activeTab === 'inputs'}
          type="button"
          role="tab"
          aria-selected={activeTab === 'inputs'}
          onclick={() => {
            openPicker = null;
            activeTab = 'inputs';
          }}
        >
          Inputs
        </button>
        <button
          class="cfg-tab"
          class:active={activeTab === 'style'}
          type="button"
          role="tab"
          aria-selected={activeTab === 'style'}
          onclick={() => {
            openPicker = null;
            activeTab = 'style';
          }}
        >
          Style
        </button>
      </div>

      <div class="cfg-body">
        {#if activeTab === 'inputs'}
          {#each inputGroups as blk (blk.group)}
            <div class="cfg-group">
              <div class="grp-title">{blk.group}</div>
              {#each blk.rows as row, ri (ri)}
                {#if row.kind === 'inline'}
                  <div class="param-row inline-row">
                    {#each row.params as p (p.key)}
                      {#if p.type === 'bool'}
                        <label class="check-wrap" title={p.tooltip}>
                          <input
                            type="checkbox"
                            checked={Boolean(current.inputs[p.key])}
                            onchange={(e) => setInput(p.key, (e.currentTarget as HTMLInputElement).checked)}
                          />
                          <span>{p.label}</span>
                        </label>
                      {:else if p.type === 'int' || p.type === 'float'}
                        <input
                          class="num-input compact"
                          type="number"
                          min={p.min}
                          max={p.max}
                          step={p.step ?? (p.type === 'int' ? 1 : 0.1)}
                          aria-label={p.label}
                          value={Number(current.inputs[p.key] ?? p.defaultValue)}
                          onchange={(e) => {
                            const val = Number((e.currentTarget as HTMLInputElement).value);
                            if (Number.isFinite(val)) setInput(p.key, val);
                          }}
                        />
                      {:else if p.type === 'select'}
                        <select
                          class="sel-input compact"
                          aria-label={p.label}
                          value={String(current.inputs[p.key] ?? p.defaultValue)}
                          onchange={(e) => setInput(p.key, (e.currentTarget as HTMLSelectElement).value)}
                        >
                          {#each p.options as opt (opt.value)}
                            <option value={opt.value}>{opt.label}</option>
                          {/each}
                        </select>
                      {/if}
                    {/each}
                  </div>
                {:else}
                  {@const p = row.param}
                  <div class="param-row" title={p.tooltip}>
                    {#if p.type === 'bool'}
                      <label class="check-wrap full">
                        <input
                          type="checkbox"
                          checked={Boolean(current.inputs[p.key])}
                          onchange={(e) => setInput(p.key, (e.currentTarget as HTMLInputElement).checked)}
                        />
                        <span>{p.label}</span>
                      </label>
                    {:else if p.type === 'select'}
                      <span class="param-label">{p.label}</span>
                      <select
                        class="sel-input"
                        value={String(current.inputs[p.key] ?? p.defaultValue)}
                        onchange={(e) => setInput(p.key, (e.currentTarget as HTMLSelectElement).value)}
                      >
                        {#each p.options as opt (opt.value)}
                          <option value={opt.value}>{opt.label}</option>
                        {/each}
                      </select>
                    {:else if p.type === 'int' || p.type === 'float'}
                      <span class="param-label">{p.label}</span>
                      <input
                        class="num-input"
                        type="number"
                        min={p.min}
                        max={p.max}
                        step={p.step ?? (p.type === 'int' ? 1 : 0.1)}
                        value={Number(current.inputs[p.key] ?? p.defaultValue)}
                        onchange={(e) => {
                          const val = Number((e.currentTarget as HTMLInputElement).value);
                          if (Number.isFinite(val)) setInput(p.key, val);
                        }}
                      />
                    {/if}
                  </div>
                {/if}
              {/each}
            </div>
          {/each}
        {:else}
          {#each styleGroups as blk (blk.group)}
            <div class="cfg-group">
              <div class="grp-title">{blk.group}</div>
              {#each blk.rows as row, ri (ri)}
                {#if row.kind === 'single' && row.param.type === 'color'}
                  {@const p = row.param}
                  {@const cVal = current.styles[p.key] ?? p.defaultValue}
                  <div class="param-row">
                    <span class="param-label">{p.label}</span>
                    <button
                      class="color-swatch-btn"
                      data-color-swatch-trigger="true"
                      type="button"
                      onclick={(e) => openColorPicker(p.key, e)}
                    >
                      <span class="swatch-checker">
                        <span class="swatch-fill" style:background={toRgba(cVal)}></span>
                      </span>
                      <span class="swatch-meta">{cVal.hex} · {cVal.opacity}%</span>
                    </button>
                  </div>
                {/if}
              {/each}
            </div>
          {/each}
        {/if}
      </div>

      <footer class="cfg-foot">
        <button class="btn-ghost" type="button" onclick={handleResetDefaults}>
          Reset defaults
        </button>
        <div class="foot-right">
          <button class="btn-secondary" type="button" onclick={handleCancel}>Cancel</button>
          <button class="btn-primary" type="button" onclick={handleOk}>Ok</button>
        </div>
      </footer>
    </div>
  </div>

  {#if openPicker}
    {@const pickerKey = openPicker.key}
    {@const pickerParam = def.params.find((p) => p.key === pickerKey && p.type === 'color')}
    {#if pickerParam && pickerParam.type === 'color'}
      <ColorPickerPopover
        {theme}
        value={current.styles[pickerKey] ?? pickerParam.defaultValue}
        anchorRect={openPicker.rect}
        onChange={(next) => setStyleColor(pickerKey, next)}
        onClose={() => (openPicker = null)}
      />
    {/if}
  {/if}
{/if}

<style>
  .cfg-backdrop {
    position: fixed;
    inset: 0;
    z-index: 220;
    background: rgba(0, 0, 0, 0.42);
    display: grid;
    place-items: center;
    padding: 20px;
  }

  .cfg-backdrop.light {
    background: rgba(19, 23, 34, 0.24);
  }

  .cfg-modal {
    --cm-bg: var(--dark-bg-glass, rgba(18, 18, 18, 0.86));
    --cm-surface: var(--dark-bg-input-glass, rgba(16, 16, 16, 0.65));
    --cm-border: var(--dark-border-subtle, rgba(255, 255, 255, 0.08));
    --cm-control-border: var(--dark-border-control, rgba(255, 255, 255, 0.16));
    --cm-hover: var(--dark-hover-strong, rgba(255, 255, 255, 0.08));
    --cm-text: var(--dark-text-strong, #f2f2f2);
    --cm-muted: var(--dark-text-secondary, #8c8c8c);
    --cm-primary-bg: var(--dark-cta-bg, #ebebeb);
    --cm-primary-fg: var(--dark-cta-fg, #0d0d0d);
    --cm-shadow: var(--dark-shadow-modal, 0 20px 56px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.1));

    width: min(490px, 94vw);
    max-height: min(620px, 86vh);
    border-radius: 12px;
    background: var(--cm-bg);
    -webkit-backdrop-filter: blur(22px) saturate(135%);
    backdrop-filter: blur(22px) saturate(135%);
    color: var(--cm-text);
    box-shadow: var(--cm-shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .cfg-backdrop.light .cfg-modal {
    --cm-bg: #ffffff;
    --cm-surface: #ffffff;
    --cm-border: #ebebeb;
    --cm-control-border: #d8dce6;
    --cm-hover: rgba(0, 0, 0, 0.045);
    --cm-text: #131722;
    --cm-muted: #787b86;
    --cm-primary-bg: #131722;
    --cm-primary-fg: #ffffff;
    --cm-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  .cfg-head {
    padding: 14px 16px 12px;
    border-bottom: 1px solid var(--cm-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .cfg-head h2 {
    margin: 0;
    font-size: 14.5px;
    font-weight: 700;
  }

  .cfg-sub {
    font-size: 11px;
    color: var(--cm-muted);
  }

  .cfg-close {
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--cm-muted);
    display: grid;
    place-items: center;
    cursor: pointer;
  }

  .cfg-close:hover {
    color: var(--cm-text);
    background: var(--cm-surface);
  }

  .cfg-close svg {
    width: 14px;
    height: 14px;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
  }

  .cfg-tabs {
    padding: 0 16px;
    border-bottom: 1px solid var(--cm-border);
    display: flex;
    gap: 18px;
  }

  .cfg-tab {
    height: 36px;
    padding: 0 2px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--cm-muted);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .cfg-tab.active {
    color: var(--cm-text);
    border-bottom-color: var(--cm-text);
  }

  .cfg-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 12px 16px 14px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .cfg-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .grp-title {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--cm-muted);
    padding-bottom: 4px;
    border-bottom: 1px solid var(--cm-border);
  }

  .param-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 28px;
  }

  .param-label {
    font-size: 12.5px;
    color: var(--cm-text);
  }

  .check-wrap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    cursor: pointer;
    user-select: none;
  }

  .check-wrap.full {
    flex: 1;
  }

  .check-wrap input[type='checkbox'] {
    width: 15px;
    height: 15px;
    accent-color: #2962ff;
    cursor: pointer;
  }

  .sel-input,
  .num-input {
    height: 28px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid var(--cm-border);
    background: var(--cm-surface);
    color: var(--cm-text);
    font: inherit;
    font-size: 12px;
    outline: none;
  }

  .sel-input {
    min-width: 156px;
  }

  .num-input {
    width: 84px;
    font-variant-numeric: tabular-nums;
  }

  .num-input.compact {
    width: 72px;
  }

  .sel-input:focus,
  .num-input:focus {
    border-color: #6b7280;
  }

  .color-swatch-btn {
    height: 28px;
    padding: 0 8px 0 5px;
    border-radius: 6px;
    border: 1px solid var(--cm-border);
    background: var(--cm-surface);
    color: var(--cm-text);
    font: inherit;
    font-size: 11.5px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    cursor: pointer;
  }

  .swatch-checker {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background-image: linear-gradient(45deg, #444 25%, transparent 25%),
      linear-gradient(-45deg, #444 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #444 75%),
      linear-gradient(-45deg, transparent 75%, #444 75%);
    background-size: 8px 8px;
    background-position: 0 0, 0 4px, 4px -4px, -4px 0;
  }

  .swatch-fill {
    display: block;
    width: 100%;
    height: 100%;
  }

  .swatch-meta {
    font-variant-numeric: tabular-nums;
    color: var(--cm-muted);
  }

  .cfg-foot {
    padding: 10px 16px;
    border-top: 1px solid var(--cm-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .foot-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .btn-ghost,
  .btn-secondary,
  .btn-primary {
    height: 30px;
    padding: 0 12px;
    border-radius: 7px;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-ghost {
    border: 0;
    background: transparent;
    color: var(--cm-muted);
  }

  .btn-ghost:hover {
    color: var(--cm-text);
    background: var(--cm-surface);
  }

  .btn-secondary {
    border: 1px solid var(--cm-border);
    background: transparent;
    color: var(--cm-text);
  }

  .btn-secondary:hover {
    background: var(--cm-surface);
  }

  .btn-primary {
    border: 0;
    background: var(--cm-primary-bg);
    color: var(--cm-primary-fg);
  }

  .btn-primary:hover {
    opacity: 0.9;
  }
</style>
