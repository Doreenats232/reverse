import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { List } from 'react-window';
import { hex } from '../engine/bytes';

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ');
}

type BtnVariant = 'default' | 'primary' | 'danger' | 'ghost';

export function Btn({
  variant = 'default',
  size = 'md',
  className,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md' }) {
  const v: Record<BtnVariant, string> = {
    default: 'bg-[#2d2d30] hover:bg-[#3e3e42] border-[#3c3c3c] text-[#e0e0e0]',
    primary: 'bg-[#0e639c] hover:bg-[#1177bb] border-[#0e639c] text-white',
    danger: 'bg-[#5a1d1d] hover:bg-[#7a2525] border-[#7a2525] text-[#f5c2c2]',
    ghost: 'bg-transparent hover:bg-[#2a2d2e] border-transparent text-[#cccccc]',
  };
  return (
    <button
      type="button"
      {...p}
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded border transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        v[variant],
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1 text-[13px]',
        className,
      )}
    />
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cx(
        'rounded border border-[#3c3c3c] bg-[#3c3c3c] px-2 py-1 text-[13px] text-[#e0e0e0] outline-none placeholder:text-[#7a7a7a] focus:border-[#007acc]',
        props.className,
      )}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] uppercase tracking-wide text-[#9da5b4]">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-[#7a7a7a]">{hint}</span>}
    </label>
  );
}

export function Panel({ title, actions, children, className }: { title: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('flex min-h-0 flex-col rounded border border-[#2f2f2f] bg-[#252526]', className)}>
      <header className="flex items-center justify-between gap-2 border-b border-[#2f2f2f] px-3 py-1.5">
        <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[#bbbbbb]">{title}</h3>
        <div className="flex items-center gap-1">{actions}</div>
      </header>
      <div className="min-h-0 flex-1 p-3">{children}</div>
    </section>
  );
}

const TONES: Record<string, string> = {
  neutral: 'bg-[#3c3c3c] text-[#cccccc]',
  ok: 'bg-[#1e3a1e] text-[#89d185]',
  warn: 'bg-[#4a3b12] text-[#e5c07b]',
  error: 'bg-[#4a1d1d] text-[#f48771]',
  info: 'bg-[#15324a] text-[#75beff]',
};

export function Pill({ children, tone = 'neutral' }: { children: ReactNode; tone?: keyof typeof TONES }) {
  return <span className={cx('rounded px-1.5 py-px text-[11px] font-medium', TONES[tone])}>{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6 text-center text-[13px] text-[#858585]">{children}</div>;
}

/** Tracks an element's pixel height (virtualized lists need an explicit height). */
export function useHeight<T extends HTMLElement>(ref: RefObject<T | null>): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, [ref]);
  return h;
}

// react-window requires rowProps; this list has no extra props.
const NO_PROPS = {} as never;

/** Virtualized list over `count` rows. renderRow(i) returns the row content. */
export function VList({
  count,
  rowHeight,
  renderRow,
  className,
}: {
  count: number;
  rowHeight: number;
  renderRow: (index: number) => ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const h = useHeight(ref);
  const Row = useMemo(
    () =>
      function VRow({ index, style }: { index: number; style: CSSProperties }) {
        return (
          <div style={style} className="overflow-hidden">
            {renderRow(index)}
          </div>
        );
      },
    [renderRow],
  );
  return (
    <div ref={ref} className={cx('h-full min-h-0 w-full overflow-hidden', className)}>
      {h > 0 && count > 0 && (
        <List rowCount={count} rowHeight={rowHeight} rowComponent={Row} rowProps={NO_PROPS} style={{ height: h, width: '100%' }} />
      )}
    </div>
  );
}

function HexRow({ bytes, row }: { bytes: Uint8Array; row: number }) {
  const start = row * 16;
  const cells: string[] = [];
  let ascii = '';
  for (let i = 0; i < 16; i++) {
    const p = start + i;
    if (p < bytes.length) {
      const b = bytes[p];
      cells.push(b.toString(16).padStart(2, '0'));
      ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
    } else cells.push('  ');
  }
  return (
    <div className="flex font-mono text-[12px] leading-[18px] whitespace-pre">
      <span className="w-[92px] shrink-0 text-[#569cd6]">{hex(start, 8)}</span>
      <span className="w-[400px] shrink-0 text-[#d4d4d4]">{`${cells.slice(0, 8).join(' ')}  ${cells.slice(8).join(' ')}`}</span>
      <span className="text-[#6a9955]">{ascii}</span>
    </div>
  );
}

export function HexView({ bytes }: { bytes: Uint8Array }) {
  return <VList count={Math.ceil(bytes.length / 16)} rowHeight={18} renderRow={(r) => <HexRow bytes={bytes} row={r} />} />;
}
