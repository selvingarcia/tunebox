/* TuneBox client — runs in the browser and inside Electron.
 * When running in Electron, `window.tunebox` is exposed by preload.js (IPC bridge)
 * and the desktop-only features (local import, offline downloads, action log) are enabled. */

const desktop = window.tunebox || null;
let API = ''; // same origin in the browser; configurable in Electron

const $ = (sel) => document.querySelector(sel);
const audio = $('#audio');

const state = {
  view: 'library',     // 'library' | 'playlist' | 'downloads' | 'log'
  playlistId: null,
  songs: [],           // songs currently displayed
  playlists: [],
  queue: [],
  index: -1,
  shuffle: false,
  repeat: 'off',       // 'off' | 'all' | 'one'
};

// ---------------- utils ----------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (sec) => {
  if (!isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60); const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);

function log(action, details = {}) {
  if (desktop) desktop.log(action, details);
  else console.debug('[action]', action, details);
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2600);
}

async function api(path, options = {}) {
  const opts = { ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...opts.headers };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(API + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const songSrc = (s) => s.localUrl || API + s.streamUrl;
const coverSrc = (s) => s.localCover || (s.coverUrl ? API + s.coverUrl : null);
const thumbHtml = (s) => (coverSrc(s) ? `<img src="${esc(coverSrc(s))}" alt="">` : icon('cassette'));


// ---------------- pixel icons ----------------
// Each icon is drawn on a grid: '#' = filled pixel. Rendered as crisp SVG rects.
const ICONS = {
  play:    ['#......', '###....', '#####..', '#######', '#####..', '###....', '#......'],
  pause:   ['##...##', '##...##', '##...##', '##...##', '##...##', '##...##', '##...##'],
  next:    ['#..#..#', '##.##.#', '#######', '##.##.#', '#..#..#'],
  prev:    ['#..#..#', '#.##.##', '#######', '#.##.##', '#..#..#'],
  shuffle: ['......#..', '##...####', '..#.#..#.', '...#.....', '..#.#..#.', '##...####', '......#..'],
  repeat:  ['...#.....', '########.', '#..#...#.', '#.......#', '.#...#..#', '.########', '.....#...'],
  plus:    ['..##..', '..##..', '######', '######', '..##..', '..##..'],
  x:       ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'],
  trash:   ['..###..', '#######', '.......', '.#####.', '.#.#.#.', '.#.#.#.', '.#.#.#.', '.#####.'],
  edit:    ['.....##', '....###', '...###.', '..###..', '.###...', '###....', '##.....'],
  download:['...#...', '...#...', '...#...', '#..#..#', '.#.#.#.', '..###..', '...#...', '.......', '#######'],
  upload:  ['...#...', '..###..', '.#.#.#.', '#..#..#', '...#...', '...#...', '...#...', '.......', '#######'],
  folder:  ['###.....', '#..#####', '#......#', '#......#', '#......#', '#......#', '########'],
  radio:   ['.......##', '.....##..', '...##....', '#########', '#.#.#.###', '##.#.#.##', '#.#.#.###', '#########'],
  list:    ['##.#####', '........', '##.#####', '........', '##.#####', '........', '##.#####'],
  log:     ['#####..', '#...##.', '#.....#', '#.###.#', '#.....#', '#.###.#', '#.....#', '#######'],
  gear:    ['#..#..#', '.#####.', '.##.##.', '##...##', '.##.##.', '.#####.', '#..#..#'],
  note:    ['..#####', '..#...#', '..#...#', '..#...#', '###.###', '###.###'],
  volume:  ['...#....', '..##.#..', '####..#.', '####..#.', '####..#.', '..##.#..', '...#....'],
  cassette:['###########', '#.........#', '#.##...##.#', '#.##...##.#', '#.........#', '#..#####..#', '###########'],
};
function icon(name) {
  const rows = ICONS[name] || ICONS.note;
  const w = Math.max(...rows.map((r) => r.length)); const h = rows.length; const size = Math.max(w, h);
  const ox = (size - w) / 2; const oy = (size - h) / 2;
  let rects = '';
  rows.forEach((r, y) => [...r].forEach((c, x) => { if (c === '#') rects += `<rect x="${x + ox}" y="${y + oy}" width="1" height="1"/>`; }));
  return `<span class="px"><svg viewBox="0 0 ${size} ${size}" aria-hidden="true">${rects}</svg></span>`;
}
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
}
function setIcon(btn, name) {
  const old = btn.querySelector('.px'); if (old) old.outerHTML = icon(name);
}
// A fake FM frequency (87.5–107.9) derived from the song id, for the LCD.
function freqFor(id) {
  let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (87.5 + (h % 205) / 10).toFixed(1);
}

// ---------------- data loading ----------------
async function loadPlaylists() {
  try {
    const data = await api('/api/playlists');
    state.playlists = data.playlists;
  } catch { state.playlists = []; }
  renderPlaylistNav();
}

async function loadGenres() {
  try {
    const { genres } = await api('/api/genres');
    const sel = $('#genre-filter'); const current = sel.value;
    sel.innerHTML = '<option value="">All genres</option>' +
      genres.map((g) => `<option ${g === current ? 'selected' : ''}>${esc(g)}</option>`).join('');
    $('#genre-options').innerHTML = genres.map((g) => `<option value="${esc(g)}">`).join('');
  } catch { /* server offline */ }
}

let refreshSeq = 0;
async function refresh() {
  const seq = ++refreshSeq;
  const stale = () => seq !== refreshSeq; // a newer refresh started while this one was waiting
  const body = $('#view-body');
  $('#view-actions').innerHTML = '';
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));

  try {
    if (state.view === 'library') {
      document.querySelector('[data-view="library"]').classList.add('active');
      const params = new URLSearchParams();
      if ($('#search').value) params.set('q', $('#search').value);
      if ($('#genre-filter').value) params.set('genre', $('#genre-filter').value);
      if ($('#sort').value) params.set('sort', $('#sort').value);
      const data = await api('/api/songs?' + params);
      if (stale()) return;
      state.songs = data.songs;
      setHeader('Library', `${plural(data.count, 'song')} on the server`);
      renderSongs(state.songs, { context: 'library' });
    } else if (state.view === 'playlist') {
      document.querySelector(`[data-playlist="${state.playlistId}"]`)?.classList.add('active');
      const p = await api(`/api/playlists/${state.playlistId}`);
      if (stale()) return;
      state.songs = p.songs;
      setHeader(p.name, `${p.description ? p.description + ' · ' : ''}${plural(p.songCount, 'song')}`);
      $('#view-actions').innerHTML = `
        <button class="btn primary" id="pl-play">${icon('play')} Play</button>
        <button class="btn" id="pl-rename">Rename</button>
        <button class="btn danger" id="pl-delete">Delete</button>`;
      $('#pl-play').onclick = () => state.songs.length && playFrom(state.songs, 0);
      $('#pl-rename').onclick = () => renamePlaylist(p);
      $('#pl-delete').onclick = () => deletePlaylist(p);
      renderSongs(state.songs, { context: 'playlist' });
    } else if (state.view === 'downloads') {
      document.querySelector('[data-view="downloads"]').classList.add('active');
      const list = await desktop.listDownloads();
      if (stale()) return;
      state.songs = list;
      setHeader('Downloads', `${plural(list.length, 'song')} available offline · ${await desktop.getDownloadsDir()}`);
      $('#view-actions').innerHTML = '<button class="btn" id="dl-open">Open folder</button>';
      $('#dl-open').onclick = () => desktop.openDownloadsFolder();
      renderSongs(list, { context: 'downloads' });
    } else if (state.view === 'log') {
      document.querySelector('[data-view="log"]').classList.add('active');
      const { path, content } = await desktop.readLog();
      setHeader('Activity log', path);
      $('#view-actions').innerHTML = `
        <button class="btn" id="log-refresh">Refresh</button>
        <button class="btn" id="log-open">Open folder</button>
        <button class="btn danger" id="log-clear">Clear</button>`;
      $('#log-refresh').onclick = refresh;
      $('#log-open').onclick = () => desktop.openLogFolder();
      $('#log-clear').onclick = async () => { await desktop.clearLog(); refresh(); };
      const lines = content.trim().split('\n').reverse().join('\n');
      body.innerHTML = `<pre class="log">${esc(lines) || 'The log is empty.'}</pre>`;
    }
  } catch (e) {
    if (stale()) return;
    setHeader('Offline', '');
    body.innerHTML = `<div class="empty">Could not connect to the server (${esc(API || location.origin)}).<br>${esc(e.message)}</div>`;
  }
}

