import { PDFDocument, PDFName, PDFArray, PDFContentStream, PDFOperator, PDFOperatorNames as Ops, PDFPage } from 'pdf-lib';

/**
 * Converte uma expressão de páginas ("1-3, 5, 8-", "fim", "par", "impar")
 * em grupos de índices (base 0). Cada item separado por vírgula vira um grupo.
 */
export function parseRanges(expr: string, total: number): number[][] {
  const groups: number[][] = [];
  const clean = (expr || '').toLowerCase().replace(/\s+/g, '');
  if (!clean) return groups;
  for (const part of clean.split(/[,;]+/)) {
    if (!part) continue;
    if (part === 'par' || part === 'pares') {
      groups.push(range(2, total, 2));
      continue;
    }
    if (part === 'impar' || part === 'ímpar' || part === 'impares' || part === 'ímpares') {
      groups.push(range(1, total, 2));
      continue;
    }
    const m = part.match(/^(\d+|fim|ultima|última|z)?(?:(-)(\d+|fim|ultima|última|z)?)?$/);
    if (!m) throw new Error(`Intervalo inválido: "${part}"`);
    const toNum = (s: string | undefined, def: number) =>
      s === undefined ? def : /^\d+$/.test(s) ? parseInt(s, 10) : total;
    let a = toNum(m[1], 1);
    let b = m[2] ? toNum(m[3], total) : a;
    if (a > b) [a, b] = [b, a];
    a = Math.max(1, a);
    b = Math.min(total, b);
    if (a > total) continue;
    groups.push(range(a, b, 1));
  }
  return groups.map((g) => g.map((p) => p - 1)).filter((g) => g.length);
}

function range(a: number, b: number, step: number) {
  const out: number[] = [];
  for (let i = a; i <= b; i += step) out.push(i);
  return out;
}

export function pageSelection(expr: string | undefined, mode: string | undefined, total: number): Set<number> {
  const all = Array.from({ length: total }, (_, i) => i);
  if (mode === 'odd') return new Set(all.filter((i) => i % 2 === 0));
  if (mode === 'even') return new Set(all.filter((i) => i % 2 === 1));
  if (mode === 'custom') return new Set(parseRanges(expr || '', total).flat());
  return new Set(all);
}

/** Acrescenta operadores ao final da página isolando o conteúdo original em q … Q. */
export function appendToPage(doc: PDFDocument, page: PDFPage, ops: PDFOperator[]) {
  const ctx = doc.context;
  const N = (s: string) => PDFName.of(s);
  const pre = ctx.register(PDFContentStream.of(ctx.obj({}), [PDFOperator.of(Ops.PushGraphicsState)]));
  const post = ctx.register(PDFContentStream.of(ctx.obj({}), [PDFOperator.of(Ops.PopGraphicsState), ...ops]));
  const contents = page.node.get(N('Contents'));
  const arr = ctx.obj([]) as PDFArray;
  arr.push(pre);
  if (contents) {
    const c = ctx.lookup(contents);
    if (c instanceof PDFArray) for (const x of c.asArray()) arr.push(x);
    else arr.push(contents);
  }
  arr.push(post);
  page.node.set(N('Contents'), arr);
}

/** Geometria visual da página (considera /Rotate e CropBox). */
export function pageGeometry(page: PDFPage) {
  const box = page.getCropBox();
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const swap = rot === 90 || rot === 270;
  return {
    box,
    rot,
    width: swap ? box.height : box.width,
    height: swap ? box.width : box.height,
    /** converte um ponto visual (origem no canto inferior esquerdo da página exibida) para o espaço do PDF */
    toUser(vx: number, vy: number) {
      const { x, y, width: w, height: h } = box;
      switch (rot) {
        case 90:
          return { x: x + w - vy, y: y + vx };
        case 180:
          return { x: x + w - vx, y: y + h - vy };
        case 270:
          return { x: x + vy, y: y + h - vx };
        default:
          return { x: x + vx, y: y + vy };
      }
    },
  };
}

export function hexColor(hex: string) {
  const h = (hex || '#000000').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16) || 0;
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

/** Remove caracteres que a fonte padrão (WinAnsi) não consegue codificar. */
export function makeSanitizer(charset: number[]) {
  const ok = new Set(charset);
  return (text: string) => {
    let out = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (ok.has(cp)) {
        out += ch;
        continue;
      }
      const base = ch.normalize('NFD')[0];
      if (base && ok.has(base.codePointAt(0)!)) out += base;
      else if (/\s/.test(ch)) out += ' ';
    }
    return out;
  };
}
