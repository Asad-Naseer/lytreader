import localforage from "localforage";
import type { BookSummary } from "../App";
import { normalizeShelfTheme, type ShelfTheme } from "../theme";
import {
  HIGHLIGHT_COLOR_ORDER_KEY,
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "./highlightColors";
import {
  getBookSummaries,
  getSyncMeta,
  metaWriteQueue,
  statsWriteQueue,
} from "./syncLocal";
import {
  normalizeHighlightColor,
  type BookDailyStat,
  type CloudData,
  type LocalSyncMeta,
  type StoredHighlightItem,
  type SyncBookState,
  type SyncHighlight,
  type SyncPinState,
  type SyncSettings,
} from "./syncTypes";

export const canonicalEqual = (a: unknown, b: unknown): boolean => {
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

export const normalizeStatsList = (list: BookDailyStat[]): BookDailyStat[] =>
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

export const normalizeStoredHighlights = (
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

export const buildLocalCloudData = async (): Promise<{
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
          const th = await localforage.getItem<unknown>(key);
          localTheme = normalizeShelfTheme(th);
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

export const mergeDailyStats = (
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

const normalizeThemeSetting = (
  setting: SyncSettings["theme"] | undefined,
): SyncSettings["theme"] => {
  if (!setting) return undefined;
  const value = normalizeShelfTheme(setting.value);
  if (!value) return undefined;
  return {
    value,
    updatedAt:
      typeof setting.updatedAt === "number" ? setting.updatedAt : 0,
  };
};

export const mergeCloudData = (
  local: CloudData,
  remote: CloudData | null,
): CloudData => {
  if (!remote) return local;

  const settings: SyncSettings = {};

  const localThemeSetting = normalizeThemeSetting(local.settings.theme);
  const remoteThemeSetting = normalizeThemeSetting(remote.settings?.theme);
  if (localThemeSetting || remoteThemeSetting) {
    if (!localThemeSetting) {
      settings.theme = remoteThemeSetting;
    } else if (!remoteThemeSetting) {
      settings.theme = localThemeSetting;
    } else {
      settings.theme =
        localThemeSetting.updatedAt > remoteThemeSetting.updatedAt
          ? localThemeSetting
          : remoteThemeSetting;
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
