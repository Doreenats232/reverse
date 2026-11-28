import type { ByteSource, EntryInfo } from '../types';
import { concatBytes, humanSize, nowDos, utf8Decoder, utf8Encoder, view } from './bytes';
import { checkRange, fileSource, subSource } from './source';

/**
 * Streaming ZIP/APK engine.
 *  - Reads only the EOCD tail and the central directory (in 4 MiB chunks). Never the whole file.
 *  - Extracts single entries on demand (stored or deflate via the native DecompressionStream).
 *  - Repacks by copying compressed bytes of untouched entries verbatim, so huge APKs are never recompressed.
 */

export class ZipError extends Error {}

const SIG_EOCD = 0x06054b50;
const SIG_Z64_EOCD = 0x06064b50;
const SIG_Z64_LOC = 0x07064b50;
const SIG_CD = 0x02014b50;
const SIG_LFH = 0x04034b50;
const CHUNK = 4 * 1024 * 1024;
export const MAX_IN_MEMORY = 1024 * 1024 * 1024;

export class ZipArchive {
  private readonly byName = new Map<string, EntryInfo>();

  constructor(
    readonly source: ByteSource,
    readonly entries: EntryInfo[],
  ) {
    for (const e of entries) this.byName.set(e.name, e);
  }

  static async open(source: ByteSource, onProgress?: (count: number) => void): Promise<ZipArchive> {
    return new ZipArchive(source, await readCentralDirectory(source, onProgress));
  }

  get(name: string): EntryInfo | undefined {
    return this.byName.get(name);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  /** Absolute offset of the compressed data for an entry (reads its 30-byte local header). */
  async dataOffset(e: EntryInfo): Promise<number> {
    const h = view(await this.source.read(e.localHeaderOffset, 30));
    if (h.getUint32(0, true) !== SIG_LFH) {
      throw new ZipError(`Corrupt local file header for "${e.name}" at offset ${e.localHeaderOffset}.`);
    }
    return e.localHeaderOffset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  }

  async readRaw(e: EntryInfo): Promise<Uint8Array> {
    return readChunked(this.source, await this.dataOffset(e), e.compressedSize);
  }

  /** Decompresses one entry into memory. Refuses entries above the 1 GiB in-memory limit. */
  async extract(name: string): Promise<Uint8Array> {
    const e = this.byName.get(name);
    if (!e) throw new ZipError(`Entry not found in archive: ${name}`);
    if (e.size > MAX_IN_MEMORY) {
      throw new ZipError(`"${name}" is ${humanSize(e.size)}, above the 1 GiB in-memory limit. Use the desktop app to extract it to disk.`);
    }
    const raw = await this.readRaw(e);
    if (e.method === 0) return raw;
    if (e.method === 8) return inflateRaw(raw);
    throw new ZipError(`Unsupported compression method ${e.method} in "${name}".`);
  }

  async extractText(name: string): Promise<string> {
    return utf8Decoder.decode(await this.extract(name));
  }
}

export async function readChunked(src: ByteSource, offset: number, length: number): Promise<Uint8Array> {
  if (length <= CHUNK) return src.read(offset, length);
  const out = new Uint8Array(length);
  for (let p = 0; p < length; p += CHUNK) {
    const n = Math.min(CHUNK, length - p);
    out.set(await src.read(offset + p, n), p);
  }
  return out;
}

/** A nested APK inside a container: a byte range if stored, otherwise an in-memory File. */
export async function nestedSource(parent: ZipArchive, e: EntryInfo): Promise<ByteSource> {
  if (e.method === 0) return subSource(parent.source, await parent.dataOffset(e), e.size, e.name);
  const bytes = await parent.extract(e.name);
  return fileSource(new File([bytes as BlobPart], e.name));
}

export async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function readCentralDirectory(src: ByteSource, onProgress?: (n: number) => void): Promise<EntryInfo[]> {
  if (src.size < 22) {
    throw new ZipError('File is smaller than a ZIP end-of-central-directory record, so it is not an APK/XAPK/APKS.');
  }
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tailStart = src.size - tailLen;
  const tail = await src.read(tailStart, tailLen);
  const tv = view(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new ZipError('End-of-central-directory record not found. The file is not a valid ZIP/APK/XAPK/APKS, or it is truncated.');
  }
  let count = tv.getUint16(eocd + 10, true);
  let cdSize = tv.getUint32(eocd + 12, true);
  let cdOffset = tv.getUint32(eocd + 16, true);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (eocd < 20 || tv.getUint32(eocd - 20, true) !== SIG_Z64_LOC) {
      throw new ZipError('ZIP64 archive without a valid ZIP64 locator.');
    }
    const z64Pos = Number(tv.getBigUint64(eocd - 12, true));
    const z = view(await src.read(z64Pos, 56));
    if (z.getUint32(0, true) !== SIG_Z64_EOCD) throw new ZipError('ZIP64 end-of-central-directory record is corrupt.');
    count = Number(z.getBigUint64(32, true));
    cdSize = Number(z.getBigUint64(40, true));
    cdOffset = Number(z.getBigUint64(48, true));
  }