function setHeader(title, subtitle) {
  $('#view-title').textContent = title;
  $('#view-subtitle').textContent = subtitle;
}

// ---------------- rendering ----------------
function renderSongs(songs, { context }) {
  const body = $('#view-body');
  if (!songs.length) {
    body.innerHTML = `<div class="empty">${icon('radio')}${
      context === 'library' ? 'Only static around here… upload the first song!' :
      context === 'downloads' ? 'You have not downloaded any songs. Use the download button in the library.' :
      'This playlist is empty. Add songs from the library with +.'}</div>`;
    return;
  }
  const current = state.queue[state.index];
  body.innerHTML = `
    <table class="songs">
      <thead><tr>
        <th>#</th><th>Title</th><th class="col-album">Album</th>
        <th class="col-plays">${context === 'downloads' ? 'Size' : 'Plays'}</th><th>Dur.</th><th></th>
      </tr></thead>
      <tbody>
        ${songs.map((s, i) => `
          <tr class="song ${current && current.id === s.id ? 'playing' : ''}" data-i="${i}">
            <td class="num">${String(i + 1).padStart(2, '0')}</td>
            <td><div class="song-cell">
              <div class="thumb">${thumbHtml(s)}</div>
              <div><div class="title">${esc(s.title)}</div><div class="muted small">${esc(s.artist)}</div></div>
            </div></td>
            <td class="col-album muted">${esc(s.album)}${s.genre ? `<span class="tag">${esc(s.genre)}</span>` : ''}</td>
            <td class="col-plays muted">${context === 'downloads' ? fmtSize(s.size) : s.plays}</td>
            <td class="muted">${s.duration ? fmtTime(s.duration) : '—'}</td>
            <td class="actions">
              ${context !== 'downloads' ? `<button class="icon-btn" data-act="add" title="Add to playlist">${icon('plus')}</button>` : ''}
              ${context !== 'downloads' && desktop ? `<button class="icon-btn" data-act="download" title="Download for offline">${icon('download')}</button>` : ''}
              ${context === 'library' ? `<button class="icon-btn" data-act="edit" title="Edit">${icon('edit')}</button>
                <button class="icon-btn" data-act="delete" title="Delete from server">${icon('trash')}</button>` : ''}
              ${context === 'playlist' ? `<button class="icon-btn" data-act="remove" title="Remove from playlist">${icon('x')}</button>` : ''}
              ${context === 'downloads' ? `<button class="icon-btn" data-act="reveal" title="Show in folder">${icon('folder')}</button>
                <button class="icon-btn" data-act="delete-local" title="Delete download">${icon('trash')}</button>` : ''}
            </td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  body.querySelectorAll('tr.song').forEach((row) => {
    const song = songs[+row.dataset.i];
    row.addEventListener('dblclick', () => playFrom(songs, +row.dataset.i));
    row.querySelector('.thumb').addEventListener('click', () => playFrom(songs, +row.dataset.i));
    row.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      songAction(btn.dataset.act, song);
    }));
  });
}

