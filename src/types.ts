/** Shared domain types for APK Studio Pro. */

/** One entry from a ZIP central directory (no data is read to build this). */
export interface EntryInfo {
  name: string;
  method: number; // 0 = stored, 8 = deflate
  flags: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  dosTime: number;
  dosDate: number;
  versionMadeBy: number;
  versionNeeded: number;
  internalAttr: number;
  externalAttr: number;
  isDir: boolean;
}

/** Random-access byte source. Everything in the engine reads through this, never the whole file. */
export interface ByteSource {
  readonly label: string;
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export type LogLevel = 'info' | 'ok' | 'warn' | 'error' | 'tool';

export interface LogLine {
  id: number;
  time: string;
  level: LogLevel;
  source: string;
  text: string;
}

export type TabKind = 'file' | 'smali' | 'manifest' | 'dex' | 'so' | 'patches' | 'crash' | 'build' | 'diff';

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  path?: string;
  focus?: string;
}

/**
 * Immutable snapshot of every user change. Undo/redo swaps whole snapshots.
 * Original APK bytes are never modified; changes live in these overlays.
 */
export interface ProjectState {
  overlay: Map<string, Uint8Array>; // APK entries replaced or added
  removed: Set<string>; // APK entries deleted
  text: Map<string, string>; // smali files edited/created (key = "<folder>/<rel path>")
  smaliRemoved: Set<string>; // smali keys deleted or moved away
}

export interface HistoryEntry {
  label: string;
  time: number;
  state: ProjectState;
}

export function emptyState(): ProjectState {
  return { overlay: new Map(), removed: new Set(), text: new Map(), smaliRemoved: new Set() };
}

export function cloneState(s: ProjectState): ProjectState {
  return {
    overlay: new Map(s.overlay),
    removed: new Set(s.removed),
    text: new Map(s.text),
    smaliRemoved: new Set(s.smaliRemoved),
  };
}
