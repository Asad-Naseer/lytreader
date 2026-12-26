# AGENTS.md

Project-level guidance for AI coding agents working in this repo.
Keep this file short and factual; update it when conventions change.

## Project

- Name: lytreader
- Stack: Vite + React 19 + TypeScript + Bun (see `package.json`, `vite.config.ts`)
- Branch for app/native work: `feature`. Never push, create git tags, or publish GitHub releases without the user's explicit approval after testing.

## Browser / MCP preferences

- Always use the **browse MCP** (`tools.browse.*`) for browser automation (Chrome).
- Do **not** use the built-in experimental `browser.*` tools — they fail here with a
  browser-engine revision mismatch and surface as a "Script failed" toast.
- Prefer the already-connected Chrome (`chrome-cachyos-x8664`); close tabs you open
  when finished.
- Clipboard verification on Linux: no system `xclip`/`wl-paste`; use a tiny Electron 45 script with `clipboard.read()`/`ClipboardItem` (old `clipboard.readImage`/`writeImage` were removed in Electron 45) or paste into a contenteditable element in Chrome via `browse.press` (captures `image/png` in `paste` event).

## Communication

- Keep responses succinct and to the point.

## UI changes

- When fixing a shared UI pattern (modals, sidebars, menus, buttons), apply the fix to every instance, not only the one mentioned.
- **Back/Escape overlay stack:** every modal/menu/sidebar must register with `registerBackHandler` from `src/platform` when open; return `true` to consume Back/Escape. The stack is LIFO. Android hardware Back and the global capture-phase Escape listener both dispatch through `dispatchBackHandler()` (active on all targets). Root reader exit is registered separately. In the reader, `useReaderNavigation` also forwards Escape from the epub iframe to `dispatchBackHandler()` before exiting. New overlays must use this stack rather than adding duplicate Escape listeners. Iframe/rendition Escape dispatch path lives in `useReaderNavigation.ts`.
- Desktop AppImage Escape behavior must match Android back: close topmost menu/modal/sidebar first (e.g. image Save menu → image viewer → stay in reader), then leave reader to library.

## Reader conventions

- **CFI double-apply trick:** In `src/components/Reader.tsx` (`displayCfi`), call `await rendition.display(cfi)` twice. The first call can settle on the wrong position/layout in epub.js (especially paginated mode); the second apply makes CFI navigation and position restore reliable. Keep this workaround when refactoring reader navigation/restore logic.
- **Image viewer** (`src/components/ImageViewerModal.tsx`): full-screen modal on web/Linux/Android; wheel/pinch zoom, drag pan, close via X/backdrop/Android Back/Escape; no +/− buttons or double-tap zoom; right-click/long-press opens custom action menu with **Copy image** and **Save image** (touch uses bottom sheet). Copy goes through `copyImageToClipboard` in `src/platform/index.ts`: normalizes non-PNG images to PNG via canvas, then web uses `navigator.clipboard.write(ClipboardItem)`; Electron calls IPC `app:copy-image` which uses Electron 45's async `clipboard.write([new ClipboardItem({ "image/png": new Blob(...) })])` (NOT removed `writeImage`/`nativeImage` sync APIs); Android calls native plugin `copyImage`, which writes a timestamped PNG in app cache (`cache/clipboard/`) and sets `ClipboardManager` primary clip to a `FileProvider` content URI with `image/png` MIME. Success toast is `Image copied to clipboard`. Save destinations: web browser download (`Image downloaded` toast); Linux `~/Pictures/LytReader/<BookName>/` (toast path); Android `Pictures/LytReader/<BookName>/` via MediaStore Images (`Saved to Pictures/...`, visible in Gallery).
- Touch long-press timer is 380 ms; backdrop closes on `pointerdown`; swallow ghost `contextmenu` after touch long-press.

## Native targets (web / Electron / Android)

