/** Smali text transforms: search, method stubbing, invoke guards, package rename, and the API compatibility table. */

export type SmaliMode = 'all' | 'class' | 'method' | 'string';
export type StubMode = 'void' | 'zero' | 'one';

export interface ApiRule {
  cls: string;
  method?: string;
  minApi: number;
  note: string;
}

/** Curated framework APIs added after Android 4.4. Extend this list as needed. */
export const API_RULES: ApiRule[] = [
  { cls: 'Landroid/app/GameManager;', minApi: 31, note: 'GameManager (API 31)' },
  { cls: 'Landroid/os/CombinedVibration;', minApi: 31, note: 'CombinedVibration (API 31)' },
  { cls: 'Landroid/os/VibrationEffect;', minApi: 26, note: 'VibrationEffect (API 26)' },
  { cls: 'Landroid/app/NotificationChannel;', minApi: 26, note: 'NotificationChannel (API 26)' },
  { cls: 'Landroid/app/PictureInPictureParams;', minApi: 26, note: 'PictureInPictureParams (API 26)' },
  { cls: 'Landroid/media/AudioFocusRequest;', minApi: 26, note: 'AudioFocusRequest (API 26)' },
  { cls: 'Landroid/app/usage/StorageStatsManager;', minApi: 26, note: 'StorageStatsManager (API 26)' },
  { cls: 'Landroid/content/pm/ShortcutManager;', minApi: 25, note: 'ShortcutManager (API 25)' },
  { cls: 'Landroid/security/keystore/KeyGenParameterSpec;', minApi: 23, note: 'KeyGenParameterSpec (API 23)' },
  { cls: 'Landroid/graphics/ImageDecoder;', minApi: 28, note: 'ImageDecoder (API 28)' },
  { cls: 'Landroid/hardware/biometrics/BiometricPrompt;', minApi: 28, note: 'BiometricPrompt (API 28)' },
  { cls: 'Landroid/hardware/camera2/params/SessionConfiguration;', minApi: 28, note: 'SessionConfiguration (API 28)' },
  { cls: 'Landroid/hardware/biometrics/BiometricManager;', minApi: 30, note: 'BiometricManager (API 30)' },
  { cls: 'Landroid/view/WindowInsetsController;', minApi: 30, note: 'WindowInsetsController (API 30)' },
  { cls: 'Landroid/window/OnBackInvokedCallback;', minApi: 33, note: 'OnBackInvokedCallback (API 33)' },
  { cls: 'Landroid/app/appsearch/AppSearchManager;', minApi: 33, note: 'AppSearchManager (API 33)' },
  { cls: 'Landroid/os/Vibrator;', method: 'areAllEffectsSupported', minApi: 29, note: 'Vibrator.areAllEffectsSupported (API 29)' },
  { cls: 'Landroid/app/ActivityManager;', method: 'isBackgroundRestricted', minApi: 28, note: 'ActivityManager.isBackgroundRestricted (API 28)' },
  { cls: 'Landroid/view/Window;', method: 'setDecorFitsSystemWindows', minApi: 30, note: 'Window.setDecorFitsSystemWindows (API 30)' },
];

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}

/** "Lcom/a/B;" -> "com/a/B.smali" */
export function descriptorToSmaliRel(desc: string): string {
  return desc.slice(1, -1) + '.smali';
}

export function classDescriptorOf(text: string): string | null {
  const m = /^\s*\.class\s[^\n]*?(L[^;\s]+;)/m.exec(text);
  return m ? m[1] : null;
}

export function smaliSearchRegex(query: string, mode: SmaliMode): RegExp {
  const q = escapeRe(query);
  switch (mode) {
    case 'class':
      return new RegExp(`^\\s*\\.(class|super|implements)\\b.*${q}`, 'i');
    case 'method':
      return new RegExp(`^\\s*\\.method\\b.*${q}`, 'i');
    case 'string':
      return new RegExp(`const-string(?:/jumbo)?\\s+[vp]\\d+,\\s*".*${q}`, 'i');
    default:
      return new RegExp(q, 'i');
  }
}

export function findMethodLine(text: string, name: string): number | null {
  const lines = text.split('\n');
  const re = new RegExp(`\\s${escapeRe(name)}\\(`);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\.method\b/.test(lines[i]) && re.test(lines[i])) return i + 1;
  }
  return null;
}

function returnBody(ret: string, mode: StubMode): string[] {
  if (ret === 'V') return ['return-void'];
  const m: StubMode = mode === 'void' ? 'zero' : mode;
  const val = m === 'one' ? '0x1' : '0x0';
  if (ret === 'J' || ret === 'D') return [`const-wide/16 v0, ${val}`, 'return-wide v0'];
  if (ret.startsWith('L') || ret.startsWith('[')) return ['const/4 v0, 0x0', 'return-object v0'];
  return [`const/4 v0, ${val}`, 'return v0'];
}

/**
 * Replaces the body of every method for which `pick` returns a mode.
 * Method bodies are replaced with a constant return. Abstract/native methods are skipped and reported.
 */
