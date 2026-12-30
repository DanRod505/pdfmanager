// Operações de PDF executadas dentro dos Web Workers.
import {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames as Ops,
  PageSizes,
} from 'pdf-lib';
import { flattenAnnotations, bakeSignatures, countSignatures, type FlattenOptions } from './flatten';
import { recompressImages, stripExtras, fixMattes } from './compress';
import { scanContent } from './contentscan';
import { sweep, dedupeStreams, slimFonts, fillEmptyStreams } from './structure';
import { compactVectors } from './vectors';
import * as Q from './qpdf';
import { parseRanges, pageSelection, appendToPage, pageGeometry, hexColor, makeSanitizer } from './util';

export type Progress = (value: number, label?: string) => void;

const LOAD = { updateMetadata: false, throwOnInvalidObject: false } as const;

async function save(doc: PDFDocument) {
  await sweep(doc);
  return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
}

/** Abre um PDF, descriptografando automaticamente (com a senha, se houver). */
export async function open(bytes: Uint8Array, password?: string): Promise<PDFDocument> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ...LOAD, ignoreEncryption: true });
  } catch {
    // arquivo danificado: tenta reparar com o qpdf
    const fixed = await Q.repair(bytes);
    doc = await PDFDocument.load(fixed, { ...LOAD, ignoreEncryption: true });
    if (!doc.isEncrypted) return doc;
    bytes = fixed;
  }
  if (doc.isEncrypted) {
    const dec = await Q.decrypt(bytes, password ?? '');
    doc = await PDFDocument.load(dec, LOAD);
  }
  return doc;
}

/** Busca rápida por "/Encrypt": se não aparece, o arquivo certamente não é criptografado. */
function mayBeEncrypted(b: Uint8Array) {
  const pat = [47, 69, 110, 99, 114, 121, 112, 116];
  outer: for (let i = b.indexOf(47); i >= 0 && i < b.length - 8; i = b.indexOf(47, i + 1)) {
    for (let k = 1; k < 8; k++) if (b[i + k] !== pat[k]) continue outer;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- inspeção
export async function inspect(bytes: Uint8Array) {
  const info = { pages: 0, encrypted: false, needsPassword: false, signatures: 0, damaged: false };
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(bytes, { ...LOAD, ignoreEncryption: true });
  } catch {
    info.damaged = true;
    try {
      bytes = await Q.repair(bytes);
      doc = await PDFDocument.load(bytes, { ...LOAD, ignoreEncryption: true });
    } catch {
      throw new Error('Arquivo PDF inválido ou muito danificado.');
    }
  }
  if (doc.isEncrypted) {
    info.encrypted = true;
    try {
      doc = await PDFDocument.load(await Q.decrypt(bytes, ''), LOAD);
    } catch (e) {
      if (e instanceof Q.QpdfError && e.kind === 'password') {
        info.needsPassword = true;
        try { info.pages = doc.getPageCount(); } catch {}
        return info;
      }
      throw e;
    }
  }
  info.pages = doc.getPageCount();
  try { info.signatures = countSignatures(doc); } catch {}
  return info;
}

export async function checkPassword(bytes: Uint8Array, password: string) {
  try {
    await Q.decrypt(bytes, password);
    return true;
  } catch {
    return false;
  }
}

/** Devolve os bytes já descriptografados (para o pdf.js / pipeline). */
export async function decryptIfNeeded(bytes: Uint8Array, password?: string) {
  if (!mayBeEncrypted(bytes)) return bytes;
  const doc = await PDFDocument.load(bytes, { ...LOAD, ignoreEncryption: true }).catch(() => null);
  if (doc && !doc.isEncrypted) return bytes;
  if (!doc) bytes = await Q.repair(bytes);
  const d2 = doc ?? (await PDFDocument.load(bytes, { ...LOAD, ignoreEncryption: true }));
  return d2.isEncrypted ? Q.decrypt(bytes, password ?? '') : bytes;
}

// ---------------------------------------------------------------- juntar / dividir
export async function merge(files: { bytes: Uint8Array; password?: string; pages?: number[] }[], p: Progress) {
  const out = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    p(i / files.length, `Juntando ${i + 1}/${files.length}`);
    const src = await open(files[i].bytes, files[i].password);
    const idx = files[i].pages ?? src.getPageIndices();
    const pages = await out.copyPages(src, idx);
    pages.forEach((pg) => out.addPage(pg));
  }
  return save(out);
}

