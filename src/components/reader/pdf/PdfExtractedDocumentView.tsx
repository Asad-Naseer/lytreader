import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { ReadingMode } from "../readerUtils";
import { normalizeSelectionRects } from "../selectionGeometry";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
} from "../../../utils/highlightColors";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import type { PdfPageHighlightSegment } from "./PdfPageView";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import {
  findAnchorOffsetAtPointInPage,
  findPageRuntimeForNode,
  getPdfOffsetFromDomPoint,
  getPdfPageRectForOffsets,
  getPdfRangeClientRect,
} from "./pdfPageRuntime";
import { getPdfAnchorPercentage } from "./pdfSelectionUtils";
import type { PdfTtsHighlight } from "./usePdfReadAloud";
import PdfExtractedPage from "./PdfExtractedPage";

type TextCheckStatus = "checking" | "hasText" | "empty";

interface PdfExtractedDocumentViewProps {
  session: PdfSession;
  numPages: number;
  registry: PdfPageRegistry;
  viewerRef: RefObject<HTMLDivElement | null>;
  apiRef: { current: PdfDocumentHandle | null };
  highlightSegmentsByPage: Map<number, PdfPageHighlightSegment[]>;
  ttsHighlight: PdfTtsHighlight | null;
  textSizePercent: number;
  readingMode: ReadingMode;
  onPositionChange: (anchor: PdfPointAnchor, percentage: number) => void;
  onOpenImage?: (url: string) => void;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const PAGED_PAD_TOP = 20;
const PAGED_PAD_BOTTOM = 48;
const PAGED_MAX_PAD_X = 48;
const PAGED_MIN_PAD_X = 18;

const getPagedPadX = (pageWidth: number): number =>
  clamp(pageWidth * 0.05, PAGED_MIN_PAD_X, PAGED_MAX_PAD_X);

interface OverlayRectOptions {
  highlightKey?: string;
  borderBottom?: string;
}

const appendOverlayRects = (
  fragment: DocumentFragment,
  trackRect: DOMRect,
  className: string,
  rawRects: DOMRect[],
  color: string,
  options?: OverlayRectOptions,
) => {
  if (rawRects.length === 0) return;
  const relRects = rawRects
    .map((rect) => ({
      left: rect.left - trackRect.left,
      top: rect.top - trackRect.top,
      width: rect.width,
      height: rect.height,
    }))
    .filter((rect) => rect.width > 0.5 && rect.height > 0.5);
  if (relRects.length === 0) return;
  const merged = normalizeSelectionRects(relRects);
  for (const rect of merged) {
    const div = document.createElement("div");
    div.className = className;
    if (options?.highlightKey) {
      div.dataset.highlightKey = options.highlightKey;
    }
    div.style.left = `${rect.left}px`;
    div.style.top = `${rect.top}px`;
    div.style.width = `${rect.width}px`;
    div.style.height = `${rect.height}px`;
    div.style.backgroundColor = color;
    if (options?.borderBottom) {
      div.style.borderBottom = options.borderBottom;
    }
    fragment.appendChild(div);
  }
};

const findOffsetAtPoint = (
  registry: PdfPageRegistry,
  x: number,
  y: number,
): { page: number; offset: number } | null => {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretRangeFromPoint !== "function") return null;
  const range = doc.caretRangeFromPoint(x, y);
  if (
    !range ||
    range.startContainer.nodeType !== Node.TEXT_NODE
  ) {
    return null;
  }
  const runtime = findPageRuntimeForNode(registry, range.startContainer);
  if (!runtime) return null;
  const offset = getPdfOffsetFromDomPoint(
    runtime,
    range.startContainer,
    range.startOffset,
  );
  if (offset === null) return null;
  return { page: runtime.pageNumber, offset };
};

