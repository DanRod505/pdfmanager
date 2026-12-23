<script lang="ts">
  // Visualização ampliada de uma página.
  import type { InputItem } from '../types';
  import { cachedDoc, renderPage } from '../engine/render';
  import Icon from './Icon.svelte';

  let { item, page, rotate = 0, onclose, onstep }: {
    item: InputItem; page: number; rotate?: number; onclose: () => void; onstep: (delta: number) => void;
  } = $props();

  let holder: HTMLDivElement;
  let failed = $state(false);

  $effect(() => {
    // lidos aqui, e não dentro do then(), para o efeito reagir à troca de página
    const [n, r] = [page, rotate];
    let stale = false;
    failed = false;
    cachedDoc(`org:${item.id}`, item.file, item.password)
      .then((d) => renderPage(d, n, 1.8, r))
      .then((r) => {
        if (!stale) holder.replaceChildren(r.canvas);
      })
      .catch(() => !stale && (failed = true));
    return () => (stale = true);
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') onclose();
    else if (e.key === 'ArrowLeft') onstep(-1);
    else if (e.key === 'ArrowRight') onstep(1);
  }
</script>

<svelte:window {onkeydown} />

<div class="back" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="box raised" role="dialog" aria-modal="true" aria-label="Página {page} de {item.name}">
    <header>
      <strong title={item.name}>{item.name}</strong>
      <span class="muted">Página {page}</span>
      <button class="icon-btn" aria-label="Página anterior" onclick={() => onstep(-1)}><Icon name="back" size={17} /></button>
      <button class="icon-btn flip" aria-label="Próxima página" onclick={() => onstep(1)}><Icon name="back" size={17} /></button>
      <button class="icon-btn" aria-label="Fechar" onclick={onclose}><Icon name="x" size={17} /></button>
    </header>
    {#if failed}<p class="muted">Não foi possível exibir esta página.</p>{/if}
    <div class="view" bind:this={holder}></div>
  </div>
</div>

<style>
  .back { position: fixed; inset: 0; z-index: 45; display: grid; place-items: center; background: rgba(15, 18, 25, 0.5); padding: 20px; }
  .box { box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35); padding: 14px; max-width: min(94vw, 1000px); max-height: 94vh; display: flex; flex-direction: column; gap: 12px; }
  header { display: flex; align-items: center; gap: 10px; }
  header strong { flex: 1; min-width: 0; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .flip { transform: rotate(180deg); }
  .view { display: grid; place-items: center; min-width: 200px; min-height: 200px; }
  .view :global(canvas) { max-width: 100%; max-height: calc(94vh - 90px); border-radius: 6px; background: #fff; }
</style>
