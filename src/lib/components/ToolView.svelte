<script lang="ts">
  import type { ToolDef } from '../types';
  import { Session, loadOptions, formatBytes, type WorkflowStep } from '../state.svelte';
  import { toolById, defaultOptions } from '../tools';
  import { filesFromDrop } from '../files';
  import Icon from './Icon.svelte';
  import DropZone from './DropZone.svelte';
  import FileCard from './FileCard.svelte';
  import OptionsForm from './OptionsForm.svelte';
  import Results from './Results.svelte';
  import WorkflowEditor from './WorkflowEditor.svelte';
  import Organize from './Organize.svelte';

  let { tool }: { tool: ToolDef } = $props();

  // o componente é recriado a cada troca de ferramenta ({#key}), então capturar o valor inicial é intencional
  // svelte-ignore state_referenced_locally
  const session = new Session(tool);
  // svelte-ignore state_referenced_locally
  let opts = $state(loadOptions(tool));
  let steps = $state<WorkflowStep[]>(loadSteps());
  let dragging = $state(0);
  let showPw = $state(false);

  function loadSteps(): WorkflowStep[] {
    if (tool.custom !== 'workflow') return [];
    try {
      const saved = JSON.parse(localStorage.getItem('pdfm-workflow') || 'null');
      if (Array.isArray(saved) && saved.length)
        return saved
          .filter((s: any) => toolById(s.toolId))
          .map((s: any, i: number) => ({ uid: i + 1, toolId: s.toolId, opts: { ...defaultOptions(toolById(s.toolId)!), ...s.opts } }));
    } catch {}
    return [
      { uid: 1, toolId: 'assinatura', opts: defaultOptions(toolById('assinatura')!) },
      { uid: 2, toolId: 'proteger', opts: defaultOptions(toolById('proteger')!) },
    ];
  }

  $effect(() => {
    if (tool.custom !== 'workflow') return;
    const clean = steps.map((s) => ({
      toolId: s.toolId,
      opts: Object.fromEntries(Object.entries(s.opts).filter(([k]) => !/password|confirm/i.test(k))),
    }));
    try { localStorage.setItem('pdfm-workflow', JSON.stringify(clean)); } catch {}
  });

  const count = $derived(session.items.length);
  const totalSize = $derived(session.items.reduce((s, i) => s + i.size, 0));
  const anyLocked = $derived(session.items.some((i) => i.needsPassword && !i.password));
  const mode = $derived(typeof tool.mode === 'function' ? tool.mode(opts) : tool.mode);
  const showSuffix = $derived(mode === 'each' && !!(tool.transform || tool.custom === 'workflow'));
  const reorderable = $derived(mode === 'all' && !tool.custom);
  const loading = $derived(session.items.some((i) => i.status === 'loading'));

  function onDragEnter(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    dragging++;
  }
  async function onDrop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    dragging = 0;
    session.addFiles(await filesFromDrop(e.dataTransfer));
  }

  function start() {
    session.process($state.snapshot(opts), tool.custom === 'workflow' ? ($state.snapshot(steps) as WorkflowStep[]) : undefined);
  }
</script>

<svelte:window
  ondragenter={onDragEnter}
  ondragleave={() => (dragging = Math.max(0, dragging - 1))}
  ondragover={(e) => e.dataTransfer?.types.includes('Files') && e.preventDefault()}
  ondrop={onDrop}
/>

<div class="head" style="--c:{tool.accent}">
  <a class="icon-btn back" href="#/" aria-label="Voltar"><Icon name="back" size={20} /></a>
  <span class="ico raised-sm"><Icon name={tool.icon} size={26} /></span>
  <div>
    <h1>{tool.title}</h1>
    <p class="muted">{tool.description}</p>
  </div>
</div>

