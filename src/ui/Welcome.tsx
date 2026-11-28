import { Bug, FolderOpen, Hammer, Package, Smartphone } from 'lucide-react';
import { Btn } from './kit';

interface WelcomeProps {
  desktop: boolean;
  onOpen: () => void;
  onLoadProject: () => void;
  onCrash: () => void;
}

const SHORTCUTS: [string, string][] = [
  ['Ctrl+O', 'Open APK / XAPK / APKS'],
  ['Ctrl+S', 'Save the open smali, text, or manifest view'],
  ['Ctrl+F', 'Find files (or Ctrl+F in the editor for in-file find)'],
  ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo project changes'],
  ['Ctrl+W', 'Close tab'],
  ['Ctrl+B', 'Toggle sidebar'],
  ['Ctrl+`', 'Toggle output console'],
];

/** Landing view shown before an APK is open. Also offers the crash helper, which needs no APK. */
export function Welcome({ desktop, onOpen, onLoadProject, onCrash }: WelcomeProps) {
  return (
    <div className="flex h-full items-center justify-center overflow-auto p-8">
      <div className="grid w-full max-w-4xl grid-cols-[1.2fr_1fr] gap-8">
        <div className="space-y-5">
          <div>
            <div className="text-[11px] uppercase tracking-[0.2em] text-[#569cd6]">APK Studio Pro</div>
            <h1 className="mt-1 text-3xl font-semibold text-[#e6e6e6]">Reverse-engineer and patch Android apps</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9da5b4]">
              Browse an APK without extracting it, edit DEX (via smali), manifest and resources, native libraries, and build a signed, optionally installed APK. Files stream from disk, so 2 GB+ packages stay responsive.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn variant="primary" onClick={onOpen}>
              <FolderOpen size={14} /> Open APK / XAPK / APKS
            </Btn>
            <Btn onClick={onLoadProject}>
              <Package size={14} /> Load project
            </Btn>
            <Btn onClick={onCrash}>
              <Bug size={14} /> Crash log helper
            </Btn>
          </div>
          <p className="text-[12px] text-[#858585]">You can also drop an APK onto this window.</p>
          <div className="grid grid-cols-3 gap-3 text-[12px]">
            <div className="rounded border border-[#2f2f2f] bg-[#252526] p-3">
              <Package size={16} className="mb-2 text-[#dcb67a]" />
              Streaming ZIP reader. Only the central directory is read.
            </div>
            <div className="rounded border border-[#2f2f2f] bg-[#252526] p-3">
              <Hammer size={16} className="mb-2 text-[#89d185]" />
              Smali, native, and manifest edits with undo, diff, and save.
            </div>
            <div className="rounded border border-[#2f2f2f] bg-[#252526] p-3">
              <Smartphone size={16} className="mb-2 text-[#75beff]" />
              {desktop ? 'Desktop engine: baksmali, smali, apktool, uber-apk-signer, adb.' : 'Desktop build adds baksmali, smali, apktool, signing, and adb.'}
            </div>
          </div>
        </div>
        <div className="rounded border border-[#2f2f2f] bg-[#252526] p-4">
          <div className="mb-2 text-[11px] uppercase tracking-wide text-[#9da5b4]">Keyboard</div>
          <dl className="space-y-2 text-[12px]">
            {SHORTCUTS.map(([k, v]) => (
              <div key={k} className="flex items-start gap-3">
                <dt className="w-44 shrink-0 font-mono text-[#dcdcaa]">{k}</dt>
                <dd className="text-[#bbbbbb]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  );
}