export function stubMethodsWhere(
  text: string,
  pick: (name: string, ret: string) => StubMode | null,
): { text: string; count: number; skipped: string[] } {
  const lines = text.split('\n');
  const out: string[] = [];
  const skipped: string[] = [];
  let count = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!/^\s*\.method\s/.test(line)) {
      out.push(line);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && !/^\s*\.end method/.test(lines[j])) j++;
    const endLine = j < lines.length ? lines[j] : '.end method';
    const m = /([^\s()]+)\(([^)]*)\)(\S+)/.exec(line);
    const name = m?.[1] ?? '';
    const ret = m?.[3] ?? 'V';
    const mode = m ? pick(name, ret) : null;
    if (!mode) {
      for (let k = i; k <= Math.min(j, lines.length - 1); k++) out.push(lines[k]);
    } else if (/\b(abstract|native)\b/.test(line)) {
      skipped.push(name);
      for (let k = i; k <= Math.min(j, lines.length - 1); k++) out.push(lines[k]);
    } else {
      const body = lines.slice(i + 1, j);
      const dirLine = body.find((l) => /^\s*\.(registers|locals)\b/.test(l));
      const dm = dirLine ? /^\s*\.(registers|locals)\s+(\d+)/.exec(dirLine) : null;
      const directive = dm ? `.${dm[1]} ${Math.max(1, Number(dm[2]))}` : '.locals 1';
      out.push(line);
      out.push(`    ${directive}`);
      for (const b of returnBody(ret, mode)) out.push(`    ${b}`);
      out.push(endLine.trim() ? endLine : '.end method');
      count++;
    }
    i = j + 1;
  }
  return { text: out.join('\n'), count, skipped };
}

/**
 * Stubs every invoke of a class (or of one method), so a call to a missing/newer API becomes a no-op
 * that yields 0/null. Keeps the verifier happy: move-result is rewritten to a constant.
 */
export function stubInvokes(text: string, cls: string, method?: string): { text: string; count: number } {
  const lines = text.split('\n');
  let count = 0;
  const invokeRe = /^(\s*)invoke-\S+\s+\{.*\},\s*(L[^;]+;)->([^(\s]+)\(/;
  const newRe = /^(\s*)new-instance\s+([vp]\d+),\s*(L[^;]+;)/;
  for (let i = 0; i < lines.length; i++) {
    const m = invokeRe.exec(lines[i]);
    if (m && m[2] === cls && (!method || m[3] === method)) {
      lines[i] = `${m[1]}nop # apk-studio: stubbed ${cls}->${m[3]}`;
      let k = i + 1;
      while (k < lines.length && lines[k].trim() === '') k++;
      const mr = /^(\s*)move-result(-wide|-object)?\s+([vp]\d+)/.exec(lines[k] ?? '');
      if (mr) lines[k] = `${mr[1]}${mr[2] === '-wide' ? 'const-wide/16' : 'const/16'} ${mr[3]}, 0x0`;
      count++;
      continue;
    }
    const n = newRe.exec(lines[i]);
    if (n && n[3] === cls && !method) {
      lines[i] = `${n[1]}const/16 ${n[2]}, 0x0 # apk-studio: stubbed new-instance ${cls}`;
      count++;
    }
  }
  return { text: lines.join('\n'), count };
}

/** Renames a package in smali text: descriptors (Lcom/old/...;) and dotted strings. */
export function renamePackage(text: string, oldPkg: string, newPkg: string): string {
  const op = oldPkg.replace(/\./g, '/');
  const np = newPkg.replace(/\./g, '/');
  let out = text.replace(new RegExp(`L${escapeRe(op)}/`, 'g'), `L${np}/`);
  out = out.replace(new RegExp(`(?<![\\w.])${escapeRe(oldPkg)}(?![\\w])`, 'g'), newPkg);
  return out;
}

export function scanTextForApis(text: string, minSdk: number): { rule: ApiRule; line: number; text: string }[] {
  const rules = API_RULES.filter((r) => r.minApi > minSdk);
  const out: { rule: ApiRule; line: number; text: string }[] = [];
  text.split('\n').forEach((l, i) => {
    for (const r of rules) {
      if (l.includes(r.cls) && (!r.method || l.includes(`->${r.method}(`))) {
        out.push({ rule: r, line: i + 1, text: l.trim().slice(0, 200) });
        break;
      }
    }
  });
  return out;
}

/** Looks for class names in native strings, in both slash (JNI) and dotted (Java) form. */
export function scanNativeStringsForApis(strings: string[], minSdk: number): { rule: ApiRule; sample: string }[] {
  const out: { rule: ApiRule; sample: string }[] = [];
  for (const r of API_RULES) {
    if (r.minApi <= minSdk || r.method) continue;
    const slash = r.cls.slice(1, -1);
    const dotted = slash.replace(/\//g, '.');
    const hit = strings.find((s) => s.includes(slash) || s.includes(dotted));
    if (hit) out.push({ rule: r, sample: hit.slice(0, 120) });
  }
  return out;
}

export const SMALI_TOKENS = {
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/^\s*\.[a-zA-Z-]+/, 'tag'],
      [/\b(?:public|private|protected|static|final|abstract|native|synthetic|constructor|bridge|varargs|interface|enum|annotation|volatile|transient|synchronized|declared-synchronized)\b/, 'keyword'],
      [/\b(?:invoke|const|move|return|if|goto|new|sget|sput|iget|iput|check|instance|array|filled|aget|aput|neg|not|add|sub|mul|div|rem|and|or|xor|shl|shr|ushr|cmp|nop|throw|monitor|fill|rsub|int|long|float|double|packed|sparse)[\w/-]*/, 'keyword'],
      [/:[\w$-]+/, 'annotation'],
      [/L[\w/$]+;/, 'type.identifier'],
      [/->[\w$<>-]+/, 'entity.name.function'],
      [/\b[vp]\d+\b/, 'variable'],
      [/-?0x[0-9a-fA-F]+L?|-?\d+(?:\.\d+)?[LfdD]?/, 'number'],
      [/\b[ZBSCIJFDV]\b/, 'type'],
      [/[{}()[\],]/, 'delimiter'],
    ],
  },
};
