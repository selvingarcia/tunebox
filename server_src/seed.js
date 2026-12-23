// Fills an empty server with demo songs. The audio is synthesized here (square-wave
// chiptunes), so the repository contains no binaries and no copyrighted music.
// Usage: start the server, then run `npm run seed` in another terminal.
const SERVER = process.env.SERVER || 'http://127.0.0.1:3000';
const RATE = 22050;

const SONGS = [
  { title: 'Pixel Sunrise', artist: 'The Square Waves', album: 'Boot Sequence', genre: 'Chiptune', bpm: 120, root: 261.63, chords: [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]] },
  { title: 'Midnight Packet', artist: 'Loopback', album: '127 Nights', genre: 'Synthwave', bpm: 96, root: 220, chords: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]] },
  { title: 'Three-Way Handshake', artist: 'SYN & ACK', album: 'Connected', genre: 'Chiptune', bpm: 140, root: 293.66, chords: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]] },
  { title: 'Slow Start', artist: 'Loopback', album: '127 Nights', genre: 'Ambient', bpm: 70, root: 196, chords: [[0, 4, 7], [5, 9, 12], [2, 5, 9], [7, 11, 14]] },
];
const SECONDS = 32;

function synth({ bpm, root, chords }) {
  const pcm = Buffer.alloc(RATE * SECONDS * 2);
  const beat = 60 / bpm;
  const freq = (semitones) => root * 2 ** (semitones / 12);
  const square = (f, t) => (Math.sin(2 * Math.PI * f * t) >= 0 ? 1 : -1);
  const triangle = (f, t) => 2 * Math.abs(2 * ((f * t) % 1) - 1) - 1;
  for (let i = 0; i < RATE * SECONDS; i++) {
    const t = i / RATE;
    const chord = chords[Math.floor(t / (beat * 4)) % chords.length];
    const step = Math.floor(t / (beat / 2));
    const inStep = (t % (beat / 2)) / (beat / 2);
    const inBeat = t % beat;
    const lead = square(freq(chord[step % 3] + (step % 4 === 3 ? 12 : 0)), t) * (1 - inStep) * 0.16;
    const bass = triangle(freq(chord[0]) / 4, t) * 0.3;
    const kick = Math.sin(2 * Math.PI * 55 * inBeat) * Math.exp(-inBeat * 18) * 0.4;
    const fade = Math.min(1, t * 4, (SECONDS - t) / 2);
    pcm.writeInt16LE(Math.round((lead + bass + kick) * fade * 30000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function call(path, options) {
  const res = await fetch(SERVER + path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(`${path}: ${body.error}`);
  return body;
}
const post = (path, body) => call(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

async function main() {
  const existing = new Set((await call('/api/songs')).songs.map((s) => s.title));
  const added = [];
  for (const song of SONGS) {
    if (existing.has(song.title)) { console.log(`skip   ${song.title}`); continue; }
    const form = new FormData();
    form.append('file', new Blob([synth(song)], { type: 'audio/wav' }), `${song.title}.wav`);
    for (const key of ['title', 'artist', 'album', 'genre']) form.append(key, song[key]);
    form.append('duration', String(SECONDS));
    added.push(await call('/api/songs', { method: 'POST', body: form }));
    console.log(`added  ${song.title}`);
  }
  if (added.length >= 2) {
    const playlist = await post('/api/playlists', { name: 'Study session', description: 'Demo playlist' });
    for (const song of added.slice(0, 2)) await post(`/api/playlists/${playlist.id}/songs`, { songId: song.id });
  }
}

main().catch((e) => {
  console.error(`Seed failed: ${e.message}. Is the server running on ${SERVER}?`);
  process.exit(1);
});
