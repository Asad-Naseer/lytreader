# AGENTS.md

Project guidance for AI coding agents working in this repo. Keep this file short and factual.

## Project

- Name: lytreader — Vite + React 19 + TypeScript + Bun.
- Develop app/native changes on `feature`; merge into `main` when ready. Never push, tag, or publish a GitHub release without explicit user approval after testing.

## Communication / browser tools

- Keep responses succinct.
- Browser automation: use **browse MCP** (`tools.browse.*`, connected Chrome `chrome-cachyos-x8664`), never the built-in experimental `browser.*` tools. Close tabs you open.
- Linux clipboard verification: no `xclip`/`wl-paste`; use Electron 45 `clipboard.read()`/`ClipboardItem` (old `readImage`/`writeImage` were removed) or paste into a Chrome contenteditable via `browse.press`.

## UI conventions

- Shared pattern fixes (modals, sidebars, menus, buttons) apply to every instance, not just one.
- **Themes** (`src/theme.ts`): `ShelfTheme = "dark" | "soft-dark" | "light"`; persisted in `reader-last-dark-theme`. Soft Dark/Dark UI whites match reader text (`#c2c2c2` / `#fff7e6`); Light unchanged. Appearance cycles `dark → soft-dark → light` and shows only the next theme; `Shift+T` toggles Light ↔ selected dark variant.
- Register every overlay with `registerBackHandler` from `src/platform`; LIFO stack, return `true` to consume Back/Escape. Android hardware Back and the global capture-phase Escape listener both call `dispatchBackHandler()`. Reader iframe Escape forwards to it via `useReaderNavigation.ts`. Desktop AppImage Escape mirrors Android: close topmost menu/modal/sidebar (e.g. image Save menu → image viewer), then reader → library. In-app browser Escape closes the browser and refocuses the main window so the next Escape reaches the app.
- **CFI double-apply:** `src/components/Reader.tsx` `displayCfi` calls `await rendition.display(cfi)` twice to avoid epub.js layout/position bugs (especially paged mode). Keep this workaround.
- **Image viewer** (`src/components/ImageViewerModal.tsx`): full-screen on web/Linux/Android; wheel/pinch zoom, drag pan, close via X/backdrop/Back/Escape; no +/− buttons or double-tap zoom. Right-click/long-press opens Copy image / Save image (bottom sheet on touch); 380 ms timer; backdrop closes on `pointerdown`; swallow ghost `contextmenu` after touch long-press.
  - Copy (`copyImageToClipboard` in `src/platform/index.ts`): normalize non-PNG to PNG via canvas. Web: `navigator.clipboard.write(ClipboardItem)`. Electron: IPC `app:copy-image`, async `clipboard.write([new ClipboardItem({ "image/png": new Blob(...) })])`. Android: native `copyImage` writes timestamped PNG in app cache `cache/clipboard/` and sets `ClipboardManager` clip to a `FileProvider` content URI (`image/png`). Toast: `Image copied to clipboard`.
  - Save: web download (`Image downloaded`); Linux `~/Pictures/LytReader/<BookName>/`; Android `Pictures/LytReader/<BookName>/` via MediaStore Images (legacy path + scanner below API 29).

## Native targets (web / Electron / Android)

