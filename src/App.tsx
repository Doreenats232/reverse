import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Bug, Folder, FileText, FolderOpen, GitCompare, Hammer, History, Package, Puzzle, Redo2, Save, Terminal, Undo2, Wand2, X } from 'lucide-react';
import {
  historyReducer,
  logStore,
  ProjectContext,
  tabFor,
  type Busy,
  type OpenTabArgs,
  type ProjectCtx,
  type Session,
  type SidebarView,
  type SmaliEdit,
  type SmaliHit,
} from './state/ProjectContext';
import { emptyState, type ByteSource, type LogLevel, type ProjectState, type Tab } from './types';
import { getBridge } from './engine/desktop';
import { nestedSource, ZipArchive } from './engine/zip';
import { fileSource } from './engine/source';
import { basename, base64ToBytes, bytesToBase64, errMsg, humanSize } from './engine/bytes';
import { copySourceTo, folderOf, joinPath, pickApk, pickText, relOf, saveText } from './engine/io';
import { ExplorerPanel } from './ui/ExplorerPanel';
import { SmaliEditor, SmaliSidebar } from './ui/SmaliPanel';
import { FileView } from './ui/FileView';
import { ManifestPanel } from './ui/ManifestPanel';
import { DexPanel } from './ui/DexPanel';
import { SoPanel } from './ui/SoPanel';
import { PatchPanel } from './ui/PatchPanel';
import { CrashPanel } from './ui/CrashPanel';
import { BuildPanel } from './ui/BuildPanel';
import { DiffPanel } from './ui/DiffPanel';
import { Console } from './ui/Console';
import { Welcome } from './ui/Welcome';
import { Btn, cx, Empty } from './ui/kit';

interface ProjectFile {
  format: string;
  version: number;
  apkName: string;
  apkSize: number;
  overlay?: Record<string, string>;
  removed?: string[];
  text?: Record<string, string>;
  smaliRemoved?: string[];
}