  if (cdOffset + cdSize > src.size) {
    throw new ZipError(`Central directory points outside the file (offset ${cdOffset}, size ${cdSize}, file ${src.size} bytes). The file is truncated.`);
  }

  const entries: EntryInfo[] = [];
  let pos = cdOffset;
  const end = cdOffset + cdSize;
  let carry: Uint8Array = new Uint8Array(0);
  for (;;) {
    if (pos < end) {
      const n = Math.min(CHUNK, end - pos);
      checkRange(pos, n, src.size);
      carry = concatBytes([carry, await src.read(pos, n)]);
      pos += n;
    }
    let off = 0;
    while (carry.length - off >= 46) {
      const v = new DataView(carry.buffer, carry.byteOffset + off, carry.length - off);
      if (v.getUint32(0, true) !== SIG_CD) {
        throw new ZipError(`Corrupt central directory: bad signature at record ${entries.length + 1}.`);
      }
      const recLen = 46 + v.getUint16(28, true) + v.getUint16(30, true) + v.getUint16(32, true);
      if (carry.length - off < recLen) break;
      entries.push(parseCdRecord(carry, off, v));
      off += recLen;
    }
    carry = carry.slice(off);
    onProgress?.(entries.length);
    if (pos >= end) {
      if (carry.length > 0) throw new ZipError('Central directory is truncated.');
      break;
    }
  }
  if (count !== 0xffff && entries.length !== count) {
    throw new ZipError(`Central directory lists ${count} entries but ${entries.length} were parsed. The archive may be corrupt.`);
  }
  return entries;
}

function parseCdRecord(bytes: Uint8Array, off: number, v: DataView): EntryInfo {
  const nameLen = v.getUint16(28, true);
  const extraLen = v.getUint16(30, true);
  let csize = v.getUint32(20, true);
  let usize = v.getUint32(24, true);
  let lho = v.getUint32(42, true);
  if (usize === 0xffffffff || csize === 0xffffffff || lho === 0xffffffff) {
    const ex = new DataView(bytes.buffer, bytes.byteOffset + off + 46 + nameLen, extraLen);
    for (let p = 0; p + 4 <= extraLen; ) {
      const id = ex.getUint16(p, true);
      const sz = ex.getUint16(p + 2, true);
      if (id === 0x0001) {
        let q = p + 4;
        if (usize === 0xffffffff) {
          usize = Number(ex.getBigUint64(q, true));
          q += 8;
        }
        if (csize === 0xffffffff) {
          csize = Number(ex.getBigUint64(q, true));
          q += 8;
        }
        if (lho === 0xffffffff) lho = Number(ex.getBigUint64(q, true));
        break;
      }
      p += 4 + sz;
    }
  }
  const name = utf8Decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen));
  return {
    name,
    method: v.getUint16(10, true),
    flags: v.getUint16(8, true),
    crc32: v.getUint32(16, true),
    compressedSize: csize,
    size: usize,
    localHeaderOffset: lho,
    dosTime: v.getUint16(12, true),
    dosDate: v.getUint16(14, true),
    versionMadeBy: v.getUint16(4, true),
    versionNeeded: v.getUint16(6, true),
    internalAttr: v.getUint16(36, true),
    externalAttr: v.getUint32(38, true),
    isDir: name.endsWith('/'),
  };
}

/* ---------------- Writing ---------------- */

export type PlanItem = { kind: 'copy'; entry: EntryInfo } | { kind: 'data'; name: string; data: Uint8Array };

/** Resources.arsc and native libraries are stored uncompressed (required / recommended by Android). */
export function shouldStore(name: string): boolean {
  return /\.(arsc|so)$/i.test(name);
}

export function buildPlan(archive: ZipArchive, overlay: Map<string, Uint8Array>, removed: Set<string>): PlanItem[] {
  const plan: PlanItem[] = [];
  const seen = new Set<string>();
  for (const e of archive.entries) {
    if (removed.has(e.name)) continue;
    seen.add(e.name);
    const ov = overlay.get(e.name);
    plan.push(ov ? { kind: 'data', name: e.name, data: ov } : { kind: 'copy', entry: e });
  }
  for (const [name, data] of overlay) {
    if (!seen.has(name) && !removed.has(name)) plan.push({ kind: 'data', name, data });
  }
  return plan;
}

