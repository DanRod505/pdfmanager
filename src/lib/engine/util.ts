import { PDFDocument, PDFName, PDFArray, PDFContentStream, PDFOperator, PDFOperatorNames as Ops, PDFPage } from 'pdf-lib';
import { parseRanges } from './ranges';

export { parseRanges };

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