- Web stays default target: `bun run dev/build/preview/deploy` unchanged (`base: '/lytreader/'`, PWA/SW, GitHub Pages). Native builds set `APP_TARGET=desktop|android` in `vite.config.ts`, disable PWA, use relative base, output `dist-desktop` / `dist-android`, and copy vendored Piper/ONNX runtime into `tts/` from `.cache/tts-runtime` (fetched by `bun run prepare:tts`; TTS worker receives `ttsBaseUrl` in native builds). Web keeps CDN runtime + PWA caching; all targets use the awaited OPFS voice cache (`downloadVoiceToOpfs`) in `src/utils/piperTtsWorker.ts` (`.part` then atomic rename/copy fallback).
- Shared platform code lives in `src/platform/`: `target.ts` compile-time target/version (`__APP_VERSION__` from `package.json`), `index.ts` external URLs, backup/image saving/copying, Dropbox redirect flow, back stack, app-state hooks, `useAppUpdater.ts`, `electronBridge.ts` types, `nativePlugin.ts` Capacitor plugin wrapper. Native-only UI is gated with `isNative`/`isDesktop`/`isAndroid`; web must not show Updates UI. Electron preload exposes `window.lytreader` (allowlisted IPC only); renderer never gets Node access. New Electron IPC requires matching changes in `electron/main.cjs`, `electron/preload.cjs`, and `src/platform/electronBridge.ts`.
- Electron: `electron/main.cjs` + `electron/preload.cjs`; serves `dist-desktop` via secure `app://lytreader/` custom protocol (needed for IndexedDB/OPFS/WASM workers), `electron-builder.yml` targets x64 AppImage with GitHub publish `Asad-Naseer/lytreader`. Window state saved to userData. Backup export uses native Save dialog; image save writes directly to `~/Pictures/LytReader/<BookName>/`; Dropbox uses loopback `http://127.0.0.1:53682/callback`. `electron-updater` uses `autoDownload = false`; `autoInstallOnAppQuit = true`; optional `LYTREADER_UPDATE_URL` generic feed for local mock testing. Self-update requires launching the AppImage file directly (not `--appimage-extract-and-run`).
- Android: Capacitor 9 project in `android/`, `capacitor.config.ts` (`webDir: dist-android`, `server.androidScheme: 'https'`, `SystemBars` inset handling, Keyboard resize, `com.lytreader.app`). Custom native plugin `android/app/src/main/java/com/lytreader/app/LytReaderNativePlugin.java` handles pictures image saving (`Pictures/LytReader/<BookName>/` via MediaStore Images on API 29+, legacy path + scanner below), clipboard image copy (cache PNG + FileProvider URI), native JSON fetch (avoids WebView CORS), SHA-256-verified APK download/progress, installer launch via FileProvider. `FileProvider` paths in `res/xml/file_paths.xml` already allow cache/files/external-files. Back button behavior: close modal/menu/sidebar → reader to library → exit app; portrait/landscape supported; status/nav bar style matches theme; safe areas via `viewport-fit=cover` and `env(safe-area-inset-*)`; keyboard resizes viewport. Dropbox redirect URI `lytreader://oauth`. Launcher icons under `mipmap-*`: adaptive background and legacy icons must stay **white** behind the black book glyph (asset regeneration can revert this to dark — re-apply white backgrounds if regenerating). Release signing lives outside git at `~/.config/lytreader/android/` (`lytreader-release.keystore` + `keystore.properties`, referenced by `android/app/build.gradle`); never commit it, and back it up — the same key is required for accepted APK updates. Do not install debug-signed builds over release builds; matching signing key preserves user data.
- Native updater UX (both): startup check (~1.2 s) → prompt before download → library sidebar `UpdateSection` always available to check/download/install later → prompt after download. State phases in `useAppUpdater.ts`. Electron updater state is pushed over IPC; install calls `autoUpdater.quitAndInstall(false, true)`. Android update metadata is `android-latest.json` at the **latest** GitHub release (`https://github.com/Asad-Naseer/lytreader/releases/latest/download/android-latest.json`; override via `VITE_ANDROID_UPDATE_METADATA_URL`), checked using `versionCode` first (fallback semver), then downloads APK from metadata URL, verifies SHA-256, writes to external files `updates/`, opens Android installer via `ACTION_VIEW` + FileProvider. If "install unknown apps" permission is missing, `installApk` opens the settings screen and `useAppUpdater` retries on app resume. Metadata `notes` is shown in the Android update prompt.
- Android update test notes: Samsung phone `R5CRB12Q0KB` (SM_A528B); authorized via toolchain `adb`. Don't `pm clear`/uninstall a build when preserving user data/Dropbox/imported books. Samsung Dual App creates a clone in user `95`; `pm list packages --user 0` and `--user 95` can both show the same package (remove clone with `pm uninstall --user 95 com.lytreader.app`).
- AppImage test notes: `APPIMAGE_EXTRACT_AND_RUN=1` works for UI/CDP tests but does not exercise real self-update. Before relaunching, kill stale `/tmp/.mount_*/lytreader` and `/tmp/appimage_extracted_*/lytreader` processes — Electron single-instance lock makes new `--remote-debugging-port=9222` launches exit silently. Direct AppImage launch (FUSE, `/dev/fuse` present) passes Electron flags like `--remote-debugging-port=9222 --remote-allow-origins=*`; real update test should run a copy of the old AppImage from a temp dir directly so the downloaded update replaces that copy, not `release/`.
- Native artifacts are built locally into `release/` (gitignored). Never overwrite or delete an already-published GitHub release/tag; bump the version instead. `release/` is not committed. Build output names: `LytReader-<version>-x86_64.AppImage`, `latest-linux.yml`, `LytReader-<version>.apk`, `android-latest.json`.

