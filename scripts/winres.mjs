// Ícone e identificação (nome, versão, descrição) nos executáveis do Windows.
import { execFileSync } from 'node:child_process';
import { rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function winres(dir, { icon, name, description, version, file }) {
  for (const f of readdirSync(dir)) if (f.endsWith('.syso')) rmSync(join(dir, f));
  execFileSync('go', ['run', 'github.com/tc-hib/go-winres@v0.3.3', 'simply', '--arch', 'amd64', '--manifest', 'gui', '--icon', icon,
    '--product-name', name, '--file-description', description, '--product-version', version, '--file-version', version, '--original-filename', file],
  { cwd: dir, stdio: 'inherit' });
}
