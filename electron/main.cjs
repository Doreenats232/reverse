/**
 * APK Studio Pro: Electron main process.
 *  - Owns every file-system and child-process operation (renderer only sees the IPC API in preload.cjs).
 *  - Spawns the bundled JRE with baksmali / smali / apktool / uber-apk-signer, and adb, streaming their output.
 *  - Streams large files in chunks (readRange), so a 2 GB+ APK is never loaded whole.
 */
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const readline = require('readline');
const { spawn } = require('child_process');

const toolsDir = app.isPackaged
  ? path.join(process.resourcesPath, 'tools')
  : path.join(__dirname, '..', 'resources', 'tools');

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);
const JAVA = path.join(toolsDir, 'jre', 'bin', exe('java'));
const KEYTOOL = path.join(toolsDir, 'jre', 'bin', exe('keytool'));
const ADB = path.join(toolsDir, 'platform-tools', exe('adb'));
const JARS = {
  apktool: path.join(toolsDir, 'apktool.jar'),
  baksmali: path.join(toolsDir, 'baksmali.jar'),
  smali: path.join(toolsDir, 'smali.jar'),
  signer: path.join(toolsDir, 'uber-apk-signer.jar'),
};

const jobs = new Map();

const exists = (p) => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};

function send(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function toolCommand(tool, args) {
  if (tool === 'adb') return { cmd: exists(ADB) ? ADB : 'adb', args };
  const jar = JARS[tool];
  if (!jar) throw new Error(`Unknown tool "${tool}".`);
  if (!exists(jar)) {
    throw new Error(`${path.basename(jar)} is missing from ${toolsDir}. Run "node scripts/fetch-tools.mjs" and rebuild.`);
  }
  const java = exists(JAVA) ? JAVA : 'java';
  return { cmd: java, args: ['-Xmx4g', '-Dfile.encoding=UTF-8', '-jar', jar, ...args] };
}

function runTool({ jobId, tool, args }) {
  return new Promise((resolve, reject) => {
    let spec;
    try {
      spec = toolCommand(tool, args);
    } catch (e) {
      reject(e);
      return;
    }
    const shown = spec.args.slice(0, 10).join(' ') + (spec.args.length > 10 ? ' …' : '');
    send('tool:log', { jobId, stream: 'system', line: `$ ${path.basename(spec.cmd)} ${shown}` });
    let child;
    try {
      child = spawn(spec.cmd, spec.args, { windowsHide: true });
    } catch (e) {
      reject(new Error(`Could not start ${tool}: ${e.message}`));
      return;
    }
    jobs.set(jobId, child);
    for (const [stream, name] of [
      [child.stdout, 'stdout'],
      [child.stderr, 'stderr'],
    ]) {
      readline.createInterface({ input: stream }).on('line', (line) => send('tool:log', { jobId, stream: name, line }));
    }
    child.on('error', (err) => {
      jobs.delete(jobId);
      const hint = err.code === 'ENOENT' ? ' The bundled runtime or tool is missing; re-run scripts/fetch-tools.mjs.' : '';
      reject(new Error(`Could not start ${tool} (${err.code || err.message}).${hint}`));
    });
    child.on('close', (code) => {
      jobs.delete(jobId);
      send('tool:log', { jobId, stream: 'system', line: `exited with code ${code ?? -1}` });
      resolve({ code: code ?? -1 });
    });
  });
}

async function ensureKeystore() {
  const dir = path.join(app.getPath('userData'), 'signing');
  await fsp.mkdir(dir, { recursive: true });
  const ks = path.join(dir, 'apkstudio.p12');
  const info = { path: ks, alias: 'apkstudio', password: 'apkstudio-local' };
  if (exists(ks)) return info;
  const keytool = exists(KEYTOOL) ? KEYTOOL : 'keytool';
  await new Promise((resolve, reject) => {
    const c = spawn(
      keytool,
      [
        '-genkeypair', '-keystore', ks, '-storetype', 'PKCS12', '-alias', info.alias,
        '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
        '-storepass', info.password, '-keypass', info.password,
        '-dname', 'CN=APK Studio Pro, O=Local, C=US',
      ],
      { windowsHide: true },
    );
    let err = '';
    c.stderr.on('data', (d) => (err += d));
    c.on('error', (e) => reject(new Error(`keytool could not start: ${e.message}`)));
    c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`keytool failed (${code}): ${err.trim()}`))));
  });
  send('tool:log', { jobId: 'keystore', stream: 'system', line: `Generated a signing keystore at ${ks}` });
  return info;
}

