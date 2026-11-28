import type { LogLevel, ProjectState } from '../types';
import { concatBytes, humanSize } from './bytes';
import { getBridge, type ApkStudioBridge } from './desktop';
import { folderOf, joinPath, relOf } from './io';
import { buildPlan, writeZip, type ZipArchive } from './zip';
import type { Session } from '../state/ProjectContext';

/**
 * Build pipeline: smali → dex (baksmali/smali jars), repack (streaming, copy-through), and sign (uber-apk-signer).
 * Desktop-only steps report a clear message in browser mode.
 */

export interface PipelineDeps {
  session: Session;
  state: ProjectState;
  bridge: ApkStudioBridge | null;
  log: (level: LogLevel, source: string, text: string) => void;
  progress: (label: string, value?: number) => void;
  updateSession: (patch: Partial<Session>) => void;
}

export interface BuildOutput {
  name: string;
  path: string;
  size: number;
}

export interface BuildResult {
  mode: 'desktop' | 'browser';
  outputs: BuildOutput[];
  originalSize: number;
}

/** smali / smali_classesN folder → classes.dex / classesN.dex (apktool naming). */
export function dexNameFor(folder: string): string {
  const m = /^smali(?:_classes(\d+))?$/.exec(folder);
  if (!m) throw new Error(`Unknown smali folder "${folder}".`);
  return m[1] ? `classes${m[1]}.dex` : 'classes.dex';
}

export function folderForDex(dexName: string): string {
  const m = /^classes(\d*)\.dex$/i.exec(dexName);
  if (!m) throw new Error(`"${dexName}" is not a classes*.dex file.`);
  return m[1] ? `smali_classes${m[1]}` : 'smali';
}

export function pendingSmaliFolders(state: ProjectState): string[] {
  const set = new Set<string>();
  for (const k of state.text.keys()) set.add(folderOf(k));
  for (const k of state.smaliRemoved) set.add(folderOf(k));
  return [...set].filter(Boolean);
}

export async function decompileDex(deps: PipelineDeps, dexName: string, dexBytes: Uint8Array): Promise<number> {
  const b = deps.bridge;
  if (!b) throw new Error('Decompiling DEX to smali needs the desktop app.');
  const work = deps.session.workdir;
  if (!work) throw new Error('No workspace directory is available for this session.');
  const folder = folderForDex(dexName);
  const dexPath = joinPath(work, `dex/${dexName}`);
  deps.progress(`Writing ${dexName} to workspace…`);
  await b.writeFile(dexPath, dexBytes);
  const outDir = joinPath(work, folder);
  deps.progress(`baksmali → ${folder}`);
  const r = await b.runTool({ jobId: `baksmali-${folder}`, tool: 'baksmali', args: ['-o', outDir, dexPath] });
  if (r.code !== 0) throw new Error(`baksmali exited with code ${r.code}. See the console for details.`);
  const files = await b.listFiles(outDir, '.smali');
  const keys = files.map((f) => `${folder}/${f}`);
  deps.updateSession({
    smaliRoots: { ...deps.session.smaliRoots, [folder]: outDir },
    smaliKeys: [...deps.session.smaliKeys.filter((k) => folderOf(k) !== folder), ...keys],
  });
  deps.log('ok', 'baksmali', `${dexName} → ${folder}: ${keys.length} smali files`);
  return keys.length;
}

