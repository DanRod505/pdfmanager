import type { ToolDef, RunCtx, TransformResult, InputItem, OptionDef } from './types';
import { run } from './engine/pool';
import { loadPdf, renderPage, canvasToBlob, pageHasText } from './engine/render';
import { recognize, ocrWorkers } from './engine/ocr';
import type { OcrPage } from './engine/ops';
import { parseRanges } from './engine/ranges';
import { zipSync } from 'fflate';

// ------------------------------------------------------------------ utilidades
export const readBytes = async (item: InputItem) => new Uint8Array(await item.file.arrayBuffer());
export const baseName = (n: string) => n.replace(/\.(pdf|jpe?g|png|webp|gif|bmp|tiff?)$/i, '');
const pdfBlob = (b: Uint8Array) => new Blob([b as BlobPart], { type: 'application/pdf' });

const pagesOpts = (label = 'Aplicar em'): OptionDef[] => [
  {
    key: 'pages', label, type: 'segmented', default: 'all',
    options: [
      { value: 'all', label: 'Todas' },
      { value: 'odd', label: 'Ímpares' },
      { value: 'even', label: 'Pares' },
      { value: 'custom', label: 'Escolher' },
    ],
  },
  { key: 'ranges', label: 'Páginas', type: 'text', placeholder: 'ex.: 1-3, 5, 8-fim', when: (o) => o.pages === 'custom' },
];

const langOpt: OptionDef = {
  key: 'lang', label: 'Idioma do documento', type: 'select', default: 'por',
  options: [
    { value: 'por', label: 'Português' },
    { value: 'eng', label: 'Inglês' },
    { value: 'por+eng', label: 'Português + Inglês (mais lento)' },
  ],
};

// ------------------------------------------------------------------ OCR
/**
 * Reconhece o texto das páginas. Modo "overlay" mantém a página original e
 * adiciona uma camada de texto invisível; modo "raster" transforma cada página
 * em imagem (incluindo assinaturas e carimbos) + texto pesquisável.
 */
export async function ocrPdf(
  bytes: Uint8Array,
  o: { mode: 'overlay' | 'raster'; lang: string; dpi: number; outDpi?: number; quality?: number; skipText?: boolean; flatten?: boolean },
  ctx: RunCtx,
): Promise<TransformResult> {
  ctx.progress(0.01, 'Preparando');
  let plain: Uint8Array = await run('decrypt', [bytes, ctx.password]);
  if (o.mode === 'overlay' && o.flatten) {
    const r = await run('flatten', [plain, { scope: 'all', keepLinks: true }]);
    plain = r.bytes;
  }
  const doc = await loadPdf(plain.slice());
  const total = doc.numPages;
  const scale = o.dpi / 72;
  const pages: OcrPage[] = [];
  const inflight = new Set<Promise<void>>();
  let done = 0;
  let skipped = 0;
  const tick = () => ctx.progress(0.03 + (done / total) * 0.9, `Página ${Math.min(done + 1, total)} de ${total}`);
  tick();

  try {
    for (let i = 1; i <= total; i++) {
      if (o.mode === 'overlay' && o.skipText && (await pageHasText(doc, i))) {
        skipped++;
        done++;
        tick();
        continue;
      }
      const r = await renderPage(doc, i, scale);
      const job = (async () => {
        const words = await recognize(r.canvas, o.lang, (s) => ctx.progress(0.03, s));
        const page: OcrPage = { index: i - 1, imgW: r.canvas.width, imgH: r.canvas.height, words };
        if (o.mode === 'raster') {
          let c = r.canvas;
          const outDpi = o.outDpi ?? o.dpi;
          if (outDpi < o.dpi) {
            const f = outDpi / o.dpi;
            c = document.createElement('canvas');
            c.width = Math.round(r.canvas.width * f);
            c.height = Math.round(r.canvas.height * f);
            const cx = c.getContext('2d')!;
            cx.imageSmoothingQuality = 'high';
            cx.drawImage(r.canvas, 0, 0, c.width, c.height);
          }
          page.jpeg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', o.quality ?? 0.82)).arrayBuffer());
          page.wPt = r.wPt;
          page.hPt = r.hPt;
          if (c !== r.canvas) c.width = c.height = 0;
        } else {
          page.transform = r.transform;
        }
        r.canvas.width = r.canvas.height = 0; // libera memória
        pages.push(page);
        done++;
        tick();
      })();
      inflight.add(job);
      job.finally(() => inflight.delete(job)).catch(() => {});
      if (inflight.size > ocrWorkers) await Promise.race(inflight);
    }
    await Promise.all(inflight);
  } finally {
    doc.loadingTask.destroy();
  }

  ctx.progress(0.95, 'Gerando PDF');
  const out: Uint8Array =
    o.mode === 'raster' ? await run('buildRasterPdf', [pages]) : await run('applyOcrLayer', [plain, pages]);
  const words = pages.reduce((s, p) => s + p.words.length, 0);
  const note = `${words.toLocaleString('pt-BR')} palavras reconhecidas` + (skipped ? ` · ${skipped} pág. já tinham texto` : '');
  return { bytes: out, note };
}

