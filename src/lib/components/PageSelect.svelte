<script lang="ts">
  // Seleção visual de páginas, agrupadas por arquivo (Remover / Extrair páginas).
  import type { SvelteSet } from 'svelte/reactivity';
  import type { Session } from '../state.svelte';
  import type { InputItem } from '../types';
  import { releaseDoc } from '../engine/render';
  import FileCard from './FileCard.svelte';
  import PageTile from './PageTile.svelte';
  import Preview from './Preview.svelte';
  import { onDestroy } from 'svelte';

  let { session, marks, mode }: { session: Session; marks: SvelteSet<string>; mode: 'keep' | 'remove' } = $props();

  // com muitos arquivos, começa recolhido para não pesar
  let toggled = $state<Record<string, boolean>>({});
  const isOpen = (id: string) => toggled[id] ?? session.items.length <= 6;
  let last: { id: string; page: number } | null = null;
  let preview = $state<{ item: InputItem; page: number } | null>(null);

  const used = new Set<string>();
  $effect(() => session.items.forEach((i) => used.add(i.id)));
  onDestroy(() => used.forEach((id) => releaseDoc(`org:${id}`)));

  const countOf = (it: InputItem) => {
    let n = 0;
    for (let p = 1; p <= (it.pages ?? 0); p++) if (marks.has(`${it.id}:${p}`)) n++;
    return n;
  };

  function toggle(it: InputItem, page: number, shift: boolean) {
    const key = `${it.id}:${page}`;
    const on = !marks.has(key);
    if (shift && last?.id === it.id) {
      const [a, b] = [Math.min(last.page, page), Math.max(last.page, page)];
      for (let p = a; p <= b; p++) marks.add(`${it.id}:${p}`);
    } else if (on) marks.add(key);
    else marks.delete(key);
    last = { id: it.id, page };
  }
</script>

<div class="list">
  {#each session.items as item, i (item.id)}
    {@const n = countOf(item)}
    <section>
      <FileCard {item} {session} index={i} />
      {#if item.pages && !(item.needsPassword && !item.password)}
        <button class="btn small ghost fold" aria-expanded={isOpen(item.id)} onclick={() => (toggled[item.id] = !isOpen(item.id))}>
          {isOpen(item.id) ? 'Ocultar páginas' : 'Ver páginas'}
          {#if n}<b class={mode}>{n} de {item.pages} {mode === 'keep' ? 'para manter' : 'para excluir'}</b>{/if}
        </button>
        {#if mode === 'remove' && n === item.pages}<p class="err note">Deixe pelo menos uma página sem marcar.</p>{/if}
        {#if isOpen(item.id)}
          <div class="grid" role="listbox" aria-multiselectable="true" aria-label="Páginas de {item.name}">
            {#each { length: item.pages } as _, k (k)}
              {@const on = marks.has(`${item.id}:${k + 1}`)}
              <div
                class="tile"
                role="option"
                tabindex="0"
                aria-selected={on}
                aria-label="Página {k + 1}"
                onclick={(e) => toggle(item, k + 1, e.shiftKey)}
                onkeydown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== ' ' && e.key !== 'Enter')) return;
                  e.preventDefault();
                  toggle(item, k + 1, e.shiftKey);
                }}
              >
                <PageTile {item} page={k + 1} selected={on} tone={mode === 'keep' ? 'ok' : 'danger'} onpreview={() => (preview = { item, page: k + 1 })} />
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </section>
  {/each}
</div>

{#if preview}
  <Preview
    item={preview.item}
    page={preview.page}
    onclose={() => (preview = null)}
    onstep={(d) => preview && (preview.page = Math.max(1, Math.min(preview.item.pages ?? 1, preview.page + d)))}
  />
{/if}

<style>
  .list { display: flex; flex-direction: column; gap: 24px; }
  .fold { margin: 10px 0 0; color: var(--muted); }
  .fold b { font-weight: 700; }
  b.remove { color: var(--err); }
  b.keep { color: var(--ok); }
  .note { margin: 4px 12px 0; font-size: 13px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 22px 18px; padding: 14px 4px 4px; }
  .tile { display: flex; flex-direction: column; align-items: center; gap: 9px; cursor: pointer; user-select: none; border-radius: var(--radius-sm); }
  .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
</style>
