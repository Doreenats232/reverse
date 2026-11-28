import { API_RULES } from './smali';

/** Crash-log analyzer: Java/Android stack traces, linker errors, and native tombstones. */

export interface CrashFrame {
  raw: string;
  cls?: string;
  method?: string;
  file?: string;
  line?: number;
  native?: boolean;
  lib?: string;
  symbol?: string;
}

export type CrashTarget =
  | { kind: 'smali'; cls: string; method?: string }
  | { kind: 'native'; symbol: string; lib?: string }
  | { kind: 'api'; cls: string; minApi: number };

export interface CrashFinding {
  severity: 'critical' | 'high' | 'info';
  category: 'missing-class' | 'api-level' | 'missing-method' | 'missing-field' | 'missing-native-symbol' | 'missing-library' | 'null-pointer' | 'native-crash' | 'app-frame' | 'other';
  title: string;
  detail: string;
  target?: CrashTarget;
}

export interface CrashReport {
  exception?: string;
  message?: string;
  causes: string[];
  signal?: string;
  frames: CrashFrame[];
  findings: CrashFinding[];
}

const EXC_RE = /((?:[A-Za-z_]\w*\.)+[A-Z][\w$]*(?:Error|Exception|Throwable))\b(?::\s*(.*))?$/;
const FRAME_RE = /^at\s+([\w$.<>\-]+)\(([^)]*)\)/;
const NATIVE_RE = /#\d+\s+pc\s+[0-9a-f]+\s+(\S+?)(?:\s+\((.*)\))?\s*$/i;
const SIGNAL_RE = /signal\s+(\d+)\s+\((\w+)\)/i;

function descOf(token: string): string {
  if (token.startsWith('L') && token.endsWith(';')) return token;
  return `L${token.replace(/\./g, '/')};`;
}

