import { useEffect, useMemo, useState } from 'react';
import { useProject } from '../state/ProjectContext';
import { Btn, Empty, HexView, Input, Panel, Pill, VList, cx } from './kit';
import { errMsg, hex, humanSize, toHex } from '../engine/bytes';
import { arm64Xrefs, extractStrings, offsetToVaddr, parseElf, vaddrToOffset, type ElfInfo } from '../engine/elf';
import { assemble, disassemble, nopFill, PRESETS, type Arch, type Insn } from '../engine/asm';

type SoView = 'overview' | 'symbols' | 'strings' | 'hex' | 'disasm';

interface ParsedSo {
  info?: ElfInfo;
  error?: string;
}

function archOf(info: ElfInfo, addr?: number): Arch {
  if (info.arch === 'arm') return addr !== undefined && (addr & 1) ? 'thumb' : 'arm';
  if (info.arch === 'arm64') return 'arm64';
  if (info.arch === 'x86_64') return 'x86_64';
  return 'x86';
}

/** Native library editor: ELF overview, symbols + JNI, strings with xrefs, hex, disassembly, and patching. */
export function SoPanel({ path, focus }: { path: string; focus?: string }) {
  const p = useProject();
  const ov = p.state.overlay.get(path);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [view, setView] = useState<SoView>('symbols');
  const [filter, setFilter] = useState('');
  const [jniOnly, setJniOnly] = useState(false);
  const [strFilter, setStrFilter] = useState('');
  const [selString, setSelString] = useState<number>(-1);
  const [addrText, setAddrText] = useState('');
  const [insns, setInsns] = useState<Insn[] | null>(null);
  const [selInsn, setSelInsn] = useState(-1);
  const [asmSrc, setAsmSrc] = useState('');
  const [disErr, setDisErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setBytes(null);
    setLoadErr(null);
    p.loadEntry(path)
      .then((b) => alive && setBytes(b))
      .catch((e) => alive && setLoadErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ov]);

  const parsed = useMemo<ParsedSo | null>(() => {
    if (!bytes) return null;
    try {
      return { info: parseElf(bytes) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }, [bytes]);
  const info = parsed?.info;

  useEffect(() => {
    if (!focus) return;
    setView('symbols');
    setFilter(focus);
  }, [focus]);

  const strings = useMemo(() => (view === 'strings' && bytes ? extractStrings(bytes, 5, 20000) : []), [bytes, view]);
  const xrefs = useMemo(() => (view === 'strings' && bytes && info && info.arch === 'arm64' ? arm64Xrefs(bytes, info) : null), [bytes, info, view]);

  const symbols = useMemo(() => {
    if (!info) return [];
    const q = filter.trim().toLowerCase();
    return info.symbols.filter((s) => (!jniOnly || s.name.startsWith('Java_')) && (!q || s.name.toLowerCase().includes(q))).slice(0, 50000);
  }, [info, filter, jniOnly]);

  if (!p.session) return <Empty>Open an APK to inspect its native libraries.</Empty>;
  if (loadErr) return <Empty>{loadErr}</Empty>;
  if (!bytes) return <Empty>Loading {path}…</Empty>;
  if (!info) return <Empty>{path} is not a readable ELF: {parsed?.error}</Empty>;

  const applyPatch = (label: string, off: number, patch: Uint8Array) => {
    if (off + patch.length > bytes.length) throw new Error(`Patch at file offset ${hex(off)} runs past the end of the library.`);
    const nb = new Uint8Array(bytes);
    nb.set(patch, off);
    p.commit(label, (s) => {
      const m = new Map(s.overlay);
      m.set(path, nb);
      return { ...s, overlay: m };
    });
    p.log('ok', 'native', `${label}: ${patch.length} byte(s) at file offset ${hex(off)} (${toHex(patch)})`);
  };

  const patchSymbol = (name: string, value: number, size: number, mode: 'nop' | 'ret0' | 'retvoid') => {
    try {
      const arch = archOf(info, value);
      const va = arch === 'thumb' ? value & ~1 : value;
      const off = vaddrToOffset(info, va);
      if (off === null) throw new Error(`${name} is not backed by file data (it may be in .bss or undefined).`);
      const len = Math.min(size || 4, 4096);
      if (!size) p.log('warn', 'native', `${name} has no recorded size; patching only the first bytes.`);
      let patch: Uint8Array;
      if (mode === 'nop') patch = nopFill(arch, len);
      else {
        patch = nopFill(arch, len);
        const pre = mode === 'ret0' ? PRESETS[arch].ret0 : PRESETS[arch].retVoid;
        patch.set(pre.slice(0, len), 0);
      }
      applyPatch(`${mode === 'nop' ? 'NOP' : mode === 'ret0' ? 'return 0' : 'return void'} → ${name}`, off, patch);
    } catch (e) {
      p.log('error', 'native', errMsg(e));
    }
  };

  const disasmAt = async (addr: number) => {
    setDisErr(null);
    setSelInsn(-1);
    try {
      const thumb = info.arch === 'arm' && (addr & 1) === 1;
      const va = thumb ? addr & ~1 : addr;
      const off = vaddrToOffset(info, va);
      if (off === null) throw new Error(`Address ${hex(addr)} is not mapped to file data.`);
      const slice = bytes.subarray(off, Math.min(bytes.length, off + 2048));
      const arch = archOf(info, addr);
      setInsns(await disassemble(slice, va, arch, 256));
      setAddrText(hex(va, 1).replace(/^0x/, ''));
    } catch (e) {
      setDisErr(errMsg(e));
      setInsns(null);
    }
  };

  const assembleAtSelected = async () => {
    const ins = insns?.[selInsn];
    if (!ins) {
      p.log('warn', 'native', 'Select an instruction in the disassembly first.');
      return;
    }
    try {
      const arch = archOf(info, ins.address);
      const code = await assemble(asmSrc, ins.address, arch);
      const off = vaddrToOffset(info, ins.address);
      if (off === null) throw new Error('Selected instruction is not file-backed.');
      applyPatch(`Assemble "${asmSrc.trim().replace(/\s+/g, ' ').slice(0, 40)}" @ ${hex(ins.address)}`, off, code);
    } catch (e) {
      p.log('error', 'native', errMsg(e));
    }
  };

  const tabs: { id: SoView; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'symbols', label: `Symbols (${info.symbols.length.toLocaleString()})` },
    { id: 'strings', label: 'Strings & xrefs' },
    { id: 'hex', label: 'Hex' },
    { id: 'disasm', label: 'Disassembly' },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] bg-[#252526] px-3 py-1.5">
        <span className="font-mono text-[13px] text-[#9cdcfe]">{path.split('/').pop()}</span>
        <Pill>{info.machineName}</Pill>
        <Pill>{info.bits}-bit</Pill>
        <Pill>{info.kind}</Pill>
        <Pill>{humanSize(bytes.length)}</Pill>
        <Pill tone={info.jni.length ? 'info' : 'neutral'}>{info.jni.length} JNI exports</Pill>
        {ov && <Pill tone="warn">patched</Pill>}
        <div className="ml-auto flex gap-1">
          {tabs.map((t) => (
            <Btn key={t.id} size="sm" variant={view === t.id ? 'primary' : 'ghost'} onClick={() => setView(t.id)}>
              {t.label}
            </Btn>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {view === 'overview' && (
          <div className="grid h-full grid-cols-2 gap-3 overflow-auto p-3">
            <Panel title="ELF header">
              <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1 font-mono text-[12px]">
                <dt className="text-[#858585]">Machine</dt>
                <dd>{info.machineName} ({info.arch})</dd>
                <dt className="text-[#858585]">Type</dt>
                <dd>{info.kind}</dd>
                <dt className="text-[#858585]">Entry</dt>
                <dd>{hex(info.entry)}</dd>
                <dt className="text-[#858585]">Sections</dt>
                <dd>{info.sections.length}</dd>
                <dt className="text-[#858585]">Segments</dt>
                <dd>{info.segments.length}</dd>
                <dt className="text-[#858585]">Symbols</dt>
                <dd>{info.symbols.length.toLocaleString()}</dd>
              </dl>
              <div className="mt-3 max-h-[200px] overflow-auto">
                <table className="w-full font-mono text-[11px]">
                  <thead className="text-left text-[#858585]">
                    <tr>
                      <th>Type</th>
                      <th>Flags</th>
                      <th>VAddr</th>
                      <th>Offset</th>
                      <th>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {info.segments.map((s, i) => (
                      <tr key={i}>
                        <td className="text-[#c586c0]">{s.type}</td>
                        <td>{(s.flags & 4 ? 'R' : '-') + (s.flags & 2 ? 'W' : '-') + (s.flags & 1 ? 'X' : '-')}</td>
                        <td>{hex(s.vaddr, 8)}</td>
                        <td>{hex(s.offset, 6)}</td>
                        <td>{humanSize(s.filesz)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
            <Panel title="Sections" className="min-h-0">
              <div className="h-full min-h-[200px]">
                <VList
                  count={info.sections.length}
                  rowHeight={20}
                  renderRow={(i) => {
                    const s = info.sections[i];
                    return (
                      <div className="flex h-full items-center gap-3 font-mono text-[11px]">
                        <span className="w-[140px] truncate text-[#9cdcfe]">{s.name || '(none)'}</span>
                        <span className="w-[90px] text-[#c586c0]">{s.type}</span>
                        <span className="w-[90px]">{hex(s.addr, 8)}</span>
                        <span className="ml-auto">{humanSize(s.size)}</span>
                      </div>
                    );
                  }}
                />
              </div>
            </Panel>
          </div>
        )}

        {view === 'symbols' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 border-b border-[#2b2b2b] p-2">
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter symbols…" className="min-w-0 flex-1" />
              <label className="flex items-center gap-1 text-[12px] text-[#bbbbbb]">
                <input type="checkbox" checked={jniOnly} onChange={(e) => setJniOnly(e.target.checked)} /> JNI only
              </label>
              <span className="text-[11px] text-[#858585]">{symbols.length.toLocaleString()} shown</span>
            </div>
            <div className="min-h-0 flex-1">
              {symbols.length ? (
                <VList
                  count={symbols.length}
                  rowHeight={24}
                  renderRow={(i) => {
                    const s = symbols[i];
                    const isJni = s.name.startsWith('Java_');
                    return (
                      <div className={cx('flex h-full items-center gap-2 px-2 font-mono text-[12px] hover:bg-[#2a2d2e]', focus === s.name && 'bg-[#094771]')}>
                        <span className="w-[52px] shrink-0 text-[10px] text-[#858585]">{s.kind}</span>
                        <span className="w-[62px] shrink-0 text-[10px] text-[#858585]">{hex(s.value, 6)}</span>
                        {isJni && <Pill tone="info">JNI</Pill>}
                        <span className={cx('min-w-0 flex-1 truncate', isJni ? 'text-[#dcdcaa]' : 'text-[#cccccc]')} title={s.name}>
                          {s.name}
                        </span>
                        {s.kind === 'FUNC' || s.kind === 'IFUNC' ? (
                          <>
                            <Btn size="sm" onClick={() => { setView('disasm'); setAddrText(hex(s.value, 1).replace(/^0x/, '')); void disasmAt(s.value); }}>
                              Disasm
                            </Btn>
                            <Btn size="sm" onClick={() => patchSymbol(s.name, s.value, s.size, 'nop')}>NOP</Btn>
                            <Btn size="sm" onClick={() => patchSymbol(s.name, s.value, s.size, 'ret0')}>Return 0</Btn>
                            <Btn size="sm" onClick={() => patchSymbol(s.name, s.value, s.size, 'retvoid')}>Return void</Btn>
                          </>
                        ) : null}
                      </div>
                    );
                  }}
                />
              ) : (
                <Empty>No symbols match. Stripped libraries only expose JNI exports from the dynamic table.</Empty>
              )}
            </div>
          </div>
        )}

        {view === 'strings' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 border-b border-[#2b2b2b] p-2">
              <Input value={strFilter} onChange={(e) => setStrFilter(e.target.value)} placeholder="Search strings…" className="min-w-0 flex-1" />
              <span className="text-[11px] text-[#858585]">
                {info.arch === 'arm64' ? 'xrefs: ADRP+ADD and BL' : 'xref scanning is arm64-only'}
              </span>
            </div>
            <StringsView
              strings={strings}
              filter={strFilter}
              info={info}
              xrefs={xrefs}
              selected={selString}
              onSelect={setSelString}
              onDisasm={(addr) => {
                setView('disasm');
                setAddrText(hex(addr, 1).replace(/^0x/, ''));
                void disasmAt(addr);
              }}
            />
          </div>
        )}

        {view === 'hex' && <HexView bytes={bytes} />}

        {view === 'disasm' && (
          <div className="flex h-full min-h-0 flex-col">
            <form
              className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] p-2"
              onSubmit={(e) => {
                e.preventDefault();
                void disasmAt(parseInt(addrText.replace(/^0x/i, ''), 16));
              }}
            >
              <span className="text-[12px] text-[#bbbbbb]">Address</span>
              <Input value={addrText} onChange={(e) => setAddrText(e.target.value)} placeholder="hex vaddr, e.g. 1a2c4" className="w-40 font-mono" />
              <Btn size="sm" type="submit" variant="primary">
                Disassemble
              </Btn>
              <Pill>{archOf(info, insns?.[0]?.address)}</Pill>
              {disErr && <span className="text-[12px] text-[#f48771]">{disErr}</span>}
            </form>
            <div className="grid min-h-0 flex-1 grid-cols-[1fr_340px]">
              <div className="min-h-0">
                {insns ? (
                  <VList
                    count={insns.length}
                    rowHeight={20}
                    renderRow={(i) => {
                      const ins = insns[i];
                      return (
                        <button
                          onClick={() => setSelInsn(i)}
                          className={cx('flex h-full w-full items-center gap-3 px-2 text-left font-mono text-[12px] hover:bg-[#2a2d2e]', selInsn === i && 'bg-[#094771]')}
                        >
                          <span className="w-[90px] shrink-0 text-[#569cd6]">{hex(ins.address, 8)}</span>
                          <span className="w-[120px] shrink-0 text-[#858585]">{ins.bytes}</span>
                          <span className="truncate text-[#dcdcaa]">{ins.mnemonic}</span>
                          <span className="truncate text-[#cccccc]">{ins.ops}</span>
                        </button>
                      );
                    }}
                  />
                ) : (
                  <Empty>Enter an address (or pick a function in Symbols) to disassemble. Capstone runs as WebAssembly.</Empty>
                )}
              </div>
              <div className="flex flex-col gap-2 overflow-auto border-l border-[#2b2b2b] bg-[#252526] p-3">
                <span className="text-[11px] uppercase tracking-wide text-[#9da5b4]">Patch selected instruction</span>
                <span className="font-mono text-[12px] text-[#9cdcfe]">
                  {insns?.[selInsn] ? `${hex(insns[selInsn].address)}  ${insns[selInsn].text}` : 'No instruction selected'}
                </span>
                <textarea
                  value={asmSrc}
                  onChange={(e) => setAsmSrc(e.target.value)}
                  rows={5}
                  placeholder={info.arch === 'arm64' ? 'mov w0, #0\nret' : 'assembly (Keystone syntax)'}
                  className="rounded border border-[#3c3c3c] bg-[#1e1e1e] p-2 font-mono text-[12px] outline-none focus:border-[#007acc]"
                />
                <Btn variant="primary" onClick={assembleAtSelected} disabled={!asmSrc.trim() || selInsn < 0}>
                  Assemble &amp; patch here
                </Btn>
                <p className="text-[11px] text-[#858585]">Keystone assembles the text. The bytes are written into the library at the same file offset.</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StringsView({
  strings,
  filter,
  info,
  xrefs,
  selected,
  onSelect,
  onDisasm,
}: {
  strings: { offset: number; text: string }[];
  filter: string;
  info: ElfInfo;
  xrefs: Map<number, number[]> | null;
  selected: number;
  onSelect: (i: number) => void;
  onDisasm: (addr: number) => void;
}) {
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? strings.filter((s) => s.text.toLowerCase().includes(q)) : strings;
  }, [strings, filter]);
  const sel = selected >= 0 ? shown[selected] : undefined;
  const selAddr = sel ? offsetToVaddr(info, sel.offset) : null;
  const refs = selAddr !== null && xrefs ? xrefs.get(selAddr) ?? [] : [];
  return (
    <div className="grid h-full min-h-0 grid-rows-[1fr_180px]">
      <div className="min-h-0">
        {shown.length ? (
          <VList
            count={shown.length}
            rowHeight={20}
            renderRow={(i) => {
              const s = shown[i];
              const va = offsetToVaddr(info, s.offset);
              return (
                <button onClick={() => onSelect(i)} className={cx('flex h-full w-full items-center gap-3 px-2 text-left font-mono text-[12px] hover:bg-[#2a2d2e]', selected === i && 'bg-[#094771]')}>
                  <span className="w-[90px] shrink-0 text-[#858585]">{va !== null ? hex(va, 8) : `off ${hex(s.offset, 6)}`}</span>
                  <span className="truncate text-[#ce9178]">{s.text}</span>
                </button>
              );
            }}
          />
        ) : (
          <Empty>No strings match.</Empty>
        )}
      </div>
      <div className="flex min-h-0 flex-col gap-1 overflow-auto border-t border-[#2b2b2b] bg-[#252526] p-2 text-[12px]">
        {sel ? (
          <>
            <span className="font-mono text-[#9cdcfe]">
              {selAddr !== null ? hex(selAddr, 8) : 'not mapped'} · "{sel.text.slice(0, 120)}"
            </span>
            {!xrefs && <span className="text-[#858585]">Xref scanning runs for arm64 libraries.</span>}
            {xrefs && refs.length === 0 && <span className="text-[#858585]">No ADRP+ADD references found for this address.</span>}
            {refs.map((r) => (
              <div key={r} className="flex items-center gap-2">
                <span className="font-mono text-[#569cd6]">{hex(r, 8)}</span>
                <span className="text-[#858585]">references this string</span>
                <Btn size="sm" onClick={() => onDisasm(r)}>
                  Disassemble
                </Btn>
              </div>
            ))}
          </>
        ) : (
          <span className="text-[#858585]">Select a string to list its cross-references.</span>
        )}
      </div>
    </div>
  );
}

