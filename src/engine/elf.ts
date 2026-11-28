import { utf8Decoder, view } from './bytes';

/** ELF64/ELF32 little-endian parser: headers, sections, segments, symbols, JNI exports, strings, arm64 xrefs. */

export class ElfError extends Error {}

export type ElfArch = 'arm64' | 'arm' | 'x86_64' | 'x86' | 'unknown';

export interface ElfSection {
  index: number;
  name: string;
  type: string;
  flags: number;
  addr: number;
  offset: number;
  size: number;
  link: number;
}

export interface ElfSegment {
  type: string;
  flags: number;
  offset: number;
  vaddr: number;
  filesz: number;
  memsz: number;
}

export interface ElfSymbol {
  name: string;
  value: number;
  size: number;
  kind: string;
  bind: string;
  shndx: number;
  table: 'symtab' | 'dynsym';
}

export interface ElfInfo {
  bits: 32 | 64;
  machine: number;
  machineName: string;
  kind: string;
  entry: number;
  arch: ElfArch;
  sections: ElfSection[];
  segments: ElfSegment[];
  symbols: ElfSymbol[];
  jni: ElfSymbol[];
}

const MACHINES: Record<number, [string, ElfArch]> = {
  3: ['x86', 'x86'],
  40: ['ARM', 'arm'],
  62: ['x86-64', 'x86_64'],
  183: ['AArch64', 'arm64'],
};
const KINDS: Record<number, string> = { 1: 'REL', 2: 'EXEC', 3: 'DYN', 4: 'CORE' };
const SEC_TYPES: Record<number, string> = {
  0: 'NULL', 1: 'PROGBITS', 2: 'SYMTAB', 3: 'STRTAB', 4: 'RELA', 5: 'HASH', 6: 'DYNAMIC', 7: 'NOTE', 8: 'NOBITS',
  9: 'REL', 11: 'DYNSYM', 14: 'INIT_ARRAY', 15: 'FINI_ARRAY', 0x6ffffff6: 'GNU_HASH', 0x6ffffffe: 'VERNEED', 0x6fffffff: 'VERSYM',
};
const PT_TYPES: Record<number, string> = {
  0: 'NULL', 1: 'LOAD', 2: 'DYNAMIC', 3: 'INTERP', 4: 'NOTE', 6: 'PHDR', 7: 'TLS',
  0x6474e550: 'GNU_EH_FRAME', 0x6474e551: 'GNU_STACK', 0x6474e552: 'GNU_RELRO',
};
const SYM_KINDS = ['NOTYPE', 'OBJECT', 'FUNC', 'SECTION', 'FILE', 'COMMON', 'TLS'];
const SYM_BINDS = ['LOCAL', 'GLOBAL', 'WEAK'];

function cstr(b: Uint8Array, off: number, limit: number): string {
  let e = off;
  const lim = Math.min(b.length, limit, off + 512);
  while (e < lim && b[e] !== 0) e++;
  return utf8Decoder.decode(b.subarray(off, e));
}

