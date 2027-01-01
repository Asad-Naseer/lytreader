import localforage from "localforage";
import type { Book, BookSummary } from "../App";
import { isValidImageDataUrl } from "../utils/cover";
import { extractBookCover } from "../utils/bookCover";
import { getBookFormat } from "../utils/bookFormat";
import { getBookMetaKey, toBookSummary } from "../utils/sync";

export const THEME_KEY = "reader-theme";
export const SELECTED_LIGHT_THEME_KEY = "reader-selected-light-theme";
export const SELECTED_DARK_THEME_KEY = "reader-selected-dark-theme";
export const LEGACY_LAST_DARK_THEME_KEY = "reader-last-dark-theme";
export const LEGACY_SHELF_THEME_KEY = "shelf-theme";
export const COVER_CHECKED_KEY = "lytreader-cover-checked-v4";
const LEGACY_COVER_CHECKED_V3_KEY = "lytreader-cover-checked-v3";
const LEGACY_COVER_CHECKED_V2_KEY = "lytreader-cover-checked-v2";
export const PAGE_SESSION_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const getCleanLibraryUrl = (): string =>
  `${window.location.pathname}${window.location.search}`;

export const isReaderHash = (hash: string): boolean =>
  hash === "#reader" || hash.startsWith("#reader-");

export const canNavigateBackFromReader = (
  pendingToken: number | null,
): boolean => {
  if (pendingToken === null) return false;
  const hState = window.history.state;
  if (
    hState?.lytreaderView !== "reader" ||
    hState?.token !== pendingToken ||
    hState?.sessionId !== PAGE_SESSION_ID
  ) {
    return false;
  }

  const nav = (window as any).navigation;
  if (nav && typeof nav.entries === "function") {
    const curEntry = nav.currentEntry;
    const entries = nav.entries();
    if (!curEntry || !Array.isArray(entries)) {
      return false;
    }
    if (!nav.canGoBack || curEntry.index <= 0) {
      return false;
    }
    const prevEntry = entries[curEntry.index - 1];
    if (!prevEntry || !prevEntry.sameDocument) {
      return false;
    }
  }

  return true;
};

export const recoverMissingBookCovers = async (
  initialBooks: BookSummary[],
  isActive: () => boolean,
  onCoverRecovered: (bookId: string, cover: string) => void,
): Promise<void> => {
  const storedChecked = await localforage.getItem<Record<string, boolean>>(
    COVER_CHECKED_KEY,
  );
  let checked: Record<string, boolean> = storedChecked ?? {};
  if (!storedChecked) {
    // v4 forces PDF covers through the card-aspect normalizer once while
    // preserving already-checked entries for non-PDF books.
    const previous =
      (await localforage.getItem<Record<string, boolean>>(
        LEGACY_COVER_CHECKED_V3_KEY,
      )) ??
      (await localforage.getItem<Record<string, boolean>>(
        LEGACY_COVER_CHECKED_V2_KEY,
      )) ??
      {};
    checked = {};
    for (const book of initialBooks) {
      if (getBookFormat(book) !== "pdf" && previous[book.id]) {
        checked[book.id] = true;
      }
    }
  }
  const candidates = initialBooks.filter(
    (b) => !isValidImageDataUrl(b.cover) || !checked[b.id],
  );
  let checkedChanged = !storedChecked;
  if (candidates.length === 0) {
    if (checkedChanged) {
      await localforage.setItem(COVER_CHECKED_KEY, checked);
    }
    return;
  }

  void localforage.removeItem("lytreader-cover-checked-v1");

  try {
    for (const book of candidates) {
      if (!isActive()) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isActive()) return;

      try {
        const latest = await localforage.getItem<Book>(book.id);
        if (!isActive()) return;
        if (!latest?.data) continue;

        const recovered = await extractBookCover(
          latest.data,
          getBookFormat(latest),
        );
        if (!isActive()) return;

        if (isValidImageDataUrl(recovered)) {
          const updatedBook: Book =
            latest.cover === recovered
              ? latest
              : { ...latest, cover: recovered };
          if (latest.cover !== recovered) {
            await localforage.setItem(book.id, updatedBook);
          }
          if (book.cover !== recovered || latest.cover !== recovered) {
            await localforage.setItem(
              getBookMetaKey(book.id),
              toBookSummary(updatedBook),
            );
            if (!isActive()) return;
            onCoverRecovered(book.id, recovered);
          }
        }

        if (!checked[book.id]) {
          checked[book.id] = true;
          checkedChanged = true;
        }
      } catch {
        // Leave unchecked so transient failures can retry on next launch
      }
    }
  } finally {
    if (checkedChanged) {
      await localforage.setItem(COVER_CHECKED_KEY, checked);
    }
  }
};
