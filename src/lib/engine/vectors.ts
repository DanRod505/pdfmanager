// Compactação de desenhos vetoriais (roda em um Web Worker).
//
// Muitos programas gravam texto como curvas, com 6 casas decimais e em
// coordenadas absolutas: cada letra "a" da página vira bytes diferentes. Aqui:
//  1. as coordenadas são arredondadas a uma fração de ponto invisível a olho nu;
//  2. cada letra passa a ser descrita a partir da própria origem, então letras
//     iguais viram sequências idênticas, que a compactação elimina.
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { zlibSync } from 'fflate';
import { decodeFilters } from './filters';
import { parseNumber, isDelimiter as D, isSpace as W, type ContentInfo } from './contentscan';

const N = (s: string) => PDFName.of(s);

/** Sinaliza conteúdo fora do esperado: o fluxo original é mantido. */
class Unsupported extends Error {}

const POW = [1, 10, 100, 1e3, 1e4, 1e5, 1e6];

function fmt(v: number, digits: number): string {
  const r = Math.round(v * POW[digits]) / POW[digits];
  if (r === 0) return '0';
  if (Math.abs(r) < 1) {
    const s = r < 1e-5 && r > -1e-5 ? r.toFixed(6) : String(r); // evita notação 1e-6
    return r < 0 ? `-${s.slice(2)}` : s.slice(1);
  }
  return String(r);
}

/** Maior ampliação aplicada pela matriz (maior valor singular). */
export function gain(a: number, b: number, c: number, d: number) {
  const p = a * a + b * b + c * c + d * d;
  const q = a * d - b * c;
  return Math.sqrt((p + Math.sqrt(Math.max(0, p * p - 4 * q * q))) / 2);
}

interface Sub { ops: string[]; pts: number[][]; box: [number, number, number, number] }

const PATH: Record<string, number> = { m: 2, l: 2, c: 6, v: 4, y: 4, h: 0, re: 4 };
const FILL = new Set(['f', 'F', 'f*']);
const PAINT = new Set(['f', 'F', 'f*', 'S', 's', 'B', 'B*', 'b', 'b*', 'n']);

/**
 * Reescreve um fluxo de conteúdo. `scale` é a maior ampliação com que ele é
 * exibido e `tol` o erro máximo aceito, em pontos (1/72 de polegada).
 */
