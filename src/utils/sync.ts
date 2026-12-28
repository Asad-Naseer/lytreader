import localforage from "localforage";
import type { Dropbox, files } from "dropbox";
import type { Book, BookSummary } from "../App";
import { isShelfTheme, type ShelfTheme } from "../theme";
import {
  HIGHLIGHT_COLOR_ORDER_KEY,
  isHighlightColor,
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "./highlightColors";
import { extractEpubDetails } from "./cover";
import {
  getDropboxClient,
  clearDropboxAuth,
  DropboxAuthError,
} from "./dropbox";

const DROPBOX_BOOKS_DIR = "/lytreader/books";
const DROPBOX_DATA_PATH = "/lytreader/data.json";
const SYNC_META_KEY = "lytreader-sync-meta";
export const BOOK_META_PREFIX = "bookmeta-";

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB chunks for >140 MB EPUBs
const SINGLE_UPLOAD_LIMIT = 140 * 1024 * 1024;

export const getBookMetaKey = (bookId: string): string =>
  `${BOOK_META_PREFIX}${bookId}`;

export const toBookSummary = (book: Book): BookSummary => ({
  id: book.id,
  name: book.name,
  cover: book.cover,
  byteLength: book.data?.byteLength ?? book.byteLength ?? 0,
});

export type { HighlightColor } from "./highlightColors";

export interface BookDailyStat {
  date: string; // YYYY-MM-DD (local date)
  percentage: number;
  wpm: number;
  words: number;
  seconds: number;
  readingSeconds?: number;
  updatedAt: number;
}

export interface SyncHighlight {
  cfi: string;
  text: string;
  chapter?: string;
  percentage?: number;
  color?: HighlightColor;
  colorUpdatedAt?: number;
  note?: string;
  noteUpdatedAt?: number;
  createdAt: number;
  deletedAt?: number;
}

export interface SyncPinState {
  value: boolean;
  updatedAt: number;
}

export interface SyncBookState {
  name?: string;
  addedAt?: number;
  lastOpenedAt?: number;
  pinned?: SyncPinState;
  progress?: {
    cfi: string;
    updatedAt: number;
  };
  highlights: SyncHighlight[];
  dailyStats?: BookDailyStat[];
}

export interface SyncSettings {
  theme?: {
    value: ShelfTheme;
    updatedAt: number;
  };
  highlightColorOrder?: {
    value: HighlightColor[];
    updatedAt: number;
  };
}

export interface CloudData {
  version: 1;
  settings: SyncSettings;
  books: Record<string, SyncBookState>;
  deletedBooks?: Record<string, number>;
}

interface LocalSyncMeta {
  bookAddedAt: Record<string, number>;
  bookLastOpenedAt: Record<string, number>;
  pinnedBooks: Record<string, { pinned: boolean; updatedAt: number }>;
  deletedBooks: Record<string, number>;
  progressUpdatedAt: Record<string, number>;
  deletedHighlights: Record<string, Record<string, number>>;
  themeUpdatedAt: number;
  highlightColorOrderUpdatedAt: number;
}

interface StoredHighlightItem {
  cfi: string;
  text: string;
  chapter?: string;
  percentage?: number;
  color?: HighlightColor;
  colorUpdatedAt?: number;
  note?: string;
  noteUpdatedAt?: number;
  createdAt?: number;
}

export interface SyncBookUpdates {
  progressCfi?: string;
  highlightsUpdated?: boolean;
  statsUpdated?: boolean;
}

export interface SyncAppliedChanges {
  theme?: ShelfTheme;
  highlightColorOrder?: HighlightColor[];
  bookUpdates: Record<string, SyncBookUpdates>;
}

export interface SyncResult {
  uploadedBooksCount: number;
  downloadedBooks: BookSummary[];
  deletedFromCloudCount: number;
  deletedBookIds: string[];
  metadataChanged: boolean;
  appliedChanges: SyncAppliedChanges;
}

const normalizeHighlightColor = (color: unknown): HighlightColor | undefined =>
  isHighlightColor(color) ? color : undefined;

// Serialize local sync-meta and reading-stats updates so rapid scrolled `relocated` events never race
let metaWriteQueue: Promise<void> = Promise.resolve();
let statsWriteQueue: Promise<void> = Promise.resolve();

const runSerializedForSyncApply = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = Promise.all([metaWriteQueue, statsWriteQueue]).then(() => fn());
  const swallow = next.then(
    () => undefined,
    () => undefined,
  );
  metaWriteQueue = swallow;
  statsWriteQueue = swallow;
  return next;
};

const getLocalDateKey = (date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getSyncMeta = async (): Promise<LocalSyncMeta> => {
  const saved = await localforage.getItem<Partial<LocalSyncMeta>>(SYNC_META_KEY);
  return {
    bookAddedAt: { ...(saved?.bookAddedAt ?? {}) },
    bookLastOpenedAt: { ...(saved?.bookLastOpenedAt ?? {}) },
    pinnedBooks: { ...(saved?.pinnedBooks ?? {}) },
    deletedBooks: { ...(saved?.deletedBooks ?? {}) },
    progressUpdatedAt: { ...(saved?.progressUpdatedAt ?? {}) },
    deletedHighlights: { ...(saved?.deletedHighlights ?? {}) },
    themeUpdatedAt: saved?.themeUpdatedAt ?? 0,
    highlightColorOrderUpdatedAt: saved?.highlightColorOrderUpdatedAt ?? 0,
  };
};

const updateSyncMeta = (updater: (meta: LocalSyncMeta) => void): Promise<void> => {
  metaWriteQueue = metaWriteQueue
    .then(async () => {
      const meta = await getSyncMeta();
      updater(meta);
      await localforage.setItem(SYNC_META_KEY, meta);
    })
    .catch((err) => {
      console.error("Failed to update sync metadata:", err);
    });
  return metaWriteQueue;
};

export const getBookSummaries = async (
  existingKeys?: string[],
): Promise<BookSummary[]> => {
  const keys = existingKeys ?? (await localforage.keys());
  const keySet = new Set(keys);
  const bookKeys = keys.filter((key) => key.startsWith("book-"));

  for (const key of keys) {
    if (key.startsWith(BOOK_META_PREFIX)) {
      const bookId = key.slice(BOOK_META_PREFIX.length);
      if (!keySet.has(bookId)) {
        void localforage.removeItem(key);
      }
    }
  }

  const cachedIds: string[] = [];
  const legacyIds: string[] = [];
  for (const bookId of bookKeys) {
    if (keySet.has(getBookMetaKey(bookId))) {
      cachedIds.push(bookId);
    } else {
      legacyIds.push(bookId);
    }
  }

  const summaries: BookSummary[] = [];
  if (cachedIds.length > 0) {
    const loadedMetas = await Promise.all(
      cachedIds.map((bookId) =>
        localforage.getItem<BookSummary>(getBookMetaKey(bookId)),
      ),
    );
    loadedMetas.forEach((meta, idx) => {
      if (meta && typeof meta.id === "string") {
        summaries.push(meta);
      } else {
        legacyIds.push(cachedIds[idx]);
      }
    });
  }

  // Migrate legacy records sequentially so at most one EPUB ArrayBuffer sits in RAM at a time
  for (const bookId of legacyIds) {
    const full = await localforage.getItem<Book>(bookId);
    if (!full) continue;
    const summary = toBookSummary(full);
    await localforage.setItem(getBookMetaKey(bookId), summary);
    summaries.push(summary);
  }

  return summaries;
};

export const touchBookAddedMeta = (bookId: string): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    meta.bookAddedAt[bookId] = now;
    delete meta.deletedBooks[bookId];
  });
};

