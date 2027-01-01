import localforage from "localforage";
import { normalizeShelfTheme } from "../theme";
import {
  HIGHLIGHT_COLOR_ORDER_KEY,
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "./highlightColors";
import {
  getSyncMeta,
  runSerializedForSyncApply,
} from "./syncLocal";
import {
  canonicalEqual,
  mergeDailyStats,
  normalizeStatsList,
  normalizeStoredHighlights,
} from "./syncDataMerge";
import {
  SYNC_META_KEY,
  getBookMetaKey,
  normalizeHighlightColor,
  type BookDailyStat,
  type CloudData,
  type LocalSyncMeta,
  type StoredHighlightItem,
  type SyncAppliedChanges,
  type SyncBookUpdates,
  type SyncHighlight,
} from "./syncTypes";

export const applyMergedStateLocally = (
  merged: CloudData,
): Promise<{
  deletedBookIds: string[];
  appliedChanges: SyncAppliedChanges;
}> =>
  runSerializedForSyncApply(async () => {
    const [
      freshMeta,
      rawFreshTheme,
      freshHighlightColorOrderRaw,
      existingKeysList,
    ] = await Promise.all([
      getSyncMeta(),
      localforage.getItem<unknown>("reader-theme"),
      localforage.getItem(HIGHLIGHT_COLOR_ORDER_KEY),
      localforage.keys(),
    ]);
    const existingKeys = new Set(existingKeysList);
    const freshTheme = normalizeShelfTheme(rawFreshTheme);
    if (freshTheme && rawFreshTheme !== freshTheme) {
      await localforage.setItem("reader-theme", freshTheme);
    }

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

    const mergedTheme = normalizeShelfTheme(merged.settings.theme?.value);
    if (mergedTheme) {
      const mergedThemeTs = merged.settings.theme?.updatedAt ?? 0;
      if (freshMeta.themeUpdatedAt > mergedThemeTs) {
        newMeta.themeUpdatedAt = freshMeta.themeUpdatedAt;
      } else {
        newMeta.themeUpdatedAt = mergedThemeTs;
        if (mergedTheme !== freshTheme || rawFreshTheme !== mergedTheme) {
          await localforage.setItem("reader-theme", mergedTheme);
          if (rawFreshTheme !== mergedTheme) {
            appliedChanges.theme = mergedTheme;
          }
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

export const mergeAppliedChanges = (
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
