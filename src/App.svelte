<script lang="ts">
  import Home from './lib/components/Home.svelte';
  import ToolView from './lib/components/ToolView.svelte';
  import Toasts from './lib/components/Toasts.svelte';
  import Icon from './lib/components/Icon.svelte';
  import ReportDialog from './lib/components/ReportDialog.svelte';
  import { reportUi } from './lib/report.svelte';
  import { toolById } from './lib/tools';
  import { pwa, install } from './lib/pwa.svelte';

  let route = $state(location.hash.replace(/^#\/?/, ''));
  let theme = $state(document.documentElement.dataset.theme || 'light');

  $effect(() => {
    const onHash = () => {
      route = location.hash.replace(/^#\/?/, '');
      window.scrollTo({ top: 0 });
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  });

  const tool = $derived(route ? toolById(route) : undefined);

  $effect(() => {
    document.title = tool ? `${tool.title} · PDF Manager` : 'PDF Manager — ferramentas de PDF offline';
  });

  function toggleTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('pdfm-theme', theme); } catch {}
  }
</script>

<header class="top">
  <a class="brand" href="#/" aria-label="Início">
    <span class="logo raised-sm">
      <svg viewBox="0 0 64 64" width="26" height="26" aria-hidden="true">
        <path d="M20 12h17l11 11v27a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4z" fill="url(#g)" />
        <path d="M37 12v9a2 2 0 0 0 2 2h9" fill="#c4cbff" />
        <path d="M23 36h18M23 43h12" stroke="#fff" stroke-width="4" stroke-linecap="round" />
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b6cff" /><stop offset="1" stop-color="#8a5bff" /></linearGradient></defs>
      </svg>
    </span>
    <span class="name">PDF<b>Manager</b></span>
  </a>
  <div class="badges">
    {#if pwa.canInstall}
      <button class="btn small primary" onclick={install} title="Instalar como aplicativo no computador"><Icon name="download" size={16} /> Instalar app</button>
    {/if}
    <span class="badge"><Icon name="shield" size={15} /> 100% local</span>
    <span class="badge hide-sm"><Icon name="zap" size={15} /> Offline e ilimitado</span>
    <button class="icon-btn" onclick={toggleTheme} title="Alternar tema" aria-label="Alternar tema claro/escuro">
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
    </button>
  </div>
</header>

<main>
  {#if tool}
    {#key tool.id}
      <ToolView {tool} />
    {/key}
  {:else}
    <Home />
  {/if}
</main>

<footer class="foot">
  Seus arquivos nunca saem deste computador · processamento no navegador com WebAssembly
  <br />Versão {__APP_VERSION__} · <button class="report" onclick={() => (reportUi.open = true)}>Relatar problema</button>
</footer>

<Toasts />
<ReportDialog />

<style>
  .top {
    max-width: 1240px; margin: 0 auto; padding: 22px 28px 8px;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
  }
  .brand { display: flex; align-items: center; gap: 12px; text-decoration: none; color: var(--text); }
  .logo { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 14px; }
  .name { font-size: 19px; letter-spacing: -0.02em; font-weight: 500; }
  .name b { font-weight: 800; margin-left: 2px; }
  .badges { display: flex; align-items: center; gap: 12px; }
  .badge { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--muted); padding: 7px 12px; border-radius: 99px; box-shadow: var(--inset-sm); }
  main { max-width: 1240px; margin: 0 auto; padding: 8px 28px 40px; }
  .foot { text-align: center; color: var(--muted); font-size: 12.5px; line-height: 1.9; padding: 10px 20px 28px; }
  .report { border: 0; background: none; padding: 0; cursor: pointer; text-decoration: underline; font-size: inherit; color: inherit; }
  .report:hover { color: var(--accent); }
  @media (max-width: 640px) {
    .hide-sm { display: none; }
    .top, main { padding-left: 16px; padding-right: 16px; }
  }
</style>
