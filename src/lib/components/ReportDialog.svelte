<script lang="ts">
  import { reportUi, technicalData } from '../report.svelte';

  let dialog: HTMLDialogElement;
  let text = $state('');
  let data = $state('');
  let msg = $state('');
  const support = __SUPPORT__;
  const sendLabel = { whatsapp: 'Enviar pelo WhatsApp', email: 'Enviar por e-mail', link: 'Copiar e abrir a página', '': 'Copiar relato' }[support.type];

  $effect(() => {
    if (reportUi.open && !dialog.open) {
      data = technicalData();
      msg = '';
      dialog.showModal();
    }
  });

  const full = () => `RELATO DE PROBLEMA\n\n${text.trim() || '(sem descrição)'}\n\n--- Dados técnicos ---\n${data}`;

  function save() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([full()], { type: 'text/plain;charset=utf-8' }));
    a.download = 'relato-pdf-manager.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    msg = 'Relato salvo na pasta Downloads. Envie o arquivo para quem cuida dos programas.';
  }

  async function send() {
    let copied = true;
    try { await navigator.clipboard.writeText(full()); } catch { copied = false; }
    const short = encodeURIComponent(full().slice(0, 1500));
    if (support.type === 'whatsapp') open(`https://wa.me/${support.value.replace(/\D/g, '')}?text=${short}`, '_blank', 'noopener');
    else if (support.type === 'email') location.href = `mailto:${support.value}?subject=${encodeURIComponent('Problema no PDF Manager')}&body=${short}`;
    else if (support.type === 'link') open(support.value, '_blank', 'noopener');
    msg = !copied ? 'Não foi possível copiar. Use “Salvar em arquivo”.'
      : support.type ? 'Relato copiado também, caso precise colar.' : 'Relato copiado. Cole na conversa com quem cuida dos programas.';
  }
</script>

<dialog bind:this={dialog} class="raised" onclose={() => (reportUi.open = false)} aria-labelledby="rep-t">
  <h2 id="rep-t">Relatar problema</h2>
  <p class="muted">O relato leva só os dados técnicos abaixo. Seus documentos, nomes de arquivos e senhas não são incluídos.</p>
  <div class="field">
    <label for="rep-x">O que você estava fazendo e o que deu errado?</label>
    <textarea id="rep-x" class="input" rows="4" bind:value={text} placeholder="Ex.: comprimi um PDF e uma página saiu em branco."></textarea>
  </div>
  <details>
    <summary>Ver o que será enviado</summary>
    <pre>{data}</pre>
  </details>
  {#if msg}<p class="msg" role="status">{msg}</p>{/if}
  <div class="row">
    <button class="btn" onclick={() => dialog.close()}>Fechar</button>
    <button class="btn" onclick={save}>Salvar em arquivo</button>
    <button class="btn primary" onclick={send}>{sendLabel}</button>
  </div>
</dialog>

<style>
  dialog { border: 0; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35); color: var(--text); padding: 26px; width: min(580px, 92vw); }
  dialog::backdrop { background: rgba(15, 18, 25, 0.5); }
  h2 { font-size: 20px; }
  p { margin: 8px 0 18px; font-size: 14px; }
  textarea { width: 100%; resize: vertical; }
  details { margin: 16px 0; font-size: 13.5px; color: var(--muted); }
  summary { cursor: pointer; font-weight: 600; width: fit-content; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 200px; overflow: auto; font-size: 12px; margin: 8px 0 0; }
  .msg { font-weight: 600; }
  .row { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 14px; }
</style>