/** Writes edited smali for one folder to disk, then runs smali to produce a dex. */
export async function assembleFolder(deps: PipelineDeps, folder: string): Promise<Uint8Array> {
  const b = deps.bridge;
  if (!b) throw new Error('Assembling smali to DEX needs the desktop app.');
  const root = deps.session.smaliRoots[folder];
  if (!root) throw new Error(`No decompiled smali for ${folder}. Decompile the matching DEX first.`);
  const work = deps.session.workdir;
  if (!work) throw new Error('No workspace directory is available for this session.');

  let written = 0;
  for (const [k, text] of deps.state.text) {
    if (folderOf(k) !== folder) continue;
    await b.writeFile(joinPath(root, relOf(k)), text);
    written++;
  }
  for (const k of deps.state.smaliRemoved) {
    if (folderOf(k) === folder) await b.removePath(joinPath(root, relOf(k)));
  }
  deps.log('info', 'smali', `${folder}: wrote ${written} edited file(s)`);

  const dexName = dexNameFor(folder);
  const out = joinPath(work, `build/${dexName}`);
  deps.progress(`smali → ${dexName}`);
  const r = await b.runTool({ jobId: `smali-${folder}`, tool: 'smali', args: ['-o', out, root] });
  if (r.code !== 0) throw new Error(`smali failed for ${folder} (exit ${r.code}). The console shows the failing file and line.`);
  const st = await b.statFile(out);
  return new Uint8Array(await b.readRange(out, 0, st.size));
}

async function signDir(deps: PipelineDeps, dir: string, signedDir: string): Promise<void> {
  const b = deps.bridge;
  if (!b) throw new Error('Signing needs the desktop app.');
  const ks = await b.ensureKeystore();
  deps.progress('Zipalign + sign (uber-apk-signer)…');
  const r = await b.runTool({
    jobId: 'sign',
    tool: 'signer',
    args: ['--apks', dir, '--out', signedDir, '--allowResign', '--ks', ks.path, '--ksAlias', ks.alias, '--ksPass', ks.password, '--ksKeyPass', ks.password],
  });
  if (r.code !== 0) throw new Error(`uber-apk-signer failed (exit ${r.code}). See the console for its output.`);
}

function stemOf(name: string): string {
  return name.replace(/\.(apk|xapk|apks|zip)$/i, '');
}

/** Build and Sign: compiles pending smali, repacks, and signs every APK (container splits share one key). */
export async function buildAndSign(deps: PipelineDeps): Promise<BuildResult> {
  const { session, state, log, progress } = deps;
  const archive: ZipArchive = session.archive;
  const overlay = new Map(state.overlay);
  const removed = new Set(state.removed);
  const originalSize = archive.source.size;
  const folders = pendingSmaliFolders(state);

  if (deps.bridge) {
    for (const f of folders) {
      const bytes = await assembleFolder(deps, f);
      overlay.set(dexNameFor(f), bytes);
      log('ok', 'smali', `Assembled ${dexNameFor(f)} (${humanSize(bytes.length)})`);
    }
    const work = session.workdir;
    if (!work) throw new Error('No workspace directory is available for this session.');
    const b = deps.bridge;
    const outDir = joinPath(work, `out-${Date.now()}`);
    const outName = session.container ? session.container.base : `${stemOf(session.name)}-patched.apk`;
    const outApk = joinPath(outDir, outName);
    await b.writeFile(outApk, new Uint8Array(0));
    progress('Repacking base APK…');
    const total = await writeZip(
      archive,
      buildPlan(archive, overlay, removed),
      { write: (chunk) => b.appendFile(outApk, chunk) },
      (d, t) => progress(`Repacking… ${Math.round((d / Math.max(1, t)) * 100)}%`, d / Math.max(1, t)),
    );
    log('ok', 'repack', `${outName}: ${humanSize(total)}`);

    if (session.container) {
      for (const name of session.container.apks) {
        if (name === session.container.base) continue;
        progress(`Copying split ${name}…`);
        const bytes = await session.container.archive.extract(name);
        await b.writeFile(joinPath(outDir, name.split('/').pop() ?? name), bytes);
      }
    }
    const signedDir = joinPath(outDir, 'signed');
    await signDir(deps, outDir, signedDir);
    const files = (await b.listFiles(signedDir, '.apk')).filter((f) => !f.includes('/'));
    const outputs: BuildOutput[] = [];
    for (const f of files) {
      const p = joinPath(signedDir, f);
      const st = await b.statFile(p);
      outputs.push({ name: f, path: p, size: st.size });
    }
    if (!outputs.length) throw new Error('uber-apk-signer finished but produced no APK files.');
    return { mode: 'desktop', outputs, originalSize };
  }

  // Browser mode: repack only (no smali compilation, no signing).
  if (folders.length) {
    log('warn', 'build', `${folders.length} smali folder(s) have edits. Compiling DEX and signing require the desktop app, so the browser build repacks resources and overlays only.`);
  }
  const chunks: Uint8Array[] = [];
  progress('Repacking APK…');
  await writeZip(archive, buildPlan(archive, overlay, removed), {
    write: async (c) => {
      chunks.push(c.slice());
    },
  }, (d, t) => progress(`Repacking… ${Math.round((d / Math.max(1, t)) * 100)}%`, d / Math.max(1, t)));
  const bytes = concatBytes(chunks);
  const name = `${stemOf(session.name)}-repacked-UNSIGNED.apk`;
  const { saveBytes } = await import('./io');
  const saved = await saveBytes(name, bytes);
  if (!saved) throw new Error('Save cancelled.');
  log('ok', 'build', `Downloaded ${name} (${humanSize(bytes.length)}). It is unsigned: install needs signing in the desktop app.`);
  return { mode: 'browser', outputs: [{ name, path: name, size: bytes.length }], originalSize };
}

