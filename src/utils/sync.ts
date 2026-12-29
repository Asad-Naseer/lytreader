import localforage from "localforage";
import type { Dropbox, files } from "dropbox";
import type { Book, BookSummary } from "../App";
import { extractBookDetails } from "./bookCover";
import {
  getBookFileExtension,
  getBookFormat,
  stripBookExtension,
  type BookFormat,
} from "./bookFormat";
import { getDropboxClient } from "./dropbox";
import {
  DROPBOX_BOOKS_DIR,
  DROPBOX_DATA_PATH,
  getBookMetaKey,
  toBookSummary,
  type CloudData,
  type SyncAppliedChanges,
  type SyncResult,
} from "./syncTypes";
import { applyMergedStateLocally, mergeAppliedChanges } from "./syncApply";
import {
  buildLocalCloudData,
  canonicalEqual,
  mergeCloudData,
} from "./syncDataMerge";
import {
  deleteRemoteBookBinary,
  downloadCloudData,
  handleAuthFailureIfAny,
  isDropboxConflictError,
  listRemoteBooks,
  readDownloadedBlob,
  uploadBookBinary,
} from "./syncDropbox";

export {
  BOOK_META_PREFIX,
  getBookMetaKey,
  toBookSummary,
} from "./syncTypes";
export type { HighlightColor } from "./highlightColors";
export type {
  BookDailyStat,
  CloudData,
  SyncAppliedChanges,
  SyncBookState,
  SyncBookUpdates,
  SyncHighlight,
  SyncPinState,
  SyncResult,
  SyncSettings,
} from "./syncTypes";
export {
  clearHighlightTombstone,
  deleteBookLocally,
  getAllBookDailyStats,
  getBookDailyStats,
  getBookSortTimestamps,
  getBookSummaries,
  getLibraryOrderMeta,
  getPinnedBookIds,
  recordBookReadingStat,
  recordHighlightTombstone,
  setBookPinnedMeta,
  sortBooksList,
  touchBookAddedMeta,
  touchBookLastOpenedMeta,
  touchProgressMeta,
  touchSettingsMeta,
} from "./syncLocal";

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
  const remoteByBookId = new Map<
    string,
    { entry: files.FileMetadataReference; format: BookFormat }
  >();

  for (const entry of remoteBookEntries) {
    const match = /^(.*)\.(epub|pdf)$/i.exec(entry.name);
    if (!match) continue;
    const bookId = match[1];
    const format: BookFormat =
      match[2].toLowerCase() === "pdf" ? "pdf" : "epub";
    remoteByBookId.set(bookId, { entry, format });
  }

  // 2a. Delete any books from Dropbox that were deleted on any device
  let deletedFromCloudCount = 0;
  for (const bookId of Object.keys(mergedData.deletedBooks ?? {})) {
    const remote = remoteByBookId.get(bookId);
    if (remote) {
      const { entry } = remote;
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
      const format = getBookFormat(fullBook);
      await uploadBookBinary(
        dbx,
        `${DROPBOX_BOOKS_DIR}/${bookId}.${getBookFileExtension(format)}`,
        fullBook.data,
        format,
      );
      uploadedBooksCount++;
    }
  }

  // 2c. Download any Dropbox books missing locally
  const downloadedBooks: BookSummary[] = [];
  for (const [bookId, remote] of remoteByBookId.entries()) {
    if (mergedData.deletedBooks?.[bookId]) continue;
    if (!localBookSummaries[bookId]) {
      try {
        const { entry, format } = remote;
        const res = await dbx.filesDownload({
          path: entry.path_lower || `${DROPBOX_BOOKS_DIR}/${entry.name}`,
        });
        const blob = readDownloadedBlob(res.result as any);
        const arrayBuffer = await blob.arrayBuffer();
        const cloudName = mergedData.books[bookId]?.name || entry.name;
        const { cover, title } = await extractBookDetails(
          arrayBuffer,
          cloudName,
          format,
        );
        const preferredName = mergedData.books[bookId]?.name || title;
        const extension = getBookFileExtension(format);
        const normalizedName =
          preferredName && preferredName.toLowerCase().endsWith(`.${extension}`)
            ? preferredName
            : `${stripBookExtension(preferredName || entry.name || bookId)}.${extension}`;

        const newBookObj: Book = {
          id: bookId,
          name: normalizedName,
          cover,
          format,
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
