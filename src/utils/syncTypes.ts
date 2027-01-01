import type { Book, BookSummary } from "../App";
import type { ShelfTheme } from "../theme";
import { isHighlightColor, type HighlightColor } from "./highlightColors";
import { getBookFormat } from "./bookFormat";

export const DROPBOX_BOOKS_DIR = "/lytreader/books";
export const DROPBOX_DATA_PATH = "/lytreader/data.json";
export const SYNC_META_KEY = "lytreader-sync-meta";
export const BOOK_META_PREFIX = "bookmeta-";

export const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB chunks for >140 MB EPUBs
export const SINGLE_UPLOAD_LIMIT = 140 * 1024 * 1024;

export const getBookMetaKey = (bookId: string): string =>
  `${BOOK_META_PREFIX}${bookId}`;

export const toBookSummary = (book: Book): BookSummary => ({
  id: book.id,
  name: book.name,
  cover: book.cover,
  byteLength: book.data?.byteLength ?? book.byteLength ?? 0,
  format: getBookFormat(book),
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

export interface LocalSyncMeta {
  bookAddedAt: Record<string, number>;
  bookLastOpenedAt: Record<string, number>;
  pinnedBooks: Record<string, { pinned: boolean; updatedAt: number }>;
  deletedBooks: Record<string, number>;
  progressUpdatedAt: Record<string, number>;
  deletedHighlights: Record<string, Record<string, number>>;
  themeUpdatedAt: number;
  highlightColorOrderUpdatedAt: number;
}

export interface StoredHighlightItem {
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
  failedBookIds: string[];
  metadataChanged: boolean;
  appliedChanges: SyncAppliedChanges;
}

export const normalizeHighlightColor = (color: unknown): HighlightColor | undefined =>
  isHighlightColor(color) ? color : undefined;