export async function split(
  bytes: Uint8Array,
  o: { mode: 'each' | 'ranges' | 'every' | 'half'; ranges?: string; every?: number },
  p: Progress,
  password?: string,
) {
  const src = await open(bytes, password);
  const total = src.getPageCount();
  let groups: number[][];
  if (o.mode === 'each') groups = src.getPageIndices().map((i) => [i]);
  else if (o.mode === 'every') {
    const n = Math.max(1, Math.floor(o.every || 1));
    groups = [];
    for (let i = 0; i < total; i += n) groups.push(Array.from({ length: Math.min(n, total - i) }, (_, k) => i + k));
  } else if (o.mode === 'half') {
    const h = Math.ceil(total / 2);
    groups = [Array.from({ length: h }, (_, i) => i), Array.from({ length: total - h }, (_, i) => h + i)].filter((g) => g.length);
  } else groups = parseRanges(o.ranges || '', total);
  if (!groups.length) throw new Error('Nenhuma página selecionada.');

  const outs: { bytes: Uint8Array; label: string }[] = [];
  for (let g = 0; g < groups.length; g++) {
    p(g / groups.length, `Parte ${g + 1}/${groups.length}`);
    const d = await PDFDocument.create();
    (await d.copyPages(src, groups[g])).forEach((pg) => d.addPage(pg));
    const a = groups[g][0] + 1;
    const b = groups[g][groups[g].length - 1] + 1;
    outs.push({ bytes: await save(d), label: a === b ? `pag-${a}` : `pags-${a}-${b}` });
  }
  return outs;
}

export async function selectPages(bytes: Uint8Array, o: { ranges: string; mode: 'keep' | 'remove' }, password?: string) {
  const src = await open(bytes, password);
  const total = src.getPageCount();
  const sel = new Set(parseRanges(o.ranges, total).flat());
  if (!sel.size) throw new Error('Nenhuma página corresponde ao intervalo informado.');
  const keep = src.getPageIndices().filter((i) => (o.mode === 'keep' ? sel.has(i) : !sel.has(i)));
  if (!keep.length) throw new Error('O resultado ficaria sem páginas.');
  if (o.mode === 'remove') {
    for (const i of [...sel].sort((a, b) => b - a)) src.removePage(i);
    return save(src);
  }
  const d = await PDFDocument.create();
  (await d.copyPages(src, keep)).forEach((pg) => d.addPage(pg));
  return save(d);
}

/** Monta um PDF a partir de páginas de vários arquivos (ferramenta Organizar). */
export async function compose(
  files: { bytes: Uint8Array; password?: string }[],
  order: { file: number; page: number; rotate: number }[],
) {
  const docs = await Promise.all(files.map((f) => open(f.bytes, f.password)));
  const out = await PDFDocument.create();
  for (const item of order) {
    const [pg] = await out.copyPages(docs[item.file], [item.page]);
    if (item.rotate) pg.setRotation(degrees((pg.getRotation().angle + item.rotate + 360) % 360));
    out.addPage(pg);
  }
  return save(out);
}

// ---------------------------------------------------------------- editar páginas
export async function rotate(bytes: Uint8Array, o: { angle: number; pages: string; ranges?: string }, password?: string) {
  const doc = await open(bytes, password);
  const sel = pageSelection(o.ranges, o.pages, doc.getPageCount());
  doc.getPages().forEach((pg, i) => {
    if (sel.has(i)) pg.setRotation(degrees((((pg.getRotation().angle + o.angle) % 360) + 360) % 360));
  });
  return save(doc);
}

