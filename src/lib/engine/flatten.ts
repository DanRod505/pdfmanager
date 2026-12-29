// "Achatamento" de anotações: desenha a aparência visual de cada anotação
// (assinaturas digitais, campos de formulário, carimbos, desenhos…) diretamente
// no conteúdo da página e remove a anotação. Resultado: a assinatura passa a
// ser parte da página e aparece em QUALQUER leitor, sem precisar de OCR.
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFNumber,
  PDFRef,
  PDFStream,
  PDFOperator,
  PDFOperatorNames as Ops,
} from 'pdf-lib';
import { appendToPage } from './util';

export interface FlattenOptions {
  /** 'all' = todas as anotações visíveis; 'signatures' = só assinaturas; 'forms' = assinaturas + formulários */
  scope: 'all' | 'signatures' | 'forms';
  keepLinks: boolean;
}

export interface FlattenResult {
  flattened: number;
  signatures: number;
}

const N = (s: string) => PDFName.of(s);

function num(v: unknown, fallback = 0): number {
  return v instanceof PDFNumber ? v.asNumber() : fallback;
}

function numbersOf(doc: PDFDocument, arr: unknown): number[] | null {
  const a = doc.context.lookup(arr as any);
  if (!(a instanceof PDFArray)) return null;
  return a.asArray().map((x) => num(doc.context.lookup(x)));
}

/** Retorna o tipo de campo (FT) seguindo a cadeia de /Parent. */
function fieldType(doc: PDFDocument, annot: PDFDict): string | undefined {
  let node: PDFDict | undefined = annot;
  for (let i = 0; node && i < 32; i++) {
    const ft = node.get(N('FT'));
    if (ft instanceof PDFName) return ft.decodeText();
    const parent: any = node.get(N('Parent'));
    const p: any = parent ? doc.context.lookup(parent) : undefined;
    node = p instanceof PDFDict ? p : undefined;
  }
  return undefined;
}

/** Obtém a referência do fluxo de aparência "normal" da anotação. */
function normalAppearance(doc: PDFDocument, annot: PDFDict): PDFRef | PDFStream | undefined {
  const ap = doc.context.lookup(annot.get(N('AP')));
  if (!(ap instanceof PDFDict)) return undefined;
  const nRaw = ap.get(N('N'));
  if (!nRaw) return undefined;
  const nObj = doc.context.lookup(nRaw);
  if (nObj instanceof PDFStream) return nRaw instanceof PDFRef ? nRaw : nObj;
  if (nObj instanceof PDFDict) {
    // aparência com estados (checkbox/radio): usa o estado atual /AS
    const as = annot.get(N('AS'));
    if (as instanceof PDFName) {
      const st = nObj.get(as);
      const stObj = st ? doc.context.lookup(st) : undefined;
      if (stObj instanceof PDFStream) return st instanceof PDFRef ? st : stObj;
    }
  }
  return undefined;
}

