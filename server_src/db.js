// Tiny JSON-file "database" so the project has no external DB dependency.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.TUNEBOX_DATA || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true }); // a fresh clone has no data/ folder

function load() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return { songs: [], playlists: [] };
  }
}

let state = load();

function save() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

const newId = () => crypto.randomUUID();

module.exports = {
  DATA_DIR,
  get songs() { return state.songs; },
  get playlists() { return state.playlists; },
  save,
  newId,
};
