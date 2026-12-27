import { useEffect, useSyncExternalStore } from "react";
import localforage from "localforage";
import { getDictionaryStorage } from "../platform/dictionaryStorage";
import {
  DICTIONARY_PACK_SHA256,
  DICTIONARY_PACK_SIZE,
  DICTIONARY_PACK_VERSION,
  DICTIONARY_PROMPT_SEEN_KEY,
  getDictionaryPackUrl,
} from "./config";
import { dictionaryEngine } from "./engine";
import type { DictionaryLookupResult, DictionaryState } from "./types";

const initialState: DictionaryState = {
  ready: false,
  installed: false,
  version: null,
  size: 0,
  promptSeen: false,
  phase: "checking",
  progress: null,
  error: null,
};

let state: DictionaryState = initialState;
let initPromise: Promise<void> | null = null;
let activeDownload: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

const setState = (patch: Partial<DictionaryState>): void => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

export function subscribeDictionary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDictionarySnapshot(): DictionaryState {
  return state;
}

export function initDictionary(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const storage = getDictionaryStorage();
    const [savedPromptSeen, storedMeta] = await Promise.all([
      localforage
        .getItem<boolean>(DICTIONARY_PROMPT_SEEN_KEY)
        .catch(() => false),
      storage.getStatus().catch((error) => {
        console.warn("Could not inspect offline dictionary storage:", error);
        return null;
      }),
    ]);

    let meta = storedMeta;
    let installed = Boolean(meta);
    if (meta) {
      try {
        await dictionaryEngine.ensureReady();
      } catch (error) {
        console.warn("Installed offline dictionary is unreadable:", error);
        await storage.remove().catch(() => {});
        dictionaryEngine.clearCache();
        meta = null;
        installed = false;
      }
    }

    setState({
      ready: true,
      installed,
      version: meta?.version ?? null,
      size: meta?.size ?? 0,
      promptSeen: savedPromptSeen === true,
      phase: installed ? "installed" : "not-installed",
      progress: null,
      error: null,
    });
  })().catch((error) => {
    console.error("Failed to initialize offline dictionary state:", error);
    setState({
      ready: true,
      installed: false,
      version: null,
      size: 0,
      phase: "not-installed",
      progress: null,
      error: null,
    });
  });
  return initPromise;
}

export function downloadDictionary(): Promise<boolean> {
  if (activeDownload) return activeDownload;
  activeDownload = (async () => {
    await initDictionary();
    const storage = getDictionaryStorage();
    const wasInstalled = getDictionarySnapshot().installed;
    setState({
      phase: "downloading",
      error: null,
      progress: {
        loaded: 0,
        total: DICTIONARY_PACK_SIZE,
        percent: 0,
      },
    });
    try {
      const meta = await storage.download(
        getDictionaryPackUrl(),
        {
          version: DICTIONARY_PACK_VERSION,
          sha256: DICTIONARY_PACK_SHA256,
          size: DICTIONARY_PACK_SIZE,
        },
        (progress) => {
          setState({ progress });
        },
      );
      dictionaryEngine.clearCache();
      try {
        await dictionaryEngine.ensureReady();
      } catch (error) {
        await storage.remove().catch(() => {});
        throw error;
      }
      await localforage
        .setItem(DICTIONARY_PROMPT_SEEN_KEY, true)
        .catch(() => {});
      setState({
        installed: true,
        version: meta.version,
        size: meta.size,
        promptSeen: true,
        phase: "installed",
        progress: null,
        error: null,
      });
      return true;
    } catch (error) {
      const message = errorMessage(
        error,
        "Could not download the offline dictionary.",
      );
      console.error("Offline dictionary download failed:", error);
      setState({
        installed: wasInstalled,
        phase: wasInstalled ? "installed" : "error",
        progress: null,
        error: message,
      });
      return false;
    } finally {
      activeDownload = null;
    }
  })();
  return activeDownload;
}

export async function declineDictionaryPrompt(): Promise<void> {
  try {
    await localforage.setItem(DICTIONARY_PROMPT_SEEN_KEY, true);
  } catch (error) {
    console.warn("Could not persist dictionary prompt choice:", error);
  }
  setState({ promptSeen: true });
}

export async function removeDictionary(): Promise<void> {
  await initDictionary();
  const storage = getDictionaryStorage();
  await storage.remove();
  dictionaryEngine.clearCache();
  await localforage
    .setItem(DICTIONARY_PROMPT_SEEN_KEY, true)
    .catch(() => {});
  setState({
    installed: false,
    version: null,
    size: 0,
    promptSeen: true,
    phase: "not-installed",
    progress: null,
    error: null,
  });
}

export async function lookupDictionaryWord(
  rawQuery: string,
): Promise<DictionaryLookupResult | null> {
  await initDictionary();
  if (!getDictionarySnapshot().installed) return null;
  try {
    return await dictionaryEngine.lookup(rawQuery);
  } catch (error) {
    console.error("Offline dictionary lookup failed:", error);
    return null;
  }
}

export function useDictionaryState(): DictionaryState {
  const snapshot = useSyncExternalStore(
    subscribeDictionary,
    getDictionarySnapshot,
    getDictionarySnapshot,
  );
  useEffect(() => {
    void initDictionary();
  }, []);
  return snapshot;
}
