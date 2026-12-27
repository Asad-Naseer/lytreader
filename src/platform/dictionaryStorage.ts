import { isAndroid, isDesktop, isWeb } from "./target";
import { getElectronBridge } from "./electronBridge";
import { LytReaderNative } from "./nativePlugin";
import type {
  DictionaryDownloadOptions,
  DictionaryProgress,
  DictionaryStoredMeta,
} from "../dictionary/types";

export interface DictionaryStorage {
  getStatus(): Promise<DictionaryStoredMeta | null>;
  download(
    url: string,
    options: DictionaryDownloadOptions,
    onProgress: (progress: DictionaryProgress) => void,
  ): Promise<DictionaryStoredMeta>;
  readRange(offset: number, length: number): Promise<Uint8Array>;
  remove(): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const isStoredMeta = (value: unknown): value is DictionaryStoredMeta => {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.version === "string" &&
    typeof v.size === "number" &&
    typeof v.sha256 === "string" &&
    typeof v.installedAt === "number"
  );
};

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/* -------------------------------------------------------------------------- */
/* Web (OPFS)                                                                 */
/* -------------------------------------------------------------------------- */

const OPFS_DIR = "dictionary";
const OPFS_PACK = "dictionary.pack";
const OPFS_PART = "dictionary.pack.part";
const OPFS_META = "meta.json";

const getOpfsDirectory = async (
  create: boolean,
): Promise<FileSystemDirectoryHandle> => {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    throw new Error(
      "Offline dictionary storage is not supported in this browser.",
    );
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create });
};

const writeOpfsJson = async (
  dir: FileSystemDirectoryHandle,
  name: string,
  value: unknown,
): Promise<void> => {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(new TextEncoder().encode(JSON.stringify(value)));
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      // Ignore abort failures.
    }
    throw error;
  }
};

const webDictionaryStorage: DictionaryStorage = {
  async getStatus() {
    try {
      const dir = await getOpfsDirectory(false);
      const metaHandle = await dir.getFileHandle(OPFS_META);
      const metaFile = await metaHandle.getFile();
      const parsed: unknown = JSON.parse(await metaFile.text());
      if (!isStoredMeta(parsed)) return null;
      const packHandle = await dir.getFileHandle(OPFS_PACK);
      const packFile = await packHandle.getFile();
      if (packFile.size !== parsed.size) return null;
      return parsed;
    } catch {
      return null;
    }
  },

  async download(url, options, onProgress) {
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await getOpfsDirectory(true);
    } catch (error) {
      throw new Error(
        errorMessage(
          error,
          "Offline dictionary storage is not available in this browser.",
        ),
      );
    }

    if (navigator.storage?.persist) {
      void navigator.storage.persist().catch(() => {});
    }

    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(
        `Could not download the dictionary (HTTP ${response.status}).`,
      );
    }

    const total =
      Number(response.headers.get("Content-Length") ?? 0) || options.size;
    let loaded = 0;
    let lastEmit = 0;
    const emitProgress = (force: boolean) => {
      const now = performance.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      onProgress({
        loaded,
        total,
        percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
      });
    };
    emitProgress(true);

    const partHandle = await dir.getFileHandle(OPFS_PART, { create: true });
    const writable = await partHandle.createWritable();
    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        await writable.write(value);
        loaded += value.byteLength;
        emitProgress(false);
      }
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch {
        // Ignore abort failures.
      }
      await dir.removeEntry(OPFS_PART).catch(() => {});
      throw new Error(
        errorMessage(error, "Could not download the offline dictionary."),
      );
    }

    try {
      if (options.size > 0 && loaded !== options.size) {
        throw new Error("Dictionary download was incomplete.");
      }
      const downloadedFile = await partHandle.getFile();
      if (downloadedFile.size !== options.size) {
        throw new Error("Dictionary download was incomplete.");
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await downloadedFile.arrayBuffer(),
      );
      if (toHex(digest).toLowerCase() !== options.sha256.toLowerCase()) {
        throw new Error(
          "Downloaded dictionary failed its integrity check. Please try again.",
        );
      }

      let moved = false;
      const move = (
        partHandle as FileSystemFileHandle & {
          move?: (name: string) => Promise<void>;
        }
      ).move;
      if (typeof move === "function") {
        try {
          await dir.removeEntry(OPFS_PACK).catch(() => {});
          await move.call(partHandle, OPFS_PACK);
          moved = true;
        } catch {
          moved = false;
        }
      }
      if (!moved) {
        const finalHandle = await dir.getFileHandle(OPFS_PACK, {
          create: true,
        });
        const finalWritable = await finalHandle.createWritable();
        try {
          await finalWritable.write(downloadedFile);
          await finalWritable.close();
        } catch (error) {
          try {
            await finalWritable.abort();
          } catch {
            // Ignore abort failures.
          }
          throw error;
        }
        await dir.removeEntry(OPFS_PART).catch(() => {});
      }

      const meta: DictionaryStoredMeta = {
        version: options.version,
        size: loaded,
        sha256: options.sha256,
        installedAt: Date.now(),
      };
      await writeOpfsJson(dir, OPFS_META, meta);
      emitProgress(true);
      return meta;
    } catch (error) {
      await dir.removeEntry(OPFS_PART).catch(() => {});
      throw error;
    }
  },

  async readRange(offset, length) {
    if (!Number.isFinite(offset) || !Number.isFinite(length) || length < 0) {
      throw new Error("Invalid dictionary read range.");
    }
    const dir = await getOpfsDirectory(false);
    const handle = await dir.getFileHandle(OPFS_PACK);
    const file = await handle.getFile();
    const end = Math.min(file.size, offset + length);
    if (offset < 0 || offset > file.size || end < offset) {
      throw new Error("Dictionary read range is out of bounds.");
    }
    return new Uint8Array(await file.slice(offset, end).arrayBuffer());
  },

  async remove() {
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(OPFS_DIR, { recursive: true });
    } catch {
      // Nothing to delete.
    }
  },
};

