<script lang="ts">
  // Miniatura de uma página, usada em "Organizar", "Remover" e "Extrair".
  import type { Snippet } from 'svelte';
  import type { InputItem } from '../types';
  import { thumbnail, cachedDoc } from '../engine/render';
  import Icon from './Icon.svelte';

  let {
    item, page, rotate = 0, selected = false, tone = 'accent', label, tools, onpreview,
  }: {
    item: InputItem; page: number; rotate?: number; selected?: boolean;
    tone?: 'accent' | 'danger' | 'ok'; label?: Snippet; tools?: Snippet; onpreview: () => void;
  } = $props();

  function lazy(img: HTMLImageElement) {
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      thumbnail(item.id, () => cachedDoc(`org:${item.id}`, item.file, item.password), page, 150)
        .then((u) => (img.src = u))
        .catch(() => {});
    }, { rootMargin: '300px' });
    io.observe(img);
    return { destroy: () => io.disconnect() };
  }
</script>

<div class="paper raised-sm {tone}" class:selected>
  <img alt="Página {page}" draggable="false" use:lazy style="transform: rotate({rotate}deg){rotate % 180 ? ' scale(.74)' : ''}" />
  {#if selected}<span class="veil"></span>{/if}
  <span class="mark" aria-hidden="true">{#if selected}<Icon name={tone === 'danger' ? 'trash' : 'check'} size={14} stroke={2.4} />{/if}</span>
  <div class="tools">
    <button class="icon-btn" title="Ampliar" aria-label="Ampliar página {page}" onclick={(e) => { e.stopPropagation(); onpreview(); }}><Icon name="eye" size={15} /></button>
    {@render tools?.()}
  </div>
</div>
<span class="cap">{#if label}{@render label()}{:else}{page}{/if}</span>

<style>
  .paper { --t: var(--accent); position: relative; width: 100%; aspect-ratio: 3 / 4; display: grid; place-items: center; padding: 10px; overflow: hidden; transition: box-shadow 0.15s; }
  .paper.danger { --t: var(--err); }
  .paper.ok { --t: var(--ok); }
  .paper.selected { box-shadow: 0 0 0 3px var(--t), var(--raised-sm); }
  img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; transition: transform 0.25s; background: #fff; min-width: 40%; min-height: 40%; user-select: none; color: transparent; }
  img:not([src]) { visibility: hidden; }
  .veil { position: absolute; inset: 0; background: color-mix(in srgb, var(--t) 20%, transparent); pointer-events: none; }
  .mark { position: absolute; top: 8px; left: 8px; width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center; color: #fff; background: color-mix(in srgb, var(--bg) 85%, transparent); border: 2px solid var(--faint); opacity: 0.75; pointer-events: none; }
  .selected .mark { background: var(--t); border-color: var(--t); opacity: 1; }
  .tools { position: absolute; bottom: 8px; left: 0; right: 0; display: flex; justify-content: center; gap: 5px; opacity: 0; transition: opacity 0.15s; }
  .paper:hover .tools, .tools:focus-within { opacity: 1; }
  .tools :global(.icon-btn) { width: 29px; height: 29px; border-radius: 10px; box-shadow: 0 1px 5px rgba(0, 0, 0, 0.3); }
  .cap { font-size: 12.5px; font-weight: 600; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  @media (hover: none) { .tools { opacity: 1; } }
</style>
