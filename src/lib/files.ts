// Coleta arquivos de um "drop", inclusive de pastas (recursivamente).
export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items]
    .filter((i) => i.kind === 'file')
    .map((i) => (i as any).webkitGetAsEntry?.() as FileSystemEntry | null);
  if (!entries.length || entries.some((e) => !e)) return [...dt.files];
  const out: File[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) {
      out.push(await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)));
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      let batch: FileSystemEntry[];
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const c of batch) await walk(c);
      } while (batch.length);
    }
  };
  for (const e of entries) await walk(e!);
  return out.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const canSaveToFolder = typeof (window as any).showDirectoryPicker === 'function';

export async function saveToFolder(files: { name: string; blob: Blob }[], onProgress?: (i: number) => void) {
  const dir: any = await (window as any).showDirectoryPicker({ mode: 'readwrite', id: 'pdfm-out' });
  let i = 0;
  for (const f of files) {
    const h = await dir.getFileHandle(f.name, { create: true });
    const w = await h.createWritable();
    await w.write(f.blob);
    await w.close();
    onProgress?.(++i);
  }
  return dir.name as string;
}
