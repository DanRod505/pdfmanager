// Teste de ponta a ponta da Central (Linux e Windows), com um catálogo local.
// Uso: node launcher/test/e2e.mjs <central> <central-mais-nova> <pdfmanager> [pasta-de-capturas]
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildCatalog, source } from '../../scripts/catalog.mjs';

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright-core'); } catch { pw = require('playwright'); }
const win = process.platform === 'win32';
const [central, newer, pdfm] = process.argv.slice(2, 5).map((p) => resolve(p));
const shots = process.argv[5];
if (shots) mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'central-'));
const data = join(tmp, 'dados');
mkdirSync(data);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (cond, what) => { console.log(cond ? '  ok   ' : '  FALHA', what); if (!cond) failed++; };
async function until(fn, what, ms = 40000) {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await fn()) return ok(true, what); } catch {} await sleep(150); }
  ok(false, what);
}

// ---------------------------------------------------------------- catálogo local
const src = source();
let pdf = { version: '1.0.0', path: pdfm };
let self = { version: src.launcher.version, path: central };
let corrupt = false, offline = false;
const server = createServer((req, res) => {
  if (offline) return req.socket.destroy();
  if (req.url === '/catalog.json') {
    const s = structuredClone(src);
    s.launcher.version = self.version;
    s.apps = s.apps.filter((a) => a.id === 'pdfmanager');
    s.apps[0].version = pdf.version;
    const doc = buildCatalog((id) => ({ path: id === 'central' ? self.path : pdf.path, url: `${base}/${id}` }), s);
    if (corrupt) doc.apps[0].sha256 = createHash('sha256').update('outro').digest('hex');
    return res.end(JSON.stringify(doc));
  }
  const b = readFileSync(req.url === '/central' ? self.path : pdf.path);
  res.setHeader('Content-Length', b.length);
  // envia aos poucos para a barra de progresso aparecer
  let i = 0;
  const step = () => { if (i >= b.length) return res.end(); res.write(b.subarray(i, (i += b.length >> 3))); setTimeout(step, 60); };
  step();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------- primeira abertura
const args = ['-data', data, '-catalog', `${base}/catalog.json`, '-no-browser'];
const down = join(tmp, 'Downloads');
mkdirSync(down);
const installedExe = join(data, 'CentralDeProgramas.exe');
let first = join(down, 'CentralDeProgramas.exe');
copyFileSync(central, first);
if (win) appendFileSync(`${first}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); // como um download do navegador
else { copyFileSync(central, installedExe); first = installedExe; }
const run = (exe) => spawn(exe, args, { stdio: 'inherit', detached: true }).unref();
const session = () => JSON.parse(readFileSync(join(data, 'session.json'), 'utf8'));
const hasZone = (f) => { try { readFileSync(`${f}:Zone.Identifier`); return true; } catch { return false; } };

console.log('Primeira abertura');
run(first);
await until(() => session().port, 'Central no ar');
let s = session();
if (win) {
  ok(hasZone(first), '(o arquivo baixado tem a marca da internet)');
  ok(existsSync(installedExe) && !hasZone(installedExe), 'instalada na pasta do usuário, sem a marca que dispara o aviso');
  const lnk = (dir) => execFileSync('powershell', ['-NoProfile', '-Command',
    `$f = Join-Path ([Environment]::GetFolderPath('${dir}')) 'Central de Programas.lnk'; if (Test-Path $f) { (New-Object -ComObject WScript.Shell).CreateShortcut($f).TargetPath } else { "não existe: $f" }`], { encoding: 'utf8' }).trim();
  for (const d of ['Desktop', 'Programs']) {
    const t = lnk(d);
    ok(t.toLowerCase().endsWith('centraldeprogramas.exe'), `atalho em ${d}: ${t}`);
  }
}

const bare = await fetch(`http://127.0.0.1:${s.port}/api/state`, { method: 'POST' });
ok(bare.status === 403, 'pedidos sem o código da sessão são recusados');

const browser = await pw.chromium.launch(win ? { channel: 'msedge' } : {});
const page = await browser.newPage({ viewport: { width: 900, height: 640 }, deviceScaleFactor: 2 });
page.on('pageerror', (e) => { console.log('pageerror', e.message); failed++; });
page.on('console', (m) => m.type() === 'error' && !/409|ERR_/.test(m.text()) && (console.log('console', m.text()), failed++));
const shot = (n) => shots && page.screenshot({ path: join(shots, `${n}.png`) });
const has = (t) => page.getByText(t).first().isVisible();
const btn = (n) => page.getByRole('button', { name: n, exact: true });
await page.goto(`http://127.0.0.1:${s.port}/?t=${s.token}`);

console.log('Instalar');
await until(() => btn('Instalar').isVisible(), 'lista carregada');
await shot('1-lista');
await btn('Instalar').click();
await until(() => has(/Baixando… [1-9]/), 'progresso aparece');
await shot('2-baixando');
await until(() => btn('Abrir').isVisible(), 'instalado');
const exeOf = (v) => join(data, 'apps', 'pdfmanager', v, 'PDFManager.exe');
ok(existsSync(exeOf('1.0.0')), 'arquivo na pasta de programas');
if (win) ok(!hasZone(exeOf('1.0.0')), 'programa sem a marca que dispara o aviso');
await shot('3-instalado');

console.log('Abrir');
await btn('Abrir').click();
const appUp = () => fetch('http://127.0.0.1:47321/').then((r) => r.ok);
await until(appUp, 'PDF Manager no ar');

console.log('Atualizar com o programa aberto');
pdf.version = '1.3.0';
await btn('Verificar agora').click();
await until(() => has('1 atualização disponível'), 'atualização encontrada');
await shot('4-atualizacao');
corrupt = true;
await btn('Verificar agora').click();
await sleep(600);
await btn('Atualizar').click();
await until(() => has(/incompleto ou alterado/), 'download corrompido é recusado');
await shot('5-recusado');
ok(existsSync(exeOf('1.0.0')) && !existsSync(exeOf('1.3.0')), 'versão anterior preservada');
corrupt = false;
await btn('Verificar agora').click();
await sleep(600);
await btn('Atualizar').click();
await until(() => has('Versão 1.3.0 · instalado'), 'atualizado');
ok(existsSync(exeOf('1.3.0')), 'versão nova na pasta');
ok(await appUp(), 'o programa aberto não foi derrubado');

console.log('A Central atualiza a si mesma');
self = { version: '9.9.9', path: newer };
await btn('Verificar agora').click();
await until(() => btn('Reabrir agora').isVisible(), 'versão nova baixada sozinha');
await shot('6-central');
await btn('Reabrir agora').click();
await until(() => has('Central 9.9.9'), 'reaberta na versão nova, na mesma janela');
await until(() => has('Versão 1.3.0 · instalado'), 'programas preservados');

console.log('Relatar problema');
await page.getByRole('button', { name: 'Relatar problema' }).last().click();
await page.fill('#report-text', 'Teste de relato');
await page.locator('#report summary').click();
const rep = await page.locator('#report-data').innerText();
ok(/Central de Programas 9\.9\.9/.test(rep) && /PDF Manager: 1\.3\.0/.test(rep) && /Registro:/.test(rep), 'relato traz versões e registro');
console.log(rep.replace(/^/gm, '         | '));
await shot('9-relato');
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Salvar em arquivo' }).click()]);
ok(readFileSync(await dl.path(), 'utf8').includes('Teste de relato'), 'relato salvo em arquivo');
await page.locator('#report-close').click();

console.log('Sem internet');
offline = true;
await btn('Verificar agora').click();
await until(() => has(/Sem conexão/), 'avisa que está sem conexão');
await shot('7-offline');
ok(await btn('Abrir').isEnabled(), 'dá para abrir mesmo assim');
offline = false;

console.log('Segunda abertura e tema escuro');
const before = session();
run(installedExe);
await sleep(1500);
ok(session().port === before.port, 'reaproveita a Central já aberta');
await page.getByRole('button', { name: /tema/ }).click();
await sleep(300);
await shot('8-escuro');

console.log('Remover');
execFileSync(...(win ? ['taskkill', ['/F', '/IM', 'PDFManager.exe']] : ['pkill', ['-f', 'PDFManager.exe']]));
await sleep(800);
await page.getByRole('button', { name: 'Remover PDF Manager' }).click();
await btn('Remover').click();
await until(() => btn('Instalar').isVisible(), 'removido');
ok(!existsSync(exeOf('1.3.0')), 'pasta apagada');

console.log('Fechar a janela');
await browser.close();
await until(() => !existsSync(join(data, 'session.json')), 'Central encerra sozinha', 25000);
console.log(readdirSync(data).join(' '));
server.close();
if (shots) writeFileSync(join(shots, 'resultado.txt'), failed ? `${failed} falha(s)` : 'ok');
console.log(failed ? `\n${failed} FALHA(S)` : '\nTudo certo');
process.exit(failed ? 1 : 0);
