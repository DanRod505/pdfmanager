// Teste rápido do executável do PDF Manager (Linux e Windows).
// Uso: node launcher/test/pdfmanager.mjs <executável> [pasta-de-capturas]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts } from 'pdf-lib';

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
