const express = require('express');
const cors = require('cors');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = process.env.TUNEBOX_UPLOADS || path.join(__dirname, 'uploads');
const AUDIO_DIR = path.join(UPLOAD_DIR, 'audio');
const COVER_DIR = path.join(UPLOAD_DIR, 'covers');
fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(COVER_DIR, { recursive: true });

const AUDIO_TYPES = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.webm': 'audio/webm',
};
const IMAGE_TYPES = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];

const app = express();
app.use(cors());
app.use(express.json());
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// ---------- helpers ----------
const err = (res, status, message) => res.status(status).json({ error: message });

function findSong(id) { return db.songs.find((s) => s.id === id); }
function findPlaylist(id) { return db.playlists.find((p) => p.id === id); }

// Public representation of a song (hides internal file names, adds URLs)
function publicSong(s) {
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    genre: s.genre,
    duration: s.duration,
    size: s.size,
    mimeType: s.mimeType,
    plays: s.plays,
    uploadedAt: s.uploadedAt,
    streamUrl: `/api/songs/${s.id}/stream`,
    coverUrl: s.coverFile ? `/api/songs/${s.id}/cover` : null,
  };
}

function publicPlaylist(p, withSongs = false) {
  const out = {
    id: p.id, name: p.name, description: p.description,
    createdAt: p.createdAt, songCount: p.songIds.length, songIds: p.songIds,
  };
  if (withSongs) out.songs = p.songIds.map(findSong).filter(Boolean).map(publicSong);
  return out;
}

// ---------- live synchronization (Server-Sent Events) ----------
// Every client keeps GET /api/events open. After each change the server saves the
// database and tells all of them what changed; they then re-read it through REST.
const listeners = new Set();
let revision = 0;