function PdfExtractedDocumentView({
  session,
  numPages,
  registry,
  viewerRef,
  apiRef,
  highlightSegmentsByPage,
  ttsHighlight,
  textSizePercent,
  readingMode,
  onPositionChange,
  onOpenImage,
}: PdfExtractedDocumentViewProps) {
  const scrollElRef = viewerRef;
  const trackRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [textStatus, setTextStatus] = useState<TextCheckStatus>("checking");
  const textStatusRef = useRef<TextCheckStatus>("checking");
  const [box, setBox] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [pageCount, setPageCount] = useState(1);
  const pageCountRef = useRef(1);
  const sessionRef = useRef(session);
  const numPagesRef = useRef(numPages);
  const onPositionChangeRef = useRef(onPositionChange);
  const readingModeRef = useRef(readingMode);
  const registryRef = useRef(registry);
  const currentAnchorRef = useRef<PdfPointAnchor>({ page: 1, offset: 0 });
  const pinnedPagedAnchorRef = useRef<PdfPointAnchor | null>(null);
  const lastReportedKeyRef = useRef("");
  const scrollRafRef = useRef<number | null>(null);
  const layoutVersion = `${textSizePercent}:${textStatus}:${readingMode}`;

  useLayoutEffect(() => {
    sessionRef.current = session;
    numPagesRef.current = numPages;
    onPositionChangeRef.current = onPositionChange;
    readingModeRef.current = readingMode;
    registryRef.current = registry;
  }, [numPages, onPositionChange, readingMode, registry, session]);

  // Detect whether PDF has any extractable text at all (scanned PDFs)
  useEffect(() => {
    let cancelled = false;
    textStatusRef.current = "checking";
    void (async () => {
      const total = Math.max(0, numPages);
      if (total === 0) {
        if (!cancelled) {
          textStatusRef.current = "empty";
          setTextStatus("empty");
        }
        return;
      }
      for (let page = 1; page <= total; page++) {
        try {
          const model = await session.getPageText(page);
          if (cancelled) return;
          if (model.flatText.trim()) {
            textStatusRef.current = "hasText";
            setTextStatus("hasText");
            return;
          }
        } catch {
          // Ignore page text extraction errors and keep checking
        }
        if (cancelled) return;
      }
      if (!cancelled) {
        textStatusRef.current = "empty";
        setTextStatus("empty");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [numPages, session]);

  // Measure the viewer for paged column layout.
  useLayoutEffect(() => {
    const viewer = scrollElRef.current;
    if (!viewer) return;
    const measure = () => {
      const next = {
        width: Math.max(0, viewer.clientWidth),
        height: Math.max(0, viewer.clientHeight),
      };
      setBox((prev) =>
        prev.width === next.width && prev.height === next.height
          ? prev
          : next,
      );
    };
    measure();
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    ro?.observe(viewer);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [scrollElRef]);

  const emitPosition = useCallback((anchor: PdfPointAnchor) => {
    const key = `${anchor.page}:${anchor.offset}`;
    if (key === lastReportedKeyRef.current) return;
    lastReportedKeyRef.current = key;
    currentAnchorRef.current = anchor;
    const percentage = getPdfAnchorPercentage(
      anchor,
      numPagesRef.current,
      sessionRef.current,
    );
    onPositionChangeRef.current(anchor, percentage);
  }, []);

  const computePagedAnchorForColumn = useCallback(
    (columnIndex: number): PdfPointAnchor => {
      const viewer = scrollElRef.current;
      if (!viewer) return currentAnchorRef.current;
      const viewerRect = viewer.getBoundingClientRect();
      const pageWidth = Math.max(1, viewer.clientWidth);
      const padX = getPagedPadX(pageWidth);
      const columnLeft = viewerRect.left - viewer.scrollLeft + columnIndex * pageWidth + padX;
      const maxY = viewerRect.top + viewer.clientHeight - PAGED_PAD_BOTTOM - 8;
      const xs = [
        columnLeft + 8,
        columnLeft + Math.min(80, Math.max(12, (pageWidth - padX * 2) * 0.25)),
        columnLeft + Math.min(180, Math.max(24, (pageWidth - padX * 2) * 0.55)),
      ];
      for (
        let y = viewerRect.top + PAGED_PAD_TOP + 4;
        y <= maxY;
        y += 14
      ) {
        for (const x of xs) {
          const hit = findOffsetAtPoint(registryRef.current, x, y);
          if (hit) return hit;
        }
      }
      // Image-only column: map to the page owning the topmost image.
      const images = Array.from(
        viewer.querySelectorAll<HTMLElement>(
          "[data-pdf-page-number] [data-pdf-extracted-image]",
        ),
      );
      let best: { page: number; top: number } | null = null;
      for (const el of images) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const relLeft = rect.left - viewerRect.left + viewer.scrollLeft;
        const columnStart = columnIndex * pageWidth;
        if (relLeft + rect.width < columnStart || relLeft > columnStart + pageWidth) {
          continue;
        }
        const pageEl = el.closest<HTMLElement>("[data-pdf-page-number]");
        const pageNumber = Number(pageEl?.dataset.pdfPageNumber);
        if (!Number.isFinite(pageNumber)) continue;
        if (!best || rect.top < best.top) {
          best = { page: pageNumber, top: rect.top };
        }
      }
      if (best) return { page: best.page, offset: 0 };
      return currentAnchorRef.current;
    },
    [scrollElRef],
  );

  const computeTopAnchor = useCallback((): PdfPointAnchor => {
    const viewer = scrollElRef.current;
    if (!viewer) return currentAnchorRef.current;
    if (readingModeRef.current === "paginated") {
      const pageWidth = Math.max(1, viewer.clientWidth);
      const column = clamp(
        Math.round(viewer.scrollLeft / pageWidth),
        0,
        Math.max(0, pageCountRef.current - 1),
      );
      return computePagedAnchorForColumn(column);
    }
    const pages = Array.from(
      viewer.querySelectorAll<HTMLElement>("[data-pdf-text-page]"),
    );
    if (pages.length === 0) return { page: 1, offset: 0 };
    const viewerRect = viewer.getBoundingClientRect();
    // Probe inside the first line placed ~16px below the top by
    // goToAnchorInternal so repeated text-size changes stay anchored.
    const probeY = viewerRect.top + 24;
    let target = pages[pages.length - 1];
    for (const pageEl of pages) {
      const rect = pageEl.getBoundingClientRect();
      if (rect.bottom > probeY) {
        target = pageEl;
        break;
      }
    }
    const pageNumber = clamp(
      Number(target.dataset.pdfPageNumber) || 1,
      1,
      Math.max(1, numPagesRef.current),
    );
    const runtime = registryRef.current.get(pageNumber);
    let offset = 0;
    if (runtime && runtime.textModel.chars > 0) {
      const pageRect = runtime.pageEl.getBoundingClientRect();
      const probeX =
        pageRect.left + Math.min(26, Math.max(4, pageRect.width / 3));
      const clampedProbeY = clamp(
        probeY,
        pageRect.top + 1,
        Math.max(pageRect.top + 1, pageRect.bottom - 1),
      );
      const found = findAnchorOffsetAtPointInPage(
        runtime,
        probeX,
        clampedProbeY,
      );
      if (found !== null) {
        offset = clamp(found, 0, runtime.textModel.chars);
      }
    }
    return { page: pageNumber, offset };
  }, [computePagedAnchorForColumn, scrollElRef]);

  const waitForTargetPage = useCallback(
    async (
      pageNumber: number,
      timeoutMs = 4000,
    ): Promise<HTMLElement | null> => {
      const viewer = scrollElRef.current;
      if (!viewer) return null;
      const deadline = performance.now() + timeoutMs;
      while (true) {
        const el = viewer.querySelector<HTMLElement>(
          `[data-pdf-page-number="${pageNumber}"]`,
        );
        if (el) return el;
        if (textStatusRef.current !== "hasText") {
          if (textStatusRef.current === "empty") return null;
        }
        if (performance.now() >= deadline) return null;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      }
    },
    [scrollElRef],
  );

  const waitForRuntime = useCallback(
    async (pageNumber: number, timeoutMs = 1400) => {
      const registryNow = registryRef.current;
      const existing = registryNow.get(pageNumber);
      if (existing) return existing;
      return new Promise<ReturnType<PdfPageRegistry["get"]>>((resolve) => {
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (unsubscribe) unsubscribe();
          clearTimeout(timer);
          resolve(registryRef.current.get(pageNumber));
        };
        unsubscribe = registryNow.subscribe(() => {
          if (registryRef.current.get(pageNumber)) finish();
        });
        const timer = setTimeout(finish, timeoutMs);
      });
    },
    [],
  );

  // Measure the number of extracted paged columns after layout/content changes.
  const measurePagedColumns = useCallback(() => {
    if (readingModeRef.current !== "paginated") return;
    const viewer = scrollElRef.current;
    const stage = stageRef.current;
    if (!viewer || !stage) return;
    const pageWidth = viewer.clientWidth;
    if (pageWidth <= 0) return;
    const padX = getPagedPadX(pageWidth);
    const rawWidth = stage.scrollWidth;
    if (rawWidth <= 0) return;
    const count = Math.max(
      1,
      Math.round((rawWidth + padX * 2) / pageWidth),
    );
    if (count !== pageCountRef.current) {
      pageCountRef.current = count;
      setPageCount(count);
    }
  }, [scrollElRef]);

  // Scroll listener for top anchor reporting
  useEffect(() => {
    const viewer = scrollElRef.current;
    if (!viewer || textStatus !== "hasText") return;
    const schedule = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (readingModeRef.current === "paginated") {
          return;
        }
        const anchor = computeTopAnchor();
        emitPosition(anchor);
      });
    };
    viewer.addEventListener("scroll", schedule, { passive: true });
    const unsubscribe = registry.subscribe(schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      viewer.removeEventListener("scroll", schedule);
      unsubscribe();
      window.removeEventListener("resize", schedule);
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [computeTopAnchor, emitPosition, registry, scrollElRef, textStatus]);

  const locatePagedColumnForAnchor = useCallback(
    async (
      pageNumber: number,
      offset: number,
      knownPageEl?: HTMLElement | null,
    ): Promise<number | null> => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      if (!viewer || !track) return null;
      const pageWidth = Math.max(1, viewer.clientWidth);
      if (pageWidth <= 0) return null;
      measurePagedColumns();
      const padX = getPagedPadX(pageWidth);
      let rect: DOMRect | null = null;
      if (offset > 0) {
        const runtime = await waitForRuntime(pageNumber, 1200);
        if (runtime && runtime.textModel.chars > 0) {
          const clampedOffset = clamp(
            offset,
            0,
            Math.max(0, runtime.textModel.chars - 1),
          );
          rect = getPdfRangeClientRect(
            runtime,
            clampedOffset,
            Math.min(runtime.textModel.chars, clampedOffset + 1),
          );
        }
      }
      if (!rect) {
        const runtime = await waitForRuntime(pageNumber, 1200);
        if (runtime && runtime.textModel.chars > 0) {
          rect = getPdfRangeClientRect(runtime, 0, 1);
        }
      }
      if (!rect) {
        const pageEl =
          knownPageEl ??
          viewer.querySelector<HTMLElement>(
            `[data-pdf-page-number="${pageNumber}"]`,
          );
        const img = pageEl?.querySelector<HTMLElement>(
          "[data-pdf-extracted-image]",
        );
        rect = img?.getBoundingClientRect() ?? null;
      }
      if (!rect) return null;
      const trackRect = track.getBoundingClientRect();
      const column = clamp(
        Math.floor((rect.left - trackRect.left - padX) / pageWidth),
        0,
        Math.max(0, pageCountRef.current - 1),
      );
      return column;
    },
    [measurePagedColumns, scrollElRef, waitForRuntime],
  );

  const reapplyPinnedPagedAnchor = useCallback(() => {
    const anchor = pinnedPagedAnchorRef.current;
    const viewer = scrollElRef.current;
    if (!anchor || !viewer || readingModeRef.current !== "paginated") return;
    void (async () => {
      const column = await locatePagedColumnForAnchor(
        anchor.page,
        anchor.offset,
      );
      if (
        pinnedPagedAnchorRef.current !== anchor ||
        readingModeRef.current !== "paginated"
      ) {
        return;
      }
      const currentViewer = scrollElRef.current;
      if (!currentViewer || column === null) return;
      const pageWidth = Math.max(1, currentViewer.clientWidth);
      const nextLeft = column * pageWidth;
      if (Math.abs(currentViewer.scrollLeft - nextLeft) > 1) {
        currentViewer.scrollLeft = nextLeft;
      }
    })();
  }, [locatePagedColumnForAnchor, scrollElRef]);

  const goToAnchorInternal = useCallback(
    async (rawAnchor: PdfPointAnchor): Promise<void> => {
      const viewer = scrollElRef.current;
      if (!viewer) return;
      const total = Math.max(1, numPagesRef.current);
      const pageNumber = clamp(Math.round(rawAnchor.page), 1, total);
      const anchor: PdfPointAnchor = {
        page: pageNumber,
        offset: Math.max(0, Math.floor(rawAnchor.offset)),
      };
      const targetPage = await waitForTargetPage(pageNumber);
      if (!targetPage) {
        currentAnchorRef.current = anchor;
        emitPosition(anchor);
        return;
      }
      if (readingModeRef.current === "paginated") {
        const column = await locatePagedColumnForAnchor(
          pageNumber,
          anchor.offset,
          targetPage,
        );
        pinnedPagedAnchorRef.current = anchor;
        if (column !== null) {
          const pageWidth = Math.max(1, viewer.clientWidth);
          viewer.scrollLeft = column * pageWidth;
          viewer.scrollTop = 0;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        }
        currentAnchorRef.current = anchor;
        lastReportedKeyRef.current = "";
        emitPosition(anchor);
        return;
      }
      const viewerRect = viewer.getBoundingClientRect();
      const pageRect = targetPage.getBoundingClientRect();
      const pageTopInScroll =
        viewer.scrollTop + (pageRect.top - viewerRect.top) - 8;
      viewer.scrollTop = Math.max(0, pageTopInScroll);
      if (anchor.offset > 0) {
        const runtime = await waitForRuntime(pageNumber, 1200);
        if (runtime && runtime.textModel.chars > 0) {
          const clampedOffset = clamp(
            anchor.offset,
            0,
            Math.max(0, runtime.textModel.chars - 1),
          );
          const rect = getPdfRangeClientRect(
            runtime,
            clampedOffset,
            Math.min(runtime.textModel.chars, clampedOffset + 1),
          );
          if (rect) {
            const currentViewerRect = viewer.getBoundingClientRect();
            const delta = rect.top - currentViewerRect.top - 16;
            viewer.scrollTop = Math.max(
              0,
              Math.min(
                viewer.scrollHeight - viewer.clientHeight,
                viewer.scrollTop + delta,
              ),
            );
          }
        }
      }
      currentAnchorRef.current = anchor;
      lastReportedKeyRef.current = "";
      emitPosition(anchor);
    },
    [
      emitPosition,
      locatePagedColumnForAnchor,
      scrollElRef,
      waitForRuntime,
      waitForTargetPage,
    ],
  );

  const handle: PdfDocumentHandle = useMemo(
    () => ({
      goToPage: async (pageNumber, opts) => {
        await goToAnchorInternal({
          page: pageNumber,
          offset: opts?.offset ?? 0,
        });
      },
      goToAnchor: async (anchor) => {
        await goToAnchorInternal(anchor);
      },
      turnPage: async (dir) => {
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        if (readingModeRef.current === "paginated") {
          measurePagedColumns();
          const pageWidth = Math.max(1, viewer.clientWidth);
          const count = Math.max(1, pageCountRef.current);
          const current = clamp(
            Math.round(viewer.scrollLeft / pageWidth),
            0,
            count - 1,
          );
          const target = clamp(current + (dir === "next" ? 1 : -1), 0, count - 1);
          if (target === current) return false;
          pinnedPagedAnchorRef.current = null;
          viewer.scrollLeft = target * pageWidth;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          const anchor = computePagedAnchorForColumn(target);
          currentAnchorRef.current = anchor;
          lastReportedKeyRef.current = "";
          emitPosition(anchor);
          return true;
        }
        const total = Math.max(1, numPagesRef.current);
        const current = computeTopAnchor().page;
        const target = clamp(current + (dir === "next" ? 1 : -1), 1, total);
        if (target === current) return false;
        await goToAnchorInternal({ page: target, offset: 0 });
        return true;
      },
      canTurnPage: (dir) => {
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        if (readingModeRef.current === "paginated") {
          measurePagedColumns();
          const pageWidth = Math.max(1, viewer.clientWidth);
          const count = Math.max(1, pageCountRef.current);
          const current = clamp(
            Math.round(viewer.scrollLeft / pageWidth),
            0,
            count - 1,
          );
          const target = current + (dir === "next" ? 1 : -1);
          return target >= 0 && target < count;
        }
        const total = Math.max(1, numPagesRef.current);
        const current = computeTopAnchor().page;
        const target = current + (dir === "next" ? 1 : -1);
        return target >= 1 && target <= total;
      },
      getCurrentPage: () =>
        readingModeRef.current === "paginated"
          ? currentAnchorRef.current.page
          : computeTopAnchor().page,
      getCurrentAnchor: () =>
        readingModeRef.current === "paginated"
          ? currentAnchorRef.current
          : computeTopAnchor(),
      scrollByFraction: (fraction, smooth = true) => {
        const viewer = scrollElRef.current;
        if (!viewer || readingModeRef.current === "paginated") return;
        viewer.scrollBy({
          top: Math.round(viewer.clientHeight * fraction),
          behavior: smooth ? "smooth" : "auto",
        });
      },
      getPercentageForAnchor: (anchor) =>
        getPdfAnchorPercentage(anchor, numPagesRef.current, sessionRef.current),
      isAtStart: () => {
        const viewer = scrollElRef.current;
        if (!viewer) return true;
        if (readingModeRef.current === "paginated") {
          const pageWidth = Math.max(1, viewer.clientWidth);
          return Math.round(viewer.scrollLeft / pageWidth) <= 0;
        }
        return viewer.scrollTop <= 2;
      },
      isAtEnd: () => {
        const viewer = scrollElRef.current;
        if (!viewer) return true;
        if (readingModeRef.current === "paginated") {
          measurePagedColumns();
          const pageWidth = Math.max(1, viewer.clientWidth);
          return (
            Math.round(viewer.scrollLeft / pageWidth) >=
            pageCountRef.current - 1
          );
        }
        return viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 4;
      },
    }),
    [
      computePagedAnchorForColumn,
      computeTopAnchor,
      emitPosition,
      goToAnchorInternal,
      measurePagedColumns,
      scrollElRef,
    ],
  );

  useEffect(() => {
    apiRef.current = handle;
    return () => {
      if (apiRef.current === handle) apiRef.current = null;
    };
  }, [apiRef, handle]);

  useEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    const timer = setTimeout(() => {
      const anchor = computeTopAnchor();
      emitPosition(anchor);
    }, 0);
    return () => clearTimeout(timer);
  }, [computeTopAnchor, emitPosition, layoutVersion, scrollElRef, textStatus]);

  // Measure paged columns after layout changes.
  useLayoutEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    if (readingMode === "paginated") {
      if (box.width <= 0 || box.height <= 0) return;
      measurePagedColumns();
      if (pinnedPagedAnchorRef.current) {
        reapplyPinnedPagedAnchor();
      }
      // Clamp scroll to valid column after reflow.
      const pageWidth = Math.max(1, viewer.clientWidth);
      const count = Math.max(1, pageCountRef.current);
      const column = clamp(
        Math.round(viewer.scrollLeft / pageWidth),
        0,
        count - 1,
      );
      const targetLeft = column * pageWidth;
      if (Math.abs(viewer.scrollLeft - targetLeft) > 1) {
        viewer.scrollLeft = targetLeft;
      }
    } else {
      pinnedPagedAnchorRef.current = null;
      viewer.scrollLeft = 0;
    }
  }, [
    box.height,
    box.width,
    layoutVersion,
    measurePagedColumns,
    reapplyPinnedPagedAnchor,
    readingMode,
    scrollElRef,
    textStatus,
  ]);

  const paintOverlays = useCallback(() => {
    const layer = overlayRef.current;
    const track = trackRef.current;
    if (!layer || !track) return;
    const trackRect = track.getBoundingClientRect();
    const fragment = document.createDocumentFragment();
    for (const [pageNumber, segments] of highlightSegmentsByPage) {
      const runtime = registry.get(pageNumber);
      if (!runtime || segments.length === 0) continue;
      for (const segment of segments) {
        if (segment.end <= segment.start) continue;
        const rawRects = getPdfPageRectForOffsets(
          runtime,
          segment.start,
          segment.end,
        );
        if (rawRects.length === 0) continue;
        const color =
          HIGHLIGHT_COLOR_CONFIG[normalizeHighlightColor(segment.color)].fill;
        appendOverlayRects(
          fragment,
          trackRect,
          "neo-pdf-highlight-rect neo-pdf-extracted-highlight-rect",
          rawRects,
          color,
          { highlightKey: segment.key },
        );
      }
    }
    if (ttsHighlight && ttsHighlight.end > ttsHighlight.start) {
      const runtime = registry.get(ttsHighlight.page);
      if (runtime) {
        const rawRects = getPdfPageRectForOffsets(
          runtime,
          ttsHighlight.start,
          ttsHighlight.end,
        );
        const ttsBorder = `1.5px solid ${String(ttsHighlight.border)}`;
        appendOverlayRects(
          fragment,
          trackRect,
          "neo-pdf-tts-rect",
          rawRects,
          String(ttsHighlight.background),
          { borderBottom: ttsBorder },
        );
      }
    }
    layer.replaceChildren(fragment);
  }, [highlightSegmentsByPage, registry, ttsHighlight]);
  // Re-measure columns and repaint overlays when runtimes/images/resize change.
  useEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    let raf: number | null = null;
    const schedule = () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        measurePagedColumns();
        if (
          readingModeRef.current === "paginated" &&
          pinnedPagedAnchorRef.current
        ) {
          reapplyPinnedPagedAnchor();
        }
        paintOverlays();
      });
    };
    const unsubscribe = registry.subscribe(schedule);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null;
    if (trackRef.current) ro?.observe(trackRef.current);
    if (stageRef.current) ro?.observe(stageRef.current);
    viewer.addEventListener("load", schedule, true);
    return () => {
      unsubscribe();
      ro?.disconnect();
      viewer.removeEventListener("load", schedule, true);
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [
    measurePagedColumns,
    paintOverlays,
    reapplyPinnedPagedAnchor,
    registry,
    scrollElRef,
    textStatus,
  ]);

  // Paint highlights/TTS synchronously before paint after layout/highlight changes.
  useLayoutEffect(() => {
    paintOverlays();
  }, [paintOverlays, readingMode, textSizePercent, pageCount, layoutVersion, box.height, box.width]);

  const padX = getPagedPadX(Math.max(1, box.width));
  const contentWidth = Math.max(1, box.width - padX * 2);
  const contentHeight = Math.max(
    1,
    box.height - PAGED_PAD_TOP - PAGED_PAD_BOTTOM,
  );
  const isPaged = readingMode === "paginated";
  const pages = useMemo(
    () =>
      Array.from({ length: Math.max(0, numPages) }, (_, index) => (
        <PdfExtractedPage
          key={index + 1}
          session={session}
          pageNumber={index + 1}
          registry={registry}
          onOpenImage={onOpenImage}
        />
      )),
    [numPages, onOpenImage, registry, session],
  );

  const stageStyle = isPaged
    ? {
        fontSize: `${(16 * textSizePercent) / 100}px`,
        width: `${contentWidth}px`,
        height: `${contentHeight}px`,
        marginLeft: `${padX}px`,
        columnWidth: `${contentWidth}px`,
        columnGap: `${padX * 2}px`,
        columnFill: "auto" as const,
        ["--neo-pdf-page-content-height" as string]: `${contentHeight}px`,
      }
    : { fontSize: `${(16 * textSizePercent) / 100}px` };

  return (
    <div
      ref={scrollElRef}
      className={`neo-pdf-viewer neo-pdf-text-view${
        isPaged ? " neo-pdf-text-view--paginated" : ""
      }`}
      data-pdf-text-scroll="true"
    >
      {textStatus === "checking" ? (
        <div className="neo-pdf-text-empty-notice" role="status">
          Checking for extractable text…
        </div>
      ) : textStatus === "empty" ? (
        <div className="neo-pdf-text-empty-notice" role="status">
          No readable text found in this PDF.
        </div>
      ) : (
        <div
          ref={trackRef}
          className={`neo-pdf-text-track${
            isPaged ? " neo-pdf-text-track--paginated" : ""
          }`}
          style={
            isPaged
              ? {
                  width: `${Math.max(1, pageCount) * Math.max(1, box.width)}px`,
                  height: `${Math.max(1, box.height)}px`,
                  paddingTop: `${PAGED_PAD_TOP}px`,
                  boxSizing: "border-box" as const,
                }
              : undefined
          }
        >
          <div
            ref={stageRef}
            className={`neo-pdf-text-stage${
              isPaged ? " neo-pdf-text-stage--paginated" : ""
            }`}
            style={stageStyle}
          >
            {pages}
          </div>
          <div
            ref={overlayRef}
            className="neo-pdf-text-overlay-layer"
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );
}

export default memo(PdfExtractedDocumentView);
