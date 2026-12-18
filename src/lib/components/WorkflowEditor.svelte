<script lang="ts">
  import { tools, toolById, defaultOptions } from '../tools';
  import type { WorkflowStep } from '../state.svelte';
  import OptionsForm from './OptionsForm.svelte';
  import Icon from './Icon.svelte';

  let { steps = $bindable() }: { steps: WorkflowStep[] } = $props();
  const chainable = tools.filter((t) => t.chainable);
  let uid = Math.max(0, ...steps.map((s) => s.uid)) + 1;
  let open = $state<number | null>(steps[0]?.uid ?? null);
  let adding = $state('');

  const presets: { label: string; ids: string[] }[] = [
    { label: 'Assinatura + senha', ids: ['assinatura', 'proteger'] },
    { label: 'Assinatura + OCR', ids: ['assinatura', 'ocr'] },
    { label: 'Comprimir + senha', ids: ['comprimir', 'proteger'] },
    { label: 'Assinatura + comprimir + senha', ids: ['assinatura', 'comprimir', 'proteger'] },
  ];

  function add(id: string) {
    const t = toolById(id);
    if (!t) return;
    const s = { uid: uid++, toolId: id, opts: defaultOptions(t) };
    steps.push(s);
    open = s.uid;
    adding = '';
  }

  function preset(ids: string[]) {
    steps.length = 0;
    ids.forEach(add);
    open = steps[0]?.uid ?? null;
  }

  function move(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const [s] = steps.splice(i, 1);
    steps.splice(j, 0, s);
  }
</script>

<div class="wf">
  <div class="presets">
    <span class="label">Modelos prontos</span>
    <div class="chips">
      {#each presets as p}<button class="btn small" onclick={() => preset(p.ids)}>{p.label}</button>{/each}
    </div>
  </div>

  <ol class="steps">
    {#each steps as s, i (s.uid)}
      {@const t = toolById(s.toolId)!}
      <li class="step raised-sm" style="--c:{t.accent}">
        <div class="head">
          <span class="n">{i + 1}</span>
          <button class="title" onclick={() => (open = open === s.uid ? null : s.uid)} aria-expanded={open === s.uid}>
            <Icon name={t.icon} size={18} /> {t.title}
          </button>
          <button class="icon-btn" aria-label="Subir etapa" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="up" size={15} /></button>
          <button class="icon-btn" aria-label="Descer etapa" disabled={i === steps.length - 1} onclick={() => move(i, 1)}><Icon name="down" size={15} /></button>
          <button class="icon-btn danger" aria-label="Remover etapa" onclick={() => steps.splice(i, 1)}><Icon name="x" size={15} /></button>
        </div>
        {#if open === s.uid && t.options.length}
          <div class="body"><OptionsForm options={t.options} bind:values={s.opts} /></div>
        {/if}
      </li>
    {:else}
      <li class="empty muted">Nenhuma etapa. Escolha um modelo ou adicione etapas abaixo.</li>
    {/each}
  </ol>

  <select class="input" bind:value={adding} onchange={() => add(adding)} aria-label="Adicionar etapa">
    <option value="">＋ Adicionar etapa…</option>
    {#each chainable as t}<option value={t.id}>{t.title}</option>{/each}
  </select>
  {#if steps.some((s) => s.toolId === 'proteger') && steps[steps.length - 1]?.toolId !== 'proteger'}
    <p class="hint">A proteção com senha será aplicada por último automaticamente.</p>
  {/if}
</div>

<style>
  .wf { display: flex; flex-direction: column; gap: 16px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
  .step { padding: 10px; }
  .head { display: flex; align-items: center; gap: 8px; }
  .head .icon-btn { width: 28px; height: 28px; border-radius: 9px; }
  .head .icon-btn:disabled { opacity: 0.3; }
  .n { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; color: #fff; background: var(--c); flex: none; }
  .title { flex: 1; display: flex; align-items: center; gap: 8px; border: 0; background: transparent; cursor: pointer; font-weight: 600; font-size: 14px; text-align: left; padding: 4px; color: var(--text); }
  .title :global(svg) { color: var(--c); }
  .body { padding: 14px 6px 6px; }
  .empty { font-size: 13px; padding: 10px; text-align: center; }
</style>
