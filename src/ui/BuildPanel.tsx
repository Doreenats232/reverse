import { useEffect, useMemo, useState } from 'react';
import { useProject } from '../state/ProjectContext';
import { Btn, Empty, Input, Pill, VList, Panel } from './kit';
import { errMsg, humanSize } from '../engine/bytes';
import { apktoolDecode, apktoolRebuild, buildAndSign, pendingSmaliFolders, type BuildResult } from '../engine/pipeline';
import { pipelineDeps } from './deps';

/** Build and Sign, apktool modes, adb install, and a live logcat viewer. */
export function BuildPanel() {
  const p = useProject();
  const [result, setResult] = useState<BuildResult | null>(null);
  const [tools, setTools] = useState<Record<string, boolean> | null>(null);
  const [logcat, setLogcat] = useState<string[]>([]);
  const [logging, setLogging] = useState(false);
  const [lcFilter, setLcFilter] = useState('');

  useEffect(() => {
    if (!p.bridge) return;
    p.bridge.toolStatus().then(setTools).catch((e) => p.log('error', 'tools', errMsg(e)));
  }, [p.bridge, p.log]);

  useEffect(() => {
    if (!p.bridge) return;
    return p.bridge.onLog((e) => {
      if (e.jobId !== 'logcat') return;
      setLogcat((prev) => (prev.length > 3000 ? [...prev.slice(-2000), e.line] : [...prev, e.line]));
    });
  }, [p.bridge]);

  const shownLc = useMemo(() => {
    const q = lcFilter.trim().toLowerCase();
    return q ? logcat.filter((l) => l.toLowerCase().includes(q)) : logcat;
  }, [logcat, lcFilter]);

  if (!p.session) return <Empty>Open an APK to build it.</Empty>;

  const deps = pipelineDeps(p);
  const pending = pendingSmaliFolders(p.state);
  const changes = p.state.overlay.size + p.state.removed.size + p.state.text.size + p.state.smaliRemoved.size;

  const build = () => {
    if (!deps) return;
    setResult(null);
    p.run('Build and Sign', async () => {
      const r = await buildAndSign(deps);
      setResult(r);
      p.log('ok', 'build', `Finished: ${r.outputs.map((o) => `${o.name} (${humanSize(o.size)})`).join(', ')}. Original was ${humanSize(r.originalSize)}.`);
    });
  };

  const decode = () => {
    if (!deps) return;
    p.run('apktool decode', () => apktoolDecode(deps));
  };

  const rebuild = () => {
    if (!deps) return;
    p.run('apktool rebuild', async () => {
      setResult(await apktoolRebuild(deps));
    });
  };

  const install = () => {
    const b = p.bridge;
    if (!b || !result) return;
    const paths = result.outputs.map((o) => o.path);
    p.run('adb install', async () => {
      const r = await b.runTool({
        jobId: 'adb-install',
        tool: 'adb',
        args: paths.length > 1 ? ['install-multiple', '-r', ...paths] : ['install', '-r', paths[0]],
      });
      if (r.code !== 0) throw new Error(`adb exited with code ${r.code}. Check the USB/WiFi connection and that USB debugging is allowed on the phone.`);
      p.log('ok', 'adb', 'Installed on the connected device.');
    });
  };

  const devices = () => {
    const b = p.bridge;
    if (!b) return;
    b.runTool({ jobId: 'adb-devices', tool: 'adb', args: ['devices', '-l'] }).catch((e) => p.log('error', 'adb', errMsg(e)));
  };

  const startLogcat = () => {
    const b = p.bridge;
    if (!b) return;
    setLogging(true);
    setLogcat([]);
    b.runTool({ jobId: 'logcat', tool: 'adb', args: ['logcat', '-v', 'time'] })
      .then((r) => p.log(r.code === 0 ? 'info' : 'warn', 'adb', `logcat ended (code ${r.code}).`))
      .catch((e) => p.log('error', 'adb', errMsg(e)))
      .finally(() => setLogging(false));
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={p.bridge ? 'ok' : 'warn'}>{p.bridge ? 'Desktop engine' : 'Browser mode: repack only'}</Pill>
        {tools &&
          Object.entries(tools).map(([k, ok]) => (
            <Pill key={k} tone={ok ? 'ok' : 'error'}>
              {k} {ok ? 'ready' : 'missing'}
            </Pill>
          ))}
        <span className="text-[12px] text-[#858585]">
          {changes} pending change(s){pending.length ? ` · smali to compile: ${pending.join(', ')}` : ''}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" onClick={build} disabled={!deps}>
          Build and Sign
        </Btn>
        {p.bridge && (
          <>
            <Btn onClick={decode}>apktool decode</Btn>
            <Btn onClick={rebuild}>apktool rebuild + sign</Btn>
            <Btn onClick={install} disabled={!result}>
              Install via adb
            </Btn>
            <Btn onClick={devices}>adb devices</Btn>
          </>
        )}
      </div>
      {!p.bridge && (
        <p className="text-[12px] text-[#e5c07b]">
          Browser builds repack the APK (stored copy of every untouched entry, overlay for changes) and download it. DEX compilation, zipalign, signing, and adb need the desktop app.
        </p>
      )}

      {result && (
        <Panel title={result.mode === 'desktop' ? 'Signed output' : 'Repacked output'}>
          <div className="flex flex-col gap-1 text-[12px]">
            {result.outputs.map((o) => {
              const delta = o.size - result.originalSize;
              return (
                <div key={o.path} className="flex items-center gap-3 font-mono">
                  <span className="text-[#9cdcfe]">{o.name}</span>
                  <span className="text-[#dcdcaa]">{humanSize(o.size)}</span>
                  <span className={delta > 0 ? 'text-[#e5c07b]' : 'text-[#89d185]'}>
                    {delta >= 0 ? '+' : '−'}
                    {humanSize(Math.abs(delta))} vs original
                  </span>
                  <span className="truncate text-[#858585]" title={o.path}>
                    {o.path}
                  </span>
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {p.bridge && (
        <Panel
          title="Logcat"
          actions={
            <>
              <Input value={lcFilter} onChange={(e) => setLcFilter(e.target.value)} placeholder="filter" className="w-40" />
              {logging ? (
                <Btn size="sm" variant="danger" onClick={() => p.bridge?.cancelJob('logcat')}>
                  Stop
                </Btn>
              ) : (
                <Btn size="sm" variant="primary" onClick={startLogcat}>
                  Start logcat
                </Btn>
              )}
              <Btn size="sm" onClick={() => setLogcat([])}>
                Clear
              </Btn>
            </>
          }
          className="min-h-[300px] flex-1"
        >
          <div className="h-[260px]">
            {shownLc.length ? (
              <VList count={shownLc.length} rowHeight={16} renderRow={(i) => <div className="whitespace-pre font-mono text-[11px] text-[#cccccc]">{shownLc[i]}</div>} />
            ) : (
              <Empty>{logging ? 'Waiting for log lines…' : 'Connect a phone with USB debugging (or adb over WiFi), then Start logcat.'}</Empty>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}
