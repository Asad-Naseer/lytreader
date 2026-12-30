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
import type { PdfPointAnchor, PdfRangeAnchor } from "../../../pdf/pdfText";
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
import { PAGINATED_MAX_WIDTH_CSS } from "../readerLayoutPolicy";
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
  isDoublePage: boolean;
  selectionRange?: PdfRangeAnchor | null;
  onPositionChange: (anchor: PdfPointAnchor, percentage: number) => void;
  onOpenImage?: (url: string) => void;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const PAGED_PAD_TOP = 20;
const PAGED_PAD_BOTTOM = 48;
const PAGED_MAX_PAD_X = 48;
const PAGED_MIN_PAD_X = 18;
const EXTRACTED_PAGE_HEIGHT_ESTIMATE = 720;
const PAGED_WINDOW_BEHIND = 2;
const PAGED_WINDOW_AHEAD = 5;
const PAGED_WINDOW_SIZE = PAGED_WINDOW_BEHIND + PAGED_WINDOW_AHEAD + 1;
const PAGED_EXTEND_BATCH = 4;
const PAGED_TRIM_WINDOW_SIZE = PAGED_WINDOW_SIZE + PAGED_EXTEND_BATCH * 2;

const getPagedPadX = (pageWidth: number): number =>
  clamp(pageWidth * 0.05, PAGED_MIN_PAD_X, PAGED_MAX_PAD_X);