{#if tool.custom === 'organize'}
  {#if !count}
    <DropZone accept="pdf" onfiles={(f) => session.addFiles(f)} />
  {:else}
    <div class="files-toolbar">
      <span class="muted">{count} arquivo{count > 1 ? 's' : ''}</span>
      <DropZone accept="pdf" compact onfiles={(f) => session.addFiles(f)} />
    </div>
    {#if anyLocked}
      <div class="locked">
        {#each session.items.filter((i) => i.needsPassword && !i.password) as item, i (item.id)}
          <FileCard {item} {session} index={i} />
        {/each}
      </div>
    {/if}
    <Organize {session} />
    {#if session.outputs.length}<Results {session} />{/if}
  {/if}
{:else}
  <div class="layout">
    <section class="files">
      {#if !count}
        <DropZone accept={tool.accept} onfiles={(f) => session.addFiles(f)} />
      {:else}
        <div class="files-toolbar">
          <span class="muted">{count} arquivo{count > 1 ? 's' : ''} · {formatBytes(totalSize)}</span>
          <div class="tb">
            {#if reorderable}
              <button class="btn small" onclick={() => session.sortByName()} title="Ordenar por nome"><Icon name="sortAz" size={16} /> A-Z</button>
            {/if}
            <DropZone accept={tool.accept} compact onfiles={(f) => session.addFiles(f)} />
            <button class="btn small" onclick={() => session.clear()} disabled={session.running}><Icon name="trash" size={16} /> Limpar</button>
          </div>
        </div>
        <div class="list">
          {#each session.items as item, i (item.id)}
            <FileCard {item} {session} index={i} draggable={reorderable} />
          {/each}
        </div>
      {/if}
      {#if session.outputs.length}<Results {session} />{/if}
    </section>

    <aside class="panel raised">
      <h2>{tool.custom === 'workflow' ? 'Etapas do fluxo' : 'Opções'}</h2>
      {#if tool.custom === 'workflow'}
        <WorkflowEditor bind:steps />
      {:else if tool.options.length}
        <OptionsForm options={tool.options} bind:values={opts} />
      {:else}
        <p class="muted small">Esta ferramenta não tem opções. Adicione os arquivos e clique no botão abaixo.</p>
      {/if}

      {#if anyLocked}
        <div class="field pwbox">
          <label for="gpw"><Icon name="lock" size={14} /> Senha dos arquivos protegidos</label>
          <form class="row" onsubmit={(e) => { e.preventDefault(); session.applyGlobalPassword(); }}>
            <input id="gpw" class="input" type={showPw ? 'text' : 'password'} bind:value={session.globalPassword} placeholder="Mesma senha para todos" autocomplete="off" />
            <button class="btn small" type="button" onclick={() => (showPw = !showPw)} aria-label="Mostrar senha"><Icon name="eye" size={16} /></button>
          </form>
          <p class="hint">Ou informe a senha individualmente em cada arquivo.</p>
        </div>
      {/if}

      {#if showSuffix}
        <details class="adv">
          <summary>Nome dos arquivos gerados</summary>
          <div class="field">
            <label for="sfx">Sufixo</label>
            <input id="sfx" class="input" bind:value={opts.__suffix} placeholder="(manter o mesmo nome)" />
            <p class="hint">Ex.: contrato.pdf → contrato{opts.__suffix || ''}.pdf</p>
          </div>
        </details>
      {/if}

      <div class="go">
        {#if session.running}
          <div class="bar"><i style="width:{Math.round(session.overall * 100)}%"></i></div>
        {/if}
        <button class="btn primary big" onclick={start} disabled={session.running || loading || !count}>
          {#if session.running}
            Processando… {Math.round(session.overall * 100)}%
          {:else}
            {tool.actionLabel} {#if count > 1 && mode === 'each'}<span class="pill">{count}</span>{/if}
            <Icon name="back" size={18} stroke={2.4} />
          {/if}
        </button>
      </div>
    </aside>
  </div>
{/if}

{#if dragging > 0}
  <div class="overlay" role="presentation">
    <div class="drop raised"><Icon name="upload" size={34} /><strong>Solte para adicionar</strong></div>
  </div>
{/if}

<style>
  .head { display: flex; align-items: center; gap: 18px; margin: 18px 0 30px; }
  .head h1 { font-size: 26px; font-weight: 800; }
  .head p { margin: 4px 0 0; max-width: 760px; font-size: 14.5px; }
  .ico { width: 58px; height: 58px; flex: none; display: grid; place-items: center; color: var(--c); border-radius: 18px; }
  .back { flex: none; }
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 30px; align-items: start; }
  .files-toolbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; }
  .tb { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .tb :global(.row) { display: contents; }
  .files-toolbar :global(.row) { display: flex; gap: 10px; }
  .list { display: flex; flex-direction: column; gap: 14px; }
  .locked { display: flex; flex-direction: column; gap: 12px; margin-bottom: 10px; }
  .panel { padding: 24px; position: sticky; top: 16px; display: flex; flex-direction: column; gap: 20px; max-height: calc(100vh - 32px); overflow: auto; scrollbar-width: thin; }
  .panel h2 { font-size: 17px; }
  .small { font-size: 13.5px; margin: 0; }
  .pwbox label { display: flex; align-items: center; gap: 6px; color: var(--warn); }
  .row { display: flex; gap: 8px; }
  .adv summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); padding: 4px 0; }
  .adv[open] summary { margin-bottom: 12px; }
  .go { display: flex; flex-direction: column; gap: 12px; margin-top: 4px; }
  .go .btn :global(svg) { transform: rotate(180deg); }
  .pill { background: rgba(255, 255, 255, 0.22); border-radius: 99px; padding: 1px 9px; font-size: 13px; }
  .overlay { position: fixed; inset: 0; background: color-mix(in srgb, var(--bg) 70%, transparent); backdrop-filter: blur(3px); display: grid; place-items: center; z-index: 40; pointer-events: none; }
  .drop { padding: 40px 60px; display: flex; flex-direction: column; align-items: center; gap: 12px; color: var(--accent); font-size: 18px; }
  @media (max-width: 640px) {
    .head .ico { display: none; }
    .head h1 { font-size: 22px; }
  }
  @media (max-width: 920px) {
    .layout { grid-template-columns: 1fr; }
    .panel { position: static; max-height: none; }
  }
</style>
