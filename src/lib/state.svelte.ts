import type { InputItem, Output, ToolDef, RunCtx, TransformResult } from './types';
import { logError } from './report.svelte';
import { run, poolSize } from './engine/pool';
import { baseName, defaultOptions, readBytes, toolById } from './tools';

// ------------------------------------------------------------------ toasts
export const toasts = $state<{ id: number; text: string; kind: 'info' | 'error' | 'success' }[]>([]);
let toastId = 0;
export function toast(text: string, kind: 'info' | 'error' | 'success' = 'info', ms = 4200) {
  const id = ++toastId;
  toasts.push({ id, text, kind });
  setTimeout(() => {
    const i = toasts.findIndex((t) => t.id === id);
    if (i >= 0) toasts.splice(i, 1);
  }, ms);
}

// ------------------------------------------------------------------ preferências
const OPT_KEY = (id: string) => `pdfm-opts-${id}`;
const SECRET = /password|confirm/i;

export function loadOptions(tool: ToolDef): Record<string, any> {
  const o = defaultOptions(tool);
  o.__suffix = tool.suffix;
  try {
    const saved = JSON.parse(localStorage.getItem(OPT_KEY(tool.id)) || '{}');
    for (const k in saved) if (!SECRET.test(k)) o[k] = saved[k];
  } catch {}
  return o;
}

export function saveOptions(tool: ToolDef, o: Record<string, any>) {
  const copy: Record<string, any> = {};
  for (const k in o) if (!SECRET.test(k)) copy[k] = o[k];
  try {
    localStorage.setItem(OPT_KEY(tool.id), JSON.stringify(copy));
  } catch {}
}

// ------------------------------------------------------------------ sessão da ferramenta
export interface WorkflowStep {
  uid: number;
  toolId: string;
  opts: Record<string, any>;
}

export class Session {
  items = $state<InputItem[]>([]);
  outputs = $state<Output[]>([]);
  running = $state(false);
  overall = $state(0);
  globalPassword = $state('');
  startedAt = 0;
  elapsed = $state(0);

  constructor(public tool: ToolDef) {}

  get needsPassword() {
    return this.items.some((i) => i.needsPassword && !i.password);
  }

