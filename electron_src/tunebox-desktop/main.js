const { app, BrowserWindow, ipcMain, dialog, shell, Notification, globalShortcut, Menu } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { pathToFileURL } = require('url');

const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'webm'];
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', webm: 'audio/webm' };

let win;

// ---------------- paths ----------------
const userData = () => app.getPath('userData');
const CONFIG_FILE = () => path.join(userData(), 'config.json');
const LOG_DIR = () => path.join(userData(), 'logs');
const LOG_FILE = () => path.join(LOG_DIR(), 'actions.log');
const DOWNLOAD_DIR = () => path.join(app.getPath('music'), 'TuneBox');
const DOWNLOAD_INDEX = () => path.join(DOWNLOAD_DIR(), 'library.json');

// ---------------- config ----------------
function readConfig() {
  try { return { serverUrl: 'http://127.0.0.1:3000', ...JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8')) }; }
  catch { return { serverUrl: 'http://127.0.0.1:3000' }; }
}
function writeConfig(cfg) {
  fs.mkdirSync(userData(), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(cfg, null, 2));
}

// ---------------- action log ----------------
function writeLog(action, details = {}) {
  fs.mkdirSync(LOG_DIR(), { recursive: true });
  const line = `[${new Date().toISOString()}] ${action.toUpperCase()} ${JSON.stringify(details)}\n`;
  fs.appendFile(LOG_FILE(), line, (e) => e && console.error('log error', e));
}

// ---------------- downloads index ----------------
function readDownloads() {
  try { return JSON.parse(fs.readFileSync(DOWNLOAD_INDEX(), 'utf8')); } catch { return []; }
}
function writeDownloads(list) {
  fs.mkdirSync(DOWNLOAD_DIR(), { recursive: true });
  fs.writeFileSync(DOWNLOAD_INDEX(), JSON.stringify(list, null, 2));
}
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80).trim() || 'song';

// ---------------- window ----------------
function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 800,
    minHeight: 560,
    backgroundColor: '#121212',
    title: 'TuneBox',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Hybrid access: the UI is loaded from the local disk (so offline downloads work without
  // the server) and the data comes from the remote REST API. preload.js adds the desktop features.
  win.loadFile(path.join(__dirname, '..', '..', 'server_src', 'public', 'index.html'));
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open downloads folder', click: () => shell.openPath(DOWNLOAD_DIR()) },
        { label: 'Open logs folder', click: () => shell.openPath(LOG_DIR()) },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerMediaKeys() {
  const keys = { MediaPlayPause: 'playpause', MediaNextTrack: 'next', MediaPreviousTrack: 'prev' };
  for (const [accel, key] of Object.entries(keys)) {
    try { globalShortcut.register(accel, () => win?.webContents.send('media-key', key)); } catch { /* not available */ }
  }
}

// ---------------- IPC handlers ----------------
ipcMain.handle('config:get', () => readConfig());
ipcMain.handle('config:set-server', (_e, url) => {
  const cfg = { ...readConfig(), serverUrl: String(url) };
  writeConfig(cfg);
  return cfg;
});

ipcMain.on('log:write', (_e, action, details) => writeLog(String(action), details));
ipcMain.handle('log:read', async () => {
  const content = await fsp.readFile(LOG_FILE(), 'utf8').catch(() => '');
  return { path: LOG_FILE(), content };
});
ipcMain.handle('log:clear', async () => {
  await fsp.mkdir(LOG_DIR(), { recursive: true });
  await fsp.writeFile(LOG_FILE(), '');
  writeLog('log_cleared');
});
ipcMain.handle('log:open-folder', () => shell.openPath(LOG_DIR()));

// Pick audio files from the local disk and upload them to the server.
ipcMain.handle('songs:import-local', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import songs into TuneBox',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO_EXT }],
  });
  if (canceled) return { canceled: true, uploaded: [], failed: [] };

  const { serverUrl } = readConfig();
  const uploaded = []; const failed = [];
  for (const filePath of filePaths) {
    try {
      const ext = path.extname(filePath).slice(1).toLowerCase();
      const buf = await fsp.readFile(filePath);
      const form = new FormData();
      form.append('file', new Blob([buf], { type: MIME[ext] }), path.basename(filePath));
      // "Artist - Title.mp3" → artist + title
      const base = path.basename(filePath, path.extname(filePath));
      const parts = base.split(' - ');
      if (parts.length >= 2) { form.append('artist', parts[0]); form.append('title', parts.slice(1).join(' - ')); }
      else form.append('title', base);

      const res = await fetch(`${serverUrl}/api/songs`, { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      uploaded.push(data);
      writeLog('import_local_file', { file: filePath, id: data.id });
    } catch (e) {
      failed.push({ file: filePath, error: e.message });
      writeLog('import_local_file_failed', { file: filePath, error: e.message });
    }
  }
  return { canceled: false, uploaded, failed };
});

// Download a song (and its cover) for offline playback.
ipcMain.handle('downloads:save', async (_e, song) => {
  await fsp.mkdir(DOWNLOAD_DIR(), { recursive: true });
  const res = await fetch(song.streamUrl);
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const ext = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/webm': 'webm' }[song.mimeType] || 'mp3';
  const filePath = path.join(DOWNLOAD_DIR(), `${safeName(`${song.artist} - ${song.title}`)}.${ext}`);
  await fsp.writeFile(filePath, Buffer.from(await res.arrayBuffer()));

  let coverPath = null;
  if (song.coverUrl) {
    try {
      const c = await fetch(song.coverUrl);
      if (c.ok) {
        coverPath = path.join(DOWNLOAD_DIR(), '.covers', `${song.id}.img`);
        await fsp.mkdir(path.dirname(coverPath), { recursive: true });
        await fsp.writeFile(coverPath, Buffer.from(await c.arrayBuffer()));
      }
    } catch { /* cover is optional */ }
  }

  const list = readDownloads().filter((d) => d.id !== song.id);
  const { size } = await fsp.stat(filePath);
  list.push({
    id: song.id, title: song.title, artist: song.artist, album: song.album, genre: song.genre,
    duration: song.duration, size, path: filePath, coverPath, downloadedAt: new Date().toISOString(),
  });
  writeDownloads(list);
  writeLog('download_song', { id: song.id, title: song.title, path: filePath });
  return { path: filePath };
});

ipcMain.handle('downloads:list', () => readDownloads()
  .filter((d) => fs.existsSync(d.path))
  .map((d) => ({
    ...d,
    plays: 0,
    localUrl: pathToFileURL(d.path).href,
    localCover: d.coverPath && fs.existsSync(d.coverPath) ? pathToFileURL(d.coverPath).href : null,
  })));

ipcMain.handle('downloads:delete', async (_e, id) => {
  const list = readDownloads();
  const item = list.find((d) => d.id === id);
  if (item) {
    await fsp.rm(item.path, { force: true });
    if (item.coverPath) await fsp.rm(item.coverPath, { force: true });
    writeDownloads(list.filter((d) => d.id !== id));
    writeLog('delete_download', { id, path: item.path });
  }
  return { ok: true };
});
ipcMain.handle('downloads:dir', () => DOWNLOAD_DIR());
ipcMain.handle('downloads:open-folder', async () => {
  await fsp.mkdir(DOWNLOAD_DIR(), { recursive: true });
  return shell.openPath(DOWNLOAD_DIR());
});
ipcMain.handle('shell:show-in-folder', (_e, p) => {
  // only allow revealing files inside the downloads folder
  if (path.resolve(p).startsWith(DOWNLOAD_DIR())) shell.showItemInFolder(p);
});

ipcMain.on('notify', (_e, title, body) => {
  if (Notification.isSupported() && !win?.isFocused()) {
    new Notification({ title: `▶ ${title}`, body: String(body || ''), silent: true }).show();
  }
});

// ---------------- lifecycle ----------------
app.whenReady().then(() => {
  writeLog('app_ready', { version: app.getVersion(), platform: process.platform });
  buildMenu();
  createWindow();
  registerMediaKeys();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  writeLog('app_quit');
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
