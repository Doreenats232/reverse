import { useMemo, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { logStore, useLogs } from '../state/ProjectContext';
import { Btn, Empty, Input, VList, cx } from './kit';
import type { LogLevel } from '../types';

const COLORS: Record<LogLevel, string> = {
  info: 'text-[#cccccc]',
  ok: 'text-[#89d185]',
  warn: 'text-[#e5c07b]',
  error: 'text-[#f48771]',
  tool: 'text-[#9d9d9d]',
};

/** Bottom console: every engine event and every tool line (baksmali, apktool, uber-apk-signer, adb). */
export function Console() {
  const lines = useLogs();
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? lines.filter((l) => (l.text + ' ' + l.source).toLowerCase().includes(q)) : lines;
  }, [lines, filter]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#1e1e1e]">
      <div className="flex items-center gap-2 border-b border-[#2b2b2b] px-2 py-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[#bbbbbb]">Output</span>
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="filter" className="ml-2 w-48 py-0 text-[12px]" />
        <span className="text-[11px] text-[#858585]">{shown.length.toLocaleString()} lines</span>
        <div className="ml-auto flex gap-1">
          <Btn size="sm" variant="ghost" title="Copy all" onClick={() => navigator.clipboard?.writeText(shown.map((l) => `[${l.time}] ${l.source}: ${l.text}`).join('\n'))}>
            <Copy size={12} /> Copy
          </Btn>
          <Btn size="sm" variant="ghost" title="Clear" onClick={() => logStore.clear()}>
            <Trash2 size={12} /> Clear
          </Btn>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {shown.length ? (
          <VList
            count={shown.length}
            rowHeight={18}
            renderRow={(i) => {
              const l = shown[i];
              return (
                <div className={cx('flex gap-2 whitespace-pre px-2 font-mono text-[12px] leading-[18px]', COLORS[l.level])}>
                  <span className="shrink-0 text-[#6a6a6a]">{l.time}</span>
                  <span className="shrink-0 text-[#569cd6]">[{l.source}]</span>
                  <span className="truncate">{l.text}</span>
                </div>
              );
            }}
          />
        ) : (
          <Empty>Engine messages and tool output (apktool, baksmali, smali, uber-apk-signer, adb) appear here.</Empty>
        )}
      </div>
    </div>
  );
}
