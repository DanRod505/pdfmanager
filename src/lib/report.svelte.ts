// Relato de problemas: junta dados técnicos sem expor documentos, nomes de
// arquivos, senhas ou textos digitados.
import type { ToolDef, InputItem } from './types';

interface Entry { at: Date; where: string; text: string }
const errors: Entry[] = [];

export const reportUi = $state({ open: false });

/** Troca nomes de arquivos por um texto neutro. */
export function scrub(s: string, names: string[] = []): string {
  for (const n of names) if (n) s = s.split(n).join('«arquivo»');
  return s.replace(/[^\s"'()\\/:«»]+\.(pdf|jpe?g|png|webp|gif|bmp|zip)\b/gi, '«arquivo»');
}

export function logError(where: string, e: any, names: string[] = []) {
  const msg = String(e?.message || e || 'Erro desconhecido');
  const stack = String(e?.stack || '').split('\n').filter((l) => /^\s*at |@/.test(l)).slice(0, 4)
    .map((l) => l.trim().replace(/https?:\/\/[^/]+/g, '')).join('\n    ');
  errors.push({ at: new Date(), where, text: scrub(msg, names) + (stack ? `\n    ${stack}` : '') });
  if (errors.length > 12) errors.shift();
}

type Ctx = { tool: ToolDef; items: InputItem[]; opts: Record<string, any>; steps: { toolId: string }[] };
let current: (() => Ctx) | null = null;
export function setReportContext(fn: (() => Ctx) | null) {
  current = fn;
}

function describeOptions(tool: ToolDef, opts: Record<string, any>): string {
  // só escolhas de lista, chaves e números: nunca textos digitados nem senhas
  return tool.options
    .filter((o) => ['segmented', 'select', 'checkbox', 'range', 'number'].includes(o.type))
    .map((o) => `${o.key}=${opts[o.key]}`).join(', ');
}

export function technicalData(): string {
  const c = current?.();
  const nav = navigator as any;
  const lines = [
    `PDF Manager ${__APP_VERSION__} (${sessionStorage.getItem('pdfm-desktop') ? 'programa' : 'navegador'})`,
    `Data: ${new Date().toLocaleString('pt-BR')}`,
    `Navegador: ${navigator.userAgent}`,
    `Computador: ${nav.hardwareConcurrency ?? '?'} núcleos, memória ${nav.deviceMemory ?? '?'} GB ou mais`,
  ];
  if (c) {
    lines.push(`Ferramenta: ${c.tool.title}`);
    const o = describeOptions(c.tool, c.opts);
    if (o) lines.push(`Opções: ${o}`);
    if (c.steps.length) lines.push(`Etapas: ${c.steps.map((s) => s.toolId).join(' → ')}`);
    lines.push(`Arquivos: ${c.items.length}`);
    c.items.slice(0, 15).forEach((i, k) =>
      lines.push(`  ${k + 1}. ${(i.size / 1048576).toFixed(2)} MB, ${i.pages ?? '?'} pág.` +
        `${i.signatures ? `, ${i.signatures} assinatura(s)` : ''}${i.encrypted ? ', protegido' : ''}${i.damaged ? ', danificado' : ''}` +
        `, ${i.status}${i.error ? `: ${scrub(i.error, [i.name])}` : ''}`));
    if (c.items.length > 15) lines.push(`  … e mais ${c.items.length - 15}`);
  } else lines.push('Tela: início');
  lines.push(errors.length ? 'Últimos erros:' : 'Nenhum erro registrado.');
  for (const e of errors) lines.push(`  ${e.at.toLocaleTimeString('pt-BR')} [${e.where}] ${e.text}`);
  return lines.join('\n');
}