export function parseElf(b: Uint8Array): ElfInfo {
  if (b.length < 52 || b[0] !== 0x7f || b[1] !== 0x45 || b[2] !== 0x4c || b[3] !== 0x46) {
    throw new ElfError('Not an ELF file (missing 0x7F "ELF" magic).');
  }
  if (b[4] !== 1 && b[4] !== 2) throw new ElfError(`Unknown ELF class ${b[4]}.`);
  if (b[5] !== 1) throw new ElfError('Big-endian ELF files are not supported.');
  const is64 = b[4] === 2;
  const v = view(b);
  const u16 = (o: number) => v.getUint16(o, true);
  const u32 = (o: number) => {
    if (o + 4 > b.length) throw new ElfError(`ELF table at offset ${o} is outside the file (truncated?).`);
    return v.getUint32(o, true);
  };
  const u64 = (o: number) => {
    if (o + 8 > b.length) throw new ElfError(`ELF table at offset ${o} is outside the file (truncated?).`);
    return Number(v.getBigUint64(o, true));
  };

  const kindId = u16(16);
  const machineId = u16(18);
  const [machineName, arch] = MACHINES[machineId] ?? [`machine ${machineId}`, 'unknown' as ElfArch];
  const entry = is64 ? u64(24) : u32(24);
  const phoff = is64 ? u64(32) : u32(28);
  const shoff = is64 ? u64(40) : u32(32);
  const phentsize = u16(is64 ? 54 : 42);
  const phnum = u16(is64 ? 56 : 44);
  const shentsize = u16(is64 ? 58 : 46);
  const shnum = u16(is64 ? 60 : 48);
  const shstrndx = u16(is64 ? 62 : 50);

  const segments: ElfSegment[] = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    const t = u32(o);
    const type = PT_TYPES[t] ?? `0x${t.toString(16)}`;
    if (is64) {
      segments.push({ type, flags: u32(o + 4), offset: u64(o + 8), vaddr: u64(o + 16), filesz: u64(o + 32), memsz: u64(o + 40) });
    } else {
      segments.push({ type, flags: u32(o + 24), offset: u32(o + 4), vaddr: u32(o + 8), filesz: u32(o + 16), memsz: u32(o + 20) });
    }
  }

  const raw: Omit<ElfSection, 'name'>[] & { nameOff: number }[] = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    if (is64) {
      raw.push({ nameOff: u32(o), type: SEC_TYPES[u32(o + 4)] ?? `0x${u32(o + 4).toString(16)}`, flags: u64(o + 8), addr: u64(o + 16), offset: u64(o + 24), size: u64(o + 32), link: u32(o + 40), index: i } as never);
    } else {
      raw.push({ nameOff: u32(o), type: SEC_TYPES[u32(o + 4)] ?? `0x${u32(o + 4).toString(16)}`, flags: u32(o + 8), addr: u32(o + 12), offset: u32(o + 16), size: u32(o + 20), link: u32(o + 24), index: i } as never);
    }
  }
  const shstr = raw[shstrndx];
  const sections: ElfSection[] = raw.map((s) => {
    const r = s as unknown as { nameOff: number; type: string; flags: number; addr: number; offset: number; size: number; link: number; index: number };
    return {
      index: r.index,
      name: shstr ? cstr(b, shstr.offset + r.nameOff, b.length) : '',
      type: r.type,
      flags: r.flags,
      addr: r.addr,
      offset: r.offset,
      size: r.size,
      link: r.link,
    };
  });

  const symbols: ElfSymbol[] = [];
  for (const s of sections) {
    if (s.type !== 'SYMTAB' && s.type !== 'DYNSYM') continue;
    const strtab = sections[s.link];
    if (!strtab) continue;
    const entSize = is64 ? 24 : 16;
    const count = Math.floor(s.size / entSize);
    const table = s.type === 'SYMTAB' ? 'symtab' : 'dynsym';
    for (let i = 1; i < Math.min(count, 400000); i++) {
      const o = s.offset + i * entSize;
      if (o + entSize > b.length) break;
      let nameOff: number, info: number, shndx: number, value: number, size: number;
      if (is64) {
        nameOff = u32(o);
        info = b[o + 4];
        shndx = u16(o + 6);
        value = u64(o + 8);
        size = u64(o + 16);
      } else {
        nameOff = u32(o);
        value = u32(o + 4);
        size = u32(o + 8);
        info = b[o + 12];
        shndx = u16(o + 14);
      }
      const name = cstr(b, strtab.offset + nameOff, strtab.offset + strtab.size);
      if (!name) continue;
      const t = info & 0xf;
      symbols.push({
        name,
        value,
        size,
        kind: t === 10 ? 'IFUNC' : SYM_KINDS[t] ?? `T${t}`,
        bind: SYM_BINDS[info >> 4] ?? `B${info >> 4}`,
        shndx,
        table,
      });
    }
  }

  const jniMap = new Map<string, ElfSymbol>();
  for (const s of symbols) {
    if (!s.name.startsWith('Java_') || s.shndx === 0 || s.value === 0) continue;
    const prev = jniMap.get(s.name);
    if (!prev || (s.table === 'dynsym' && prev.table !== 'dynsym')) jniMap.set(s.name, s);
  }

  return {
    bits: is64 ? 64 : 32,
    machine: machineId,
    machineName,
    kind: KINDS[kindId] ?? `type ${kindId}`,
    entry,
    arch,
    sections,
    segments,
    symbols,
    jni: [...jniMap.values()],
  };
}