// ------------------------------------------------------------------ PDF → imagem
async function pdfToImages(item: InputItem, o: Record<string, any>, ctx: RunCtx) {
  const bytes = await readBytes(item);
  const plain: Uint8Array = await run('decrypt', [bytes, ctx.password]);
  const doc = await loadPdf(plain);
  const base = baseName(item.name);
  const fmt = o.format === 'png' ? 'png' : 'jpg';
  const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
  const list: { name: string; data: Uint8Array }[] = [];
  try {
    const sel = o.pages === 'custom' ? parsePages(o.ranges, doc.numPages) : Array.from({ length: doc.numPages }, (_, i) => i + 1);
    for (let k = 0; k < sel.length; k++) {
      const i = sel[k];
      ctx.progress(k / sel.length, `Página ${i} de ${doc.numPages}`);
      const r = await renderPage(doc, i, o.dpi / 72);
      const blob = await canvasToBlob(r.canvas, mime, o.quality);
      r.canvas.width = r.canvas.height = 0;
      const pad = String(i).padStart(String(doc.numPages).length, '0');
      list.push({ name: `${base}_pag-${pad}.${fmt}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
  } finally {
    doc.loadingTask.destroy();
  }
  if (list.length > 1 && o.zip) {
    const files: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (const f of list) files[f.name] = [f.data, { level: 0 }];
    return [{ name: `${base}_imagens.zip`, blob: new Blob([zipSync(files) as BlobPart], { type: 'application/zip' }), note: `${list.length} imagens` }];
  }
  return list.map((f) => ({ name: f.name, blob: new Blob([f.data as BlobPart], { type: mime }) }));
}

function parsePages(expr: string, total: number): number[] {
  return [...new Set(parseRanges(expr, total).flat())].map((i) => i + 1).sort((x, y) => x - y);
}

// ------------------------------------------------------------------ definições
export const tools: ToolDef[] = [
  {
    id: 'assinatura',
    title: 'Corrigir assinatura digital',
    short: 'Torna a assinatura visível em qualquer leitor',
    description:
      'Fixa a aparência das assinaturas digitais (e campos de formulário, carimbos e anotações) no conteúdo da página. Resolve o problema da assinatura que “some” ao abrir em outro computador — em lote e sem OCR.',
    category: 'editar',
    icon: 'signature',
    accent: '#5b6cff',
    accept: 'pdf',
    mode: 'each',
    suffix: '_assinatura-fixa',
    chainable: true,
    actionLabel: 'Corrigir assinaturas',
    options: [
      {
        key: 'method', label: 'Método', type: 'segmented', default: 'vector',
        options: [
          { value: 'vector', label: 'Vetorial', hint: 'Instantâneo, mantém a qualidade e o texto selecionável. Recomendado.' },
          { value: 'raster', label: 'Imagem + OCR', hint: 'Igual ao processo atual: converte as páginas em imagem e refaz o texto com OCR. Mais lento.' },
        ],
      },
      {
        key: 'scope', label: 'O que fixar', type: 'select', default: 'all', when: (o) => o.method === 'vector',
        options: [
          { value: 'all', label: 'Assinaturas, formulários e anotações' },
          { value: 'forms', label: 'Assinaturas e campos de formulário' },
          { value: 'signatures', label: 'Somente assinaturas' },
        ],
      },
      { key: 'keepLinks', label: 'Manter links clicáveis', type: 'checkbox', default: true, when: (o) => o.method === 'vector' },
      { ...langOpt, when: (o) => o.method === 'raster' },
      {
        key: 'outDpi', label: 'Resolução das páginas', type: 'segmented', default: 200, when: (o) => o.method === 'raster',
        options: [{ value: 150, label: '150 dpi' }, { value: 200, label: '200 dpi' }, { value: 300, label: '300 dpi' }],
      },
      {
        key: 'info', label: '', type: 'info',
        hint: 'Importante: o arquivo resultante mostra a assinatura como parte da página, mas deixa de conter a assinatura criptográfica (o mesmo acontece no processo com OCR). Guarde o original assinado para fins de validação.',
      },
    ],
    async transform(bytes, o, ctx) {
      if (o.method === 'raster') {
        return ocrPdf(bytes, { mode: 'raster', lang: o.lang, dpi: 300, outDpi: o.outDpi, quality: 0.8 }, ctx);
      }
      ctx.progress(0.3, 'Fixando aparências');
      const r = await run('flatten', [bytes, { scope: o.scope, keepLinks: o.keepLinks }, ctx.password]);
      const note = r.flattened
        ? `${r.signatures} assinatura(s) e ${r.flattened - r.signatures} outro(s) elemento(s) fixados`
        : 'Nenhuma assinatura/anotação visível encontrada';
      return { bytes: r.bytes, note };
    },
  },
  {
    id: 'proteger',
    title: 'Proteger com senha',
    short: 'Criptografia AES-256 em lote',
    description: 'Adicione senha a vários PDFs de uma vez, com criptografia AES-256 e controle de permissões (imprimir, copiar, editar).',
    category: 'seguranca',
    icon: 'lock',
    accent: '#16a34a',
    accept: 'pdf',
    mode: 'each',
    suffix: '_protegido',
    chainable: true,
    actionLabel: 'Proteger PDFs',
    options: [
      { key: 'userPassword', label: 'Senha para abrir', type: 'password', default: '', required: true, placeholder: 'Digite a senha' },
      { key: 'confirm', label: 'Confirmar senha', type: 'password', default: '', placeholder: 'Repita a senha' },
      { key: 'advanced', label: 'Definir permissões', type: 'checkbox', default: false },
      { key: 'ownerPassword', label: 'Senha do proprietário (permissões)', type: 'password', default: '', placeholder: 'Opcional', when: (o) => o.advanced, hint: 'Se vazia, é gerada uma senha aleatória.' },
      { key: 'allowPrint', label: 'Permitir imprimir', type: 'checkbox', default: true, when: (o) => o.advanced },
      { key: 'allowCopy', label: 'Permitir copiar texto e imagens', type: 'checkbox', default: true, when: (o) => o.advanced },
      { key: 'allowModify', label: 'Permitir editar', type: 'checkbox', default: true, when: (o) => o.advanced },
      { key: 'allowAnnotate', label: 'Permitir comentários e formulários', type: 'checkbox', default: true, when: (o) => o.advanced },
    ],
    validate: (o) =>
      !o.userPassword ? 'Informe a senha.' : o.confirm !== o.userPassword ? 'As senhas não conferem.' : null,
    async transform(bytes, o, ctx) {
      ctx.progress(0.4, 'Criptografando');
      const enc = o.advanced
        ? { userPassword: o.userPassword, ownerPassword: o.ownerPassword, allowPrint: o.allowPrint, allowCopy: o.allowCopy, allowModify: o.allowModify, allowAnnotate: o.allowAnnotate, allowForms: o.allowAnnotate }
        : { userPassword: o.userPassword, ownerPassword: '' };
      return { bytes: await run('protect', [bytes, enc, ctx.password]) };
    },
  },
  {
    id: 'desbloquear',
    title: 'Remover senha',
    short: 'Desbloqueia PDFs protegidos',
    description: 'Remove a senha e as restrições (impressão, cópia, edição) de PDFs dos quais você conhece a senha.',
    category: 'seguranca',
    icon: 'unlock',
    accent: '#0ea5e9',
    accept: 'pdf',
    mode: 'each',
    suffix: '_desbloqueado',
    chainable: true,
    actionLabel: 'Desbloquear PDFs',
    options: [
      { key: 'password', label: 'Senha dos arquivos', type: 'password', default: '', placeholder: 'Deixe vazio se só houver restrições', hint: 'Usada para todos os arquivos que não tiverem senha própria informada.' },
    ],
    async transform(bytes, o, ctx) {
      return { bytes: await run('unlock', [bytes, ctx.password || o.password]) };
    },
  },
  {
    id: 'ocr',
    title: 'OCR — texto pesquisável',
    short: 'Reconhece texto em PDFs digitalizados',
    description: 'Torna PDFs digitalizados pesquisáveis e com texto selecionável. O reconhecimento roda no seu computador, em paralelo.',
    category: 'otimizar',
    icon: 'ocr',
    accent: '#f59e0b',
    accept: 'pdf',
    mode: 'each',
    suffix: '_ocr',
    chainable: true,
    concurrency: 1,
    actionLabel: 'Executar OCR',
    options: [
      langOpt,
      {
        key: 'mode', label: 'Resultado', type: 'segmented', default: 'overlay',
        options: [
          { value: 'overlay', label: 'Manter páginas', hint: 'Mantém a página original e adiciona o texto invisível por cima. Arquivo menor.' },
          { value: 'raster', label: 'Converter em imagem', hint: 'Cada página vira uma imagem com texto pesquisável (achata tudo, inclusive assinaturas).' },
        ],
      },
      { key: 'skipText', label: 'Pular páginas que já têm texto', type: 'checkbox', default: true, when: (o) => o.mode === 'overlay' },
      { key: 'flatten', label: 'Fixar assinaturas e anotações', type: 'checkbox', default: true, when: (o) => o.mode === 'overlay' },
      {
        key: 'dpi', label: 'Precisão do reconhecimento', type: 'segmented', default: 300,
        options: [{ value: 200, label: 'Rápida' }, { value: 300, label: 'Alta' }, { value: 400, label: 'Máxima' }],
      },
      {
        key: 'outDpi', label: 'Resolução das imagens', type: 'segmented', default: 200, when: (o) => o.mode === 'raster',
        options: [{ value: 150, label: '150 dpi' }, { value: 200, label: '200 dpi' }, { value: 300, label: '300 dpi' }],
      },
    ],
    transform: (bytes, o, ctx) => ocrPdf(bytes, o as any, ctx),
  },
  {
    id: 'comprimir',
    title: 'Comprimir PDF',
    short: 'Reduz o tamanho dos arquivos',
    description: 'Reduz imagens, desenhos, fontes e dados ocultos, mantendo o texto nítido. Em PDFs assinados, comprima antes de assinar: a assinatura continua visível, mas perde a validade digital.',
    category: 'otimizar',
    icon: 'compress',
    accent: '#ef4444',
    accept: 'pdf',
    mode: 'each',
    suffix: '_comprimido',
    chainable: true,
    actionLabel: 'Comprimir PDFs',
    options: [
      {
        key: 'level', label: 'Nível de compressão', type: 'segmented', default: 'medium',
        options: [
          { value: 'low', label: 'Leve', hint: 'Sem perda de qualidade: só otimiza a estrutura do arquivo.' },
          { value: 'medium', label: 'Recomendada', hint: 'Imagens a 150 dpi: ótima leitura na tela e boa impressão, com grande redução.' },
          { value: 'high', label: 'Extrema', hint: 'Imagens a 96 dpi e qualidade menor: arquivos bem pequenos, ideal para enviar por e-mail ou sistemas com limite de tamanho.' },
          { value: 'custom', label: 'Personalizada', hint: 'Escolha a resolução e a qualidade das imagens. Para um arquivo ainda menor que o Extrema, use cerca de 70 dpi.' },
        ],
      },
      { key: 'dpi', label: 'Resolução das imagens', type: 'range', default: 120, min: 50, max: 300, step: 10, unit: ' dpi', when: (o) => o.level === 'custom' },
      { key: 'quality', label: 'Qualidade das imagens', type: 'range', default: 0.6, min: 0.2, max: 0.95, step: 0.05, when: (o) => o.level === 'custom' },
      { key: 'grayscale', label: 'Converter imagens para tons de cinza', type: 'checkbox', default: false },
      { key: 'stripMeta', label: 'Remover metadados XMP', type: 'checkbox', default: false },
    ],
    async transform(bytes, o, ctx) {
      const before = bytes.length;
      const { bytes: out, signatures }: { bytes: Uint8Array; signatures: number } = await run('compress', [bytes, o, ctx.password], ctx.progress);
      const pct = Math.min(99, Math.round((1 - out.length / before) * 100));
      const sig = signatures ? ` · ${signatures} assinatura(s) mantida(s) só como imagem` : '';
      return { bytes: out, note: (pct > 0 ? `${pct}% menor` : 'Já estava otimizado') + sig };
    },
  },
  {
    id: 'juntar',
    title: 'Juntar PDF',
    short: 'Combina vários PDFs em um',
    description: 'Una vários PDFs em um único arquivo, na ordem que você escolher (arraste para reordenar).',
    category: 'organizar',
    icon: 'merge',
    accent: '#e11d48',
    accept: 'pdf',
    minFiles: 2,
    mode: 'all',
    suffix: '',
    actionLabel: 'Juntar PDFs',
    options: [{ key: 'name', label: 'Nome do arquivo final', type: 'text', default: 'documentos_unidos', placeholder: 'documentos_unidos' }],
    async all(items, o, ctx) {
      const files = await Promise.all(items.map(async (it) => ({ bytes: await readBytes(it), password: it.password || ctx.password })));
      const out = await run('merge', [files], ctx.progress);
      const name = (o.name || 'documentos_unidos').replace(/\.pdf$/i, '') + '.pdf';
      return [{ name, blob: pdfBlob(out), note: `${items.length} arquivos unidos` }];
    },
  },
  {
    id: 'dividir',
    title: 'Dividir PDF',
    short: 'Separa páginas ou intervalos',
    description: 'Divida PDFs em várias partes: página por página, a cada N páginas ou por intervalos personalizados.',
    category: 'organizar',
    icon: 'split',
    accent: '#8b5cf6',
    accept: 'pdf',
    mode: 'each',
    suffix: '',
    actionLabel: 'Dividir PDFs',
    options: [
      {
        key: 'mode', label: 'Como dividir', type: 'select', default: 'each',
        options: [
          { value: 'each', label: 'Uma página por arquivo' },
          { value: 'every', label: 'A cada N páginas' },
          { value: 'ranges', label: 'Por intervalos personalizados' },
          { value: 'half', label: 'Ao meio' },
        ],
      },
      { key: 'every', label: 'Páginas por arquivo', type: 'number', default: 2, min: 1, max: 9999, when: (o) => o.mode === 'every' },
      { key: 'ranges', label: 'Intervalos', type: 'text', default: '', placeholder: 'ex.: 1-3, 4-10, 11-fim', when: (o) => o.mode === 'ranges', hint: 'Cada intervalo separado por vírgula gera um arquivo.' },
      { key: 'zip', label: 'Agrupar partes de cada PDF em um .zip', type: 'checkbox', default: true },
    ],
    async each(item, o, ctx) {
      const parts: { bytes: Uint8Array; label: string }[] = await run('split', [await readBytes(item), o, ctx.password], ctx.progress);
      const base = baseName(item.name);
      if (parts.length > 1 && o.zip) {
        const files: Record<string, [Uint8Array, { level: 0 }]> = {};
        for (const p of parts) files[`${base}_${p.label}.pdf`] = [p.bytes, { level: 0 }];
        return [{ name: `${base}_partes.zip`, blob: new Blob([zipSync(files) as BlobPart], { type: 'application/zip' }), note: `${parts.length} partes` }];
      }
      return parts.map((p) => ({ name: `${base}_${p.label}.pdf`, blob: pdfBlob(p.bytes) }));
    },
  },
  {
    id: 'organizar',
    title: 'Organizar páginas',
    short: 'Reordene, gire e exclua visualmente',
    description: 'Veja todas as páginas, arraste para reordenar, gire ou exclua. Pode combinar páginas de vários PDFs.',
    category: 'organizar',
    icon: 'organize',
    accent: '#14b8a6',
    accept: 'pdf',
    mode: 'all',
    suffix: '_organizado',
    custom: 'organize',
    actionLabel: 'Salvar PDF',
    options: [],
  },
  {
    id: 'remover',
    title: 'Remover páginas',
    short: 'Exclui páginas selecionadas',
    description: 'Veja as páginas, clique nas que quer excluir e pronto. Funciona com vários PDFs de uma vez.',
    category: 'organizar',
    icon: 'remove',
    accent: '#f43f5e',
    accept: 'pdf',
    mode: 'each',
    suffix: '_editado',
    custom: 'pages',
    chainable: true,
    actionLabel: 'Remover páginas',
    options: [{ key: 'ranges', label: 'Páginas a remover', type: 'text', default: '', required: true, placeholder: 'ex.: 1, 3-5, fim', hint: 'Use “fim” para a última página, “par” ou “impar”.' }],
    validate: (o) => (!o.ranges?.trim() ? 'Informe as páginas a remover.' : null),
    async transform(bytes, o, ctx) {
      return { bytes: await run('selectPages', [bytes, { ranges: o.ranges, mode: 'remove' }, ctx.password]) };
    },
  },
  {
    id: 'extrair',
    title: 'Extrair páginas',
    short: 'Cria um PDF só com as páginas escolhidas',
    description: 'Veja as páginas e clique nas que quer manter. Cada PDF gera um novo arquivo só com elas.',
    category: 'organizar',
    icon: 'extract',
    accent: '#06b6d4',
    accept: 'pdf',
    mode: 'each',
    suffix: '_extraido',
    custom: 'pages',
    chainable: true,
    actionLabel: 'Extrair páginas',
    options: [{ key: 'ranges', label: 'Páginas a manter', type: 'text', default: '', required: true, placeholder: 'ex.: 1-3, 7, 10-fim' }],
    validate: (o) => (!o.ranges?.trim() ? 'Informe as páginas.' : null),
    async transform(bytes, o, ctx) {
      return { bytes: await run('selectPages', [bytes, { ranges: o.ranges, mode: 'keep' }, ctx.password]) };
    },
  },
  {
    id: 'girar',
    title: 'Girar PDF',
    short: 'Gira páginas em lote',
    description: 'Gire todas as páginas, apenas as pares/ímpares ou páginas específicas de vários PDFs.',
    category: 'organizar',
    icon: 'rotate',
    accent: '#a855f7',
    accept: 'pdf',
    mode: 'each',
    suffix: '_girado',
    chainable: true,
    actionLabel: 'Girar PDFs',
    options: [
      {
        key: 'angle', label: 'Rotação', type: 'segmented', default: 90,
        options: [{ value: 90, label: '90° ↻' }, { value: 180, label: '180°' }, { value: -90, label: '90° ↺' }],
      },
      ...pagesOpts(),
    ],
    async transform(bytes, o, ctx) {
      return { bytes: await run('rotate', [bytes, o, ctx.password]) };
    },
  },
  {
    id: 'imagem-para-pdf',
    title: 'Imagem para PDF',
    short: 'JPG, PNG, WEBP → PDF',
    description: 'Converta imagens em PDF — tudo em um único arquivo ou um PDF por imagem. A rotação das fotos do celular é corrigida.',
    category: 'converter',
    icon: 'image',
    accent: '#eab308',
    accept: 'image',
    mode: (o) => (o.combine ? 'all' : 'each'),
    suffix: '',
    actionLabel: 'Converter para PDF',
    options: [
      { key: 'combine', label: 'Juntar todas as imagens em um único PDF', type: 'checkbox', default: true },
      { key: 'name', label: 'Nome do arquivo', type: 'text', default: 'imagens', when: (o) => o.combine },
      {
        key: 'pageSize', label: 'Tamanho da página', type: 'segmented', default: 'A4',
        options: [{ value: 'A4', label: 'A4' }, { value: 'Letter', label: 'Carta' }, { value: 'fit', label: 'Igual à imagem' }],
      },
      {
        key: 'orientation', label: 'Orientação', type: 'segmented', default: 'auto', when: (o) => o.pageSize !== 'fit',
        options: [{ value: 'auto', label: 'Automática' }, { value: 'portrait', label: 'Retrato' }, { value: 'landscape', label: 'Paisagem' }],
      },
      {
        key: 'margin', label: 'Margem', type: 'segmented', default: 0,
        options: [{ value: 0, label: 'Sem' }, { value: 18, label: 'Pequena' }, { value: 40, label: 'Grande' }],
      },
    ],
    async all(items, o, ctx) {
      const imgs = await Promise.all(items.map(async (it) => ({ bytes: await readBytes(it), type: it.file.type })));
      const out = await run('imagesToPdf', [imgs, o], ctx.progress);
      return [{ name: (o.name || 'imagens').replace(/\.pdf$/i, '') + '.pdf', blob: pdfBlob(out), note: `${items.length} imagens` }];
    },
    async each(item, o, ctx) {
      const out = await run('imagesToPdf', [[{ bytes: await readBytes(item), type: item.file.type }], o], ctx.progress);
      return [{ name: baseName(item.name) + '.pdf', blob: pdfBlob(out) }];
    },
  },
  {
    id: 'pdf-para-imagem',
    title: 'PDF para imagem',
    short: 'Exporta páginas em JPG ou PNG',
    description: 'Converta cada página em uma imagem JPG ou PNG de alta qualidade (assinaturas incluídas).',
    category: 'converter',
    icon: 'toImage',
    accent: '#f97316',
    accept: 'pdf',
    mode: 'each',
    suffix: '',
    concurrency: 2,
    actionLabel: 'Converter em imagens',
    options: [
      { key: 'format', label: 'Formato', type: 'segmented', default: 'jpg', options: [{ value: 'jpg', label: 'JPG' }, { value: 'png', label: 'PNG' }] },
      {
        key: 'dpi', label: 'Resolução', type: 'segmented', default: 150,
        options: [{ value: 72, label: '72 dpi' }, { value: 150, label: '150 dpi' }, { value: 220, label: '220 dpi' }, { value: 300, label: '300 dpi' }],
      },
      { key: 'quality', label: 'Qualidade JPG', type: 'range', default: 0.88, min: 0.5, max: 1, step: 0.02, when: (o) => o.format === 'jpg' },
      { key: 'pages', label: 'Páginas', type: 'segmented', default: 'all', options: [{ value: 'all', label: 'Todas' }, { value: 'custom', label: 'Escolher' }] },
      { key: 'ranges', label: 'Quais páginas', type: 'text', placeholder: 'ex.: 1, 3-4', when: (o) => o.pages === 'custom' },
      { key: 'zip', label: 'Agrupar imagens de cada PDF em .zip', type: 'checkbox', default: true },
    ],
    each: pdfToImages,
  },
  {
    id: 'marca-dagua',
    title: 'Marca d’água',
    short: 'Carimba texto sobre as páginas',
    description: 'Adicione um texto como marca d’água (ex.: CONFIDENCIAL, CÓPIA) em vários PDFs de uma vez.',
    category: 'editar',
    icon: 'watermark',
    accent: '#3b82f6',
    accept: 'pdf',
    mode: 'each',
    suffix: '_marca',
    chainable: true,
    actionLabel: 'Aplicar marca d’água',
    options: [
      { key: 'text', label: 'Texto', type: 'text', default: 'CONFIDENCIAL', required: true },
      { key: 'fontSize', label: 'Tamanho da fonte', type: 'range', default: 54, min: 10, max: 160, step: 2, unit: 'pt' },
      { key: 'opacity', label: 'Opacidade', type: 'range', default: 0.2, min: 0.05, max: 1, step: 0.05 },
      { key: 'angle', label: 'Inclinação', type: 'range', default: 45, min: -90, max: 90, step: 5, unit: '°' },
      { key: 'color', label: 'Cor', type: 'color', default: '#e11d48' },
      { key: 'bold', label: 'Negrito', type: 'checkbox', default: true },
      { key: 'mosaic', label: 'Repetir em mosaico', type: 'checkbox', default: false },
      {
        key: 'position', label: 'Posição', type: 'segmented', default: 'center', when: (o) => !o.mosaic,
        options: [{ value: 'top', label: 'Topo' }, { value: 'center', label: 'Centro' }, { value: 'bottom', label: 'Rodapé' }],
      },
      ...pagesOpts(),
    ],
    validate: (o) => (!o.text?.trim() ? 'Informe o texto.' : null),
    async transform(bytes, o, ctx) {
      return { bytes: await run('watermark', [bytes, o, ctx.password]) };
    },
  },
  {
    id: 'numeros',
    title: 'Números de página',
    short: 'Numera as páginas',
    description: 'Insira a numeração de páginas com posição, formato e tamanho personalizáveis.',
    category: 'editar',
    icon: 'numbers',
    accent: '#10b981',
    accept: 'pdf',
    mode: 'each',
    suffix: '_numerado',
    chainable: true,
    actionLabel: 'Numerar páginas',
    options: [
      {
        key: 'position', label: 'Posição', type: 'select', default: 'bottom-right',
        options: [
          { value: 'bottom-right', label: 'Rodapé à direita' },
          { value: 'bottom-center', label: 'Rodapé ao centro' },
          { value: 'bottom-left', label: 'Rodapé à esquerda' },
          { value: 'top-right', label: 'Topo à direita' },
          { value: 'top-center', label: 'Topo ao centro' },
          { value: 'top-left', label: 'Topo à esquerda' },
        ],
      },
      { key: 'format', label: 'Formato', type: 'text', default: 'Página {n} de {total}', hint: 'Use {n} para o número e {total} para o total.' },
      { key: 'start', label: 'Começar em', type: 'number', default: 1, min: 0, max: 99999 },
      { key: 'skipFirst', label: 'Não numerar a primeira página (capa)', type: 'checkbox', default: false },
      { key: 'fontSize', label: 'Tamanho', type: 'range', default: 10, min: 6, max: 28, step: 1, unit: 'pt' },
      { key: 'margin', label: 'Margem', type: 'range', default: 24, min: 6, max: 72, step: 2, unit: 'pt' },
      { key: 'color', label: 'Cor', type: 'color', default: '#333333' },
    ],
    async transform(bytes, o, ctx) {
      return { bytes: await run('pageNumbers', [bytes, o, ctx.password]) };
    },
  },
  {
    id: 'metadados',
    title: 'Metadados',
    short: 'Edita ou limpa propriedades',
    description: 'Defina título, autor, assunto e palavras-chave — ou remova todos os metadados para mais privacidade.',
    category: 'editar',
    icon: 'info',
    accent: '#64748b',
    accept: 'pdf',
    mode: 'each',
    suffix: '',
    chainable: true,
    actionLabel: 'Aplicar',
    options: [
      { key: 'mode', label: 'Ação', type: 'segmented', default: 'edit', options: [{ value: 'edit', label: 'Editar' }, { value: 'clear', label: 'Remover tudo' }] },
      { key: 'title', label: 'Título', type: 'text', default: '', when: (o) => o.mode === 'edit', placeholder: 'Manter atual' },
      { key: 'author', label: 'Autor', type: 'text', default: '', when: (o) => o.mode === 'edit', placeholder: 'Manter atual' },
      { key: 'subject', label: 'Assunto', type: 'text', default: '', when: (o) => o.mode === 'edit', placeholder: 'Manter atual' },
      { key: 'keywords', label: 'Palavras-chave', type: 'text', default: '', when: (o) => o.mode === 'edit', placeholder: 'separadas por vírgula' },
    ],
    async transform(bytes, o, ctx) {
      return { bytes: await run('metadata', [bytes, o, ctx.password]) };
    },
  },
  {
    id: 'reparar',
    title: 'Reparar PDF',
    short: 'Recupera arquivos danificados',
    description: 'Reconstrói a estrutura de PDFs corrompidos ou que não abrem corretamente.',
    category: 'otimizar',
    icon: 'repair',
    accent: '#78716c',
    accept: 'pdf',
    mode: 'each',
    suffix: '_reparado',
    chainable: true,
    actionLabel: 'Reparar PDFs',
    options: [],
    async transform(bytes, _o, ctx) {
      const plain = ctx.password ? await run('decrypt', [bytes, ctx.password]) : bytes;
      return { bytes: await run('repair', [plain]) };
    },
  },
  {
    id: 'fluxo',
    title: 'Fluxo em lote',
    short: 'Encadeie várias ações de uma vez',
    description: 'Monte uma sequência de etapas (ex.: corrigir assinatura → comprimir → proteger com senha) e aplique em todos os arquivos com um clique.',
    category: 'fluxo',
    icon: 'workflow',
    accent: '#6366f1',
    accept: 'pdf',
    mode: 'each',
    suffix: '_processado',
    custom: 'workflow',
    actionLabel: 'Executar fluxo',
    options: [],
  },
];

export const toolById = (id: string) => tools.find((t) => t.id === id);

export const categories: { id: string; label: string }[] = [
  { id: 'todos', label: 'Todas' },
  { id: 'organizar', label: 'Organizar' },
  { id: 'otimizar', label: 'Otimizar' },
  { id: 'converter', label: 'Converter' },
  { id: 'editar', label: 'Editar' },
  { id: 'seguranca', label: 'Segurança' },
  { id: 'fluxo', label: 'Fluxos' },
];

export function defaultOptions(t: ToolDef) {
  const o: Record<string, any> = {};
  for (const op of t.options) if (op.default !== undefined) o[op.key] = op.default;
  return o;
}
