/**
 * Typed contract for the Electron bridge (window.apkStudio), exposed by electron/preload.cjs.
 * In a plain browser this object is absent and desktop-only features report a clear error.
 */

export interface DialogOptions {
  kind: 'open' | 'save' | 'dir';
  title?: string;
  defaultName?: string;
  filters?: { name: string; extensions: string[] }[];
}

export interface ToolRunOptions {
  jobId: string;
  tool: 'apktool' | 'baksmali' | 'smali' | 'signer' | 'adb';
  args: string[];
}

export interface ToolLogEvent {
  jobId: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export interface GrepHit {
  file: string;
  line: number;
  text: string;
}

export interface KeystoreInfo {
  path: string;
  alias: string;
  password: string;
}

export interface ApkStudioBridge {
  readonly platform: string;
  statFile(path: string): Promise<{ size: number }>;
  readRange(path: string, offset: number, length: number): Promise<ArrayBuffer>;
  readText(path: string): Promise<string>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  appendFile(path: string, data: Uint8Array): Promise<void>;
  removePath(path: string): Promise<void>;
  workspace(name: string): Promise<string>;
  listFiles(dir: string, suffix: string): Promise<string[]>;
  grepFiles(dir: string, pattern: string, flags: string, suffix: string, max: number): Promise<GrepHit[]>;
  openDialog(opts: DialogOptions): Promise<string | null>;
  runTool(opts: ToolRunOptions): Promise<{ code: number }>;
  cancelJob(jobId: string): Promise<void>;
  toolStatus(): Promise<Record<string, boolean>>;
  ensureKeystore(): Promise<KeystoreInfo>;
  onLog(cb: (e: ToolLogEvent) => void): () => void;
}

declare global {
  interface Window {
    apkStudio?: ApkStudioBridge;
  }
}

export function getBridge(): ApkStudioBridge | null {
  return typeof window !== 'undefined' && window.apkStudio ? window.apkStudio : null;
}

export function requireBridge(feature: string): ApkStudioBridge {
  const b = getBridge();
  if (!b) throw new Error(`${feature} needs the desktop app (APK Studio Pro .exe). You are running in browser mode.`);
  return b;
}
