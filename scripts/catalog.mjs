// Monta o catalog.json que a Central lê, a partir de catalog/apps.json.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const source = () => JSON.parse(readFileSync(join(root, 'catalog/apps.json'), 'utf8'));
export const tagOf = (id, version) => `${id}-v${version}`;

/**
 * `locate(id, item)` devolve { path, url } do arquivo publicado de cada item.
 * Programas de fora deste repositório já trazem "url", "sha256" e "size" prontos.
 */
export function buildCatalog(locate, src = source()) {
  const pack = (id, it) => {
    const base = { version: it.version, notes: it.notes ?? [], kind: it.kind ?? 'exe', exe: it.exe ?? it.file };
    if (it.url) return { ...base, exe: it.exe ?? basename(new URL(it.url).pathname), url: it.url, sha256: it.sha256.toLowerCase(), size: it.size };
    const { path, url } = locate(id, it);
    const b = readFileSync(path);
    return { ...base, url, sha256: createHash('sha256').update(b).digest('hex'), size: b.length };
  };
  const icon = (f) => `data:image/${f.endsWith('.png') ? 'png' : 'svg+xml'};base64,${readFileSync(join(root, 'catalog', f)).toString('base64')}`;
  return {
    schema: 1,
    support: src.support ?? { type: '', value: '' },
    launcher: pack('central', src.launcher),
    apps: src.apps.map((a) => ({ id: a.id, name: a.name, description: a.description, icon: icon(a.icon), ...pack(a.id, a) })),
  };
}
