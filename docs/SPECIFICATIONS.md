# TuneBox — Technical Specification

## 1. Title

**TuneBox — a self-hosted music streaming web application**

## 2. Purpose / Objectives

TuneBox lets a group of users keep a shared music library on their own server and listen to it from any device, the way Spotify works, but with music they upload themselves.

Objectives:

- Upload audio files (MP3, WAV, OGG, M4A, AAC, FLAC) with metadata (title, artist, album, genre, cover image) to a central server.
- Stream songs from the server with seeking support (HTTP `Range` requests / `206 Partial Content`).
- Organize music in playlists, and search or filter the library.
- Provide three clients that use the same REST API: a browser client, an Electron desktop client that also uses local resources through IPC, and a native Android app.
- Keep all clients synchronized: a change made in one of them appears in the others without reloading.

### Architecture

```
 Browser client          Electron client             Android client
 (served by server)      (local UI + local files)    (native Kotlin)
 127.0.0.1:3000          127.0.0.1:3000              10.0.2.2:3000
        |                       |                          |
        |   REST (JSON), audio streams (HTTP Range)        |
        |   GET /api/events (Server-Sent Events)           |
        +-----------------------+--------------------------+
                                |
                     Node.js + Express server
                     data/db.json   uploads/
```

The server is the only source of truth. Clients never talk to each other.

## 3. Functions

### 3.1 Server (Node.js + Express)

- REST API in JSON (section 4).
- Stores audio and cover files on disk (`server_src/uploads/`), and metadata in a JSON database (`server_src/data/db.json`).
- Streams audio with byte-range support, so users can seek and the browser can buffer.
- Counts plays for each song.
- Pushes every change to all connected clients (section 5).
- Serves the browser client as static files.

### 3.2 Browser client

| Function | Description |
|---|---|
| Library | List every song on the server with cover, title, artist, album, genre, play count and duration |
| Search / filter / sort | Search by title, artist or album; filter by genre; sort by newest, title, artist or most played |
| Upload | Upload a song with metadata and an optional cover; shows a progress bar; the duration is read on the client before upload |
| Edit / delete | Edit a song's metadata or delete it from the server |
| Player | Play/pause, next/previous, seek bar, volume (remembered), shuffle, repeat (off / all / one), keyboard shortcuts (Space, Shift+←/→), OS media controls through the Media Session API |
| Playlists | Create, rename, delete; add and remove songs; play a whole playlist |

### 3.3 Electron client

It uses the same UI as the browser client. A **preload script** exposes `window.tunebox` through `contextBridge` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`). Every access to local resources goes through **IPC** to the main process:

| Feature | IPC channel(s) | Local resource used |
|---|---|---|
| **Action log file**: records every action the user performs (play, pause, seek, search, upload, playlist changes, downloads, navigation…) with a timestamp | `log:write` (send), `log:read`, `log:clear`, `log:open-folder` (invoke) | `<userData>/logs/actions.log` |
| Activity log viewer inside the app | `log:read` | log file |
| **Import from PC**: native file dialog to choose several audio files; the main process reads them from disk and uploads them to the server (`Artist - Title.mp3` is turned into artist and title) | `songs:import-local` | file system + native dialog |
| **Offline downloads**: save a song and its cover to `~/Music/TuneBox`, then play it from disk without the server | `downloads:save`, `downloads:list`, `downloads:delete`, `downloads:dir`, `downloads:open-folder`, `shell:show-in-folder` | file system, Finder/Explorer |
| Server settings saved on the device | `config:get`, `config:set-server` | `<userData>/config.json` |
| Desktop notification when the track changes | `notify` | OS notifications |
| Global keyboard media keys (Play/Pause, Next, Previous) | `media-key` (main → renderer) | `globalShortcut` |

Sample log lines:

```
[2026-11-24T15:02:11.512Z] APP_START {"server":"http://127.0.0.1:3000"}
[2026-11-24T15:02:15.031Z] PLAY_SONG {"id":"3f9c…","title":"Intro","source":"stream"}
[2026-11-24T15:02:40.877Z] SEEK {"to":62}
[2026-11-24T15:03:02.120Z] DOWNLOAD_SONG {"id":"3f9c…","title":"Intro","path":"/Users/me/Music/TuneBox/Artist - Intro.mp3"}
```

**Hybrid access.** The window loads the interface from the local disk (`server_src/public`) and the data from the remote API. For this reason downloaded songs can be played when the server is off.

### 3.4 Android client

Native Kotlin app (`minSdk` 24, `targetSdk` 35). The default server is `http://10.0.2.2:3000`; cleartext HTTP is allowed with `android:usesCleartextTraffic="true"`.

