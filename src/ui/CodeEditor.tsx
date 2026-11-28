import Editor, { loader, type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/basic-languages/monaco.contribution';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker&inline';
import { useEffect, useRef } from 'react';
import { SMALI_TOKENS } from '../engine/smali';

/* Monaco is bundled locally (no CDN), so the editor works fully offline. */
let ready = false;
function setupMonaco() {
  if (ready) return;
  ready = true;
  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };
  loader.config({ monaco: monaco as never });
  monaco.languages.register({ id: 'smali' });
  monaco.languages.setMonarchTokensProvider('smali', SMALI_TOKENS as monaco.languages.IMonarchLanguage);
  monaco.editor.defineTheme('apk-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'tag', foreground: 'c586c0' },
      { token: 'keyword', foreground: '569cd6' },
      { token: 'string', foreground: 'ce9178' },
      { token: 'type.identifier', foreground: '4ec9b0' },
      { token: 'type', foreground: '4ec9b0' },
      { token: 'entity.name.function', foreground: 'dcdcaa' },
      { token: 'number', foreground: 'b5cea8' },
      { token: 'comment', foreground: '6a9955' },
      { token: 'variable', foreground: '9cdcfe' },
      { token: 'annotation', foreground: 'd7ba7d' },
    ],
    colors: { 'editor.background': '#1e1e1e' },
  });
}
setupMonaco();

export interface CodeEditorProps {
  value: string;
  language: string;
  readOnly?: boolean;
  onChange?: (v: string) => void;
  onSave?: (v: string) => void;
  revealLine?: number;
}

export function CodeEditor({ value, language, readOnly, onChange, onSave, revealLine }: CodeEditorProps) {
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  const onMount: OnMount = (ed) => {
    editorRef.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current?.(ed.getValue()));
    if (revealLine) {
      ed.revealLineInCenter(revealLine);
      ed.setPosition({ lineNumber: revealLine, column: 1 });
    }
  };

  useEffect(() => {
    const ed = editorRef.current;
    if (revealLine && ed) {
      ed.revealLineInCenter(revealLine);
      ed.setPosition({ lineNumber: revealLine, column: 1 });
    }
  }, [revealLine]);

  return (
    <Editor
      height="100%"
      language={language}
      value={value}
      theme="apk-dark"
      onChange={(v) => onChange?.(v ?? '')}
      onMount={onMount}
      options={{
        readOnly,
        minimap: { enabled: false },
        fontSize: 13,
        fontFamily: 'Consolas, "Cascadia Mono", monospace',
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 4,
        renderWhitespace: 'none',
      }}
    />
  );
}
