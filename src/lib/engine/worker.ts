/// <reference lib="webworker" />
// Web Worker: executa as operações pesadas fora da thread da interface.
import * as ops from './ops';

type Req = { id: number; op: string; args: any[] };

const handlers: Record<string, (progress: ops.Progress, ...args: any[]) => Promise<any>> = {
  inspect: (_p, b) => ops.inspect(b),
  checkPassword: (_p, b, pw) => ops.checkPassword(b, pw),
  decrypt: (_p, b, pw) => ops.decryptIfNeeded(b, pw),
  merge: (p, files) => ops.merge(files, p),
  split: (p, b, o, pw) => ops.split(b, o, p, pw),
  selectPages: (_p, b, o, pw) => ops.selectPages(b, o, pw),
  compose: (_p, files, order) => ops.compose(files, order),
  rotate: (_p, b, o, pw) => ops.rotate(b, o, pw),
  watermark: (_p, b, o, pw) => ops.watermark(b, o, pw),
  pageNumbers: (_p, b, o, pw) => ops.pageNumbers(b, o, pw),
  metadata: (_p, b, o, pw) => ops.metadata(b, o, pw),
  flatten: (_p, b, o, pw) => ops.flatten(b, o, pw),
  protect: (_p, b, o, pw) => ops.protect(b, o, pw),
  unlock: (_p, b, pw) => ops.unlock(b, pw),
  repair: (_p, b) => ops.repair(b),
  compress: (p, b, o, pw) => ops.compress(b, o, p, pw),
  imagesToPdf: (p, imgs, o) => ops.imagesToPdf(imgs, o, p),
  applyOcrLayer: (_p, b, pages, pw) => ops.applyOcrLayer(b, pages, pw),
  buildRasterPdf: (_p, pages, meta) => ops.buildRasterPdf(pages, meta),
};

function collectTransfers(v: any, out: Transferable[] = [], seen = new Set<any>()): Transferable[] {
  if (!v || typeof v !== 'object' || seen.has(v)) return out;
  seen.add(v);
  if (v instanceof Uint8Array) {
    if (!seen.has(v.buffer)) {
      seen.add(v.buffer);
      out.push(v.buffer);
    }
    return out;
  }
  if (Array.isArray(v)) v.forEach((x) => collectTransfers(x, out, seen));
  else for (const k in v) collectTransfers(v[k], out, seen);
  return out;
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, op, args } = e.data;
  const progress: ops.Progress = (value, label) => self.postMessage({ id, type: 'progress', value, label });
  try {
    const fn = handlers[op];
    if (!fn) throw new Error(`Operação desconhecida: ${op}`);
    const result = await fn(progress, ...args);
    // garante buffers próprios (sem compartilhar com subarrays) antes de transferir
    const r = result instanceof Uint8Array && result.byteOffset !== 0 ? result.slice() : result;
    self.postMessage({ id, type: 'done', result: r }, collectTransfers(r));
  } catch (err: any) {
    self.postMessage({ id, type: 'error', error: String(err?.message || err), kind: err?.kind });
  }
};