export const touchBookLastOpenedMeta = (bookId: string): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    meta.bookLastOpenedAt[bookId] = now;
  });
};

export const setBookPinnedMeta = (
  bookId: string,
  pinned: boolean,
): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    meta.pinnedBooks[bookId] = { pinned, updatedAt: now };
  });
};

export const getLibraryOrderMeta = async (): Promise<{
  pinnedIds: Set<string>;
  timestamps: Record<string, number>;
}> => {
  await metaWriteQueue;
  const meta = await getSyncMeta();
  const pinnedIds = new Set<string>();
  for (const [bookId, state] of Object.entries(meta.pinnedBooks)) {
    if (state?.pinned) {
      pinnedIds.add(bookId);
    }
  }
  const timestamps: Record<string, number> = {};
  const ids = new Set([
    ...Object.keys(meta.bookAddedAt),
    ...Object.keys(meta.bookLastOpenedAt),
  ]);
  for (const id of ids) {
    timestamps[id] = meta.bookLastOpenedAt[id] || meta.bookAddedAt[id] || 0;
  }
  return { pinnedIds, timestamps };
};

export const getPinnedBookIds = async (): Promise<Set<string>> => {
  const { pinnedIds } = await getLibraryOrderMeta();
  return pinnedIds;
};

export const getBookSortTimestamps = async (): Promise<
  Record<string, number>
> => {
  const { timestamps } = await getLibraryOrderMeta();
  return timestamps;
};

export const sortBooksList = <T extends BookSummary>(
  books: T[],
  timestamps: Record<string, number>,
  pinnedIds?: Set<string>,
): T[] => {
  return [...books].sort((a, b) => {
    const aPinned = pinnedIds?.has(a.id) ? 1 : 0;
    const bPinned = pinnedIds?.has(b.id) ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;

    const diff = (timestamps[b.id] ?? 0) - (timestamps[a.id] ?? 0);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
};

export const recordBookReadingStat = (
  bookId: string,
  params: {
    percentage?: number;
    addedWords?: number;
    addedSeconds?: number;
    addedReadingSeconds?: number;
  },
): Promise<BookDailyStat[]> => {
  const resultPromise = statsWriteQueue.then(async () => {
    const today = getLocalDateKey();
    const existing =
      (await localforage.getItem<BookDailyStat[]>(`stats-${bookId}`)) ?? [];
    const list = Array.isArray(existing)
      ? existing.map((item) => ({ ...item }))
      : [];

    let entry = list.find((item) => item.date === today);
    const now = Date.now();
    const isNewEntry = !entry;
    if (!entry) {
      entry = {
        date: today,
        percentage: 0,
        wpm: 0,
        words: 0,
        seconds: 0,
        readingSeconds: 0,
        updatedAt: now,
      };
      list.push(entry);
    }

    let changed = false;

    if (
      typeof params.percentage === "number" &&
      Number.isFinite(params.percentage)
    ) {
      const clamped = Math.min(100, Math.max(0, Math.round(params.percentage)));
      if (isNewEntry || clamped !== entry.percentage) {
        entry.percentage = clamped;
        changed = true;
      }
    }

    const hasWordDelta =
      typeof params.addedWords === "number" &&
      params.addedWords > 0 &&
      typeof params.addedSeconds === "number" &&
      params.addedSeconds > 0;

    if (hasWordDelta) {
      entry.words += Math.round(params.addedWords!);
      entry.seconds += params.addedSeconds!;
      if (entry.seconds >= 5) {
        entry.wpm = Math.round((entry.words / entry.seconds) * 60);
      }
      changed = true;
    }

    const readingDelta =
      typeof params.addedReadingSeconds === "number" &&
      params.addedReadingSeconds > 0
        ? params.addedReadingSeconds
        : hasWordDelta
          ? params.addedSeconds!
          : 0;

    if (readingDelta > 0) {
      const priorSecondsWithoutCurrentWordDelta = hasWordDelta
        ? Math.max(0, entry.seconds - params.addedSeconds!)
        : entry.seconds;
      const baseReadingSeconds =
        entry.readingSeconds ?? priorSecondsWithoutCurrentWordDelta;
      entry.readingSeconds = baseReadingSeconds + readingDelta;
      changed = true;
    }

    if (changed) {
      entry.updatedAt = now;
      list.sort((a, b) => b.date.localeCompare(a.date));
      await localforage.setItem(`stats-${bookId}`, list);
    }

    return list;
  });

  statsWriteQueue = resultPromise.then(
    () => undefined,
    (err) => {
      console.error("Failed to record reading stat:", err);
    },
  );

  return resultPromise;
};

export const getBookDailyStats = async (
  bookId: string,
): Promise<BookDailyStat[]> => {
  await statsWriteQueue;
  const saved = await localforage.getItem<BookDailyStat[]>(`stats-${bookId}`);
  if (!Array.isArray(saved)) return [];
  return [...saved].sort((a, b) => b.date.localeCompare(a.date));
};

export const getAllBookDailyStats = async (
  existingKeys?: string[],
): Promise<Record<string, BookDailyStat[]>> => {
  await statsWriteQueue;
  const keys = existingKeys ?? (await localforage.keys());
  const statKeys = keys.filter((k) => k.startsWith("stats-"));
  const result: Record<string, BookDailyStat[]> = {};

  await Promise.all(
    statKeys.map(async (key) => {
      const stats = await localforage.getItem<BookDailyStat[]>(key);
      if (Array.isArray(stats) && stats.length > 0) {
        const bookId = key.slice("stats-".length);
        result[bookId] = [...stats].sort((a, b) => b.date.localeCompare(a.date));
      }
    }),
  );

  return result;
};

export const deleteBookLocally = async (bookId: string): Promise<void> => {
  await statsWriteQueue;
  await Promise.all([
    localforage.removeItem(bookId),
    localforage.removeItem(getBookMetaKey(bookId)),
    localforage.removeItem(`progress-${bookId}`),
    localforage.removeItem(`highlights-${bookId}`),
    localforage.removeItem(`locations-${bookId}`),
    localforage.removeItem(`stats-${bookId}`),
  ]);

  const now = Date.now();
  await updateSyncMeta((meta) => {
    meta.deletedBooks[bookId] = now;
    delete meta.bookAddedAt[bookId];
    delete meta.bookLastOpenedAt[bookId];
    delete meta.pinnedBooks[bookId];
    delete meta.progressUpdatedAt[bookId];
    delete meta.deletedHighlights[bookId];
  });
};

export const touchProgressMeta = (bookId: string): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    meta.progressUpdatedAt[bookId] = now;
  });
};

