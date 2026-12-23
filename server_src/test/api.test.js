// End-to-end API tests against a real server with a temporary data folder.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunebox-test-'));
let server;

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function upload(title, bytes = 1000) {
  const form = new FormData();
  form.append('file', new Blob([Buffer.alloc(bytes, 7)]), 'x.mp3');
  form.append('title', title);
  const res = await fetch(`${BASE}/api/songs`, { method: 'POST', body: form });
  assert.equal(res.status, 201);
  return res.json();
}

// Opens an SSE connection like a client does; next() resolves with the next "change" event.
async function subscribe() {
  const ctrl = new AbortController();
  const res = await fetch(`${BASE}/api/events`, { signal: ctrl.signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function message() {
    while (!buffer.includes('\n\n')) buffer += (await reader.read()).value;
    const end = buffer.indexOf('\n\n');
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return text;
  }
  await message(); // hello
  return {
    async next() {
      for (;;) {
        const m = await message();
        if (m.startsWith('event: change')) return JSON.parse(m.split('data: ')[1]);
      }
    },
    close: () => ctrl.abort(),
  };
}

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, TUNEBOX_DATA: path.join(tmp, 'data'), TUNEBOX_UPLOADS: path.join(tmp, 'uploads') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.once('data', resolve));
});
after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('song lifecycle: upload, search, edit, delete', async () => {
  const song = await upload('Hello World');
  assert.equal((await (await fetch(`${BASE}/api/songs?q=hello`)).json()).count, 1);
  const edited = await (await fetch(`${BASE}/api/songs/${song.id}`, json('PUT', { title: 'Renamed' }))).json();
  assert.equal(edited.title, 'Renamed');
  assert.equal((await fetch(`${BASE}/api/songs/${song.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${BASE}/api/songs/${song.id}`)).status, 404);
});

test('rejected edit does not modify the song', async () => {
  const song = await upload('Keep me');
  assert.equal((await fetch(`${BASE}/api/songs/${song.id}`, json('PUT', { title: '  ' }))).status, 400);
  assert.equal((await (await fetch(`${BASE}/api/songs/${song.id}`)).json()).title, 'Keep me');
});

test('stream supports byte ranges', async () => {
  const { streamUrl } = await upload('Ranges');
  const get = (Range) => fetch(BASE + streamUrl, { headers: { Range } });
  const part = await get('bytes=100-199');
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/1000');
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  assert.equal((await get('bytes=5000-')).status, 416);
});

test('uploads that are not audio are rejected', async () => {
  const form = new FormData();
  form.append('file', new Blob(['hi']), 'notes.txt');
  assert.equal((await fetch(`${BASE}/api/songs`, { method: 'POST', body: form })).status, 400);
});

test('every connected client is notified of a change', async () => {
  const clients = await Promise.all([subscribe(), subscribe(), subscribe()]);
  const song = await upload('Broadcast');
  for (const c of clients) {
    const event = await c.next();
    assert.deepEqual([event.entity, event.action, event.id], ['song', 'created', song.id]);
  }
  const playlist = await (await fetch(`${BASE}/api/playlists`, json('POST', { name: 'Mix' }))).json();
  await fetch(`${BASE}/api/playlists/${playlist.id}/songs`, json('POST', { songId: song.id }));
  assert.equal((await clients[0].next()).action, 'created');
  assert.equal((await clients[0].next()).action, 'updated');
  clients.forEach((c) => c.close());
});