/* -------------------------------------------------------------------------- */
/* Electron                                                                   */
/* -------------------------------------------------------------------------- */

const electronDictionaryStorage: DictionaryStorage = {
  async getStatus() {
    const bridge = getElectronBridge();
    if (!bridge) throw new Error("Electron bridge is not available.");
    const result = await bridge.dictionaryStatus();
    if (!result.installed || !result.meta) return null;
    return result.meta;
  },

  async download(url, options, onProgress) {
    const bridge = getElectronBridge();
    if (!bridge) throw new Error("Electron bridge is not available.");
    const unsubscribe = bridge.onDictionaryProgress((progress) => {
      onProgress(progress);
    });
    try {
      return await bridge.dictionaryDownload({
        url,
        version: options.version,
        sha256: options.sha256,
        size: options.size,
      });
    } finally {
      unsubscribe();
    }
  },

  async readRange(offset, length) {
    const bridge = getElectronBridge();
    if (!bridge) throw new Error("Electron bridge is not available.");
    const data = await bridge.dictionaryReadRange({ offset, length });
    return data instanceof Uint8Array
      ? data
      : new Uint8Array(data as ArrayBuffer);
  },

  async remove() {
    const bridge = getElectronBridge();
    if (!bridge) throw new Error("Electron bridge is not available.");
    await bridge.dictionaryDelete();
  },
};

/* -------------------------------------------------------------------------- */
/* Android                                                                    */
/* -------------------------------------------------------------------------- */

const decodeBase64 = (data: string): Uint8Array => {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const androidStatusToMeta = (result: {
  installed: boolean;
  version?: string;
  size?: number;
  sha256?: string;
  installedAt?: number;
}): DictionaryStoredMeta | null => {
  if (
    !result.installed ||
    typeof result.version !== "string" ||
    typeof result.size !== "number" ||
    typeof result.sha256 !== "string" ||
    typeof result.installedAt !== "number"
  ) {
    return null;
  }
  return {
    version: result.version,
    size: result.size,
    sha256: result.sha256,
    installedAt: result.installedAt,
  };
};

const androidDictionaryStorage: DictionaryStorage = {
  async getStatus() {
    const result = await LytReaderNative.dictionaryStatus();
    return androidStatusToMeta(result);
  },

  async download(url, options, onProgress) {
    const handle = await LytReaderNative.addListener(
      "dictionaryProgress",
      (event) => {
        onProgress({
          loaded: Number(event.loaded) || 0,
          total: Number(event.total) || options.size,
          percent: Number(event.percent) || 0,
        });
      },
    );
    try {
      const result = await LytReaderNative.downloadDictionary({
        url,
        version: options.version,
        sha256: options.sha256,
        size: options.size,
      });
      const meta = androidStatusToMeta(result);
      if (!meta) {
        throw new Error("Dictionary download did not complete.");
      }
      onProgress({
        loaded: meta.size,
        total: meta.size,
        percent: 100,
      });
      return meta;
    } finally {
      await handle.remove().catch(() => {});
    }
  },

  async readRange(offset, length) {
    if (!Number.isFinite(offset) || !Number.isFinite(length) || length < 0) {
      throw new Error("Invalid dictionary read range.");
    }
    const result = await LytReaderNative.readDictionaryRange({
      offset,
      length,
    });
    return decodeBase64(result.data);
  },

  async remove() {
    await LytReaderNative.removeDictionary();
  },
};

/* -------------------------------------------------------------------------- */
/* Selection                                                                  */
/* -------------------------------------------------------------------------- */

let storageInstance: DictionaryStorage | null = null;

export function getDictionaryStorage(): DictionaryStorage {
  if (!storageInstance) {
    if (isDesktop) storageInstance = electronDictionaryStorage;
    else if (isAndroid) storageInstance = androidDictionaryStorage;
    else if (isWeb) storageInstance = webDictionaryStorage;
    else storageInstance = webDictionaryStorage;
  }
  return storageInstance;
}
