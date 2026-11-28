import { useEffect, useState } from 'react';
import { useProject } from '../state/ProjectContext';
import { Btn, Empty, Field, Input, Panel, Pill, VList } from './kit';
import { errMsg } from '../engine/bytes';
import { extractStrings } from '../engine/elf';
import { API_RULES, escapeRe, renamePackage, scanNativeStringsForApis, stubInvokes, stubMethodsWhere, type ApiRule, type StubMode } from '../engine/smali';
import { parseAxml, encodeAxml, editManifest, renamePackageInManifest, summarizeManifest } from '../engine/axml';
import type { SmaliEdit } from '../state/ProjectContext';

interface ApiHit {
  rule: ApiRule;
  key?: string;
  line?: number;
  text?: string;
  lib?: string;
}

const SIG_NAMES = /^(checkSignature|verifySignature|isSignatureValid|validateSignature|checkApkSignature|verifyApkSignature|isValidSignature|verifyApk)\w*$/i;
const SIG_GREP = '\\.method\\b.*\\b(checkSignature|verifySignature|isSignatureValid|validateSignature|checkApkSignature|verifyApkSignature|isValidSignature|verifyApk)\\w*\\(';
const ROOT_NAMES = /^(isRooted|isDeviceRooted|checkRoot|detectRoot|isRoot|isJailbroken|hasSu|checkSu|checkMagisk|isTampered|checkIntegrity|isDebuggerConnected|isDebuggerAttached|isEmulator|isHooked)\w*$/i;
const ROOT_GREP = '\\.method\\b.*\\b(isRooted|isDeviceRooted|checkRoot|detectRoot|isRoot|isJailbroken|hasSu|checkSu|checkMagisk|isTampered|checkIntegrity|isDebuggerConnected|isDebuggerAttached|isEmulator|isHooked)\\w*\\(';