export const recordHighlightTombstone = (
  bookId: string,
  cfi: string,
): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    if (!meta.deletedHighlights[bookId]) {
      meta.deletedHighlights[bookId] = {};
    }
    meta.deletedHighlights[bookId][cfi] = now;
  });
};

export const clearHighlightTombstone = (
  bookId: string,
  cfi: string,
): Promise<void> => {
  return updateSyncMeta((meta) => {
    if (meta.deletedHighlights[bookId]) {
      delete meta.deletedHighlights[bookId][cfi];
    }
  });
};

export const touchSettingsMeta = (
  setting: "theme" | "highlightColorOrder",
): Promise<void> => {
  const now = Date.now();
  return updateSyncMeta((meta) => {
    if (setting === "theme") {
      meta.themeUpdatedAt = now;
    } else if (setting === "highlightColorOrder") {
      meta.highlightColorOrderUpdatedAt = now;
    }
  });
};

const isDropboxNotFoundError = (err: unknown): boolean => {
  const e = err as any;
  if (e?.status !== 409) return false;
  const summary: string = e?.error?.error_summary ?? "";
  if (summary.includes("not_found")) return true;
  const inner = e?.error?.error ?? e?.error;
  return (
    inner?.path?.[".tag"] === "not_found" ||
    inner?.path_lookup?.[".tag"] === "not_found"
  );
};

const isDropboxConflictError = (err: unknown): boolean => {
  const e = err as any;
  if (e?.status !== 409) return false;
  const summary: string = e?.error?.error_summary ?? "";
  if (summary.includes("conflict")) return true;
  const inner = e?.error?.error ?? e?.error;
  return inner?.[".tag"] === "path" && inner?.reason?.[".tag"] === "conflict";
};

const handleAuthFailureIfAny = (err: unknown): never => {
  const e = err as any;
  if (e instanceof DropboxAuthError) {
    throw e;
  }
  if (e?.status === 401) {
    clearDropboxAuth();
    throw new DropboxAuthError("Dropbox session expired. Please reconnect Dropbox.");
  }
  throw err;
};

const readDownloadedBlob = (result: any): Blob => {
  if (result.fileBlob instanceof Blob) return result.fileBlob;
  if (result.fileBinary instanceof Blob) return result.fileBinary;
  return new Blob([result.fileBinary]);
};

const canonicalEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, idx) => canonicalEqual(item, b[idx]));
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  return keysA.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(objB, k) &&
      canonicalEqual(objA[k], objB[k]),
  );
};

