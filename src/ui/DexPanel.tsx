import { useEffect, useMemo, useState } from 'react';
import { useProject, tabFor } from '../state/ProjectContext';
import { Btn, Empty, Input, Pill, VList } from './kit';
import { basename, errMsg, humanSize } from '../engine/bytes';
import { parseDexIndex, type DexIndex } from '../engine/dex';
import { API_RULES, descriptorToSmaliRel, type ApiRule } from '../engine/smali';
import { assembleFolder, decompileDex, folderForDex, importSmaliFiles } from '../engine/pipeline';
import { pickBytes } from '../engine/io';
import { pipelineDeps } from './deps';

/** DEX editor: index view, API compatibility per DEX, baksmali decompile, smali re-assembly and injection. */
export function DexPanel({ name }: { name: string }) {
  const p = useProject();
  const dexBase = basename(name);
  const ov = p.state.overlay.get(name);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [busyNote, setBusyNote] = useState('');

  useEffect(() => {
    let alive = true;
    setBytes(null);
    setLoadErr(null);
    p.loadEntry(name)
      .then((b) => alive && setBytes(b))
      .catch((e) => alive && setLoadErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, ov]);

  const parsed = useMemo<{ idx?: DexIndex; error?: string } | null>(() => {
    if (!bytes) return null;
    try {
      return { idx: parseDexIndex(bytes) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }, [bytes]);

  const idx = parsed?.idx;
  const classes = useMemo(() => {
    if (!idx) return [];
    const q = filter.trim().toLowerCase();
    return q ? idx.classes.filter((c) => c.name.toLowerCase().includes(q)) : idx.classes;
  }, [idx, filter]);

  const compat = useMemo<ApiRule[]>(() => {
    if (!idx) return [];
    return API_RULES.filter((r) =>
      r.method ? idx.methodRefs.some((m) => m.cls === r.cls && m.name === r.method) : idx.types.includes(r.cls),
    );
  }, [idx]);

  if (!p.session) return <Empty>Open an APK first.</Empty>;
  if (loadErr) return <Empty>{loadErr}</Empty>;
  if (!parsed) return <Empty>Reading {dexBase}…</Empty>;
  if (parsed.error || !idx) return <Empty>{dexBase} is not a readable DEX: {parsed.error}</Empty>;

  let folder = '';
  try {
    folder = folderForDex(dexBase);
  } catch {
    folder = '';
  }
  const root = p.session.smaliRoots[folder];
  const deps = pipelineDeps(p);

  const openClass = (desc: string) => {
    const key = `${folder}/${descriptorToSmaliRel(desc)}`;
    if (folder && p.smaliKeys().includes(key)) {
      p.openTab({ kind: 'smali', title: basename(key), path: key });
    } else {
      p.log('warn', 'dex', `No smali for ${desc} yet. ${p.bridge ? 'Decompile this DEX first.' : 'Import the smali folder first (Dex panel).'}`);
    }
  };

  const decompile = () => {
    if (!deps) return;
    p.run('Decompile DEX', async () => {
      setBusyNote('Decompiling…');
      await decompileDex(deps, dexBase, bytes ?? (await p.loadEntry(name)));
      p.openTab(tabFor(name));
    }).finally(() => setBusyNote(''));
  };

  const assemble = () => {
    if (!deps) return;
    p.run('Assemble DEX', async () => {
      const out = await assembleFolder(deps, folder);
      p.commit(`Inject ${dexBase} (smali rebuilt)`, (s) => {
        const m = new Map(s.overlay);
        m.set(name, out);
        return { ...s, overlay: m };
      });
      p.log('ok', 'dex', `${dexBase} rebuilt from smali (${humanSize(out.length)}) and injected into the APK overlay.`);
    });
  };

  const importFolder = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      p.run('Import smali', async () => {
        const m = await importSmaliFiles(files);
        p.updateSession({ baseline: m, smaliKeys: [...m.keys()].sort() });
        p.log('ok', 'smali', `Imported ${m.size} smali files from the selected folder.`);
      });
    });
    input.click();
  };

  const replaceDex = async () => {
    const picked = await pickBytes(['dex']);
    if (!picked) return;
    p.commit(`Replace ${dexBase}`, (s) => {
      const m = new Map(s.overlay);
      m.set(name, picked.bytes);
      return { ...s, overlay: m };
    });
    p.log('ok', 'dex', `Replaced ${dexBase} with ${picked.name} (${humanSize(picked.bytes.length)}).`);
  };

  const inSmali = p.smaliKeys().filter((k) => folder && k.startsWith(folder + '/')).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] bg-[#252526] px-3 py-2">
        <span className="font-mono text-[13px] text-[#9cdcfe]">{dexBase}</span>
        <Pill>dex {idx.version}</Pill>
        <Pill>{humanSize(bytes?.length ?? 0)}</Pill>
        <Pill>{idx.classes.length.toLocaleString()} classes</Pill>
        <Pill>{idx.methodCount.toLocaleString()} methods</Pill>
        <Pill>{inSmali.toLocaleString()} smali files</Pill>
        {ov && <Pill tone="warn">replaced</Pill>}
        <div className="ml-auto flex flex-wrap gap-1">
          {p.bridge ? (
            <>
              <Btn size="sm" variant="primary" onClick={decompile} disabled={!!busyNote}>
                {root ? 'Re-decompile (baksmali)' : 'Decompile (baksmali)'}
              </Btn>
              <Btn size="sm" onClick={assemble} disabled={!root}>
                Assemble &amp; inject
              </Btn>
            </>
          ) : (
            <Btn size="sm" variant="primary" onClick={importFolder}>
              Import smali folder…
            </Btn>
          )}
          <Btn size="sm" onClick={replaceDex}>
            Replace DEX…
          </Btn>
        </div>
      </div>
      {!p.bridge && (
        <div className="border-b border-[#2b2b2b] bg-[#2a2516] px-3 py-1.5 text-[12px] text-[#e5c07b]">
          Browser mode: decompiling and re-assembling DEX needs the desktop app. Import a smali folder to browse and edit smali here.
        </div>
      )}
      {compat.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] px-3 py-1.5 text-[12px]">
          <span className="text-[#bbbbbb]">Framework APIs referenced by this DEX:</span>
          {compat.map((r) => (
            <Pill key={r.cls + (r.method ?? '')} tone="warn">
              {r.note}
            </Pill>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 border-b border-[#2b2b2b] p-2">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter classes…" className="min-w-0 flex-1" />
        <span className="text-[11px] text-[#858585]">{classes.length.toLocaleString()} shown</span>
      </div>
      <div className="min-h-0 flex-1">
        {classes.length ? (
          <VList
            count={classes.length}
            rowHeight={22}
            renderRow={(i) => {
              const c = classes[i];
              return (
                <button onClick={() => openClass(c.descriptor)} className="flex h-full w-full items-center gap-3 px-2 text-left text-[12px] hover:bg-[#2a2d2e]">
                  <span className="truncate font-mono text-[#4ec9b0]">{c.name}</span>
                  {c.superName && <span className="ml-auto shrink-0 truncate text-[11px] text-[#858585]">extends {c.superName.slice(1, -1).replace(/\//g, '.')}</span>}
                </button>
              );
            }}
          />
        ) : (
          <Empty>No classes match.</Empty>
        )}
      </div>
    </div>
  );
}
