import localforage from "localforage";
import type { PdfPageImage } from "./pdfSession";
import type { PdfPageTextModel } from "./pdfText";

const CACHE_VERSION = 3;
const MAX_MEMORY_BOOKS = 3;
const KEY_PREFIX = `lytreader-pdf-extracted-v${CACHE_VERSION}`;

export type PdfCachedPageImageData = Omit<PdfPageImage, "url"> & {
  blob: Blob;
};

interface CachedPageEntry {
  text?: PdfPageTextModel;
  images?: PdfCachedPageImageData[];
}

interface CachedBookEntry {
  pages: Map<number, CachedPageEntry>;
  lastUsed: number;
}

const memoryBooks = new Map<string, CachedBookEntry>();
let store: ReturnType<typeof localforage.createInstance> | null = null;

const getStore = (): ReturnType<typeof localforage.createInstance> | null => {
  if (typeof indexedDB === "undefined" && typeof localStorage === "undefined") {
    return null;
  }
  if (!store) {
    try {
      store = localforage.createInstance({
        name: "lytreader-pdf-extracted",
        storeName: "pages",
      });
    } catch {
      store = null;
    }
  }
  return store;
};

const getMemoryBook = (cacheKey: string, create = false): CachedBookEntry | null => {
  const now = Date.now();
  let book = memoryBooks.get(cacheKey);
  if (book) {
    book.lastUsed = now;
    return book;
  }
  if (!create) return null;
  if (memoryBooks.size >= MAX_MEMORY_BOOKS) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [key, entry] of memoryBooks) {
      if (entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed;
        oldestKey = key;
      }
    }
    if (oldestKey) memoryBooks.delete(oldestKey);
  }
  book = { pages: new Map(), lastUsed: now };
  memoryBooks.set(cacheKey, book);
  return book;
};

const getMemoryPage = (
  cacheKey: string,
  pageNumber: number,
  create = false,
): CachedPageEntry | null => {
  const book = getMemoryBook(cacheKey, create);
  if (!book) return null;
  let page = book.pages.get(pageNumber);
  if (!page && create) {
    page = {};
    book.pages.set(pageNumber, page);
  }
  return page ?? null;
};

const pageKey = (
  cacheKey: string,
  pageNumber: number,
  kind: "text" | "images",
): string => `${KEY_PREFIX}:${cacheKey}:${pageNumber}:${kind}`;

export const peekCachedPdfPageText = (
  cacheKey: string,
  pageNumber: number,
): PdfPageTextModel | null =>
  getMemoryPage(cacheKey, pageNumber)?.text ?? null;

export const peekCachedPdfPageImages = (
  cacheKey: string,
  pageNumber: number,
): PdfCachedPageImageData[] | null =>
  getMemoryPage(cacheKey, pageNumber)?.images ?? null;

export const loadCachedPdfPageText = async (
  cacheKey: string,
  pageNumber: number,
): Promise<PdfPageTextModel | null> => {
  const memory = peekCachedPdfPageText(cacheKey, pageNumber);
  if (memory) return memory;
  const target = getStore();
  if (!target) return null;
  try {
    const stored = await target.getItem<unknown>(
      pageKey(cacheKey, pageNumber, "text"),
    );
    if (
      !stored ||
      typeof stored !== "object" ||
      !Array.isArray((stored as PdfPageTextModel).items) ||
      typeof (stored as PdfPageTextModel).flatText !== "string"
    ) {
      return null;
    }
    const model = stored as PdfPageTextModel;
    getMemoryPage(cacheKey, pageNumber, true)!.text = model;
    return model;
  } catch {
    return null;
  }
};

export const storeCachedPdfPageText = (
  cacheKey: string,
  pageNumber: number,
  model: PdfPageTextModel,
): void => {
  getMemoryPage(cacheKey, pageNumber, true)!.text = model;
  const target = getStore();
  if (!target) return;
  void target
    .setItem(pageKey(cacheKey, pageNumber, "text"), model)
    .catch(() => undefined);
};

export const loadCachedPdfPageImages = async (
  cacheKey: string,
  pageNumber: number,
): Promise<PdfCachedPageImageData[] | null> => {
  const memory = peekCachedPdfPageImages(cacheKey, pageNumber);
  if (memory) return memory;
  const target = getStore();
  if (!target) return null;
  try {
    const stored = await target.getItem<unknown>(
      pageKey(cacheKey, pageNumber, "images"),
    );
    if (!Array.isArray(stored)) return null;
    const images: PdfCachedPageImageData[] = [];
    for (const entry of stored) {
      if (!entry || typeof entry !== "object") return null;
      const candidate = entry as Partial<PdfCachedPageImageData>;
      if (
        !(candidate.blob instanceof Blob) ||
        typeof candidate.left !== "number" ||
        typeof candidate.top !== "number" ||
        typeof candidate.width !== "number" ||
        typeof candidate.height !== "number"
      ) {
        return null;
      }
      images.push(candidate as PdfCachedPageImageData);
    }
    getMemoryPage(cacheKey, pageNumber, true)!.images = images;
    return images;
  } catch {
    return null;
  }
};

export const storeCachedPdfPageImages = (
  cacheKey: string,
  pageNumber: number,
  images: PdfCachedPageImageData[],
): void => {
  getMemoryPage(cacheKey, pageNumber, true)!.images = images;
  const target = getStore();
  if (!target) return;
  void target
    .setItem(pageKey(cacheKey, pageNumber, "images"), images)
    .catch(() => undefined);
};
