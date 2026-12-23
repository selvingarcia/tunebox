# TuneBox

**A self-hosted music library that stays in sync on your browser, your desktop and your phone.**

[![Watch the presentation video](docs/screenshots/video-thumbnail.png)](https://github.com/selvingarcia/tunebox/releases/download/v1.0/tunebox-presentation.mp4)

*▶ Click the image to watch the presentation video.*

## Project Overview

**Problem.** People who own music files (their own recordings, a band's demos, Creative Commons tracks) end up with copies scattered over several devices. Streaming services solve the syncing but keep the control: you cannot freely share your own files with a small group, and the library is not yours.

**Goal.** Run one small server on your own PC. Upload songs from any device, and stream, edit and organize the same library from every other one.

**What makes it work.** One Node.js server owns the data. Three clients talk to the same REST API, and the server pushes every change to all of them through Server-Sent Events, so nobody has to press "reload".

| Component | Technology | Highlights |
|---|---|---|
| [`server_src/`](server_src) | Node.js, Express | REST API, audio streaming with HTTP `Range`, live events, serves the browser client |
| [`server_src/public/`](server_src/public) | HTML, CSS, JavaScript (no framework) | Library, search, upload, playlists, player |
| [`electron_src/tunebox-desktop/`](electron_src/tunebox-desktop) | Electron | **Hybrid**: local UI and files + remote API. Offline downloads, import from disk, activity log, media keys |
| [`android_src/TuneBoxApp/`](android_src/TuneBoxApp) | Kotlin, Media3 ExoPlayer, OkHttp | Native app with library, search, upload, playlists and player |

![Browser client](docs/screenshots/web.png)

| Desktop (Electron) | Android |
|---|---|
| ![Desktop client](docs/screenshots/desktop.png) | <img src="docs/screenshots/android.png" alt="Android client" width="260"> |

Documents: [specification and API](docs/SPECIFICATIONS.md) · [presentation slides](docs/TuneBox-slides.pdf)

## Prerequisites & Build Tools

- **Node.js v24** (includes `npm`)
- **Android Studio** with an emulator (API 24 or newer) and Android SDK Platform 35, which Android Studio offers to install if it is missing
- Internet access for the first build (npm, Electron and Gradle packages)

Nothing else is needed: no database, no native modules, no environment variables. Port **3000** must be free.

## How to Build & Run

Run all commands from the repository root. Keep the server running while you use the clients.

### 1. Server and browser client

```bash
cd server_src
npm install
npm start
```

Open **<http://127.0.0.1:3000>** in a browser.

The library starts empty. To add four demo songs and a playlist, run this in a **second terminal** (the audio is synthesized by the script):

```bash
cd server_src
npm run seed
```

You can also use **Upload song** with any MP3, WAV, OGG, M4A, AAC, FLAC or WEBM file of up to 50 MB.

### 2. Electron client

In another terminal:

```bash
cd electron_src/tunebox-desktop
npm install
npm start
```

The first `npm start` may take a while, because it can download the Electron binary. The app connects to `http://127.0.0.1:3000`; use **Server** in the sidebar to change it.

> Keep the repository folders together: the desktop app loads its interface from `server_src/public` on the local disk.

### 3. Android client

1. In Android Studio choose **Open** and select the folder `android_src/TuneBoxApp`.
2. Wait for the Gradle sync to finish.
3. Start an emulator and press **Run ▶**.

The app connects to `http://10.0.2.2:3000`, which is the host PC as seen from the emulator. Cleartext HTTP is enabled in the manifest. The gear icon changes the server address.

From the command line (needs JDK 17–24 and `ANDROID_HOME`), with an emulator running:

```bash
cd android_src/TuneBoxApp
./gradlew installDebug        # Windows: gradlew.bat installDebug
```

### 4. Check the synchronization

1. Open the three clients side by side. All of them should show **ON AIR**.
2. In the browser, edit a song title (pencil icon). It changes in Electron and Android by itself.
3. In Android, create a playlist with **+**. It appears in the browser and Electron sidebars.
4. Stop the server: the clients change to **OFF AIR**. Start it again and they reconnect and refresh.
5. In Electron, download a song, stop the server and play it from **Offline downloads**.

### Tests

```bash
cd server_src
npm test
```

The tests start a real server with a temporary data folder and cover the song life cycle, byte ranges, upload validation and the live events.

## Troubleshooting

| Problem | Solution |
|---|---|
| `EADDRINUSE ... 3000` | Another program uses the port. Close it, or run `PORT=4000 npm start` and change the address in the clients. |
| A client shows **OFF AIR** | Check that the server is running and the address is right (`127.0.0.1` on the PC, `10.0.2.2` in the emulator). |
| Electron fails to install | Run `npx install-electron` inside `electron_src/tunebox-desktop`, then `npm start`. |
| Android Studio reports an incompatible Gradle JDK | Choose a JDK from 17 to 24 in **Settings → Build Tools → Gradle → Gradle JDK**. |

## Known limitations

- There are no user accounts: anyone who can reach the server can edit the library. Use it on a trusted network.
- The playing song and position belong to each device; the library, playlists and play counts are what is synchronized.
- The Android app stops the music when its screen is closed, and it has no offline downloads.
