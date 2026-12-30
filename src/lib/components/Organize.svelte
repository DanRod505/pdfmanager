<script lang="ts">
  import type { Session } from '../state.svelte';
  import { toast, friendlyError } from '../state.svelte';
  import { logError } from '../report.svelte';
  import { releaseDoc } from '../engine/render';
  import { run } from '../engine/pool';
  import { readBytes, baseName } from '../tools';
  import Icon from './Icon.svelte';
  import PageTile from './PageTile.svelte';
  import Preview from './Preview.svelte';
  import { flip } from 'svelte/animate';
  import { SvelteSet } from 'svelte/reactivity';
  import { onDestroy } from 'svelte';

  let { session }: { session: Session } = $props();

  interface PageRef { key: string; itemId: string; page: number; rotate: number }
  let pages = $state<PageRef[]>([]);
  const selected = new SvelteSet<string>();
  let history = $state.raw<PageRef[][]>([]);
  let lastKey: string | null = null;
  let previewKey = $state<string | null>(null);
  let busy = $state(false);
  const seen = new Set<string>();

  // acrescenta páginas de novos arquivos quando forem lidos
  $effect(() => {
    for (const it of session.items) {
      // respeita a ordem dos arquivos: espera os anteriores terminarem de carregar
      if (it.status === 'loading') break;
      if (!it.pages || seen.has(it.id) || (it.needsPassword && !it.password)) continue;
      seen.add(it.id);
      for (let p = 1; p <= it.pages; p++) pages.push({ key: `${it.id}:${p}`, itemId: it.id, page: p, rotate: 0 });
    }
  });

  onDestroy(() => {
    stopDrag();
    session.items.forEach((i) => releaseDoc(`org:${i.id}`));
  });

  const itemOf = (id: string) => session.items.find((i) => i.id === id)!;
  const colors = ['#5b6cff', '#e11d48', '#16a34a', '#f59e0b', '#06b6d4', '#a855f7', '#f97316'];
  const colorOf = (id: string) => colors[Math.max(0, session.items.findIndex((i) => i.id === id)) % colors.length];
  const manyFiles = $derived(session.items.length > 1);
  const preview = $derived(pages.find((p) => p.key === previewKey));

  // ---------------------------------------------------------------- edição
  function remember() {
    history = [...history.slice(-49), $state.snapshot(pages)];
  }
  function undo() {
    const prev = history.at(-1);
    if (!prev) return;
    history = history.slice(0, -1);
    pages = prev;
    selected.clear();
  }
  function removePages(keys: Set<string>) {
    if (!keys.size) return;
    remember();
    pages = pages.filter((p) => !keys.has(p.key));
    keys.forEach((k) => selected.delete(k));
  }
  function rotatePages(d: number, keys?: Set<string>) {
    remember();
    for (const p of pages) if (!keys || keys.has(p.key)) p.rotate = (p.rotate + d + 360) % 360;
  }
  function reverse() {
    remember();
    pages.reverse();
  }
  const target = () => (selected.size ? new Set(selected) : undefined);

  function click(key: string, shift: boolean) {
    if (shift && lastKey) {
      const a = pages.findIndex((p) => p.key === lastKey);
      const b = pages.findIndex((p) => p.key === key);
      if (a >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(pages[i].key);
    } else if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    lastKey = key;
  }

  // ---------------------------------------------------------------- arrastar
  // Feito com eventos de ponteiro, e não com o "drag and drop" do navegador:
  // aquele trata a miniatura como um arquivo e se confunde com o envio de PDFs.
  let drag = $state<{ keys: Set<string>; src: string; x: number; y: number; over: string | null; after: boolean } | null>(null);
  let press: { key: string; x: number; y: number; shift: boolean } | null = null;
  let raf = 0;

  function onpointerdown(e: PointerEvent, key: string) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    press = { key, x: e.clientX, y: e.clientY, shift: e.shiftKey };
  }

  function onpointermove(e: PointerEvent) {
    if (!press) return;
    if (!drag) {
      // no toque, arrastar serve para rolar a tela
      if (e.pointerType === 'touch' || busy || Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
      if (!(e.buttons & 1)) return stopDrag();
      const keys = selected.has(press.key) ? new Set(selected) : new Set([press.key]);
      const img = document.querySelector<HTMLImageElement>(`[data-key="${press.key}"] img`);
      drag = { keys, src: img?.src ?? '', x: e.clientX, y: e.clientY, over: null, after: false };
      raf = requestAnimationFrame(autoScroll);
    }
    if (!(e.buttons & 1)) return stopDrag(); // soltou fora da janela
    drag.x = e.clientX;
    drag.y = e.clientY;
    locate();
  }

  function locate() {
    if (!drag) return;
    const el = document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>('[data-key]');
    if (!el) return;
    const r = el.getBoundingClientRect();
    drag.over = el.dataset.key!;
    drag.after = drag.x > r.left + r.width / 2;
  }

  function autoScroll() {
    if (!drag) return;
    const edge = 90;
    const dy = drag.y < edge ? drag.y - edge : drag.y > innerHeight - edge ? drag.y - (innerHeight - edge) : 0;
    if (dy) {
      scrollBy(0, dy * 0.25);
      locate();
    }
    raf = requestAnimationFrame(autoScroll);
  }

  function onpointerup() {
    if (drag) {
      const { keys, over, after } = drag;
      if (over && !keys.has(over)) {
        remember();
        const moving = pages.filter((p) => keys.has(p.key));
        const rest = pages.filter((p) => !keys.has(p.key));
        rest.splice(rest.findIndex((p) => p.key === over) + (after ? 1 : 0), 0, ...moving);
        pages = rest;
      }
    } else if (press) click(press.key, press.shift);
    stopDrag();
  }

  function stopDrag() {
    cancelAnimationFrame(raf);
    press = null;
    drag = null;
  }

  function onkeydown(e: KeyboardEvent) {
    if (previewKey || (e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === 'Escape') drag ? stopDrag() : selected.clear();
    else if (e.key === 'Delete' && selected.size) removePages(new Set(selected));
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); pages.forEach((p) => selected.add(p.key)); }
  }

  function step(d: number) {
    const i = pages.findIndex((p) => p.key === previewKey);
    previewKey = pages[Math.max(0, Math.min(pages.length - 1, i + d))].key;
  }

  async function save() {
    if (!pages.length) return toast('Não há páginas para salvar.', 'error');
    busy = true;
    session.outputs.length = 0;
    const t0 = performance.now();
    try {
      const used = session.items.filter((i) => pages.some((p) => p.itemId === i.id));
      const files = await Promise.all(used.map(async (i) => ({ bytes: await readBytes(i), password: i.password || undefined })));
      const order = pages.map((p) => ({ file: used.findIndex((u) => u.id === p.itemId), page: p.page - 1, rotate: p.rotate }));
      const out: Uint8Array = await run('compose', [files, order]);
      session.elapsed = performance.now() - t0;
      session.pushOutput(`${baseName(used[0].name)}_organizado.pdf`, new Blob([out as BlobPart], { type: 'application/pdf' }), `${pages.length} páginas`);
      toast('PDF pronto!', 'success');
    } catch (e) {
      logError('organizar', e, session.items.map((i) => i.name));
      toast(friendlyError(e), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window {onpointermove} {onpointerup} onpointercancel={stopDrag} onblur={stopDrag} {onkeydown} />

<div class="bar-top raised-sm">
  <span class="muted">
    {#if selected.size}<b>{selected.size} selecionada{selected.size > 1 ? 's' : ''}</b> de {pages.length}
    {:else}{pages.length} página{pages.length === 1 ? '' : 's'} · arraste para mover, clique para selecionar{/if}
  </span>
  <div class="acts">
    <button class="btn small" onclick={undo} disabled={!history.length}>Desfazer</button>
    <button class="btn small" onclick={() => rotatePages(-90, target())}><Icon name="rotateL" size={16} /> Girar {selected.size ? '' : 'todas'}</button>
    <button class="btn small" onclick={() => rotatePages(90, target())}><Icon name="rotateR" size={16} /> Girar {selected.size ? '' : 'todas'}</button>
    {#if selected.size}
      <button class="btn small del" onclick={() => removePages(new Set(selected))}><Icon name="trash" size={16} /> Excluir</button>
      <button class="btn small" onclick={() => selected.clear()}>Limpar seleção</button>
    {:else}
      <button class="btn small" onclick={reverse}>Inverter ordem</button>
    {/if}
    <button class="btn primary" onclick={save} disabled={busy || !pages.length}>
      <Icon name="download" size={18} /> {busy ? 'Gerando…' : 'Salvar PDF'}
    </button>
  </div>
</div>

<div class="grid" class:grabbing={!!drag} role="listbox" aria-multiselectable="true" aria-label="Páginas">
  {#each pages as p, i (p.key)}
    <div
      class="tile"
      class:moving={drag?.keys.has(p.key)}
      class:before={drag && drag.over === p.key && !drag.after && !drag.keys.has(p.key)}
      class:after={drag && drag.over === p.key && drag.after && !drag.keys.has(p.key)}
      data-key={p.key}
      role="option"
      tabindex="0"
      aria-selected={selected.has(p.key)}
      aria-label="Página {i + 1}"
      onpointerdown={(e) => onpointerdown(e, p.key)}
      onkeydown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== ' ' && e.key !== 'Enter')) return;
        e.preventDefault();
        click(p.key, e.shiftKey);
      }}
      animate:flip={{ duration: 220 }}
    >
      <PageTile item={itemOf(p.itemId)} page={p.page} rotate={p.rotate} selected={selected.has(p.key)} onpreview={() => (previewKey = p.key)}>
        {#snippet label()}{#if manyFiles}<i class="file" style="background:{colorOf(p.itemId)}" title={itemOf(p.itemId).name}></i>{/if}{i + 1}{/snippet}
        {#snippet tools()}
          <button class="icon-btn" title="Girar" aria-label="Girar à direita" onclick={() => rotatePages(90, new Set([p.key]))}><Icon name="rotateR" size={15} /></button>
          <button class="icon-btn danger" title="Excluir" aria-label="Excluir página" onclick={() => removePages(new Set([p.key]))}><Icon name="trash" size={15} /></button>
        {/snippet}
      </PageTile>
    </div>
  {/each}
</div>

{#if manyFiles}
  <p class="legend muted">
    {#each session.items as it (it.id)}<span><i class="file" style="background:{colorOf(it.id)}"></i>{it.name}</span>{/each}
  </p>
{/if}

{#if drag}
  <div class="ghost" style="left:{drag.x}px; top:{drag.y}px">
    {#if drag.src}<img src={drag.src} alt="" />{/if}
    {#if drag.keys.size > 1}<b>{drag.keys.size}</b>{/if}
  </div>
{/if}

{#if preview}
  <Preview item={itemOf(preview.itemId)} page={preview.page} rotate={preview.rotate} onclose={() => (previewKey = null)} onstep={step} />
{/if}

<style>
  .bar-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 16px; margin: 22px 0; position: sticky; top: 10px; z-index: 5; }
  .bar-top b { color: var(--accent); }
  .acts { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .del { color: var(--err); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 26px 22px; }
  .grid.grabbing, .grid.grabbing * { cursor: grabbing !important; }
  .tile { position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px; cursor: grab; user-select: none; border-radius: var(--radius-sm); }
  .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
  .tile.moving { opacity: 0.35; }
  .tile.before::before, .tile.after::before { content: ''; position: absolute; top: 0; bottom: 28px; width: 4px; border-radius: 4px; background: var(--accent); }
  .tile.before::before { left: -13px; }
  .tile.after::before { right: -13px; }
  .file { display: inline-block; width: 8px; height: 8px; border-radius: 50%; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12.5px; margin-top: 22px; }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .ghost { position: fixed; z-index: 30; pointer-events: none; transform: translate(-50%, -40%) rotate(3deg); }
  .ghost img { width: 110px; display: block; border-radius: 6px; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35); background: #fff; }
  .ghost b { position: absolute; top: -10px; right: -10px; min-width: 26px; height: 26px; padding: 0 7px; border-radius: 99px; background: var(--accent); color: #fff; display: grid; place-items: center; font-size: 13px; }
</style>
