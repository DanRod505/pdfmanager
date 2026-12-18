// OCR local com Tesseract (WebAssembly). Nada é enviado para a internet:
// núcleo e dicionários de idioma são servidos pela própria aplicação.
import { createWorker, createScheduler, OEM, type Scheduler } from 'tesseract.js';
import type { OcrWord } from './ops';

const base = (p: string) => new URL(`vendor/tesseract/${p}`, document.baseURI).href;

let scheduler: Scheduler | null = null;
let schedulerLang = '';
let starting: Promise<Scheduler> | null = null;

export const ocrWorkers = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, 4));

async function getScheduler(lang: string, onStatus?: (s: string) => void): Promise<Scheduler> {
  if (scheduler && schedulerLang === lang) return scheduler;
  if (starting && schedulerLang === lang) return starting;
  if (scheduler) {
    await scheduler.terminate();
    scheduler = null;
  }
  schedulerLang = lang;
  starting = (async () => {
    onStatus?.('Carregando motor de OCR…');
    const s = createScheduler();
    const workers = await Promise.all(
      Array.from({ length: ocrWorkers }, () =>
        createWorker(lang, OEM.LSTM_ONLY, {
          workerPath: base('worker.min.js'),
          corePath: base('core/'),
          langPath: base('lang'),
          gzip: true,
          cacheMethod: 'none',
          workerBlobURL: false,
        }),
      ),
    );
    workers.forEach((w) => s.addWorker(w));
    scheduler = s;
    starting = null;
    return s;
  })();
  starting.catch(() => {
    starting = null;
    schedulerLang = '';
  });
  return starting;
}

export async function recognize(image: HTMLCanvasElement | Blob, lang: string, onStatus?: (s: string) => void): Promise<OcrWord[]> {
  const s = await getScheduler(lang, onStatus);
  const res: any = await s.addJob('recognize', image as any, {}, { blocks: true, text: false });
  const words: OcrWord[] = [];
  for (const b of res.data.blocks ?? [])
    for (const p of b.paragraphs ?? [])
      for (const l of p.lines ?? [])
        for (const w of l.words ?? []) {
          if (!w.text?.trim() || w.confidence < 20) continue;
          words.push({ t: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
        }
  return words;
}

export async function terminateOcr() {
  await scheduler?.terminate();
  scheduler = null;
  schedulerLang = '';
}
