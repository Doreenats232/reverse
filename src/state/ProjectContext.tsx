import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ApkStudioBridge } from '../engine/desktop';
import type { ZipArchive } from '../engine/zip';
import type { HistoryEntry, LogLevel, LogLine, ProjectState, Tab, TabKind } from '../types';

/** One opened APK (or the base APK inside an XAPK/APKS container) and its workspace. */
export interface Session {
  name: string;
  size: number;
  file?: File;
  archive: ZipArchive;
  container?: { archive: ZipArchive; apks: string[]; base: string };
  /** Original smali text, captured the first time a file is edited (drives the diff view). */
  origText: Map<string, string>;
  /** Browser-imported smali text, keyed by "<folder>/<rel>". */
  baseline: Map<string, string>;
  smaliKeys: string[];
  smaliRoots: Record<string, string>;
  workdir?: string;
  backupPath?: string;
}

export interface Busy {
  label: string;
  value?: number;
}

export interface SmaliHit {
  key: string;
  line: number;
  text: string;
}

export interface SmaliEdit {
  key: string;
  before: string;
  after: string;
  newKey?: string;
}

export type SidebarView = 'explorer' | 'smali' | 'history';

export interface OpenTabArgs {
  kind: TabKind;
  title: string;
  path?: string;
  focus?: string;
}

export interface ProjectCtx {
  bridge: ApkStudioBridge | null;
  session: Session | null;
  state: ProjectState;
  past: HistoryEntry[];
  future: HistoryEntry[];
  commit: (label: string, fn: (s: ProjectState) => ProjectState) => void;
  undo: () => void;
  redo: () => void;
  resetState: (state: ProjectState) => void;
  log: (level: LogLevel, source: string, text: string) => void;
  run: <T>(label: string, fn: () => Promise<T>) => Promise<T | undefined>;
  busy: Busy | null;
  setBusy: (b: Busy | null) => void;
  tabs: Tab[];
  activeId: string | null;
  openTab: (t: OpenTabArgs) => void;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  setSaveHandler: (fn: (() => void) | null) => void;
  sidebar: SidebarView;
  setSidebar: (v: SidebarView) => void;
  smaliKeys: () => string[];
  readSmali: (key: string) => Promise<string>;
  saveSmali: (label: string, edits: SmaliEdit[]) => void;
  grepSmali: (re: RegExp, limit?: number) => Promise<SmaliHit[]>;
  loadEntry: (name: string) => Promise<Uint8Array>;
  updateSession: (patch: Partial<Session>) => void;
}

export const ProjectContext = createContext<ProjectCtx | null>(null);

export function useProject(): ProjectCtx {
  const c = useContext(ProjectContext);
  if (!c) throw new Error('ProjectContext is missing. Panels must render inside <App>.');
  return c;
}

/** Which tab to open for an APK entry. */
export function tabFor(name: string): OpenTabArgs {
  const base = name.split('/').pop() ?? name;
  if (name === 'AndroidManifest.xml') return { kind: 'manifest', title: 'AndroidManifest.xml', path: name, focus: 'manifest' };
  if (name === 'resources.arsc') return { kind: 'manifest', title: 'resources.arsc', path: name, focus: 'arsc' };
  if (/\.so$/i.test(name)) return { kind: 'so', title: base, path: name };
  if (/\.dex$/i.test(name)) return { kind: 'dex', title: base, path: name };
  return { kind: 'file', title: base, path: name };
}

/* ---------------- Undo / redo ---------------- */

export interface HistoryState {
  present: ProjectState;
  past: HistoryEntry[];
  future: HistoryEntry[];
}

export type HistoryAction =
  | { type: 'commit'; label: string; fn: (s: ProjectState) => ProjectState }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset'; state: ProjectState };

export function historyReducer(h: HistoryState, a: HistoryAction): HistoryState {
  switch (a.type) {
    case 'commit': {
      const next = a.fn(h.present);
      if (next === h.present) return h;
      return {
        present: next,
        past: [...h.past, { label: a.label, time: Date.now(), state: h.present }].slice(-200),
        future: [],
      };
    }
    case 'undo': {
      const last = h.past[h.past.length - 1];
      if (!last) return h;
      return {
        present: last.state,
        past: h.past.slice(0, -1),
        future: [{ label: last.label, time: Date.now(), state: h.present }, ...h.future],
      };
    }
    case 'redo': {
      const nxt = h.future[0];
      if (!nxt) return h;
      return {
        present: nxt.state,
        past: [...h.past, { label: nxt.label, time: Date.now(), state: h.present }],
        future: h.future.slice(1),
      };
    }
    case 'reset':
      return { present: a.state, past: [], future: [] };
  }
}

/* ---------------- Log store (kept outside React state so logging never re-renders panels) ---------------- */

class LogStore {
  private lines: LogLine[] = [];
  private seq = 0;
  private listeners = new Set<() => void>();

  push = (level: LogLevel, source: string, text: string) => {
    const line: LogLine = { id: ++this.seq, time: new Date().toLocaleTimeString(), level, source, text };
    this.lines = this.lines.length >= 5000 ? [...this.lines.slice(-4000), line] : [...this.lines, line];
    this.listeners.forEach((l) => l());
  };

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getSnapshot = () => this.lines;

  clear = () => {
    this.lines = [];
    this.listeners.forEach((l) => l());
  };
}

export const logStore = new LogStore();

export function useLogs(): LogLine[] {
  return useSyncExternalStore(logStore.subscribe, logStore.getSnapshot);
}
