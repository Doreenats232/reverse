/**
 * Preload: exposes a narrow, typed API (window.apkStudio) to the renderer.
 * The renderer never gets Node, the file system, or the child-process API directly.
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('apkStudio', {
  platform: process.platform,
  statFile: (p) => invoke('fs:stat', p),
  readRange: (p, offset, length) => invoke('fs:readRange', p, offset, length),
  readText: (p) => invoke('fs:readText', p),
  writeFile: (p, data) => invoke('fs:write', p, data),
  appendFile: (p, data) => invoke('fs:append', p, data),
  removePath: (p) => invoke('fs:remove', p),
  workspace: (name) => invoke('fs:workspace', name),
  listFiles: (dir, suffix) => invoke('fs:list', dir, suffix),
  grepFiles: (dir, pattern, flags, suffix, max) => invoke('fs:grep', dir, pattern, flags, suffix, max),
  openDialog: (opts) => invoke('dialog:open', opts),
  runTool: (opts) => invoke('tool:run', opts),
  cancelJob: (jobId) => invoke('tool:cancel', jobId),
  toolStatus: () => invoke('tool:status'),
  ensureKeystore: () => invoke('keystore:ensure'),
  onLog: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('tool:log', handler);
    return () => ipcRenderer.removeListener('tool:log', handler);
  },
});
