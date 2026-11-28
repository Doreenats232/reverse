import { useMemo, useState } from 'react';
import { Bug, Search } from 'lucide-react';
import { useProject } from '../state/ProjectContext';
import { Btn, Pill, cx } from './kit';
import { basename, errMsg } from '../engine/bytes';
import { analyzeCrash, type CrashFinding, type CrashReport, type CrashTarget } from '../engine/crash';
import { descriptorToSmaliRel, findMethodLine, API_RULES } from '../engine/smali';

const SAMPLE = `java.lang.NoClassDefFoundError: Failed resolution of: Landroid/app/GameManager;
    at com.example.game.Perf.setMode(Perf.java:42)
    at com.example.game.MainActivity.onCreate(MainActivity.java:88)
    at android.app.Activity.performCreate(Activity.java:8051)
Caused by: java.lang.ClassNotFoundException: Didn't find class "android.app.GameManager" on path: DexPathList
    at dalvik.system.BaseDexClassLoader.findClass(BaseDexClassLoader.java:259)
`;

const SEVERITY: Record<CrashFinding['severity'], 'error' | 'warn' | 'info'> = { critical: 'error', high: 'warn', info: 'info' };

/** Crash helper: paste a Java or native trace, get the likely cause, and jump to the smali or native function. */
export function CrashPanel() {
  const p = useProject();
  const [text, setText] = useState('');
  const [report, setReport] = useState<CrashReport | null>(null);

  const analyze = () => {
    if (!text.trim()) {
      p.log('warn', 'crash', 'Paste a stack trace first.');
      return;
    }
    const r = analyzeCrash(text);
    setReport(r);
    p.log('info', 'crash', `Analyzed trace: ${r.findings.length} finding(s), ${r.frames.length} frame(s).`);
  };

  const jumpSmali = async (cls: string, method?: string) => {
    const rel = descriptorToSmaliRel(cls);
    const keys = p.smaliKeys();
    const matches = keys.filter((k) => k.endsWith('/' + rel));
    const key = matches.sort((a, b) => (a.startsWith('smali/') ? -1 : b.startsWith('smali/') ? 1 : a.localeCompare(b)))[0];
    if (!key) {
      p.log(
        'warn',
        'crash',
        `${cls.slice(1, -1).replace(/\//g, '.')} is not in the loaded smali. ${p.bridge ? 'Decompile the DEX that contains it.' : 'Import the smali folder in the Dex panel.'}`,
      );
      return;
    }
    let line: number | undefined;
    if (method) {
      try {
        line = findMethodLine(await p.readSmali(key), method) ?? undefined;
      } catch (e) {
        p.log('warn', 'crash', errMsg(e));
      }
    }
    p.openTab({ kind: 'smali', title: basename(key), path: key, focus: line ? String(line) : undefined });
  };

  const jumpNative = (symbol: string, lib?: string) => {
    const libs = (p.session?.archive.entries ?? []).filter((e) => /\.so$/i.test(e.name) && (!lib || e.name.endsWith('/' + lib) || e.name === lib));
    if (!p.session) {
      p.log('warn', 'crash', 'Open the APK to jump to native code.');
      return;
    }
    if (!libs.length) {
      p.log('warn', 'crash', `${lib ?? 'That library'} is not in the APK.`);
      return;
    }
    p.openTab({ kind: 'so', title: basename(libs[0].name), path: libs[0].name, focus: symbol || undefined });
  };

  const act = (t: CrashTarget) => {
    if (t.kind === 'smali') void jumpSmali(t.cls, t.method);
    else if (t.kind === 'native') jumpNative(t.symbol, t.lib);
    else {
      const rule = API_RULES.find((r) => r.cls === t.cls);
      p.log('info', 'crash', `${rule?.note ?? t.cls}: set minSdk to ${t.minApi} in Patches → Compatibility to find every call site.`);
      p.openTab({ kind: 'patches', title: 'Patches' });
    }
  };

  const targetLabel = (t: CrashTarget): string => {
    if (t.kind === 'smali') return `${t.cls.slice(1, -1).replace(/\//g, '.')}${t.method ? '.' + t.method : ''}`;
    if (t.kind === 'native') return `${t.lib ? basename(t.lib) + ' · ' : ''}${t.symbol || 'library'}`;
    return `${t.cls.slice(1, -1).replace(/\//g, '.')} (API ${t.minApi})`;
  };

  const frames = useMemo(() => report?.frames ?? [], [report]);

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 p-3">
      <div className="flex min-h-0 flex-col gap-2">
        <div className="flex items-center gap-2">
          <Bug size={16} className="text-[#f48771]" />
          <h2 className="text-[13px] font-semibold">Crash log helper</h2>
        </div>
        <p className="text-[12px] text-[#9da5b4]">Paste a Java/Android stack trace, a logcat excerpt, or a native tombstone. Works without an APK open.</p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder="Paste the stack trace here…"
          className="min-h-0 flex-1 resize-none rounded border border-[#3c3c3c] bg-[#1e1e1e] p-2 font-mono text-[12px] outline-none focus:border-[#007acc]"
        />
        <div className="flex gap-2">
          <Btn variant="primary" onClick={analyze}>
            <Search size={14} /> Analyze
          </Btn>
          <Btn onClick={() => setText(SAMPLE)}>Load sample</Btn>
          <Btn onClick={() => { setText(''); setReport(null); }}>Clear</Btn>
        </div>
      </div>

      <div className="flex min-h-0 flex-col gap-2 overflow-auto">
        {!report && <div className="p-6 text-center text-[13px] text-[#858585]">Results appear here: likely cause, missing classes or symbols, and clickable frames.</div>}
        {report && (
          <>
            {report.exception && (
              <div className="rounded border border-[#2f2f2f] bg-[#252526] p-3">
                <div className="text-[11px] uppercase tracking-wide text-[#9da5b4]">Exception</div>
                <div className="font-mono text-[13px] text-[#f48771]">{report.exception}</div>
                {report.message && <div className="mt-1 font-mono text-[12px] text-[#cccccc]">{report.message}</div>}
                {report.signal && <div className="mt-1 text-[12px] text-[#e5c07b]">Signal {report.signal}</div>}
              </div>
            )}
            {report.findings.length === 0 && <div className="text-[13px] text-[#858585]">No known failure pattern. Check the first application frame below.</div>}
            {report.findings.map((f, i) => (
              <div key={i} className="rounded border border-[#2f2f2f] bg-[#252526] p-3">
                <div className="mb-1 flex items-center gap-2">
                  <Pill tone={SEVERITY[f.severity]}>{f.severity}</Pill>
                  <span className="text-[11px] uppercase tracking-wide text-[#9da5b4]">{f.category.replace(/-/g, ' ')}</span>
                </div>
                <div className="text-[13px] font-semibold">{f.title}</div>
                <p className="mt-1 text-[12px] text-[#bbbbbb]">{f.detail}</p>
                {f.target && (
                  <div className="mt-2">
                    <Btn size="sm" onClick={() => act(f.target!)}>
                      Jump to {targetLabel(f.target)}
                    </Btn>
                  </div>
                )}
              </div>
            ))}
            {frames.length > 0 && (
              <div className="rounded border border-[#2f2f2f] bg-[#252526] p-2">
                <div className="mb-1 px-1 text-[11px] uppercase tracking-wide text-[#9da5b4]">Frames</div>
                {frames.map((f, i) => {
                  const clickable = !!f.cls || f.native;
                  return (
                    <button
                      key={i}
                      disabled={!clickable}
                      onClick={() => {
                        if (f.cls) void jumpSmali(`L${f.cls.replace(/\./g, '/')};`, f.method);
                        else if (f.native) jumpNative(f.symbol ?? '', f.lib);
                      }}
                      className={cx('block w-full truncate rounded px-1 py-0.5 text-left font-mono text-[11px]', clickable ? 'text-[#dcdcaa] hover:bg-[#2a2d2e]' : 'text-[#858585]')}
                      title={f.raw}
                    >
                      {f.raw}
                    </button>
                  );
                })}
              </div>
            )}
            {report.causes.length > 0 && (
              <div className="rounded border border-[#2f2f2f] bg-[#252526] p-2 text-[12px] text-[#bbbbbb]">
                <div className="mb-1 text-[11px] uppercase tracking-wide text-[#9da5b4]">Caused by</div>
                {report.causes.map((c, i) => (
                  <div key={i} className="font-mono text-[11px]">
                    {c}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