  async addFiles(files: File[]) {
    const accept = this.tool.accept;
    const ok = files.filter((f) =>
      accept === 'pdf' ? /\.pdf$/i.test(f.name) || f.type === 'application/pdf' : /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name),
    );
    const ignored = files.length - ok.length;
    if (ignored) toast(`${ignored} arquivo(s) ignorado(s): formato não suportado nesta ferramenta.`, 'info');
    const added: InputItem[] = ok.map((file) => ({
      id: crypto.randomUUID(),
      file,
      name: file.name,
      size: file.size,
      kind: accept,
      pages: null,
      encrypted: false,
      needsPassword: false,
      password: '',
      signatures: 0,
      damaged: false,
      status: accept === 'pdf' ? 'loading' : 'ready',
      progress: 0,
      message: '',
      error: '',
    }));
    this.items.push(...added);
    if (accept !== 'pdf') return;
    // inspeção em paralelo (páginas, senha, assinaturas)
    await Promise.all(
      added.map(async (a) => {
        const item = this.items.find((i) => i.id === a.id);
        if (!item) return;
        try {
          const info = await run('inspect', [await readBytes(item)]);
          Object.assign(item, info, { status: 'ready' });
          if (info.needsPassword && this.globalPassword) await this.tryPassword(item, this.globalPassword, true);
        } catch (e: any) {
          logError('ler arquivo', e, [item.name]);
          item.status = 'error';
          item.error = e?.message || 'Não foi possível ler o arquivo.';
        }
      }),
    );
  }

  async tryPassword(item: InputItem, pw: string, silent = false) {
    if (!pw) return false;
    const ok = await run('checkPassword', [await readBytes(item), pw]);
    if (ok) {
      item.password = pw;
      item.needsPassword = false;
      try {
        const bytes: Uint8Array = await run('decrypt', [await readBytes(item), pw]);
        const info = await run('inspect', [bytes]);
        item.pages = info.pages;
        item.signatures = info.signatures;
      } catch {}
    } else if (!silent) toast(`Senha incorreta para “${item.name}”.`, 'error');
    return ok;
  }

  async applyGlobalPassword() {
    const pw = this.globalPassword;
    if (!pw) return;
    const targets = this.items.filter((i) => i.needsPassword && !i.password);
    const res = await Promise.all(targets.map((t) => this.tryPassword(t, pw, true)));
    const fail = res.filter((r) => !r).length;
    if (fail) toast(`A senha não abriu ${fail} arquivo(s).`, 'error');
    else if (targets.length) toast('Senha aceita.', 'success', 2000);
  }

  remove(id: string) {
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) this.items.splice(i, 1);
  }

  clear() {
    this.items.length = 0;
    this.outputs.length = 0;
  }

  move(from: number, to: number) {
    if (to < 0 || to >= this.items.length || from === to) return;
    const [it] = this.items.splice(from, 1);
    this.items.splice(to, 0, it);
  }

  sortByName() {
    this.items.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  }

  pushOutput(name: string, blob: Blob, note?: string, sourceSize?: number) {
    const taken = new Set(this.outputs.map((o) => o.name.toLowerCase()));
    let final = name;
    if (taken.has(final.toLowerCase())) {
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      let n = 2;
      while (taken.has(`${stem} (${n})${ext}`.toLowerCase())) n++;
      final = `${stem} (${n})${ext}`;
    }
    this.outputs.push({ id: crypto.randomUUID(), name: final, blob, note, sourceSize });
  }

  /**
   * Executa a ferramenta sobre os arquivos. `steps` é usado pelo Fluxo em lote;
   * `pagesByItem` traz as páginas marcadas em cada arquivo (seleção visual).
   */
  async process(opts: Record<string, any>, steps?: WorkflowStep[], pagesByItem?: Record<string, string>) {
    const tool = this.tool;
    const ready = this.items.filter(
      (i) =>
        i.status !== 'loading' &&
        !(i.status === 'error' && !i.pages && i.kind === 'pdf') &&
        (!pagesByItem || pagesByItem[i.id]),
    );
    if (!ready.length) return toast('Adicione arquivos primeiro.', 'error');
    if (tool.minFiles && ready.length < tool.minFiles) return toast(`Adicione pelo menos ${tool.minFiles} arquivos.`, 'error');
    const err = pagesByItem ? null : tool.validate?.(opts, ready);
    if (err) return toast(err, 'error');
    if (steps) {
      if (!steps.length) return toast('Adicione pelo menos uma etapa ao fluxo.', 'error');
      for (const s of steps) {
        const t = toolById(s.toolId)!;
        const e = t.validate?.(s.opts, ready);
        if (e) return toast(`${t.title}: ${e}`, 'error');
      }
    }
    const locked = ready.filter((i) => i.needsPassword && !i.password);
    if (locked.length && this.globalPassword) await this.applyGlobalPassword();
    const stillLocked = ready.filter((i) => i.needsPassword && !i.password);
    if (stillLocked.length && tool.id !== 'desbloquear')
      return toast(`${stillLocked.length} arquivo(s) precisam de senha para abrir.`, 'error');

    saveOptions(tool, opts);
    this.outputs.length = 0;
    this.running = true;
    this.overall = 0;
    this.startedAt = performance.now();
    const timer = setInterval(() => (this.elapsed = performance.now() - this.startedAt), 250);
    for (const it of ready) {
      it.status = 'processing';
      it.progress = 0;
      it.error = '';
      it.message = 'Na fila';
    }

    const mode = typeof tool.mode === 'function' ? tool.mode(opts) : tool.mode;
    const suffix = opts.__suffix ?? tool.suffix;
    try {
      if (mode === 'all') {
        const ctx: RunCtx = {
          password: this.globalPassword || undefined,
          progress: (v, l) => {
            this.overall = v;
            for (const it of ready) {
              it.progress = v;
              it.message = l || 'Processando';
            }
          },
        };
        const res = await tool.all!(ready, opts, ctx);
        res.forEach((r) => this.pushOutput(r.name, r.blob, r.note));
        for (const it of ready) {
          it.status = 'done';
          it.progress = 1;
          it.message = 'Concluído';
        }
      } else {
        const concurrency = Math.max(1, Math.min(tool.concurrency ?? (steps?.some((s) => toolById(s.toolId)?.concurrency === 1) ? 1 : poolSize), ready.length));
        let next = 0;
        let finished = 0;
        const worker = async () => {
          while (next < ready.length) {
            const item = ready[next++];
            const ctx: RunCtx = {
              item,
              password: item.password || (item.encrypted ? this.globalPassword : '') || undefined,
              progress: (v, l) => {
                item.progress = Math.max(0, Math.min(1, v));
                if (l) item.message = l;
              },
            };
            ctx.progress(0, 'Processando');
            try {
              let results: { name: string; blob: Blob; note?: string }[];
              if (steps) results = await runWorkflow(item, steps, suffix, ctx);
              else if (tool.each) results = await tool.each(item, opts, ctx);
              else {
                const r = await tool.transform!(await readBytes(item), pagesByItem ? { ...opts, ranges: pagesByItem[item.id] } : opts, ctx);
                results = [{ name: `${baseName(item.name)}${suffix}.pdf`, blob: new Blob([r.bytes as BlobPart], { type: 'application/pdf' }), note: r.note }];
              }
              results.forEach((r) => this.pushOutput(r.name, r.blob, r.note, item.size));
              item.status = 'done';
              item.progress = 1;
              item.message = results[0]?.note || 'Concluído';
            } catch (e: any) {
              logError(tool.id, e, [item.name, baseName(item.name)]);
              item.status = 'error';
              item.error = friendlyError(e);
              item.message = '';
            }
            finished++;
            this.overall = finished / ready.length;
          }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));
      }
    } catch (e: any) {
      logError(tool.id, e, ready.map((i) => i.name));
      for (const it of ready) if (it.status === 'processing') {
        it.status = 'error';
        it.error = friendlyError(e);
      }
      toast(friendlyError(e), 'error');
    } finally {
      clearInterval(timer);
      this.elapsed = performance.now() - this.startedAt;
      this.running = false;
      this.overall = 1;
    }
    const fails = ready.filter((i) => i.status === 'error').length;
    if (this.outputs.length) toast(fails ? `Concluído com ${fails} erro(s).` : 'Tudo pronto!', fails ? 'info' : 'success');
    else if (fails) toast('Não foi possível processar os arquivos.', 'error');
  }
}

