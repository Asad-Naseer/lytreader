import { useEffect, useState } from "react";
import type { PdfPageSize, PdfSession } from "../../../pdf/pdfSession";
import {
  buildPdfToc,
  findPdfChapterForPage,
  type FlatOutlineEntry,
} from "../../../pdf/pdfOutline";
import type { TocItem } from "../readerUtils";
import type { PdfPageRegistry } from "./pdfPageRuntime";

interface UsePdfSessionMetadataParams {
  session: PdfSession | null;
  registry: PdfPageRegistry;
  numPagesRef: { current: number };
  outlineFlatRef: { current: FlatOutlineEntry[] };
  getCurrentPage: () => number;
  onSessionChange: (session: PdfSession | null) => void;
  onChapterUpdate: (label: string, href: string) => void;
}

export function usePdfSessionMetadata({
  session,
  registry,
  numPagesRef,
  outlineFlatRef,
  getCurrentPage,
  onSessionChange,
  onChapterUpdate,
}: UsePdfSessionMetadataParams) {
  const [sessionReadyFor, setSessionReadyFor] = useState<unknown>(null);
  const [sizesLoadedFor, setSizesLoadedFor] = useState<unknown>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageSizes, setPageSizes] = useState<Map<number, PdfPageSize>>(
    () => new Map(),
  );
  const [toc, setToc] = useState<TocItem[]>([]);

  useEffect(() => {
    if (!session) {
      setSessionReadyFor(null);
      setSizesLoadedFor(null);
      setNumPages(0);
      numPagesRef.current = 0;
      setPageSizes(new Map());
      setToc([]);
      outlineFlatRef.current = [];
      onSessionChange(null);
      registry.clear();
      return;
    }
    let cancelled = false;
    setSessionReadyFor(session);
    setSizesLoadedFor(null);
    onSessionChange(session);
    setNumPages(session.numPages);
    numPagesRef.current = session.numPages;
    setPageSizes(new Map());
    registry.clear();

    const sizesMap = new Map<number, PdfPageSize>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let dirty = false;
    const flush = (immediate = false) => {
      dirty = true;
      if (immediate) {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (!cancelled) setPageSizes(new Map(sizesMap));
        dirty = false;
        return;
      }
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (!cancelled && dirty) {
          dirty = false;
          setPageSizes(new Map(sizesMap));
        }
      }, 60);
    };

    const loadAllSizes = async () => {
      try {
        const first = await session.getPageSize(1);
        if (cancelled) return;
        sizesMap.set(1, first);
        flush(true);
      } catch {
        // Fallback layout size will be used
      }
      let cursor = 2;
      const total = session.numPages;
      const workers = Array.from({ length: 6 }, async () => {
        while (!cancelled && cursor <= total) {
          const page = cursor++;
          try {
            const size = await session.getPageSize(page);
            if (cancelled) return;
            sizesMap.set(page, size);
            if (sizesMap.size % 12 === 0 || page === total) {
              flush();
            }
          } catch {
            // Ignore individual page size failures
          }
        }
      });
      await Promise.all(workers);
      if (!cancelled) {
        flush(true);
        setSizesLoadedFor(session);
      }
    };
    void loadAllSizes();

    void session.getOutline().then((entries) => {
      if (cancelled) return;
      const { toc: nextToc, flat } = buildPdfToc(entries);
      outlineFlatRef.current = flat;
      setToc(nextToc);
      const page = Math.max(1, getCurrentPage());
      const chapter =
        flat.length > 0 ? findPdfChapterForPage(flat, page) : null;
      onChapterUpdate(
        chapter?.href ? chapter.label : `Page ${page}`,
        chapter?.href ?? "",
      );
    });

    return () => {
      cancelled = true;
      if (flushTimer) clearTimeout(flushTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, registry]);

  return {
    sessionReadyFor,
    sizesLoadedFor,
    numPages,
    pageSizes,
    toc,
  };
}
