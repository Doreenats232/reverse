import { useEffect, useRef, useState } from 'react';
import { tabFor, useProject } from '../state/ProjectContext';
import { Btn, Empty, HexView, Pill } from './kit';
import { CodeEditor } from './CodeEditor';
import { basename, errMsg, humanSize, isTextName, looksBinary, utf8Decoder, utf8Encoder } from '../engine/bytes';
import { pickBytes, saveBytes } from '../engine/io';

function languageFor(name: string): string {
  if (/\.xml$/i.test(name)) return 'xml';
  if (/\.java$/i.test(name)) return 'java';
  if (/\.smali$/i.test(name)) return 'smali';
  return 'plaintext';
}

/** Generic entry viewer: text is editable (saved as an overlay), binary shows hex, images preview. */
export function FileView({ path }: { path: string }) {
  const p = useProject();
  const ov = p.state.overlay.get(path);
  const removed = p.state.removed.has(path);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const textRef = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(null);
    setBytes(null);
    setText(null);
    setDirty(false);
    p.loadEntry(path)
      .then((b) => {
        if (!alive) return;
        setBytes(b);
        if (isTextName(path) && !looksBinary(b) && b.length <= 8 << 20) {
          const t = utf8Decoder.decode(b);
          textRef.current = t;
          setText(t);
        }
      })
      .catch((e) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ov, removed]);

  useEffect(() => {
    if (!bytes || !/\.(png|jpe?g|webp)$/i.test(path)) return;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, path]);

  const save = () => {
    const t = textRef.current;
    if (t === null) return;
    p.commit(`Edit ${basename(path)}`, (s) => {
      const m = new Map(s.overlay);
      m.set(path, utf8Encoder.encode(t));
      const rm = new Set(s.removed);
      rm.delete(path);
      return { ...s, overlay: m, removed: rm };
    });
    setDirty(false);
    p.log('ok', 'edit', `Saved ${path} (kept in the project; the APK is rebuilt on Build and Sign)`);
  };

  useEffect(() => {
    p.setSaveHandler(text !== null ? save : null);
    return () => p.setSaveHandler(null);
  });

  if (err) return <Empty>Could not read {path}: {err}</Empty>;
  if (!bytes) return <Empty>Loading {path}…</Empty>;

  const extract = () => saveBytes(basename(path), bytes);
  const replace = async () => {
    const picked = await pickBytes(['*']);
    if (!picked) return;
    p.commit(`Replace ${basename(path)}`, (s) => {
      const m = new Map(s.overlay);
      m.set(path, picked.bytes);
      const rm = new Set(s.removed);
      rm.delete(path);
      return { ...s, overlay: m, removed: rm };
    });
    p.log('ok', 'edit', `Replaced ${path} with ${picked.name} (${humanSize(picked.bytes.length)})`);
  };
  const remove = () => {
    p.commit(`Delete ${basename(path)}`, (s) => {
      const m = new Map(s.overlay);
      m.delete(path);
      const rm = new Set(s.removed);
      rm.add(path);
      return { ...s, overlay: m, removed: rm };
    });
    p.log('warn', 'edit', `Deleted ${path} from the build`);
  };
  const restore = () => {
    p.commit(`Restore ${basename(path)}`, (s) => {
      const m = new Map(s.overlay);
      m.delete(path);
      const rm = new Set(s.removed);
      rm.delete(path);
      return { ...s, overlay: m, removed: rm };
    });
  };

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 border-b border-[#2b2b2b] bg-[#252526] px-3 py-1.5">
      <span className="truncate font-mono text-[12px] text-[#9cdcfe]" title={path}>
        {path}
      </span>
      <span className="text-[11px] text-[#858585]">{humanSize(bytes.length)}</span>
      {ov && <Pill tone="warn">modified</Pill>}
      {removed && <Pill tone="error">deleted</Pill>}
      <div className="ml-auto flex gap-1">
        {removed ? (
          <Btn size="sm" onClick={restore}>
            Restore
          </Btn>
        ) : (
          <>
            {text !== null && (
              <Btn size="sm" variant="primary" disabled={!dirty} onClick={save}>
                Save (Ctrl+S)
              </Btn>
            )}
            <Btn size="sm" onClick={extract}>
              Extract…
            </Btn>
            <Btn size="sm" onClick={replace}>
              Replace…
            </Btn>
            <Btn size="sm" variant="danger" onClick={remove}>
              Delete
            </Btn>
          </>
        )}
      </div>
    </div>
  );

  if (/\.dex$/i.test(path)) {
    return (
      <div className="flex h-full flex-col">
        {toolbar}
        <div className="flex items-center gap-2 p-3 text-[13px]">
          <span>This is a DEX file.</span>
          <Btn size="sm" variant="primary" onClick={() => p.openTab(tabFor(path))}>
            Open DEX editor
          </Btn>
        </div>
      </div>
    );
  }

  if (imgUrl) {
    return (
      <div className="flex h-full flex-col">
        {toolbar}
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#1e1e1e] p-6">
          <img src={imgUrl} alt={path} className="max-h-full max-w-full object-contain [image-rendering:pixelated]" />
        </div>
      </div>
    );
  }

  if (text !== null) {
    return (
      <div className="flex h-full flex-col">
        {toolbar}
        <div className="min-h-0 flex-1">
          <CodeEditor
            value={text}
            language={languageFor(path)}
            onChange={(v) => {
              textRef.current = v;
              setDirty(v !== (ov ? utf8Decoder.decode(ov) : utf8Decoder.decode(bytes)));
            }}
            onSave={(v) => {
              textRef.current = v;
              save();
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {toolbar}
      <div className="min-h-0 flex-1">
        <HexView bytes={bytes} />
      </div>
    </div>
  );
}