export function rewriteContent(src: Uint8Array, scale: number, tol: number): Uint8Array {
  const out: string[] = [];
  let args: (number | string)[] = [];
  let m = [1, 0, 0, 1];
  const stack: number[][] = [];
  let digits = 0;
  const setDigits = () => {
    const s = scale * gain(m[0], m[1], m[2], m[3]);
    digits = s > 0 ? Math.min(5, Math.max(0, Math.ceil(Math.log10((0.5 * s) / tol)))) : 5;
  };
  setDigits();

  // caminho em construção
  let subs: Sub[] = [];
  let clip = '';

  const need = (n: number): number[] => {
    if (args.length !== n) throw new Unsupported();
    for (const a of args) if (typeof a !== 'number') throw new Unsupported();
    return args as number[];
  };

  const addPath = (op: string) => {
    const a = need(PATH[op]);
    if (op === 'm' || op === 're' || !subs.length) {
      if (op !== 'm' && op !== 're') throw new Unsupported();
      subs.push({ ops: [], pts: [], box: [Infinity, Infinity, -Infinity, -Infinity] });
    }
    const s = subs[subs.length - 1];
    // depois de "h" ou "re" o desenho continua num novo subcaminho implícito: raro, não mexe
    if (s.ops.length && (s.ops.at(-1) === 'h' || s.ops[0] === 're')) throw new Unsupported();
    s.ops.push(op);
    s.pts.push(a.slice());
    const b = s.box;
    const grow = (x: number, y: number) => {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    };
    if (op === 're') { grow(a[0], a[1]); grow(a[0] + a[2], a[1] + a[3]); }
    else for (let i = 0; i < a.length; i += 2) grow(a[i], a[i + 1]);
  };

  const emitSub = (s: Sub, ox: number, oy: number, fill: boolean) => {
    const R = (v: number) => Math.round(v * POW[digits]) / POW[digits];
    const F = (...v: number[]) => v.map((x) => fmt(x, digits)).join(' ');
    let cx = 0, cy = 0;
    const startLen = out.length;
    for (let i = 0; i < s.ops.length; i++) {
      const op = s.ops[i];
      // preencher já fecha o caminho; em caixas e barras o "h" fica, pois leitores o usam para alinhar aos pixels
      if (op === 'h') { if (!fill || s.ops.length <= 6) out.push('h'); continue; }
      const p = s.pts[i];
      if (op === 're') {
        // arredonda os cantos, não a largura, para retângulos vizinhos continuarem encostados
        const x0 = R(p[0] - ox), y0 = R(p[1] - oy);
        let w = R(p[0] + p[2] - ox) - x0, h = R(p[1] + p[3] - oy) - y0;
        if ((!w && p[2]) || (!h && p[3])) { w = p[2]; h = p[3]; out.push(`${F(x0, y0)} ${fmt(w, 5)} ${fmt(h, 5)} re`); }
        else out.push(`${F(x0, y0, w, h)} re`);
        continue;
      }
      const q = p.map((v, k) => R(v - (k % 2 ? oy : ox)));
      const ex = q[q.length - 2], ey = q[q.length - 1];
      if (op === 'm') out.push(`${F(ex, ey)} m`);
      else if (op === 'l') { if (!fill || ex !== cx || ey !== cy) out.push(`${F(ex, ey)} l`); }
      else if (op === 'c') {
        if (q[0] === cx && q[1] === cy) out.push(`${F(q[2], q[3], ex, ey)} v`);
        else if (q[2] === ex && q[3] === ey) out.push(`${F(q[0], q[1], ex, ey)} y`);
        else out.push(`${F(...q)} c`);
      } else out.push(`${F(...q)} ${op}`);
      cx = ex; cy = ey;
    }
    // um traço muito fino pode colapsar no arredondamento: preserva o original
    const b = s.box;
    const unit = 1 / POW[digits];
    if (fill && s.ops[0] !== 're' && (b[2] - b[0] < 2 * unit || b[3] - b[1] < 2 * unit) && digits < 5) {
      out.length = startLen;
      s.ops.forEach((op, i) => out.push(op === 'h' ? 'h' : `${s.pts[i].map((v, k) => fmt(v - (k % 2 ? oy : ox), 5)).join(' ')} ${op}`));
    }
  };

  /** Agrupa subcaminhos cujas áreas se tocam (ex.: o contorno e o miolo de um "o"). */
  const groupSubs = (): Sub[][] => {
    const n = subs.length;
    if (n < 2 || n > 4000) return [subs];
    const eps = tol * 2 / Math.max(1e-9, scale * gain(m[0], m[1], m[2], m[3]));
    const root = subs.map((_, i) => i);
    const find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
    const order = subs.map((_, i) => i).sort((a, b) => subs[a].box[0] - subs[b].box[0]);
    for (let i = 0; i < n; i++) {
      const a = subs[order[i]].box;
      for (let j = i + 1; j < n; j++) {
        const b = subs[order[j]].box;
        if (b[0] > a[2] + eps) break;
        if (b[1] <= a[3] + eps && b[3] >= a[1] - eps) root[find(order[j])] = find(order[i]);
      }
    }
    const g = new Map<number, Sub[]>();
    subs.forEach((s, i) => { const r = find(i); g.get(r)?.push(s) ?? g.set(r, [s]); });
    return [...g.values()];
  };

  const paint = (op: string) => {
    const fill = FILL.has(op) && !clip;
    if (fill) {
      // Leitores alinham aos pixels os caminhos feitos só de caixas, o que muda sua
      // espessura. Por isso hastes (como a do "i") que vieram junto com curvas
      // continuam junto com alguma curva, e caixas que vieram sozinhas seguem sozinhas.
      const boxy = (g: Sub[]) => g.every((x) => x.ops.length <= 6 && !x.ops.some((o) => o === 'c' || o === 'v' || o === 'y'));
      const complex: Sub[][] = [];
      const simple: Sub[] = [];
      for (const g of groupSubs()) boxy(g) ? simple.push(...g) : complex.push(g);
      if (complex.length) complex[0].push(...simple);
      else {
        for (const s of simple) emitSub(s, 0, 0, true);
        out.push(op === 'F' ? 'f' : op);
      }
      for (const g of complex) {
        const [px, py] = g[0].pts[0];
        out.push(`q 1 0 0 1 ${fmt(px, digits)} ${fmt(py, digits)} cm`);
        for (const s of g) emitSub(s, px, py, true);
        out.push(op === 'F' ? 'f' : op, 'Q');
      }
    } else {
      for (const s of subs) emitSub(s, 0, 0, false);
      if (clip) out.push(clip);
      out.push(op);
    }
    subs = [];
    clip = '';
  };

  const generic = (op: string, d: number) => {
    out.push(args.length ? `${join(args, d)} ${op}` : op);
  };

  const onOp = (op: string) => {
    if (op in PATH) return addPath(op);
    if (op === 'W' || op === 'W*') { if (!subs.length) throw new Unsupported(); clip = op; return; }
    if (PAINT.has(op)) {
      need(0);
      if (subs.length) paint(op);
      else out.push(op);
      return;
    }
    if (subs.length) throw new Unsupported(); // operador estranho no meio de um caminho
    switch (op) {
      case 'q': need(0); stack.push(m); out.push('q'); return;
      case 'Q': {
        need(0);
        const top = stack.pop();
        if (!top) throw new Unsupported();
        m = top; setDigits(); out.push('Q'); return;
      }
      case 'cm': {
        const a = need(6);
        out.push(`${a.slice(0, 4).map((v) => fmt(v, 6)).join(' ')} ${fmt(a[4], Math.min(6, digits + 1))} ${fmt(a[5], Math.min(6, digits + 1))} cm`);
        m = [a[0] * m[0] + a[1] * m[2], a[0] * m[1] + a[1] * m[3], a[2] * m[0] + a[3] * m[2], a[2] * m[1] + a[3] * m[3]];
        setDigits();
        return;
      }
      case 'Tm': {
        const a = need(6);
        out.push(`${a.slice(0, 4).map((v) => fmt(v, 6)).join(' ')} ${fmt(a[4], Math.min(6, digits + 1))} ${fmt(a[5], Math.min(6, digits + 1))} Tm`);
        return;
      }
      case 'rg': case 'RG': case 'g': case 'G': case 'k': case 'K': return generic(op, 4);
      case 'TJ': return generic(op, 2);
      default: return generic(op, 6);
    }
  };

  // ---------------------------------------------------------------- leitura
  const len = src.length;
  const text = (a: number, b: number) => {
    let s = '';
    for (let k = a; k < b; k += 8192) s += String.fromCharCode(...src.subarray(k, Math.min(b, k + 8192)));
    return s;
  };
  let i = 0;
  let depth = 0; // dentro de [ ] ou << >>
  while (i < len) {
    const c = src[i];
    if (W(c)) { i++; continue; }
    if (c === 37) { while (i < len && src[i] !== 10 && src[i] !== 13) i++; continue; }
    if (c === 40) {
      const s = i++;
      let lv = 1;
      while (i < len && lv) {
        const d = src[i];
        if (d === 92) { i += 2; continue; }
        if (d === 40) lv++;
        else if (d === 41) lv--;
        i++;
      }
      if (lv) throw new Unsupported();
      args.push(text(s, i));
      continue;
    }
    if (c === 60 || c === 62) {
      if (src[i + 1] === c) { args.push(c === 60 ? '<<' : '>>'); depth += c === 60 ? 1 : -1; i += 2; continue; }
      if (c === 62) throw new Unsupported();
      const s = i;
      while (i < len && src[i] !== 62) i++;
      args.push(text(s, ++i));
      continue;
    }
    if (c === 91) { args.push('['); depth++; i++; continue; }
    if (c === 93) { args.push(']'); depth--; i++; continue; }
    if (c === 47) {
      const s = i++;
      while (i < len && !W(src[i]) && !D(src[i])) i++;
      args.push(text(s, i));
      continue;
    }
    const s = i;
    while (i < len && !W(src[i]) && !D(src[i])) i++;
    if (i === s) throw new Unsupported();
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      const n = parseNumber(src, s, i);
      if (Number.isNaN(n)) throw new Unsupported();
      args.push(n);
      continue;
    }
    const tok = text(s, i);
    if (depth > 0 || tok === 'true' || tok === 'false' || tok === 'null') { args.push(tok); continue; }
    if (tok === 'BI') throw new Unsupported(); // imagem embutida
    onOp(tok);
    args = [];
  }
  if (args.length || subs.length || depth) throw new Unsupported();

  const joined = out.join('\n') + '\n';
  const bytes = new Uint8Array(joined.length);
  for (let k = 0; k < joined.length; k++) bytes[k] = joined.charCodeAt(k);
  return bytes;
}

