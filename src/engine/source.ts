import type { ByteSource } from '../types';
import { basename } from './bytes';
import { getBridge } from './desktop';

export function checkRange(offset: number, length: number, size: number): void {
  if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length < 0 || offset + length > size) {
    throw new RangeError(
      `Read outside file bounds (offset ${offset}, length ${length}, size ${size}). The archive may be truncated or corrupt.`,
    );
  }
}

/** Byte source over a browser File/Blob. Uses File.slice, so only requested ranges are read. */
export function fileSource(file: File): ByteSource {
  return {
    label: file.name,
    size: file.size,
    async read(offset, length) {
      checkRange(offset, length, file.size);
      return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    },
  };
}

/** Byte source over a file on disk, read through the Electron main process in 16 MiB pieces. */
export function ipcSource(path: string, size: number): ByteSource {
  const bridge = getBridge();
  if (!bridge) throw new Error('Desktop bridge is not available for file access.');
  return {
    label: basename(path),
    size,
    async read(offset, length) {
      checkRange(offset, length, size);
      const out = new Uint8Array(length);
      const CH = 16 << 20;
      for (let p = 0; p < length; p += CH) {
        const n = Math.min(CH, length - p);
        out.set(new Uint8Array(await bridge.readRange(path, offset + p, n)), p);
      }
      return out;
    },
  };
}

/** A window into a parent source (used for APKs stored inside XAPK/APKS containers). */
export function subSource(parent: ByteSource, offset: number, length: number, label: string): ByteSource {
  return {
    label,
    size: length,
    read(o, l) {
      checkRange(o, l, length);
      return parent.read(offset + o, l);
    },
  };
}
