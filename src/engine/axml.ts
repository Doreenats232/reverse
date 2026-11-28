import { utf8Decoder, view } from './bytes';

/**
 * Android binary XML (AndroidManifest.xml) and resources.arsc string-pool codec.
 *
 * Edits keep the binary structure valid: string pools are rebuilt (indices of existing strings
 * are preserved, new strings are appended), attribute values are patched in place, and whole
 * element record ranges are copied or removed for permissions.
 */

export class AxmlError extends Error {}

const NONE = 0xffffffff;
const RES_STRING_POOL = 0x0001;
const RES_XML = 0x0003;
const RES_TABLE = 0x0002;
const RES_NS_START = 0x0100;
const RES_START = 0x0102;
const RES_END = 0x0103;

export interface StringPool {
  strings: string[];
  styleOffsets: number[];
  stylesRaw: Uint8Array;
}

function readUtf16(b: Uint8Array, p: number, len: number): string {
  const codes = new Array<number>(len);
  for (let i = 0; i < len; i++) codes[i] = b[p + 2 * i] | (b[p + 2 * i + 1] << 8);
  let s = '';
  for (let i = 0; i < codes.length; i += 8192) s += String.fromCharCode(...codes.slice(i, i + 8192));
  return s;
}

export function parseStringPool(b: Uint8Array, base: number): { pool: StringPool; size: number } {
  const v = view(b);
  const type = v.getUint16(base, true);
  if (type !== RES_STRING_POOL) {
    throw new AxmlError(`Expected a string pool chunk at offset ${base}, found type 0x${type.toString(16)}.`);
  }
  const headerSize = v.getUint16(base + 2, true);
  const size = v.getUint32(base + 4, true);
  const count = v.getUint32(base + 8, true);
  const styleCount = v.getUint32(base + 12, true);
  const flags = v.getUint32(base + 16, true);
  const stringsStart = v.getUint32(base + 20, true);
  const stylesStart = v.getUint32(base + 24, true);
  const utf8 = (flags & 0x100) !== 0;

  const strings = new Array<string>(count);
  for (let i = 0; i < count; i++) {
    let p = base + stringsStart + v.getUint32(base + headerSize + 4 * i, true);
    if (utf8) {
      let charLen = b[p++];
      if (charLen & 0x80) charLen = ((charLen & 0x7f) << 8) | b[p++];
      let byteLen = b[p++];
      if (byteLen & 0x80) byteLen = ((byteLen & 0x7f) << 8) | b[p++];
      strings[i] = utf8Decoder.decode(b.subarray(p, p + byteLen));
    } else {
      let len = v.getUint16(p, true);
      p += 2;
      if (len & 0x8000) {
        len = ((len & 0x7fff) << 16) | v.getUint16(p, true);
        p += 2;
      }
      strings[i] = readUtf16(b, p, len);
    }
  }
  const styleOffsets: number[] = [];
  for (let i = 0; i < styleCount; i++) styleOffsets.push(v.getUint32(base + headerSize + 4 * (count + i), true));
  const stylesRaw = styleCount > 0 ? b.slice(base + stylesStart, base + size) : new Uint8Array(0);
  return { pool: { strings, styleOffsets, stylesRaw }, size };
}

