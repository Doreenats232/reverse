import { useEffect, useMemo, useRef, useState } from 'react';
import { basename, errMsg } from '../engine/bytes';
import { useProject, type SmaliHit } from '../state/ProjectContext';
import { Btn, Empty, Input, Pill, VList } from './kit';
import { CodeEditor } from './CodeEditor';
import { smaliSearchRegex, stubMethodsWhere, type SmaliMode, type StubMode } from '../engine/smali';

/** Sidebar: every smali file in the workspace, plus search by class, method, or string. */
export function SmaliSidebar() {
  const p = useProject();
  const keys = useMemo(() => p.smaliKeys(), [p.state, p.session]); // eslint-disable-line react-hooks/exhaustive-deps
  const [filter, setFilter] = useState('');
  const [mode, setMode] = useState<SmaliMode>('all');
  const [results, setResults] = useState<SmaliHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? keys.filter((k) => k.toLowerCase().includes(q)) : keys;
  }, [keys, filter]);

  const runSearch = async () => {
    const q = filter.trim();
    if (!q) {
      setResults(null);
      return;
    }
    setSearching(true);
    const hits = await p.run('Search smali', () => p.grepSmali(smaliSearchRegex(q, mode), 500));
    setResults(hits ?? []);
    setSearching(false);
  };

  if (!p.session) return <Empty>Open an APK, then decompile a DEX to see its smali here.</Empty>;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        className="space-y-2 border-b border-[#2b2b2b] p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
      >
        <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-[#bbbbbb]">
          <span>Smali</span>
          <span className="normal-case text-[#858585]">{keys.length.toLocaleString()} files</span>
        </div>
        <Input id="global-search" value={filter} onChange={(e) => { setFilter(e.target.value); setResults(null); }} placeholder="Filter files, or search (Enter)" className="w-full" />
        <div className="flex gap-1">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as SmaliMode)}
            className="rounded border border-[#3c3c3c] bg-[#3c3c3c] px-1 py-1 text-[12px] text-[#e0e0e0] outline-none"
          >
            <option value="all">Anything</option>
            <option value="class">Class</option>
            <option value="method">Method</option>
            <option value="string">String constant</option>
          </select>
          <Btn size="sm" type="submit" variant="primary" disabled={searching}>
            {searching ? 'Searching…' : 'Search'}
          </Btn>
          {results && (
            <Btn size="sm" type="button" onClick={() => setResults(null)}>
              Clear
            </Btn>
          )}
        </div>
      </form>
      <div className="min-h-0 flex-1">
        {results ? (
          results.length ? (
            <VList
              count={results.length}
              rowHeight={38}
              renderRow={(i) => {
                const h = results[i];
                return (
                  <button
                    onClick={() => p.openTab({ kind: 'smali', title: basename(h.key), path: h.key, focus: String(h.line) })}
                    className="flex h-full w-full flex-col justify-center border-b border-[#2b2b2b] px-2 text-left hover:bg-[#2a2d2e]"
                  >
                    <span className="truncate text-[11px] text-[#75beff]">
                      {h.key}:{h.line}
                    </span>
                    <span className="truncate font-mono text-[12px] text-[#cccccc]">{h.text}</span>
                  </button>
                );
              }}
            />
          ) : (
            <Empty>No smali matches “{filter}”.</Empty>
          )
        ) : shown.length ? (
          <VList
            count={shown.length}
            rowHeight={22}
            renderRow={(i) => {
              const k = shown[i];
              const folder = k.slice(0, k.indexOf('/'));
              return (
                <button
                  onClick={() => p.openTab({ kind: 'smali', title: basename(k), path: k })}
                  className="flex h-full w-full items-center gap-2 px-2 text-left text-[12px] hover:bg-[#2a2d2e]"
                  title={k}
                >
                  <span className="shrink-0 text-[10px] text-[#858585]">{folder}</span>
                  <span className="truncate font-mono text-[#4ec9b0]">{k.slice(folder.length + 1)}</span>
                </button>
              );
            }}
          />
        ) : (
          <Empty>
            {p.bridge
              ? 'No smali yet. Open the DEX editor (Explorer → classes.dex) and press “Decompile (baksmali)”.'
              : 'No smali yet. Open the DEX editor and press “Import smali folder”.'}
          </Empty>
        )}
      </div>
    </div>
  );
}

/** Smali editor tab. Ctrl+S saves into the project (undoable). */
export function SmaliEditor({ path, focus }: { path: string; focus?: string }) {
  const p = useProject();
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [method, setMethod] = useState('');
  const [stubMode, setStubMode] = useState<StubMode>('zero');
  const lastSaved = useRef('');
  const textRef = useRef('');

  useEffect(() => {
    let alive = true;
    setText(null);
    setErr(null);
    p.readSmali(path)
      .then((t) => {
        if (!alive) return;
        lastSaved.current = t;
        textRef.current = t;
        setText(t);
        setDirty(false);
      })
      .catch((e) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  const save = (value?: string) => {
    const t = value ?? textRef.current;
    if (t === lastSaved.current) return;
    p.saveSmali(`Edit ${basename(path)}`, [{ key: path, before: lastSaved.current, after: t }]);
    lastSaved.current = t;
    setDirty(false);
  };

  useEffect(() => {
    p.setSaveHandler(() => save());
    return () => p.setSaveHandler(null);
  });

  const stubOne = () => {
    if (text === null || !method.trim()) return;
    const name = method.trim();
    const r = stubMethodsWhere(text, (n) => (n === name ? stubMode : null));
    if (!r.count) {
      p.log('warn', 'smali', `No method named "${name}" in ${basename(path)}. ${r.skipped.length ? 'It is abstract or native.' : ''}`);
      return;
    }
    textRef.current = r.text;
    setText(r.text);
    setDirty(r.text !== lastSaved.current);
    p.log('ok', 'smali', `Stubbed ${r.count} method(s) named ${name} (${stubMode}). Press Ctrl+S to save.`);
  };

  if (err) return <Empty>Cannot open {path}: {err}</Empty>;
  if (text === null) return <Empty>Loading {path}…</Empty>;

  const reveal = focus && /^\d+$/.test(focus) ? Number(focus) : undefined;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] bg-[#252526] px-3 py-1.5">
        <span className="truncate font-mono text-[12px] text-[#9cdcfe]" title={path}>
          {path}
        </span>
        {dirty && <Pill tone="warn">unsaved</Pill>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <input
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            placeholder="method name"
            className="w-32 rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-0.5 text-[12px] outline-none focus:border-[#007acc]"
          />
          <select
            value={stubMode}
            onChange={(e) => setStubMode(e.target.value as StubMode)}
            className="rounded border border-[#3c3c3c] bg-[#3c3c3c] px-1 py-0.5 text-[12px] outline-none"
          >
            <option value="zero">return 0 / null / false</option>
            <option value="one">return 1 / true</option>
            <option value="void">return void</option>
          </select>
          <Btn size="sm" onClick={stubOne} disabled={!method.trim()}>
            Stub method
          </Btn>
          <Btn size="sm" variant="primary" disabled={!dirty} onClick={() => save()}>
            Save (Ctrl+S)
          </Btn>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={text}
          language="smali"
          revealLine={reveal}
          onChange={(v) => {
            textRef.current = v;
            setDirty(v !== lastSaved.current);
          }}
          onSave={(v) => save(v)}
        />
      </div>
    </div>
  );
}
