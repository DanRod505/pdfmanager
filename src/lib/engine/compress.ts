// Compressão de imagens dentro do PDF (roda em um Web Worker).
//
// Para cada imagem: descobre em que tamanho ela aparece na página, reduz a
// resolução até o DPI alvo e recodifica (JPEG para fotos, Flate para
// gráficos com poucas cores). Texto e vetores permanecem intactos.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, PDFStream, PDFBool, PDFRef, PDFHexString, PDFString } from 'pdf-lib';
import { zlibSync } from 'fflate';
import { decodeFilters } from './filters';
import type { ContentInfo } from './contentscan';

export interface ImageCompressOptions {
  /** resolução alvo, em pontos por polegada, no tamanho em que a imagem é exibida */
  dpi: number;
  /** qualidade JPEG (0..1) */
  quality: number;
  grayscale?: boolean;
}

const N = (s: string) => PDFName.of(s);

type Space =
  | { kind: 'gray' | 'rgb' | 'cmyk' }
  | { kind: 'indexed'; base: 'gray' | 'rgb' | 'cmyk'; hival: number; lookup: Uint8Array };

function resolveSpace(doc: PDFDocument, cs: unknown, depth = 0): Space | null {
  const v = doc.context.lookup(cs as any);
  if (depth > 4) return null;
  if (v instanceof PDFName) {
    const n = v.decodeText();
    if (n === 'DeviceGray' || n === 'CalGray' || n === 'G') return { kind: 'gray' };
    if (n === 'DeviceRGB' || n === 'CalRGB' || n === 'RGB') return { kind: 'rgb' };
    if (n === 'DeviceCMYK' || n === 'CMYK') return { kind: 'cmyk' };
    return null;
  }
  if (v instanceof PDFArray && v.size()) {
    const k = (doc.context.lookup(v.get(0)) as PDFName)?.decodeText?.();
    if (k === 'ICCBased') {
      const s = doc.context.lookup(v.get(1));
      const n = s instanceof PDFStream ? (doc.context.lookup(s.dict.get(N('N'))) as PDFNumber)?.asNumber() : 0;
      return n === 1 ? { kind: 'gray' } : n === 3 ? { kind: 'rgb' } : n === 4 ? { kind: 'cmyk' } : null;
    }
    if (k === 'CalRGB') return { kind: 'rgb' };
    if (k === 'CalGray') return { kind: 'gray' };
    if (k === 'Indexed' || k === 'I') {
      const base = resolveSpace(doc, v.get(1), depth + 1);
      if (!base || base.kind === 'indexed') return null;
      const hival = (doc.context.lookup(v.get(2)) as PDFNumber)?.asNumber() ?? 255;
      const lk = doc.context.lookup(v.get(3));
      let lookup: Uint8Array | null = null;
      if (lk instanceof PDFHexString || lk instanceof PDFString) lookup = lk.asBytes();
      else if (lk instanceof PDFRawStream) lookup = decodeFilters(doc, lk.dict, lk.contents).data;
      if (!lookup) return null;
      return { kind: 'indexed', base: base.kind, hival, lookup };
    }
  }
  return null;
}

const comps = (k: 'gray' | 'rgb' | 'cmyk') => (k === 'gray' ? 1 : k === 'rgb' ? 3 : 4);

