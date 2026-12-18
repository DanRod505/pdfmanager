// Pool de Web Workers: distribui as tarefas entre os núcleos do processador.
import PdfWorker from './worker?worker';

type Pending = {
  resolve: (v: any) => void;
  reject: (e: any) => void;
  onProgress?: (v: number, label?: string) => void;
};

interface Slot {
  worker: Worker;
  busy: number;
}

export class TaskError extends Error {
  constructor(message: string, public kind?: string) {
    super(message);
  }
}

const size = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, 6));
const slots: Slot[] = [];
const pending = new Map<number, Pending>();
const queue: { id: number; op: string; args: any[]; transfer: Transferable[] }[] = [];
let nextId = 1;

function spawn(): Slot {
  const worker = new PdfWorker();
  const slot: Slot = { worker, busy: 0 };
  worker.onmessage = (e) => {
    const { id, type } = e.data;
    const p = pending.get(id);
    if (!p) return;
    if (type === 'progress') return p.onProgress?.(e.data.value, e.data.label);
    pending.delete(id);
    slot.busy--;
    if (type === 'done') p.resolve(e.data.result);
    else p.reject(new TaskError(e.data.error, e.data.kind));
    pump();
  };
  worker.onerror = (ev) => {
    console.error('worker error', ev);
  };
  slots.push(slot);
  return slot;
}

function pump() {
  while (queue.length) {
    let slot = slots.find((s) => s.busy === 0);
    if (!slot && slots.length < size) slot = spawn();
    if (!slot) return;
    const job = queue.shift()!;
    slot.busy++;
    slot.worker.postMessage({ id: job.id, op: job.op, args: job.args }, job.transfer);
  }
}

/**
 * Executa `op` em um worker livre. Os Uint8Array em `args` são transferidos
 * (zero cópia) — não os reutilize depois de chamar esta função.
 */
export function run<T = any>(op: string, args: any[], onProgress?: (v: number, label?: string) => void): Promise<T> {
  const id = nextId++;
  const transfer: Transferable[] = [];
  const seen = new Set<ArrayBufferLike>();
  const walk = (v: any) => {
    if (!v || typeof v !== 'object') return;
    if (v instanceof Uint8Array) {
      if (!seen.has(v.buffer) && v.buffer instanceof ArrayBuffer) {
        seen.add(v.buffer);
        transfer.push(v.buffer);
      }
      return;
    }
    if (Array.isArray(v)) v.forEach(walk);
    else if (v.constructor === Object) Object.values(v).forEach(walk);
  };
  walk(args);
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    queue.push({ id, op, args, transfer });
    pump();
  });
}

export const poolSize = size;