function renderPlaylistNav() {
  const nav = $('#playlist-list');
  nav.innerHTML = state.playlists.map((p) =>
    `<button class="nav-item" data-playlist="${p.id}">${icon('list')}<span>${esc(p.name)}</span><span class="count">${p.songCount}</span></button>`).join('')
    || '<div class="muted small" style="padding:0 10px">No playlists… yet</div>';
  nav.querySelectorAll('[data-playlist]').forEach((b) => b.addEventListener('click', () => {
    state.view = 'playlist'; state.playlistId = b.dataset.playlist;
    log('open_playlist', { id: b.dataset.playlist });
    refresh();
  }));
  if (state.view === 'playlist') document.querySelector(`[data-playlist="${state.playlistId}"]`)?.classList.add('active');
}

function markPlayingRow() {
  const current = state.queue[state.index];
  document.querySelectorAll('tr.song').forEach((row) => {
    const s = state.songs[+row.dataset.i];
    row.classList.toggle('playing', !!(current && s && s.id === current.id));
  });
}

// ---------------- song actions ----------------
async function songAction(act, song) {
  try {
    if (act === 'add') return addToPlaylist(song);
    if (act === 'edit') return editSong(song);
    if (act === 'delete') {
      if (!confirm(`Delete "${song.title}" from the server?`)) return;
      await api(`/api/songs/${song.id}`, { method: 'DELETE' });
      log('delete_song', { id: song.id, title: song.title });
      toast('Song deleted');
      loadPlaylists(); loadGenres(); refresh();
    }
    if (act === 'remove') {
      await api(`/api/playlists/${state.playlistId}/songs/${song.id}`, { method: 'DELETE' });
      log('remove_from_playlist', { playlistId: state.playlistId, songId: song.id });
      toast('Removed from playlist');
      loadPlaylists(); refresh();
    }
    if (act === 'download') {
      toast('Downloading…');
      const res = await desktop.downloadSong({ ...song, streamUrl: API + song.streamUrl, coverUrl: coverSrc(song) });
      toast(`Saved to ${res.path}`);
    }
    if (act === 'reveal') desktop.showInFolder(song.path);
    if (act === 'delete-local') {
      await desktop.deleteDownload(song.id);
      toast('Download deleted');
      refresh();
    }
  } catch (e) { toast(e.message, true); }
}

