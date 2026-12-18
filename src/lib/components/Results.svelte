<script lang="ts">
  import type { Session } from '../state.svelte';
  import { formatBytes, toast } from '../state.svelte';
  import { download, canSaveToFolder, saveToFolder } from '../files';
  import Icon from './Icon.svelte';
  import { zip } from 'fflate';

  let { session }: { session: Session } = $props();
  let zipping = $state(false);
  let saving = $state(false);

  const total = $derived(session.outputs.reduce((s, o) => s + o.blob.size, 0));

  function open(o: { blob: Blob }) {
    const url = URL.createObjectURL(o.blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  }

  async function downloadZip() {
    if (session.outputs.length === 1) return download(session.outputs[0].blob, session.outputs[0].name);
    zipping = true;
    try {
      const files: Record<string, [Uint8Array, { level: 0 }]> = {};
      for (const o of session.outputs) files[o.name] = [new Uint8Array(await o.blob.arrayBuffer()), { level: 0 }];
      const data = await new Promise<Uint8Array>((res, rej) => zip(files, (err, d) => (err ? rej(err) : res(d))));
      download(new Blob([data as BlobPart], { type: 'application/zip' }), `${session.tool.id}_${new Date().toISOString().slice(0, 10)}.zip`);
    } catch (e: any) {
      toast('Falha ao gerar o .zip: ' + (e?.message || e), 'error');
    } finally {
      zipping = false;
    }
  }

  async function toFolder() {
    saving = true;
    try {
      const name = await saveToFolder(session.outputs);
      toast(`${session.outputs.length} arquivo(s) salvos em “${name}”.`, 'success');
    } catch (e: any) {
      if (e?.name !== 'AbortError') toast('Não foi possível salvar na pasta: ' + (e?.message || e), 'error');
    } finally {
      saving = false;
    }
  }
</script>

<section class="results raised">
  <header>
    <div>
      <h3><span class="okc"><Icon name="check" size={16} stroke={2.6} /></span> {session.outputs.length} arquivo{session.outputs.length > 1 ? 's' : ''} pronto{session.outputs.length > 1 ? 's' : ''}</h3>
      <p class="muted">{formatBytes(total)} · em {(session.elapsed / 1000).toFixed(1).replace('.', ',')} s</p>
    </div>
    <div class="acts">
      {#if canSaveToFolder}
        <button class="btn" onclick={toFolder} disabled={saving}><Icon name="folder" size={18} /> {saving ? 'Salvando…' : 'Salvar em pasta'}</button>
      {/if}
      <button class="btn primary" onclick={downloadZip} disabled={zipping}>
        <Icon name="download" size={18} />
        {session.outputs.length > 1 ? (zipping ? 'Compactando…' : 'Baixar tudo (.zip)') : 'Baixar'}
      </button>
    </div>
  </header>

  <ul class="list scroll-thin">
    {#each session.outputs as o (o.id)}
      <li class="inset-sm">
        <div class="info">
          <strong title={o.name}>{o.name}</strong>
          <span class="muted">
            {formatBytes(o.blob.size)}
            {#if o.note}· {o.note}{/if}
          </span>
        </div>
        {#if o.blob.type === 'application/pdf' || o.blob.type.startsWith('image/')}
          <button class="icon-btn" title="Visualizar" aria-label="Visualizar {o.name}" onclick={() => open(o)}><Icon name="eye" size={17} /></button>
        {/if}
        <button class="icon-btn" title="Baixar" aria-label="Baixar {o.name}" onclick={() => download(o.blob, o.name)}><Icon name="download" size={17} /></button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .results { padding: 22px; margin-top: 26px; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 16px; }
  h3 { font-size: 17px; display: flex; align-items: center; gap: 10px; }
  header p { margin: 2px 0 0 34px; font-size: 13px; }
  .okc { width: 24px; height: 24px; border-radius: 50%; background: var(--ok); color: #fff; display: grid; place-items: center; }
  .acts { display: flex; gap: 12px; flex-wrap: wrap; }
  .list { list-style: none; margin: 0; padding: 4px; display: flex; flex-direction: column; gap: 10px; max-height: 420px; overflow: auto; }
  li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .info strong { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .info span { font-size: 12.5px; }
</style>
