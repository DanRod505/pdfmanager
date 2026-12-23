// Decodificação dos filtros "sem perda" de fluxos PDF (Flate, LZW, ASCII85…).
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { unzlibSync, inflateSync } from 'fflate';

const N = (s: string) => PDFName.of(s);
const ALIAS: Record<string, string> = {
  Fl: 'FlateDecode', LZW: 'LZWDecode', A85: 'ASCII85Decode', AHx: 'ASCIIHexDecode', RL: 'RunLengthDecode',
  DCT: 'DCTDecode', CCF: 'CCITTFaxDecode',
};
export const LOSSLESS = new Set(['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode']);

export function filterList(doc: PDFDocument, dict: PDFDict): { names: string[]; parms: (PDFDict | undefined)[] } {
  const f = doc.context.lookup(dict.get(N('Filter')));
  const p = doc.context.lookup(dict.get(N('DecodeParms')) ?? dict.get(N('DP')));
  const names: string[] = [];
  const parms: (PDFDict | undefined)[] = [];
  const arr = f instanceof PDFArray ? f.asArray() : f ? [f] : [];
  arr.forEach((x, i) => {
    const n = doc.context.lookup(x);
    const s = n instanceof PDFName ? n.decodeText() : '';
    names.push(ALIAS[s] ?? s);
    const pp = p instanceof PDFArray ? doc.context.lookup(p.get(i)) : i === 0 || arr.length === 1 ? p : undefined;
    parms.push(pp instanceof PDFDict ? pp : undefined);
  });
  return { names, parms };
}

function num(doc: PDFDocument, d: PDFDict | undefined, k: string, def: number) {
  const v = d ? doc.context.lookup(d.get(N(k))) : undefined;
  return v instanceof PDFNumber ? v.asNumber() : def;
}

/** Desfaz o preditor PNG (Predictor ≥ 10) ou TIFF (2). Devolve null se não suportado. */
export function unpredict(data: Uint8Array, predictor: number, colors: number, bpc: number, columns: number): Uint8Array | null {
  if (predictor <= 1) return data;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);
  if (predictor === 2) {
    if (bpc !== 8) return null;
    const out = data.slice();
    for (let r = 0; r + rowBytes <= out.length; r += rowBytes)
      for (let x = bpp; x < rowBytes; x++) out[r + x] = (out[r + x] + out[r + x - bpp]) & 255;
    return out;
  }
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rowBytes * rows);
  let src = 0;
  for (let y = 0; y < rows; y++) {
    const type = data[src++];
    const row = y * rowBytes;
    const prev = row - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src++];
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

/**
 * Aplica os filtros sem perda. Para quando encontra um filtro de imagem
 * (DCT, JPX, CCITT, JBIG2) e devolve qual foi em `rest`.
 */
export function decodeFilters(doc: PDFDocument, dict: PDFDict, contents: Uint8Array): { data: Uint8Array; rest: string[] } {
  const { names, parms } = filterList(doc, dict);
  let data = contents;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (!LOSSLESS.has(name)) return { data, rest: names.slice(i) };
    if (name === 'FlateDecode') {
      try {
        data = unzlibSync(data);
      } catch {
        try {
          data = inflateSync(data.subarray(2));
        } catch {
          data = decodeWithPdfLib(doc, name, data);
        }
      }
    } else data = decodeWithPdfLib(doc, name, data, parms[i]);
    if (name === 'FlateDecode' || name === 'LZWDecode') {
      const p = parms[i];
      const pred = num(doc, p, 'Predictor', 1);
      if (pred > 1) {
        const out = unpredict(data, pred, num(doc, p, 'Colors', 1), num(doc, p, 'BitsPerComponent', 8), num(doc, p, 'Columns', 1));
        if (!out) throw new Error('preditor não suportado');
        data = out;
      }
    }
  }
  return { data, rest: [] };
}

function decodeWithPdfLib(doc: PDFDocument, name: string, data: Uint8Array, parms?: PDFDict) {
  const d = doc.context.obj({ Filter: name }) as PDFDict;
  if (parms && name === 'LZWDecode') {
    const ec = parms.get(N('EarlyChange'));
    if (ec) d.set(N('DecodeParms'), doc.context.obj({ EarlyChange: ec }));
  }
  return decodePDFRawStream(PDFRawStream.of(d, data)).decode();
}