export interface ZipSink {
  write(chunk: Uint8Array): Promise<void>;
}

interface OutRec {
  name: Uint8Array;
  method: number;
  flags: number;
  crc: number;
  csize: number;
  usize: number;
  time: number;
  date: number;
  vMade: number;
  vNeed: number;
  intAttr: number;
  extAttr: number;
  payload: Uint8Array | null;
  entry?: EntryInfo;
}

/** Writes a complete (non-ZIP64) archive to a streaming sink. Returns total bytes written. */
export async function writeZip(
  archive: ZipArchive,
  plan: PlanItem[],
  sink: ZipSink,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  if (plan.length > 0xfffe) throw new ZipError('More than 65534 entries: ZIP64 output is not supported.');
  const { time, date } = nowDos();
  const recs: OutRec[] = [];
  for (let i = 0; i < plan.length; i++) {
    const it = plan[i];
    onProgress?.(i, plan.length * 2);
    if (it.kind === 'copy') {
      const e = it.entry;
      if (e.flags & 0x1) throw new ZipError(`"${e.name}" is encrypted and cannot be repacked.`);
      recs.push({
        name: utf8Encoder.encode(e.name),
        method: e.method,
        flags: e.flags & ~0x0008,
        crc: e.crc32,
        csize: e.compressedSize,
        usize: e.size,
        time: e.dosTime,
        date: e.dosDate,
        vMade: e.versionMadeBy,
        vNeed: e.versionNeeded,
        intAttr: e.internalAttr,
        extAttr: e.externalAttr,
        payload: null,
        entry: e,
      });
    } else {
      const store = shouldStore(it.name);
      const payload = store ? it.data : await deflateRaw(it.data);
      recs.push({
        name: utf8Encoder.encode(it.name),
        method: store ? 0 : 8,
        flags: 0x0800,
        crc: crc32(it.data),
        csize: payload.length,
        usize: it.data.length,
        time,
        date,
        vMade: 20,
        vNeed: 20,
        intAttr: 0,
        extAttr: 0,
        payload,
      });
    }
  }

  let offset = 0;
  const cdParts: Uint8Array[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    onProgress?.(plan.length + i, plan.length * 2);
    if (offset > 0xfffffff0) throw new ZipError('Output exceeds 4 GiB: ZIP64 output is not supported yet.');
    const lho = offset;
    const lh = new Uint8Array(30 + r.name.length);
    const lv = view(lh);
    lv.setUint32(0, SIG_LFH, true);
    lv.setUint16(4, r.vNeed, true);
    lv.setUint16(6, r.flags, true);
    lv.setUint16(8, r.method, true);
    lv.setUint16(10, r.time, true);
    lv.setUint16(12, r.date, true);
    lv.setUint32(14, r.crc >>> 0, true);
    lv.setUint32(18, r.csize >>> 0, true);
    lv.setUint32(22, r.usize >>> 0, true);
    lv.setUint16(26, r.name.length, true);
    lv.setUint16(28, 0, true);
    lh.set(r.name, 30);
    await sink.write(lh);
    offset += lh.length;
    if (r.payload) {
      await sink.write(r.payload);
      offset += r.payload.length;
    } else if (r.entry) {
      const e = r.entry;
      const start = await archive.dataOffset(e);
      for (let p = 0; p < e.compressedSize; p += CHUNK) {
        const n = Math.min(CHUNK, e.compressedSize - p);
        await sink.write(await archive.source.read(start + p, n));
      }
      offset += e.compressedSize;
    }
    const cd = new Uint8Array(46 + r.name.length);
    const cv = view(cd);
    cv.setUint32(0, SIG_CD, true);
    cv.setUint16(4, r.vMade, true);
    cv.setUint16(6, r.vNeed, true);
    cv.setUint16(8, r.flags, true);
    cv.setUint16(10, r.method, true);
    cv.setUint16(12, r.time, true);
    cv.setUint16(14, r.date, true);
    cv.setUint32(16, r.crc >>> 0, true);
    cv.setUint32(20, r.csize >>> 0, true);
    cv.setUint32(24, r.usize >>> 0, true);
    cv.setUint16(28, r.name.length, true);
    cv.setUint16(36, r.intAttr, true);
    cv.setUint32(38, r.extAttr >>> 0, true);
    cv.setUint32(42, lho, true);
    cd.set(r.name, 46);
    cdParts.push(cd);
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const cd of cdParts) {
    await sink.write(cd);
    cdSize += cd.length;
  }
  const eocd = new Uint8Array(22);
  const ev = view(eocd);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(8, recs.length, true);
  ev.setUint16(10, recs.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  await sink.write(eocd);
  onProgress?.(plan.length * 2, plan.length * 2);
  return cdStart + cdSize + 22;
}
