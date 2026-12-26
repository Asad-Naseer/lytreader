// Downloads the Piper/ONNX runtime assets bundled into native builds.
// The output directory (.cache/tts-runtime) is gitignored; web builds keep using the CDN.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = resolve(rootDir, ".cache/tts-runtime");
const onnxDir = resolve(outputDir, "onnx");

const ORT_BASE = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const PIPER_BASE =
  "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/";

const assets = [
  { url: `${ORT_BASE}ort-wasm-simd-threaded.jsep.mjs`, dest: resolve(onnxDir, "ort-wasm-simd-threaded.jsep.mjs"), minBytes: 5_000 },
  { url: `${ORT_BASE}ort-wasm-simd-threaded.jsep.wasm`, dest: resolve(onnxDir, "ort-wasm-simd-threaded.jsep.wasm"), minBytes: 1_000_000 },
  { url: `${ORT_BASE}ort-wasm-simd-threaded.mjs`, dest: resolve(onnxDir, "ort-wasm-simd-threaded.mjs"), minBytes: 5_000 },
  { url: `${ORT_BASE}ort-wasm-simd-threaded.wasm`, dest: resolve(onnxDir, "ort-wasm-simd-threaded.wasm"), minBytes: 1_000_000 },
  { url: `${PIPER_BASE}piper_phonemize.wasm`, dest: resolve(outputDir, "piper_phonemize.wasm"), minBytes: 100_000 },
  { url: `${PIPER_BASE}piper_phonemize.data`, dest: resolve(outputDir, "piper_phonemize.data"), minBytes: 100_000 },
];

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

const isUsable = (asset) => {
  if (!existsSync(asset.dest)) return false;
  try {
    return readFileSync(asset.dest).byteLength >= asset.minBytes;
  } catch {
    return false;
  }
};

mkdirSync(onnxDir, { recursive: true });

let downloaded = 0;
for (const asset of assets) {
  if (isUsable(asset)) {
    console.log(`[tts] cached ${asset.dest.replace(rootDir + "/", "")}`);
    continue;
  }

  console.log(`[tts] downloading ${asset.url}`);
  const response = await fetch(asset.url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Failed to download ${asset.url}: HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength < asset.minBytes) {
    throw new Error(
      `Downloaded file too small (${buffer.byteLength} bytes): ${asset.url}`,
    );
  }
  writeFileSync(asset.dest, buffer);
  downloaded += 1;
  console.log(
    `[tts] saved ${asset.dest.replace(rootDir + "/", "")} (${(
      buffer.byteLength / 1024
    ).toFixed(0)} KiB, sha256 ${sha256(buffer).slice(0, 12)}…)`,
  );
}

console.log(`[tts] runtime ready in .cache/tts-runtime (${downloaded} downloaded)`);
