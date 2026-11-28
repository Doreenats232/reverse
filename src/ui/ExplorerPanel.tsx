import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FileText, Folder, FolderOpen, Search } from 'lucide-react';
import { tabFor, useProject } from '../state/ProjectContext';
import type { EntryInfo } from '../types';
import { Btn, Empty, Input, VList, cx } from './kit';
import { errMsg, humanSize } from '../engine/bytes';
import { searchContents, type ContentHit } from '../engine/search';
import SearchWorker from '../workers/search.worker?worker&inline';

interface Row {
  path: string;
  name: string;
  depth: number;
  isDir: boolean;
  size: number;
  open: boolean;
}

interface TNode {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  kids: Map<string, TNode>;
}

const EMPTY: EntryInfo[] = [];

function buildTree(entries: EntryInfo[]): TNode {
  const root: TNode = { name: '', path: '', isDir: true, size: 0, kids: new Map() };
  for (const e of entries) {
    const parts = e.name.split('/').filter(Boolean);
    let cur = root;
    let acc = '';
    parts.forEach((p, i) => {
      acc = acc ? `${acc}/${p}` : p;
      const last = i === parts.length - 1;
      let n = cur.kids.get(p);
      if (!n) {
        n = { name: p, path: acc, isDir: !last || e.isDir, size: 0, kids: new Map() };
        cur.kids.set(p, n);
      }
      if (last && !e.isDir) {
        n.isDir = false;
        n.size = e.size;
      }
      cur = n;
    });
  }
  return root;
}

function flatten(node: TNode, depth: number, expanded: Set<string>, out: Row[]) {
  const kids = [...node.kids.values()].sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  for (const k of kids) {
    const open = k.isDir && expanded.has(k.path);
    out.push({ path: k.path, name: k.name, depth, isDir: k.isDir, size: k.size, open });
    if (open) flatten(k, depth + 1, expanded, out);
  }
}

