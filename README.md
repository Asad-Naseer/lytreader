# LytReader

A minimal, local-first EPUB web reader featuring Paged & Scrolled modes, offline PWA support, Dropbox sync, and neural Read Aloud.

## Try It Online

**[Open LytReader in your browser](https://asad-naseer.github.io/lytreader/)**

* **Works anywhere:** Use it online on **Windows, macOS, Linux, Android, or iOS** in any modern browser. On Windows/desktop you can install it as a standalone PWA from Chrome or Edge (**Install App**).
* **Offline use:** After opening the app once, install it from your browser (**Install App** / **Add to Home Screen**) to use it completely offline.
* **Local-first:** Books, progress, highlights, and reading stats are stored locally in your browser (`localForage`)—no account required unless you want cloud sync.

---

## Features

* **Paged & Scrolled Modes:** Switch between **Scrolled** mode (with chapter-boundary overscroll) and **Paginated** mode (automatic two-page spread on wide screens, swipe, wheel, and edge-tap turns), with adjustable font size (`50%–300%`), smart justification, and independent Light/Dark themes.
* **Annotations & Navigation:** Multi-color highlights with notes, **Copy**, **Define**, **Extend** (across pages or existing highlights), in-book search (with backwards-only mode), TOC/Highlights/Photos sidebar, image zoom-open with copy-to-clipboard and save actions, and a **Return to original position** bar after jumping.
* **Offline Neural Read Aloud:** Powered in-browser by Piper TTS (`en_GB-jenny_dioco-medium`) via WebAssembly with sentence highlighting, tap-to-jump, auto page/chapter advance, `0.85x–2x` speed, and lock-screen/headset controls.
* **Library & Reading Stats:** Cover extraction, book pinning, shelf search, JSON export/restore backups, and daily reading logs (progress %, reading time, and WPM).
* **Dropbox Sync:** OAuth 2.0 PKCE sync for EPUBs (including chunked uploads for >140 MB files), reading positions, highlights & notes, pins, reader theme, and daily stats.

---

## Keyboard Shortcuts

Press `/` anywhere in the app to open the shortcuts modal.

| Context | Key | Action |
| :--- | :--- | :--- |
| **Global** | `/` | Open keyboard shortcuts |
| **Reader** | `A` / `S` | Scroll 30% up / down (Previous / next page in Paged mode) |
| **Reader** | `←` / `→` | Previous / next page (Paged mode) |
| **Reader** | `Space` / `Shift + Space` | Next / previous page or chapter |
| **Reader** | `Shift + T` (or `Caps Lock + T`) | Toggle reader theme |
| **Reader** | `Esc` | Cancel / close menu or return to shelf |
| **Read Aloud** | `Space` | Play / pause Read Aloud |
| **Read Aloud** | `←` / `→` | Previous / next line |
| **Shelf** | `S` | Sync library with Dropbox |
| **Shelf** | `Shift + T` (or `Caps Lock + T`) | Toggle shelf theme |
| **Shelf** | `Esc` | Close open menu, search, or modal |

---

## Native Apps (Linux AppImage + Android APK)

The same codebase also builds native clients:

- **Linux x64 AppImage** (Electron + `electron-updater`, published via GitHub Releases)
- **Android APK** (Capacitor, Android 8.0 / API 26+, sideloaded APK updates via in-app download + Android installer prompt)

Both native builds check for updates on startup, ask before downloading, and keep an **Updates** section in the library sidebar so a declined update can be downloaded/installed later.

### Downloads

Get the latest builds from **[GitHub Releases](https://github.com/Asad-Naseer/lytreader/releases/latest)**:

- **Linux x64:** Download `LytReader-<version>-x86_64.AppImage`, make it executable (`chmod +x LytReader-*.AppImage`), and run it. No installation required. If your distro lacks FUSE 2, install `fuse2` or launch with `--appimage-extract-and-run` (in-app updates require launching the AppImage file directly).
- **Android 8.0+:** Download `LytReader-<version>.apk`, allow installs from unknown sources when prompted, and open it. Updates can be checked and installed from within the app (Android will show its installer confirmation).
- **Windows, macOS, iOS, and everything else:** Use the [web app](https://asad-naseer.github.io/lytreader/) — it works in any modern browser and can be installed as an offline PWA. There is no native Windows build yet.

### Local native builds

```bash
bun install
bun run appimage   # -> release/LytReader-<version>-x86_64.AppImage + release/latest-linux.yml
bun run apk        # -> release/LytReader-<version>.apk + release/android-latest.json
```

Prerequisites for the local Android build: JDK 21, Android SDK (platform 37 / build-tools 37, platform-tools) and Node.js 24+ for the Capacitor CLI. The Android release signing key lives outside the repository at `~/.config/lytreader/android/` (`lytreader-release.keystore` + `keystore.properties`); back that folder up — losing it prevents signing accepted APK updates.

Image saving: Linux saves to `~/Pictures/LytReader/<BookName>/`; Android saves to `Pictures/LytReader/<BookName>/` (MediaStore Images, visible in Gallery). Backup export uses a native Save dialog on Linux and Documents + the share sheet on Android. On Linux distributions without FUSE 2 (package `fuse2`), install it or launch the AppImage with `--appimage-extract-and-run` (self-update requires launching the AppImage file directly).

### Dropbox OAuth redirect URIs

Register these in the Dropbox App Console alongside the existing web URI:

- Web: `https://asad-naseer.github.io/lytreader/` (unchanged)
- Linux/Electron loopback: `http://127.0.0.1:53682/callback`
- Android deep link: `lytreader://oauth`

### Publishing a release (only after testing)

Bump `version` in `package.json`, `versionName` and `versionCode` in `android/app/build.gradle`, rebuild both targets, then run `bun run publish:release` to create the GitHub Release `v<version>` with the AppImage, `latest-linux.yml`, APK and `android-latest.json`. Pushing the release assets to GitHub is what makes in-app updates discoverable.

---

## Tech Stack

React 19 · TypeScript · Vite · Tailwind CSS · `epub.js` · `localForage` · Dropbox SDK · `@realtimex/piper-tts-web` (`onnxruntime-web`) · `vite-plugin-pwa` · Electron · Capacitor

---

## Running Locally

```bash
git clone https://github.com/Asad-Naseer/lytreader.git
cd lytreader
npm install
npm run dev
```

To build for production:

```bash
npm run build
```

> **Self-hosting note:** If deploying outside `/lytreader/` or on your own domain, update `base` in `vite.config.ts` and configure your own Dropbox App Key (`CLIENT_ID`) in `src/utils/dropbox.ts`.

---

## License

Licensed under the [GNU AGPL v3.0](LICENSE).
