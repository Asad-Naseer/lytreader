# LytReader

A minimal, local-first EPUB web reader inspired by Moon+ Reader—featuring Paged & Scrolled modes, offline PWA support, Dropbox sync, and neural Read Aloud.

## Try It Online

**[Open LytReader](https://asad-naseer.github.io/lytreader/)**

* **Offline use:** After opening the app once, install it from your browser (**Install App** / **Add to Home Screen**) to use it completely offline.
* **Local-first:** Books, progress, highlights, and reading stats are stored locally in your browser (`localForage`)—no account required unless you want cloud sync.

---

## Features

* **Paged & Scrolled Modes:** Switch between **Scrolled** mode (with chapter-boundary overscroll) and **Paginated** mode (automatic two-page spread on wide screens, swipe, wheel, and edge-tap turns), with adjustable font size (`50%–300%`), smart justification, and independent Light/Dark themes.
* **Annotations & Navigation:** Multi-color highlights with notes, **Copy**, **Define**, **Extend** (across pages or existing highlights), in-book search (with backwards-only mode), TOC/Highlights/Photos sidebar, image zoom-open, and a **Return to original position** bar after jumping.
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

## Tech Stack

React 19 · TypeScript · Vite · Tailwind CSS · `epub.js` · `localForage` · Dropbox SDK · `@realtimex/piper-tts-web` (`onnxruntime-web`) · `vite-plugin-pwa`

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