import { useEffect, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import { useProject } from '../state/ProjectContext';
import { Btn, Empty, VList, cx } from './kit';
import { errMsg, humanSize, isTextName, utf8Decoder } from '../engine/bytes';
import { axmlToText, parseAxml } from '../engine/axml';

interface Change {
  id: string;
  kind: 'manifest' | 'text' | 'binary' | 'removed' | 'smali' | 'moved';
  key: string;
}

interface DiffLine {
  t: '+' | '-' | ' ';
  s: string;
}

function toLines(a: string, b: string): DiffLine[] {
  const out: DiffLine[] = [];
  for (const part of diffLines(a, b)) {
    const t: DiffLine['t'] = part.added ? '+' : part.removed ? '-' : ' ';
    const body = part.value.endsWith('\n') ? part.value.slice(0, -1) : part.value;
    if (body === '' && part.value === '') continue;
    for (const s of body.split('\n')) {
      out.push({ t, s });
      if (out.length > 40000) return out;
    }
  }
  return out;
}

/** Undo/redo history and a per-file diff of every change in the project. */
export function DiffPanel() {
  const p = useProject();
  const changes = useMemo<Change[]>(() => {
    const out: Change[] = [];
    for (const k of p.state.overlay.keys()) {
      out.push({ id: 'ov:' + k, kind: k === 'AndroidManifest.xml' ? 'manifest' : isTextName(k) ? 'text' : 'binary', key: k });
    }
    for (const k of p.state.removed) out.push({ id: 'rm:' + k, kind: 'removed', key: k });
    for (const k of p.state.text.keys()) out.push({ id: 'sm:' + k, kind: 'smali', key: k });
    for (const k of p.state.smaliRemoved) out.push({ id: 'mv:' + k, kind: 'moved', key: k });
    return out;
  }, [p.state]);

  const [sel, setSel] = useState<string | null>(null);
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  const [note, setNote] = useState('');

  useEffect(() => {
    const c = changes.find((x) => x.id === sel);
    if (!c) {
      setLines(null);
      setNote('');
      return;
    }
    let alive = true;
    setLines(null);
    setNote('');
    (async () => {
      try {
        const sess = p.session;
        if (c.kind === 'manifest' || c.kind === 'text') {
          const cur = p.state.overlay.get(c.key);
          const origBytes = sess && sess.archive.has(c.key) ? await sess.archive.extract(c.key) : null;
          const render = (b: Uint8Array | null | undefined) => {
            if (!b) return '';
            if (c.kind === 'manifest') {
              try {
                return axmlToText(parseAxml(b));
              } catch (e) {
                return `[undecodable: ${errMsg(e)}]`;
              }
            }
            return utf8Decoder.decode(b);
          };
          if (alive) {
            setLines(toLines(render(origBytes), render(cur)));
            setNote(c.kind === 'manifest' ? 'Manifest, decoded to XML' : 'Text entry');
          }
        } else if (c.kind === 'binary') {
          const orig = sess?.archive.get(c.key);
          const cur = p.state.overlay.get(c.key);
          if (alive) setNote(`Binary entry: ${orig ? humanSize(orig.size) : 'new'} → ${cur ? humanSize(cur.length) : 'removed'}`);
        } else if (c.kind === 'removed') {
          if (alive) setNote('This entry is removed from the next build.');
        } else if (c.kind === 'moved') {
          if (alive) setNote('Smali file was moved or deleted. See the new path in the changes list.');
        } else if (c.kind === 'smali') {
          const orig = sess?.origText.get(c.key);
          const cur = p.state.text.get(c.key) ?? '';
          if (alive) {
            if (orig === undefined) setNote('New smali file (no original).');
            setLines(toLines(orig ?? '', cur));
          }
        }
      } catch (e) {
        if (alive) setNote(`Could not build diff: ${errMsg(e)}`);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, changes]);

  const history = [...p.past].reverse();

  return (
    <div className="grid h-full min-h-0 grid-cols-[320px_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col border-r border-[#2b2b2b] bg-[#252526]">
        <div className="flex gap-1 border-b border-[#2b2b2b] p-2">
          <Btn size="sm" onClick={p.undo} disabled={!p.past.length}>
            Undo (Ctrl+Z)
          </Btn>
          <Btn size="sm" onClick={p.redo} disabled={!p.future.length}>
            Redo
          </Btn>
        </div>
        <div className="max-h-[38%] overflow-auto border-b border-[#2b2b2b]">
          <div className="px-2 pt-2 text-[11px] uppercase tracking-wide text-[#9da5b4]">History ({p.past.length} undoable)</div>
          {history.length === 0 && <div className="px-2 py-2 text-[12px] text-[#858585]">No changes yet.</div>}
          {history.map((h, i) => (
            <div key={i} className="flex items-center justify-between gap-2 px-2 py-1 text-[12px] hover:bg-[#2a2d2e]">
              <span className="truncate">{h.label}</span>
              <span className="shrink-0 text-[10px] text-[#858585]">{new Date(h.time).toLocaleTimeString()}</span>
            </div>
          ))}
          {p.future.length > 0 && <div className="px-2 pt-2 text-[11px] text-[#858585]">Redo available: {p.future.length}</div>}
        </div>
        <div className="px-2 pt-2 text-[11px] uppercase tracking-wide text-[#9da5b4]">Changed files ({changes.length})</div>
        <div className="min-h-0 flex-1">
          {changes.length ? (
            <VList
              count={changes.length}
              rowHeight={24}
              renderRow={(i) => {
                const c = changes[i];
                const tag = { manifest: 'MANIFEST', text: 'TEXT', binary: 'BINARY', removed: 'REMOVED', smali: 'SMALI', moved: 'MOVED' }[c.kind];
                return (
                  <button
                    onClick={() => setSel(c.id)}
                    className={cx('flex h-full w-full items-center gap-2 px-2 text-left text-[12px] hover:bg-[#2a2d2e]', sel === c.id && 'bg-[#094771]')}
                  >
                    <span className="shrink-0 text-[9px] font-bold text-[#e5c07b]">{tag}</span>
                    <span className="truncate font-mono">{c.key}</span>
                  </button>
                );
              }}
            />
          ) : (
            <Empty>Edits to the manifest, resources, native libraries, DEX, or smali appear here.</Empty>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-col">
        {note && <div className="border-b border-[#2b2b2b] bg-[#252526] px-3 py-1.5 text-[12px] text-[#bbbbbb]">{note}</div>}
        <div className="min-h-0 flex-1">
          {lines ? (
            lines.length ? (
              <VList
                count={lines.length}
                rowHeight={18}
                renderRow={(i) => {
                  const l = lines[i];
                  return (
                    <div
                      className={cx(
                        'whitespace-pre px-3 font-mono text-[12px] leading-[18px]',
                        l.t === '+' && 'bg-[#1e3a1e] text-[#b5e8b0]',
                        l.t === '-' && 'bg-[#4a1d1d] text-[#f5b8b0]',
                        l.t === ' ' && 'text-[#9d9d9d]',
                      )}
                    >
                      {l.t} {l.s}
                    </div>
                  );
                }}
              />
            ) : (
              <Empty>No textual differences.</Empty>
            )
          ) : (
            <Empty>{sel ? 'Loading diff…' : 'Select a changed file to see its diff.'}</Empty>
          )}
        </div>
      </div>
    </div>
  );
}