| Function | Description |
|---|---|
| Library | Songs with cover, artist, duration and play count; search by title, artist or album |
| Player | Streams with Media3 ExoPlayer; play/pause, next/previous, seek bar; keeps playing across rotations |
| Upload | Picks an audio file with the system file picker and uploads it with its duration |
| Edit / delete | Edits title, artist, album and genre; deletes songs after confirmation |
| Playlists | Create, rename, delete, open, play all; add and remove songs |
| Live sync | Reads `/api/events`, shows ON AIR / OFF AIR and reconnects by itself |
| Server | The address can be changed in the app and is remembered |

| File | Responsibility |
|---|---|
| `Api.kt` | REST calls and event stream (OkHttp) |
| `Models.kt` | `Song` and `Playlist` parsed from JSON |
| `MainViewModel.kt` | Screen state, synchronization loop and player |
| `MainActivity.kt`, `RowAdapter.kt` | User interface |

## 4. Communication Endpoints

Base URL: `http://<server>:3000`. Request and response bodies are JSON (`Content-Type: application/json`) unless noted otherwise. Errors always return `{ "error": "<message>" }` with a 4xx/5xx status.

**Song object**

```json
{
  "id": "3f9c2a8e-6c1d-4a51-9d3e-1b8f0f7e2c11",
  "title": "Intro",
  "artist": "The XX",
  "album": "xx",
  "genre": "Indie",
  "duration": 128,
  "size": 3145728,
  "mimeType": "audio/mpeg",
  "plays": 4,
  "uploadedAt": "2026-11-24T15:00:00.000Z",
  "streamUrl": "/api/songs/3f9c…/stream",
  "coverUrl": "/api/songs/3f9c…/cover"
}
```

(`duration` is in seconds and can be `null`. `coverUrl` is `null` when the song has no cover.)

**Playlist object**

```json
{
  "id": "a1b2…",
  "name": "Road trip",
  "description": "Songs for the car",
  "createdAt": "2026-11-24T15:00:00.000Z",
  "songCount": 2,
  "songIds": ["3f9c…", "77de…"],
  "songs": [ /* Song objects; only in single-playlist responses */ ]
}
```

### 4.1 Songs

| Method | URL path | Parameters | Function / Response |
|---|---|---|---|
| GET | `/api/songs` | Query (all optional): `q` search text (title/artist/album), `genre`, `sort` = `title` \| `artist` \| `plays` (default: newest first) | Lists songs. **200** `{ "count": n, "songs": [Song] }` |
| GET | `/api/songs/:id` | Path: `id` | Gets one song. **200** `Song` · **404** |
| POST | `/api/songs` | **multipart/form-data**: `file` (audio, required, max 50 MB), `cover` (image, optional), `title`, `artist`, `album`, `genre`, `duration` (seconds) | Uploads a song. If `title` is missing, the file name is used. **201** `Song` · **400** missing or invalid file · **413** file too large |
| PUT | `/api/songs/:id` | JSON body: `{ "title"?, "artist"?, "album"?, "genre"? }` | Updates metadata. **200** `Song` · **400** empty title · **404** |
| DELETE | `/api/songs/:id` | Path: `id` | Deletes the song, its files and its playlist entries. **200** `{ "message": "Song deleted", "id": "…" }` · **404** |
| GET | `/api/songs/:id/stream` | Header (optional): `Range: bytes=start-end` | Streams the audio (binary, `Content-Type` = song MIME type, `Accept-Ranges: bytes`). **200** full file · **206** partial content with `Content-Range` · **416** invalid range · **404** |
| GET | `/api/songs/:id/cover` | Path: `id` | Returns the cover image (binary). **200** · **404** |
| POST | `/api/songs/:id/play` | none | Adds one to the play counter (the client calls it when playback starts). **200** `{ "id": "…", "plays": 5 }` · **404** |
| GET | `/api/genres` | none | Lists the genres in use. **200** `{ "genres": ["Indie", "Rock"] }` |