function promptDialog(title, bodyHtml) {
  return new Promise((resolve) => {
    const dlg = $('#prompt-dialog');
    $('#prompt-title').textContent = title;
    $('#prompt-body').innerHTML = bodyHtml;
    const form = $('#prompt-form');
    form.onsubmit = (e) => { e.preventDefault(); dlg.close(); resolve(new FormData(form)); };
    dlg.onclose = () => resolve(null);
    dlg.showModal();
    dlg.querySelector('input')?.focus();
  });
}

async function addToPlaylist(song) {
  if (!state.playlists.length) { toast('Create a playlist with + first', true); return; }
  const dlg = $('#prompt-dialog');
  $('#prompt-title').textContent = `Add "${song.title}" to…`;
  $('#prompt-body').innerHTML = `<div class="pick-list">${state.playlists.map((p) =>
    `<button type="button" data-id="${p.id}">${icon('list')} ${esc(p.name)}</button>`).join('')}</div>`;
  $('#prompt-form').onsubmit = (e) => { e.preventDefault(); dlg.close(); };
  dlg.onclose = null;
  $('#prompt-body').querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    dlg.close();
    try {
      await api(`/api/playlists/${b.dataset.id}/songs`, { method: 'POST', body: { songId: song.id } });
      log('add_to_playlist', { playlistId: b.dataset.id, songId: song.id });
      toast('Added to playlist');
      loadPlaylists();
    } catch (e) { toast(e.message, true); }
  }));
  dlg.showModal();
}