/** Encodes a pool as UTF-16 (always valid for both XML and resource tables). */
export function encodeStringPool(pool: StringPool): Uint8Array {
  const n = pool.strings.length;
  const sc = pool.styleOffsets.length;
  const headerSize = 28;
  const encoded = pool.strings.map((s) => {
    if (s.length > 0x7fff) throw new AxmlError('A string is longer than 32767 characters, which the binary format cannot store.');
    const out = new Uint8Array(2 + s.length * 2 + 2);
    const dv = view(out);
    dv.setUint16(0, s.length, true);
    for (let i = 0; i < s.length; i++) dv.setUint16(2 + 2 * i, s.charCodeAt(i), true);
    return out;
  });
  const offsets = new Uint32Array(n);
  let dataLen = 0;
  for (let i = 0; i < n; i++) {
    offsets[i] = dataLen;
    dataLen += encoded[i].length;
  }
  const stringsStart = headerSize + 4 * (n + sc);
  const dataEnd = stringsStart + dataLen;
  const align4 = (x: number) => (x + 3) & ~3;
  const stylesStart = align4(dataEnd);
  const total = sc > 0 ? align4(stylesStart + pool.stylesRaw.length) : align4(dataEnd);

  const out = new Uint8Array(total);
  const dv = view(out);
  dv.setUint16(0, RES_STRING_POOL, true);
  dv.setUint16(2, headerSize, true);
  dv.setUint32(4, total, true);
  dv.setUint32(8, n, true);
  dv.setUint32(12, sc, true);
  dv.setUint32(16, 0, true);
  dv.setUint32(20, stringsStart, true);
  dv.setUint32(24, sc > 0 ? stylesStart : 0, true);
  for (let i = 0; i < n; i++) dv.setUint32(headerSize + 4 * i, offsets[i], true);
  for (let i = 0; i < sc; i++) dv.setUint32(headerSize + 4 * (n + i), pool.styleOffsets[i] >>> 0, true);
  let p = stringsStart;
  for (const e of encoded) {
    out.set(e, p);
    p += e.length;
  }
  if (sc > 0) out.set(pool.stylesRaw, stylesStart);
  return out;
}

/* ---------------- Binary XML ---------------- */

export interface AxmlRecord {
  type: number;
  bytes: Uint8Array;
}

export interface AxmlDoc {
  pool: StringPool;
  records: AxmlRecord[];
}

export function parseAxml(b: Uint8Array): AxmlDoc {
  if (b.length < 16) throw new AxmlError('AndroidManifest.xml is too small to be binary XML.');
  const v = view(b);
  if (v.getUint16(0, true) !== RES_XML) {
    throw new AxmlError('The manifest is not binary XML (missing chunk type 0x0003). It may already be plain text, or the file is corrupt.');
  }
  const total = Math.min(v.getUint32(4, true), b.length);
  const headerSize = v.getUint16(2, true);
  const { pool, size } = parseStringPool(b, headerSize);
  const records: AxmlRecord[] = [];
  let p = headerSize + size;
  while (p + 8 <= total) {
    const sz = v.getUint32(p + 4, true);
    if (sz < 8 || p + sz > total) throw new AxmlError(`Corrupt binary XML chunk at offset ${p} (size ${sz}).`);
    records.push({ type: v.getUint16(p, true), bytes: b.slice(p, p + sz) });
    p += sz;
  }
  return { pool, records };
}

export function encodeAxml(doc: AxmlDoc): Uint8Array {
  const pool = encodeStringPool(doc.pool);
  const total = 8 + pool.length + doc.records.reduce((a, r) => a + r.bytes.length, 0);
  const out = new Uint8Array(total);
  const dv = view(out);
  dv.setUint16(0, RES_XML, true);
  dv.setUint16(2, 8, true);
  dv.setUint32(4, total, true);
  out.set(pool, 8);
  let p = 8 + pool.length;
  for (const r of doc.records) {
    out.set(r.bytes, p);
    p += r.bytes.length;
  }
  return out;
}

interface StartInfo {
  ns: number;
  name: number;
  attrBase: number;
  attrCount: number;
  attrSize: number;
}

function startInfo(bytes: Uint8Array): StartInfo {
  const v = view(bytes);
  return {
    ns: v.getUint32(16, true),
    name: v.getUint32(20, true),
    attrBase: 16 + v.getUint16(24, true),
    attrSize: v.getUint16(26, true) || 20,
    attrCount: v.getUint16(28, true),
  };
}

interface AttrView {
  index: number;
  ns: number;
  name: string;
  raw: number;
  dataType: number;
  data: number;
}