/** One-click patches and the compatibility scanner. Smali edits are undoable project changes. */
export function PatchPanel() {
  const p = useProject();
  const [minSdk, setMinSdk] = useState(21);
  const [hits, setHits] = useState<ApiHit[] | null>(null);
  const [pkgOld, setPkgOld] = useState('');
  const [pkgNew, setPkgNew] = useState('com.example.clone');
  const [scanning, setScanning] = useState(false);
  const hasSmali = p.smaliKeys().length > 0;

  useEffect(() => {
    if (!p.session) return;
    p.loadEntry('AndroidManifest.xml')
      .then((b) => setPkgOld(summarizeManifest(parseAxml(b)).packageName))
      .catch((e) => p.log('warn', 'patch', `Could not read the package name: ${errMsg(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.session]);

  if (!p.session) return <Empty>Open an APK to use the patches.</Empty>;

  const scan = async () => {
    setScanning(true);
    const out: ApiHit[] = [];
    try {
      await p.run('Compatibility scan', async () => {
        for (const rule of API_RULES.filter((r) => r.minApi > minSdk)) {
          p.setBusy({ label: `Scanning smali for ${rule.cls}…` });
          const pat = rule.method ? `${escapeRe(rule.cls)}->${escapeRe(rule.method)}\\(` : escapeRe(rule.cls);
          for (const h of await p.grepSmali(new RegExp(pat), 300)) out.push({ rule, key: h.key, line: h.line, text: h.text });
        }
        const libs = p.session!.archive.entries.filter((e) => /\.so$/i.test(e.name) && e.size <= 64 << 20);
        for (const lib of libs) {
          p.setBusy({ label: `Scanning native strings in ${lib.name}…` });
          const bytes = await p.loadEntry(lib.name);
          const strs = extractStrings(bytes, 6, 60000).map((s) => s.text);
          for (const h of scanNativeStringsForApis(strs, minSdk)) out.push({ rule: h.rule, lib: lib.name, text: h.sample });
        }
      });
      setHits(out);
      p.log(out.length ? 'warn' : 'ok', 'compat', `${out.length} API reference(s) newer than minSdk ${minSdk}.`);
    } finally {
      setScanning(false);
    }
  };

  const stubAll = () => {
    if (!hits) return;
    p.run('Stub API calls', async () => {
      const byKey = new Map<string, ApiRule[]>();
      for (const h of hits) {
        if (!h.key) continue;
        const list = byKey.get(h.key) ?? [];
        if (!list.includes(h.rule)) list.push(h.rule);
        byKey.set(h.key, list);
      }
      const edits: SmaliEdit[] = [];
      let total = 0;
      for (const [key, rules] of byKey) {
        const before = await p.readSmali(key);
        let t = before;
        for (const r of rules) {
          const res = stubInvokes(t, r.cls, r.method);
          t = res.text;
          total += res.count;
        }
        if (t !== before) edits.push({ key, before, after: t });
      }
      if (edits.length) p.saveSmali(`Stub ${total} API call(s) for minSdk ${minSdk}`, edits);
      else p.log('info', 'compat', 'Nothing to stub.');
    });
  };

  const methodPatch = (label: string, grep: string, nameRe: RegExp, pick: (ret: string) => StubMode | null) =>
    p.run(label, async () => {
      const keys = [...new Set((await p.grepSmali(new RegExp(grep, 'i'), 20000)).map((h) => h.key))];
      const edits: SmaliEdit[] = [];
      let total = 0;
      const skipped: string[] = [];
      for (const key of keys) {
        const before = await p.readSmali(key);
        const r = stubMethodsWhere(before, (name, ret) => (nameRe.test(name) ? pick(ret) : null));
        total += r.count;
        skipped.push(...r.skipped);
        if (r.count && r.text !== before) edits.push({ key, before, after: r.text });
      }
      if (!edits.length) {
        p.log('info', 'patch', `${label}: no matching methods found${keys.length ? '' : ' in the loaded smali'}.`);
        return;
      }
      p.saveSmali(`${label} (${total} method(s))`, edits);
      if (skipped.length) p.log('warn', 'patch', `Skipped abstract/native: ${skipped.join(', ')}`);
    });

  const clone = () => {
    const oldP = pkgOld.trim();
    const newP = pkgNew.trim();
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(newP)) {
      p.log('error', 'patch', `"${newP}" is not a valid package name (example: com.example.clone).`);
      return;
    }
    if (!oldP || oldP === newP) {
      p.log('error', 'patch', 'Enter a different package name.');
      return;
    }
    p.run('Clone package', async () => {
      const mb = await p.loadEntry('AndroidManifest.xml');
      const doc = parseAxml(mb);
      const next = encodeAxml(editManifest(renamePackageInManifest(doc, oldP, newP), { packageName: newP }));
      parseAxml(next);
      p.commit(`Manifest package → ${newP}`, (s) => {
        const m = new Map(s.overlay);
        m.set('AndroidManifest.xml', next);
        return { ...s, overlay: m };
      });

      const oldPath = oldP.replace(/\./g, '/') + '/';
      const newPath = newP.replace(/\./g, '/') + '/';
      const keys = [...new Set((await p.grepSmali(new RegExp(`L${escapeRe(oldPath)}|${escapeRe(oldP)}`), 200000)).map((h) => h.key))];
      const edits: SmaliEdit[] = [];
      for (const key of keys) {
        const before = await p.readSmali(key);
        const after = renamePackage(before, oldP, newP);
        const newKey = key.includes('/' + oldPath) ? key.replace('/' + oldPath, '/' + newPath) : key;
        if (after !== before || newKey !== key) edits.push({ key, before, after, newKey: newKey !== key ? newKey : undefined });
      }
      if (edits.length) p.saveSmali(`Clone package ${oldP} → ${newP} (${edits.length} files)`, edits);
      p.log('ok', 'patch', `Package renamed in the manifest and ${edits.length} smali file(s).`);
      p.log('warn', 'patch', 'Resource XML, resources.arsc and JNI symbol names (Java_<pkg>_…) that use the old package are not rewritten.');
    });
  };

  const scanHits = hits ?? [];

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 overflow-auto p-3">
      <Panel
        title="Android compat patcher"
        className="col-span-2"
        actions={
          <>
            <Field label="minSdk">
              <Input type="number" min={1} value={minSdk} onChange={(e) => setMinSdk(Number(e.target.value) || 1)} className="w-20" />
            </Field>
            <Btn variant="primary" onClick={scan} disabled={scanning} className="mt-4">
              {scanning ? 'Scanning…' : 'Scan'}
            </Btn>
          </>
        }
      >
        <p className="mb-2 text-[12px] text-[#9da5b4]">
          Finds framework classes and methods added after your minSdk in smali and in native string tables. Stub replaces those invokes with safe no-ops that return 0 or null.
          {!hasSmali && ' Load smali first (Dex panel) to scan smali; native strings are always scanned.'}
        </p>
        <div className="flex items-center gap-2">
          <Btn size="sm" onClick={stubAll} disabled={!hits || scanHits.every((h) => !h.key)}>
            Stub smali calls ({scanHits.filter((h) => h.key).length})
          </Btn>
          <span className="text-[12px] text-[#858585]">{hits ? `${hits.length} hit(s)` : 'Run a scan to see results.'}</span>
        </div>
        <div className="mt-2 h-[220px]">
          {hits && hits.length ? (
            <VList
              count={hits.length}
              rowHeight={26}
              renderRow={(i) => {
                const h = hits[i];
                return (
                  <div className="flex h-full items-center gap-2 border-b border-[#2b2b2b] px-1 text-[12px]">
                    <Pill tone="warn">API {h.rule.minApi}+</Pill>
                    <span className="truncate font-mono text-[#dcdcaa]">{h.rule.note}</span>
                    <span className="ml-auto truncate text-[11px] text-[#858585]">{h.key ? `${h.key}:${h.line}` : h.lib}</span>
                  </div>
                );
              }}
            />
          ) : null}
        </div>
      </Panel>

      <Panel title="Signature & integrity">
        <div className="flex flex-col gap-2">
          <p className="text-[12px] text-[#9da5b4]">Stubs methods named like checkSignatures / verifySignature. Boolean checks return true, PackageManager int checks return SIGNATURE_MATCH (0).</p>
          <div>
            <Btn
              variant="primary"
              onClick={() =>
                methodPatch('Remove signature checks', SIG_GREP, SIG_NAMES, (ret) => (ret === 'Z' ? 'one' : ret === 'I' ? 'zero' : null))
              }
            >
              Remove signature checks
            </Btn>
          </div>
          <p className="text-[12px] text-[#9da5b4]">Forces root, debugger, emulator, and tamper detectors to return false.</p>
          <div>
            <Btn variant="primary" onClick={() => methodPatch('Disable root/integrity checks', ROOT_GREP, ROOT_NAMES, (ret) => (ret === 'Z' ? 'zero' : null))}>
              Disable root / integrity checks
            </Btn>
          </div>
        </div>
      </Panel>

      <Panel title="Change package name (clone)">
        <div className="flex flex-col gap-2">
          <p className="text-[12px] text-[#9da5b4]">
            Rewrites the manifest package and its component names, moves smali packages, and rewrites descriptors and dotted strings. Re-sign before installing a clone next to the original.
          </p>
          <Field label="Current package">
            <Input value={pkgOld} onChange={(e) => setPkgOld(e.target.value)} />
          </Field>
          <Field label="New package">
            <Input value={pkgNew} onChange={(e) => setPkgNew(e.target.value)} />
          </Field>
          <div>
            <Btn variant="primary" onClick={clone}>
              Clone with new package
            </Btn>
          </div>
        </div>
      </Panel>
    </div>
  );
}

