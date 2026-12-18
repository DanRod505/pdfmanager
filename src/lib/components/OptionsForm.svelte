<script lang="ts">
  import type { OptionDef } from '../types';
  import Icon from './Icon.svelte';

  let { options, values = $bindable() }: { options: OptionDef[]; values: Record<string, any> } = $props();
  let reveal = $state<Record<string, boolean>>({});
  const visible = $derived(options.filter((o) => !o.when || o.when(values)));
</script>

<div class="form">
  {#each visible as op (op.key)}
    {#if op.type === 'checkbox'}
      <label class="toggle">
        <input type="checkbox" bind:checked={values[op.key]} />
        <span class="track"><span class="knob"></span></span>
        <span>{op.label}</span>
      </label>
    {:else if op.type === 'info'}
      <p class="info inset-sm"><Icon name="info" size={16} /> <span>{op.hint}</span></p>
    {:else}
      <div class="field">
        {#if op.label}
          <label for="opt-{op.key}">
            {op.label}
            {#if op.type === 'range'}<b class="val">{op.step && op.step < 1 && (op.max ?? 1) <= 1 ? Math.round(values[op.key] * 100) + '%' : values[op.key] + (op.unit ?? '')}</b>{/if}
          </label>
        {/if}
        {#if op.type === 'segmented'}
          <div class="seg" role="radiogroup" aria-label={op.label}>
            {#each op.options ?? [] as o}
              <button type="button" role="radio" aria-checked={values[op.key] === o.value} class:on={values[op.key] === o.value} onclick={() => (values[op.key] = o.value)}>{o.label}</button>
            {/each}
          </div>
          {@const sel = op.options?.find((o) => o.value === values[op.key])}
          {#if sel?.hint}<p class="hint">{sel.hint}</p>{/if}
        {:else if op.type === 'select'}
          <select id="opt-{op.key}" class="input" bind:value={values[op.key]}>
            {#each op.options ?? [] as o}<option value={o.value}>{o.label}</option>{/each}
          </select>
        {:else if op.type === 'number'}
          <input id="opt-{op.key}" class="input" type="number" min={op.min} max={op.max} step={op.step ?? 1} bind:value={values[op.key]} />
        {:else if op.type === 'range'}
          <input id="opt-{op.key}" type="range" min={op.min} max={op.max} step={op.step} bind:value={values[op.key]} />
        {:else if op.type === 'color'}
          <div class="color">
            {#each ['#e11d48', '#2563eb', '#16a34a', '#333333', '#9ca3af'] as c}
              <button type="button" class="sw" class:on={values[op.key] === c} style="background:{c}" aria-label="Cor {c}" onclick={() => (values[op.key] = c)}></button>
            {/each}
            <input id="opt-{op.key}" type="color" bind:value={values[op.key]} aria-label="Cor personalizada" />
          </div>
        {:else if op.type === 'password'}
          <div class="pw">
            <input id="opt-{op.key}" class="input" type={reveal[op.key] ? 'text' : 'password'} autocomplete="new-password" placeholder={op.placeholder} bind:value={values[op.key]} />
            <button type="button" class="eye" title="Mostrar/ocultar" aria-label="Mostrar ou ocultar senha" onclick={() => (reveal[op.key] = !reveal[op.key])}><Icon name="eye" size={17} /></button>
          </div>
        {:else}
          <input id="opt-{op.key}" class="input" type="text" placeholder={op.placeholder} bind:value={values[op.key]} />
        {/if}
        {#if op.hint && op.type !== 'segmented'}<p class="hint">{op.hint}</p>{/if}
      </div>
    {/if}
  {/each}
</div>

<style>
  .form { display: flex; flex-direction: column; gap: 18px; }
  .field label { display: flex; justify-content: space-between; align-items: baseline; }
  .val { color: var(--accent); font-weight: 700; font-size: 12.5px; }
  .pw { position: relative; }
  .pw .input { padding-right: 44px; }
  .eye { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); border: 0; background: transparent; color: var(--muted); cursor: pointer; padding: 6px; border-radius: 8px; display: grid; }
  .eye:hover { color: var(--accent); }
  .color { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .sw { width: 26px; height: 26px; border-radius: 50%; border: 3px solid var(--bg); box-shadow: var(--raised-xs); cursor: pointer; }
  .sw.on { box-shadow: 0 0 0 2px var(--accent); }
  .color input[type='color'] { width: 34px; height: 30px; border: 0; padding: 0; background: transparent; cursor: pointer; }
  .info { display: flex; gap: 10px; margin: 0; padding: 12px 14px; font-size: 12.5px; color: var(--muted); line-height: 1.45; }
  .info :global(svg) { flex: none; color: var(--warn); margin-top: 1px; }
</style>
