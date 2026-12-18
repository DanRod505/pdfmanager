// Recompressão de imagens dentro do PDF (roda dentro de um Web Worker).
// Reduz a resolução de imagens grandes e as recodifica em JPEG quando isso
// diminui o tamanho. Texto e vetores permanecem intactos.
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  PDFBool,
  decodePDFRawStream,
} from 'pdf-lib';

export interface ImageCompressOptions {
  maxDim: number; // maior lado permitido, em pixels
  quality: number; // 0..1
  grayscale?: boolean;
}

const N = (s: string) => PDFName.of(s);

function filters(dict: PDFDict, doc: PDFDocument): string[] {
  const f = doc.context.lookup(dict.get(N('Filter')));
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) return f.asArray().map((x) => (doc.context.lookup(x) as PDFName).decodeText?.() ?? '');
  return [];
}

/** Número de componentes de cor suportado (1 ou 3) ou 0 se não suportado. */
function colorComponents(doc: PDFDocument, cs: unknown): number {
  const v = doc.context.lookup(cs as any);
  if (v instanceof PDFName) {
    const n = v.decodeText();
    return n === 'DeviceRGB' || n === 'CalRGB' ? 3 : n === 'DeviceGray' || n === 'CalGray' ? 1 : 0;
  }
  if (v instanceof PDFArray) {
    const kind = doc.context.lookup(v.get(0));
    if (kind instanceof PDFName) {
      const k = kind.decodeText();
      if (k === 'ICCBased') {
        const s = doc.context.lookup(v.get(1));
        if (s instanceof PDFStream) {
          const n = (doc.context.lookup(s.dict.get(N('N'))) as PDFNumber | undefined)?.asNumber();
          return n === 3 ? 3 : n === 1 ? 1 : 0;
        }
      }
      if (k === 'CalRGB') return 3;
      if (k === 'CalGray') return 1;
    }
  }
  return 0;
}

function predictorParams(doc: PDFDocument, dict: PDFDict) {
  let p = doc.context.lookup(dict.get(N('DecodeParms')));
  if (p instanceof PDFArray) p = doc.context.lookup(p.get(0));
  if (!(p instanceof PDFDict)) return { predictor: 1, colors: 1, bpc: 8, columns: 1 };
  const g = (k: string, d: number) => (doc.context.lookup(p.get(N(k))) as PDFNumber | undefined)?.asNumber() ?? d;
  return { predictor: g('Predictor', 1), colors: g('Colors', 1), bpc: g('BitsPerComponent', 8), columns: g('Columns', 1) };
}

/** Desfaz os filtros PNG (Predictor ≥ 10). */
function unpredictPng(data: Uint8Array, bpp: number, rowBytes: number, rows: number): Uint8Array | null {
  const out = new Uint8Array(rowBytes * rows);
  let src = 0;
  for (let y = 0; y < rows; y++) {
    if (src >= data.length) return null;
    const type = data[src++];
    const row = y * rowBytes;
    const prev = row - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src++] ?? 0;
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = y > 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let v: number;
      switch (type) {
        case 0: v = raw; break;
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: return null;
      }
      out[row + x] = v & 255;
    }
  }
  return out;
}

async function encodeJpeg(src: ImageBitmap | ImageData, w: number, h: number, o: ImageCompressOptions) {
  const scale = Math.min(1, o.maxDim / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const canvas = new OffscreenCanvas(tw, th);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, tw, th);
  ctx.imageSmoothingQuality = 'high';
  let bmp = src instanceof ImageData ? await createImageBitmap(src) : src;
  ctx.drawImage(bmp, 0, 0, tw, th);
  bmp.close();
  if (o.grayscale) {
    const id = ctx.getImageData(0, 0, tw, th);
    const d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      d[i] = d[i + 1] = d[i + 2] = l;
    }
    ctx.putImageData(id, 0, 0);
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: o.quality });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: tw, h: th };
}

export async function recompressImages(
  doc: PDFDocument,
  o: ImageCompressOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ replaced: number; saved: number }> {
  const ctx = doc.context;
  const candidates: [any, PDFRawStream][] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const st = ctx.lookup(obj.dict.get(N('Subtype')));
    if (!(st instanceof PDFName) || st.decodeText() !== 'Image') continue;
    candidates.push([ref, obj]);
  }

  let replaced = 0;
  let saved = 0;
  let i = 0;
  for (const [ref, obj] of candidates) {
    onProgress?.(i++, candidates.length);
    try {
      const d = obj.dict;
      if (d.get(N('ImageMask')) === PDFBool.True) continue;
      if (d.get(N('Decode')) || ctx.lookup(d.get(N('Mask'))) instanceof PDFArray) continue;
      const w = (ctx.lookup(d.get(N('Width'))) as PDFNumber)?.asNumber();
      const h = (ctx.lookup(d.get(N('Height'))) as PDFNumber)?.asNumber();
      const bpc = (ctx.lookup(d.get(N('BitsPerComponent'))) as PDFNumber | undefined)?.asNumber() ?? 8;
      if (!w || !h || w * h < 40_000 || obj.contents.length < 12_000) continue;
      const comps = colorComponents(doc, d.get(N('ColorSpace')));
      if (!comps) continue;
      const fl = filters(d, doc);
      const needsResize = Math.max(w, h) > o.maxDim;

      let result: { bytes: Uint8Array; w: number; h: number } | null = null;
      if (fl.length === 1 && fl[0] === 'DCTDecode') {
        const bmp = await createImageBitmap(new Blob([obj.contents as BlobPart], { type: 'image/jpeg' }));
        result = await encodeJpeg(bmp, w, h, o);
        if (!needsResize && result.bytes.length > obj.contents.length * 0.9) result = null;
      } else if (fl.length === 1 && fl[0] === 'FlateDecode' && bpc === 8) {
        let raw = decodePDFRawStream(obj).decode();
        const pp = predictorParams(doc, d);
        if (pp.predictor >= 10) {
          const un = unpredictPng(raw, comps, w * comps, h);
          if (!un) continue;
          raw = un;
        } else if (pp.predictor !== 1) continue;
        if (raw.length < w * h * comps) continue;
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let p = 0, s = 0; p < w * h; p++) {
          const o4 = p * 4;
          if (comps === 1) {
            rgba[o4] = rgba[o4 + 1] = rgba[o4 + 2] = raw[s++];
          } else {
            rgba[o4] = raw[s++];
            rgba[o4 + 1] = raw[s++];
            rgba[o4 + 2] = raw[s++];
          }
          rgba[o4 + 3] = 255;
        }
        result = await encodeJpeg(new ImageData(rgba, w, h), w, h, o);
      }
      if (!result || result.bytes.length >= obj.contents.length) continue;

      const nd = d.clone(ctx);
      nd.delete(N('DecodeParms'));
      nd.delete(N('Decode'));
      nd.set(N('Filter'), N('DCTDecode'));
      nd.set(N('ColorSpace'), N('DeviceRGB'));
      nd.set(N('BitsPerComponent'), PDFNumber.of(8));
      nd.set(N('Width'), PDFNumber.of(result.w));
      nd.set(N('Height'), PDFNumber.of(result.h));
      nd.set(N('Length'), PDFNumber.of(result.bytes.length));
      saved += obj.contents.length - result.bytes.length;
      ctx.assign(ref, PDFRawStream.of(nd, result.bytes));
      replaced++;
    } catch {
      // imagem em formato não suportado: mantém a original
    }
  }
  onProgress?.(candidates.length, candidates.length);
  return { replaced, saved };
}
