import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type AppTarget = "web" | "android" | "desktop";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const pkg = JSON.parse(
  readFileSync(resolve(rootDir, "package.json"), "utf8"),
) as { version: string };

const resolveTarget = (): AppTarget => {
  const raw = (process.env.APP_TARGET ?? "web").toLowerCase();
  if (raw === "android" || raw === "desktop") return raw;
  return "web";
};

const resolveOutDir = (target: AppTarget): string => {
  if (target === "android") return "dist-android";
  if (target === "desktop") return "dist-desktop";
  return "dist";
};

// Copies the vendored Piper/ONNX runtime into native builds only.
// Web keeps its CDN + PWA runtime caching behavior untouched.
const copyNativeTtsRuntime = (outDir: string) => ({
  name: "lytreader-copy-native-tts-runtime",
  closeBundle() {
    const sourceDir = resolve(rootDir, ".cache/tts-runtime");
    if (!existsSync(sourceDir)) {
      console.warn(
        `[lytreader] Native TTS runtime not found at ${sourceDir}. Run "bun run prepare:tts" first.`,
      );
      return;
    }
    cpSync(sourceDir, resolve(rootDir, outDir, "tts"), { recursive: true });
  },
});

// Native apps download the offline dictionary from GitHub Pages at runtime,
// so strip the web-only copy from dist-android / dist-desktop.
const stripNativeDictionary = (outDir: string) => ({
  name: "lytreader-strip-native-dictionary",
  closeBundle() {
    rmSync(resolve(rootDir, outDir, "dictionary"), {
      recursive: true,
      force: true,
    });
  },
});

// Serves and emits the PDF.js runtime assets (CMaps, standard fonts, WASM,
// ICC profiles) under pdfjs/ so PDF rendering works fully offline on every
// target without committing large generated binaries to the repository.
const pdfjsAssetsPlugin = (): Plugin => {
  const rootDir = fileURLToPath(new URL(".", import.meta.url));
  const sourceDir = resolve(rootDir, "node_modules/pdfjs-dist");
  const assetDirs = ["cmaps", "standard_fonts", "wasm", "iccs"] as const;
  const contentTypes: Record<string, string> = {
    ".bcmap": "application/octet-stream",
    ".pfb": "application/octet-stream",
    ".wasm": "application/wasm",
    ".icc": "application/octet-stream",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
  };
  const listFiles = (dir: string, prefix = ""): Array<{ rel: string; abs: string }> => {
    const out: Array<{ rel: string; abs: string }> = [];
    for (const entry of readdirSync(dir)) {
      const abs = resolve(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(abs).isDirectory()) {
        out.push(...listFiles(abs, rel));
      } else {
        out.push({ rel, abs });
      }
    }
    return out;
  };
  const files = assetDirs.flatMap((dir) => {
    const absDir = resolve(sourceDir, dir);
    if (!existsSync(absDir)) return [];
    return listFiles(absDir).map((f) => ({ ...f, dir }));
  });

  return {
    name: "lytreader-pdfjs-assets",
    configureServer(server) {
      const base = server.config.base === "./" ? "/" : server.config.base;
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next();
        let urlPath = String(req.url).split("?")[0];
        if (base !== "/" && urlPath.startsWith(base)) {
          urlPath = `/${urlPath.slice(base.length)}`;
        }
        if (!urlPath.startsWith("/pdfjs/")) return next();
        const rel = decodeURIComponent(urlPath.slice("/pdfjs/".length));
        const target = files.find((f) => `${f.dir}/${f.rel}` === rel);
        if (!target) return next();
        const ext = target.abs.slice(target.abs.lastIndexOf("."));
        res.setHeader(
          "Content-Type",
          contentTypes[ext] ?? "application/octet-stream",
        );
        res.setHeader("Cache-Control", "public, max-age=3600");
        res.end(readFileSync(target.abs));
      });
    },
    generateBundle() {
      for (const file of files) {
        this.emitFile({
          type: "asset",
          fileName: `pdfjs/${file.dir}/${file.rel}`,
          source: readFileSync(file.abs),
        });
      }
    },
  };
};

// https://vite.dev/config/
export default defineConfig(() => {
  const target = resolveTarget();
  const isWeb = target === "web";
  const outDir = resolveOutDir(target);

  return {
    plugins: [
      react(),
      tailwindcss(),
      pdfjsAssetsPlugin(),
      ...(isWeb
        ? [
            VitePWA({
              registerType: "autoUpdate",
              injectRegister: "auto",

              includeAssets: [
                "apple-touch-icon.png",
                "pwa-192x192.png",
                "pwa-512x512.png",
              ],

              manifest: {
                name: "LytReader",
                short_name: "LytReader",
                description: "Offline EPUB reader.",
                theme_color: "#1c1c1c",
                background_color: "#1c1c1c",
                display: "standalone",
                scope: "/lytreader/",
                start_url: "/lytreader/",
                icons: [
                  {
                    src: "pwa-192x192.png",
                    sizes: "192x192",
                    type: "image/png",
                  },
                  {
                    src: "pwa-512x512.png",
                    sizes: "512x512",
                    type: "image/png",
                  },
                ],
              },

              workbox: {
                maximumFileSizeToCacheInBytes: 10000000, // 10MB limit for epub.js and react
                globPatterns: [
                  "**/*.{js,mjs,css,html,ico,png,svg,woff2}",
                  "pdfjs/**/*",
                ],
                navigateFallback: "index.html",
                runtimeCaching: [
                  {
                    // Don't try to cache Dropbox API or file content sync calls
                    urlPattern:
                      /^https:\/\/(api|content)\.dropboxapi\.com\/.*/i,
                    handler: "NetworkOnly",
                  },
                  {
                    // Cache Piper phonemizer & ONNX Runtime WASM/mjs assets for offline Read Aloud
                    urlPattern:
                      /^https:\/\/cdn\.jsdelivr\.net\/npm\/(?:onnxruntime-web|@diffusionstudio\/piper-wasm).*/i,
                    handler: "CacheFirst",
                    options: {
                      cacheName: "piper-tts-runtime",
                      expiration: {
                        maxEntries: 20,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                ],
              },
            }),
          ]
        : [copyNativeTtsRuntime(outDir), stripNativeDictionary(outDir)]),
    ],
    define: {
      __APP_TARGET__: JSON.stringify(target),
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: isWeb
        ? undefined
        : {
            "virtual:pwa-register": resolve(
              rootDir,
              "src/platform/pwaRegisterStub.ts",
            ),
          },
    },
    build: {
      outDir,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, "/");
            if (
              normalized.includes("/node_modules/react/") ||
              normalized.includes("/node_modules/react-dom/") ||
              normalized.includes("/node_modules/scheduler/")
            ) {
              return "react-vendor";
            }
          },
        },
      },
    },
    optimizeDeps: {
      exclude: ["onnxruntime-web", "@realtimex/piper-tts-web"],
    },
    worker: {
      format: "es",
    },
    server: {
      allowedHosts: [
        ".trycloudflare.com",
        "undertook-yearly-dreamboat.ngrok-free.dev",
      ],
    },
    base: isWeb ? "/lytreader/" : "./",
  };
});