export async function watermark(
  bytes: Uint8Array,
  o: {
    text: string; fontSize: number; opacity: number; angle: number; color: string;
    position: string; mosaic: boolean; pages: string; ranges?: string; bold: boolean;
  },
  password?: string,
) {
  const doc = await open(bytes, password);
  const font = await doc.embedFont(o.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  const text = makeSanitizer(font.getCharacterSet())(o.text || '');
  if (!text.trim()) throw new Error('Informe o texto da marca d’água.');
  const c = hexColor(o.color);
  const sel = pageSelection(o.ranges, o.pages, doc.getPageCount());
  const size = o.fontSize;
  const tw = font.widthOfTextAtSize(text, size);
  const th = font.heightAtSize(size, { descender: false });
  const rad = (o.angle * Math.PI) / 180;

  doc.getPages().forEach((pg, i) => {
    if (!sel.has(i)) return;
    const g = pageGeometry(pg);
    const draw = (cx: number, cy: number) => {
      // ponto inicial para que o texto fique centralizado em (cx, cy) já rotacionado
      const vx = cx - (Math.cos(rad) * tw) / 2 + (Math.sin(rad) * th) / 2;
      const vy = cy - (Math.sin(rad) * tw) / 2 - (Math.cos(rad) * th) / 2;
      const u = g.toUser(vx, vy);
      pg.drawText(text, {
        x: u.x, y: u.y, size, font, opacity: o.opacity,
        color: rgb(c.r, c.g, c.b),
        rotate: degrees(o.angle + g.rot),
      });
    };
    if (o.mosaic) {
      const stepX = tw * Math.abs(Math.cos(rad)) + th * 3 + 60;
      const stepY = tw * Math.abs(Math.sin(rad)) + th * 3 + 40;
      for (let y = stepY / 2, row = 0; y < g.height + stepY; y += stepY, row++)
        for (let x = (row % 2 ? stepX / 2 : 0); x < g.width + stepX; x += stepX) draw(x, y);
    } else {
      const m = 36 + th;
      const pos: Record<string, [number, number]> = {
        center: [g.width / 2, g.height / 2],
        top: [g.width / 2, g.height - m],
        bottom: [g.width / 2, m],
      };
      const [cx, cy] = pos[o.position] ?? pos.center;
      draw(cx, cy);
    }
  });
  return save(doc);
}

export async function pageNumbers(
  bytes: Uint8Array,
  o: { position: string; format: string; start: number; fontSize: number; margin: number; color: string; skipFirst: boolean },
  password?: string,
) {
  const doc = await open(bytes, password);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sanitize = makeSanitizer(font.getCharacterSet());
  const c = hexColor(o.color);
  const pages = doc.getPages();
  const offset = o.skipFirst ? 1 : 0;
  const total = pages.length - offset + (o.start - 1);
  pages.forEach((pg, i) => {
    if (i < offset) return;
    const n = i - offset + o.start;
    const text = sanitize((o.format || '{n}').replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total)));
    const w = font.widthOfTextAtSize(text, o.fontSize);
    const g = pageGeometry(pg);
    const [v, h] = o.position.split('-'); // ex.: bottom-center
    const vy = v === 'top' ? g.height - o.margin - o.fontSize * 0.75 : o.margin;
    const vx = h === 'left' ? o.margin : h === 'right' ? g.width - o.margin - w : (g.width - w) / 2;
    const u = g.toUser(vx, vy);
    pg.drawText(text, { x: u.x, y: u.y, size: o.fontSize, font, color: rgb(c.r, c.g, c.b), rotate: degrees(g.rot) });
  });
  return save(doc);
}

export async function metadata(
  bytes: Uint8Array,
  o: { mode: 'edit' | 'clear'; title?: string; author?: string; subject?: string; keywords?: string; creator?: string },
  password?: string,
) {
  const doc = await open(bytes, password);
  if (o.mode === 'clear') {
    doc.context.trailerInfo.Info = undefined;
    doc.catalog.delete(PDFName.of('Metadata'));
    doc.catalog.delete(PDFName.of('PieceInfo'));
    return save(doc);
  }
  if (o.title) doc.setTitle(o.title);
  if (o.author) doc.setAuthor(o.author);
  if (o.subject) doc.setSubject(o.subject);
  if (o.keywords) doc.setKeywords(o.keywords.split(/[,;]/).map((s) => s.trim()).filter(Boolean));
  if (o.creator) doc.setCreator(o.creator);
  doc.setProducer('PDF Manager');
  doc.setModificationDate(new Date());
  return save(doc);
}

// ---------------------------------------------------------------- assinatura / formulários
export async function flatten(bytes: Uint8Array, o: FlattenOptions, password?: string) {
  const doc = await open(bytes, password);
  const res = flattenAnnotations(doc, o);
  return { bytes: await save(doc), ...res };
}

// ---------------------------------------------------------------- segurança
export async function protect(bytes: Uint8Array, o: Q.EncryptOptions, password?: string) {
  if (!o.userPassword) throw new Error('Informe a senha.');
  const plain = await decryptIfNeeded(bytes, password);
  return Q.encrypt(plain, o);
}

export async function unlock(bytes: Uint8Array, password?: string) {
  return Q.decrypt(bytes, password ?? '');
}

export async function repair(bytes: Uint8Array) {
  const fixed = await Q.repair(bytes);
  // imagens transparentes que o Acrobat recusa ("Há um erro nesta página")
  try {
    const doc = await PDFDocument.load(fixed, { ...LOAD, ignoreEncryption: true });
    if (!doc.isEncrypted && fixMattes(doc)) return await save(doc);
  } catch {}
  return fixed;
}