function multiply(m: number[], n: number[]): number[] {
  // matrizes PDF [a b c d e f]; resultado = m × n
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function transformBox(m: number[], b: number[]) {
  const pts = [
    [b[0], b[1]],
    [b[2], b[1]],
    [b[0], b[3]],
    [b[2], b[3]],
  ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function flattenAnnotations(doc: PDFDocument, opts: FlattenOptions): FlattenResult {
  const ctx = doc.context;
  let flattened = 0;
  let signatures = 0;
  let removedWidgets = false;

  for (const page of doc.getPages()) {
    const annotsRaw = page.node.get(N('Annots'));
    const annots = annotsRaw ? ctx.lookup(annotsRaw) : undefined;
    if (!(annots instanceof PDFArray)) continue;

    const keep: (PDFRef | PDFDict)[] = [];
    const ops: PDFOperator[] = [];

    for (const entry of annots.asArray()) {
      const annot = ctx.lookup(entry);
      if (!(annot instanceof PDFDict)) continue;
      const subtype = (annot.get(N('Subtype')) as PDFName | undefined)?.decodeText() ?? '';
      const ft = subtype === 'Widget' ? fieldType(doc, annot) : undefined;
      const isSig = ft === 'Sig';

      const inScope =
        opts.scope === 'all' ||
        (opts.scope === 'signatures' && isSig) ||
        (opts.scope === 'forms' && subtype === 'Widget');

      if (subtype === 'Link' && opts.keepLinks) {
        keep.push(entry as PDFRef);
        continue;
      }
      if (!inScope || subtype === 'Popup') {
        // popups pertencem a anotações; se a mãe foi achatada, descartamos
        if (subtype === 'Popup' && opts.scope === 'all') continue;
        keep.push(entry as PDFRef);
        continue;
      }

      const flags = num(ctx.lookup(annot.get(N('F'))));
      const hidden = (flags & 2) !== 0 || (flags & 32) !== 0; // Hidden | NoView
      const apRef = hidden ? undefined : normalAppearance(doc, annot);
      const rect = numbersOf(doc, annot.get(N('Rect')));

      if (apRef && rect) {
        const apStream = (apRef instanceof PDFRef ? ctx.lookup(apRef) : apRef) as PDFStream;
        const dict = apStream.dict;
        const bbox = numbersOf(doc, dict.get(N('BBox'))) ?? [0, 0, rect[2] - rect[0], rect[3] - rect[1]];
        const matrix = numbersOf(doc, dict.get(N('Matrix'))) ?? [1, 0, 0, 1, 0, 0];
        if (!dict.get(N('Type'))) dict.set(N('Type'), N('XObject'));
        if (!dict.get(N('Subtype'))) dict.set(N('Subtype'), N('Form'));
        if (!dict.get(N('BBox'))) dict.set(N('BBox'), ctx.obj(bbox));

        const [x0, y0, x1, y1] = [
          Math.min(rect[0], rect[2]),
          Math.min(rect[1], rect[3]),
          Math.max(rect[0], rect[2]),
          Math.max(rect[1], rect[3]),
        ];
        const tb = transformBox(matrix, bbox);
        const bw = tb[2] - tb[0];
        const bh = tb[3] - tb[1];
        if (bw > 0 && bh > 0 && x1 > x0 && y1 > y0) {
          // Algoritmo da especificação PDF (12.5.5): mapeia a BBox transformada no Rect
          const sx = (x1 - x0) / bw;
          const sy = (y1 - y0) / bh;
          const a = [sx, 0, 0, sy, x0 - tb[0] * sx, y0 - tb[1] * sy];
          // Matrix já é aplicada pelo próprio XObject; aplicamos apenas A.
          const ref = apRef instanceof PDFRef ? apRef : ctx.register(apStream);
          const name = page.node.newXObject('FlatAP', ref);
          ops.push(
            PDFOperator.of(Ops.PushGraphicsState),
            PDFOperator.of(Ops.ConcatTransformationMatrix, a.map((v) => PDFNumber.of(round(v)))),
            PDFOperator.of(Ops.DrawObject, [name]),
            PDFOperator.of(Ops.PopGraphicsState),
          );
          flattened++;
          if (isSig) signatures++;
        }
      }
      if (subtype === 'Widget') removedWidgets = true;
      // anotação removida (achatada ou invisível)
    }

    if (ops.length) appendToPage(doc, page, ops);
    if (keep.length) page.node.set(N('Annots'), ctx.obj(keep));
    else page.node.delete(N('Annots'));
  }

  if (removedWidgets) cleanupAcroForm(doc, opts);
  return { flattened, signatures };
}

function round(v: number) {
  return Math.round(v * 10000) / 10000;
}

/**
 * Fixa as assinaturas na página e descarta os dados do certificado (que podem
 * passar de alguns MB). Usado quando o arquivo vai ser regravado de qualquer
 * forma, o que já invalida a assinatura digital.
 */
export function bakeSignatures(doc: PDFDocument): number {
  const { signatures } = flattenAnnotations(doc, { scope: 'signatures', keepLinks: true });
  // inclui campos de assinatura que não estão em nenhuma página
  cleanupAcroForm(doc, { scope: 'signatures', keepLinks: true });
  doc.catalog.delete(N('DSS'));
  doc.catalog.delete(N('Perms'));
  return signatures;
}

/** Remove do formulário os campos cujos widgets foram achatados. */
function cleanupAcroForm(doc: PDFDocument, opts: FlattenOptions) {
  const ctx = doc.context;
  const acroRaw = doc.catalog.get(N('AcroForm'));
  const acro = acroRaw ? ctx.lookup(acroRaw) : undefined;
  if (!(acro instanceof PDFDict)) return;
  if (opts.scope !== 'signatures') {
    doc.catalog.delete(N('AcroForm'));
    return;
  }
  const fields = ctx.lookup(acro.get(N('Fields')));
  if (fields instanceof PDFArray) {
    const remaining = fields.asArray().filter((f) => {
      const d = ctx.lookup(f);
      return !(d instanceof PDFDict && fieldType(doc, d) === 'Sig');
    });
    acro.set(N('Fields'), ctx.obj(remaining));
    if (!remaining.length) doc.catalog.delete(N('AcroForm'));
  }
  acro.delete(N('SigFlags'));
}

/** Conta assinaturas digitais e anotações (para exibir informações ao usuário). */
export function countSignatures(doc: PDFDocument): number {
  let count = 0;
  const ctx = doc.context;
  for (const page of doc.getPages()) {
    const annots = ctx.lookup(page.node.get(N('Annots')));
    if (!(annots instanceof PDFArray)) continue;
    for (const e of annots.asArray()) {
      const a = ctx.lookup(e);
      if (a instanceof PDFDict && fieldType(doc, a) === 'Sig') count++;
    }
  }
  return count;
}

