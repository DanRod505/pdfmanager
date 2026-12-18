<script lang="ts">
  import { tools, categories } from '../tools';
  import Icon from './Icon.svelte';

  let query = $state('');
  let cat = $state('todos');

  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const list = $derived(
    tools.filter(
      (t) =>
        (cat === 'todos' || t.category === cat) &&
        (!query || norm(`${t.title} ${t.short} ${t.description}`).includes(norm(query))),
    ),
  );
</script>

<section class="hero">
  <h1>Todas as ferramentas de PDF,<br /><span>no seu computador.</span></h1>
  <p>Juntar, dividir, comprimir, proteger com senha, OCR e corrigir assinaturas digitais — em lote, sem limites e sem enviar nada para a internet.</p>
  <label class="search inset-sm">
    <Icon name="search" size={18} />
    <input placeholder="Buscar ferramenta…" bind:value={query} aria-label="Buscar ferramenta" />
  </label>
</section>

<nav class="cats" aria-label="Categorias">
  {#each categories as c}
    <button class="btn small" class:active={cat === c.id} onclick={() => (cat = c.id)}>{c.label}</button>
  {/each}
</nav>

<section class="grid">
  {#each list as t (t.id)}
    <a class="card raised" href="#/{t.id}" style="--c:{t.accent}">
      <span class="ico inset-sm"><Icon name={t.icon} size={24} /></span>
      <span class="txt">
        <strong>{t.title}</strong>
        <small>{t.short}</small>
      </span>
      {#if t.featured}<span class="dot" title="Mais usada"></span>{/if}
    </a>
  {:else}
    <p class="muted empty">Nenhuma ferramenta encontrada para “{query}”.</p>
  {/each}
</section>

<style>
  .hero { text-align: center; padding: 34px 0 22px; }
  .hero h1 { font-size: clamp(28px, 4.4vw, 46px); line-height: 1.12; font-weight: 800; }
  .hero h1 span { background: linear-gradient(135deg, var(--accent), var(--accent-2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .hero p { max-width: 640px; margin: 16px auto 26px; color: var(--muted); font-size: 16px; }
  .search { max-width: 460px; margin: 0 auto; display: flex; align-items: center; gap: 10px; padding: 0 16px; color: var(--muted); border-radius: 16px; }
  .search input { flex: 1; border: 0; outline: 0; background: transparent; padding: 14px 0; font-size: 15px; color: var(--text); }
  .cats { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin: 18px 0 30px; }
  .cats .active { color: var(--accent); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 24px; }
  .card {
    position: relative; display: flex; gap: 16px; align-items: center; padding: 20px; text-decoration: none; color: var(--text);
    transition: box-shadow 0.2s ease, transform 0.2s ease;
  }
  .card:hover { transform: translateY(-2px); }
  .card:active { box-shadow: var(--inset); transform: none; }
  .card:focus-visible { outline: 2px solid var(--c); outline-offset: 4px; }
  .ico { width: 54px; height: 54px; flex: none; display: grid; place-items: center; color: var(--c); border-radius: 16px; }
  .txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .txt strong { font-size: 15.5px; font-weight: 700; }
  .txt small { color: var(--muted); font-size: 13px; line-height: 1.35; }
  .dot { position: absolute; top: 14px; right: 14px; width: 8px; height: 8px; border-radius: 50%; background: var(--c); box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 18%, transparent); }
  .empty { grid-column: 1 / -1; text-align: center; }
</style>
