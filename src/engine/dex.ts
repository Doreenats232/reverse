import { utf8Decoder, view } from './bytes';

/**
 * Lightweight DEX reader: header, string/type/method/class tables.
 * It indexes the file (classes, method refs, strings) without decoding bytecode.
 * Full smali conversion is delegated to baksmali (desktop).
 */

export class DexError extends Error {}

export interface DexClassInfo {
  descriptor: string;
  name: string;
  superName: string | null;
  sourceFile: string | null;
  access: number;
}

export interface DexIndex {
  version: string;
  fileSize: number;
  stringCount: number;
  methodCount: number;
  classes: DexClassInfo[];
  types: string[];
  methodRefs: { cls: string; name: string }[];
}

function readMutf8(b: Uint8Array, off: number): string {
  let p = off;
  while (p < b.length && b[p] & 0x80) p++; // skip ULEB128 utf16 length
  p++;
  const start = p;
  while (p < b.length && b[p] !== 0) p++;
  return utf8Decoder.decode(b.subarray(start, p));
}

export function descriptorToDotted(desc: string): string {
  if (desc.startsWith('L') && desc.endsWith(';')) return desc.slice(1, -1).replace(/\//g, '.');
  return desc;
}

export function parseDexIndex(b: Uint8Array): DexIndex {
  if (b.length < 112 || b[0] !== 0x64 || b[1] !== 0x65 || b[2] !== 0x78 || b[3] !== 0x0a) {
    throw new DexError('Not a DEX file (missing "dex\\n" magic).');
  }
  const v = view(b);
  const u32 = (o: number): number => {
    if (o + 4 > b.length) throw new DexError(`DEX table offset ${o} is past the end of the file (truncated?).`);
    return v.getUint32(o, true);
  };
  const version = String.fromCharCode(b[4], b[5], b[6]);
  const fileSize = u32(32);
  const strSize = u32(56);
  const strOff = u32(60);
  const typeSize = u32(64);
  const typeOff = u32(68);
  const methodSize = u32(88);
  const methodOff = u32(92);
  const classSize = u32(96);
  const classOff = u32(100);
  if (
    strOff + strSize * 4 > b.length ||
    typeOff + typeSize * 4 > b.length ||
    methodOff + methodSize * 8 > b.length ||
    classOff + classSize * 32 > b.length
  ) {
    throw new DexError('DEX index tables extend past the end of the file.');
  }

  const strings = new Array<string>(strSize);
  for (let i = 0; i < strSize; i++) strings[i] = readMutf8(b, u32(strOff + 4 * i));
  const types = new Array<string>(typeSize);
  for (let i = 0; i < typeSize; i++) types[i] = strings[u32(typeOff + 4 * i)] ?? '';

  const methodRefs: { cls: string; name: string }[] = [];
  for (let i = 0; i < methodSize; i++) {
    const base = methodOff + 8 * i;
    methodRefs.push({ cls: types[v.getUint16(base, true)] ?? '', name: strings[u32(base + 4)] ?? '' });
  }

  const classes: DexClassInfo[] = [];
  for (let i = 0; i < classSize; i++) {
    const base = classOff + 32 * i;
    const descriptor = types[u32(base)] ?? '';
    const access = u32(base + 4);
    const superIdx = u32(base + 8);
    const srcIdx = u32(base + 16);
    classes.push({
      descriptor,
      name: descriptorToDotted(descriptor),
      superName: superIdx === 0xffffffff ? null : types[superIdx] ?? null,
      sourceFile: srcIdx === 0xffffffff ? null : strings[srcIdx] ?? null,
      access,
    });
  }
  return { version, fileSize, stringCount: strSize, methodCount: methodSize, classes, types, methodRefs };
}