## Release process (only after explicit approval)

1. Test changes on web, Linux AppImage, and Android APK (including relevant updater/clipboard/back behavior).
2. Bump version manually: `package.json` `version`, and `android/app/build.gradle` `versionName` + increment `versionCode` (must match package version or `build-android.mjs` throws). `src/platform/target.ts` fallback is only for non-Vite contexts.
3. Rebuild: `bun run build` (web), `bun run appimage` → `release/...`, `bun run apk` → `release/...` (requires toolchain env; `apk` signs with release key and writes SHA-256 metadata).
4. Commit changes on `feature` and push `git push origin feature` (explicit approval required).
5. Publish from clean tree: `bun run publish:release` (optionally `bun run publish:release -- --summary "New feature: ..."`). Script requires all 4 assets, refuses an existing release tag, targets the current branch, creates tag `v<version>` and release with `--latest`, and appends summary to GitHub notes and Android metadata notes. Use minimal notes; mention in-app updates. Verify with `gh release view v<version>`. If `gh release create` is interrupted it may leave a draft with only some assets uploaded: inspect with `gh release list`, upload missing files with `gh release upload v<version> <asset> --repo Asad-Naseer/lytreader`, then publish via `gh release edit v<version> --draft=false --latest --title "LytReader <version>"`; verify all 4 assets and local/uploaded digests match. Never overwrite an already-published release.
6. Never rebuild an already-published version; publish a new patch version instead. In-app updates on both platforms read the **latest** GitHub release assets (`latest-linux.yml` for Electron, `android-latest.json` for Android).

## Testing conventions