const getPagedColumnGeometry = (pageWidth: number, cols: number) => {
  const padX = getPagedPadX(pageWidth);
  const contentWidth = Math.max(1, pageWidth - padX * 2);
  const gap = padX * 2;
  const columnWidth =
    cols === 2 ? Math.max(1, (contentWidth - gap) / 2) : contentWidth;
  return {
    padX,
    contentWidth,
    gap,
    columnWidth,
    advance: columnWidth + gap,
  };
};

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
  isDoublePage,
  selectionRange = null,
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
  const [pagedPage, setPagedPage] = useState(1);
  const pagedPageRef = useRef(1);
  const [pagedRange, setPagedRange] = useState<{ start: number; end: number }>({
    start: 1,
    end: 1,
  });
  const pagedRangeRef = useRef<{ start: number; end: number }>({
    start: 1,
    end: 1,
  });
  const [scrollRange, setScrollRange] = useState<{ start: number; end: number }>(
    { start: 1, end: 4 },
  );
  const scrollRangeRef = useRef<{ start: number; end: number }>({
    start: 1,
    end: 4,
  });
  const pageHeightsRef = useRef<Map<number, number>>(new Map());
  const [heightVersion, setHeightVersion] = useState(0);
  const heightConfigRef = useRef("");
  const heightSessionRef = useRef(session);
  const jumpInProgressRef = useRef<number | null>(null);
  const pendingScrolledEmitRef = useRef(false);
  const sessionRef = useRef(session);
  const numPagesRef = useRef(numPages);
  const onPositionChangeRef = useRef(onPositionChange);
  const readingModeRef = useRef(readingMode);
  const registryRef = useRef(registry);
  const currentAnchorRef = useRef<PdfPointAnchor>({ page: 1, offset: 0 });
  const pinnedPagedAnchorRef = useRef<PdfPointAnchor | null>(null);
  const pinnedReapplyIdRef = useRef(0);
  const lastReportedKeyRef = useRef("");
  const scrollRafRef = useRef<number | null>(null);
  const isDoublePageRef = useRef(isDoublePage);
  isDoublePageRef.current = isDoublePage;
  const getColsPerSpread = () =>
    readingModeRef.current === "paginated" && isDoublePageRef.current ? 2 : 1;
  const layoutVersion = `${textSizePercent}:${textStatus}:${readingMode}${isDoublePage ? ":double" : ""}`;

  useLayoutEffect(() => {
    sessionRef.current = session;
    numPagesRef.current = numPages;
    onPositionChangeRef.current = onPositionChange;
    readingModeRef.current = readingMode;
    registryRef.current = registry;
  }, [numPages, onPositionChange, readingMode, registry, session]);

  // Reset page layout state for a new PDF or when extracted layout changes.
  useLayoutEffect(() => {
    const total = Math.max(1, numPages);
    pendingScrolledEmitRef.current = false;
    pageHeightsRef.current.clear();
    pagedPageRef.current = 1;
    setPagedPage(1);
    const initialPagedRange = {
      start: 1,
      end: Math.min(total, PAGED_WINDOW_SIZE),
    };
    pagedRangeRef.current = initialPagedRange;
    setPagedRange(initialPagedRange);
    const initialEnd = Math.min(total, 4);
    const initialRange = { start: 1, end: Math.max(1, initialEnd) };
    scrollRangeRef.current = initialRange;
    setScrollRange(initialRange);
    pageCountRef.current = 1;
    setPageCount(1);
    pinnedPagedAnchorRef.current = null;
    setHeightVersion((version) => version + 1);
  }, [numPages, session]);

  useLayoutEffect(() => {
    const configKey = `${textSizePercent}:${Math.round(box.width)}`;
    if (
      heightSessionRef.current === session &&
      heightConfigRef.current === configKey
    ) {
      return;
    }
    heightSessionRef.current = session;
    heightConfigRef.current = configKey;
    pageHeightsRef.current.clear();
    setHeightVersion((version) => version + 1);
  }, [box.width, session, textSizePercent]);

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
    (startColumn: number): PdfPointAnchor => {
      const viewer = scrollElRef.current;
      if (!viewer) return currentAnchorRef.current;
      const viewerRect = viewer.getBoundingClientRect();
      const pageWidth = Math.max(1, viewer.clientWidth);
      const cols = getColsPerSpread();
      const { padX, columnWidth, advance } = getPagedColumnGeometry(
        pageWidth,
        cols,
      );
      const totalColumns = Math.max(1, pageCountRef.current);
      const start = clamp(startColumn, 0, Math.max(0, totalColumns - 1));
      const lastCol = Math.min(totalColumns, start + cols);
      const maxY = viewerRect.top + viewer.clientHeight - PAGED_PAD_BOTTOM - 8;
      for (let column = start; column < lastCol; column++) {
        const columnLeft =
          viewerRect.left - viewer.scrollLeft + padX + column * advance;
        const xs = [
          columnLeft + 8,
          columnLeft + Math.min(80, Math.max(12, columnWidth * 0.25)),
          columnLeft + Math.min(180, Math.max(24, columnWidth * 0.55)),
        ];
        for (let y = viewerRect.top + PAGED_PAD_TOP + 4; y <= maxY; y += 14) {
          for (const x of xs) {
            const hit = findOffsetAtPoint(registryRef.current, x, y);
            if (hit) return hit;
          }
        }
      }
      // Image-only view: map to the page owning the topmost visible image.
      const images = Array.from(
        viewer.querySelectorAll<HTMLElement>(
          "[data-pdf-page-number] [data-pdf-extracted-image]",
        ),
      );
      const viewLeftContent = start * advance;
      const viewRightContent = viewLeftContent + pageWidth;
      let best: { page: number; top: number } | null = null;
      for (const el of images) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const relLeft = rect.left - viewerRect.left + viewer.scrollLeft;
        if (
          relLeft + rect.width < viewLeftContent ||
          relLeft > viewRightContent
        ) {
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
      const fallbackPage = clamp(
        pagedPageRef.current || currentAnchorRef.current.page,
        1,
        Math.max(1, numPagesRef.current),
      );
      return { page: fallbackPage, offset: 0 };
    },
    [scrollElRef],
  );

  const computeTopAnchor = useCallback((): PdfPointAnchor => {
    const viewer = scrollElRef.current;
    if (!viewer) return currentAnchorRef.current;
    if (readingModeRef.current === "paginated") {
      const pageWidth = Math.max(1, viewer.clientWidth);
      const count = Math.max(1, pageCountRef.current);
      const cols = getColsPerSpread();
      const { advance } = getPagedColumnGeometry(pageWidth, cols);
      const column = clamp(
        Math.round(viewer.scrollLeft / advance),
        0,
        Math.max(0, count - 1),
      );
      return computePagedAnchorForColumn(column);
    }
    const totalPages = Math.max(1, numPagesRef.current);
    const estimateAnchorAtScrollTop = (): PdfPointAnchor => {
      const heights = pageHeightsRef.current;
      const scrollTop = Math.max(0, viewer.scrollTop);
      let y = 0;
      for (let page = 1; page <= totalPages; page++) {
        const height =
          heights.get(page) ?? EXTRACTED_PAGE_HEIGHT_ESTIMATE;
        if (scrollTop < y + height) return { page, offset: 0 };
        y += height;
      }
      return { page: totalPages, offset: 0 };
    };
    const pages = Array.from(
      viewer.querySelectorAll<HTMLElement>("[data-pdf-text-page]"),
    );
    if (pages.length === 0) {
      return estimateAnchorAtScrollTop();
    }
    const viewerRect = viewer.getBoundingClientRect();
    // Probe inside the first line placed ~16px below the top by
    // goToAnchorInternal so repeated text-size changes stay anchored.
    const probeY = viewerRect.top + 24;
    const firstRect = pages[0].getBoundingClientRect();
    const lastRect = pages[pages.length - 1].getBoundingClientRect();
    if (probeY < firstRect.top || probeY > lastRect.bottom) {
      return estimateAnchorAtScrollTop();
    }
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

  const applyScrollRange = useCallback(
    (next: { start: number; end: number }): boolean => {
      const current = scrollRangeRef.current;
      if (current.start === next.start && current.end === next.end) {
        return false;
      }
      scrollRangeRef.current = next;
      setScrollRange(next);
      return true;
    },
    [],
  );

  const applyPagedRange = useCallback(
    (next: { start: number; end: number }): boolean => {
      const current = pagedRangeRef.current;
      if (current.start === next.start && current.end === next.end) {
        return false;
      }
      pagedRangeRef.current = next;
      setPagedRange(next);
      return true;
    },
    [],
  );

  const buildPagedWindowAround = useCallback(
    (pageNumber: number, total: number): { start: number; end: number } => {
      const page = clamp(Math.round(pageNumber), 1, Math.max(1, total));
      const size = Math.min(PAGED_WINDOW_SIZE, Math.max(1, total));
      const maxStart = Math.max(1, total - size + 1);
      let start = clamp(page - PAGED_WINDOW_BEHIND, 1, maxStart);
      let end = Math.min(total, start + size - 1);
      if (end < page) {
        end = Math.min(total, page);
        start = Math.max(1, end - size + 1);
      }
      return { start, end };
    },
    [],
  );

  const ensurePagedRangeForPage = useCallback(
    (pageNumber: number): boolean => {
      const total = Math.max(1, numPagesRef.current);
      const page = clamp(Math.round(pageNumber), 1, total);
      const current = pagedRangeRef.current;
      if (
        page >= current.start + 1 &&
        page <= current.end - 2 &&
        current.end - current.start + 1 >= Math.min(PAGED_WINDOW_SIZE, total)
      ) {
        return false;
      }
      const next = buildPagedWindowAround(page, total);
      return applyPagedRange(next);
    },
    [applyPagedRange, buildPagedWindowAround],
  );

  const computeScrolledRange = useCallback(
    (scrollTop: number, viewportHeight: number) => {
      const total = Math.max(1, numPagesRef.current);
      const heights = pageHeightsRef.current;
      const overscan = Math.max(480, viewportHeight * 0.9);
      const top = Math.max(0, scrollTop - overscan);
      const bottom = scrollTop + viewportHeight + overscan;
      let y = 0;
      let start = 0;
      let end = 0;
      for (let page = 1; page <= total; page++) {
        const height = heights.get(page) ?? EXTRACTED_PAGE_HEIGHT_ESTIMATE;
        const pageBottom = y + height;
        if (start === 0 && pageBottom >= top) start = page;
        if (y <= bottom) end = page;
        else if (start !== 0) break;
        y = pageBottom;
      }
      if (start === 0) start = total;
      if (end === 0) end = total;
      if (end < start) end = start;
      return { start, end };
    },
    [],
  );

  const ensureScrolledRangeForPage = useCallback(
    (pageNumber: number) => {
      const total = Math.max(1, numPagesRef.current);
      const page = clamp(Math.round(pageNumber), 1, total);
      const current = scrollRangeRef.current;
      if (page >= current.start && page <= current.end) return;
      applyScrollRange({
        start: Math.max(1, page - 2),
        end: Math.min(total, page + 4),
      });
    },
    [applyScrollRange],
  );

  const syncScrolledRange = useCallback((): boolean => {
    if (
      readingModeRef.current !== "scrolled" ||
      jumpInProgressRef.current !== null
    ) {
      return false;
    }
    const viewer = scrollElRef.current;
    if (!viewer) return false;
    return applyScrollRange(
      computeScrolledRange(viewer.scrollTop, viewer.clientHeight),
    );
  }, [applyScrollRange, computeScrolledRange, scrollElRef]);

  const measureScrolledPages = useCallback(() => {
    if (readingModeRef.current !== "scrolled") return;
    const viewer = scrollElRef.current;
    const stage = stageRef.current;
    if (!viewer || !stage) return;
    const heights = pageHeightsRef.current;
    const viewerTop = viewer.getBoundingClientRect().top;
    let changed = false;
    let scrollDelta = 0;
    const pageEls = stage.querySelectorAll<HTMLElement>(
      "[data-pdf-text-page]",
    );
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      const pageNumber = Number(el.dataset.pdfPageNumber);
      if (!Number.isFinite(pageNumber)) continue;
      // The loading placeholder is much shorter than real page content; keep
      // the size estimate until the page has something measurable to lay out.
      if (el.dataset.pdfPageLoading === "true") continue;
      const rect = el.getBoundingClientRect();
      const height = rect.height;
      if (height <= 0) continue;
      const previous = heights.get(pageNumber);
      if (previous === undefined || Math.abs(previous - height) > 0.5) {
        const baseline = previous ?? EXTRACTED_PAGE_HEIGHT_ESTIMATE;
        heights.set(pageNumber, height);
        changed = true;
        // Newly mounted pages above the viewport were positioned using the
        // estimate; compensate that estimate -> actual delta too so the
        // visible text does not jump when scrolling upward through images.
        if (rect.bottom <= viewerTop + 1) {
          scrollDelta += height - baseline;
        }
      }
    }
    if (scrollDelta !== 0) {
      viewer.scrollTop = Math.max(0, viewer.scrollTop + scrollDelta);
    }
    if (changed) setHeightVersion((version) => version + 1);
  }, [scrollElRef]);

  const showPagedPage = useCallback(
    (pageNumber: number) => {
      const total = Math.max(1, numPagesRef.current);
      const target = clamp(Math.round(pageNumber), 1, total);
      if (pagedPageRef.current !== target) {
        pagedPageRef.current = target;
        setPagedPage(target);
      }
      ensurePagedRangeForPage(target);
    },
    [ensurePagedRangeForPage],
  );

  const waitForTargetPage = useCallback(
    async (
      pageNumber: number,
      timeoutMs = 4000,
    ): Promise<HTMLElement | null> => {
      const viewer = scrollElRef.current;
      if (!viewer) return null;
      if (readingModeRef.current === "paginated") {
        const range = pagedRangeRef.current;
        if (pageNumber < range.start || pageNumber > range.end) {
          ensurePagedRangeForPage(pageNumber);
        }
      } else {
        ensureScrolledRangeForPage(pageNumber);
      }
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
    [ensurePagedRangeForPage, ensureScrolledRangeForPage, scrollElRef],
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

  const waitForPagedPagesReady = useCallback(
    async (fromPage: number, toPage: number) => {
      const total = Math.max(1, numPagesRef.current);
      const start = clamp(Math.min(fromPage, toPage), 1, total);
      const end = clamp(Math.max(fromPage, toPage), 1, total);
      const waits: Array<Promise<unknown>> = [];
      for (let page = start; page <= end; page++) {
        waits.push(waitForRuntime(page, 1800));
      }
      await Promise.all(waits);
    },
    [waitForRuntime],
  );

  // Measure the number of extracted paged columns after layout/content changes.
  const measurePagedColumns = useCallback((): number => {
    if (readingModeRef.current !== "paginated") return pageCountRef.current;
    const viewer = scrollElRef.current;
    const stage = stageRef.current;
    if (!viewer || !stage) return pageCountRef.current;
    const pageWidth = viewer.clientWidth;
    if (pageWidth <= 0) return pageCountRef.current;
    const cols = getColsPerSpread();
    const { padX, advance } = getPagedColumnGeometry(pageWidth, cols);
    const rawWidth = stage.scrollWidth;
    if (rawWidth <= 0) return pageCountRef.current;
    const count = Math.max(
      1,
      Math.ceil((rawWidth + padX * 2 - 1) / advance),
    );
    if (count !== pageCountRef.current) {
      pageCountRef.current = count;
      setPageCount(count);
    }
    return count;
  }, [scrollElRef]);

  const measurePagedColumnsSettled = useCallback(async (): Promise<number> => {
    const count = Math.max(1, measurePagedColumns());
    // Wait for the wider/narrower track style to commit before callers clamp
    // or set scrollLeft against the updated scrollable width.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    return count;
  }, [measurePagedColumns]);

  const computePagedColumnForAnchorNow = useCallback(
    (pageNumber: number, offset: number): number | null => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      if (!viewer || !track) return null;
      const pageWidth = Math.max(1, viewer.clientWidth);
      if (pageWidth <= 0) return null;
      const runtime = registryRef.current.get(pageNumber);
      if (!runtime || runtime.textModel.chars <= 0) return null;
      const chars = runtime.textModel.chars;
      const clampedOffset = clamp(offset, 0, Math.max(0, chars - 1));
      const rect = getPdfRangeClientRect(
        runtime,
        clampedOffset,
        Math.min(chars, clampedOffset + 1),
      );
      if (!rect) return null;
      const cols = getColsPerSpread();
      const { padX, advance } = getPagedColumnGeometry(pageWidth, cols);
      const count = Math.max(1, pageCountRef.current);
      const trackRect = track.getBoundingClientRect();
      const column = Math.floor((rect.left - trackRect.left - padX) / advance);
      return clamp(column, 0, count - 1);
    },
    [scrollElRef],
  );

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
        if (jumpInProgressRef.current !== null) return;
        if (syncScrolledRange()) {
          pendingScrolledEmitRef.current = true;
          return;
        }
        if (pendingScrolledEmitRef.current) return;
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
  }, [
    computeTopAnchor,
    emitPosition,
    registry,
    scrollElRef,
    syncScrolledRange,
    textStatus,
  ]);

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
      const cols = getColsPerSpread();
      const { padX, advance } = getPagedColumnGeometry(pageWidth, cols);
      let rect: DOMRect | null = null;
      let runtime = await waitForRuntime(
        pageNumber,
        offset > 0 ? 3000 : 1600,
      );
      if (runtime && runtime.textModel.chars > 0) {
        const clampedOffset = clamp(
          offset,
          0,
          Math.max(0, runtime.textModel.chars - 1),
        );
        rect = getPdfRangeClientRect(
          runtime,
          clampedOffset || 0,
          Math.min(
            runtime.textModel.chars,
            (clampedOffset || 0) + 1,
          ),
        );
      }
      if (!rect) {
        runtime = await waitForRuntime(pageNumber, 1600);
        if (runtime && runtime.textModel.chars > 0) {
          rect = getPdfRangeClientRect(runtime, 0, 1);
        }
      }
      const pageEl =
        knownPageEl ??
        viewer.querySelector<HTMLElement>(
          `[data-pdf-page-number="${pageNumber}"]`,
        );
      if (!pageEl) return null;
      if (!rect) {
        const img = pageEl.querySelector<HTMLElement>(
          "[data-pdf-extracted-image]",
        );
        rect = img?.getBoundingClientRect() ?? null;
      }
      const count = Math.max(1, await measurePagedColumnsSettled());
      if (!rect) return 0;
      const trackRect = track.getBoundingClientRect();
      const column = clamp(
        Math.floor((rect.left - trackRect.left - padX) / advance),
        0,
        count - 1,
      );
      return column;
    },
    [measurePagedColumnsSettled, scrollElRef, waitForRuntime],
  );

  const reapplyPinnedPagedAnchor = useCallback(() => {
    const anchor = pinnedPagedAnchorRef.current;
    const viewer = scrollElRef.current;
    if (!anchor || !viewer || readingModeRef.current !== "paginated") return;
    const reapplyId = ++pinnedReapplyIdRef.current;
    const applyColumn = (column: number | null) => {
      if (
        reapplyId !== pinnedReapplyIdRef.current ||
        pinnedPagedAnchorRef.current !== anchor ||
        readingModeRef.current !== "paginated"
      ) {
        return;
      }
      const currentViewer = scrollElRef.current;
      if (!currentViewer || column === null) return;
      const pageWidth = Math.max(1, currentViewer.clientWidth);
      const cols = getColsPerSpread();
      const { advance } = getPagedColumnGeometry(pageWidth, cols);
      const nextLeft = column * advance;
      if (Math.abs(currentViewer.scrollLeft - nextLeft) > 1) {
        currentViewer.scrollLeft = nextLeft;
      }
    };
    applyColumn(
      computePagedColumnForAnchorNow(anchor.page, anchor.offset),
    );
    void (async () => {
      const column = await locatePagedColumnForAnchor(
        anchor.page,
        anchor.offset,
      );
      applyColumn(column);
    })();
  }, [
    computePagedColumnForAnchorNow,
    locatePagedColumnForAnchor,
    scrollElRef,
  ]);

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

      if (readingModeRef.current === "paginated") {
        pinnedPagedAnchorRef.current = anchor;
        showPagedPage(pageNumber);
        const targetPage = await waitForTargetPage(pageNumber);
        if (!targetPage) {
          currentAnchorRef.current = anchor;
          emitPosition(anchor);
          return;
        }
        await waitForPagedPagesReady(
          Math.min(pagedRangeRef.current.start, pageNumber),
          pageNumber,
        );
        if (pinnedPagedAnchorRef.current !== anchor) return;
        const column = await locatePagedColumnForAnchor(
          pageNumber,
          anchor.offset,
          targetPage,
        );
        if (pinnedPagedAnchorRef.current !== anchor) return;
        pinnedPagedAnchorRef.current = anchor;
        if (column !== null) {
          const pageWidth = Math.max(1, viewer.clientWidth);
          const cols = getColsPerSpread();
          const { advance } = getPagedColumnGeometry(pageWidth, cols);
          viewer.scrollLeft = column * advance;
          viewer.scrollTop = 0;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          if (pinnedPagedAnchorRef.current !== anchor) return;
        }
        currentAnchorRef.current = anchor;
        lastReportedKeyRef.current = "";
        emitPosition(anchor);
        return;
      }

      jumpInProgressRef.current = pageNumber;
      pendingScrolledEmitRef.current = false;
      try {
        const targetPage = await waitForTargetPage(pageNumber);
        if (!targetPage) {
          currentAnchorRef.current = anchor;
          lastReportedKeyRef.current = "";
          emitPosition(anchor);
          return;
        }
        const scrollPageToTop = () => {
          const pageEl =
            viewer.querySelector<HTMLElement>(
              `[data-pdf-page-number="${pageNumber}"]`,
            ) ?? targetPage;
          const viewerRect = viewer.getBoundingClientRect();
          const pageRect = pageEl.getBoundingClientRect();
          viewer.scrollTop = Math.max(
            0,
            viewer.scrollTop + (pageRect.top - viewerRect.top) - 8,
          );
        };
        const scrollToOffset = async () => {
          if (anchor.offset <= 0) {
            scrollPageToTop();
            return;
          }
          const runtime = await waitForRuntime(pageNumber, 3000);
          if (!runtime || runtime.textModel.chars <= 0) {
            scrollPageToTop();
            return;
          }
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
          if (!rect) {
            scrollPageToTop();
            return;
          }
          const currentViewerRect = viewer.getBoundingClientRect();
          const delta = rect.top - currentViewerRect.top - 16;
          viewer.scrollTop = Math.max(
            0,
            Math.min(
              Math.max(0, viewer.scrollHeight - viewer.clientHeight),
              viewer.scrollTop + delta,
            ),
          );
        };
        scrollPageToTop();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        await scrollToOffset();
        currentAnchorRef.current = anchor;
        lastReportedKeyRef.current = "";
        emitPosition(anchor);
      } finally {
        jumpInProgressRef.current = null;
        pendingScrolledEmitRef.current = false;
        syncScrolledRange();
      }
    },
    [
      emitPosition,
      locatePagedColumnForAnchor,
      scrollElRef,
      showPagedPage,
      syncScrolledRange,
      waitForPagedPagesReady,
      waitForRuntime,
      waitForTargetPage,
    ],
  );

  const trimPagedWindowStart = useCallback(async () => {
    if (readingModeRef.current !== "paginated") return;
    const waitFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const range = pagedRangeRef.current;
    const size = range.end - range.start + 1;
    const limit = PAGED_TRIM_WINDOW_SIZE;
    if (size <= limit) return;
    const anchor = pinnedPagedAnchorRef.current ?? currentAnchorRef.current;
    const remove = Math.min(
      size - limit,
      Math.max(0, anchor.page - range.start - 1),
    );
    if (remove <= 0) return;
    applyPagedRange({ start: range.start + remove, end: range.end });
    await waitFrame();
    await waitFrame();
  }, [applyPagedRange]);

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
        const waitFrame = () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (readingModeRef.current === "paginated") {
          const pageWidth = Math.max(1, viewer.clientWidth);
          const cols = getColsPerSpread();
          const { advance } = getPagedColumnGeometry(pageWidth, cols);
          let count = await measurePagedColumnsSettled();
          const currentColumn = () =>
            clamp(
              Math.round(viewer.scrollLeft / advance),
              0,
              Math.max(0, count - 1),
            );
          const adoptColumn = async (target: number) => {
            const startColumn = clamp(target, 0, Math.max(0, count - 1));
            const targetLeft = startColumn * advance;
            viewer.scrollTop = 0;
            viewer.scrollLeft = targetLeft;
            for (
              let i = 0;
              i < 3 && Math.abs(viewer.scrollLeft - targetLeft) > 1;
              i++
            ) {
              await waitFrame();
              viewer.scrollLeft = targetLeft;
            }
            await waitFrame();
            const anchor = computePagedAnchorForColumn(startColumn);
            pinnedPagedAnchorRef.current = anchor;
            currentAnchorRef.current = anchor;
            lastReportedKeyRef.current = "";
            emitPosition(anchor);
            return true;
          };
          if (dir === "next") {
            const total = Math.max(1, numPagesRef.current);
            let attempts = 0;
            const needsExtension = () => {
              if (pagedRangeRef.current.end >= total) return false;
              const target = currentColumn() + cols;
              // Keep at least one mounted column beyond the target view so
              // the trailing column is never left truncated by the window.
              return target + cols >= count;
            };
            while (needsExtension() && attempts < 6) {
              pinnedPagedAnchorRef.current =
                computePagedAnchorForColumn(currentColumn());
              const range = pagedRangeRef.current;
              const oldEnd = range.end;
              const nextEnd = Math.min(total, oldEnd + PAGED_EXTEND_BATCH);
              if (nextEnd <= oldEnd) break;
              applyPagedRange({ start: range.start, end: nextEnd });
              await waitForTargetPage(nextEnd);
              await waitForPagedPagesReady(oldEnd + 1, nextEnd);
              await waitFrame();
              count = await measurePagedColumnsSettled();
              attempts += 1;
            }
            const target = currentColumn() + cols;
            if (target >= count) return false;
            const adopted = await adoptColumn(target);
            if (adopted) await trimPagedWindowStart();
            return adopted;
          }
          const startColumn = currentColumn();
          if (startColumn >= cols) {
            return await adoptColumn(startColumn - cols);
          }
          const range = pagedRangeRef.current;
          if (range.start <= 1) {
            if (startColumn <= 0) return false;
            return await adoptColumn(0);
          }
          // Remember the first visible content of the current window so the
          // prepended pages can be measured against it after reflow.
          const referenceAnchor = computePagedAnchorForColumn(startColumn);
          const oldRefColumn =
            computePagedColumnForAnchorNow(
              referenceAnchor.page,
              referenceAnchor.offset,
            ) ?? startColumn;
          let newStart = Math.max(1, range.start - PAGED_EXTEND_BATCH);
          pinnedPagedAnchorRef.current = null;
          applyPagedRange({ start: newStart, end: range.end });
          await waitForTargetPage(newStart);
          await waitForPagedPagesReady(newStart, range.start);
          await waitFrame();
          count = await measurePagedColumnsSettled();
          let referenceColumn = await locatePagedColumnForAnchor(
            referenceAnchor.page,
            referenceAnchor.offset,
          );
          if (referenceColumn === null) {
            referenceColumn = computePagedColumnForAnchorNow(
              referenceAnchor.page,
              referenceAnchor.offset,
            );
          }
          let attempts = 0;
          // If prepending did not add a full spread, widen the prepend so
          // the previous turn lands on a full view.
          const mappedStart = () =>
            referenceColumn === null
              ? null
              : referenceColumn - (oldRefColumn - startColumn);
          while (
            (mappedStart() ?? 0) < cols &&
            newStart > 1 &&
            attempts < 8
          ) {
            const prevStart = newStart;
            newStart = Math.max(1, newStart - 1);
            applyPagedRange({ start: newStart, end: range.end });
            await waitForTargetPage(newStart);
            await waitForPagedPagesReady(newStart, prevStart);
            await waitFrame();
            count = await measurePagedColumnsSettled();
            const nextRef = await locatePagedColumnForAnchor(
              referenceAnchor.page,
              referenceAnchor.offset,
            );
            referenceColumn =
              nextRef ??
              computePagedColumnForAnchorNow(
                referenceAnchor.page,
                referenceAnchor.offset,
              );
            attempts += 1;
          }
          // Trim trailing pages to keep the window bounded; content before
          // the reference anchor is unaffected by trailing removals.
          const limit = PAGED_TRIM_WINDOW_SIZE;
          if (range.end - newStart + 1 > limit) {
            const end = newStart + limit - 1;
            applyPagedRange({ start: newStart, end });
            await waitFrame();
            count = await measurePagedColumnsSettled();
          }
          const previousStart = mappedStart();
          const target =
            previousStart === null ? 0 : Math.max(0, previousStart - cols);
          return await adoptColumn(target);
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
          const count = Math.max(1, measurePagedColumns());
          const cols = getColsPerSpread();
          const pageWidth = Math.max(1, viewer.clientWidth);
          const { advance } = getPagedColumnGeometry(pageWidth, cols);
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / advance),
            0,
            Math.max(0, count - 1),
          );
          const total = Math.max(1, numPagesRef.current);
          const range = pagedRangeRef.current;
          if (dir === "next") {
            return currentColumn + cols < count || range.end < total;
          }
          return currentColumn > 0 || range.start > 1;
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
          const count = Math.max(1, measurePagedColumns());
          const cols = getColsPerSpread();
          const { advance } = getPagedColumnGeometry(pageWidth, cols);
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / advance),
            0,
            Math.max(0, count - 1),
          );
          return currentColumn <= 0 && pagedRangeRef.current.start <= 1;
        }
        return viewer.scrollTop <= 2;
      },
      isAtEnd: () => {
        const viewer = scrollElRef.current;
        if (!viewer) return true;
        if (readingModeRef.current === "paginated") {
          const count = Math.max(1, measurePagedColumns());
          const pageWidth = Math.max(1, viewer.clientWidth);
          const cols = getColsPerSpread();
          const { advance } = getPagedColumnGeometry(pageWidth, cols);
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / advance),
            0,
            Math.max(0, count - 1),
          );
          return (
            pagedRangeRef.current.end >= Math.max(1, numPagesRef.current) &&
            currentColumn + cols >= count
          );
        }
        return viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 4;
      },
    }),
    [
      applyPagedRange,
      computePagedAnchorForColumn,
      computeTopAnchor,
      emitPosition,
      goToAnchorInternal,
      locatePagedColumnForAnchor,
      measurePagedColumns,
      measurePagedColumnsSettled,
      scrollElRef,
      showPagedPage,
      trimPagedWindowStart,
      waitForPagedPagesReady,
      waitForRuntime,
      waitForTargetPage,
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
      // Clamp scroll to a valid column start after reflow.
      const pageWidth = Math.max(1, viewer.clientWidth);
      const count = Math.max(1, pageCountRef.current);
      const cols = getColsPerSpread();
      const { advance } = getPagedColumnGeometry(pageWidth, cols);
      const column = clamp(
        Math.round(viewer.scrollLeft / advance),
        0,
        Math.max(0, count - 1),
      );
      const targetLeft = column * advance;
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
    isDoublePage,
    measurePagedColumns,
    pagedPage,
    pagedRange.end,
    pagedRange.start,
    reapplyPinnedPagedAnchor,
    readingMode,
    scrollElRef,
    textStatus,
  ]);

  useEffect(() => {
    if (readingMode !== "paginated") return;
    const target = clamp(
      currentAnchorRef.current.page,
      1,
      Math.max(1, numPagesRef.current),
    );
    if (target !== pagedPageRef.current) {
      showPagedPage(target);
    } else {
      ensurePagedRangeForPage(target);
    }
    void goToAnchorInternal(currentAnchorRef.current);
  }, [ensurePagedRangeForPage, goToAnchorInternal, readingMode, showPagedPage]);

  // Measure extracted page heights in scrolled mode.
  useLayoutEffect(() => {
    if (textStatus !== "hasText" || readingMode !== "scrolled") return;
    measureScrolledPages();
  }, [
    heightVersion,
    layoutVersion,
    measureScrolledPages,
    readingMode,
    scrollRange,
    textStatus,
  ]);

  useEffect(() => {
    if (textStatus !== "hasText" || readingMode !== "scrolled") return;
    const frame = requestAnimationFrame(() => {
      if (syncScrolledRange()) pendingScrolledEmitRef.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [heightVersion, readingMode, syncScrolledRange, textStatus]);

  // After a virtualization range update commits, report the settled position.
  useEffect(() => {
    if (readingMode !== "scrolled") {
      pendingScrolledEmitRef.current = false;
      return;
    }
    if (textStatus !== "hasText") return;
    if (!pendingScrolledEmitRef.current) return;
    const frame = requestAnimationFrame(() => {
      if (readingModeRef.current !== "scrolled") return;
      if (jumpInProgressRef.current !== null) return;
      pendingScrolledEmitRef.current = false;
      if (syncScrolledRange()) {
        pendingScrolledEmitRef.current = true;
        return;
      }
      measureScrolledPages();
      emitPosition(computeTopAnchor());
    });
    return () => cancelAnimationFrame(frame);
  }, [
    computeTopAnchor,
    emitPosition,
    measureScrolledPages,
    readingMode,
    scrollRange.end,
    scrollRange.start,
    syncScrolledRange,
    textStatus,
  ]);

  useEffect(() => {
    if (textStatus !== "hasText" || readingMode !== "scrolled") return;
    const stage = stageRef.current;
    if (!stage) return;
    let raf: number | null = null;
    const schedule = () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        measureScrolledPages();
        if (syncScrolledRange()) pendingScrolledEmitRef.current = true;
      });
    };
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null;
    if (ro) {
      ro.observe(stage);
      stage
        .querySelectorAll<HTMLElement>("[data-pdf-text-page]")
        .forEach((el) => ro.observe(el));
    }
    return () => {
      ro?.disconnect();
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [
    measureScrolledPages,
    readingMode,
    scrollRange.end,
    scrollRange.start,
    syncScrolledRange,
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
        if (readingModeRef.current === "paginated") {
          measurePagedColumns();
          if (pinnedPagedAnchorRef.current) {
            reapplyPinnedPagedAnchor();
          }
        } else {
          measureScrolledPages();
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
    measureScrolledPages,
    paintOverlays,
    reapplyPinnedPagedAnchor,
    registry,
    scrollElRef,
    textStatus,
  ]);

  // Paint highlights/TTS synchronously before paint after layout/highlight changes.
  useLayoutEffect(() => {
    paintOverlays();
  }, [
    paintOverlays,
    readingMode,
    textSizePercent,
    pageCount,
    layoutVersion,
    box.height,
    box.width,
    heightVersion,
    pagedPage,
    pagedRange.end,
    pagedRange.start,
    scrollRange.end,
    scrollRange.start,
  ]);

  const isPaged = readingMode === "paginated";
  const colsPerSpread = isPaged && isDoublePage ? 2 : 1;
  const padX = getPagedPadX(Math.max(1, box.width));
  const contentWidth = Math.max(1, box.width - padX * 2);
  const columnGap = padX * 2;
  const columnWidth =
    colsPerSpread === 2
      ? Math.max(1, (contentWidth - columnGap) / 2)
      : contentWidth;
  const pagedAdvance = columnWidth + columnGap;
  const trackWidth = Math.max(
    1,
    Math.max(1, box.width),
  ) + Math.max(0, Math.max(1, pageCount) - 1) * pagedAdvance;
  const contentHeight = Math.max(
    1,
    box.height - PAGED_PAD_TOP - PAGED_PAD_BOTTOM,
  );
  const pagedPageNumbers = useMemo(() => {
    if (!isPaged || numPages <= 0) return [] as number[];
    const start = clamp(pagedRange.start, 1, numPages);
    const end = clamp(pagedRange.end, start, numPages);
    const pages: number[] = [];
    for (let page = start; page <= end; page++) pages.push(page);
    return pages;
  }, [isPaged, numPages, pagedRange.end, pagedRange.start]);
  const scrolledPageNumbers = useMemo(() => {
    if (isPaged || numPages <= 0) return [] as number[];
    const start = clamp(scrollRange.start, 1, numPages);
    const end = clamp(scrollRange.end, start, numPages);
    const pages = new Set<number>();
    for (let page = start; page <= end; page++) pages.add(page);
    if (selectionRange) {
      const pinStart = clamp(selectionRange.start.page, 1, numPages);
      const pinEnd = clamp(selectionRange.end.page, pinStart, numPages);
      if (pinEnd - pinStart <= 32) {
        for (let page = pinStart; page <= pinEnd; page++) pages.add(page);
      } else {
        for (const page of [pinStart, pinStart + 1, pinEnd - 1, pinEnd]) {
          if (page >= 1 && page <= numPages) pages.add(page);
        }
      }
    }
    return Array.from(pages).sort((a, b) => a - b);
  }, [isPaged, numPages, scrollRange.end, scrollRange.start, selectionRange]);
  const scrolledPageNumberSet = useMemo(
    () => new Set(scrolledPageNumbers),
    [scrolledPageNumbers],
  );
  let totalScrollHeight = 0;
  const pageTops = new Map<number, number>();
  if (!isPaged && textStatus === "hasText" && numPages > 0) {
    for (let page = 1; page <= numPages; page++) {
      const height =
        pageHeightsRef.current.get(page) ?? EXTRACTED_PAGE_HEIGHT_ESTIMATE;
      if (scrolledPageNumberSet.has(page)) {
        pageTops.set(page, totalScrollHeight);
      }
      totalScrollHeight += height;
    }
  }

  const stageStyle = isPaged
    ? {
        fontSize: `${(16 * textSizePercent) / 100}px`,
        width: `${contentWidth}px`,
        height: `${contentHeight}px`,
        marginLeft: `${padX}px`,
        columnWidth: `${columnWidth}px`,
        columnGap: `${columnGap}px`,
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
      style={
        isPaged
          ? {
              maxWidth: PAGINATED_MAX_WIDTH_CSS,
              marginLeft: "auto",
              marginRight: "auto",
            }
          : undefined
      }
      onContextMenu={(event) => event.preventDefault()}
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
                  width: `${trackWidth}px`,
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
            {isPaged ? (
              pagedPageNumbers.map((pageNumber) => (
                <PdfExtractedPage
                  key={pageNumber}
                  session={session}
                  pageNumber={pageNumber}
                  registry={registry}
                  onOpenImage={onOpenImage}
                />
              ))
            ) : (
              <div
                className="neo-pdf-text-scroll-content"
                style={{
                  position: "relative",
                  width: "100%",
                  height: `${totalScrollHeight}px`,
                }}
              >
                {scrolledPageNumbers.map((pageNumber) => (
                  <div
                    key={pageNumber}
                    style={{
                      position: "absolute",
                      top: `${pageTops.get(pageNumber) ?? 0}px`,
                      left: 0,
                      right: 0,
                    }}
                  >
                    <PdfExtractedPage
                      session={session}
                      pageNumber={pageNumber}
                      registry={registry}
                      onOpenImage={onOpenImage}
                    />
                  </div>
                ))}
              </div>
            )}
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
