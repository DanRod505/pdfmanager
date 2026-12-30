// Limpeza estrutural do PDF: remove o que ocupa espaço e não aparece na página.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRef, PDFStream, PDFRawStream, PDFObject, PDFPageLeaf } from 'pdf-lib';
import { zlibSync } from 'fflate';
import { decodeFilters } from './filters';

const N = (s: string) => PDFName.of(s);

const dictOf = (o: unknown): PDFDict | undefined => (o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : undefined);

/** Percorre os objetos diretos contidos em `o` e chama `fn` para cada referência. */
function eachRef(o: PDFObject | undefined, fn: (r: PDFRef) => void) {
  const stack: (PDFObject | undefined)[] = [o];
  while (stack.length) {
    const x = stack.pop();
    if (x instanceof PDFRef) fn(x);
    else if (x instanceof PDFArray) stack.push(...x.asArray());
    else {
      const d = dictOf(x);
      if (d) stack.push(...d.values());
    }
  }
}

/**
 * Remove páginas que não fazem parte do documento e tudo o que só elas usam.
 *
 * Campos de assinatura e links guardam um ponteiro para "sua" página. Quando o
 * PDF é montado a partir de outro, esse ponteiro pode arrastar junto uma cópia
 * invisível do documento original inteiro.
 */
export async function sweep(doc: PDFDocument) {
  await doc.flush();
  const ctx = doc.context;
  const live = new Set(doc.getPages().map((p) => p.ref.toString()));
  if (!live.size) return;
  const dead = new Set<string>();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || live.has(ref.toString())) continue;
    const t = obj.get(N('Type'));
    if (obj instanceof PDFPageLeaf || (t instanceof PDFName && t.decodeText() === 'Page')) dead.add(ref.toString());
  }

  const seen = new Set<string>();
  const queue: PDFRef[] = [];
  const visit = (r: PDFRef) => {
    const k = r.toString();
    if (seen.has(k) || dead.has(k)) return;
    seen.add(k);
    queue.push(r);
  };
  const { Root, Info, Encrypt, ID } = ctx.trailerInfo;
  for (const o of [Root, Info, Encrypt, ID]) eachRef(o, visit);
  while (queue.length) {
    const obj = ctx.lookup(queue.pop()!);
    if (dead.size) {
      const d = dictOf(obj);
      const p = d?.get(N('P'));
      if (p instanceof PDFRef && dead.has(p.toString())) d!.delete(N('P'));
    }
    eachRef(obj, visit);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
}

/** Une fluxos idênticos (mesma imagem, fonte ou desenho gravado várias vezes). */
export function dedupeStreams(doc: PDFDocument) {
  const ctx = doc.context;
  // repete porque unir as máscaras/recursos pode tornar iguais os objetos que os usam
  for (let round = 0; round < 3; round++) {
    const groups = new Map<string, [PDFRef, PDFRawStream][]>();
    const alias = new Map<string, PDFRef>();
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || obj.contents.length < 64) continue;
      const key = `${obj.contents.length}:${hash(obj.contents)}`;
      const same = groups.get(key);
      if (!same) { groups.set(key, [[ref, obj]]); continue; }
      const desc = describe(obj.dict);
      const twin = same.find(([, o]) => describe(o.dict) === desc && equal(o.contents, obj.contents));
      if (twin) alias.set(ref.toString(), twin[0]);
      else same.push([ref, obj]);
    }
    if (!alias.size) return;
    const fix = (o: PDFObject): PDFRef | undefined => (o instanceof PDFRef ? alias.get(o.toString()) : undefined);
    for (const [, obj] of ctx.enumerateIndirectObjects()) {
      const stack: PDFObject[] = [obj];
      while (stack.length) {
        const x = stack.pop()!;
        if (x instanceof PDFArray) {
          for (let i = 0; i < x.size(); i++) {
            const v = x.get(i);
            const r = fix(v);
            if (r) x.set(i, r);
            else stack.push(v);
          }
          continue;
        }
        const d = dictOf(x);
        if (d)
          for (const [k, v] of d.entries()) {
            const r = fix(v);
            if (r) d.set(k, r);
            else stack.push(v);
          }
      }
    }
    for (const k of alias.keys()) {
      const [num, gen] = k.split(' ');
      ctx.delete(PDFRef.of(+num, +gen));
    }
  }
}