export default function App() {
  const bridge = useMemo(() => getBridge(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [hist, dispatch] = useReducer(historyReducer, { present: emptyState(), past: [], future: [] });
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState<SidebarView>('explorer');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [dragging, setDragging] = useState(false);

  // Refs give stable callbacks read the latest state without re-subscribing.
  const stateRef = useRef(hist.present);
  stateRef.current = hist.present;
  const histRef = useRef(hist);
  histRef.current = hist;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const saveFnRef = useRef<(() => void) | null>(null);

  const log = useCallback((level: LogLevel, source: string, text: string) => logStore.push(level, source, text), []);

  const commit = useCallback((label: string, fn: (s: ProjectState) => ProjectState) => dispatch({ type: 'commit', label, fn }), []);
  const resetState = useCallback((state: ProjectState) => dispatch({ type: 'reset', state }), []);

  const undo = useCallback(() => {
    const last = histRef.current.past[histRef.current.past.length - 1];
    if (!last) {
      log('info', 'history', 'Nothing to undo.');
      return;
    }
    dispatch({ type: 'undo' });
    log('info', 'history', `Undo: ${last.label}`);
  }, [log]);

  const redo = useCallback(() => {
    const nxt = histRef.current.future[0];
    if (!nxt) {
      log('info', 'history', 'Nothing to redo.');
      return;
    }
    dispatch({ type: 'redo' });
    log('info', 'history', `Redo: ${nxt.label}`);
  }, [log]);

  const run = useCallback(
    async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy({ label });
      try {
        return await fn();
      } catch (e) {
        log('error', label, errMsg(e));
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [log],
  );

  const openTab = useCallback((t: OpenTabArgs) => {
    const id = `${t.kind}:${t.path ?? ''}`;
    setTabs((prev) =>
      prev.some((x) => x.id === id)
        ? prev.map((x) => (x.id === id ? { ...x, focus: t.focus ?? x.focus } : x))
        : [...prev, { id, kind: t.kind, title: t.title, path: t.path, focus: t.focus }],
    );
    setActiveId(id);
  }, []);

  const closeTab = useCallback((id: string) => {
    const cur = tabsRef.current;
    const i = cur.findIndex((t) => t.id === id);
    if (i < 0) return;
    const next = cur.filter((t) => t.id !== id);
    setTabs(next);
    if (activeRef.current === id) setActiveId(next[Math.max(0, i - 1)]?.id ?? null);
  }, []);

  const setSaveHandler = useCallback((fn: (() => void) | null) => {
    saveFnRef.current = fn;
  }, []);

  const loadEntry = useCallback(async (name: string): Promise<Uint8Array> => {
    const sess = sessionRef.current;
    if (!sess) throw new Error('No APK is open.');
    const st = stateRef.current;
    const ov = st.overlay.get(name);
    if (ov) return ov;
    if (st.removed.has(name)) throw new Error(`${name} was deleted in this project.`);
    return sess.archive.extract(name);
  }, []);

  const updateSession = useCallback((patch: Partial<Session>) => {
    setSession((s) => (s ? { ...s, ...patch } : s));
    if (sessionRef.current) sessionRef.current = { ...sessionRef.current, ...patch };
  }, []);

  const smaliKeys = useCallback((): string[] => {
    const sess = sessionRef.current;
    if (!sess) return [];
    const st = stateRef.current;
    const set = new Set<string>(sess.smaliKeys);
    for (const k of st.text.keys()) set.add(k);
    for (const k of st.smaliRemoved) set.delete(k);
    return [...set].sort();
  }, []);

  const readSmali = useCallback(
    async (key: string): Promise<string> => {
      const t = stateRef.current.text.get(key);
      if (t !== undefined) return t;
      const sess = sessionRef.current;
      if (!sess) throw new Error('No APK is open.');
      const b = sess.baseline.get(key);
      if (b !== undefined) return b;
      const root = sess.smaliRoots[folderOf(key)];
      if (root && bridge) return bridge.readText(joinPath(root, relOf(key)));
      throw new Error(`Smali file is not loaded: ${key}. Decompile its DEX (desktop) or import the smali folder (browser).`);
    },
    [bridge],
  );

  const saveSmali = useCallback(
    (label: string, edits: SmaliEdit[]) => {
      const sess = sessionRef.current;
      const st = stateRef.current;
      if (sess) {
        for (const e of edits) if (!sess.origText.has(e.key) && !st.text.has(e.key)) sess.origText.set(e.key, e.before);
      }
      commit(label, (s) => {
        const text = new Map(s.text);
        const removed = new Set(s.smaliRemoved);
        for (const e of edits) {
          const target = e.newKey ?? e.key;
          if (target !== e.key) {
            text.delete(e.key);
            removed.add(e.key);
          }
          text.set(target, e.after);
          removed.delete(target);
        }
        return { ...s, text, smaliRemoved: removed };
      });
      log('ok', 'smali', `${label}: ${edits.length} file(s). Undo is available.`);
    },
    [commit, log],
  );

  const grepSmali = useCallback(
    async (re: RegExp, limit = 1000): Promise<SmaliHit[]> => {
      const sess = sessionRef.current;
      const out: SmaliHit[] = [];
      if (!sess) return out;
      const st = stateRef.current;
      const seen = new Set<string>();
      const scan = (key: string, text: string) => {
        const lines = text.split('\n');
        for (let i = 0; i < lines.length && out.length < limit; i++) {
          if (re.test(lines[i])) out.push({ key, line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
      };
      for (const [k, t] of st.text) {
        seen.add(k);
        if (!st.smaliRemoved.has(k)) scan(k, t);
      }
      if (bridge && Object.keys(sess.smaliRoots).length) {
        for (const [folder, root] of Object.entries(sess.smaliRoots)) {
          const hits = await bridge.grepFiles(root, re.source, re.flags.includes('i') ? 'i' : '', '.smali', limit);
          for (const h of hits) {
            const key = `${folder}/${h.file}`;
            if (seen.has(key) || st.smaliRemoved.has(key) || out.length >= limit) continue;
            out.push({ key, line: h.line, text: h.text.trim().slice(0, 200) });
          }
        }
      } else {
        for (const k of smaliKeys()) {
          if (seen.has(k) || st.smaliRemoved.has(k)) continue;
          const t = sess.baseline.get(k);
          if (t !== undefined) scan(k, t);
        }
      }
      return out;
    },
    [bridge, smaliKeys],
  );

  const openSource = useCallback(
    async (source: ByteSource, name: string, file?: File) => {
      const sess = await run(`Open ${name}`, async (): Promise<Session> => {
        setBusy({ label: `Reading ${name}…` });
        const archive = await ZipArchive.open(source, (n) => setBusy({ label: `Reading central directory… ${n.toLocaleString()} entries` }));
        let active = archive;
        let activeSource: ByteSource = source;
        let container: Session['container'];
        if (!archive.has('AndroidManifest.xml')) {
          const apks = archive.entries.filter((e) => /\.apk$/i.test(e.name));
          if (!apks.length) throw new Error(`${name} has no AndroidManifest.xml and no nested .apk files, so it is not an APK, XAPK or APKS.`);
          const base = apks.find((e) => /(^|\/)base\.apk$/i.test(e.name)) ?? [...apks].sort((a, b) => b.size - a.size)[0];
          setBusy({ label: `Opening base split ${base.name}…` });
          activeSource = await nestedSource(archive, base);
          active = await ZipArchive.open(activeSource);
          if (!active.has('AndroidManifest.xml')) throw new Error(`${base.name} has no AndroidManifest.xml.`);
          container = { archive, apks: apks.map((e) => e.name), base: base.name };
          log('info', 'open', `Container with ${apks.length} APK(s). Editing ${base.name}. All APKs are re-signed with one key on build.`);
        }
        let workdir: string | undefined;
        let backupPath: string | undefined;
        if (bridge) {
          workdir = await bridge.workspace(name);
          backupPath = joinPath(workdir, `original/${container ? basename(container.base) : name}`);
          const label = 'Backing up the original before any edit…';
          setBusy({ label, value: 0 });
          await copySourceTo(bridge, activeSource, backupPath, (d) => setBusy({ label, value: d / Math.max(1, activeSource.size) }));
          log('ok', 'backup', `Original copied to ${backupPath}`);
        }
        return {
          name,
          size: source.size,
          file,
          archive: active,
          container,
          origText: new Map(),
          baseline: new Map(),
          smaliKeys: [],
          smaliRoots: {},
          workdir,
          backupPath,
        };
      });
      if (!sess) return;
      setSession(sess);
      sessionRef.current = sess;
      resetState(emptyState());
      setTabs([]);
      setActiveId(null);
      openTab(tabFor('AndroidManifest.xml'));
      log('ok', 'open', `Opened ${name}: ${sess.archive.entries.length.toLocaleString()} entries${sess.container ? ' in the base split' : ''}.`);
    },
    [bridge, log, run, resetState, openTab],
  );

  const openPicker = useCallback(() => {
    pickApk()
      .then((picked) => (picked ? openSource(picked.source, picked.name, picked.file) : undefined))
      .catch((e) => log('error', 'open', errMsg(e)));
  }, [openSource, log]);

  const closeSession = () => {
    setSession(null);
    sessionRef.current = null;
    resetState(emptyState());
    setTabs([]);
    setActiveId(null);
    log('info', 'session', 'APK closed. Project changes were discarded; save the project first to keep them.');
  };

  const saveProject = () =>
    run('Save project', async () => {
      const sess = sessionRef.current;
      const st = stateRef.current;
      if (!sess) throw new Error('Open an APK before saving a project.');
      const overlay: Record<string, string> = {};
      for (const [k, v] of st.overlay) overlay[k] = bytesToBase64(v);
      const doc: ProjectFile & Record<string, unknown> = {
        format: 'apk-studio-project',
        version: 1,
        apkName: sess.name,
        apkSize: sess.size,
        savedAt: new Date().toISOString(),
        overlay,
        removed: [...st.removed],
        text: Object.fromEntries(st.text),
        smaliRemoved: [...st.smaliRemoved],
      };
      const saved = await saveText(`${sess.name.replace(/\.[^.]+$/, '')}.apkstudio.json`, JSON.stringify(doc));
      if (saved) log('ok', 'project', `Project saved: ${Object.keys(overlay).length} binary and ${st.text.size} smali change(s).`);
    });

  const loadProject = () =>
    run('Load project', async () => {
      const sess = sessionRef.current;
      if (!sess) throw new Error('Open the original APK first, then load the project file.');
      const picked = await pickText(['json']);
      if (!picked) return;
      const doc = JSON.parse(picked.text) as ProjectFile;
      if (doc.format !== 'apk-studio-project') throw new Error(`${picked.name} is not an APK Studio project.`);
      if (doc.apkSize !== sess.size || doc.apkName !== sess.name) {
        log('warn', 'project', `This project was saved for ${doc.apkName} (${humanSize(doc.apkSize)}). Check that it matches the open APK.`);
      }
      const st: ProjectState = {
        overlay: new Map(Object.entries(doc.overlay ?? {}).map(([k, v]): [string, Uint8Array] => [k, base64ToBytes(v)])),
        removed: new Set(doc.removed ?? []),
        text: new Map(Object.entries(doc.text ?? {}).map(([k, v]): [string, string] => [k, v])),
        smaliRemoved: new Set(doc.smaliRemoved ?? []),
      };
      resetState(st);
      log('ok', 'project', `Loaded ${picked.name}: ${st.overlay.size} binary and ${st.text.size} smali change(s). Undo history was reset to the loaded state.`);
    });

  // Keyboard shortcuts. Monaco keeps its own Ctrl+F/Ctrl+Z when focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const inMonaco = !!el?.closest?.('.monaco-editor');
      const inField = !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (!mod) return;
      if (k === 's') {
        if (inMonaco) return;
        e.preventDefault();
        if (saveFnRef.current) saveFnRef.current();
        else log('info', 'save', 'Nothing to save in this view.');
      } else if (k === 'o') {
        e.preventDefault();
        openPicker();
      } else if (k === 'f' && !inMonaco) {
        e.preventDefault();
        setSidebar('explorer');
        setSidebarOpen(true);
        requestAnimationFrame(() => document.getElementById('global-search')?.focus());
      } else if (k === 'z' && !e.shiftKey && !inMonaco && !inField) {
        e.preventDefault();
        undo();
      } else if (((k === 'z' && e.shiftKey) || k === 'y') && !inMonaco && !inField) {
        e.preventDefault();
        redo();
      } else if (k === 'w') {
        e.preventDefault();
        if (activeRef.current) closeTab(activeRef.current);
      } else if (k === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key === '`') {
        e.preventDefault();
        setConsoleOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, closeTab, log, openPicker]);

  // Desktop: forward tool output (except logcat, which has its own viewer) to the console.
  useEffect(() => {
    if (!bridge) return;
    return bridge.onLog((e) => {
      if (e.jobId.startsWith('logcat')) return;
      const level: LogLevel = e.stream === 'stderr' ? 'warn' : e.stream === 'system' ? 'info' : 'tool';
      logStore.push(level, e.jobId, e.line);
    });
  }, [bridge]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (!/\.(apk|xapk|apks|zip)$/i.test(f.name)) {
      log('warn', 'open', `${f.name} is not an APK, XAPK or APKS file.`);
      return;
    }
    void openSource(fileSource(f), f.name, f);
  };

  const ctx: ProjectCtx = {
    bridge,
    session,
    state: hist.present,
    past: hist.past,
    future: hist.future,
    commit,
    undo,
    redo,
    resetState,
    log,
    run,
    busy,
    setBusy,
    tabs,
    activeId,
    openTab,
    closeTab,
    setActive: setActiveId,
    setSaveHandler,
    sidebar,
    setSidebar,
    smaliKeys,
    readSmali,
    saveSmali,
    grepSmali,
    loadEntry,
    updateSession,
  };

  const active = tabs.find((t) => t.id === activeId) ?? null;
  const changeCount = hist.present.overlay.size + hist.present.removed.size + hist.present.text.size + hist.present.smaliRemoved.size;

  const renderTab = (t: Tab): ReactNode => {
    switch (t.kind) {
      case 'file':
        return <FileView path={t.path ?? ''} />;
      case 'smali':
        return <SmaliEditor path={t.path ?? ''} focus={t.focus} />;
      case 'manifest':
        return <ManifestPanel path={t.path ?? 'AndroidManifest.xml'} focus={t.focus} />;
      case 'dex':
        return <DexPanel name={t.path ?? ''} />;
      case 'so':
        return <SoPanel path={t.path ?? ''} focus={t.focus} />;
      case 'patches':
        return <PatchPanel />;
      case 'crash':
        return <CrashPanel />;
      case 'build':
        return <BuildPanel />;
      case 'diff':
        return <DiffPanel />;
    }
  };

  const toolButtons: { icon: ReactNode; title: string; onClick: () => void; on?: boolean; needsApk?: boolean }[] = [
    { icon: <Folder size={18} />, title: 'Explorer', on: sidebarOpen && sidebar === 'explorer', onClick: () => { setSidebar('explorer'); setSidebarOpen(true); } },
    { icon: <Puzzle size={18} />, title: 'Smali', on: sidebarOpen && sidebar === 'smali', onClick: () => { setSidebar('smali'); setSidebarOpen(true); } },
    { icon: <History size={18} />, title: 'History', on: sidebarOpen && sidebar === 'history', onClick: () => { setSidebar('history'); setSidebarOpen(true); } },
    { icon: <FileText size={18} />, title: 'Manifest & resources', needsApk: true, onClick: () => openTab({ kind: 'manifest', title: 'AndroidManifest.xml', path: 'AndroidManifest.xml', focus: 'manifest' }) },
    { icon: <Wand2 size={18} />, title: 'One-click patches', onClick: () => openTab({ kind: 'patches', title: 'Patches' }) },
    { icon: <Bug size={18} />, title: 'Crash log helper', onClick: () => openTab({ kind: 'crash', title: 'Crash helper' }) },
    { icon: <Hammer size={18} />, title: 'Build and Sign', needsApk: true, onClick: () => openTab({ kind: 'build', title: 'Build & Sign' }) },
    { icon: <GitCompare size={18} />, title: 'Diff & history', onClick: () => openTab({ kind: 'diff', title: 'Diff' }) },
  ];

  return (
    <ProjectContext.Provider value={ctx}>
      <div
        className="flex h-full flex-col bg-[#1e1e1e] text-[#cccccc]"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <header className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[#2b2b2b] bg-[#3c3c3c] px-3">
          <div className="mr-2 flex items-center gap-2">
            <Package size={16} className="text-[#75beff]" />
            <span className="text-[13px] font-semibold text-[#e6e6e6]">APK Studio Pro</span>
          </div>
          <Btn size="sm" variant="ghost" onClick={openPicker} title="Open (Ctrl+O)">
            <FolderOpen size={14} /> Open
          </Btn>
          <Btn size="sm" variant="ghost" onClick={() => void loadProject()} disabled={!session} title="Load a saved project file">
            Load project
          </Btn>
          <Btn size="sm" variant="ghost" onClick={() => void saveProject()} disabled={!session} title="Save project file">
            <Save size={14} /> Save project
          </Btn>
          <span className="mx-1 h-5 w-px bg-[#555]" />
          <Btn size="sm" variant="ghost" onClick={undo} disabled={!hist.past.length} title="Undo (Ctrl+Z)">
            <Undo2 size={14} />
          </Btn>
          <Btn size="sm" variant="ghost" onClick={redo} disabled={!hist.future.length} title="Redo (Ctrl+Shift+Z)">
            <Redo2 size={14} />
          </Btn>
          <span className="mx-1 h-5 w-px bg-[#555]" />
          <Btn size="sm" variant="primary" onClick={() => openTab({ kind: 'build', title: 'Build & Sign' })} disabled={!session}>
            <Hammer size={14} /> Build and Sign
          </Btn>
          <div className="ml-auto flex items-center gap-2 text-[11px]">
            {session && (
              <Btn size="sm" variant="ghost" onClick={closeSession}>
                <X size={13} /> Close APK
              </Btn>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-[#2b2b2b] bg-[#333333] py-1.5">
            {toolButtons.map((b) => (
              <button
                key={b.title}
                title={b.title}
                onClick={b.onClick}
                disabled={b.needsApk && !session}
                className={cx(
                  'flex h-9 w-9 items-center justify-center rounded text-[#858585] hover:text-white disabled:opacity-30',
                  b.on && 'border-l-2 border-[#007acc] text-white',
                )}
              >
                {b.icon}
              </button>
            ))}
          </nav>

          {sidebarOpen && (
            <aside className="flex w-[300px] shrink-0 flex-col border-r border-[#2b2b2b] bg-[#252526]">
              <div className="flex h-8 shrink-0 items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wide text-[#bbbbbb]">
                <span>{sidebar === 'explorer' ? 'Explorer' : sidebar === 'smali' ? 'Smali' : 'History'}</span>
                <button onClick={() => setSidebarOpen(false)} className="text-[#858585] hover:text-white" title="Hide sidebar (Ctrl+B)">
                  <X size={13} />
                </button>
              </div>
              <div className="min-h-0 flex-1">
                {sidebar === 'explorer' && <ExplorerPanel />}
                {sidebar === 'smali' && <SmaliSidebar />}
                {sidebar === 'history' && <HistorySidebar past={hist.past} future={hist.future} onUndo={undo} onRedo={redo} onDiff={() => openTab({ kind: 'diff', title: 'Diff' })} />}
              </div>
            </aside>
          )}

          <main className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-9 shrink-0 items-end overflow-x-auto border-b border-[#2b2b2b] bg-[#252526]">
              {tabs.map((t) => (
                <div
                  key={t.id}
                  onClick={() => setActiveId(t.id)}
                  className={cx(
                    'group flex h-9 cursor-pointer items-center gap-2 border-r border-[#2b2b2b] px-3 text-[12px] whitespace-nowrap',
                    t.id === activeId ? 'bg-[#1e1e1e] text-white border-t-2 border-t-[#007acc]' : 'bg-[#2d2d2d] text-[#9d9d9d] hover:text-white',
                  )}
                  title={t.path ?? t.title}
                >
                  <span>{t.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(t.id);
                    }}
                    className="rounded p-0.5 opacity-60 hover:bg-[#444] hover:opacity-100"
                    title="Close (Ctrl+W)"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
            <div className="min-h-0 flex-1">
              {active ? (
                <div key={active.id} className="h-full">
                  {renderTab(active)}
                </div>
              ) : !session ? (
                <Welcome
                  desktop={!!bridge}
                  onOpen={openPicker}
                  onLoadProject={() => void loadProject()}
                  onCrash={() => openTab({ kind: 'crash', title: 'Crash helper' })}
                />
              ) : (
                <Empty>Pick a file in the Explorer, or use the activity bar to open the manifest, patches, build, or diff tools.</Empty>
              )}
            </div>
            {consoleOpen && (
              <div className="h-[230px] shrink-0 border-t border-[#2b2b2b]">
                <Console />
              </div>
            )}
          </main>
        </div>

        <footer className="flex h-6 shrink-0 items-center gap-4 bg-[#007acc] px-3 text-[11px] text-white">
          <span className="truncate">
            {session ? `${session.name} · ${humanSize(session.size)}${session.container ? ` · base of ${session.container.apks.length} APKs` : ''}` : 'No APK open'}
          </span>
          {changeCount > 0 && <span>● {changeCount} change(s)</span>}
          {busy && (
            <span className="flex min-w-0 items-center gap-2">
              <span className="animate-pulse">⟳</span>
              <span className="truncate">{busy.label}</span>
              {busy.value !== undefined && (
                <span className="h-1.5 w-40 shrink-0 overflow-hidden rounded bg-white/30">
                  <span className="block h-full bg-white transition-[width]" style={{ width: `${Math.round(Math.min(1, busy.value) * 100)}%` }} />
                </span>
              )}
            </span>
          )}
          <button onClick={() => setConsoleOpen((v) => !v)} className="ml-auto flex items-center gap-1 hover:underline" title="Toggle output (Ctrl+`)">
            <Terminal size={12} /> Output
          </button>
          <span>{bridge ? `Desktop engine · ${bridge.platform}` : 'Browser mode'}</span>
        </footer>

        {dragging && <div className="pointer-events-none fixed inset-0 z-50 border-4 border-dashed border-[#007acc] bg-[#007acc]/10" />}
      </div>
    </ProjectContext.Provider>
  );
}

function HistorySidebar({
  past,
  future,
  onUndo,
  onRedo,
  onDiff,
}: {
  past: { label: string; time: number }[];
  future: { label: string; time: number }[];
  onUndo: () => void;
  onRedo: () => void;
  onDiff: () => void;
}) {
  const list = [...past].reverse();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex gap-1 border-b border-[#2b2b2b] p-2">
        <Btn size="sm" onClick={onUndo} disabled={!past.length}>
          Undo
        </Btn>
        <Btn size="sm" onClick={onRedo} disabled={!future.length}>
          Redo
        </Btn>
        <Btn size="sm" variant="primary" onClick={onDiff}>
          View diff
        </Btn>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {list.length === 0 && <div className="p-4 text-center text-[12px] text-[#858585]">Every edit is recorded here. Undo steps back through them.</div>}
        {list.map((h, i) => (
          <div key={i} className="flex items-center justify-between gap-2 border-b border-[#2b2b2b] px-3 py-1.5 text-[12px] hover:bg-[#2a2d2e]">
            <span className="truncate">{h.label}</span>
            <span className="shrink-0 text-[10px] text-[#858585]">{new Date(h.time).toLocaleTimeString()}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