/** Junta operandos com o mínimo de espaços. */
function join(args: (number | string)[], digits: number): string {
  let s = '';
  let prevTight = true;
  for (const a of args) {
    const t = typeof a === 'number' ? fmt(a, digits) : a;
    const c = t.charCodeAt(0);
    if (!prevTight && !D(c)) s += ' ';
    s += t;
    const e = t.charCodeAt(t.length - 1);
    // só depois de delimitador de fechamento/abertura é seguro colar o próximo
    prevTight = typeof a === 'string' && (e === 91 || e === 93 || e === 41 || e === 62 || e === 60);
  }
  return s;
}

/** Compacta o conteúdo vetorial de páginas e formulários. Devolve os bytes economizados. */
export function compactVectors(doc: PDFDocument, { scales }: ContentInfo, tol: number, onProgress?: (done: number, total: number) => void): number {
  const ctx = doc.context;
  // fluxos únicos de página também podem ser reescritos (escala 1)
  const pageUse = new Map<string, number>();
  for (const page of doc.getPages()) {
    const raw = page.node.get(N('Contents'));
    const c = ctx.lookup(raw);
    // em vetores de conteúdo, um operador pode começar num fluxo e terminar no outro
    const only = raw instanceof PDFRef && c instanceof PDFRawStream ? raw : c instanceof PDFArray && c.size() === 1 ? c.get(0) : null;
    if (only instanceof PDFRef) pageUse.set(only.toString(), 1);
  }
  let saved = 0;
  let i = 0;
  const jobs = [...ctx.enumerateIndirectObjects()].filter(
    ([ref, o]) => o instanceof PDFRawStream && o.contents.length > 1500 && (scales.has(ref.toString()) || pageUse.has(ref.toString())),
  ) as [PDFRef, PDFRawStream][];
  for (const [ref, obj] of jobs) {
    onProgress?.(i++, jobs.length);
    try {
      const { data, rest } = decodeFilters(doc, obj.dict, obj.contents);
      if (rest.length) continue;
      const scale = Math.max(scales.get(ref.toString()) ?? 0, pageUse.get(ref.toString()) ?? 0);
      const packed = zlibSync(rewriteContent(data, scale, tol), { level: 6 });
      if (packed.length >= obj.contents.length * 0.97) continue;
      const nd = PDFDict.fromMapWithContext(new Map(obj.dict.entries()), ctx);
      for (const k of ['DecodeParms', 'DP', 'F', 'Length', 'DL']) nd.delete(N(k));
      nd.set(N('Filter'), N('FlateDecode'));
      ctx.assign(ref, PDFRawStream.of(nd, packed));
      saved += obj.contents.length - packed.length;
    } catch {
      // conteúdo fora do padrão: mantém o original
    }
  }
  onProgress?.(jobs.length, jobs.length);
  return saved;
}
