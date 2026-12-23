<script lang="ts">
  // Atalhos de marcação aplicados a todos os arquivos da lista.
  import type { SvelteSet } from 'svelte/reactivity';
  import type { Session } from '../state.svelte';
  import { toast } from '../state.svelte';
  import { parseRanges } from '../engine/ranges';

  let { session, marks }: { session: Session; marks: SvelteSet<string> } = $props();
  let expr = $state('');

  function each(fn: (key: string, page: number, total: number) => void) {
    for (const it of session.items) for (let p = 1; p <= (it.pages ?? 0); p++) fn(`${it.id}:${p}`, p, it.pages!);
  }
  const only = (test: (p: number, total: number) => boolean) =>
    each((k, p, t) => (test(p, t) ? marks.add(k) : marks.delete(k)));

  function apply() {
    if (!expr.trim()) return;
    try {
      let n = 0;
      for (const it of session.items)
        for (const i of new Set(parseRanges(expr, it.pages ?? 0).flat())) {
          marks.add(`${it.id}:${i + 1}`);
          n++;
        }
      if (n) expr = '';
      else toast('Nenhuma página corresponde a esse número.', 'info');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  }
</script>

<p class="hint">Clique nas páginas para marcar. Para marcar várias seguidas, clique na primeira e depois na última segurando <b>Shift</b>.</p>

<div class="field">
  <span class="label">Marcar {session.items.length > 1 ? 'em todos os arquivos' : 'rapidamente'}</span>
  <div class="quick">
    <button class="btn small" onclick={() => only(() => true)}>Todas</button>
    <button class="btn small" onclick={() => marks.clear()}>Nenhuma</button>
    <button class="btn small" onclick={() => each((k) => (marks.has(k) ? marks.delete(k) : marks.add(k)))}>Inverter</button>
    <button class="btn small" onclick={() => only((p) => p % 2 === 1)}>Ímpares</button>
    <button class="btn small" onclick={() => only((p) => p % 2 === 0)}>Pares</button>
    <button class="btn small" onclick={() => only((p, t) => p === t)}>Última</button>
  </div>
</div>

<form class="field" onsubmit={(e) => { e.preventDefault(); apply(); }}>
  <label for="mark-expr">Marcar por número</label>
  <div class="row">
    <input id="mark-expr" class="input" bind:value={expr} placeholder="ex.: 1, 3-5, fim" />
    <button class="btn small" type="submit">Marcar</button>
  </div>
</form>

<style>
  .hint { margin: 0; }
  .quick { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .quick .btn { padding-left: 6px; padding-right: 6px; }
  .row { display: flex; gap: 10px; }
</style>
