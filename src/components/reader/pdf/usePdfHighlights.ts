import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import localforage from "localforage";
import type { HighlightItem } from "../readerUtils";
import {
  normalizeHighlightColor,
  type HighlightColor,
} from "../../../utils/highlightColors";
import {
  clearHighlightTombstone,
  recordHighlightTombstone,
} from "../../../utils/sync";
import type { PdfSession } from "../../../pdf/pdfSession";
import {
  formatPdfPointAnchor,
  formatPdfRangeAnchor,
  normalizePdfRange,
  parsePdfRangeAnchor,
  type PdfPointAnchor,
  type PdfRangeAnchor,
} from "../../../pdf/pdfText";
import type { PdfPageHighlightSegment } from "./PdfPageView";
import {
  getPdfAnchorPercentage,
  loadPdfRangeText,
  normalizePdfRangeAnchor,
} from "./pdfSelectionUtils";

interface UsePdfHighlightsParams {
  bookId: string;
  session: PdfSession | null;
  numPages: number;
  getChapterLabel: (pageNumber: number) => string;
  hiddenKey?: string | null;
}

const PAGE_END_OFFSET = 1_000_000_000;

const comparePdfHighlightAnchorsDesc = (
  a: HighlightItem,
  b: HighlightItem,
): number => {
  const ra = parsePdfRangeAnchor(a.cfi);
  const rb = parsePdfRangeAnchor(b.cfi);
  if (!ra && !rb) return (b.createdAt ?? 0) - (a.createdAt ?? 0);
  if (!ra) return 1;
  if (!rb) return -1;
  const na = normalizePdfRange(ra);
  const nb = normalizePdfRange(rb);
  if (na.start.page !== nb.start.page) return nb.start.page - na.start.page;
  if (na.start.offset !== nb.start.offset)
    return nb.start.offset - na.start.offset;
  return (b.createdAt ?? 0) - (a.createdAt ?? 0);
};

export const sortPdfHighlightsDescending = (
  items: HighlightItem[],
): HighlightItem[] => {
  if (items.length <= 1) return [...items];
  return [...items].sort(comparePdfHighlightAnchorsDesc);
};

const getHighlightSpan = (range: PdfRangeAnchor): number => {
  const norm = normalizePdfRange(range);
  if (norm.start.page === norm.end.page) {
    return Math.max(1, norm.end.offset - norm.start.offset);
  }
  return (
    (norm.end.page - norm.start.page) * 1_000_000 +
    Math.max(0, norm.end.offset)
  );
};

const buildSegmentsByPage = (
  highlights: HighlightItem[],
  hiddenKey?: string | null,
): Map<number, PdfPageHighlightSegment[]> => {
  const segments = new Map<number, PdfPageHighlightSegment[]>();
  // Deterministic stacking: draw larger/outer highlights first and
  // newer/innermost highlights last so overlapping areas composite cleanly
  // and the innermost highlight is visually on top.
  const ordered = highlights
    .map((highlight) => {
      const parsed = parsePdfRangeAnchor(highlight.cfi);
      return {
        highlight,
        range: parsed ? normalizePdfRange(parsed) : null,
        span: parsed ? getHighlightSpan(parsed) : -1,
      };
    })
    .sort((a, b) => {
      if (a.span !== b.span) return b.span - a.span;
      const created =
        (a.highlight.createdAt ?? 0) - (b.highlight.createdAt ?? 0);
      if (created !== 0) return created;
      return a.highlight.cfi.localeCompare(b.highlight.cfi);
    });
  for (const { highlight, range } of ordered) {
    if (hiddenKey && highlight.cfi === hiddenKey) continue;
    if (!range) continue;
    const norm = range;
    if (norm.end.page < norm.start.page) continue;
    const color = normalizeHighlightColor(highlight.color);
    if (norm.end.page - norm.start.page > 1000) continue;
    for (let page = norm.start.page; page <= norm.end.page; page++) {
      let start = 0;
      let end = PAGE_END_OFFSET;
      if (page === norm.start.page) start = norm.start.offset;
      if (page === norm.end.page) end = norm.end.offset;
      if (end <= start) continue;
      const list = segments.get(page);
      const segment: PdfPageHighlightSegment = {
        key: highlight.cfi,
        start,
        end,
        color,
      };
      if (list) list.push(segment);
      else segments.set(page, [segment]);
    }
  }
  return segments;
};

