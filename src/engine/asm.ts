import capstoneWasm from '../../node_modules/capstone-wasm/dist/capstone.wasm?url';
import keystoneWasm from '../../node_modules/keystone-wasm/dist/keystone.wasm?url';
import { toHex } from './bytes';

/**
 * Capstone (disassembler) and Keystone (assembler) compiled to WebAssembly.
 * Modules load lazily on first use, and the .wasm files are bundled into the app.
 */

export type Arch = 'arm64' | 'arm' | 'thumb' | 'x86_64' | 'x86';

export interface Insn {
  address: number;
  bytes: string;
  mnemonic: string;
  ops: string;
  text: string;
}

type CapMod = typeof import('capstone-wasm');
type KsMod = typeof import('keystone-wasm');

let capP: Promise<CapMod> | null = null;
let ksP: Promise<KsMod> | null = null;

function loadCap(): Promise<CapMod> {
  if (!capP) {
    capP = import('capstone-wasm')
      .then(async (m) => {
        await m.loadCapstone({ locateFile: () => capstoneWasm });
        return m;
      })
      .catch((e) => {
        capP = null;
        throw new Error(`Capstone (WASM) failed to load: ${e instanceof Error ? e.message : String(e)}`);
      });
  }
  return capP;
}

function loadKs(): Promise<KsMod> {
  if (!ksP) {
    ksP = import('keystone-wasm')
      .then(async (m) => {
        await m.loadKeystone({ locateFile: () => keystoneWasm });
        return m;
      })
      .catch((e) => {
        ksP = null;
        throw new Error(`Keystone (WASM) failed to load: ${e instanceof Error ? e.message : String(e)}`);
      });
  }
  return ksP;
}

export async function disassemble(bytes: Uint8Array, address: number, arch: Arch, count = 128): Promise<Insn[]> {
  const m = await loadCap();
  const C = m.Const;
  const [a, mode] =
    arch === 'arm64'
      ? [C.CS_ARCH_ARM64, C.CS_MODE_LITTLE_ENDIAN]
      : arch === 'arm'
        ? [C.CS_ARCH_ARM, C.CS_MODE_ARM]
        : arch === 'thumb'
          ? [C.CS_ARCH_ARM, C.CS_MODE_THUMB]
          : arch === 'x86_64'
            ? [C.CS_ARCH_X86, C.CS_MODE_64]
            : [C.CS_ARCH_X86, C.CS_MODE_32];
  const h = new m.Capstone(a, mode);
  try {
    return h.disasm(bytes, { address, count }).map((i: { address: number | bigint; bytes: Uint8Array; mnemonic: string; opStr: string }) => ({
      address: Number(i.address),
      bytes: toHex(i.bytes),
      mnemonic: i.mnemonic,
      ops: i.opStr,
      text: i.opStr ? `${i.mnemonic} ${i.opStr}` : i.mnemonic,
    }));
  } finally {
    h.close();
  }
}

export async function assemble(src: string, address: number, arch: Arch): Promise<Uint8Array> {
  const m = await loadKs();
  const K = m.Const;
  const [a, mode] =
    arch === 'arm64'
      ? [K.KS_ARCH_ARM64, K.KS_MODE_LITTLE_ENDIAN]
      : arch === 'thumb'
        ? [K.KS_ARCH_ARM, K.KS_MODE_THUMB]
        : arch === 'arm'
          ? [K.KS_ARCH_ARM, K.KS_MODE_ARM]
          : arch === 'x86_64'
            ? [K.KS_ARCH_X86, K.KS_MODE_64]
            : [K.KS_ARCH_X86, K.KS_MODE_32];
  const k = new m.Keystone(a, mode);
  try {
    const out = k.asm(src, { address });
    if (!out || out.length === 0) throw new Error(`Assembly produced no bytes for "${src}" (keystone error ${k.errNo()}).`);
    return out;
  } finally {
    k.close();
  }
}

/** Byte-exact function patches (no WASM needed). */
export const PRESETS: Record<Arch, { nop: number[]; ret0: number[]; retVoid: number[] }> = {
  arm64: { nop: [0x1f, 0x20, 0x03, 0xd5], ret0: [0x00, 0x00, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6], retVoid: [0xc0, 0x03, 0x5f, 0xd6] },
  arm: { nop: [0x00, 0x00, 0xa0, 0xe1], ret0: [0x00, 0x00, 0xa0, 0xe3, 0x1e, 0xff, 0x2f, 0xe1], retVoid: [0x1e, 0xff, 0x2f, 0xe1] },
  thumb: { nop: [0x00, 0xbf], ret0: [0x00, 0x20, 0x70, 0x47], retVoid: [0x70, 0x47] },
  x86_64: { nop: [0x90], ret0: [0x31, 0xc0, 0xc3], retVoid: [0xc3] },
  x86: { nop: [0x90], ret0: [0x31, 0xc0, 0xc3], retVoid: [0xc3] },
};

export function nopFill(arch: Arch, len: number): Uint8Array {
  const pat = PRESETS[arch].nop;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = pat[i % pat.length];
  return out;
}
