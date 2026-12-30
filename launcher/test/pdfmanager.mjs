// Teste rápido do executável do PDF Manager (Linux e Windows).
// Uso: node launcher/test/pdfmanager.mjs <executável> [pasta-de-capturas]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright-core'); } catch { pw = require('playwright'); }
const win = process.platform === 'win32';
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });
let failed = 0;
const ok = (c, w) => { console.log(c ? '  ok   ' : '  FALHA', w); if (!c) failed++; };

const dir = mkdtempSync(join(tmpdir(), 'pdfm-'));
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let p = 1; p <= 4; p++) {
  const page = doc.addPage([595, 842]);
  for (let i = 0; i < 40; i++) page.drawText(`Página ${p}, linha ${i}: texto do contrato de exemplo`, { x: 60, y: 780 - i * 18, size: 11, font });
}
const good = join(dir, 'Contrato Fulano.pdf'), bad = join(dir, 'Segredo do Beltrano.pdf');
writeFileSync(good, await doc.save({ useObjectStreams: false }));
writeFileSync(bad, 'isto não é um pdf');

// Imagens transparentes como as do Word (/Matte): imagem e máscara precisam ter
// sempre o mesmo tamanho, ou o Acrobat acusa "Há um erro nesta página".
const N = PDFName.of;
async function wordLike(maskScale = 1) {
  const d = await PDFDocument.create();
  const page = d.addPage([595, 842]);
  const W = 900, H = 600;
  const mask = (w, h, matte) => {
    const a = Buffer.alloc(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = Math.max(0, Math.min(255, 330 - 330 * Math.hypot((2 * x) / w - 1, (2 * y) / h - 1)));
    return [a, d.context.register(PDFRawStream.of(d.context.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', Matte: matte }), deflateSync(a)))];
  };
  const image = (nc, matte, smask, a, seed) => {
    const b = Buffer.alloc(W * H * nc);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < nc; c++) {
      const v = 128 + 100 * Math.sin((x + seed) / (17 + c * 9)) * Math.cos(y / (23 + c * 5)) + ((x * 7919 + y * 104729 + c * 31) % 13);
      b[(y * W + x) * nc + c] = Math.round(matte[c] * 255 + ((v - matte[c] * 255) * a[y * W + x]) / 255);
    }
    return d.context.register(PDFRawStream.of(d.context.obj({ Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: nc === 1 ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode', SMask: smask }), deflateSync(b)));
  };
  const [a] = mask(W, H, [0, 0, 0]);
  const m = (matte) => mask(Math.round(W * maskScale), Math.round(H * maskScale), matte)[1];
  const shared = m([0, 0, 0]);
  const refs = { A: image(3, [0, 0, 0], shared, a, 0), B: image(3, [0, 0, 0], shared, a, 50), C: image(1, [1], m([1]), a, 90), D: image(3, [1, 0.5, 0], m([1, 0.5, 0]), a, 130) };
  for (const [k, r] of Object.entries(refs)) page.node.setXObject(N(k), r);
  const c = '0.8 0.9 1 rg 0 0 595 842 re f q 300 0 0 200 20 600 cm /A Do Q q 120 0 0 80 400 650 cm /B Do Q q 250 0 0 170 20 380 cm /C Do Q q 250 0 0 170 300 380 cm /D Do Q';
  // desenho vazio: não pode virar um fluxo compactado de zero byte
  page.node.setXObject(N('E'), d.context.register(d.context.flateStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] })));
  page.node.set(N('Contents'), d.context.register(d.context.flateStream(c + ' /E Do')));
  return d.save();
}
function mattes(d) {
  let n = 0, bad = 0;
  for (const [, o] of d.context.enumerateIndirectObjects()) {
    const sm = o instanceof PDFRawStream && d.context.lookup(o.dict.get(N('SMask')));
    if (!sm || !sm.dict.get(N('Matte'))) continue;
    n++;
    if (['Width', 'Height'].some((k) => sm.dict.get(N(k)).asNumber() !== o.dict.get(N(k)).asNumber())) bad++;
  }
  return { n, bad };
}
const word = join(dir, 'word.pdf'), broken = join(dir, 'quebrado.pdf');
writeFileSync(word, await wordLike());
writeFileSync(broken, await wordLike(1.7));

const port = 47399;
const app = spawn(resolve(process.argv[2]), ['-port', String(port), '-no-browser', '-keep'], { stdio: 'inherit' });
const url = `http://127.0.0.1:${port}/`;
for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }

const browser = await pw.chromium.launch(win ? { channel: 'msedge' } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
page.on('pageerror', (e) => { console.log('pageerror', e.message); failed++; });
async function use(tool, files, prep) {
  await page.goto(`${url}?desktop=1#/${tool}`);
  await page.reload();
  await page.locator('input[type=file][multiple]').first().setInputFiles(files);
  await page.waitForTimeout(800);
  await prep?.();
  await page.locator('.go .btn.primary').click();
  await page.waitForSelector('.results li', { timeout: 40000 });
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.results li [title=Baixar]').first().click()]);
  return PDFDocument.load(readFileSync(await d.path()), { ignoreEncryption: true });
}
ok((await use('comprimir', [good])).getPageCount() === 4, 'comprimir');
for (const level of ['Recomendada', 'Extrema']) {
  const d = await use('comprimir', [word], () => page.locator('aside').getByText(level).first().click());
  const m = mattes(d);
  ok(m.n === 4 && !m.bad, `imagens transparentes do Word, ${level} (${m.n} imagens, ${m.bad} com erro)`);
  ok(!d.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Filter')) && !o.contents.length), 'sem fluxos compactados vazios');
  if (shots) writeFileSync(join(shots, `word-${level}.pdf`), await d.save());
}
const fx = mattes(await use('reparar', [broken]));
ok(mattes(await PDFDocument.load(readFileSync(broken))).bad === 4 && fx.n === 4 && !fx.bad, 'reparar conserta arquivo que o Acrobat recusava');
if (shots) writeFileSync(join(shots, 'word.pdf'), readFileSync(word));
ok((await use('remover', [good], () => page.locator('.tile').nth(1).click())).getPageCount() === 3, 'remover página clicando');
const enc = await use('proteger', [good, bad], async () => {
  for (const i of await page.locator('aside input[type=password]').all()) await i.fill('senhaSecreta9');
});
ok(enc.isEncrypted, 'proteger com senha');
await page.getByRole('button', { name: 'Relatar problema' }).last().click();
await page.locator('dialog summary').click();
const rep = await page.locator('dialog pre').innerText();
console.log(rep.replace(/^/gm, '         | '));
ok(/PDF Manager \d/.test(rep) && /Ferramenta: Proteger/.test(rep) && /\[ler arquivo\]/.test(rep), 'relato traz versão, ferramenta e erro');
ok(!/Fulano|Beltrano|senhaSecreta9/.test(rep), 'relato sem nomes de arquivos nem senhas');
if (shots) await page.screenshot({ path: join(shots, 'pdfmanager-relato.png') });
await browser.close();
app.kill();
console.log(failed ? `\n${failed} FALHA(S)` : '\nTudo certo');
process.exit(failed ? 1 : 0);