export function ExplorerPanel() {
  const p = useProject();
  const archive = p.session?.archive;
  const entries = archive?.entries ?? EMPTY;
  const [filter, setFilter] = useState('');
  const [mode, setMode] = useState<'names' | 'content'>('names');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const tree = useMemo(() => buildTree(entries), [entries]);
  const rows = useMemo<Row[]>(() => {
    const q = filter.trim().toLowerCase();
    if (q) {
      return entries
        .filter((e) => !e.isDir && e.name.toLowerCase().includes(q))
        .map((e) => ({ path: e.name, name: e.name, depth: 0, isDir: false, size: e.size, open: false }));
    }
    const out: Row[] = [];
    flatten(tree, 0, expanded, out);
    return out;
  }, [entries, tree, filter, expanded]);

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ContentHit[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const stopRef = useRef(false);
  const workerRef = useRef<Worker | null>(null);
  useEffect(() => () => workerRef.current?.terminate(), []);

  if (!p.session || !archive) {
    return <Empty>Open an APK, XAPK or APKS to browse its files. Only the ZIP central directory is read, so even 2 GB+ files open quickly.</Empty>;
  }

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const startSearch = (e: FormEvent) => {
    e.preventDefault();
    const sess = p.session;
    const q = query.trim();
    if (!sess || !q) return;
    setHits([]);
    setRunning(true);
    setProgress('Starting…');
    stopRef.current = false;
    if (sess.file) {
      const w = new SearchWorker();
      workerRef.current = w;
      w.onmessage = (ev: MessageEvent) => {
        const m = ev.data as { type: string; hit?: ContentHit; done?: number; total?: number; message?: string; name?: string };
        if (m.type === 'hit' && m.hit) {
          const h = m.hit;
          setHits((prev) => (prev.length < 2000 ? [...prev, h] : prev));
        } else if (m.type === 'progress') setProgress(`${m.done}/${m.total} files`);
        else if (m.type === 'warn') p.log('warn', 'search', `${m.name}: ${m.message}`);
        else if (m.type === 'done') {
          setRunning(false);
          setProgress(`${m.total} match(es)`);
          w.terminate();
          workerRef.current = null;
        } else if (m.type === 'error') {
          setRunning(false);
          p.log('error', 'search', m.message ?? 'Search failed.');
          w.terminate();
          workerRef.current = null;
        }
      };
      w.postMessage({ type: 'search', file: sess.file, query: q });
    } else {
      searchContents(sess.archive, q, {
        onHit: (h) => setHits((prev) => (prev.length < 2000 ? [...prev, h] : prev)),
        shouldStop: () => stopRef.current,
        onProgress: (d, t) => setProgress(`${d}/${t} files`),
        onError: (name, msg) => p.log('warn', 'search', `${name}: ${msg}`),
      })
        .then((n) => setProgress(`${n} match(es)`))
        .catch((err) => p.log('error', 'search', errMsg(err)))
        .finally(() => setRunning(false));
    }
  };

  const stopSearch = () => {
    stopRef.current = true;
    workerRef.current?.postMessage({ type: 'cancel' });
    workerRef.current?.terminate();
    workerRef.current = null;
    setRunning(false);
  };

  const mark = (name: string) => {
    if (p.state.removed.has(name)) return { t: 'D', c: 'text-[#f48771]' };
    if (p.state.overlay.has(name)) return { t: 'M', c: 'text-[#e5c07b]' };
    return null;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-[#2b2b2b] p-2">
        <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-[#bbbbbb]">
          <span className="truncate" title={p.session.name}>
            {p.session.name}
          </span>
          <span className="shrink-0 normal-case text-[#858585]">
            {entries.length.toLocaleString()} entries · {humanSize(archive.source.size)}
          </span>
        </div>
        <div className="flex gap-1">
          <Btn size="sm" variant={mode === 'names' ? 'primary' : 'default'} onClick={() => setMode('names')}>
            File names
          </Btn>
          <Btn size="sm" variant={mode === 'content' ? 'primary' : 'default'} onClick={() => setMode('content')}>
            File contents
          </Btn>
        </div>
        {mode === 'names' ? (
          <div className="relative">
            <Search size={13} className="absolute left-2 top-2 text-[#858585]" />
            <Input
              id="global-search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by file name (Ctrl+F)"
              className="w-full pl-7"
            />
          </div>
        ) : (
          <form onSubmit={startSearch} className="flex gap-1">
            <Input id="global-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Text to find in files…" className="min-w-0 flex-1" />
            {running ? (
              <Btn size="sm" variant="danger" type="button" onClick={stopSearch}>
                Stop
              </Btn>
            ) : (
              <Btn size="sm" variant="primary" type="submit">
                Find
              </Btn>
            )}
          </form>
        )}
        {mode === 'content' && (
          <div className="text-[11px] text-[#858585]">{progress || 'Searches text entries up to 4 MB, file by file, off the UI thread.'}</div>
        )}
      </div>

      <div className="min-h-0 flex-1">
        {mode === 'names' ? (
          rows.length ? (
            <VList
              count={rows.length}
              rowHeight={22}
              renderRow={(i) => {
                const r = rows[i];
                const m = mark(r.path);
                return (
                  <div
                    onClick={() => (r.isDir ? toggle(r.path) : p.openTab(tabFor(r.path)))}
                    className="flex h-full cursor-pointer items-center gap-1.5 pr-2 text-[13px] hover:bg-[#2a2d2e]"
                    style={{ paddingLeft: 8 + r.depth * 12 }}
                    title={r.path}
                  >
                    {r.isDir ? (
                      r.open ? <FolderOpen size={14} className="shrink-0 text-[#dcb67a]" /> : <Folder size={14} className="shrink-0 text-[#dcb67a]" />
                    ) : (
                      <FileText size={14} className="shrink-0 text-[#9cdcfe]" />
                    )}
                    <span className="flex-1 truncate">{r.name}</span>
                    {!r.isDir && <span className="shrink-0 text-[11px] text-[#858585]">{humanSize(r.size)}</span>}
                    {m && <span className={cx('w-3 shrink-0 text-center text-[11px] font-bold', m.c)}>{m.t}</span>}
                  </div>
                );
              }}
            />
          ) : (
            <Empty>No files match “{filter}”.</Empty>
          )
        ) : hits.length ? (
          <VList
            count={hits.length}
            rowHeight={40}
            renderRow={(i) => {
              const h = hits[i];
              return (
                <div
                  onClick={() => p.openTab({ ...tabFor(h.name), focus: String(h.line) })}
                  className="flex h-full cursor-pointer flex-col justify-center border-b border-[#2b2b2b] px-2 hover:bg-[#2a2d2e]"
                >
                  <span className="truncate text-[11px] text-[#75beff]">
                    {h.name}:{h.line}
                  </span>
                  <span className="truncate font-mono text-[12px] text-[#cccccc]">{h.text}</span>
                </div>
              );
            }}
          />
        ) : (
          <Empty>{running ? 'Searching…' : 'Type a term and press Enter or Find.'}</Empty>
        )}
      </div>
    </div>
  );
}