- Web stays default: `bun run dev/build/preview/deploy` (`base: '/lytreader/'`, PWA/SW, GitHub Pages). Native builds set `APP_TARGET=desktop|android`, disable PWA, use relative base, output `dist-desktop`/`dist-android`, and vendor Piper/ONNX runtime into `tts/` from `.cache/tts-runtime` (`bun run prepare:tts`). Web keeps CDN runtime + PWA caching; all targets use awaited OPFS voice cache (`downloadVoiceToOpfs`, `.part` then atomic rename/copy fallback).
- Shared code in `src/platform/`: target/version (`__APP_VERSION__` from `package.json`), URLs, backup/image save/copy, Dropbox redirect flow, back stack, app-state hooks, `useAppUpdater.ts`, `electronBridge.ts`, `nativePlugin.ts`. Gate native UI with `isNative`/`isDesktop`/`isAndroid`; web hides Updates UI.
- Electron: `electron/main.cjs` + `electron/preload.cjs`; context-isolated allowlisted IPC; serves `dist-desktop` via secure `app://lytreader/` (needed for IndexedDB/OPFS/WASM workers). Window state saved in userData. Background IPC requires matching edits in `main.cjs`, `preload.cjs`, and `electronBridge.ts`. Dropbox loopback `http://127.0.0.1:53682/callback`. `electron-updater`: `autoDownload = false`, `autoInstallOnAppQuit = true`, install `quitAndInstall(false, true)`; optional `LYTREADER_UPDATE_URL` generic feed override for mock tests. Update notes: `electron/releaseNotes.cjs` strips GitHub Atom HTML; publish script also embeds plain-text `releaseNotes` in `latest-linux.yml` for older AppImages. Self-update only works when launching the AppImage file directly (not `--appimage-extract-and-run`). Linux disables Chromium's `WaylandWpColorManagerV1` by default to avoid washed-out dark colors on KDE Wayland.
- Electron in-app browser: `WebContentsView` in `persist:lytreader-in-app-browser` with 56px themed `InAppBrowserBar`; `app:set-theme` syncs `nativeTheme`/background, and desktop `openExternalUrl(url, theme)` passes the current theme immediately. Generic links/Define and Dropbox auth open in-app; Escape closes and restores main focus. Session `webRequest.onBeforeSendHeaders` adds/overrides `Sec-CH-Prefers-Color-Scheme` (`light` for Light, `dark` for Dark/Soft Dark) so Google's first load matches the theme. **Read `details.requestHeaders`** (not `details.headers`) when copying headers—using `details.headers` strips UA/Accept/etc. and makes Google serve its legacy layout. Do not use CSS color filters or reload hacks on open pages.
- Android: Capacitor 9 project in `android/`, `capacitor.config.ts` (`webDir: dist-android`, `https` scheme, SystemBars insets, Keyboard resize, `com.lytreader.app`). Native plugin `LytReaderNativePlugin.java`: picture saving (MediaStore), clipboard image copy (FileProvider), native JSON fetch (avoids WebView CORS), SHA-256-verified APK download/progress, installer launch via `ACTION_VIEW` + FileProvider. `FileProvider` paths allow cache/files/external-files. Back: close overlays → reader → library → exit. Status/nav bars match theme; safe areas via `viewport-fit=cover` + `env(safe-area-inset-*)`. External links/Define open `InAppWebBrowserActivity` (themed WebView with top-left X); Dropbox OAuth uses `ThemedBrowserActivity` (`mode: "auth"` Chrome Custom Tabs); native `openBrowser({ url, theme, mode })`/`closeBrowser`; manifest declares both activities (`androidx.browser:browser:1.10.0`). Dropbox deep link `lytreader://oauth`. Launcher adaptive/legacy backgrounds must stay **white** behind black glyph. Release signing lives outside git at `~/.config/lytreader/android/` (`lytreader-release.keystore` + `keystore.properties`, referenced by `build.gradle`); never commit it; never install debug-signed over release builds.
- Native updater (both): startup check (~1.2 s) → prompt before download → sidebar `UpdateSection` always available → prompt after download. Phases in `useAppUpdater.ts`; Electron state pushed over IPC; Android reads `android-latest.json` from latest GitHub release (`VITE_ANDROID_UPDATE_METADATA_URL` override), compares `versionCode` first, downloads APK, verifies SHA-256, saves under external files `updates/`, opens installer. Missing unknown-apps permission opens Settings and retries installer on app resume. `notes` shown in prompt.
- Artifacts (local, `release/` gitignored): `LytReader-<version>-x86_64.AppImage`, `latest-linux.yml`, `LytReader-<version>.apk`, `android-latest.json`. Never overwrite/delete published releases; bump patch version.

## Release process (only after explicit approval + testing)

