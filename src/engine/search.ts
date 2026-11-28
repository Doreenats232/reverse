import { isTextName } from './bytes';
import type { ZipArchive } from './zip';

export interface ContentHit {
  name: string;
  line: number;
  text: string;
}

export interface ContentSearchOptions {
  maxFileSize?: number;
  onHit: (h: ContentHit) => void;
  shouldStop?: () => boolean;
  onProgress?: (done: number, total: number) => void;
  onError?: (name: string, message: string) => void;
}

/**
 * Case-insensitive content search over text entries. Runs file-by-file, yielding to the event loop,
 * so it can run on the main thread (desktop) or inside a Web Worker (browser).
 */
export async function searchContents(archive: ZipArchive, query: string, opts: ContentSearchOptions): Promise<number> {
  const q = query.toLowerCase();
  if (!q) return 0;
  const maxSize = opts.maxFileSize ?? 4 * 1024 * 1024;
  const files = archive.entries.filter((e) => !e.isDir && e.size <= maxSize && isTextName(e.name));
  let hits = 0;
  for (let i = 0; i < files.length; i++) {
    if (opts.shouldStop?.()) break;
    const f = files[i];
    opts.onProgress?.(i, files.length);
    try {
      const lines = (await archive.extractText(f.name)).split(/\r?\n/);
      let perFile = 0;
      for (let ln = 0; ln < lines.length; ln++) {
        if (lines[ln].toLowerCase().includes(q)) {
          opts.onHit({ name: f.name, line: ln + 1, text: lines[ln].trim().slice(0, 240) });
          hits++;
          if (++perFile >= 50) break;
        }
      }
    } catch (e) {
      opts.onError?.(f.name, e instanceof Error ? e.message : String(e));
    }
    if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  opts.onProgress?.(files.length, files.length);
  return hits;
}
