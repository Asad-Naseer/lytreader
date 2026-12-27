import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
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

// https://vite.dev/config/
export default defineConfig(() => {
  const target = resolveTarget();
  const isWeb = target === "web";
  const outDir = resolveOutDir(target);

  return {
    plugins: [
      react(),
      tailwindcss(),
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
                  "**/*.{js,css,html,ico,png,svg,woff2}",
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