async function walk(dir, suffix, out, rel = '') {
  let entries;
  try {
    entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true });
  } catch (e) {
    throw new Error(`Cannot read folder ${path.join(dir, rel)}: ${e.message}`);
  }
  for (const ent of entries) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) await walk(dir, suffix, out, r);
    else if (!suffix || ent.name.endsWith(suffix)) out.push(r);
  }
  return out;
}

async function grep(dir, pattern, flags, suffix, max) {
  const re = new RegExp(pattern, flags);
  const files = await walk(dir, suffix, []);
  const hits = [];
  for (const f of files) {
    if (hits.length >= max) break;
    const stream = fs.createReadStream(path.join(dir, f), { encoding: 'utf8' });
    let n = 0;
    try {
      for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
        n++;
        if (re.test(line)) {
          hits.push({ file: f, line: n, text: line.slice(0, 400) });
          if (hits.length >= max) break;
        }
      }
    } catch (e) {
      send('tool:log', { jobId: 'grep', stream: 'stderr', line: `${f}: ${e.message}` });
    }
  }
  return hits;
}

function registerIpc() {
  ipcMain.handle('fs:stat', async (_e, p) => {
    const st = await fsp.stat(p);
    return { size: st.size };
  });

  ipcMain.handle('fs:readRange', async (_e, p, offset, length) => {
    const fh = await fsp.open(p, 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead);
    } finally {
      await fh.close();
    }
  });

  ipcMain.handle('fs:readText', async (_e, p) => fsp.readFile(p, 'utf8'));

  ipcMain.handle('fs:write', async (_e, p, data) => {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });

  ipcMain.handle('fs:append', async (_e, p, data) => {
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.appendFile(p, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });

  ipcMain.handle('fs:remove', async (_e, p) => fsp.rm(p, { force: true }));

  ipcMain.handle('fs:workspace', async (_e, name) => {
    const safe = String(name).replace(/[^\w.-]+/g, '_').slice(0, 60) || 'apk';
    const dir = path.join(app.getPath('userData'), 'workspaces', `${safe}-${Date.now()}`);
    await fsp.mkdir(dir, { recursive: true });
    return dir;
  });

  ipcMain.handle('fs:list', async (_e, dir, suffix) => (await walk(dir, suffix, [])).sort());

  ipcMain.handle('fs:grep', (_e, dir, pattern, flags, suffix, max) => grep(dir, pattern, flags, suffix, max));

  ipcMain.handle('dialog:open', async (_e, opts) => {
    const filters = opts.filters ?? [];
    if (opts.kind === 'save') {
      const r = await dialog.showSaveDialog({ title: opts.title, defaultPath: opts.defaultName, filters });
      return r.canceled ? null : r.filePath;
    }
    if (opts.kind === 'dir') {
      const r = await dialog.showOpenDialog({ title: opts.title, properties: ['openDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    }
    const r = await dialog.showOpenDialog({ title: opts.title, properties: ['openFile'], filters });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('tool:run', (_e, opts) => runTool(opts));

  ipcMain.handle('tool:cancel', (_e, jobId) => {
    const c = jobs.get(jobId);
    if (c) c.kill();
    jobs.delete(jobId);
  });

  ipcMain.handle('tool:status', () => ({
    java: exists(JAVA) || 'system',
    apktool: exists(JARS.apktool),
    baksmali: exists(JARS.baksmali),
    smali: exists(JARS.smali),
    signer: exists(JARS.signer),
    adb: exists(ADB),
  }));

  ipcMain.handle('keystore:ensure', () => ensureKeystore());
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#1e1e1e',
    show: false,
    autoHideMenuBar: true,
    title: 'APK Studio Pro',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html')).catch((e) => {
    dialog.showErrorBox('APK Studio Pro', `The interface failed to load: ${e.message}\nRun "npm run build" first.`);
  });
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const c of jobs.values()) c.kill();
  app.quit();
});
