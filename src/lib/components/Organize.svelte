<script lang="ts">
  import type { Session } from '../state.svelte';
  import { toast, friendlyError } from '../state.svelte';
  import { thumbnail, cachedDoc, releaseDoc } from '../engine/render';
  import { run } from '../engine/pool';
  import { readBytes, baseName } from '../tools';
  import Icon from './Icon.svelte';
  import { flip } from 'svelte/animate';
  import { onDestroy } from 'svelte';

  let { session }: { session: Session } = $props();

  interface PageRef { key: string; itemId: string; page: number; rotate: number }
  let pages = $state<PageRef[]>([]);
  let dragIndex = $state<number | null>(null);
  let overIndex = $state<number | null>(null);
  let busy = $state(false);
  let progress = $state(0);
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
    // remove páginas de arquivos excluídos
    const ids = new Set(session.items.map((i) => i.id));
    if (pages.some((p) => !ids.has(p.itemId))) pages = pages.filter((p) => ids.has(p.itemId));
    for (const id of [...seen]) if (!ids.has(id)) seen.delete(id);
  });

  onDestroy(() => session.items.forEach((i) => releaseDoc(`org:${i.id}`)));

  const colors = ['#5b6cff', '#e11d48', '#16a34a', '#f59e0b', '#06b6d4', '#a855f7', '#f97316'];
  const colorOf = (id: string) => colors[Math.max(0, session.items.findIndex((i) => i.id === id)) % colors.length];

  function lazyThumb(img: HTMLImageElement, ref: PageRef) {
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const it = session.items.find((i) => i.id === ref.itemId);
      if (!it) return;
      thumbnail(it.id, () => cachedDoc(`org:${it.id}`, it.file, it.password), ref.page, 150).then((u) => (img.src = u)).catch(() => {});
    }, { rootMargin: '300px' });
    io.observe(img);
    return { destroy: () => io.disconnect() };
  }

  function drop(i: number) {
    if (dragIndex === null || dragIndex === i) return;
    const [p] = pages.splice(dragIndex, 1);
    pages.splice(i, 0, p);
    dragIndex = overIndex = null;
  }

  const rotateAll = (d: number) => pages.forEach((p) => (p.rotate = (p.rotate + d + 360) % 360));

  async function save() {
    if (!pages.length) return toast('Não há páginas para salvar.', 'error');
    busy = true;
    progress = 0.2;
    session.outputs.length = 0;
    const t0 = performance.now();
    try {
      const used = session.items.filter((i) => pages.some((p) => p.itemId === i.id));
      const files = await Promise.all(used.map(async (i) => ({ bytes: await readBytes(i), password: i.password || undefined })));
      const order = pages.map((p) => ({ file: used.findIndex((u) => u.id === p.itemId), page: p.page - 1, rotate: p.rotate }));
      progress = 0.5;
      const out: Uint8Array = await run('compose', [files, order]);
      session.elapsed = performance.now() - t0;
      session.pushOutput(`${baseName(used[0].name)}_organizado.pdf`, new Blob([out as BlobPart], { type: 'application/pdf' }), `${pages.length} páginas`);
      toast('PDF pronto!', 'success');
    } catch (e) {
      toast(friendlyError(e), 'error');
    } finally {
      busy = false;
      progress = 1;
    }
  }
</script>

<div class="bar-top raised-sm">
  <span class="muted">{pages.length} página{pages.length === 1 ? '' : 's'} · arraste para reordenar</span>
  <div class="acts">
    <button class="btn small" onclick={() => rotateAll(-90)}><Icon name="rotateL" size={16} /> Girar todas</button>
    <button class="btn small" onclick={() => rotateAll(90)}><Icon name="rotateR" size={16} /> Girar todas</button>
    <button class="btn small" onclick={() => pages.reverse()}>Inverter ordem</button>
    <button class="btn primary" onclick={save} disabled={busy || !pages.length}>
      <Icon name="download" size={18} /> {busy ? 'Gerando…' : 'Salvar PDF'}
    </button>
  </div>
</div>

<div class="grid">
  {#each pages as p, i (p.key)}
    <div
      class="tile"
      class:dragging={dragIndex === i}
      class:over={overIndex === i && dragIndex !== i}
      draggable="true"
      role="listitem"
      ondragstart={(e) => { dragIndex = i; e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', p.key); }}
      ondragover={(e) => { e.preventDefault(); overIndex = i; }}
      ondragleave={() => overIndex === i && (overIndex = null)}
      ondrop={(e) => { e.preventDefault(); e.stopPropagation(); drop(i); }}
      ondragend={() => (dragIndex = overIndex = null)}
      animate:flip={{ duration: 220 }}
    >
      <div class="paper raised-sm">
        <img alt="Página {p.page}" use:lazyThumb={p} style="transform: rotate({p.rotate}deg)" />
        <div class="tools">
          <button class="icon-btn" aria-label="Girar à esquerda" onclick={() => (p.rotate = (p.rotate + 270) % 360)}><Icon name="rotateL" size={15} /></button>
          <button class="icon-btn" aria-label="Girar à direita" onclick={() => (p.rotate = (p.rotate + 90) % 360)}><Icon name="rotateR" size={15} /></button>
          <button class="icon-btn danger" aria-label="Excluir página" onclick={() => pages.splice(i, 1)}><Icon name="trash" size={15} /></button>
        </div>
      </div>
      <span class="cap"><i style="background:{colorOf(p.itemId)}"></i>{i + 1}</span>
    </div>
  {/each}
</div>

<style>
  .bar-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 16px; margin: 22px 0; position: sticky; top: 10px; z-index: 5; }
  .acts { display: flex; gap: 10px; flex-wrap: wrap; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 26px 22px; }
  .tile { display: flex; flex-direction: column; align-items: center; gap: 10px; cursor: grab; }
  .tile.dragging { opacity: 0.4; }
  .tile.over .paper { box-shadow: 0 0 0 3px var(--accent), var(--raised-sm); }
  .paper { position: relative; width: 100%; aspect-ratio: 3 / 4; display: grid; place-items: center; padding: 10px; overflow: hidden; }
  .paper img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; transition: transform 0.25s; background: #fff; min-width: 40%; min-height: 40%; }
  .tools { position: absolute; bottom: 8px; left: 0; right: 0; display: flex; justify-content: center; gap: 6px; opacity: 0; transition: opacity 0.15s; }
  .tile:hover .tools, .tile:focus-within .tools { opacity: 1; }
  .tools .icon-btn { width: 30px; height: 30px; border-radius: 10px; }
  .cap { font-size: 12.5px; font-weight: 600; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  .cap i { width: 8px; height: 8px; border-radius: 50%; }
  @media (hover: none) { .tools { opacity: 1; } }
</style>