1. Test web, Linux AppImage, and Android APK (relevant features/updater/clipboard/back).
2. Bump `package.json` `version` and `android/app/build.gradle` `versionName` + increment `versionCode` (must match or `apk` build throws).
3. Build: `bun run build`, `bun run appimage`, `bun run apk` (toolchain env required).
4. Commit changes and push (explicit approval required).
5. **Update website (only when needed):** run `bun run publish` (alias of `deploy`; runs build + `gh-pages -d dist`) only when web app or website content changed; skip for native-only changes (e.g. AppImage/Electron fixes with no web-facing changes).
6. **Publish app release:** `bun run publish:release` (optional `-- --summary "..."`). Requires all 4 assets; refuses existing tag; targets current branch; creates `v<version>` with `--latest`; appends summary to GitHub and Android notes. Verify with `gh release view v<version>`.
7. Recovery: if `gh release create` is interrupted leaving a draft/partial assets, inspect `gh release list`, upload missing files via `gh release upload v<version> <asset> --repo Asad-Naseer/lytreader`, then `gh release edit v<version> --draft=false --latest --title "LytReader <version>"`; verify all assets/digests. Never overwrite published release or rebuild a version.
8. In-app updates read **latest** release assets (`latest-linux.yml`, `android-latest.json`).

## Testing conventions / gotchas

- Typecheck: `bunx tsc -b`. Repo `bun run lint` has pre-existing errors (`no-explicit-any` in `HighlightNoteIndicators.tsx`/`useReaderNavigation.ts`); run targeted eslint on modified files.
- Local toolchain: `source ~/.local/share/lytreader-toolchain/env.sh` (Node 24, JDK 21, `ANDROID_HOME=~/Android/Sdk`, adb). Test EPUB: `/tmp/opencode/test-book.epub`. Web preview: `bunx vite preview --host 127.0.0.1 --port 4173` after build; origin `http://127.0.0.1:4173/lytreader/`.
- Android device: Samsung `R5CRB12Q0KB` (SM_A528B), authorize USB debugging. Install `adb install -r release/LytReader-<version>.apk`; drive with `adb shell input tap/swipe/text/keyevent`; screenshots `adb exec-out screencap -p`; stop `am force-stop com.lytreader.app`. Preserve data when testing updates (don't `pm clear`/uninstall unnecessarily). Clipboard check: `adb shell dumpsys clipboard` shows `content://com.lytreader.app.fileprovider/...` `image/png` URI. Samsung Dual App clone in user `95` can reappear; remove with `adb shell pm uninstall --user 95 com.lytreader.app`.
- AppImage CDP: launch with `APPIMAGE_EXTRACT_AND_RUN=1 ... --remote-debugging-port=9222 --remote-allow-origins=*` for UI tests only (userData `~/.config/LytReader`). Kill stale `/tmp/.mount_*/lytreader` and `/tmp/appimage_extracted_*/lytreader` before relaunch (single-instance lock makes launches exit silently). Mock feed via `LYTREADER_UPDATE_URL`; clean mock cache/processes. Real update test: copy published old AppImage to temp dir, launch directly (FUSE) with CDP flags; check sidebar → Download Update → Restart & Install; verify replacement filename/SHA matches new release and relaunch reports new version + library preserved; clean temp dir and `~/.cache/lytreader-updater`.
- Real Android update test: clean install published old APK, optionally import test book; confirm Update Available prompt/sidebar; Download Update (SHA verified) → Install Update → allow unknown apps in Settings → return → installer → handle Play Protect `App scan recommended` via More details → Install without scanning; verify `dumpsys package com.lytreader.app` shows bumped versionCode/versionName and library survived.
- GitHub release visibility can lag briefly; retry update checks. `electron-updater` caches downloads.

## Commands

- `bun install`, `bun run dev`, `bun run build`, `bun run lint`, `bun run preview`
- Website: `bun run publish` / `bun run deploy` (predeploy builds; only when website/web content needs updating)
- Native web bundles: `bun run build:desktop`, `bun run build:android` (run `prepare:tts`)
- Linux AppImage: `bun run appimage`; Android APK: `bun run apk`
- Release: `bun run publish:release` (after approval)
- Toolchain env: `source ~/.local/share/lytreader-toolchain/env.sh`

## Dropbox OAuth redirect URIs

Registered in Dropbox console: `http://localhost:5173/lytreader/`, `https://asad-naseer.github.io/lytreader/`, `lytreader://oauth`, `http://127.0.0.1:53682/callback`.