### 4.2 Playlists

| Method | URL path | Parameters | Function / Response |
|---|---|---|---|
| GET | `/api/playlists` | none | Lists playlists (without the song details). **200** `{ "count": n, "playlists": [Playlist] }` |
| POST | `/api/playlists` | JSON: `{ "name": "…", "description"?: "…" }` | Creates a playlist. **201** `Playlist` · **400** missing name |
| GET | `/api/playlists/:id` | Path: `id` | Gets a playlist with its songs. **200** `Playlist` (with `songs`) · **404** |
| PUT | `/api/playlists/:id` | JSON: `{ "name"?, "description"? }` | Renames or updates a playlist. **200** `Playlist` · **400** · **404** |
| DELETE | `/api/playlists/:id` | Path: `id` | Deletes a playlist (the songs stay on the server). **200** `{ "message": "Playlist deleted", "id": "…" }` · **404** |
| POST | `/api/playlists/:id/songs` | JSON: `{ "songId": "…" }` | Adds a song. **201** `Playlist` · **404** playlist or song not found · **409** already in the playlist |
| DELETE | `/api/playlists/:id/songs/:songId` | Path: `id`, `songId` | Removes a song from the playlist. **200** `Playlist` · **404** |

### 4.3 Misc

| Method | URL path | Function / Response |
|---|---|---|
| GET | `/api/health` | Server status. **200** `{ "status": "ok", "songs": n, "time": "ISO-8601" }` |
| GET | `/api/events` | Live change notifications (Server-Sent Events, see section 5) |
| GET | `/` | Serves the browser client (static HTML/CSS/JS) |

### 4.4 Example requests

```bash
# upload
curl -F "file=@intro.mp3" -F "title=Intro" -F "artist=The XX" -F "genre=Indie" http://127.0.0.1:3000/api/songs

# search
curl "http://127.0.0.1:3000/api/songs?q=intro&sort=plays"

# stream the first 1 KB
curl -H "Range: bytes=0-1023" -o part.mp3 http://127.0.0.1:3000/api/songs/<id>/stream

# playlist
curl -X POST -H "Content-Type: application/json" -d '{"name":"Road trip"}' http://127.0.0.1:3000/api/playlists
curl -X POST -H "Content-Type: application/json" -d '{"songId":"<id>"}' http://127.0.0.1:3000/api/playlists/<pid>/songs
```

## 5. Synchronization

Every client keeps `GET /api/events` open (`Content-Type: text/event-stream`). The server sends:

| Message | When | Data |
|---|---|---|
| `hello` | On connection | `{ "revision": n }` |
| `change` | After any successful change | `{ "revision": n, "entity": "song" \| "playlist", "action": "created" \| "updated" \| "deleted" \| "played", "id": "…" }` |
| `: ping` | Every 15 seconds | Comment that keeps the connection alive |

Example: the browser renames a song.

```
Browser                     Server                  Electron / Android
   | PUT /api/songs/:id  ---> |                            |
   |                          | save db.json               |
   | <--- 200 Song            |                            |
   | <--- event: change       | event: change -----------> |
   |                          | <----- GET /api/songs      |
   |                          | 200 { songs } -----------> |
```

Design decisions:

- **Events say what changed, not the new value.** Clients read the current state through REST, so a lost or repeated event cannot leave them with wrong data.
- **`hello` also triggers a full refresh**, so a client that was disconnected recovers the changes it missed.
- **Bursts are grouped.** Clients wait 100 ms after an event before refreshing.
- **SSE instead of WebSocket**: notifications only travel from server to client, SSE is plain HTTP, and browsers reconnect automatically.
- **Conflicts**: the last write received by the server wins.

## 6. Data storage

`server_src/data/db.json` holds the metadata and `server_src/uploads/` the files. Both are created on the first start and are not in the repository. The JSON file is written to a temporary file and then renamed, so an interrupted write does not corrupt it. `TUNEBOX_DATA` and `TUNEBOX_UPLOADS` change these locations (used by the tests), and `PORT` changes the port.

## 7. Limitations

- No authentication. The server is meant for a trusted local network.
- The JSON database is kept in memory and rewritten on each change, which is appropriate for a personal library, not for a large one.
- Playback state (current song, position) is not synchronized between devices.