function editSong(song) {
  const dlg = $('#edit-dialog'); const form = $('#edit-form');
  for (const k of ['title', 'artist', 'album', 'genre']) form.elements[k].value = song[k] || '';
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try {
      await api(`/api/songs/${song.id}`, { method: 'PUT', body });
      log('edit_song', { id: song.id, ...body });
      dlg.close(); toast('Changes saved');
      loadGenres(); refresh();
    } catch (err) { toast(err.message, true); }
  };
  dlg.showModal();
}

async function createPlaylist() {
  const fd = await promptDialog('New playlist',
    '<label>Name *<input name="name" required></label><label>Description<input name="description"></label>');
  if (!fd) return;
  try {
    const p = await api('/api/playlists', { method: 'POST', body: Object.fromEntries(fd) });
    log('create_playlist', { id: p.id, name: p.name });
    await loadPlaylists();
    state.view = 'playlist'; state.playlistId = p.id; refresh();
  } catch (e) { toast(e.message, true); }
}

async function renamePlaylist(p) {
  const fd = await promptDialog('Edit playlist',
    `<label>Name *<input name="name" required value="${esc(p.name)}"></label>
     <label>Description<input name="description" value="${esc(p.description)}"></label>`);
  if (!fd) return;
  try {
    await api(`/api/playlists/${p.id}`, { method: 'PUT', body: Object.fromEntries(fd) });
    log('rename_playlist', { id: p.id, name: fd.get('name') });
    loadPlaylists(); refresh();
  } catch (e) { toast(e.message, true); }
}

async function deletePlaylist(p) {
  if (!confirm(`Delete the playlist "${p.name}"?`)) return;
  try {
    await api(`/api/playlists/${p.id}`, { method: 'DELETE' });
    log('delete_playlist', { id: p.id, name: p.name });
    state.view = 'library';
    loadPlaylists(); refresh();
  } catch (e) { toast(e.message, true); }
}

// ---------------- upload ----------------
function audioDuration(file) {
  return new Promise((resolve) => {
    const a = new Audio(); const url = URL.createObjectURL(file);
    a.preload = 'metadata';
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(a.duration); };
    a.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    a.src = url;
  });
}

function openUpload() {
  const dlg = $('#upload-dialog'); const form = $('#upload-form');
  form.reset();
  $('#upload-progress').classList.add('hidden');
  form.elements.file.onchange = () => {
    const f = form.elements.file.files[0];
    if (f && !form.elements.title.value) form.elements.title.value = f.name.replace(/\.[^.]+$/, '');
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const file = form.elements.file.files[0];
    if (!form.elements.cover.files.length) fd.delete('cover');
    const dur = await audioDuration(file);
    if (dur) fd.set('duration', dur);

    const bar = $('#upload-progress'); bar.classList.remove('hidden');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', API + '/api/songs');
    xhr.upload.onprogress = (ev) => { bar.firstElementChild.style.width = `${(ev.loaded / ev.total) * 100}%`; };
    xhr.onload = () => {
      const data = JSON.parse(xhr.responseText || '{}');
      if (xhr.status === 201) {
        log('upload_song', { id: data.id, title: data.title, size: data.size });
        dlg.close(); toast(`"${data.title}" uploaded`);
        state.view = 'library'; loadGenres(); refresh();
      } else toast(data.error || 'Upload failed', true);
    };
    xhr.onerror = () => toast('Network error while uploading', true);
    xhr.send(fd);
  };
  dlg.showModal();
}

async function importLocal() {
  log('import_local_open_dialog');
  const res = await desktop.importLocalFiles();
  if (res.canceled) return;
  const ok = res.uploaded.length; const bad = res.failed.length;
  toast(`${ok} imported${bad ? `, ${bad} failed` : ''}`, bad > 0 && ok === 0);
  state.view = 'library'; loadGenres(); refresh();
}

// ---------------- player ----------------
function playFrom(list, i) {
  state.queue = [...list];
  state.index = i;
  playCurrent();
}