async function runWorkflow(item: InputItem, steps: WorkflowStep[], suffix: string, ctx: RunCtx) {
  // proteção com senha sempre por último (senão as etapas seguintes não abririam o arquivo)
  const ordered = [...steps.filter((s) => s.toolId !== 'proteger'), ...steps.filter((s) => s.toolId === 'proteger')];
  let bytes: Uint8Array = await readBytes(item);
  let password = ctx.password;
  const notes: string[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const t = toolById(ordered[i].toolId)!;
    const stepCtx: RunCtx = {
      ...ctx,
      password,
      progress: (v, l) => ctx.progress((i + v) / ordered.length, `${i + 1}/${ordered.length} · ${l || t.title}`),
    };
    stepCtx.progress(0);
    const r: TransformResult = await t.transform!(bytes, ordered[i].opts, stepCtx);
    bytes = r.bytes;
    password = undefined; // após a 1ª etapa o arquivo já está descriptografado
    if (r.note) notes.push(r.note);
  }
  return [{ name: `${baseName(item.name)}${suffix}.pdf`, blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }), note: notes.join(' · ') || undefined }];
}

export function friendlyError(e: any): string {
  const m = String(e?.message || e || 'Erro desconhecido');
  if (e?.kind === 'password' || /password/i.test(m)) return 'Senha incorreta ou ausente.';
  if (/Invalid PDF|Failed to parse|No PDF header/i.test(m)) return 'Arquivo PDF inválido ou danificado.';
  return m;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 ** 3).toFixed(2).replace('.', ',')} GB`;
}
