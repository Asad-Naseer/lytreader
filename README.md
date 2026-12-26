# LytReader

A minimal, local-first EPUB web reader featuring Paged & Scrolled modes, offline PWA support, Dropbox sync, and neural Read Aloud.

## Download / Try Online

- **Linux (x64):** [Download the latest AppImage](https://github.com/Asad-Naseer/lytreader/releases/latest). We highly recommend using [Gearlever](https://github.com/mijorus/gearlever) to manage your AppImages.
- **Android (8.0+):** [Download the latest APK](https://github.com/Asad-Naseer/lytreader/releases/latest).
- **Windows, macOS, Linux, Android, iOS:** [Open LytReader online](https://asad-naseer.github.io/lytreader/) — works in any modern browser; install it as a PWA for offline use.

Linux and Android builds update from within the app (**Library sidebar → Updates**). Books, progress, highlights, and stats stay on your device unless you connect Dropbox.

---

## Features

* **Reading modes:** Paged (with two-page spreads on wide screens) and Scrolled modes, adjustable font size and justification, Light/Dark themes, and swipe, wheel, or edge-tap page turns.
* **Annotations & navigation:** Multi-color highlights with notes, Copy/Define/Extend, in-book search, TOC/Highlights/Photos sidebar, and return-to-position after jumps.
* **Image viewer:** Full-screen zoom and pan for illustrations, with right-click or long-press actions to copy to the clipboard or save.
* **Read Aloud:** Offline neural Piper TTS with sentence highlighting, tap-to-jump, auto-advance, speed control, and lock-screen/headset controls.
* **Library, sync & stats:** Cover extraction, book pinning, shelf search, JSON backup/restore, daily reading stats, and Dropbox sync for books, progress, highlights, and stats.
* **Native apps:** Linux x64 AppImage and Android 8.0+ APK with built-in update checks, downloads, and install prompts.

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
