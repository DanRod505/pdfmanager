// Wrapper do qpdf (compilado para WebAssembly). Usado para criptografia,
// descriptografia, reparo e otimização estrutural de PDFs.
import createModule from '@neslinesli93/qpdf-wasm';
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

type QpdfModule = {
  callMain(args: string[]): number;
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
  };
};

let modPromise: Promise<QpdfModule> | null = null;
let errSink: string[] | null = null;

function getModule(): Promise<QpdfModule> {
  if (!modPromise) {
    // o módulo captura console.error/console.log no momento da criação:
    // redirecionamos para conseguir ler as mensagens de erro do qpdf.
    const origErr = console.error.bind(console);
    const origLog = console.log.bind(console);
    console.error = (...a: unknown[]) => (errSink ? errSink.push(a.join(' ')) : origErr(...a));
    console.log = (...a: unknown[]) => (errSink ? errSink.push(a.join(' ')) : origLog(...a));
    modPromise = (createModule as any)({
      noInitialRun: true,
      locateFile: () => wasmUrl,
    }) as Promise<QpdfModule>;
    modPromise.catch(() => (modPromise = null));
  }
  return modPromise;
}

let seq = 0;

export class QpdfError extends Error {
  constructor(message: string, public code: number, public kind: 'password' | 'other') {
    super(message);
  }
}

/** Executa o qpdf com `args`, onde `{in}` e `{out}` são substituídos pelos caminhos. */
export async function qpdf(input: Uint8Array, args: string[]): Promise<Uint8Array> {
  const m = await getModule();
  const id = ++seq;
  const inPath = `/in_${id}.pdf`;
  const outPath = `/out_${id}.pdf`;
  m.FS.writeFile(inPath, input);
  const finalArgs = args.map((a) => (a === '{in}' ? inPath : a === '{out}' ? outPath : a));
  errSink = [];
  let code: number;
  try {
    code = m.callMain(finalArgs);
  } catch (e: any) {
    code = typeof e?.status === 'number' ? e.status : 2;
  }
  const messages = errSink.join('\n');
  errSink = null;
  try {
    // código 3 = sucesso com avisos (arquivo levemente corrompido e reparado)
    if (code !== 0 && code !== 3) {
      const isPwd = /invalid password/i.test(messages);
      throw new QpdfError(
        isPwd ? 'Senha incorreta ou ausente.' : cleanMsg(messages) || `qpdf falhou (código ${code})`,
        code,
        isPwd ? 'password' : 'other',
      );
    }
    const out = m.FS.readFile(outPath);
    return out.slice();
  } finally {
    try { m.FS.unlink(inPath); } catch {}
    try { m.FS.unlink(outPath); } catch {}
  }
}

function cleanMsg(s: string) {
  return s
    .split('\n')
    .map((l) => l.replace(/^[^:]*?this\.program:\s*/, '').replace(/^\/in_\d+\.pdf:\s*/, ''))
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');
}

/** Remove a criptografia. Se a senha informada falhar, tenta sem senha (PDFs só com restrições). */
export async function decrypt(bytes: Uint8Array, password = '') {
  try {
    return await qpdf(bytes, [`--password=${password}`, '--decrypt', '{in}', '{out}']);
  } catch (e) {
    if (password && e instanceof QpdfError && e.kind === 'password')
      return qpdf(bytes, ['--password=', '--decrypt', '{in}', '{out}']);
    throw e;
  }
}

export interface EncryptOptions {
  userPassword: string;
  ownerPassword?: string;
  allowPrint?: boolean;
  allowCopy?: boolean;
  allowModify?: boolean;
  allowAnnotate?: boolean;
  allowForms?: boolean;
}

export function encrypt(bytes: Uint8Array, o: EncryptOptions) {
  const owner = o.ownerPassword || o.userPassword || randomPwd();
  const args = [
    '--encrypt',
    `--user-password=${o.userPassword}`,
    `--owner-password=${owner}`,
    '--bits=256',
    `--print=${o.allowPrint === false ? 'none' : 'full'}`,
    `--extract=${o.allowCopy === false ? 'n' : 'y'}`,
    `--modify=${o.allowModify === false ? (o.allowForms === false ? 'none' : 'form') : 'all'}`,
    `--annotate=${o.allowAnnotate === false ? 'n' : 'y'}`,
    '--',
    '{in}',
    '{out}',
  ];
  return qpdf(bytes, args);
}

function randomPwd() {
  const a = new Uint8Array(18);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a));
}

/** Reescrita compacta: object streams + recompressão máxima dos fluxos. */
export function optimize(bytes: Uint8Array) {
  return qpdf(bytes, [
    '--object-streams=generate',
    '--compress-streams=y',
    '--recompress-flate',
    '--compression-level=9',
    '--decode-level=generalized',
    '{in}',
    '{out}',
  ]);
}

/** Reconstrói a tabela xref e reescreve o arquivo (reparo de PDFs danificados). */
export function repair(bytes: Uint8Array) {
  return qpdf(bytes, ['--object-streams=preserve', '{in}', '{out}']);
}

export function linearize(bytes: Uint8Array) {
  return qpdf(bytes, ['--linearize', '{in}', '{out}']);
}
