// Renderização de páginas com pdf.js (miniaturas, PDF → imagem, OCR).
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const vendor = (p: string) => new URL(`vendor/pdfjs/${p}`, document.baseURI).href;

export type PDFDoc = pdfjs.PDFDocumentProxy;

export function loadPdf(data: Uint8Array, password?: string): Promise<PDFDoc> {
  return pdfjs.getDocument({
    data,
    password,
    cMapUrl: vendor('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendor('standard_fonts/'),
    wasmUrl: vendor('wasm/'),
    iccUrl: vendor('iccs/'),
    enableXfa: false,
  }).promise;
}

export interface Rendered {
  canvas: HTMLCanvasElement;
  /** transformação do espaço do PDF para pixels do canvas */
  transform: number[];
  /** tamanho da página em pontos, como exibida (já considerando a rotação) */
  wPt: number;
  hPt: number;
}

/** Renderiza a página com TODAS as anotações visíveis (inclui assinaturas). */
export async function renderPage(doc: PDFDoc, pageNo: number, scale: number, extraRotation = 0): Promise<Rendered> {
  const page = await doc.getPage(pageNo);
  const base = page.getViewport({ scale: 1, rotation: page.rotate + extraRotation });
  const viewport = page.getViewport({ scale, rotation: page.rotate + extraRotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    annotationMode: pdfjs.AnnotationMode.ENABLE,
    intent: 'print',
  } as any).promise;
  page.cleanup();
  return { canvas, transform: viewport.transform, wPt: base.width, hPt: base.height };
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.9): Promise<Blob> {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Falha ao gerar imagem'))), type, quality));
}

export async function pageHasText(doc: PDFDoc, pageNo: number, minChars = 25): Promise<boolean> {
  const page = await doc.getPage(pageNo);
  const tc = await page.getTextContent();
  let n = 0;
  for (const it of tc.items as any[]) {
    n += (it.str || '').replace(/\s/g, '').length;
    if (n >= minChars) return true;
  }
  return false;
}

// ---------------------------------------------------------------- miniaturas
const thumbCache = new Map<string, Promise<string>>();
let active = 0;
const waiters: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

/** Gera (e guarda em cache) uma miniatura JPEG em object URL. */
export function thumbnail(key: string, getDoc: () => Promise<PDFDoc>, pageNo: number, width = 180): Promise<string> {
  const k = `${key}:${pageNo}:${width}`;
  let p = thumbCache.get(k);
  if (!p) {
    p = slot(async () => {
      const doc = await getDoc();
      const page = await doc.getPage(pageNo);
      const vp = page.getViewport({ scale: 1, rotation: page.rotate });
      const scale = (width * Math.min(2, devicePixelRatio || 1)) / vp.width;
      const r = await renderPage(doc, pageNo, scale);
      const blob = await canvasToBlob(r.canvas, 'image/jpeg', 0.8);
      r.canvas.width = r.canvas.height = 0;
      return URL.createObjectURL(blob);
    });
    thumbCache.set(k, p);
    p.catch(() => thumbCache.delete(k));
  }
  return p;
}

// ---------------------------------------------------------------- cache de documentos
const docCache = new Map<string, Promise<PDFDoc>>();

export function cachedDoc(key: string, file: File, password?: string): Promise<PDFDoc> {
  let p = docCache.get(key);
  if (!p) {
    p = file.arrayBuffer().then((b) => loadPdf(new Uint8Array(b), password || undefined));
    docCache.set(key, p);
    p.catch(() => docCache.delete(key));
  }
  return p;
}

export function releaseDoc(key: string) {
  const p = docCache.get(key);
  if (!p) return;
  docCache.delete(key);
  p.then((d) => d.loadingTask.destroy()).catch(() => {});
}