export function analyzeCrash(text: string): CrashReport {
  const report: CrashReport = { causes: [], frames: [], findings: [] };
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    let m: RegExpExecArray | null;
    if ((m = FRAME_RE.exec(l))) {
      const full = m[1];
      const i = full.lastIndexOf('.');
      const loc = m[2];
      const fm = /^(.+?)(?::(\d+))?$/.exec(loc);
      report.frames.push({
        raw: l,
        cls: i > 0 ? full.slice(0, i) : full,
        method: i > 0 ? full.slice(i + 1) : undefined,
        file: loc === 'Native Method' || !fm ? undefined : fm[1],
        line: fm?.[2] ? Number(fm[2]) : undefined,
        native: loc === 'Native Method',
      });
      continue;
    }
    if ((m = NATIVE_RE.exec(l))) {
      report.frames.push({
        raw: l,
        native: true,
        lib: m[1].split('/').pop(),
        symbol: (m[2] ?? '').replace(/\+\d+$/, '').trim() || undefined,
      });
      continue;
    }
    if ((m = SIGNAL_RE.exec(l))) {
      report.signal = `${m[2]} (${m[1]})`;
      continue;
    }
    if ((m = EXC_RE.exec(l))) {
      const isCause = /^Caused by:/i.test(l);
      if (!report.exception && !isCause) {
        report.exception = m[1];
        report.message = m[2] ?? '';
      } else {
        report.causes.push(l.replace(/^Caused by:\s*/i, ''));
      }
    }
  }

  const all = [report.exception ?? '', report.message ?? '', ...report.causes].join('\n');
  const add = (f: CrashFinding) => report.findings.push(f);
  const seenApi = new Set<string>();
  const apiFinding = (cls: string) => {
    const rule = API_RULES.find((r) => r.cls === cls && !r.method);
    if (!rule || seenApi.has(cls)) return;
    seenApi.add(cls);
    add({
      severity: 'critical',
      category: 'api-level',
      title: `Uses ${rule.note}, newer than the minimum API your app supports`,
      detail: `${cls} was added in API ${rule.minApi}. On older devices the class is absent, so loading it fails. Stub the calls (Patches → Compatibility) or raise the guard.`,
      target: { kind: 'api', cls, minApi: rule.minApi },
    });
  };

  // Missing classes
  for (const m of all.matchAll(/(?:Failed resolution of:|Could not initialize class|Could not find class|ClassNotFoundException:?|NoClassDefFoundError:?)\s*(L[\w/$]+;|[\w.$]+)/g)) {
    const desc = descOf(m[1]);
    add({
      severity: 'critical',
      category: 'missing-class',
      title: `Missing class ${desc.slice(1, -1).replace(/\//g, '.')}`,
      detail: 'The runtime cannot find this class. It was removed or renamed, sits in a split or library that is not installed, or the minimum API is too low for a framework class.',
      target: { kind: 'smali', cls: desc },
    });
    if (desc.startsWith('Landroid/')) apiFinding(desc);
  }

  // Missing methods and fields
  for (const m of all.matchAll(/No (?:static |virtual |direct |interface )?method (\w+)\(([^)]*)\)(\S*) in class (L[\w/$]+;)/g)) {
    add({
      severity: 'high',
      category: 'missing-method',
      title: `Missing method ${m[1]}() in ${m[4].slice(1, -1).replace(/\//g, '.')}`,
      detail: `Signature (${m[2]})${m[3]}. The method was removed, renamed by obfuscation, or it is an API newer than the device.`,
      target: { kind: 'smali', cls: m[4], method: m[1] },
    });
    if (m[4].startsWith('Landroid/')) apiFinding(m[4]);
  }
  for (const m of all.matchAll(/No (?:static )?field (\w+) of type \S+ in class (L[\w/$]+;)/g)) {
    add({
      severity: 'high',
      category: 'missing-field',
      title: `Missing field ${m[1]} in ${m[2].slice(1, -1).replace(/\//g, '.')}`,
      detail: 'The field is not present in this class at runtime (removed, renamed, or a newer API constant).',
      target: { kind: 'smali', cls: m[2] },
    });
  }

  // Native linker problems
  const sym = /cannot locate symbol "([^"]+)"/.exec(all);
  if (sym) {
    const lib = /referenced by "([^"]+)"/.exec(all)?.[1];
    add({
      severity: 'critical',
      category: 'missing-native-symbol',
      title: `Native symbol not found: ${sym[1]}`,
      detail: 'The JNI function is declared in Java but missing from the shared library, or it is misnamed. Check the library exports in the native editor.',
      target: { kind: 'native', symbol: sym[1], lib },
    });
  }
  const lib = /library "([^"]+\.so)" not found/.exec(all);
  if (lib) {
    add({
      severity: 'critical',
      category: 'missing-library',
      title: `Shared library not found: ${lib[1]}`,
      detail: 'The app loads this .so, but it is not packaged for this ABI or was removed. Check lib/<abi>/ in the APK.',
      target: { kind: 'native', symbol: '', lib: lib[1] },
    });
  }

  if (/NullPointerException/.test(all)) {
    add({
      severity: 'high',
      category: 'null-pointer',
      title: 'NullPointerException',
      detail: 'A value was null where the app expected an object. This often follows a stubbed call or a removed resource. Start with the first application frame below.',
    });
  }

  const nativeFrame = report.frames.find((f) => f.native && f.symbol);
  if (report.signal || nativeFrame) {
    add({
      severity: 'critical',
      category: 'native-crash',
      title: `Native crash${report.signal ? ` ${report.signal}` : ''}${nativeFrame ? ` in ${nativeFrame.symbol}` : ''}`,
      detail: 'The crash happened inside native code. Open the tombstone frame in the native editor to inspect the function.',
      target: nativeFrame ? { kind: 'native', symbol: nativeFrame.symbol ?? '', lib: nativeFrame.lib } : undefined,
    });
  }

  const appFrame = report.frames.find((f) => f.cls && !/^(java|javax|android|androidx|kotlin|dalvik|sun|com\.android)\b/.test(f.cls));
  if (appFrame?.cls) {
    add({
      severity: 'info',
      category: 'app-frame',
      title: `First application frame: ${appFrame.cls}.${appFrame.method ?? '?'}`,
      detail: `Line ${appFrame.line ?? '?'} in ${appFrame.file ?? 'unknown file'}. Click to jump to the smali method.`,
      target: { kind: 'smali', cls: `L${appFrame.cls.replace(/\./g, '/')};`, method: appFrame.method },
    });
  }

  // Any framework API mentioned in text
  for (const r of API_RULES) {
    if (!r.method && all.includes(r.cls.slice(1, -1).replace(/\//g, '.')) && r.minApi > 0) apiFinding(r.cls);
  }
  return report;
}