function playCurrent() {
  const song = state.queue[state.index];
  if (!song) return;
  audio.src = songSrc(song);
  audio.play().catch((e) => toast('Could not play: ' + e.message, true));
  $('#np-title').textContent = song.title;
  $('#np-artist').textContent = song.artist + (song.album ? ` · ${song.album}` : '');
  $('#np-cover').innerHTML = thumbHtml(song);
  $('#lcd-freq').textContent = `FM ${freqFor(song.id)}`;
  const marquee = $('#np-title').parentElement;
  marquee.classList.remove('scroll');
  requestAnimationFrame(() => marquee.classList.toggle('scroll', marquee.scrollWidth > marquee.clientWidth));
  document.title = `${song.title} · ${song.artist} — TuneBox FM`;
  markPlayingRow();
  log('play_song', { id: song.id, title: song.title, source: song.localUrl ? 'local' : 'stream' });
  if (!song.localUrl) api(`/api/songs/${song.id}/play`, { method: 'POST' }).catch(() => {});
  if (desktop) desktop.notify(song.title, song.artist);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title, artist: song.artist, album: song.album,
      artwork: coverSrc(song) ? [{ src: coverSrc(song) }] : [],
    });
  }
}

function next(auto = false) {
  if (!state.queue.length) return;
  if (auto && state.repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (state.shuffle && state.queue.length > 1) {
    let n; do { n = Math.floor(Math.random() * state.queue.length); } while (n === state.index);
    state.index = n;
  } else if (state.index < state.queue.length - 1) state.index++;
  else if (state.repeat === 'all' || !auto) state.index = 0;
  else return; // end of queue
  if (!auto) log('next');
  playCurrent();
}

function prev() {
  if (!state.queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  state.index = (state.index - 1 + state.queue.length) % state.queue.length;
  log('previous');
  playCurrent();
}

function togglePlay() {
  if (!audio.src) { if (state.songs.length) playFrom(state.songs, 0); return; }
  if (audio.paused) { audio.play(); log('resume'); } else { audio.pause(); log('pause'); }
}

function setupPlayer() {
  $('#btn-play').onclick = togglePlay;
  $('#btn-next').onclick = () => next(false);
  $('#btn-prev').onclick = prev;
  $('#btn-shuffle').onclick = () => {
    state.shuffle = !state.shuffle;
    $('#btn-shuffle').classList.toggle('on', state.shuffle);
    log('toggle_shuffle', { on: state.shuffle });
  };
  $('#btn-repeat').onclick = () => {
    state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat];
    const b = $('#btn-repeat');
    b.classList.toggle('on', state.repeat !== 'off');
    b.classList.toggle('one', state.repeat === 'one');
    log('toggle_repeat', { mode: state.repeat });
  };

  let seeking = false;
  const setMode = (playing) => {
    setIcon($('#btn-play'), playing ? 'pause' : 'play');
    $('#lcd-mode').textContent = playing ? 'PLAY' : 'PAUSE';
    document.body.classList.toggle('is-playing', playing);
  };
  audio.onplay = () => setMode(true);
  audio.onpause = () => setMode(false);
  audio.onended = () => next(true);
  audio.onloadedmetadata = () => { $('#time-total').textContent = fmtTime(audio.duration); };
  audio.ontimeupdate = () => {
    if (seeking) return;
    $('#time-current').textContent = fmtTime(audio.currentTime);
    $('#seek').value = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  };
  audio.onerror = () => { if (audio.src) toast('Error loading audio', true); };

  const seek = $('#seek');
  seek.oninput = () => { seeking = true; $('#time-current').textContent = fmtTime((seek.value / 100) * audio.duration); };
  seek.onchange = () => {
    seeking = false;
    if (audio.duration) { audio.currentTime = (seek.value / 100) * audio.duration; log('seek', { to: Math.round(audio.currentTime) }); }
  };

  const vol = $('#volume');
  let savedVol = 0.8;
  try { savedVol = parseFloat(localStorage.getItem('tunebox.volume') ?? '0.8'); } catch {}
  vol.value = audio.volume = savedVol;
  vol.oninput = () => { audio.volume = vol.value; try { localStorage.setItem('tunebox.volume', vol.value); } catch {} };
  vol.onchange = () => log('volume', { value: +vol.value });

  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', togglePlay);
    navigator.mediaSession.setActionHandler('pause', togglePlay);
    navigator.mediaSession.setActionHandler('nexttrack', () => next(false));
    navigator.mediaSession.setActionHandler('previoustrack', prev);
  }

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    if (e.code === 'ArrowRight' && e.shiftKey) next(false);
    if (e.code === 'ArrowLeft' && e.shiftKey) prev();
  });

  if (desktop) desktop.onMediaKey((key) => {
    if (key === 'playpause') togglePlay();
    if (key === 'next') next(false);
    if (key === 'prev') prev();
  });
}