/** Converte amostras cruas (qualquer bpc 1..16) em RGBA. */
function toRGBA(raw: Uint8Array, w: number, h: number, sp: Space, bpc: number): ImageData | null {
  const nc = sp.kind === 'indexed' ? 1 : comps(sp.kind);
  const rowBytes = Math.ceil((w * nc * bpc) / 8);
  if (raw.length < rowBytes * h) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  const max = (1 << Math.min(bpc, 8)) - 1;
  const sample = (row: number, idx: number): number => {
    if (bpc === 8) return raw[row + idx];
    if (bpc === 16) return raw[row + idx * 2];
    const bit = idx * bpc;
    const byte = raw[row + (bit >> 3)];
    return (byte >> (8 - bpc - (bit & 7))) & max;
  };
  const scale = bpc >= 8 ? 1 : 255 / max;
  const cmyk = (c: number, m: number, y: number, k: number, o: number) => {
    out[o] = ((255 - c) * (255 - k)) / 255;
    out[o + 1] = ((255 - m) * (255 - k)) / 255;
    out[o + 2] = ((255 - y) * (255 - k)) / 255;
  };
  for (let y = 0; y < h; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      out[o + 3] = 255;
      if (sp.kind === 'indexed') {
        const i = Math.min(sample(row, x), sp.hival);
        const bc = comps(sp.base);
        const l = sp.lookup;
        const p = i * bc;
        if (sp.base === 'gray') out[o] = out[o + 1] = out[o + 2] = l[p];
        else if (sp.base === 'rgb') { out[o] = l[p]; out[o + 1] = l[p + 1]; out[o + 2] = l[p + 2]; }
        else cmyk(l[p], l[p + 1], l[p + 2], l[p + 3], o);
      } else if (sp.kind === 'gray') {
        out[o] = out[o + 1] = out[o + 2] = sample(row, x) * scale;
      } else if (sp.kind === 'rgb') {
        out[o] = sample(row, x * 3) * scale;
        out[o + 1] = sample(row, x * 3 + 1) * scale;
        out[o + 2] = sample(row, x * 3 + 2) * scale;
      } else {
        cmyk(sample(row, x * 4) * scale, sample(row, x * 4 + 1) * scale, sample(row, x * 4 + 2) * scale, sample(row, x * 4 + 3) * scale, o);
      }
    }
  }
  return new ImageData(out, w, h);
}

/** Desenha a imagem redimensionada; reduções grandes são feitas em etapas (melhor qualidade). */
function resample(src: ImageBitmap, tw: number, th: number): OffscreenCanvas {
  let cur: ImageBitmap | OffscreenCanvas = src;
  let cw = src.width;
  let ch = src.height;
  while (cw / 2 > tw * 1.05 && ch / 2 > th * 1.05) {
    const nw = Math.max(tw, Math.round(cw / 2));
    const nh = Math.max(th, Math.round(ch / 2));
    const c: OffscreenCanvas = new OffscreenCanvas(nw, nh);
    const x = c.getContext('2d')!;
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, nw, nh);
    cur = c;
    cw = nw;
    ch = nh;
  }
  const c = new OffscreenCanvas(tw, th);
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff';
  x.fillRect(0, 0, tw, th);
  x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, tw, th);
  return c;
}

/** Heurística: gráficos/capturas de tela têm poucas cores distintas. */
function isGraphic(d: Uint8ClampedArray): boolean {
  const seen = new Set<number>();
  const n = d.length / 4;
  const step = Math.max(1, Math.floor(n / 6000));
  for (let i = 0; i < n; i += step) {
    const o = i * 4;
    seen.add((d[o] << 16) | (d[o + 1] << 8) | d[o + 2]);
    if (seen.size > 96) return false;
  }
  return true;
}

interface Encoded { bytes: Uint8Array; w: number; h: number; filter: 'DCTDecode' | 'FlateDecode'; gray: boolean }

async function encode(canvas: OffscreenCanvas, o: ImageCompressOptions, preferLossless: boolean, keepRgb = false): Promise<Encoded> {
  const ctx = canvas.getContext('2d')!;
  const { width: w, height: h } = canvas;
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data;
  let gray = !keepRgb;
  for (let i = 0; gray && i < d.length; i += 4 * 7) {
    if (Math.abs(d[i] - d[i + 1]) > 6 || Math.abs(d[i + 1] - d[i + 2]) > 6) { gray = false; break; }
  }
  if (o.grayscale && !gray) {
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    ctx.putImageData(id, 0, 0);
    gray = true;
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: o.quality });
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  if (preferLossless && isGraphic(d)) {
    // gráficos/textos ficam mais nítidos sem perda; só vale se não ficar maior que o JPEG
    const nc = gray ? 1 : 3;
    const px = new Uint8Array(w * h * nc);
    for (let i = 0, p = 0; i < d.length; i += 4) {
      px[p++] = d[i];
      if (!gray) { px[p++] = d[i + 1]; px[p++] = d[i + 2]; }
    }
    const flate = zlibSync(px, { level: 6 });
    if (flate.length <= jpeg.length * 1.1) return { bytes: flate, w, h, filter: 'FlateDecode', gray };
  }
  return { bytes: jpeg, w, h, filter: 'DCTDecode', gray: false };
}

