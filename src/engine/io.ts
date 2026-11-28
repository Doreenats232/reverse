import type { ByteSource } from '../types';
import { basename } from './bytes';
import { getBridge, type ApkStudioBridge } from './desktop';
import { fileSource, ipcSource } from './source';

/* ---------- path helpers (renderer has no Node "path" module) ---------- */

export function folderOf(key: string): string {
  const i = key.indexOf('/');
  return i < 0 ? '' : key.slice(0, i);
}

export function relOf(key: string): string {
  const i = key.indexOf('/');
  return i < 0 ? key : key.slice(i + 1);
}

export function joinPath(dir: string, rel: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep);
}

/* ---------- pickers and savers (desktop dialog or browser file input) ---------- */

function pickBrowserFile(exts: string[], directory = false): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = exts.filter((e) => e !== '*').map((e) => `.${e}`).join(',');
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    if (directory) input.setAttribute('webkitdirectory', '');
    input.click();
  });
}

export interface PickedApk {
  name: string;
  source: ByteSource;
  file?: File;
}

export async function pickApk(): Promise<PickedApk | null> {
  const bridge = getBridge();
  if (bridge) {
    const path = await bridge.openDialog({
      kind: 'open',
      title: 'Open APK / XAPK / APKS',
      filters: [{ name: 'Android packages', extensions: ['apk', 'xapk', 'apks', 'zip'] }],
    });
    if (!path) return null;
    const st = await bridge.statFile(path);
    return { name: basename(path), source: ipcSource(path, st.size) };
  }
  const f = await pickBrowserFile(['apk', 'xapk', 'apks', 'zip']);
  return f ? { name: f.name, source: fileSource(f), file: f } : null;
}

export async function pickBytes(exts: string[]): Promise<{ name: string; bytes: Uint8Array } | null> {
  const bridge = getBridge();
  if (bridge) {
    const path = await bridge.openDialog({
      kind: 'open',
      filters: [{ name: 'Files', extensions: exts.includes('*') ? ['*'] : exts }],
    });
    if (!path) return null;
    const st = await bridge.statFile(path);
    return { name: basename(path), bytes: new Uint8Array(await bridge.readRange(path, 0, st.size)) };
  }
  const f = await pickBrowserFile(exts);
  return f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null;
}

export async function pickText(exts: string[]): Promise<{ name: string; text: string } | null> {
  const r = await pickBytes(exts);
  return r ? { name: r.name, text: new TextDecoder().decode(r.bytes) } : null;
}

/** Saves bytes: desktop save dialog + write, or a browser download. Returns the path/name or null if cancelled. */
export async function saveBytes(name: string, bytes: Uint8Array): Promise<string | null> {
  const bridge = getBridge();
  if (bridge) {
    const path = await bridge.openDialog({ kind: 'save', defaultName: name });
    if (!path) return null;
    await bridge.writeFile(path, bytes);
    return path;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

export function saveText(name: string, text: string): Promise<string | null> {
  return saveBytes(name, new TextEncoder().encode(text));
}

/** Streams a byte source to a file on disk in 16 MiB pieces (used for the pre-edit backup). */
export async function copySourceTo(
  bridge: ApkStudioBridge,
  src: ByteSource,
  dst: string,
  onProgress?: (done: number) => void,
): Promise<void> {
  await bridge.writeFile(dst, new Uint8Array(0));
  const CH = 16 << 20;
  for (let p = 0; p < src.size; p += CH) {
    const n = Math.min(CH, src.size - p);
    await bridge.appendFile(dst, await src.read(p, n));
    onProgress?.(p + n);
  }
}
