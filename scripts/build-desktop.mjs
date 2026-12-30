// Gera os executáveis locais (Windows, Linux e macOS) com a aplicação embutida.
// Requer Go 1.22+. Uso: npm run build:desktop
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { winres } from './winres.mjs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desk = join(root, 'desktop');
if (!existsSync(join(root, 'dist', 'index.html'))) {
  console.error('Rode "npm run build" antes.');
  process.exit(1);
}
rmSync(join(desk, 'web'), { recursive: true, force: true });
cpSync(join(root, 'dist'), join(desk, 'web'), { recursive: true });
mkdirSync(join(desk, 'bin'), { recursive: true });

const only = process.argv[2]; // ex.: windows
const targets = [
  ['windows', 'amd64', 'PDFManager.exe', ['-H=windowsgui']],
  ['linux', 'amd64', 'pdfmanager-linux', []],
  ['darwin', 'arm64', 'pdfmanager-mac-arm64', []],
  ['darwin', 'amd64', 'pdfmanager-mac-intel', []],
].filter(([os]) => !only || os === only);

if (targets.some(([os]) => os === 'windows')) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  winres(desk, { icon: join(root, 'public/icons/icon-192.png'), name: 'PDF Manager', description: 'PDF Manager', version, file: 'PDFManager.exe' });
}
for (const [goos, goarch, name, ldx] of targets) {
  console.log(`→ ${goos}/${goarch}`);
  execFileSync('go', ['build', '-trimpath', `-ldflags=-s -w ${ldx.join(' ')}`, '-o', join('bin', name), '.'], {
    cwd: desk,
    stdio: 'inherit',
    env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' },
  });
}
console.log('Executáveis em desktop/bin/');