/** Interpreta o vetor /Decode: padrão, totalmente invertido ou outro (não suportado). */
function decodeKind(doc: PDFDocument, d: PDFDict): 'default' | 'inverted' | 'other' {
  const a = doc.context.lookup(d.get(N('Decode')));
  if (!a) return 'default';
  if (!(a instanceof PDFArray)) return 'other';
  const v = a.asArray().map((x) => (doc.context.lookup(x) as PDFNumber)?.asNumber?.());
  if (v.every((x, i) => x === i % 2)) return 'default';
  return v.every((x, i) => x === 1 - (i % 2)) ? 'inverted' : 'other';
}

async function decodeImage(doc: PDFDocument, obj: PDFRawStream, w: number, h: number): Promise<ImageBitmap | null> {
  const d = obj.dict;
  const { data, rest } = decodeFilters(doc, d, obj.contents);
  const bpc = (doc.context.lookup(d.get(N('BitsPerComponent'))) as PDFNumber | undefined)?.asNumber() ?? 8;
  const sp = resolveSpace(doc, d.get(N('ColorSpace')));
  if (!sp) return null;
  const dec = decodeKind(doc, d);
  if (dec === 'other') return null;
  if (rest.length === 1 && rest[0] === 'DCTDecode') {
    // O navegador sempre interpreta JPEG CMYK como invertido (padrão Adobe). Só é
    // seguro quando o PDF declara o mesmo; senão as cores sairiam trocadas.
    if (sp.kind === 'indexed' || (sp.kind === 'cmyk') !== (dec === 'inverted')) return null;
    return createImageBitmap(new Blob([data as BlobPart], { type: 'image/jpeg' }));
  }
  if (rest.length) return null; // JPX, JBIG2, CCITT: mantém
  if (bpc === 1 || dec !== 'default') return null; // bitonal (texto escaneado) já é compacto
  const img = toRGBA(data, w, h, sp, bpc);
  return img ? createImageBitmap(img) : null;
}

interface Mask { dict: PDFDict; data: Uint8Array | null; w: number; h: number; matte: number[] | null }

/** Lê a máscara de transparência; `data` é null quando o formato não permite alterá-la. */
function readMask(doc: PDFDocument, ref: unknown): Mask | null {
  const sm = doc.context.lookup(ref as any);
  if (!(sm instanceof PDFRawStream)) return null;
  const num = (k: string) => (doc.context.lookup(sm.dict.get(N(k))) as PDFNumber | undefined)?.asNumber?.();
  const w = num('Width') ?? 0;
  const h = num('Height') ?? 0;
  const mt = doc.context.lookup(sm.dict.get(N('Matte')));
  const matte = mt instanceof PDFArray ? mt.asArray().map((x) => (doc.context.lookup(x) as PDFNumber)?.asNumber?.() ?? 0) : null;
  let data: Uint8Array | null = null;
  if (w && h && (num('BitsPerComponent') ?? 8) === 8) {
    try {
      const r = decodeFilters(doc, sm.dict, sm.contents);
      if (!r.rest.length && r.data.length >= w * h) data = r.data;
    } catch {}
  }
  return { dict: sm.dict, data, w, h, matte };
}