// ---------------- live synchronization ----------------
// The server announces every change on /api/events (Server-Sent Events), whichever
// client made it: another browser, the desktop app or the Android app.
let events = null;
let syncTimer = null;

function connectEvents() {
  events?.close();
  events = new EventSource(API + '/api/events');
  events.addEventListener('hello', () => { setOnAir(true); syncNow(); }); // also after a reconnection
  events.addEventListener('change', (ev) => {
    const change = JSON.parse(ev.data);
    if (change.entity === 'playlist' && change.action === 'deleted' && change.id === state.playlistId && state.view === 'playlist') {
      state.view = 'library';
    }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 100); // group bursts of changes
  });
  events.onerror = () => setOnAir(false); // EventSource retries by itself
}

function setOnAir(on) {
  $('.on-air').classList.toggle('off', !on);
  $('#on-air-text').textContent = on ? 'ON AIR' : 'OFF AIR';
}

async function syncNow() {
  loadPlaylists(); loadGenres();
  if (state.view === 'library' || state.view === 'playlist') await refresh();
  updateNowPlaying();
}

// If the song being played was edited somewhere else, show its new metadata.
function updateNowPlaying() {
  const current = state.queue[state.index];
  const fresh = current && !current.localUrl && state.songs.find((s) => s.id === current.id);
  if (!fresh) return;
  state.queue[state.index] = fresh;
  $('#np-title').textContent = fresh.title;
  $('#np-artist').textContent = fresh.artist + (fresh.album ? ` · ${fresh.album}` : '');
}

// ---------------- settings (Electron) ----------------
async function openSettings() {
  const fd = await promptDialog('TuneBox server',
    `<label>Server URL<input name="url" required value="${esc(API)}" placeholder="http://127.0.0.1:3000"></label>`);
  if (!fd) return;
  API = fd.get('url').trim().replace(/\/+$/, '');
  await desktop.setServerUrl(API);
  log('change_server', { url: API });
  toast('Server updated');
  connectEvents();
  loadPlaylists(); loadGenres(); refresh();
}

// ---------------- init ----------------
async function init() {
  hydrateIcons();
  if (desktop) {
    document.body.classList.add('is-electron');
    API = (await desktop.getConfig()).serverUrl;
    log('app_start', { server: API });
  }

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.view;
    log('navigate', { view: state.view });
    refresh();
  }));
  document.querySelector('[data-action="upload"]').onclick = openUpload;
  document.querySelector('[data-action="import-local"]').onclick = importLocal;
  document.querySelector('[data-action="settings"]').onclick = openSettings;
  $('#new-playlist').onclick = createPlaylist;
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  let searchTimer;
  $('#search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.view = 'library';
      if ($('#search').value) log('search', { q: $('#search').value });
      refresh();
    }, 300);
  });
  $('#genre-filter').onchange = () => { state.view = 'library'; log('filter_genre', { genre: $('#genre-filter').value }); refresh(); };
  $('#sort').onchange = () => { state.view = 'library'; refresh(); };

  setupPlayer();
  await Promise.all([loadPlaylists(), loadGenres()]);
  refresh();
  connectEvents();
}

init();
