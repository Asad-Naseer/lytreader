# LytReader

A minimal, local-first EPUB web reader inspired by Moon+ Reader—featuring offline PWA support, Dropbox sync, and neural Read Aloud.

## Try It Online

**[Open LytReader](https://asad-naseer.github.io/lytreader/)**

* **Offline use:** After opening the app once, install it from your browser (**Install App** / **Add to Home Screen**) to use it completely offline.
* **Local-first:** Books, progress, highlights, and stats are stored locally in your browser (`localForage`)—no account required unless you want cloud sync.

---

## Features

* **Clean Scrolled Reader:** Centered layout with adjustable font size (`50%–300%`), smart text justification, and independent Light/Dark themes for both the Shelf and Reader (preserving colored book text with automatic contrast adjustment).
* **Annotations & Navigation:** Multi-color highlights, notes, dictionary lookup, in-book search, TOC/Highlights/Photos sidebar, image zoom-open (hold or double-click), and chapter boundary overscroll navigation.
* **Offline Neural Read Aloud:** Powered in-browser by Piper TTS (`en_GB-jenny_dioco-medium`) via WebAssembly/Web Worker with sentence highlighting, tap-to-jump, auto-chapter advance, `0.85x–2x` speed, and lock-screen/headset media controls.
* **Library & Reading Stats:** Cover extraction, book pinning, search filtering, full JSON export/restore backups, and daily reading logs (progress %, reading time, and WPM).
* **Dropbox Sync:** OAuth 2.0 PKCE sync for EPUBs (including chunked uploads for >140 MB files), reading positions, highlights & notes, pins, reader theme, and daily stats.

---

## Keyboard Shortcuts

Press `/` anywhere in the app to view the shortcuts modal.

| Context | Key | Action |
| :--- | :--- | :--- |
| **Global** | `/` | Open keyboard shortcuts |
| **Reader** | `A` / `S` | Scroll 30% up / down |
| **Reader** | `Space` / `Shift + Space` | Next / previous chapter |
| **Reader** | `Shift + T` | Toggle reader theme |
| **Reader** | `Esc` | Close overlay or return to shelf |
| **Read Aloud** | `Space` | Play / pause |
| **Read Aloud** | `←` / `→` | Previous / next sentence |
| **Shelf** | `S` | Sync with Dropbox |
| **Shelf** | `Shift + T` | Toggle shelf theme |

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

> **Self-hosting note:** If deploying outside `/lytreader/` or on your own domain, update `base` in `vite.config.ts` and configure your own Dropbox App Key (`CLIENT_ID`) in `dropbox.ts`.

---

## License

Licensed under the [GNU AGPL v3.0](LICENSE).
