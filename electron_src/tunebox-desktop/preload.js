// Safe bridge between the renderer (web UI) and the main process.
// Every desktop feature goes through IPC — the renderer has no direct Node/FS access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tunebox', {
  isElectron: true,

  // config
  getConfig: () => ipcRenderer.invoke('config:get'),
  setServerUrl: (url) => ipcRenderer.invoke('config:set-server', url),

  // client-side action log (local file)
  log: (action, details) => ipcRenderer.send('log:write', action, details),
  readLog: () => ipcRenderer.invoke('log:read'),
  clearLog: () => ipcRenderer.invoke('log:clear'),
  openLogFolder: () => ipcRenderer.invoke('log:open-folder'),

  // import local audio files from disk and upload them to the server
  importLocalFiles: () => ipcRenderer.invoke('songs:import-local'),

  // offline downloads (saved in ~/Music/TuneBox)
  downloadSong: (song) => ipcRenderer.invoke('downloads:save', song),
  listDownloads: () => ipcRenderer.invoke('downloads:list'),
  deleteDownload: (id) => ipcRenderer.invoke('downloads:delete', id),
  getDownloadsDir: () => ipcRenderer.invoke('downloads:dir'),
  openDownloadsFolder: () => ipcRenderer.invoke('downloads:open-folder'),
  showInFolder: (p) => ipcRenderer.invoke('shell:show-in-folder', p),

  // native OS features
  notify: (title, body) => ipcRenderer.send('notify', title, body),
  onMediaKey: (cb) => ipcRenderer.on('media-key', (_e, key) => cb(key)),
});