export function usePdfHighlights({
  bookId,
  session,
  numPages,
  getChapterLabel,
  hiddenKey = null,
}: UsePdfHighlightsParams) {
  const bookHighlightsKey = `highlights-${bookId}`;
  const [highlightsList, setHighlightsList] = useState<HighlightItem[]>([]);
  const highlightsByKeyRef = useRef<Map<string, HighlightItem>>(new Map());
  const loadGenRef = useRef(0);

  const sessionRef = useRef(session);
  const numPagesRef = useRef(numPages);
  const getChapterLabelRef = useRef(getChapterLabel);
  useEffect(() => {
    sessionRef.current = session;
    numPagesRef.current = numPages;
    getChapterLabelRef.current = getChapterLabel;
  }, [session, numPages, getChapterLabel]);

  const applyList = useCallback((items: HighlightItem[]) => {
    const sorted = sortPdfHighlightsDescending(items);
    const map = new Map<string, HighlightItem>();
    for (const item of sorted) map.set(item.cfi, item);
    highlightsByKeyRef.current = map;
    setHighlightsList(sorted);
  }, []);

  const reloadFromStorage = useCallback(async () => {
    const loadGen = ++loadGenRef.current;
    try {
      const saved =
        (await localforage.getItem<HighlightItem[]>(bookHighlightsKey)) ?? [];
      if (loadGenRef.current !== loadGen) return;
      applyList(Array.isArray(saved) ? saved : []);
    } catch {
      if (loadGenRef.current === loadGen) applyList([]);
    }
  }, [applyList, bookHighlightsKey]);

  useEffect(() => {
    loadGenRef.current += 1;
    applyList([]);
    void reloadFromStorage();
    return () => {
      loadGenRef.current += 1;
    };
  }, [applyList, bookHighlightsKey, reloadFromStorage]);

  const resolveMetadata = useCallback(async (range: PdfRangeAnchor) => {
    const norm = normalizePdfRange(range);
    const activeSession = sessionRef.current;
    let text = "";
    if (activeSession) {
      try {
        const loaded = await loadPdfRangeText(activeSession, norm);
        text = loaded.text;
      } catch {
        text = "";
      }
    }
    const chapter = getChapterLabelRef.current(norm.start.page);
    const percentage = getPdfAnchorPercentage(
      norm.start,
      numPagesRef.current,
      activeSession,
    );
    return { text, chapter, percentage, norm };
  }, []);

  const addHighlight = useCallback(
    async (
      range: PdfRangeAnchor,
      color: HighlightColor,
    ): Promise<HighlightItem | null> => {
      const meta = await resolveMetadata(range);
      const cfi = formatPdfRangeAnchor(meta.norm);
      const existing: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) ?? [];
      if (existing.some((item) => item.cfi === cfi)) {
        await clearHighlightTombstone(bookId, cfi);
        await reloadFromStorage();
        return highlightsByKeyRef.current.get(cfi) ?? null;
      }
      const item: HighlightItem = {
        cfi,
        text: meta.text,
        chapter: meta.chapter,
        percentage: meta.percentage,
        color,
        createdAt: Date.now(),
      };
      const next = [...existing, item];
      await localforage.setItem(bookHighlightsKey, next);
      await clearHighlightTombstone(bookId, cfi);
      applyList(next);
      return item;
    },
    [applyList, bookHighlightsKey, bookId, reloadFromStorage, resolveMetadata],
  );

  const updateHighlightRange = useCallback(
    async (
      oldCfi: string,
      newRange: PdfRangeAnchor,
      fallbackHighlight?: HighlightItem,
    ): Promise<HighlightItem | null> => {
      const meta = await resolveMetadata(newRange);
      const newCfi = formatPdfRangeAnchor(meta.norm);
      const existing: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) ?? [];
      const latestOld =
        existing.find((item) => item.cfi === oldCfi) ?? fallbackHighlight;
      if (!latestOld) return null;
      const filtered = existing.filter(
        (item) => item.cfi !== oldCfi && item.cfi !== newCfi,
      );
      const updated: HighlightItem = {
        ...latestOld,
        cfi: newCfi,
        text: meta.text,
        chapter: meta.chapter,
        percentage: meta.percentage,
        color: normalizeHighlightColor(latestOld.color),
        createdAt: latestOld.createdAt ?? Date.now(),
      };
      const next = [...filtered, updated];
      await localforage.setItem(bookHighlightsKey, next);
      if (oldCfi !== newCfi) {
        await recordHighlightTombstone(bookId, oldCfi);
      }
      await clearHighlightTombstone(bookId, newCfi);
      applyList(next);
      return updated;
    },
    [applyList, bookHighlightsKey, bookId, resolveMetadata],
  );

  const changeHighlightColor = useCallback(
    async (cfi: string, color: HighlightColor) => {
      const existing: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) ?? [];
      const now = Date.now();
      const next = existing.map((item) =>
        item.cfi === cfi
          ? { ...item, color, colorUpdatedAt: now }
          : item,
      );
      await localforage.setItem(bookHighlightsKey, next);
      applyList(next);
    },
    [applyList, bookHighlightsKey],
  );

  const removeHighlight = useCallback(
    async (cfi: string) => {
      const existing: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) ?? [];
      const next = existing.filter((item) => item.cfi !== cfi);
      await localforage.setItem(bookHighlightsKey, next);
      await recordHighlightTombstone(bookId, cfi);
      applyList(next);
    },
    [applyList, bookHighlightsKey, bookId],
  );

  const saveHighlightNote = useCallback(
    async (cfi: string, rawNote: string) => {
      const trimmed = rawNote.trim();
      const existing: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) ?? [];
      const next = existing.map((item) => {
        if (item.cfi !== cfi) return item;
        const updated: HighlightItem = {
          ...item,
          noteUpdatedAt: Date.now(),
        };
        if (trimmed) updated.note = trimmed;
        else delete updated.note;
        return updated;
      });
      await localforage.setItem(bookHighlightsKey, next);
      applyList(next);
    },
    [applyList, bookHighlightsKey],
  );

  const notedHighlights = useMemo(
    () => highlightsList.filter((item) => Boolean(item.note?.trim())),
    [highlightsList],
  );

  const highlightSegmentsByPage = useMemo(
    () => buildSegmentsByPage(highlightsList, hiddenKey),
    [hiddenKey, highlightsList],
  );

  const getHighlight = useCallback(
    (cfi: string): HighlightItem | null =>
      highlightsByKeyRef.current.get(cfi) ?? null,
    [],
  );

  const sortHighlightsDescending = useCallback(
    (items: HighlightItem[]) => sortPdfHighlightsDescending(items),
    [],
  );

  return {
    highlightsList,
    highlightsByKeyRef,
    notedHighlights,
    highlightSegmentsByPage,
    reloadFromStorage,
    resolveMetadata,
    addHighlight,
    updateHighlightRange,
    changeHighlightColor,
    removeHighlight,
    saveHighlightNote,
    getHighlight,
    sortHighlightsDescending,
  };
}

export const pdfAnchorToCfi = (anchor: PdfPointAnchor): string =>
  formatPdfPointAnchor(anchor);

export const pdfRangeToCfi = (range: PdfRangeAnchor): string =>
  formatPdfRangeAnchor(normalizePdfRangeAnchor(range));
