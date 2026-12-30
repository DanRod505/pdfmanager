// Gera a Central de Programas. Uso: node scripts/build-launcher.mjs [windows|linux] [versão]
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { winres } from './winres.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'launcher');
const meta = JSON.parse(readFileSync(join(root, 'catalog/apps.json'), 'utf8')).launcher;
const os = process.argv[2] || 'windows';
const version = process.argv[3] || meta.version;
const out = join(dir, 'bin', os === 'windows' ? meta.file : 'central-linux');
mkdirSync(join(dir, 'bin'), { recursive: true });
if (os === 'windows')
  winres(dir, { icon: join(root, 'launcher/icon.png'), name: 'Central de Programas', description: 'Central de Programas', version, file: meta.file });
execFileSync('go', ['build', '-trimpath', `-ldflags=-s -w -X main.version=${version} ${os === 'windows' ? '-H=windowsgui' : ''}`, '-o', out, '.'],
  { cwd: dir, stdio: 'inherit', env: { ...process.env, GOOS: os, GOARCH: 'amd64', CGO_ENABLED: '0' } });
console.log(`Central ${version} → ${out}`);
