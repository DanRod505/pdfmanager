// Varre os fluxos de conteúdo das páginas para descobrir em que tamanho cada
// imagem é exibida. Com isso dá para reduzir a resolução de forma inteligente
// (ex.: uma foto de 4000 px exibida em 8 cm não precisa de mais de ~500 px).
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFNumber } from 'pdf-lib';
import { decodeFilters } from './filters';

export type Usage = Map<string, { w: number; h: number }>;

const N = (s: string) => PDFName.of(s);

function mul(m: number[], n: number[]): number[] {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function inherited(doc: PDFDocument, node: PDFDict, key: string): unknown {
  let cur: PDFDict | undefined = node;
  for (let i = 0; cur && i < 64; i++) {
    const v = cur.get(N(key));
    if (v) return doc.context.lookup(v);
    const parent: unknown = doc.context.lookup(cur.get(N('Parent')));
    cur = parent instanceof PDFDict ? parent : undefined;
  }
  return undefined;
}

function streamBytes(doc: PDFDocument, s: unknown): Uint8Array | null {
  const st = doc.context.lookup(s as any);
  if (!(st instanceof PDFRawStream)) {
    if (st instanceof PDFStream) {
      try { return st.getContents(); } catch { return null; }
    }
    return null;
  }
  try {
    return decodeFilters(doc, st.dict, st.contents).data;
  } catch {
    return null;
  }
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
export const isSpace = (c: number) => WS.has(c);
export const isDelimiter = (c: number) => DELIM.has(c);

/** Tokenizador mínimo: só o necessário para acompanhar q/Q/cm/Do. */
function scan(
  data: Uint8Array,
  onOp: (op: string, nums: number[], name: string | null) => void,
) {
  const len = data.length;
  let i = 0;
  let nums: number[] = [];
  let name: string | null = null;
  while (i < len) {
    const c = data[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { // % comentário
      while (i < len && data[i] !== 10 && data[i] !== 13) i++;
      continue;
    }
    if (c === 40) { // (string)
      let depth = 1;
      i++;
      while (i < len && depth) {
        const d = data[i];
        if (d === 92) i += 2;
        else { if (d === 40) depth++; else if (d === 41) depth--; i++; }
      }
      continue;
    }
    if (c === 60) { // <hex> ou <<
      if (data[i + 1] === 60) { i += 2; continue; }
      while (i < len && data[i] !== 62) i++;
      i++;
      continue;
    }
    if (c === 62 || c === 91 || c === 93 || c === 123 || c === 125) { i++; continue; }
    if (c === 47) { // /Nome
      let j = i + 1;
      while (j < len && !WS.has(data[j]) && !DELIM.has(data[j])) j++;
      name = decodeName(data.subarray(i + 1, j));
      i = j;
      continue;
    }
    // número ou operador
    let j = i;
    while (j < len && !WS.has(data[j]) && !DELIM.has(data[j])) j++;
    if (j === i) { i++; continue; }
    if (c === 43 || c === 45 || c === 46 || (c >= 48 && c <= 57)) {
      const n = parseNumber(data, i, j);
      nums.push(Number.isNaN(n) ? 0 : n);
      if (nums.length > 16) nums.shift();
      i = j;
      continue;
    }
    const tok = String.fromCharCode(...data.subarray(i, Math.min(j, i + 32)));
    i = j;
    if (tok === 'BI') {
      // imagem embutida: pula até "ID", depois os bytes binários até "EI"
      while (i < len - 1 && !(data[i] === 73 && data[i + 1] === 68 && WS.has(data[i - 1]) && (WS.has(data[i + 2]) || i + 2 >= len))) i++;
      i += 3;
      while (i < len - 1 && !(data[i] === 69 && data[i + 1] === 73 && WS.has(data[i - 1]) && (i + 2 >= len || WS.has(data[i + 2])))) i++;
      i += 2;
    } else {
      onOp(tok, nums, name);
    }
    nums = [];
    name = null;
  }
}

function decodeName(b: Uint8Array) {
  let s = '';
  for (let k = 0; k < b.length; k++) {
    if (b[k] === 35 && k + 2 < b.length) {
      s += String.fromCharCode(parseInt(String.fromCharCode(b[k + 1], b[k + 2]), 16));
      k += 2;
    } else s += String.fromCharCode(b[k]);
  }
  return s;
}

export interface ContentInfo {
  /** tamanho máximo (em pontos) com que cada imagem aparece nas páginas */
  usage: Usage;
  /** maior ampliação com que cada formulário (desenho reutilizável) é exibido */
  scales: Map<string, number>;
}

/** Lê um número decimal PDF em data[a, b); NaN se não for um número simples. */
export function parseNumber(data: Uint8Array, a: number, b: number): number {
  let neg = false;
  if (data[a] === 45) { neg = true; a++; } else if (data[a] === 43) a++;
  let v = 0, div = 0, any = false;
  for (; a < b; a++) {
    const c = data[a];
    if (c >= 48 && c <= 57) {
      any = true;
      v = v * 10 + (c - 48);
      if (div) div *= 10;
    } else if (c === 46 && !div) div = 1;
    else return NaN;
  }
  if (!any || v > 9e15) return NaN;
  if (div > 1) v /= div;
  return neg ? -v : v;
}

export function scanContent(doc: PDFDocument): ContentInfo {
  const usage: Usage = new Map();
  const scales = new Map<string, number>();
  let budget = 4000; // limite de formulários visitados (proteção contra PDFs patológicos)

  const visit = (content: Uint8Array, resources: PDFDict | undefined, base: number[], depth: number) => {
    let ctm = base;
    const stack: number[][] = [];
    const xobjs = resources ? doc.context.lookup(resources.get(N('XObject'))) : undefined;
    scan(content, (op, nums, name) => {
      if (op === 'q') stack.push(ctm);
      else if (op === 'Q') ctm = stack.pop() ?? base;
      else if (op === 'cm' && nums.length >= 6) ctm = mul(nums.slice(-6), ctm);
      else if (op === 'Do' && name && xobjs instanceof PDFDict) {
        const ref = xobjs.get(N(name));
        const obj = doc.context.lookup(ref);
        if (!(obj instanceof PDFStream)) return;
        const st = obj.dict.get(N('Subtype'));
        const sub = st instanceof PDFName ? st.decodeText() : '';
        if (sub === 'Image' && ref instanceof PDFRef) {
          const w = Math.hypot(ctm[0], ctm[1]);
          const h = Math.hypot(ctm[2], ctm[3]);
          const key = ref.toString();
          const prev = usage.get(key);
          usage.set(key, { w: Math.max(w, prev?.w ?? 0), h: Math.max(h, prev?.h ?? 0) });
        } else if (sub === 'Form' && depth < 12 && budget-- > 0) {
          const mArr = doc.context.lookup(obj.dict.get(N('Matrix')));
          const m = mArr instanceof PDFArray ? mArr.asArray().map((x) => (doc.context.lookup(x) as PDFNumber)?.asNumber?.() ?? 0) : [1, 0, 0, 1, 0, 0];
          const res = doc.context.lookup(obj.dict.get(N('Resources')));
          const inner = mul(m, ctm);
          if (ref instanceof PDFRef) {
            const key = ref.toString();
            // cota superior da ampliação: basta para escolher a precisão com folga
            const g = Math.max(Math.hypot(inner[0], inner[1]), Math.hypot(inner[2], inner[3]));
            scales.set(key, Math.max(g, scales.get(key) ?? 0));
          }
          const bytes = streamBytes(doc, ref ?? obj);
          if (bytes) visit(bytes, res instanceof PDFDict ? res : resources, inner, depth + 1);
        }
      }
    });
  };

  for (const page of doc.getPages()) {
    try {
      const res = inherited(doc, page.node, 'Resources');
      const contents = doc.context.lookup(page.node.get(N('Contents')));
      const parts = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(N('Contents'))] : [];
      const chunks = parts.map((p) => streamBytes(doc, p)).filter(Boolean) as Uint8Array[];
      const total = chunks.reduce((s, c) => s + c.length + 1, 0);
      const all = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { all.set(c, o); o += c.length; all[o++] = 10; }
      visit(all, res instanceof PDFDict ? res : undefined, [1, 0, 0, 1, 0, 0], 0);
    } catch {
      // página com conteúdo ilegível: as imagens dela usam o limite padrão
    }
  }
  return { usage, scales };
}