/** apktool decode of the workspace APK into a project folder (desktop). */
export async function apktoolDecode(deps: PipelineDeps): Promise<string> {
  const b = deps.bridge ?? getBridge();
  if (!b) throw new Error('apktool needs the desktop app.');
  const apk = deps.session.backupPath;
  if (!apk || !deps.session.workdir) throw new Error('The workspace copy of the APK is missing.');
  const out = joinPath(deps.session.workdir, 'apktool');
  const r = await b.runTool({ jobId: 'apktool-d', tool: 'apktool', args: ['d', '-f', '-o', out, apk] });
  if (r.code !== 0) throw new Error(`apktool decode failed (exit ${r.code}). See the console.`);
  return out;
}

/** apktool rebuild from the decoded project, then sign. Overlay edits are not merged in this mode. */
export async function apktoolRebuild(deps: PipelineDeps): Promise<BuildResult> {
  const b = deps.bridge;
  if (!b || !deps.session.workdir) throw new Error('apktool rebuild needs the desktop app and a decoded project.');
  const src = joinPath(deps.session.workdir, 'apktool');
  const outDir = joinPath(deps.session.workdir, `apktool-out-${Date.now()}`);
  const built = joinPath(outDir, 'rebuilt.apk');
  deps.progress('apktool b…');
  const r = await b.runTool({ jobId: 'apktool-b', tool: 'apktool', args: ['b', '-o', built, src] });
  if (r.code !== 0) throw new Error(`apktool build failed (exit ${r.code}). See the console.`);
  const signedDir = joinPath(outDir, 'signed');
  await signDir(deps, outDir, signedDir);
  const files = (await b.listFiles(signedDir, '.apk')).filter((f) => !f.includes('/'));
  const outputs: BuildOutput[] = [];
  for (const f of files) {
    const p = joinPath(signedDir, f);
    outputs.push({ name: f, path: p, size: (await b.statFile(p)).size });
  }
  return { mode: 'desktop', outputs, originalSize: deps.session.archive.source.size };
}

/** Browser folder import for smali. Keys are rebuilt as "<smali folder>/<relative path>". */
export async function importSmaliFiles(files: File[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = files.filter((f) => f.name.endsWith('.smali'));
  for (let i = 0; i < list.length; i += 32) {
    await Promise.all(
      list.slice(i, i + 32).map(async (f) => {
        const parts = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/');
        const idx = parts.findIndex((p) => /^smali/.test(p));
        if (idx < 0) return;
        out.set(parts.slice(idx).join('/'), await f.text());
      }),
    );
  }
  return out;
}
