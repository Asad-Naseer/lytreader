# AGENTS.md

Project-level guidance for AI coding agents working in this repo.
Keep this file short and factual; update it when conventions change.

## Project

- Name: lytreader
- Stack: Vite + TypeScript + Bun (see `package.json`, `vite.config.ts`)

## Browser / MCP preferences

- Always use the **browse MCP** (`tools.browse.*`) for browser automation (Chrome).
- Do **not** use the built-in experimental `browser.*` tools — they fail here with a
  browser-engine revision mismatch and surface as a "Script failed" toast.
- Prefer the already-connected Chrome (`chrome-cachyos-x8664`); close tabs you open
  when finished.

## Communication

- Keep responses succinct and to the point.

## UI changes

- When fixing a shared UI pattern (modals, sidebars, menus, buttons), apply the fix to every instance, not only the one mentioned.

## Reader conventions

- **CFI double-apply trick:** In `src/components/Reader.tsx` (`displayCfi`), call `await rendition.display(cfi)` twice. The first call can settle on the wrong position/layout in epub.js (especially paginated mode); the second apply makes CFI navigation and position restore reliable. Keep this workaround when refactoring reader navigation/restore logic.

## Native targets (web / Electron / Android)

- Web stays the default target: `bun run dev/build/preview/deploy` unchanged (`base: '/lytreader/'`, PWA enabled). Native builds set `APP_TARGET=desktop|android` in `vite.config.ts`, disable PWA, use relative base, output `dist-desktop` / `dist-android`, and copy vendored Piper/ONNX runtime into `tts/` from `.cache/tts-runtime` (fetched by `bun run prepare:tts`; TTS worker receives `ttsBaseUrl` in native builds).
- Shared platform code lives in `src/platform/` (compile-time `src/platform/target.ts`): external URLs, backup/image saving, Dropbox redirect flow, Android back-handler stack, app-state hooks, updater hook (`useAppUpdater.ts`), and Electron bridge types. The Electron preload exposes `window.lytreader` (allowlisted IPC only); renderer never gets Node access.
- Electron: `electron/main.cjs` + `electron/preload.cjs`; serves `dist-desktop` via secure `app://lytreader/` custom protocol (needed for IndexedDB/OPFS/WASM workers), `electron-builder.yml` targets x64 AppImage with GitHub publish `Asad-Naseer/lytreader`. Image saves go directly to `~/Pictures/LytReader/<BookName>/`; backup export uses a Save dialog. Dropbox uses loopback `http://127.0.0.1:53682/callback`.
- Android: Capacitor 9 project in `android/`, `capacitor.config.ts` (`webDir: dist-android`, `server.androidScheme: 'https'`, `SystemBars` inset handling, Keyboard resize). Custom native plugin `android/.../LytReaderNativePlugin.java` handles Pictures image saving (`Pictures/LytReader/<BookName>/` via MediaStore Images, visible in Gallery), native JSON fetch, SHA-256-verified APK download/progress, and installer launch via FileProvider. Back button behavior: close modal/menu/sidebar → reader to library → exit app. Dropbox redirect URI `lytreader://oauth`. Keystore lives outside git at `~/.config/lytreader/android/` (never commit).
- Updater UX: startup check → prompt before download → prompt to install/restart; sidebar `UpdateSection` always available. Electron-updater uses `autoDownload = false`; Android metadata is `android-latest.json` at the latest GitHub release, APK URL under release tag `v<version>`. Local images save folders include a sanitized book folder name; desktop uses `folderName` IPC payload, Android uses `MediaStore.Images` relative path `Pictures/LytReader/<BookName>/`.
- Native artifacts are built locally into `release/` (gitignored). Do not push or publish GitHub releases without the user's explicit approval after testing.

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
- Publish release (only after explicit user approval): `bun run publish:release`
- Local toolchain env (this machine): `source ~/.local/share/lytreader-toolchain/env.sh`
- Test device: `adb devices` (Samsung phone must accept USB debugging prompt)
