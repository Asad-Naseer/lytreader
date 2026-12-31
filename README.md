# LytReader

A minimal, local-first EPUB & PDF reader featuring Paged & Scrolled modes, 9 themes, offline PWA support, Dropbox sync, an offline dictionary, and neural Read Aloud.

https://github.com/user-attachments/assets/19e4b915-eff9-4020-a797-39f3bbad0f04

## Download / Try Online

- **Linux (x64):** [Download the latest AppImage](https://github.com/Asad-Naseer/lytreader/releases/latest). We highly recommend using [Gearlever](https://github.com/mijorus/gearlever) to manage your AppImages.
- **Android (8.0+):** [Download the latest APK](https://github.com/Asad-Naseer/lytreader/releases/latest).
- **Windows, macOS, Linux, Android, iOS:** [Open LytReader online](https://asad-naseer.github.io/lytreader/) — works in any modern browser; install it as a PWA for offline use.

Linux and Android builds update from within the app (**Library sidebar → Updates**). Books, progress, highlights, and stats stay on your device unless you connect Dropbox.

---

## Features

* **EPUB & PDF books:** Reflowable EPUBs plus PDFs with Extracted Text Mode (default for text PDFs) for reflowable, selectable text in Paged (including two-page spreads) and Scrolled views, and fixed-layout pages with fit-width/fit-page and pinch or wheel zoom. Password-protected PDFs prompt to unlock; image-only PDFs open for viewing with text features unavailable.
* **Reading modes & themes:** Paged (with two-page spreads on wide screens) and Scrolled modes, adjustable font size and justification, and 9 themes (Light, Dark, Soft Dark, plus Sakura, Christmas, and Catppuccin light/dark). Tap or hold the sidebar theme button to switch or pick light/dark themes.
* **Annotations & navigation:** Multi-color highlights with notes, Copy/Define, in-book search, TOC/Highlights/Photos sidebar, and return-to-position after jumps.
* **Selection:** Custom theme-matched highlight and draggable start/end handles, long-press drag selection on touch, selection drags that auto-turn pages at screen edges, with native selection handles suppressed.
* **Offline dictionary:** Single-word Define uses the offline English dictionary (Open English WordNet 2026 + CMU Pronouncing Dictionary, ~84k words). Download once from the reader prompt or Library sidebar → Offline Dictionary; web, Linux, and Android verify SHA-256 on download. Multi-word selections and holding Define still use Google.
* **Image viewer:** Full-screen zoom and pan for illustrations, with right-click or long-press actions to copy to the clipboard or save.
* **Read Aloud:** Offline neural Piper TTS for EPUB and PDF with sentence and image highlighting, tap-to-jump, auto-advance, cross-chapter navigation, speed control, and lock-screen/headset controls.
* **Library, sync & stats:** Cover extraction, book pinning, shelf search, JSON backup/restore, daily reading stats, and Dropbox sync for books, progress, highlights, and stats.
* **Native apps:** Linux x64 AppImage (F11 fullscreen, Ctrl+Q, Ctrl+`+`/`-`/`0` UI zoom) and Android 8.0+ APK, with built-in update checks, downloads, and install prompts.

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

React 19 · TypeScript · Vite · Tailwind CSS · `epub.js` · `pdfjs-dist` · `localForage` · Dropbox SDK · `@realtimex/piper-tts-web` (`onnxruntime-web`) · `vite-plugin-pwa` · Electron · Capacitor

Offline dictionary data: Open English WordNet 2026 (CC BY 4.0) and CMU Pronouncing Dictionary; see `public/dictionary/NOTICE.txt`.

---

## Running Locally

```bash
git clone https://github.com/Asad-Naseer/lytreader.git
cd lytreader
bun install
bun run dev
```

To build for production:

```bash
bun run build
```

> **Self-hosting note:** If deploying outside `/lytreader/` or on your own domain, update `base` in `vite.config.ts` and configure your own Dropbox App Key (`CLIENT_ID`) in `src/utils/dropbox.ts`.

---

## License

Licensed under the [GNU AGPL v3.0](LICENSE).