function commit(entity, action, id) {
  db.save();
  revision += 1;
  const data = JSON.stringify({ revision, entity, action, id });
  for (const res of listeners) res.write(`event: change\ndata: ${data}\n\n`);
}

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ revision })}\n\n`);
  listeners.add(res);
  req.on('close', () => listeners.delete(res));
});

// Comment lines keep idle connections alive and expose dead ones.
setInterval(() => { for (const res of listeners) res.write(': ping\n\n'); }, 15000).unref();

// ---------- uploads ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, file, cb) => cb(null, file.fieldname === 'cover' ? COVER_DIR : AUDIO_DIR),
    filename: (_req, file, cb) => cb(null, db.newId() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'file' && AUDIO_TYPES[ext]) return cb(null, true);
    if (file.fieldname === 'cover' && IMAGE_TYPES.includes(ext)) return cb(null, true);
    cb(new Error(`Unsupported file type for field "${file.fieldname}": ${ext}`));
  },
});

// ---------- songs ----------

// GET /api/songs?q=&genre=&sort=
app.get('/api/songs', (req, res) => {
  const { q, genre, sort } = req.query;
  let list = [...db.songs];
  if (q) {
    const needle = String(q).toLowerCase();
    list = list.filter((s) =>
      [s.title, s.artist, s.album].some((f) => (f || '').toLowerCase().includes(needle)));
  }
  if (genre) list = list.filter((s) => (s.genre || '').toLowerCase() === String(genre).toLowerCase());
  if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
  else if (sort === 'artist') list.sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
  else if (sort === 'plays') list.sort((a, b) => b.plays - a.plays);
  else list.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)); // newest first
  res.json({ count: list.length, songs: list.map(publicSong) });
});

// GET /api/songs/:id
app.get('/api/songs/:id', (req, res) => {
  const song = findSong(req.params.id);
  if (!song) return err(res, 404, 'Song not found');
  res.json(publicSong(song));
});

// POST /api/songs  (multipart/form-data: file, cover?, title?, artist?, album?, genre?, duration?)
app.post('/api/songs', upload.fields([{ name: 'file', maxCount: 1 }, { name: 'cover', maxCount: 1 }]), (req, res) => {
  const audio = req.files?.file?.[0];
  const cover = req.files?.cover?.[0];
  if (!audio) {
    if (cover) fs.rm(cover.path, () => {});
    return err(res, 400, 'Field "file" (audio) is required');
  }
  const ext = path.extname(audio.originalname).toLowerCase();
  const song = {
    id: path.basename(audio.filename, ext),
    title: (req.body.title || path.basename(audio.originalname, ext)).trim(),
    artist: (req.body.artist || 'Unknown artist').trim(),
    album: (req.body.album || '').trim(),
    genre: (req.body.genre || '').trim(),
    duration: req.body.duration ? Math.round(Number(req.body.duration)) || null : null,
    size: audio.size,
    mimeType: AUDIO_TYPES[ext],
    file: audio.filename,
    coverFile: cover ? cover.filename : null,
    plays: 0,
    uploadedAt: new Date().toISOString(),
  };
  db.songs.push(song);
  commit('song', 'created', song.id);
  res.status(201).json(publicSong(song));
});

// PUT /api/songs/:id  (JSON: title?, artist?, album?, genre?)
app.put('/api/songs/:id', (req, res) => {
  const song = findSong(req.params.id);
  if (!song) return err(res, 404, 'Song not found');
  if (typeof req.body.title === 'string' && !req.body.title.trim()) return err(res, 400, 'Title cannot be empty');
  for (const key of ['title', 'artist', 'album', 'genre']) {
    if (typeof req.body[key] === 'string') song[key] = req.body[key].trim();
  }
  commit('song', 'updated', song.id);
  res.json(publicSong(song));
});

// DELETE /api/songs/:id
app.delete('/api/songs/:id', (req, res) => {
  const idx = db.songs.findIndex((s) => s.id === req.params.id);
  if (idx === -1) return err(res, 404, 'Song not found');
  const [song] = db.songs.splice(idx, 1);
  fs.rm(path.join(AUDIO_DIR, song.file), { force: true }, () => {});
  if (song.coverFile) fs.rm(path.join(COVER_DIR, song.coverFile), { force: true }, () => {});
  db.playlists.forEach((p) => { p.songIds = p.songIds.filter((id) => id !== song.id); });
  commit('song', 'deleted', song.id);
  res.json({ message: 'Song deleted', id: song.id });
});

// GET /api/songs/:id/stream  — supports HTTP Range so the player can seek
app.get('/api/songs/:id/stream', (req, res) => {
  const song = findSong(req.params.id);
  if (!song) return err(res, 404, 'Song not found');
  const filePath = path.join(AUDIO_DIR, song.file);
  if (!fs.existsSync(filePath)) return err(res, 410, 'Audio file missing on server');

  const { size } = fs.statSync(filePath);
  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', song.mimeType);

  if (!range) {
    res.setHeader('Content-Length', size);
    return fs.createReadStream(filePath).pipe(res);
  }
  const match = /bytes=(\d*)-(\d*)/.exec(range);
  let start = match && match[1] ? parseInt(match[1], 10) : 0;
  let end = match && match[2] ? parseInt(match[2], 10) : size - 1;
  if (match && !match[1] && match[2]) { start = size - parseInt(match[2], 10); end = size - 1; } // suffix range
  if (!match || start >= size || start > end) {
    res.setHeader('Content-Range', `bytes */${size}`);
    return res.status(416).end();
  }
  end = Math.min(end, size - 1);
  res.status(206);
  res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  res.setHeader('Content-Length', end - start + 1);
  fs.createReadStream(filePath, { start, end }).pipe(res);
});

// GET /api/songs/:id/cover
app.get('/api/songs/:id/cover', (req, res) => {
  const song = findSong(req.params.id);
  if (!song || !song.coverFile) return err(res, 404, 'Cover not found');
  res.sendFile(path.join(COVER_DIR, song.coverFile));
});

// POST /api/songs/:id/play  — increments play counter
app.post('/api/songs/:id/play', (req, res) => {
  const song = findSong(req.params.id);
  if (!song) return err(res, 404, 'Song not found');
  song.plays += 1;
  commit('song', 'played', song.id);
  res.json({ id: song.id, plays: song.plays });
});

// GET /api/genres
app.get('/api/genres', (_req, res) => {
  const genres = [...new Set(db.songs.map((s) => s.genre).filter(Boolean))].sort();
  res.json({ genres });
});

// ---------- playlists ----------

app.get('/api/playlists', (_req, res) => {
  res.json({ count: db.playlists.length, playlists: db.playlists.map((p) => publicPlaylist(p)) });
});

app.post('/api/playlists', (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return err(res, 400, 'Field "name" is required');
  const playlist = {
    id: db.newId(), name, description: (req.body.description || '').trim(),
    songIds: [], createdAt: new Date().toISOString(),
  };
  db.playlists.push(playlist);
  commit('playlist', 'created', playlist.id);
  res.status(201).json(publicPlaylist(playlist, true));
});

app.get('/api/playlists/:id', (req, res) => {
  const p = findPlaylist(req.params.id);
  if (!p) return err(res, 404, 'Playlist not found');
  res.json(publicPlaylist(p, true));
});

app.put('/api/playlists/:id', (req, res) => {
  const p = findPlaylist(req.params.id);
  if (!p) return err(res, 404, 'Playlist not found');
  if (typeof req.body.name === 'string') {
    if (!req.body.name.trim()) return err(res, 400, 'Name cannot be empty');
    p.name = req.body.name.trim();
  }
  if (typeof req.body.description === 'string') p.description = req.body.description.trim();
  commit('playlist', 'updated', p.id);
  res.json(publicPlaylist(p, true));
});

app.delete('/api/playlists/:id', (req, res) => {
  const idx = db.playlists.findIndex((p) => p.id === req.params.id);
  if (idx === -1) return err(res, 404, 'Playlist not found');
  db.playlists.splice(idx, 1);
  commit('playlist', 'deleted', req.params.id);
  res.json({ message: 'Playlist deleted', id: req.params.id });
});

// POST /api/playlists/:id/songs  (JSON: { songId })
app.post('/api/playlists/:id/songs', (req, res) => {
  const p = findPlaylist(req.params.id);
  if (!p) return err(res, 404, 'Playlist not found');
  const { songId } = req.body;
  if (!findSong(songId)) return err(res, 404, 'Song not found');
  if (p.songIds.includes(songId)) return err(res, 409, 'Song already in playlist');
  p.songIds.push(songId);
  commit('playlist', 'updated', p.id);
  res.status(201).json(publicPlaylist(p, true));
});

// DELETE /api/playlists/:id/songs/:songId
app.delete('/api/playlists/:id/songs/:songId', (req, res) => {
  const p = findPlaylist(req.params.id);
  if (!p) return err(res, 404, 'Playlist not found');
  if (!p.songIds.includes(req.params.songId)) return err(res, 404, 'Song not in playlist');
  p.songIds = p.songIds.filter((id) => id !== req.params.songId);
  commit('playlist', 'updated', p.id);
  res.json(publicPlaylist(p, true));
});

// ---------- misc ----------
app.get('/api/health', (_req, res) => res.json({ status: 'ok', songs: db.songs.length, time: new Date().toISOString() }));

// Browser client
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (_req, res) => err(res, 404, 'Endpoint not found'));

// Error handler (multer errors, bad JSON, etc.)
app.use((e, _req, res, _next) => {
  console.error(e.message);
  const status = e.code === 'LIMIT_FILE_SIZE' ? 413 : e.status || 400;
  err(res, status, e.message);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`TuneBox server running on http://127.0.0.1:${PORT}`);
  console.log(`Android emulator: http://10.0.2.2:${PORT}`);
});
