<script lang="ts">
  import Icon from './Icon.svelte';

  let {
    accept,
    onfiles,
    compact = false,
  }: { accept: 'pdf' | 'image'; onfiles: (f: File[]) => void; compact?: boolean } = $props();

  let fileInput: HTMLInputElement;
  let dirInput: HTMLInputElement;
  const acceptAttr = $derived(accept === 'pdf' ? 'application/pdf,.pdf' : 'image/*');

  function pick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    if (input.files?.length) onfiles([...input.files]);
    input.value = '';
  }
</script>

<input bind:this={fileInput} type="file" multiple accept={acceptAttr} hidden onchange={pick} />
<input bind:this={dirInput} type="file" hidden onchange={pick} {...{ webkitdirectory: true }} />

{#if compact}
  <div class="row">
    <button class="btn small" onclick={() => fileInput.click()}><Icon name="plus" size={16} /> Adicionar arquivos</button>
    <button class="btn small" onclick={() => dirInput.click()}><Icon name="folder" size={16} /> Pasta</button>
  </div>
{:else}
  <div class="zone inset" role="button" tabindex="0" onclick={() => fileInput.click()} onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && fileInput.click()}>
    <span class="up raised"><Icon name="upload" size={30} /></span>
    <h3>Arraste {accept === 'pdf' ? 'PDFs' : 'imagens'} ou pastas aqui</h3>
    <p class="muted">ou clique para escolher — quantos arquivos quiser</p>
    <div class="row">
      <button class="btn primary" onclick={(e) => { e.stopPropagation(); fileInput.click(); }}><Icon name="plus" size={18} /> Selecionar arquivos</button>
      <button class="btn" onclick={(e) => { e.stopPropagation(); dirInput.click(); }}><Icon name="folder" size={18} /> Selecionar pasta</button>
    </div>
  </div>
{/if}

<style>
  .zone { padding: 56px 24px; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; cursor: pointer; transition: box-shadow 0.2s; }
  .zone:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
  .up { width: 76px; height: 76px; border-radius: 24px; display: grid; place-items: center; color: var(--accent); margin-bottom: 14px; }
  h3 { font-size: 19px; }
  p { margin: 0 0 18px; }
  .row { display: flex; gap: 12px; flex-wrap: wrap; justify-content: center; }
</style>