const describe = (d: PDFDict) =>
  d.entries().filter(([k]) => k.decodeText() !== 'Length').map(([k, v]) => `${k} ${v}`).sort().join('\n');

function hash(b: Uint8Array) {
  let h = 2166136261;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619);
  return h >>> 0;
}

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Desenhos vazios: ao recompactar, o qpdf os grava com zero byte e ainda
 * marcados como Flate, o que é inválido. Uma quebra de linha não desenha nada.
 */
export function fillEmptyStreams(doc: PDFDocument) {
  const ctx = doc.context;
  const contents = new Set<string>();
  for (const pg of doc.getPages()) eachRef(pg.node.get(N('Contents')), (r) => contents.add(r.toString()));
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.contents.length > 32) continue;
    if (!contents.has(ref.toString()) && String(ctx.lookup(obj.dict.get(N('Subtype')))) !== '/Form') continue;
    try {
      const { data, rest } = decodeFilters(doc, obj.dict, obj.contents);
      if (data.length || rest.length) continue;
    } catch {
      if (obj.contents.length) continue;
    }
    for (const k of ['Filter', 'DecodeParms']) obj.dict.delete(N(k));
    ctx.assign(ref, PDFRawStream.of(obj.dict, Uint8Array.of(10)));
  }
}

// Tabelas TrueType usadas para desenhar o texto. As demais (kerning, substituições,
// assinatura da fonte, bitmaps…) servem a editores e são ignoradas dentro de um PDF.
const FONT_TABLES = new Set(['cmap', 'cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep', 'OS/2', 'post']);

function slimTrueType(src: Uint8Array): Uint8Array | null {
  const v = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const tag0 = v.getUint32(0);
  if (tag0 !== 0x00010000 && tag0 !== 0x74727565) return null;
  const n = v.getUint16(4);
  const keep: { rec: number; off: number; len: number }[] = [];
  for (let i = 0; i < n; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(src[rec], src[rec + 1], src[rec + 2], src[rec + 3]);
    const off = v.getUint32(rec + 8);
    const len = v.getUint32(rec + 12);
    if (off + len > src.length) return null;
    if (FONT_TABLES.has(tag)) keep.push({ rec, off, len });
  }
  if (keep.length === n || !keep.length) return null;
  const m = keep.length;
  const out = new Uint8Array(12 + m * 16 + keep.reduce((s, t) => s + ((t.len + 3) & ~3), 0));
  const o = new DataView(out.buffer);
  const pow = Math.floor(Math.log2(m));
  o.setUint32(0, tag0);
  o.setUint16(4, m);
  o.setUint16(6, 16 << pow);
  o.setUint16(8, pow);
  o.setUint16(10, m * 16 - (16 << pow));
  let pos = 12 + m * 16;
  keep.forEach((t, i) => {
    out.set(src.subarray(t.rec, t.rec + 8), 12 + i * 16);
    o.setUint32(12 + i * 16 + 8, pos);
    o.setUint32(12 + i * 16 + 12, t.len);
    out.set(src.subarray(t.off, t.off + t.len), pos);
    pos += (t.len + 3) & ~3;
  });
  return out;
}

/** Enxuga as fontes TrueType incorporadas, sem alterar o desenho das letras. */
export function slimFonts(doc: PDFDocument) {
  const ctx = doc.context;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const ref = obj.get(N('FontFile2'));
    const st = ctx.lookup(ref);
    if (!(ref instanceof PDFRef) || !(st instanceof PDFRawStream)) continue;
    try {
      const { data, rest } = decodeFilters(doc, st.dict, st.contents);
      const slim = rest.length ? null : slimTrueType(data);
      if (!slim) continue;
      const packed = zlibSync(slim, { level: 6 });
      if (packed.length >= st.contents.length) continue;
      const nd = ctx.obj({ Filter: 'FlateDecode', Length1: PDFNumber.of(slim.length) }) as PDFDict;
      ctx.assign(ref, PDFRawStream.of(nd, packed));
    } catch {
      // fonte fora do padrão: mantém como está
    }
  }
}