function readAttrs(pool: StringPool, bytes: Uint8Array): AttrView[] {
  const info = startInfo(bytes);
  const v = view(bytes);
  const out: AttrView[] = [];
  for (let i = 0; i < info.attrCount; i++) {
    const o = info.attrBase + i * info.attrSize;
    out.push({
      index: i,
      ns: v.getUint32(o, true),
      name: pool.strings[v.getUint32(o + 4, true)] ?? '',
      raw: v.getUint32(o + 8, true),
      dataType: v.getUint8(o + 15),
      data: v.getUint32(o + 16, true),
    });
  }
  return out;
}

function formatTyped(pool: StringPool, dataType: number, data: number): string {
  switch (dataType) {
    case 0x01:
      return `@0x${data.toString(16).padStart(8, '0')}`;
    case 0x02:
      return `?0x${data.toString(16).padStart(8, '0')}`;
    case 0x03:
      return pool.strings[data] ?? '';
    case 0x04: {
      const f = new Float32Array(new Uint32Array([data]).buffer)[0];
      return String(f);
    }
    case 0x10:
      return String(data | 0);
    case 0x11:
      return `0x${(data >>> 0).toString(16)}`;
    case 0x12:
      return data ? 'true' : 'false';
    case 0x1c:
    case 0x1d:
    case 0x1e:
    case 0x1f:
      return `#${(data >>> 0).toString(16).padStart(8, '0')}`;
    default:
      return `0x${(data >>> 0).toString(16)}`;
  }
}

function attrValue(pool: StringPool, a: AttrView): string {
  return a.raw !== NONE ? pool.strings[a.raw] ?? '' : formatTyped(pool, a.dataType, a.data);
}

function findStart(doc: { pool: StringPool; records: AxmlRecord[] }, tag: string, from = 0): number {
  for (let i = from; i < doc.records.length; i++) {
    const r = doc.records[i];
    if (r.type === RES_START && doc.pool.strings[startInfo(r.bytes).name] === tag) return i;
  }
  return -1;
}

function findEnd(records: AxmlRecord[], s: number): number {
  let depth = 0;
  for (let i = s + 1; i < records.length; i++) {
    if (records[i].type === RES_START) depth++;
    else if (records[i].type === RES_END) {
      if (depth === 0) return i;
      depth--;
    }
  }
  throw new AxmlError(`Element at record ${s} has no matching end tag.`);
}

function attrOf(pool: StringPool, bytes: Uint8Array, name: string): string | undefined {
  const a = readAttrs(pool, bytes).find((x) => x.name === name);
  return a ? attrValue(pool, a) : undefined;
}

function addString(pool: StringPool, s: string): number {
  const i = pool.strings.indexOf(s);
  if (i >= 0) return i;
  pool.strings.push(s);
  return pool.strings.length - 1;
}

/** Returns a copy of the element record with one attribute replaced. */
function patchAttr(pool: StringPool, bytes: Uint8Array, tag: string, attrName: string, value: string | number): Uint8Array {
  const out = new Uint8Array(bytes);
  const info = startInfo(out);
  const v = view(out);
  const a = readAttrs(pool, out).find((x) => x.name === attrName);
  if (!a) {
    throw new AxmlError(
      `<${tag}> has no "${attrName}" attribute to edit. Adding new attributes to binary XML needs a resource-ID map; set it in the desktop app (apktool) instead.`,
    );
  }
  const o = info.attrBase + a.index * info.attrSize;
  if (typeof value === 'string') {
    const si = addString(pool, value);
    v.setUint32(o + 8, si, true);
    v.setUint16(o + 12, 8, true);
    v.setUint8(o + 14, 0);
    v.setUint8(o + 15, 0x03);
    v.setUint32(o + 16, si, true);
  } else {
    v.setUint32(o + 8, NONE, true);
    v.setUint16(o + 12, 8, true);
    v.setUint8(o + 14, 0);
    v.setUint8(o + 15, 0x10);
    v.setUint32(o + 16, value >>> 0, true);
  }
  return out;
}

