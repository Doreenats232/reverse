import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useProject } from '../state/ProjectContext';
import { Btn, Empty, Field, Input, Pill, VList, cx } from './kit';
import { CodeEditor } from './CodeEditor';
import { errMsg } from '../engine/bytes';
import { pickBytes } from '../engine/io';
import {
  axmlToText,
  encodeArsc,
  encodeAxml,
  editManifest,
  parseArsc,
  parseAxml,
  setArscString,
  summarizeManifest,
  type AxmlDoc,
  type ManifestEdits,
  type ManifestSummary,
  type ArscDoc,
} from '../engine/axml';

type Sub = 'manifest' | 'arsc';

export function ManifestPanel({ path, focus }: { path: string; focus?: string }) {
  const initial: Sub = path === 'resources.arsc' || focus === 'arsc' ? 'arsc' : 'manifest';
  const [sub, setSub] = useState<Sub>(initial);
  useEffect(() => setSub(initial), [initial]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b border-[#2b2b2b] bg-[#252526] px-2 py-1">
        <Btn size="sm" variant={sub === 'manifest' ? 'primary' : 'ghost'} onClick={() => setSub('manifest')}>
          AndroidManifest.xml
        </Btn>
        <Btn size="sm" variant={sub === 'arsc' ? 'primary' : 'ghost'} onClick={() => setSub('arsc')}>
          resources.arsc strings
        </Btn>
      </div>
      <div className="min-h-0 flex-1">{sub === 'manifest' ? <ManifestEditor /> : <ArscEditor />}</div>
    </div>
  );
}

type Parsed = { doc: AxmlDoc; summary: ManifestSummary; text: string } | { error: string };

function toInt(v: string, field: string): number {
  const n = Number(v.trim());
  if (!Number.isInteger(n) || n < 0) throw new Error(`${field} must be a non-negative whole number (got "${v}").`);
  return n;
}

function ManifestEditor() {
  const p = useProject();
  const ov = p.state.overlay.get('AndroidManifest.xml');
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [perms, setPerms] = useState<string[]>([]);
  const [newPerm, setNewPerm] = useState('');

  useEffect(() => {
    let alive = true;
    if (!p.session) return;
    p.loadEntry('AndroidManifest.xml')
      .then((b) => alive && setBytes(b))
      .catch((e) => alive && setLoadErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.session, ov]);

  const parsed = useMemo<Parsed | null>(() => {
    if (!bytes) return null;
    try {
      const doc = parseAxml(bytes);
      return { doc, summary: summarizeManifest(doc), text: axmlToText(doc) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }, [bytes]);

  useEffect(() => {
    if (parsed && 'summary' in parsed) {
      const s = parsed.summary;
      setForm({
        packageName: s.packageName,
        versionCode: s.versionCode,
        versionName: s.versionName,
        minSdk: s.minSdk,
        targetSdk: s.targetSdk,
        label: s.label,
      });
      setPerms(s.permissions);
    }
  }, [parsed]);

  if (!p.session) return <Empty>Open an APK to edit its manifest.</Empty>;
  if (loadErr) return <Empty>{loadErr}</Empty>;
  if (!parsed) return <Empty>Loading manifest…</Empty>;
  if ('error' in parsed) return <Empty>Manifest could not be decoded: {parsed.error}</Empty>;

  const s = parsed.summary;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const apply = () => {
    try {
      const e: ManifestEdits = {};
      if (form.packageName !== s.packageName) e.packageName = form.packageName.trim();
      if (form.versionCode !== s.versionCode) e.versionCode = toInt(form.versionCode, 'versionCode');
      if (form.versionName !== s.versionName) e.versionName = form.versionName;
      if (form.minSdk !== s.minSdk) e.minSdk = toInt(form.minSdk, 'minSdkVersion');
      if (form.targetSdk !== s.targetSdk) e.targetSdk = toInt(form.targetSdk, 'targetSdkVersion');
      if (form.label !== s.label) e.label = form.label;
      e.addPermissions = perms.filter((x) => !s.permissions.includes(x));
      e.removePermissions = s.permissions.filter((x) => !perms.includes(x));
      const changed = Object.keys(e).some((k) => {
        const v = (e as Record<string, unknown>)[k];
        return Array.isArray(v) ? v.length > 0 : v !== undefined;
      });
      if (!changed) {
        p.log('info', 'manifest', 'No manifest changes to apply.');
        return;
      }
      const next = encodeAxml(editManifest(parsed.doc, e));
      parseAxml(next); // round-trip validation before we accept the new binary
      p.commit('Edit manifest', (st) => {
        const m = new Map(st.overlay);
        m.set('AndroidManifest.xml', next);
        return { ...st, overlay: m };
      });
      p.log('ok', 'manifest', 'Manifest updated and validated (binary XML round-trip OK).');
    } catch (err) {
      p.log('error', 'manifest', errMsg(err));
    }
  };

  const restore = () => {
    p.commit('Restore original manifest', (st) => {
      const m = new Map(st.overlay);
      m.delete('AndroidManifest.xml');
      return { ...st, overlay: m };
    });
  };

  const replaceIcon = async () => {
    const picked = await pickBytes(['png']);
    if (!picked) return;
    const names = p.session!.archive.entries
      .map((e) => e.name)
      .filter((n) => /^res\/(mipmap|drawable)[^/]*\/ic_launcher(_round)?\.png$/.test(n) && !p.state.removed.has(n));
    if (!names.length) {
      p.log('warn', 'manifest', 'No res/mipmap*/ic_launcher.png files found. Adaptive XML icons are not replaced by this tool.');
      return;
    }
    p.commit(`Replace launcher icon (${names.length} files)`, (st) => {
      const m = new Map(st.overlay);
      for (const n of names) m.set(n, picked.bytes);
      return { ...st, overlay: m };
    });
    p.log('ok', 'manifest', `Replaced ${names.length} launcher icon file(s) with ${picked.name}.`);
  };

  const addPerm = () => {
    const v = newPerm.trim();
    if (!v) return;
    if (perms.includes(v)) {
      p.log('info', 'manifest', `${v} is already declared.`);
      return;
    }
    setPerms((list) => [...list, v]);
    setNewPerm('');
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[360px] shrink-0 flex-col gap-3 overflow-auto border-r border-[#2b2b2b] bg-[#252526] p-3">
        <div className="flex items-center gap-2">
          {ov ? <Pill tone="warn">modified</Pill> : <Pill>original</Pill>}
          <span className="text-[11px] text-[#858585]">Edits are validated before they are stored.</span>
        </div>
        <Field label="Package name">
          <Input value={form.packageName ?? ''} onChange={set('packageName')} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="versionCode">
            <Input value={form.versionCode ?? ''} onChange={set('versionCode')} />
          </Field>
          <Field label="versionName">
            <Input value={form.versionName ?? ''} onChange={set('versionName')} />
          </Field>
          <Field label="minSdkVersion">
            <Input value={form.minSdk ?? ''} onChange={set('minSdk')} />
          </Field>
          <Field label="targetSdkVersion">
            <Input value={form.targetSdk ?? ''} onChange={set('targetSdk')} />
          </Field>
        </div>
        <Field label="App label (android:label)" hint="Replaces the label with a literal string.">
          <Input value={form.label ?? ''} onChange={set('label')} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] uppercase tracking-wide text-[#9da5b4]">Permissions ({perms.length})</span>
          <div className="flex max-h-[200px] flex-col gap-1 overflow-auto">
            {perms.map((x) => (
              <div key={x} className="flex items-center justify-between gap-2 rounded bg-[#1e1e1e] px-2 py-1 font-mono text-[11px]">
                <span className="truncate" title={x}>
                  {x}
                </span>
                <button className="text-[#f48771] hover:text-white" onClick={() => setPerms((l) => l.filter((y) => y !== x))} title="Remove">
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              addPerm();
            }}
          >
            <Input value={newPerm} onChange={(e) => setNewPerm(e.target.value)} placeholder="android.permission.CAMERA" className="min-w-0 flex-1" />
            <Btn size="sm" type="submit">
              Add
            </Btn>
          </form>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <Btn variant="primary" onClick={apply}>
            Apply manifest changes
          </Btn>
          <Btn onClick={restore} disabled={!ov}>
            Restore original
          </Btn>
          <Btn onClick={replaceIcon}>Replace launcher icon…</Btn>
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <CodeEditor value={parsed.text} language="xml" readOnly />
      </div>
    </div>
  );
}

function ArscEditor() {
  const p = useProject();
  const ov = p.state.overlay.get('resources.arsc');
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState(-1);
  const [val, setVal] = useState('');

  useEffect(() => {
    let alive = true;
    if (!p.session) return;
    p.loadEntry('resources.arsc')
      .then((b) => alive && setBytes(b))
      .catch((e) => alive && setLoadErr(errMsg(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.session, ov]);

  const doc = useMemo<{ doc?: ArscDoc; error?: string } | null>(() => {
    if (!bytes) return null;
    try {
      return { doc: parseArsc(bytes) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }, [bytes]);

  const indices = useMemo(() => {
    if (!doc?.doc) return [];
    const q = filter.toLowerCase();
    const S = doc.doc.pool.strings;
    const out: number[] = [];
    for (let i = 0; i < S.length && out.length < 100000; i++) if (!q || S[i].toLowerCase().includes(q)) out.push(i);
    return out;
  }, [doc, filter]);

  if (!p.session) return <Empty>Open an APK to edit resource strings.</Empty>;
  if (loadErr) return <Empty>{loadErr}</Empty>;
  if (!doc) return <Empty>Loading resources.arsc…</Empty>;
  if (doc.error) return <Empty>resources.arsc could not be parsed: {doc.error}</Empty>;
  const arsc = doc.doc!;

  const save = () => {
    try {
      const next = encodeArsc(setArscString(arsc, sel, val));
      parseArsc(next);
      p.commit(`Edit resource string #${sel}`, (st) => {
        const m = new Map(st.overlay);
        m.set('resources.arsc', next);
        return { ...st, overlay: m };
      });
      p.log('ok', 'arsc', `String #${sel} updated (${arsc.pool.strings.length} strings in the global pool).`);
    } catch (e) {
      p.log('error', 'arsc', errMsg(e));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-[#2b2b2b] p-2">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter strings…" className="min-w-0 flex-1" />
        <span className="text-[11px] text-[#858585]">{indices.length.toLocaleString()} / {arsc.pool.strings.length.toLocaleString()}</span>
      </div>
      <div className="min-h-0 flex-1">
        <VList
          count={indices.length}
          rowHeight={22}
          renderRow={(i) => {
            const idx = indices[i];
            return (
              <button
                onClick={() => {
                  setSel(idx);
                  setVal(arsc.pool.strings[idx]);
                }}
                className={cx(
                  'flex h-full w-full items-center gap-3 px-2 text-left font-mono text-[12px] hover:bg-[#2a2d2e]',
                  sel === idx && 'bg-[#094771]',
                )}
              >
                <span className="w-16 shrink-0 text-right text-[#858585]">{idx}</span>
                <span className="truncate text-[#ce9178]">{arsc.pool.strings[idx]}</span>
              </button>
            );
          }}
        />
      </div>
      {sel >= 0 && (
        <div className="flex flex-col gap-2 border-t border-[#2b2b2b] bg-[#252526] p-2">
          <span className="text-[11px] text-[#9da5b4]">Editing string #{sel}</span>
          <textarea
            value={val}
            onChange={(e) => setVal(e.target.value)}
            rows={3}
            className="w-full rounded border border-[#3c3c3c] bg-[#1e1e1e] p-2 font-mono text-[12px] outline-none focus:border-[#007acc]"
          />
          <div className="flex gap-2">
            <Btn variant="primary" size="sm" onClick={save} disabled={val === arsc.pool.strings[sel]}>
              Save string
            </Btn>
            <span className="self-center text-[11px] text-[#858585]">Global pool only. Values with markup spans keep their span table.</span>
          </div>
        </div>
      )}
    </div>
  );
}