/** Redimensiona a máscara por média de área. */
function resizeMask(doc: PDFDocument, m: Mask, tw: number, th: number, matte = m.matte): PDFRawStream {
  const { w, h } = m;
  const data = m.data!;
  const out = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor((y * h) / th), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / th));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor((x * w) / tw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / tw));
      let s = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) s += data[yy * w + xx];
      out[y * tw + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  const dict = doc.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: tw, Height: th, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode',
  }) as PDFDict;
  if (matte) dict.set(N('Matte'), doc.context.obj(matte));
  const dec = m.dict.get(N('Decode'));
  if (dec) dict.set(N('Decode'), dec);
  return PDFRawStream.of(dict, zlibSync(out, { level: 6 }));
}

const isOpaque = (m: Mask) => {
  if (!m.data || m.dict.get(N('Decode'))) return false;
  for (let i = 0; i < m.w * m.h; i++) if (m.data[i] !== 255) return false;
  return true;
};

/**
 * Máscaras com /Matte (comuns em imagens transparentes do Word) precisam ter
 * exatamente o tamanho da imagem; senão o Acrobat acusa "Há um erro nesta
 * página". Iguala as que vieram diferentes, como nos arquivos gerados pelas
 * versões até a 1.2.1.
 */
export function fixMattes(doc: PDFDocument): number {
  const ctx = doc.context;
  let fixed = 0;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const ref = obj.dict.get(N('SMask'));
    if (!ref || String(ctx.lookup(obj.dict.get(N('Subtype')))) !== '/Image') continue;
    const m = readMask(doc, ref);
    const w = (ctx.lookup(obj.dict.get(N('Width'))) as PDFNumber)?.asNumber?.();
    const h = (ctx.lookup(obj.dict.get(N('Height'))) as PDFNumber)?.asNumber?.();
    if (!m?.matte || !m.data || !w || !h || (m.w === w && m.h === h)) continue;
    obj.dict.set(N('SMask'), ctx.register(resizeMask(doc, m, w, h)));
    fixed++;
  }
  return fixed;
}