// ---------------------------------------------------------------- compressão
export const COMPRESS_LEVELS = {
  medium: { dpi: 150, quality: 0.7 },
  high: { dpi: 96, quality: 0.5 },
} as const;

export async function compress(
  bytes: Uint8Array,
  o: { level: 'low' | 'medium' | 'high' | 'custom'; dpi?: number; quality?: number; grayscale?: boolean; stripMeta?: boolean },
  p: Progress,
  password?: string,
) {
  const plain = await decryptIfNeeded(bytes, password);
  let work = plain;
  let signatures = 0;
  {
    p(0.02, 'Analisando');
    const doc = await open(plain);
    if (o.level !== 'low') signatures = bakeSignatures(doc);
    await sweep(doc);
    dedupeStreams(doc);
    fixMattes(doc);
    slimFonts(doc);
    stripExtras(doc, !!o.stripMeta || o.level === 'high');
    if (o.level !== 'low' || o.grayscale) {
      const cfg =
        o.level === 'custom'
          ? { dpi: o.dpi ?? 120, quality: o.quality ?? 0.6 }
          : o.level === 'low'
            ? { dpi: 600, quality: 0.9 }
            : COMPRESS_LEVELS[o.level];
      const info = scanContent(doc);
      await recompressImages(doc, info, { ...cfg, grayscale: o.grayscale }, (d, t) =>
        p(t ? 0.05 + (d / t) * 0.6 : 0.5, t ? `Imagens ${d}/${t}` : undefined),
      );
      if (o.level !== 'low') compactVectors(doc, info, o.level === 'high' ? 0.025 : 0.012, (d, t) => p(0.65 + (t ? d / t : 1) * 0.23, 'Desenhos'));
    }
    fillEmptyStreams(doc);
    work = await save(doc);
  }
  p(0.9, 'Otimizando estrutura');
  const opt = await Q.optimize(work);
  // nunca devolve um arquivo maior que o original
  const best = [opt, work, plain].reduce((a, b) => (b.length < a.length ? b : a));
  return { bytes: best, signatures: best === plain ? 0 : signatures };
}

// ---------------------------------------------------------------- imagens → PDF
export async function imagesToPdf(
  images: { bytes: Uint8Array; type: string }[],
  o: { pageSize: 'fit' | 'A4' | 'Letter'; orientation: 'auto' | 'portrait' | 'landscape'; margin: number },
  p: Progress,
) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < images.length; i++) {
    p(i / images.length, `Imagem ${i + 1}/${images.length}`);
    const { bytes, type } = await normalizeImage(images[i].bytes, images[i].type);
    const img = type === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    let pw: number, ph: number;
    const m = o.margin;
    if (o.pageSize === 'fit') {
      // 1 px = 0,75 pt (96 dpi)
      pw = img.width * 0.75 + m * 2;
      ph = img.height * 0.75 + m * 2;
    } else {
      [pw, ph] = o.pageSize === 'A4' ? PageSizes.A4 : PageSizes.Letter;
      const landscape = o.orientation === 'landscape' || (o.orientation === 'auto' && img.width > img.height);
      if (landscape) [pw, ph] = [ph, pw];
    }
    const page = doc.addPage([pw, ph]);
    const s = Math.min((pw - m * 2) / img.width, (ph - m * 2) / img.height);
    const w = img.width * s;
    const h = img.height * s;
    page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  return save(doc);
}

/** Converte formatos não suportados pelo PDF (webp, gif, bmp…) e corrige rotação EXIF. */
async function normalizeImage(bytes: Uint8Array, type: string): Promise<{ bytes: Uint8Array; type: 'png' | 'jpg' }> {
  const isJpg = /jpe?g/.test(type) || (bytes[0] === 0xff && bytes[1] === 0xd8);
  const isPng = /png/.test(type) || (bytes[0] === 0x89 && bytes[1] === 0x50);
  if (isPng) return { bytes, type: 'png' };
  if (isJpg && exifOrientation(bytes) <= 1 && !isCmykJpeg(bytes)) return { bytes, type: 'jpg' };
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: type || 'image/*' }), { imageOrientation: 'from-image' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: 'jpg' };
}

function isCmykJpeg(b: Uint8Array) {
  // procura o marcador SOF e verifica 4 componentes
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return false;
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b[i + 9] === 4;
    i += 2 + len;
  }
  return false;
}