- Typecheck: `bunx tsc -b`. Repo-wide `bun run lint` has pre-existing errors (e.g. `no-explicit-any` in `HighlightNoteIndicators.tsx`/`useReaderNavigation.ts`); run targeted eslint on modified files and don't regress them.
- Local toolchain env (this machine): `source ~/.local/share/lytreader-toolchain/env.sh` (Node 24, JDK 21, `ANDROID_HOME=~/Android/Sdk`, adb on PATH).
- Test EPUB fixture exists at `/tmp/opencode/test-book.epub` (outside repo; has text + illustration image). Web origin used in testing: `http://127.0.0.1:4173/lytreader/` with `bunx vite preview --host 127.0.0.1 --port 4173` after `bun run build`.
- Android device testing: install release APK with `adb install -r release/LytReader-<version>.apk`; drive UI with `adb shell input tap/swipe/text/keyevent` and `adb exec-out screencap -p`; stop app with `adb shell am force-stop com.lytreader.app`. Clipboard check: `adb shell dumpsys clipboard` should show a `content://com.lytreader.app.fileprovider/...` image/png URI; ideally paste into another app to confirm.
- AppImage CDP testing: launch with `APPIMAGE_EXTRACT_AND_RUN=1 ... --remote-debugging-port=9222 --remote-allow-origins=*`; Electron userData lives at `~/.config/LytReader`. Mock Electron update feed via `LYTREADER_UPDATE_URL` serving a local `latest-linux.yml` (use `bunx http-server`/python) for non-published check/download/prompt tests; clean mock cache/processes afterward. Note `electron-updater` caches downloads; real update test should use published vN and vN+1.
- Real Linux in-app update test: copy `release/LytReader-<old>-x86_64.AppImage` to a temp dir and launch it directly (FUSE, no `APPIMAGE_EXTRACT_AND_RUN`) with CDP flags. Open sidebar → Check for Updates; GitHub release visibility can lag briefly after publishing, so retry if it initially reports the old version. Download Update uses differential download; Restart & Install renames/replaces the temp AppImage with `LytReader-<new>-x86_64.AppImage` (verify sha256 equals published artifact) and relaunches without the original CLI args, so relaunch the updated file with CDP to confirm `window.lytreader.getAppInfo().version` and library preservation. Clean temp dirs and `~/.cache/lytreader-updater` after tests.
- Real Android in-app update test: uninstall test builds / install published old APK clean, optionally import `/tmp/opencode/test-book.epub`; startup check shows Update Available (metadata notes shown). `Download Update` from sidebar/prompt downloads + SHA-256 verifies APK; `Install Update` opens Android Settings for "Install unknown apps" if not granted, then auto-opens installer on resume (accept toggle, press Back). Samsung/Google Play Protect may show "App scan recommended" → More details → "Install without scanning" for sideloaded updates. Verify `adb shell dumpsys package com.lytreader.app | grep -E 'versionCode=|versionName='` bumped and library data survived. Samsung Dual App can reappear in user 95 after reinstall; remove with `pm uninstall --user 95 com.lytreader.app` if a single icon is desired.
- Known minor issue (v1.0.0/v1.0.1): Linux update prompt renders GitHub Atom feed release notes as raw text including `<p>`/`<ul>` HTML tags; consider stripping HTML in `normalizeReleaseNotes` in a future version. Android metadata notes are plain text and display correctly.

## Commands

- Install: `bun install`
- Dev: `bun run dev`
- Build (web): `bun run build`
- Lint: `bun run lint`
- Preview: `bun run preview`
- Deploy: `bun run deploy` (`predeploy` runs build)
- Native web builds: `bun run build:desktop`, `bun run build:android` (both run `prepare:tts` first)
- Linux AppImage: `bun run appimage` → `release/LytReader-<version>-x86_64.AppImage`, `release/latest-linux.yml`
- Android APK: `bun run apk` → `release/LytReader-<version>.apk`, `release/android-latest.json` (requires JDK 21 + Android SDK; defaults to `~/.local/share/lytreader-toolchain` and `~/Android/Sdk` when env vars are unset)
- Publish release (only after explicit user approval): `bun run publish:release` (optional `-- --summary "..."`); script lives in `scripts/publish-release.mjs`
- Local toolchain env (this machine): `source ~/.local/share/lytreader-toolchain/env.sh`
- Test device: `adb devices` (Samsung phone must accept USB debugging prompt)

## Dropbox OAuth redirect URIs

Registered in Dropbox console: `http://localhost:5173/lytreader/`, `https://asad-naseer.github.io/lytreader/`, `lytreader://oauth`, `http://127.0.0.1:53682/callback`.