const normalizeStatsList = (list: BookDailyStat[]): BookDailyStat[] =>
  [...list]
    .map((s) => ({
      date: s.date,
      percentage: Math.min(100, Math.max(0, Math.round(s.percentage ?? 0))),
      wpm: Math.max(0, Math.round(s.wpm ?? 0)),
      words: Math.max(0, Math.round(s.words ?? 0)),
      seconds: Math.max(0, Number(s.seconds ?? 0)),
      ...(typeof s.readingSeconds === "number" &&
      Number.isFinite(s.readingSeconds)
        ? { readingSeconds: Math.max(0, Number(s.readingSeconds)) }
        : {}),
      updatedAt: s.updatedAt ?? 0,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

const normalizeStoredHighlights = (
  list: StoredHighlightItem[],
): StoredHighlightItem[] =>
  [...list]
    .map((h) => {
      const color = normalizeHighlightColor(h.color);
      return {
        cfi: h.cfi,
        text: h.text,
        ...(h.chapter !== undefined ? { chapter: h.chapter } : {}),
        ...(h.percentage !== undefined ? { percentage: h.percentage } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(h.colorUpdatedAt !== undefined
          ? { colorUpdatedAt: h.colorUpdatedAt }
          : {}),
        ...(h.note !== undefined && h.note !== "" ? { note: h.note } : {}),
        ...(h.noteUpdatedAt !== undefined
          ? { noteUpdatedAt: h.noteUpdatedAt }
          : {}),
        createdAt: h.createdAt ?? 0,
      };
    })
    .sort((a, b) => a.cfi.localeCompare(b.cfi));

const buildLocalCloudData = async (): Promise<{
  localData: CloudData;
  localBookSummaries: Record<string, BookSummary>;
  localProgress: Record<string, string>;
  localHighlights: Record<string, StoredHighlightItem[]>;
  localStats: Record<string, BookDailyStat[]>;
  localTheme: ShelfTheme | null;
  meta: LocalSyncMeta;
}> => {
  await metaWriteQueue;
  await statsWriteQueue;
  const meta = await getSyncMeta();
  const keys = await localforage.keys();

  const localBookSummaries: Record<string, BookSummary> = {};
  const localProgress: Record<string, string> = {};
  const localHighlights: Record<string, StoredHighlightItem[]> = {};
  const localStats: Record<string, BookDailyStat[]> = {};
  let localTheme: ShelfTheme | null = null;
  let localHighlightColorOrder: HighlightColor[] | null = null;

  const [summaries] = await Promise.all([
    getBookSummaries(keys),
    Promise.all(
      keys.map(async (key) => {
        if (key.startsWith("progress-")) {
          const cfi = await localforage.getItem<string>(key);
          if (cfi) localProgress[key.slice("progress-".length)] = cfi;
        } else if (key.startsWith("highlights-")) {
          const list = await localforage.getItem<StoredHighlightItem[]>(key);
          if (Array.isArray(list)) {
            localHighlights[key.slice("highlights-".length)] = list;
          }
        } else if (key.startsWith("stats-")) {
          const stats = await localforage.getItem<BookDailyStat[]>(key);
          if (Array.isArray(stats)) {
            localStats[key.slice("stats-".length)] = normalizeStatsList(stats);
          }
        } else if (key === "reader-theme") {
          const th = await localforage.getItem<ShelfTheme>(key);
          if (isShelfTheme(th)) localTheme = th;
        } else if (key === HIGHLIGHT_COLOR_ORDER_KEY) {
          const order = await localforage.getItem(key);
          if (Array.isArray(order)) {
            localHighlightColorOrder = normalizeHighlightColorOrder(order);
          }
        }
      }),
    ),
  ]);

  for (const summary of summaries) {
    localBookSummaries[summary.id] = summary;
  }

  const bookIds = new Set<string>([
    ...Object.keys(localBookSummaries),
    ...Object.keys(localProgress),
    ...Object.keys(localHighlights),
    ...Object.keys(localStats),
    ...Object.keys(meta.pinnedBooks),
    ...Object.keys(meta.deletedHighlights),
    ...Object.keys(meta.deletedBooks),
  ]);

  const books: Record<string, SyncBookState> = {};
  const deletedBooks: Record<string, number> = {};

  for (const id of Array.from(bookIds).sort()) {
    const addedAt = meta.bookAddedAt[id] ?? 0;
    const lastOpenedAt = meta.bookLastOpenedAt[id] ?? 0;
    const deletedAt = meta.deletedBooks[id];

    if (
      deletedAt !== undefined &&
      (!localBookSummaries[id] || deletedAt >= addedAt)
    ) {
      deletedBooks[id] = deletedAt;
      continue;
    }

    const hlMap = new Map<string, SyncHighlight>();
    for (const hl of localHighlights[id] ?? []) {
      const color = normalizeHighlightColor(hl.color);
      hlMap.set(hl.cfi, {
        cfi: hl.cfi,
        text: hl.text,
        ...(hl.chapter !== undefined ? { chapter: hl.chapter } : {}),
        ...(hl.percentage !== undefined ? { percentage: hl.percentage } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(hl.colorUpdatedAt !== undefined
          ? { colorUpdatedAt: hl.colorUpdatedAt }
          : {}),
        ...(hl.note !== undefined && hl.note !== "" ? { note: hl.note } : {}),
        ...(hl.noteUpdatedAt !== undefined
          ? { noteUpdatedAt: hl.noteUpdatedAt }
          : {}),
        createdAt: hl.createdAt ?? 0,
      });
    }

    const deletedMap = meta.deletedHighlights[id] ?? {};
    for (const [cfi, hlDeletedAt] of Object.entries(deletedMap)) {
      const existing = hlMap.get(cfi);
      const existingActivity = existing
        ? Math.max(
            existing.createdAt,
            existing.noteUpdatedAt ?? 0,
            existing.colorUpdatedAt ?? 0,
          )
        : -1;
      if (!existing || hlDeletedAt >= existingActivity) {
        hlMap.set(cfi, {
          cfi,
          text: "",
          createdAt: existing?.createdAt ?? 0,
          deletedAt: hlDeletedAt,
        });
      }
    }

    const highlights = Array.from(hlMap.values()).sort((a, b) =>
      a.cfi.localeCompare(b.cfi),
    );

    const dailyStats = localStats[id] ?? [];
    const pinMeta = meta.pinnedBooks[id];
    const progressCfi = localProgress[id];
    const bookName = localBookSummaries[id]?.name;

    books[id] = {
      ...(bookName ? { name: bookName } : {}),
      ...(addedAt > 0 ? { addedAt } : {}),
      ...(lastOpenedAt > 0 ? { lastOpenedAt } : {}),
      ...(pinMeta
        ? {
            pinned: {
              value: pinMeta.pinned,
              updatedAt: pinMeta.updatedAt,
            },
          }
        : {}),
      ...(progressCfi
        ? {
            progress: {
              cfi: progressCfi,
              updatedAt: meta.progressUpdatedAt[id] ?? 0,
            },
          }
        : {}),
      highlights,
      ...(dailyStats.length > 0 ? { dailyStats } : {}),
    };
  }

  const settings: SyncSettings = {};
  if (localTheme !== null) {
    settings.theme = {
      value: localTheme,
      updatedAt: meta.themeUpdatedAt ?? 0,
    };
  }
  if (localHighlightColorOrder !== null) {
    settings.highlightColorOrder = {
      value: localHighlightColorOrder,
      updatedAt: meta.highlightColorOrderUpdatedAt ?? 0,
    };
  }

  return {
    localData: {
      version: 1,
      settings,
      books,
      ...(Object.keys(deletedBooks).length > 0 ? { deletedBooks } : {}),
    },
    localBookSummaries,
    localProgress,
    localHighlights,
    localStats,
    localTheme,
    meta,
  };
};

const mergeDailyStats = (
  localStats: BookDailyStat[] = [],
  remoteStats: BookDailyStat[] = [],
): BookDailyStat[] => {
  const byDate = new Map<
    string,
    { l?: BookDailyStat; r?: BookDailyStat }
  >();

  for (const r of remoteStats) {
    byDate.set(r.date, { r });
  }
  for (const l of localStats) {
    const pair = byDate.get(l.date) ?? {};
    pair.l = l;
    byDate.set(l.date, pair);
  }

  const merged: BookDailyStat[] = [];
  for (const date of Array.from(byDate.keys()).sort((a, b) =>
    b.localeCompare(a),
  )) {
    const { l, r } = byDate.get(date)!;
    if (!l) {
      merged.push(r!);
      continue;
    }
    if (!r) {
      merged.push(l);
      continue;
    }

    const lTime = l.updatedAt ?? 0;
    const rTime = r.updatedAt ?? 0;
    const lReading = l.readingSeconds ?? l.seconds ?? 0;
    const rReading = r.readingSeconds ?? r.seconds ?? 0;
    let primary: BookDailyStat;
    if (lTime !== rTime) {
      primary = lTime > rTime ? l : r;
    } else if ((l.words ?? 0) !== (r.words ?? 0)) {
      primary = (l.words ?? 0) > (r.words ?? 0) ? l : r;
    } else if (lReading !== rReading) {
      primary = lReading > rReading ? l : r;
    } else {
      primary = (l.percentage ?? 0) >= (r.percentage ?? 0) ? l : r;
    }

    merged.push({
      date,
      percentage: primary.percentage ?? 0,
      wpm: primary.wpm ?? 0,
      words: primary.words ?? 0,
      seconds: primary.seconds ?? 0,
      ...(primary.readingSeconds !== undefined
        ? { readingSeconds: primary.readingSeconds }
        : {}),
      updatedAt: Math.max(lTime, rTime),
    });
  }

  return normalizeStatsList(merged);
};

const mergeCloudData = (
  local: CloudData,
  remote: CloudData | null,
): CloudData => {
  if (!remote) return local;

  const settings: SyncSettings = {};

  if (local.settings.theme || remote.settings?.theme) {
    const l = local.settings.theme;
    const r = remote.settings?.theme;
    if (!l) {
      settings.theme = r;
    } else if (!r) {
      settings.theme = l;
    } else {
      settings.theme = l.updatedAt > r.updatedAt ? l : r;
    }
  }
  if (
    local.settings.highlightColorOrder ||
    remote.settings?.highlightColorOrder
  ) {
    const l = local.settings.highlightColorOrder;
    const r = remote.settings?.highlightColorOrder;
    const picked = !l ? r : !r ? l : l.updatedAt > r.updatedAt ? l : r;
    if (picked) {
      settings.highlightColorOrder = {
        value: normalizeHighlightColorOrder(picked.value),
        updatedAt: picked.updatedAt ?? 0,
      };
    }
  }

  const allBookIds = Array.from(
    new Set([
      ...Object.keys(local.books),
      ...Object.keys(remote.books ?? {}),
      ...Object.keys(local.deletedBooks ?? {}),
      ...Object.keys(remote.deletedBooks ?? {}),
    ]),
  ).sort();

  const mergedBooks: Record<string, SyncBookState> = {};
  const mergedDeletedBooks: Record<string, number> = {};

  for (const id of allBookIds) {
    const lBook = local.books[id];
    const rBook = remote.books?.[id];
    const lBookDel = local.deletedBooks?.[id] ?? -1;
    const rBookDel = remote.deletedBooks?.[id] ?? -1;
    const maxBookDel = Math.max(lBookDel, rBookDel);
    const maxAddedAt = Math.max(lBook?.addedAt ?? 0, rBook?.addedAt ?? 0);
    const maxLastOpenedAt = Math.max(
      lBook?.lastOpenedAt ?? 0,
      rBook?.lastOpenedAt ?? 0,
    );

    if (maxBookDel >= 0 && maxBookDel >= maxAddedAt) {
      mergedDeletedBooks[id] = maxBookDel;
      continue;
    }

    const name = rBook?.name || lBook?.name;

    let pinned: SyncPinState | undefined;
    if (lBook?.pinned && rBook?.pinned) {
      pinned =
        lBook.pinned.updatedAt > rBook.pinned.updatedAt
          ? lBook.pinned
          : rBook.pinned;
    } else {
      pinned = rBook?.pinned || lBook?.pinned;
    }

    let progress: SyncBookState["progress"];
    if (lBook?.progress && rBook?.progress) {
      progress =
        lBook.progress.updatedAt > rBook.progress.updatedAt
          ? lBook.progress
          : rBook.progress;
    } else {
      progress = rBook?.progress || lBook?.progress;
    }

    const byCfi = new Map<
      string,
      { l?: SyncHighlight; r?: SyncHighlight }
    >();
    for (const h of rBook?.highlights ?? []) {
      byCfi.set(h.cfi, { r: h });
    }
    for (const h of lBook?.highlights ?? []) {
      const pair = byCfi.get(h.cfi) ?? {};
      pair.l = h;
      byCfi.set(h.cfi, pair);
    }

    const mergedHighlights: SyncHighlight[] = [];
    for (const cfi of Array.from(byCfi.keys()).sort()) {
      const { l, r } = byCfi.get(cfi)!;
      if (!l) {
        mergedHighlights.push(r!);
        continue;
      }
      if (!r) {
        mergedHighlights.push(l);
        continue;
      }

      const createdAt = Math.max(l.createdAt ?? 0, r.createdAt ?? 0);
      const maxNoteUpdatedAt = Math.max(
        l.noteUpdatedAt ?? 0,
        r.noteUpdatedAt ?? 0,
      );
      const maxColorUpdatedAt = Math.max(
        l.colorUpdatedAt ?? 0,
        r.colorUpdatedAt ?? 0,
      );
      const latestActivity = Math.max(
        createdAt,
        maxNoteUpdatedAt,
        maxColorUpdatedAt,
      );
      const lDel = l.deletedAt ?? -1;
      const rDel = r.deletedAt ?? -1;
      const maxDel = Math.max(lDel, rDel);

      if (maxDel >= 0 && maxDel >= latestActivity) {
        mergedHighlights.push({
          cfi,
          text: "",
          createdAt,
          deletedAt: maxDel,
        });
      } else {
        const primary = (l.createdAt ?? 0) > (r.createdAt ?? 0) ? l : r;
        const fallback = primary === l ? r : l;
        const text = primary.text || fallback.text;
        const chapter = primary.chapter ?? fallback.chapter;
        const percentage = primary.percentage ?? fallback.percentage;

        const lNoteTs = l.noteUpdatedAt ?? (l.note ? (l.createdAt ?? 0) : -1);
        const rNoteTs = r.noteUpdatedAt ?? (r.note ? (r.createdAt ?? 0) : -1);
        let note: string | undefined;
        if (lNoteTs > rNoteTs) {
          note = l.note;
        } else if (rNoteTs > lNoteTs) {
          note = r.note;
        } else {
          note = l.note || r.note;
        }

        const lColor = normalizeHighlightColor(l.color);
        const rColor = normalizeHighlightColor(r.color);
        const lColorTs =
          l.colorUpdatedAt ?? (lColor ? (l.createdAt ?? 0) : -1);
        const rColorTs =
          r.colorUpdatedAt ?? (rColor ? (r.createdAt ?? 0) : -1);
        let color: HighlightColor | undefined;
        if (lColorTs > rColorTs) {
          color = lColor;
        } else if (rColorTs > lColorTs) {
          color = rColor;
        } else {
          color = lColor || rColor;
        }

        mergedHighlights.push({
          cfi,
          text,
          ...(chapter !== undefined ? { chapter } : {}),
          ...(percentage !== undefined ? { percentage } : {}),
          ...(color !== undefined ? { color } : {}),
          ...(maxColorUpdatedAt > 0
            ? { colorUpdatedAt: maxColorUpdatedAt }
            : {}),
          ...(note !== undefined && note !== "" ? { note } : {}),
          ...(maxNoteUpdatedAt > 0 ? { noteUpdatedAt: maxNoteUpdatedAt } : {}),
          createdAt,
        });
      }
    }

    const mergedDailyStats = mergeDailyStats(
      lBook?.dailyStats,
      rBook?.dailyStats,
    );

    mergedBooks[id] = {
      ...(name ? { name } : {}),
      ...(maxAddedAt > 0 ? { addedAt: maxAddedAt } : {}),
      ...(maxLastOpenedAt > 0 ? { lastOpenedAt: maxLastOpenedAt } : {}),
      ...(pinned ? { pinned } : {}),
      ...(progress ? { progress } : {}),
      highlights: mergedHighlights,
      ...(mergedDailyStats.length > 0 ? { dailyStats: mergedDailyStats } : {}),
    };
  }

  return {
    version: 1,
    settings,
    books: mergedBooks,
    ...(Object.keys(mergedDeletedBooks).length > 0
      ? { deletedBooks: mergedDeletedBooks }
      : {}),
  };
};

const downloadCloudData = async (
  dbx: Dropbox,
): Promise<{ data: CloudData | null; rev: string | null }> => {
  try {
    const res = await dbx.filesDownload({ path: DROPBOX_DATA_PATH });
    const result = res.result as any;
    const blob = readDownloadedBlob(result);
    const text = await blob.text();
    const parsed = JSON.parse(text) as CloudData;
    return { data: parsed, rev: result.rev ?? null };
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return { data: null, rev: null };
    }
    return handleAuthFailureIfAny(err);
  }
};

const applyMergedStateLocally = (
  merged: CloudData,
): Promise<{
  deletedBookIds: string[];
  appliedChanges: SyncAppliedChanges;
}> =>
  runSerializedForSyncApply(async () => {
    const [
      freshMeta,
      freshTheme,
      freshHighlightColorOrderRaw,
      existingKeysList,
    ] = await Promise.all([
      getSyncMeta(),
      localforage.getItem<ShelfTheme>("reader-theme"),
      localforage.getItem(HIGHLIGHT_COLOR_ORDER_KEY),
      localforage.keys(),
    ]);
    const existingKeys = new Set(existingKeysList);

    const newMeta: LocalSyncMeta = {
      bookAddedAt: {},
      bookLastOpenedAt: {},
      pinnedBooks: {},
      deletedBooks: {},
      progressUpdatedAt: {},
      deletedHighlights: {},
      themeUpdatedAt: freshMeta.themeUpdatedAt,
      highlightColorOrderUpdatedAt:
        freshMeta.highlightColorOrderUpdatedAt,
    };

    const appliedChanges: SyncAppliedChanges = {
      bookUpdates: {},
    };

    if (merged.settings.theme) {
      const mergedThemeTs = merged.settings.theme.updatedAt ?? 0;
      if (freshMeta.themeUpdatedAt > mergedThemeTs) {
        newMeta.themeUpdatedAt = freshMeta.themeUpdatedAt;
      } else {
        newMeta.themeUpdatedAt = mergedThemeTs;
        if (merged.settings.theme.value !== freshTheme) {
          await localforage.setItem("reader-theme", merged.settings.theme.value);
          appliedChanges.theme = merged.settings.theme.value;
        }
      }
    }

    if (merged.settings.highlightColorOrder) {
      const mergedOrder = normalizeHighlightColorOrder(
        merged.settings.highlightColorOrder.value,
      );
      const mergedOrderTs =
        merged.settings.highlightColorOrder.updatedAt ?? 0;
      if (
        freshMeta.highlightColorOrderUpdatedAt > mergedOrderTs
      ) {
        newMeta.highlightColorOrderUpdatedAt =
          freshMeta.highlightColorOrderUpdatedAt;
      } else {
        newMeta.highlightColorOrderUpdatedAt = mergedOrderTs;
        const freshOrder = normalizeHighlightColorOrder(
          freshHighlightColorOrderRaw,
        );
        if (!canonicalEqual(mergedOrder, freshOrder)) {
          await localforage.setItem(HIGHLIGHT_COLOR_ORDER_KEY, mergedOrder);
          appliedChanges.highlightColorOrder = mergedOrder;
        }
      }
    }

    const deletedBookIds: string[] = [];
    for (const [bookId, deletedAt] of Object.entries(
      merged.deletedBooks ?? {},
    )) {
      const freshAddedAt = freshMeta.bookAddedAt[bookId] ?? 0;
      if (freshAddedAt > deletedAt) {
        newMeta.bookAddedAt[bookId] = freshAddedAt;
        continue;
      }

      newMeta.deletedBooks[bookId] = deletedAt;
      const metaKey = getBookMetaKey(bookId);
      const hadBook = existingKeys.has(bookId);
      const hasAnyData =
        hadBook ||
        existingKeys.has(metaKey) ||
        existingKeys.has(`progress-${bookId}`) ||
        existingKeys.has(`highlights-${bookId}`) ||
        existingKeys.has(`locations-${bookId}`) ||
        existingKeys.has(`stats-${bookId}`);

      if (hasAnyData) {
        await Promise.all([
          localforage.removeItem(bookId),
          localforage.removeItem(metaKey),
          localforage.removeItem(`progress-${bookId}`),
          localforage.removeItem(`highlights-${bookId}`),
          localforage.removeItem(`locations-${bookId}`),
          localforage.removeItem(`stats-${bookId}`),
        ]);
      }
      if (hadBook) {
        deletedBookIds.push(bookId);
      }
    }

    for (const [bookId, bookState] of Object.entries(merged.books)) {
      const freshDeletedBookAt = freshMeta.deletedBooks[bookId] ?? -1;
      const maxAddedAt = Math.max(
        bookState.addedAt ?? 0,
        freshMeta.bookAddedAt[bookId] ?? 0,
      );
      if (freshDeletedBookAt >= 0 && freshDeletedBookAt >= maxAddedAt) {
        newMeta.deletedBooks[bookId] = freshDeletedBookAt;
        continue;
      }

      if (maxAddedAt > 0) {
        newMeta.bookAddedAt[bookId] = maxAddedAt;
      }
      const maxLastOpenedAt = Math.max(
        bookState.lastOpenedAt ?? 0,
        freshMeta.bookLastOpenedAt[bookId] ?? 0,
      );
      if (maxLastOpenedAt > 0) {
        newMeta.bookLastOpenedAt[bookId] = maxLastOpenedAt;
      }

      const freshPin = freshMeta.pinnedBooks[bookId];
      if (
        freshPin &&
        freshPin.updatedAt > (bookState.pinned?.updatedAt ?? -1)
      ) {
        newMeta.pinnedBooks[bookId] = freshPin;
      } else if (bookState.pinned) {
        newMeta.pinnedBooks[bookId] = {
          pinned: bookState.pinned.value,
          updatedAt: bookState.pinned.updatedAt,
        };
      }

      const bookUpdates: SyncBookUpdates = {};

      const freshProgress = await localforage.getItem<string>(
        `progress-${bookId}`,
      );
      const freshProgressTs = freshMeta.progressUpdatedAt[bookId] ?? 0;
      if (bookState.progress) {
        if (
          freshProgress &&
          freshProgressTs > (bookState.progress.updatedAt ?? 0)
        ) {
          newMeta.progressUpdatedAt[bookId] = freshProgressTs;
        } else {
          newMeta.progressUpdatedAt[bookId] = bookState.progress.updatedAt;
          if (bookState.progress.cfi !== freshProgress) {
            await localforage.setItem(
              `progress-${bookId}`,
              bookState.progress.cfi,
            );
            bookUpdates.progressCfi = bookState.progress.cfi;
          }
        }
      } else if (freshProgress) {
        newMeta.progressUpdatedAt[bookId] = freshProgressTs;
      }

      const rawFreshHighlights = await localforage.getItem<StoredHighlightItem[]>(
        `highlights-${bookId}`,
      );
      const freshHighlights = Array.isArray(rawFreshHighlights)
        ? rawFreshHighlights
        : [];
      const freshDeletedHlMap = freshMeta.deletedHighlights[bookId] ?? {};

      const hlByCfi = new Map<
        string,
        {
          mergedHl?: SyncHighlight;
          freshHl?: StoredHighlightItem;
          freshDel?: number;
        }
      >();

      for (const h of bookState.highlights) {
        hlByCfi.set(h.cfi, { mergedHl: h });
      }
      for (const h of freshHighlights) {
        const pair = hlByCfi.get(h.cfi) ?? {};
        pair.freshHl = h;
        hlByCfi.set(h.cfi, pair);
      }
      for (const [cfi, delAt] of Object.entries(freshDeletedHlMap)) {
        const pair = hlByCfi.get(cfi) ?? {};
        pair.freshDel = delAt;
        hlByCfi.set(cfi, pair);
      }

      const activeHighlights: StoredHighlightItem[] = [];
      const deletedMap: Record<string, number> = {};

      for (const cfi of Array.from(hlByCfi.keys()).sort()) {
        const { mergedHl, freshHl, freshDel } = hlByCfi.get(cfi)!;
        const mergedIsDeleted =
          mergedHl !== undefined &&
          mergedHl.deletedAt !== undefined &&
          mergedHl.deletedAt >=
            Math.max(
              mergedHl.createdAt,
              mergedHl.noteUpdatedAt ?? 0,
              mergedHl.colorUpdatedAt ?? 0,
            );
        const mergedCreatedAt =
          mergedHl && !mergedIsDeleted ? mergedHl.createdAt : -1;
        const freshCreatedAt = freshHl ? (freshHl.createdAt ?? 0) : -1;
        const maxCreatedAt = Math.max(mergedCreatedAt, freshCreatedAt);

        const mergedNoteTs =
          mergedHl && !mergedIsDeleted
            ? (mergedHl.noteUpdatedAt ??
                (mergedHl.note ? mergedHl.createdAt : -1))
            : -1;
        const freshNoteTs = freshHl
          ? (freshHl.noteUpdatedAt ??
              (freshHl.note ? (freshHl.createdAt ?? 0) : -1))
          : -1;

        const mergedColor =
          mergedHl && !mergedIsDeleted
            ? normalizeHighlightColor(mergedHl.color)
            : undefined;
        const freshColor = freshHl
          ? normalizeHighlightColor(freshHl.color)
          : undefined;
        const mergedColorTs =
          mergedHl && !mergedIsDeleted
            ? (mergedHl.colorUpdatedAt ??
                (mergedColor ? mergedHl.createdAt : -1))
            : -1;
        const freshColorTs = freshHl
          ? (freshHl.colorUpdatedAt ??
              (freshColor ? (freshHl.createdAt ?? 0) : -1))
          : -1;

        const maxHighlightActivity = Math.max(
          maxCreatedAt,
          mergedNoteTs,
          freshNoteTs,
          mergedColorTs,
          freshColorTs,
        );

        const mergedDelAt = mergedIsDeleted ? mergedHl!.deletedAt! : -1;
        const maxDelAt = Math.max(mergedDelAt, freshDel ?? -1);

        if (maxDelAt >= 0 && maxDelAt >= maxHighlightActivity) {
          deletedMap[cfi] = maxDelAt;
        } else if (maxCreatedAt >= 0) {
          const useFresh = Boolean(freshHl && freshCreatedAt > mergedCreatedAt);
          const text = useFresh
            ? freshHl!.text
            : mergedHl?.text || freshHl?.text || "";
          const chapter = useFresh
            ? (freshHl!.chapter ?? mergedHl?.chapter)
            : (mergedHl?.chapter ?? freshHl?.chapter);
          const percentage = useFresh
            ? (freshHl!.percentage ?? mergedHl?.percentage)
            : (mergedHl?.percentage ?? freshHl?.percentage);

          let note: string | undefined;
          if (freshNoteTs > mergedNoteTs) {
            note = freshHl?.note;
          } else if (mergedNoteTs > freshNoteTs) {
            note = mergedHl?.note;
          } else {
            note = freshHl?.note || mergedHl?.note;
          }
          const maxNoteUpdatedAt = Math.max(
            mergedHl?.noteUpdatedAt ?? 0,
            freshHl?.noteUpdatedAt ?? 0,
          );

          let color: HighlightColor | undefined;
          if (freshColorTs > mergedColorTs) {
            color = freshColor;
          } else if (mergedColorTs > freshColorTs) {
            color = mergedColor;
          } else {
            color = freshColor || mergedColor;
          }
          const maxColorUpdatedAt = Math.max(
            mergedHl?.colorUpdatedAt ?? 0,
            freshHl?.colorUpdatedAt ?? 0,
          );

          activeHighlights.push({
            cfi,
            text,
            ...(chapter !== undefined ? { chapter } : {}),
            ...(percentage !== undefined ? { percentage } : {}),
            ...(color !== undefined ? { color } : {}),
            ...(maxColorUpdatedAt > 0
              ? { colorUpdatedAt: maxColorUpdatedAt }
              : {}),
            ...(note !== undefined && note !== "" ? { note } : {}),
            ...(maxNoteUpdatedAt > 0
              ? { noteUpdatedAt: maxNoteUpdatedAt }
              : {}),
            createdAt: maxCreatedAt,
          });
        }
      }

      if (Object.keys(deletedMap).length > 0) {
        newMeta.deletedHighlights[bookId] = deletedMap;
      }

      if (!canonicalEqual(activeHighlights, freshHighlights)) {
        if (activeHighlights.length > 0 || rawFreshHighlights !== null) {
          await localforage.setItem(`highlights-${bookId}`, activeHighlights);
        }
        if (
          !canonicalEqual(
            activeHighlights,
            normalizeStoredHighlights(freshHighlights),
          )
        ) {
          bookUpdates.highlightsUpdated = true;
        }
      }

      const rawFreshStats = await localforage.getItem<BookDailyStat[]>(
        `stats-${bookId}`,
      );
      const freshStats = Array.isArray(rawFreshStats) ? rawFreshStats : [];
      const mergedStats = mergeDailyStats(freshStats, bookState.dailyStats ?? []);
      if (!canonicalEqual(mergedStats, normalizeStatsList(freshStats))) {
        if (mergedStats.length > 0 || rawFreshStats !== null) {
          await localforage.setItem(`stats-${bookId}`, mergedStats);
        }
        bookUpdates.statsUpdated = true;
      }

      if (Object.keys(bookUpdates).length > 0) {
        appliedChanges.bookUpdates[bookId] = bookUpdates;
      }
    }

    await localforage.setItem(SYNC_META_KEY, newMeta);
    return { deletedBookIds, appliedChanges };
  });

const mergeAppliedChanges = (
  target: SyncAppliedChanges,
  next: SyncAppliedChanges,
): void => {
  if (next.theme !== undefined) {
    target.theme = next.theme;
  }
  if (next.highlightColorOrder !== undefined) {
    target.highlightColorOrder = next.highlightColorOrder;
  }
  for (const [bookId, upd] of Object.entries(next.bookUpdates)) {
    const prev = target.bookUpdates[bookId] ?? {};
    target.bookUpdates[bookId] = {
      ...prev,
      ...upd,
      ...(prev.highlightsUpdated || upd.highlightsUpdated
        ? { highlightsUpdated: true }
        : {}),
      ...(prev.statsUpdated || upd.statsUpdated ? { statsUpdated: true } : {}),
    };
  }
};

const syncMetadataFile = async (dbx: Dropbox): Promise<{
  mergedData: CloudData;
  localBookSummaries: Record<string, BookSummary>;
  deletedBookIds: string[];
  metadataChanged: boolean;
  appliedChanges: SyncAppliedChanges;
}> => {
  const combinedAppliedChanges: SyncAppliedChanges = {
    bookUpdates: {},
  };
  const combinedDeletedBookIds = new Set<string>();

  for (let attempt = 0; attempt < 2; attempt++) {
    const localState = await buildLocalCloudData();
    const { data: remoteData, rev: remoteRev } = await downloadCloudData(dbx);
    const mergedData = mergeCloudData(localState.localData, remoteData);

    const { deletedBookIds, appliedChanges } =
      await applyMergedStateLocally(mergedData);

    for (const id of deletedBookIds) {
      combinedDeletedBookIds.add(id);
    }
    mergeAppliedChanges(combinedAppliedChanges, appliedChanges);

    const cloudNeedsUpdate =
      !remoteData || !canonicalEqual(mergedData, remoteData);

    const hasAppliedLocalChanges =
      combinedAppliedChanges.theme !== undefined ||
      combinedAppliedChanges.highlightColorOrder !== undefined ||
      Object.keys(combinedAppliedChanges.bookUpdates).length > 0 ||
      combinedDeletedBookIds.size > 0;

    if (!cloudNeedsUpdate) {
      return {
        mergedData,
        localBookSummaries: localState.localBookSummaries,
        deletedBookIds: Array.from(combinedDeletedBookIds),
        metadataChanged:
          hasAppliedLocalChanges ||
          !canonicalEqual(localState.localData, mergedData),
        appliedChanges: combinedAppliedChanges,
      };
    }

    const blob = new Blob([JSON.stringify(mergedData)], {
      type: "application/json",
    });

    try {
      await dbx.filesUpload({
        path: DROPBOX_DATA_PATH,
        contents: blob,
        mode: remoteRev
          ? { ".tag": "update", update: remoteRev }
          : { ".tag": "add" },
      });

      return {
        mergedData,
        localBookSummaries: localState.localBookSummaries,
        deletedBookIds: Array.from(combinedDeletedBookIds),
        metadataChanged: true,
        appliedChanges: combinedAppliedChanges,
      };
    } catch (err) {
      if (isDropboxConflictError(err) && attempt === 0) {
        // Retry once if another device updated data.json at the exact same moment
        continue;
      }
      return handleAuthFailureIfAny(err);
    }
  }

  throw new Error("Could not resolve metadata sync conflict.");
};

const listRemoteBooks = async (
  dbx: Dropbox,
): Promise<files.FileMetadataReference[]> => {
  const entries: files.FileMetadataReference[] = [];

  try {
    let res = await dbx.filesListFolder({ path: DROPBOX_BOOKS_DIR });
    for (const entry of res.result.entries) {
      if (entry[".tag"] === "file" && entry.name.toLowerCase().endsWith(".epub")) {
        entries.push(entry);
      }
    }

    while (res.result.has_more) {
      res = await dbx.filesListFolderContinue({ cursor: res.result.cursor });
      for (const entry of res.result.entries) {
        if (entry[".tag"] === "file" && entry.name.toLowerCase().endsWith(".epub")) {
          entries.push(entry);
        }
      }
    }
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return [];
    }
    return handleAuthFailureIfAny(err);
  }

  return entries;
};

const deleteRemoteBookBinary = async (
  dbx: Dropbox,
  path: string,
): Promise<boolean> => {
  try {
    await dbx.filesDeleteV2({ path });
    return true;
  } catch (err) {
    if (isDropboxNotFoundError(err)) {
      return false;
    }
    return handleAuthFailureIfAny(err);
  }
};

const uploadBookBinary = async (
  dbx: Dropbox,
  path: string,
  buffer: ArrayBuffer,
) => {
  const blob = new Blob([buffer], { type: "application/epub+zip" });

  try {
    if (blob.size <= SINGLE_UPLOAD_LIMIT) {
      await dbx.filesUpload({
        path,
        contents: blob,
        mode: { ".tag": "add" },
        autorename: false,
      });
      return;
    }

    // Chunked upload session for EPUBs larger than 140 MB
    let offset = 0;
    const firstChunk = blob.slice(0, CHUNK_SIZE);
    const startRes = await dbx.filesUploadSessionStart({
      close: false,
      contents: firstChunk,
    });
    const sessionId = startRes.result.session_id;
    offset += firstChunk.size;

    while (offset + CHUNK_SIZE < blob.size) {
      const chunk = blob.slice(offset, offset + CHUNK_SIZE);
      await dbx.filesUploadSessionAppendV2({
        cursor: { session_id: sessionId, offset },
        close: false,
        contents: chunk,
      });
      offset += chunk.size;
    }

    const lastChunk = blob.slice(offset);
    await dbx.filesUploadSessionFinish({
      cursor: { session_id: sessionId, offset },
      commit: {
        path,
        mode: { ".tag": "add" },
        autorename: false,
      },
      contents: lastChunk,
    });
  } catch (err) {
    if (isDropboxConflictError(err)) {
      // Already uploaded by another device
      return;
    }
    return handleAuthFailureIfAny(err);
  }
};

export const syncWithDropbox = async (): Promise<SyncResult> => {
  const dbx = await getDropboxClient();

  // 1. Merge tiny data.json first (highlights, reading positions, order, pins, stats, settings, deletions)
  const {
    mergedData,
    localBookSummaries,
    deletedBookIds,
    metadataChanged,
    appliedChanges,
  } = await syncMetadataFile(dbx);

  // 2. Compare /lytreader/books/ against local books
  const remoteBookEntries = await listRemoteBooks(dbx);
  const remoteByBookId = new Map<string, files.FileMetadataReference>();

  for (const entry of remoteBookEntries) {
    const bookId = entry.name.slice(0, -5); // strip ".epub"
    remoteByBookId.set(bookId, entry);
  }

  // 2a. Delete any books from Dropbox that were deleted on any device
  let deletedFromCloudCount = 0;
  for (const bookId of Object.keys(mergedData.deletedBooks ?? {})) {
    const entry = remoteByBookId.get(bookId);
    if (entry) {
      const removed = await deleteRemoteBookBinary(
        dbx,
        entry.path_lower || `${DROPBOX_BOOKS_DIR}/${entry.name}`,
      );
      if (removed) deletedFromCloudCount++;
      remoteByBookId.delete(bookId);
    }
  }

  // 2b. Upload any local books missing from Dropbox (loading one ArrayBuffer at a time)
  let uploadedBooksCount = 0;
  for (const bookId of Object.keys(localBookSummaries)) {
    if (mergedData.deletedBooks?.[bookId]) continue;
    if (!remoteByBookId.has(bookId)) {
      const fullBook = await localforage.getItem<Book>(bookId);
      if (!fullBook?.data) continue;
      await uploadBookBinary(
        dbx,
        `${DROPBOX_BOOKS_DIR}/${bookId}.epub`,
        fullBook.data,
      );
      uploadedBooksCount++;
    }
  }

  // 2c. Download any Dropbox books missing locally
  const downloadedBooks: BookSummary[] = [];
  for (const [bookId, entry] of remoteByBookId.entries()) {
    if (mergedData.deletedBooks?.[bookId]) continue;
    if (!localBookSummaries[bookId]) {
      try {
        const res = await dbx.filesDownload({
          path: entry.path_lower || `${DROPBOX_BOOKS_DIR}/${entry.name}`,
        });
        const blob = readDownloadedBlob(res.result as any);
        const arrayBuffer = await blob.arrayBuffer();
        const cloudName = mergedData.books[bookId]?.name || entry.name;
        const { cover, title } = await extractEpubDetails(arrayBuffer, cloudName);

        const newBookObj: Book = {
          id: bookId,
          name: mergedData.books[bookId]?.name || title,
          cover,
          data: arrayBuffer,
        };
        const summary = toBookSummary(newBookObj);

        await Promise.all([
          localforage.setItem(bookId, newBookObj),
          localforage.setItem(getBookMetaKey(bookId), summary),
        ]);
        downloadedBooks.push(summary);
      } catch (err) {
        handleAuthFailureIfAny(err);
      }
    }
  }

  return {
    uploadedBooksCount,
    downloadedBooks,
    deletedFromCloudCount,
    deletedBookIds,
    metadataChanged,
    appliedChanges,
  };
};