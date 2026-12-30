<script lang="ts">
  import { reportUi } from '../report.svelte';
  import type { InputItem } from '../types';
  import type { Session } from '../state.svelte';
  import { formatBytes } from '../state.svelte';
  import { thumbnail, cachedDoc, releaseDoc } from '../engine/render';
  import Icon from './Icon.svelte';

  let { item, session, index, draggable = false }: { item: InputItem; session: Session; index: number; draggable?: boolean } = $props();

  let thumb = $state<string | null>(null);
  let pw = $state('');
  let el: HTMLElement;

  $effect(() => {
    if (item.kind !== 'image') return;
    const url = URL.createObjectURL(item.file);
    thumb = url;
    return () => URL.revokeObjectURL(url);
  });

  $effect(() => {
    // miniatura sob demanda (somente quando visível)
    if (thumb || item.kind === 'image') return;
    if (item.status === 'loading' || (item.needsPassword && !item.password) || (item.status === 'error' && !item.pages)) return;
    const password = item.password;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const key = `card:${item.id}`;
      thumbnail(item.id, () => cachedDoc(key, item.file, password), 1, 150)
        .then((u) => (thumb = u))
        .catch(() => {})
        .finally(() => releaseDoc(key));
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  });

  async function unlock() {
    await session.tryPassword(item, pw);
  }
</script>

<article class="card raised-sm" class:done={item.status === 'done'} class:error={item.status === 'error'} bind:this={el}>
  <div class="thumb inset-sm">
    {#if thumb}
      <img src={thumb} alt="" loading="lazy" draggable="false" />
    {:else if item.needsPassword && !item.password}
      <Icon name="lock" size={26} />
    {:else}
      <span class="sk"></span>
    {/if}
    {#if item.status === 'done'}<span class="badge ok-b"><Icon name="check" size={14} stroke={2.6} /></span>{/if}
  </div>

  <div class="meta">
    <strong title={item.name}>{item.name}</strong>
    <span class="sub">
      {formatBytes(item.size)}
      {#if item.pages}· {item.pages} pág.{/if}
      {#if item.signatures}· <span class="tag sig">{item.signatures} assinatura{item.signatures > 1 ? 's' : ''}</span>{/if}
      {#if item.encrypted}· <span class="tag">{item.needsPassword && !item.password ? 'com senha' : 'protegido'}</span>{/if}
      {#if item.damaged}· <span class="tag warn">danificado</span>{/if}
    </span>

    {#if item.needsPassword && !item.password && item.status !== 'processing'}
      <form class="pwrow" onsubmit={(e) => { e.preventDefault(); unlock(); }}>
        <input class="input" type="password" placeholder="Senha deste arquivo" bind:value={pw} autocomplete="off" />
        <button class="btn small" type="submit">OK</button>
      </form>
    {/if}

    {#if item.status === 'processing'}
      <div class="bar"><i style="width:{Math.round(item.progress * 100)}%"></i></div>
      <span class="msg">{item.message}</span>
    {:else if item.status === 'error'}
      <span class="msg err">{item.error}{#if !/senha/i.test(item.error)} <button class="report" onclick={() => (reportUi.open = true)}>Relatar problema</button>{/if}</span>
    {:else if item.status === 'done' && item.message}
      <span class="msg ok">{item.message}</span>
    {:else if item.status === 'loading'}
      <span class="msg">Lendo arquivo…</span>
    {/if}
  </div>

  <div class="acts">
    {#if draggable}
      <button class="icon-btn" title="Mover para cima" aria-label="Mover para cima" disabled={index === 0} onclick={() => session.move(index, index - 1)}><Icon name="up" size={16} /></button>
      <button class="icon-btn" title="Mover para baixo" aria-label="Mover para baixo" disabled={index === session.items.length - 1} onclick={() => session.move(index, index + 1)}><Icon name="down" size={16} /></button>
    {/if}
    <button class="icon-btn danger" title="Remover" aria-label="Remover arquivo" disabled={session.running} onclick={() => session.remove(item.id)}><Icon name="x" size={16} /></button>
  </div>
</article>

<style>
  .report { border: 0; background: none; padding: 0; cursor: pointer; text-decoration: underline; font: inherit; color: var(--muted); }
  .card { display: flex; gap: 14px; align-items: center; padding: 12px; transition: box-shadow 0.2s; }
  .thumb { position: relative; width: 52px; height: 66px; flex: none; display: grid; place-items: center; overflow: hidden; border-radius: 10px; color: var(--muted); }
  .thumb img { width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .sk { width: 60%; height: 70%; border-radius: 4px; background: linear-gradient(90deg, var(--sd) 0%, var(--sl) 50%, var(--sd) 100%); background-size: 200% 100%; animation: sh 1.4s infinite linear; opacity: 0.5; }
  @keyframes sh { to { background-position: -200% 0; } }
  .badge { position: absolute; right: 3px; bottom: 3px; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; color: #fff; }
  .ok-b { background: var(--ok); }
  .meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .meta strong { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { font-size: 12.5px; color: var(--muted); }
  .tag { color: var(--accent); font-weight: 600; }
  .tag.sig { color: #7c3aed; }
  .tag.warn { color: var(--warn); }
  .msg { font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bar { margin-top: 2px; }
  .pwrow { display: flex; gap: 8px; margin-top: 4px; }
  .pwrow .input { padding: 7px 11px; font-size: 13px; }
  .acts { display: flex; gap: 8px; }
  .acts .icon-btn { width: 32px; height: 32px; }
  .acts .icon-btn:disabled { opacity: 0.35; cursor: default; }
  :root[data-theme='dark'] .tag.sig { color: #b794ff; }
</style>
