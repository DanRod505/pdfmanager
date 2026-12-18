<script lang="ts">
  import { toasts } from '../state.svelte';
  import Icon from './Icon.svelte';
  import { fly } from 'svelte/transition';
</script>

<div class="toasts" aria-live="polite">
  {#each toasts as t (t.id)}
    <div class="toast raised-sm {t.kind}" transition:fly={{ y: 16, duration: 220 }}>
      <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'success' ? 'check' : 'info'} size={18} />
      <span>{t.text}</span>
    </div>
  {/each}
</div>

<style>
  .toasts { position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 10px; z-index: 50; width: min(92vw, 460px); }
  .toast { display: flex; gap: 10px; align-items: center; padding: 13px 16px; font-size: 14px; font-weight: 500; }
  .toast.error :global(svg) { color: var(--err); }
  .toast.success :global(svg) { color: var(--ok); }
  .toast.info :global(svg) { color: var(--accent); }
</style>