function exifOrientation(b: Uint8Array): number {
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) {
      const t = i + 10;
      const le = b[t] === 0x49;
      const r16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const r32 = (o: number) => (le ? r16(o) | (r16(o + 2) << 16) : (r16(o) << 16) | r16(o + 2));
      const ifd = t + r32(t + 4);
      const n = r16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (r16(e) === 0x0112) return r16(e + 8);
      }
      return 1;
    }
    if (m === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}

// ---------------------------------------------------------------- OCR (camada de texto)
export interface OcrWord { t: string; x0: number; y0: number; x1: number; y1: number }
export interface OcrPage {
  index: number;
  /** transformação do pdf.js (espaço do PDF → pixels), usada no modo sobreposição */
  transform?: number[];
  /** imagem JPEG da página (modo rasterizar) */
  jpeg?: Uint8Array;
  imgW: number;
  imgH: number;
  /** tamanho da página em pontos (modo rasterizar) */
  wPt?: number;
  hPt?: number;
  words: OcrWord[];
}

function invert(m: number[]) {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function textLayerOps(
  words: OcrWord[],
  map: (x: number, y: number) => [number, number],
  fontName: PDFName,
  font: Awaited<ReturnType<PDFDocument['embedFont']>>,
  sanitize: (s: string) => string,
): PDFOperator[] {
  const ops: PDFOperator[] = [PDFOperator.of(Ops.BeginText), PDFOperator.of(Ops.SetTextRenderingMode, [PDFNumber.of(3)])];
  const r = (v: number) => PDFNumber.of(Math.round(v * 100) / 100);
  for (const w of words) {
    const text = sanitize(w.t).trim();
    if (!text) continue;
    const [bx, by] = map(w.x0, w.y1);
    const [ex, ey] = map(w.x1, w.y1);
    const [tx, ty] = map(w.x0, w.y0);
    const len = Math.hypot(ex - bx, ey - by);
    const hgt = Math.hypot(tx - bx, ty - by);
    if (len < 0.5 || hgt < 0.5) continue;
    const ux = (ex - bx) / len;
    const uy = (ey - by) / len;
    const size = hgt;
    const natural = font.widthOfTextAtSize(text + ' ', size);
    const tz = (len / natural) * 100;
    // pequeno ajuste para cima (descendentes)
    const ox = bx - uy * hgt * 0.18;
    const oy = by + ux * hgt * 0.18;
    ops.push(
      PDFOperator.of(Ops.SetFontAndSize, [fontName, r(size)]),
      PDFOperator.of(Ops.SetTextHorizontalScaling, [r(tz)]),
      PDFOperator.of(Ops.SetTextMatrix, [r(ux), r(uy), r(-uy), r(ux), r(ox), r(oy)]),
      PDFOperator.of(Ops.ShowText, [font.encodeText(text + ' ')]),
    );
  }
  ops.push(PDFOperator.of(Ops.EndText));
  return ops;
}

/** Modo sobreposição: mantém a página original e adiciona texto invisível pesquisável. */
export async function applyOcrLayer(bytes: Uint8Array, pages: OcrPage[], password?: string) {
  const doc = await open(bytes, password);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sanitize = makeSanitizer(font.getCharacterSet());
  const all = doc.getPages();
  for (const pg of pages) {
    const page = all[pg.index];
    if (!page || !pg.transform || !pg.words.length) continue;
    const inv = invert(pg.transform);
    const map = (x: number, y: number): [number, number] => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]];
    const name = page.node.newFontDictionary('OCR', font.ref);
    appendToPage(doc, page, textLayerOps(pg.words, map, name, font, sanitize));
  }
  return save(doc);
}

/** Modo rasterizar: cada página vira uma imagem + texto invisível (como scanners fazem). */
export async function buildRasterPdf(pages: OcrPage[], meta?: { title?: string }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sanitize = makeSanitizer(font.getCharacterSet());
  for (const pg of pages.sort((a, b) => a.index - b.index)) {
    const img = await doc.embedJpg(pg.jpeg!);
    const w = pg.wPt!;
    const h = pg.hPt!;
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    if (pg.words.length) {
      const sx = w / pg.imgW;
      const sy = h / pg.imgH;
      const map = (x: number, y: number): [number, number] => [x * sx, h - y * sy];
      const name = page.node.newFontDictionary('OCR', font.ref);
      page.pushOperators(...textLayerOps(pg.words, map, name, font, sanitize));
    }
  }
  if (meta?.title) doc.setTitle(meta.title);
  return save(doc);
}

