import localforage from "localforage";
import type { Book, BookSummary } from "../App";
import {
  BOOK_META_PREFIX,
  SYNC_META_KEY,
  getBookMetaKey,
  toBookSummary,
  type BookDailyStat,
  type LocalSyncMeta,
} from "./syncTypes";

// Serialize local sync-meta and reading-stats updates so rapid scrolled `relocated` events never race
export let metaWriteQueue: Promise<void> = Promise.resolve();
export let statsWriteQueue: Promise<void> = Promise.resolve();

export const runSerializedForSyncApply = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = Promise.all([metaWriteQueue, statsWriteQueue]).then(() => fn());
  const swallow = next.then(
    () => undefined,
    () => undefined,
  );
  metaWriteQueue = swallow;
  statsWriteQueue = swallow;
  return next;
};

export const getLocalDateKey = (date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export const getSyncMeta = async (): Promise<LocalSyncMeta> => {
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

export const updateSyncMeta = (updater: (meta: LocalSyncMeta) => void): Promise<void> => {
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

    // Callers that commit words separately from the active-time counter pass
    // addedReadingSeconds explicitly (including 0) so the word commit does not
    // double-count reading time.
    const readingDelta =
      typeof params.addedReadingSeconds === "number"
        ? Math.max(0, params.addedReadingSeconds)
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