export function vaddrToOffset(info: ElfInfo, va: number): number | null {
  for (const s of info.segments) {
    if (s.type === 'LOAD' && va >= s.vaddr && va < s.vaddr + s.filesz) return va - s.vaddr + s.offset;
  }
  return null;
}

export function offsetToVaddr(info: ElfInfo, off: number): number | null {
  for (const s of info.segments) {
    if (s.type === 'LOAD' && off >= s.offset && off < s.offset + s.filesz) return off - s.offset + s.vaddr;
  }
  return null;
}

export interface FoundString {
  offset: number;
  text: string;
}

/** Printable ASCII runs (like `strings`), capped for very large binaries. */
export function extractStrings(b: Uint8Array, minLen = 4, limit = 30000): FoundString[] {
  const out: FoundString[] = [];
  let start = -1;
  for (let i = 0; i <= b.length; i++) {
    const c = i < b.length ? b[i] : 0;
    const printable = (c >= 0x20 && c < 0x7f) || c === 0x09;
    if (printable) {
      if (start < 0) start = i;
    } else {
      if (start >= 0 && i - start >= minLen) {
        let s = '';
        for (let k = start; k < i && s.length < 512; k++) s += String.fromCharCode(b[k]);
        out.push({ offset: start, text: s });
        if (out.length >= limit) break;
      }
      start = -1;
    }
  }
  return out;
}

/**
 * arm64 cross-references: ADRP+ADD pairs (address-of data such as strings) and BL call sites.
 * Keys are target virtual addresses; values are the referencing instruction addresses.
 */
export function arm64Xrefs(b: Uint8Array, info: ElfInfo): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const add = (target: number, at: number) => {
    const arr = map.get(target);
    if (arr) {
      if (arr.length < 64) arr.push(at);
    } else map.set(target, [at]);
  };
  const v = view(b);
  let budget = 3_000_000;
  for (const s of info.sections) {
    if (!(s.flags & 0x4) || s.type === 'NOBITS' || s.size === 0) continue;
    const end = Math.min(s.offset + s.size, b.length - 4);
    for (let off = s.offset; off <= end && budget-- > 0; off += 4) {
      const ins = v.getUint32(off, true);
      const pc = offsetToVaddr(info, off);
      if (pc === null) continue;
      if ((ins & 0x9f000000) === 0x90000000) {
        // ADRP
        const rd = ins & 0x1f;
        let imm = (((ins >>> 5) & 0x7ffff) << 2) | ((ins >>> 29) & 3);
        if (imm & 0x100000) imm -= 0x200000;
        const page = Math.floor(pc / 4096) * 4096 + imm * 4096;
        if (off + 8 <= b.length) {
          const next = v.getUint32(off + 4, true);
          if ((next & 0x7f800000) === 0x11000000 && ((next >>> 5) & 0x1f) === rd) {
            let imm12 = (next >>> 10) & 0xfff;
            if ((next >>> 22) & 1) imm12 *= 4096;
            add(page + imm12, pc + 4);
          }
        }
      } else if ((ins & 0xfc000000) === 0x94000000) {
        // BL
        let imm26 = ins & 0x3ffffff;
        if (imm26 & 0x2000000) imm26 -= 0x4000000;
        add(pc + imm26 * 4, pc);
      }
    }
  }
  return map;
}