/** Renders the binary XML as indented plain text (read-only preview and diff source). */
export function axmlToText(doc: AxmlDoc): string {
  const S = doc.pool.strings;
  const nsDecl: [string, string][] = [];
  interface Node {
    tag: string;
    attrs: string[];
    children: Node[];
  }
  const root: Node = { tag: '', attrs: [], children: [] };
  const stack: Node[] = [root];
  for (const r of doc.records) {
    if (r.type === RES_NS_START) {
      const v = view(r.bytes);
      nsDecl.push([S[v.getUint32(16, true)] ?? '', S[v.getUint32(20, true)] ?? '']);
    } else if (r.type === RES_START) {
      const info = startInfo(r.bytes);
      const prefixOf = new Map(nsDecl.map(([p, u]) => [u, p]));
      const attrs = readAttrs(doc.pool, r.bytes).map((a) => {
        const q = a.ns === NONE ? a.name : `${prefixOf.get(S[a.ns] ?? '') ?? 'ns'}:${a.name}`;
        return `${q}="${escapeXml(attrValue(doc.pool, a))}"`;
      });
      const node: Node = { tag: S[info.name] ?? '?', attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else if (r.type === RES_END) {
      if (stack.length > 1) stack.pop();
    }
  }
  const decl = nsDecl.map(([p, u]) => ` xmlns:${p}="${escapeXml(u)}"`).join('');
  const lines: string[] = ['<?xml version="1.0" encoding="utf-8"?>'];
  const emit = (n: Node, depth: number, first: boolean) => {
    const ind = '    '.repeat(depth);
    const extra = first ? decl : '';
    const open = `${ind}<${n.tag}${extra}${n.attrs.length ? ' ' + n.attrs.join(' ') : ''}`;
    if (n.children.length === 0) lines.push(`${open} />`);
    else {
      lines.push(`${open}>`);
      n.children.forEach((c) => emit(c, depth + 1, false));
      lines.push(`${ind}</${n.tag}>`);
    }
  };
  if (root.children.length) emit(root.children[0], 0, true);
  return lines.join('\n') + '\n';
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface ManifestSummary {
  packageName: string;
  versionCode: string;
  versionName: string;
  minSdk: string;
  targetSdk: string;
  label: string;
  permissions: string[];
}

function permissionName(pool: StringPool, bytes: Uint8Array): string | undefined {
  return attrOf(pool, bytes, 'name');
}

export function summarizeManifest(doc: AxmlDoc): ManifestSummary {
  const val = (tag: string, attr: string): string => {
    const i = findStart(doc, tag);
    if (i < 0) return '';
    return attrOf(doc.pool, doc.records[i].bytes, attr) ?? '';
  };
  const permissions: string[] = [];
  for (let i = findStart(doc, 'uses-permission'); i >= 0; i = findStart(doc, 'uses-permission', i + 1)) {
    const n = permissionName(doc.pool, doc.records[i].bytes);
    if (n) permissions.push(n);
  }
  return {
    packageName: val('manifest', 'package'),
    versionCode: val('manifest', 'versionCode'),
    versionName: val('manifest', 'versionName'),
    minSdk: val('uses-sdk', 'minSdkVersion'),
    targetSdk: val('uses-sdk', 'targetSdkVersion'),
    label: val('application', 'label'),
    permissions,
  };
}

/** Rewrites every string that equals or starts with the old package (component names, authorities, permissions). */
export function renamePackageInManifest(doc: AxmlDoc, oldPkg: string, newPkg: string): AxmlDoc {
  const strings = doc.pool.strings.map((s) =>
    s === oldPkg || s.startsWith(oldPkg + '.') ? newPkg + s.slice(oldPkg.length) : s,
  );
  return { pool: { ...doc.pool, strings }, records: doc.records };
}

export interface ManifestEdits {
  packageName?: string;
  versionCode?: number;
  versionName?: string;
  minSdk?: number;
  targetSdk?: number;
  label?: string;
  addPermissions?: string[];
  removePermissions?: string[];
}

/** Applies edits and returns a new document. Does not mutate the input. */
export function editManifest(doc: AxmlDoc, e: ManifestEdits): AxmlDoc {
  const pool: StringPool = { strings: [...doc.pool.strings], styleOffsets: doc.pool.styleOffsets, stylesRaw: doc.pool.stylesRaw };
  const d: AxmlDoc = { pool, records: doc.records.map((r) => ({ type: r.type, bytes: r.bytes })) };

  const setOn = (tag: string, attr: string, value: string | number | undefined) => {
    if (value === undefined) return;
    const idx = findStart(d, tag);
    if (idx < 0) throw new AxmlError(`The manifest has no <${tag}> element to edit.`);
    d.records[idx] = { type: RES_START, bytes: patchAttr(pool, d.records[idx].bytes, tag, attr, value) };
  };
  setOn('manifest', 'package', e.packageName);
  setOn('manifest', 'versionCode', e.versionCode);
  setOn('manifest', 'versionName', e.versionName);
  setOn('uses-sdk', 'minSdkVersion', e.minSdk);
  setOn('uses-sdk', 'targetSdkVersion', e.targetSdk);
  setOn('application', 'label', e.label);

  for (const p of e.removePermissions ?? []) {
    const idxs: number[] = [];
    for (let i = findStart(d, 'uses-permission'); i >= 0; i = findStart(d, 'uses-permission', i + 1)) {
      if (permissionName(pool, d.records[i].bytes) === p) idxs.push(i);
    }
    for (const s of idxs.reverse()) {
      const end = findEnd(d.records, s);
      d.records.splice(s, end - s + 1);
    }
  }

  for (const p of e.addPermissions ?? []) {
    let exists = false;
    let first = -1;
    for (let i = findStart(d, 'uses-permission'); i >= 0; i = findStart(d, 'uses-permission', i + 1)) {
      if (first < 0) first = i;
      if (permissionName(pool, d.records[i].bytes) === p) exists = true;
    }
    if (exists) continue;
    if (first < 0) throw new AxmlError('The manifest has no <uses-permission> element to copy from.');
    const end = findEnd(d.records, first);
    const chunk: AxmlRecord[] = d.records.slice(first, end + 1).map((r) => ({ type: r.type, bytes: new Uint8Array(r.bytes) }));
    chunk[0].bytes = patchAttr(pool, chunk[0].bytes, 'uses-permission', 'name', p);
    d.records.splice(end + 1, 0, ...chunk);
  }
  return d;
}

/* ---------------- resources.arsc (global string pool) ---------------- */

export interface ArscDoc {
  header: Uint8Array;
  pool: StringPool;
  tail: Uint8Array;
}

export function parseArsc(b: Uint8Array): ArscDoc {
  const v = view(b);
  if (b.length < 12 || v.getUint16(0, true) !== RES_TABLE) {
    throw new AxmlError('resources.arsc is not a valid resource table (expected chunk type 0x0002).');
  }
  const headerSize = v.getUint16(2, true);
  const { pool, size } = parseStringPool(b, headerSize);
  return { header: b.slice(0, headerSize), pool, tail: b.slice(headerSize + size) };
}

export function encodeArsc(doc: ArscDoc): Uint8Array {
  const pb = encodeStringPool(doc.pool);
  const total = doc.header.length + pb.length + doc.tail.length;
  const out = new Uint8Array(total);
  out.set(doc.header, 0);
  out.set(pb, doc.header.length);
  out.set(doc.tail, doc.header.length + pb.length);
  view(out).setUint32(4, total, true);
  return out;
}

export function setArscString(doc: ArscDoc, index: number, value: string): ArscDoc {
  if (index < 0 || index >= doc.pool.strings.length) throw new AxmlError(`String index ${index} is out of range.`);
  const strings = [...doc.pool.strings];
  strings[index] = value;
  return { ...doc, pool: { ...doc.pool, strings } };
}
