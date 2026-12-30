// Publica no GitHub Releases as versões novas de catalog/apps.json e atualiza o
// catálogo. Roda no GitHub Actions; versões já publicadas nunca são trocadas.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCatalog, source, tagOf } from './catalog.mjs';

const repo = process.env.GITHUB_REPOSITORY;
const built = process.env.BUILT_DIR || 'built';
const base = `https://github.com/${repo}/releases/download`;
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const exists = (tag) => {
  try { execFileSync('gh', ['release', 'view', tag], { stdio: 'ignore' }); return true; } catch { return false; }
};

function locate(id, it) {
  const tag = tagOf(id, it.version);
  const dir = join('publicado', id);
  mkdirSync(dir, { recursive: true });
  if (exists(tag)) {
    console.log(`= ${tag} já publicado`);
  } else {
    const file = join(built, it.file);
    if (!existsSync(file)) throw new Error(`Falta o arquivo ${file}`);
    writeFileSync('notas.md', (it.notes ?? []).map((n) => `- ${n}`).join('\n') + '\n');
    gh('release', 'create', tag, file, '--title', `${it.name ?? 'Central de Programas'} ${it.version}`, '--notes-file', 'notas.md',
      '--target', process.env.GITHUB_SHA, `--latest=${id === 'central'}`);
    console.log(`+ ${tag}`);
  }
  // confere o que está no ar, e não o que foi compilado agora
  gh('release', 'download', tag, '--pattern', it.file, '--dir', dir, '--clobber');
  return { path: join(dir, it.file), url: `${base}/${tag}/${it.file}` };
}

const doc = buildCatalog(locate, source());
writeFileSync('catalog.json', JSON.stringify(doc, null, 1));
if (!exists('catalogo'))
  gh('release', 'create', 'catalogo', '--title', 'Catálogo da Central de Programas', '--latest=false', '--target', process.env.GITHUB_SHA,
    '--notes', 'Lista lida pela Central de Programas para encontrar atualizações. Não apague esta página.');
gh('release', 'upload', 'catalogo', 'catalog.json', '--clobber');
console.log('Catálogo atualizado:', [doc.launcher, ...doc.apps].map((a) => `${a.name ?? 'Central'} ${a.version}`).join(', '));