export async function recompressImages(
  doc: PDFDocument,
  { usage }: ContentInfo,
  o: ImageCompressOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ replaced: number; saved: number }> {
  const ctx = doc.context;
  const smaskRefs = new Set<string>();
  const candidates: [PDFRef, PDFRawStream][] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const st = ctx.lookup(obj.dict.get(N('Subtype')));
    if (!(st instanceof PDFName) || st.decodeText() !== 'Image') continue;
    const sm = obj.dict.get(N('SMask'));
    if (sm instanceof PDFRef) smaskRefs.add(sm.toString());
    candidates.push([ref, obj]);
  }
  // A4 inteira no DPI alvo: limite para imagens cujo uso não foi identificado
  const fallbackMax = Math.round(o.dpi * 11.7);

  const resized = new Map<string, PDFRef>(); // máscaras já refeitas, por original e tamanho

  let replaced = 0;
  let saved = 0;
  let i = 0;
  for (const [ref, obj] of candidates) {
    onProgress?.(i++, candidates.length);
    if (smaskRefs.has(ref.toString())) continue; // máscaras são tratadas junto com a imagem
    try {
      const d = obj.dict;
      if (d.get(N('ImageMask')) === PDFBool.True) continue;
      if (ctx.lookup(d.get(N('Mask'))) instanceof PDFArray) continue;
      const w = (ctx.lookup(d.get(N('Width'))) as PDFNumber)?.asNumber();
      const h = (ctx.lookup(d.get(N('Height'))) as PDFNumber)?.asNumber();
      if (!w || !h || w * h < 16_000 || obj.contents.length < 6_000) continue;

      // tamanho final desejado
      const use = usage.get(ref.toString());
      let s = 1;
      if (use && use.w > 0 && use.h > 0) {
        // carimbos, logotipos e rubricas têm letras miúdas e quase não pesam: mais resolução
        const area = (use.w / 72) * (use.h / 72); // polegadas²
        const dpi = o.dpi >= 200 ? o.dpi : Math.min(200, o.dpi * (area < 3 ? 2 : area < 8 ? 1.4 : 1));
        const tw = (use.w / 72) * dpi;
        const th = (use.h / 72) * dpi;
        s = Math.min(1, Math.max(tw / w, th / h));
      } else {
        s = Math.min(1, fallbackMax / Math.max(w, h));
      }
      if (s > 0.92) s = 1; // ganho irrelevante: só recodifica
      let tw = Math.max(1, Math.round(w * s));
      let th = Math.max(1, Math.round(h * s));

      const smRef = d.get(N('SMask'));
      const mask = smRef ? readMask(doc, smRef) : null;
      const opaque = !!mask && isOpaque(mask);
      let matte: number[] | null = null;
      let rematte = false;
      if (mask?.matte && !opaque) {
        // a cor de /Matte fica no espaço de cor da imagem, que passa a ser RGB
        const m = mask.matte;
        if ((m.length !== 1 && m.length !== 3) || mask.w !== w || mask.h !== h) continue;
        matte = m.length === 1 ? [m[0], m[0], m[0]] : m;
        if (o.grayscale) matte = Array(3).fill(+(matte[0] * 0.299 + matte[1] * 0.587 + matte[2] * 0.114).toFixed(4));
        rematte = matte.some((x, k) => x !== m[k]);
        if (!mask.data) {
          if (rematte) continue;
          tw = w; // imagem e máscara só mudam de tamanho juntas
          th = h;
        }
      }

      const bmp = await decodeImage(doc, obj, w, h);
      if (!bmp) continue;
      const canvas = resample(bmp, tw, th);
      bmp.close();
      const wasLossless = !/DCT/.test(String(d.get(N('Filter'))));
      const enc = await encode(canvas, o, wasLossless, !!matte);

      const shrink = !!mask?.data && !opaque && (matte ? rematte || tw !== w || th !== h : tw < mask.w || th < mask.h);
      const newMask = shrink ? resizeMask(doc, mask!, tw, th, matte) : null;
      const oldSize = obj.contents.length + (opaque || newMask ? ((ctx.lookup(smRef) as PDFRawStream)?.contents?.length ?? 0) : 0);
      const newSize = enc.bytes.length + (newMask?.contents.length ?? 0);
      if (newSize >= oldSize * 0.95) continue;

      const nd = ctx.obj({
        Type: 'XObject', Subtype: 'Image', Width: enc.w, Height: enc.h,
        ColorSpace: enc.gray ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8, Filter: enc.filter,
      }) as PDFDict;
      for (const k of ['Interpolate', 'Intent', 'Mask', 'OC', 'Alt', 'Name']) {
        const v = d.get(N(k));
        if (v) nd.set(N(k), v);
      }
      // máscara nova em objeto próprio: a original pode ser usada por outra imagem
      if (newMask) {
        const key = `${smRef} ${tw}x${th} ${matte}`;
        const nr = resized.get(key) ?? ctx.register(newMask);
        resized.set(key, nr);
        nd.set(N('SMask'), nr);
      }
      else if (smRef && !opaque) nd.set(N('SMask'), smRef);
      ctx.assign(ref, PDFRawStream.of(nd, enc.bytes));
      saved += oldSize - newSize;
      replaced++;
    } catch {
      // formato não suportado: mantém a imagem original
    }
  }
  onProgress?.(candidates.length, candidates.length);
  return { replaced, saved };
}

/** Remove dados que não aparecem na página (miniaturas, metadados de edição). */
export function stripExtras(doc: PDFDocument, all: boolean) {
  for (const p of doc.getPages()) {
    p.node.delete(N('Thumb'));
    p.node.delete(N('PieceInfo'));
  }
  doc.catalog.delete(N('PieceInfo'));
  if (all) {
    doc.catalog.delete(N('Metadata'));
    for (const [, obj] of doc.context.enumerateIndirectObjects())
      if (obj instanceof PDFStream || obj instanceof PDFDict) {
        const dict = obj instanceof PDFStream ? obj.dict : obj;
        const t = dict.get(N('Subtype'));
        if (t instanceof PDFName && (t.decodeText() === 'Image' || t.decodeText() === 'Form')) dict.delete(N('Metadata'));
      }
  }
}
