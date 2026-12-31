import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PdfSession, PdfPageSize, PdfLinkArea } from "../../../pdf/pdfSession";
import type { PdfPointAnchor, PdfRangeAnchor } from "../../../pdf/pdfText";
import type { ReadingMode } from "../readerUtils";
import PdfPageView, { type PdfPageHighlightSegment } from "./PdfPageView";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import {
  findAnchorOffsetAtPointInPage,
  getPdfRangeClientRect,
} from "./pdfPageRuntime";
import type { PdfTtsHighlight } from "./usePdfReadAloud";
import { decodePdfAnchorOffset } from "./pdfExtractedPagedLayout";
import { getPdfFixedImageClientRect } from "./pdfReadAloudGeometry";

export interface PdfZoomFocusSettle {
  pageNumber: number;
  fractionX: number;
  fractionY: number;
  clientX: number;
  clientY: number;
}

export interface PdfDocumentHandle {
  goToPage: (
    pageNumber: number,
    opts?: { offset?: number; smooth?: boolean },
  ) => Promise<void>;
  goToAnchor: (
    anchor: PdfPointAnchor,
    opts?: { smooth?: boolean; keepVisible?: boolean },
  ) => Promise<void>;
  turnPage: (dir: "prev" | "next") => Promise<boolean>;
  canTurnPage: (dir: "prev" | "next") => boolean;
  settleZoomFocus?: (settle: PdfZoomFocusSettle) => void;
  getCurrentPage: () => number;
  getCurrentAnchor: () => PdfPointAnchor;
  scrollByFraction: (fraction: number, smooth?: boolean) => void;
  getPercentageForAnchor: (anchor: PdfPointAnchor) => number;
  isAtStart: () => boolean;
  isAtEnd: () => boolean;
}

interface PdfDocumentViewProps {
  session: PdfSession;
  numPages: number;
  pageSizes: Map<number, PdfPageSize>;
  readingMode: ReadingMode;
  zoomPercent: number;
  viewerRef: RefObject<HTMLDivElement | null>;
  registry: PdfPageRegistry;
  highlightSegmentsByPage: Map<number, PdfPageHighlightSegment[]>;
  ttsHighlight: PdfTtsHighlight | null;
  apiRef: { current: PdfDocumentHandle | null };
  selectionRange?: PdfRangeAnchor | null;
  onPositionChange: (anchor: PdfPointAnchor, percentage: number) => void;
  onLinkClick: (link: PdfLinkArea) => void;
  onPageReady?: (pageNumber: number) => void;
}

interface PageLayout {
  pageNumber: number;
  top: number;
  width: number;
  height: number;
  scaleFactor: number;
}

const DEFAULT_PAGE_SIZE: PdfPageSize = {
  width: 612,
  height: 792,
  userUnit: 1,
};
const SCROLLED_PAD_X = 14;
const SCROLLED_PAD_TOP = 10;
const SCROLLED_PAD_BOTTOM = 18;
const SCROLLED_GAP = 12;
const PAGED_PAD = 8;
const ZH_OVERSCAN_PX = 700;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const formatAnchorKey = (anchor: PdfPointAnchor): string =>
  `${anchor.page}:${anchor.offset}`;

const waitForFrame = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });

export default function PdfDocumentView({
  session,
  numPages,
  pageSizes,
  readingMode,
  zoomPercent,
  viewerRef,
  registry,
  highlightSegmentsByPage,
  ttsHighlight,
  apiRef,
  selectionRange = null,
  onPositionChange,
  onLinkClick,
  onPageReady,
}: PdfDocumentViewProps) {
  const scrollElRef = viewerRef;
  const [box, setBox] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const boxRef = useRef(box);
  const [currentPage, setCurrentPage] = useState(1);
  const currentPageRef = useRef(1);
  const [scrollTopState, setScrollTopState] = useState(0);
  const modeRef = useRef(readingMode);
  const sessionRef = useRef(session);
  const numPagesRef = useRef(numPages);
  const onPositionChangeRef = useRef(onPositionChange);
  useEffect(() => {
    boxRef.current = box;
    currentPageRef.current = currentPage;
    modeRef.current = readingMode;
    sessionRef.current = session;
    numPagesRef.current = numPages;
    onPositionChangeRef.current = onPositionChange;
  }, [box, currentPage, readingMode, session, numPages, onPositionChange]);
  const currentAnchorRef = useRef<PdfPointAnchor>({ page: 1, offset: 0 });
  const lastReportedKeyRef = useRef<string>("");
  const scrollRafRef = useRef<number | null>(null);
  const layoutWaitersRef = useRef<Array<() => void>>([]);
  const pageResetPendingRef = useRef<number | null>(null);

  const getPageSize = useCallback(
    (pageNumber: number): PdfPageSize => {
      return (
        pageSizes.get(pageNumber) ??
        pageSizes.get(1) ??
        pageSizes.values().next().value ??
        DEFAULT_PAGE_SIZE
      );
    },
    [pageSizes],
  );

  // Measure viewport
  useEffect(() => {
    const el = scrollElRef.current;
    if (!el) return;
    const measure = () => {
      const next = {
        width: Math.max(0, el.clientWidth),
        height: Math.max(0, el.clientHeight),
      };
      if (
        next.width === boxRef.current.width &&
        next.height === boxRef.current.height
      ) {
        return;
      }
      setBox(next);
    };
    measure();
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    resizeObserver?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [scrollElRef]);

  // Compute page layouts for the current mode/zoom/viewport
  const layoutResult = useMemo(() => {
    const zoom = Math.max(0.1, zoomPercent / 100);
    const boxWidth = box.width;
    const boxHeight = box.height;
    if (boxWidth <= 0 || boxHeight <= 0) {
      return { layouts: [] as PageLayout[], totalHeight: 0, scrolled: false };
    }

    if (readingMode === "paginated") {
      const size = getPageSize(currentPage);
      const availableWidth = Math.max(1, boxWidth - PAGED_PAD * 2);
      const availableHeight = Math.max(1, boxHeight - PAGED_PAD * 2);
      const fitScale = Math.min(
        availableWidth / size.width,
        availableHeight / size.height,
      );
      const width = Math.max(1, Math.floor(size.width * fitScale * zoom));
      const height = Math.max(1, Math.floor(size.height * fitScale * zoom));
      return {
        layouts: [
          {
            pageNumber: currentPage,
            top: 0,
            width,
            height,
            scaleFactor: (width / size.width) * (size.userUnit || 1),
          },
        ],
        totalHeight: height,
        scrolled: false,
      };
    }

    const availableWidth = Math.max(1, boxWidth - SCROLLED_PAD_X * 2);
    const layouts: PageLayout[] = [];
    let top = SCROLLED_PAD_TOP;
    const fallbackFirst = getPageSize(1);
    for (let page = 1; page <= numPages; page++) {
      const size = pageSizes.get(page) ?? fallbackFirst;
      const fitWidthScale = availableWidth / size.width;
      const scale = fitWidthScale * zoom;
      const width = Math.max(1, Math.floor(size.width * scale));
      const height = Math.max(1, Math.floor(size.height * scale));
      layouts.push({
        pageNumber: page,
        top,
        width,
        height,
        scaleFactor: scale * (size.userUnit || 1),
      });
      top += height + SCROLLED_GAP;
    }
    const totalHeight =
      layouts.length > 0
        ? layouts[layouts.length - 1].top +
          layouts[layouts.length - 1].height +
          SCROLLED_PAD_BOTTOM
        : SCROLLED_PAD_TOP + SCROLLED_PAD_BOTTOM;
    return { layouts, totalHeight, scrolled: true };
  }, [box.height, box.width, currentPage, getPageSize, numPages, pageSizes, readingMode, zoomPercent]);

  const layoutsRef = useRef(layoutResult.layouts);
  useLayoutEffect(() => {
    layoutsRef.current = layoutResult.layouts;
    boxRef.current = box;
    modeRef.current = readingMode;
  }, [box, layoutResult.layouts, readingMode]);

  // Resolve layout waiters whenever layout becomes available
  useEffect(() => {
    if (box.width > 0 && box.height > 0 && layoutResult.layouts.length > 0) {
      const waiters = layoutWaitersRef.current;
      layoutWaitersRef.current = [];
      waiters.forEach((resolve) => resolve());
    }
  }, [box.height, box.width, layoutResult.layouts.length, readingMode, zoomPercent]);

  const waitForLayout = useCallback((): Promise<void> => {
    if (
      boxRef.current.width > 0 &&
      boxRef.current.height > 0 &&
      layoutsRef.current.length > 0
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      layoutWaitersRef.current.push(resolve);
    });
  }, []);

  // Visible render window in scrolled mode
  const scrolledRenderRange = useMemo(() => {
    if (readingMode !== "scrolled" || layoutResult.layouts.length === 0) {
      return { start: 0, end: 0 };
    }
    const top = scrollTopState;
    const bottom = top + Math.max(box.height, 1);
    const layouts = layoutResult.layouts;
    let start = 0;
    let end = layouts.length - 1;
    for (let i = 0; i < layouts.length; i++) {
      const l = layouts[i];
      if (l.top + l.height >= top - ZH_OVERSCAN_PX) {
        start = i;
        break;
      }
    }
    for (let i = start; i < layouts.length; i++) {
      const l = layouts[i];
      if (l.top > bottom + ZH_OVERSCAN_PX) {
        end = Math.max(start, i - 1);
        break;
      }
    }
    if (selectionRange) {
      const pinStart = clamp(selectionRange.start.page, 1, numPages) - 1;
      const pinEnd = clamp(selectionRange.end.page, pinStart + 1, numPages) - 1;
      if (pinEnd - pinStart <= 16) {
        start = Math.min(start, pinStart);
        end = Math.max(end, pinEnd);
      } else {
        // Very long selections: pin the endpoint pages when they are near the
        // current render window without mounting hundreds of pages at once.
        if (pinStart >= start - 2 && pinStart <= end + 2) {
          start = Math.min(start, pinStart);
        }
        if (pinEnd >= start - 2 && pinEnd <= end + 2) {
          end = Math.max(end, pinEnd);
        }
      }
    }
    return { start, end };
  }, [
    box.height,
    layoutResult.layouts,
    numPages,
    readingMode,
    scrollTopState,
    selectionRange,
  ]);

  const getPercentageForAnchor = useCallback(
    (anchor: PdfPointAnchor): number => {
      const total = Math.max(1, numPagesRef.current);
      const page = clamp(Math.round(anchor.page), 1, total);
      const model = sessionRef.current.getCachedPageText(page);
      const frac =
        model && model.chars > 0
          ? clamp(anchor.offset / model.chars, 0, 1)
          : 0;
      const percent = ((page - 1 + frac) / total) * 100;
      return clamp(Math.round(percent), 0, 100);
    },
    [],
  );

  const emitPosition = useCallback(
    (anchor: PdfPointAnchor) => {
      const key = formatAnchorKey(anchor);
      if (key === lastReportedKeyRef.current) return;
      lastReportedKeyRef.current = key;
      currentAnchorRef.current = anchor;
      onPositionChangeRef.current(
        anchor,
        getPercentageForAnchor(anchor),
      );
    },
    [getPercentageForAnchor],
  );

  const waitForPageRuntime = useCallback(
    (pageNumber: number, timeoutMs = 1400) => {
      const existing = registry.get(pageNumber);
      if (existing) return Promise.resolve(existing);
      return new Promise<ReturnType<PdfPageRegistry["get"]>>((resolve) => {
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (unsubscribe) unsubscribe();
          clearTimeout(timer);
          resolve(registry.get(pageNumber));
        };
        unsubscribe = registry.subscribe(() => {
          if (registry.get(pageNumber)) finish();
        });
        const timer = setTimeout(finish, timeoutMs);
      });
    },
    [registry],
  );

  const computeScrolledAnchor = useCallback(
    (edge: "top" | "bottom"): PdfPointAnchor => {
      const el = scrollElRef.current;
      const layouts = layoutsRef.current;
      const total = numPagesRef.current;
      if (!el || layouts.length === 0) {
        return currentAnchorRef.current;
      }
      const scrollTop = el.scrollTop;
      const viewportH = Math.max(1, el.clientHeight);
      const probeClientY =
        edge === "top"
          ? el.getBoundingClientRect().top + 10
          : el.getBoundingClientRect().bottom - 10;
      const probeScroll = edge === "top" ? scrollTop + 6 : scrollTop + viewportH - 6;
      let target = layouts[layouts.length - 1];
      for (let i = 0; i < layouts.length; i++) {
        const l = layouts[i];
        if (probeScroll < l.top + l.height) {
          target = l;
          break;
        }
      }
      const pageNumber = clamp(target.pageNumber, 1, total);
      const runtime = registry.get(pageNumber);
      let offset = edge === "bottom" ? 0 : 0;
      if (runtime && runtime.textModel.chars > 0) {
        const pageRect = runtime.pageEl.getBoundingClientRect();
        const probeX = pageRect.left + Math.min(26, Math.max(4, pageRect.width / 3));
        const probeY = clamp(
          probeClientY,
          pageRect.top + 1,
          pageRect.bottom - 1,
        );
        const found = findAnchorOffsetAtPointInPage(runtime, probeX, probeY);
        if (found !== null) {
          offset = clamp(found, 0, runtime.textModel.chars);
        }
      }
      if (edge === "bottom" && offset === 0) {
        const model = sessionRef.current.getCachedPageText(pageNumber);
        if (model) offset = model.chars;
      }
      return { page: pageNumber, offset };
    },
    [registry, scrollElRef],
  );

  // Handle scroll in scrolled mode
  useEffect(() => {
    const el = scrollElRef.current;
    if (!el) return;
    const handleScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const nextTop = el.scrollTop;
        setScrollTopState(nextTop);
        if (modeRef.current !== "scrolled") return;
        const anchor = computeScrolledAnchor("top");
        currentAnchorRef.current = anchor;
        emitPosition(anchor);
      });
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [computeScrolledAnchor, emitPosition, scrollElRef]);

  // Reset page scroll position when paged page or reading mode changes.
  // Do not reset on zoom/layout-only changes; zoom handling preserves focus.
  const lastPageResetKeyRef = useRef<string>("");
  useEffect(() => {
    if (readingMode !== "paginated") {
      lastPageResetKeyRef.current = "";
      return;
    }
    const el = scrollElRef.current;
    if (!el) return;
    const resetKey = `${readingMode}:${currentPage}`;
    if (resetKey === lastPageResetKeyRef.current) return;
    const layout = layoutResult.layouts[0];
    if (!layout) return;
    lastPageResetKeyRef.current = resetKey;
    const centerMode = pageResetPendingRef.current === currentPage;
    pageResetPendingRef.current = null;
    if (centerMode) {
      // handled by goToAnchor
      return;
    }
    el.scrollTop = 0;
    const overflowX = Math.max(0, layout.width - el.clientWidth);
    el.scrollLeft = overflowX > 0 ? Math.round(overflowX / 2) : 0;
  }, [currentPage, layoutResult.layouts, readingMode, scrollElRef]);

  // Report position when entering paginated mode or changing current page
  useEffect(() => {
    if (readingMode !== "paginated") return;
    const anchor = { page: currentPage, offset: 0 };
    currentAnchorRef.current = anchor;
    emitPosition(anchor);
  }, [currentPage, emitPosition, readingMode]);

  // Re-resolve top anchor after runtime becomes ready (e.g. initial load / page swap)
  const onPageReadyRef = useRef(onPageReady);
  useEffect(() => {
    onPageReadyRef.current = onPageReady;
  }, [onPageReady]);
  const handlePageReady = useCallback(
    (pageNumber: number) => {
      onPageReadyRef.current?.(pageNumber);
      if (modeRef.current === "scrolled") {
        const anchor = computeScrolledAnchor("top");
        if (anchor.page === pageNumber) {
          emitPosition(anchor);
        }
      }
    },
    [computeScrolledAnchor, emitPosition],
  );

  const resolveAnchorTargetRect = useCallback(
    async (
      runtime: NonNullable<ReturnType<PdfPageRegistry["get"]>>,
      pageNumber: number,
      offset: number,
    ): Promise<DOMRect | null> => {
      const chars = runtime.textModel.chars;
      const decoded = decodePdfAnchorOffset(chars, offset);
      if (decoded.kind === "image") {
        const regions = await sessionRef.current
          .getPageImageRegions(pageNumber)
          .catch(() => []);
        const region = regions[decoded.imageIndex];
        if (!region) return null;
        return getPdfFixedImageClientRect(runtime, region);
      }
      if (chars <= 0) return null;
      const clampedOffset = clamp(decoded.offset, 0, Math.max(0, chars - 1));
      return getPdfRangeClientRect(
        runtime,
        clampedOffset,
        Math.min(chars, clampedOffset + 1),
      );
    },
    [],
  );

  const scrollWithinPagedPage = useCallback(
    async (pageNumber: number, offset: number) => {
      const el = scrollElRef.current;
      if (!el) return;
      const runtime = await waitForPageRuntime(pageNumber, 1200);
      if (!runtime || modeRef.current !== "paginated") return;
      const layout = layoutsRef.current[0];
      if (!layout) return;
      const overflowX = layout.width - el.clientWidth;
      const overflowY = layout.height - el.clientHeight;
      let nextLeft = overflowX > 0 ? Math.round(overflowX / 2) : 0;
      let nextTop = 0;
      if (offset > 0) {
        const rect = await resolveAnchorTargetRect(
          runtime,
          pageNumber,
          offset,
        );
        if (rect) {
          const elRect = el.getBoundingClientRect();
          if (overflowY > 0) {
            const relTop = rect.top - elRect.top;
            if (relTop < 8 || relTop > el.clientHeight * 0.55) {
              nextTop = clamp(
                el.scrollTop + relTop - 16,
                0,
                Math.max(0, overflowY),
              );
            }
          }
          if (overflowX > 0) {
            const relLeft = rect.left - elRect.left;
            if (relLeft < 8 || relLeft > el.clientWidth * 0.7) {
              nextLeft = clamp(
                el.scrollLeft + relLeft - 16,
                0,
                Math.max(0, overflowX),
              );
            }
          }
        }
      }
      el.scrollTo({ left: nextLeft, top: nextTop, behavior: "auto" });
    },
    [resolveAnchorTargetRect, scrollElRef, waitForPageRuntime],
  );

  const goToAnchorInternal = useCallback(
    async (rawAnchor: PdfPointAnchor): Promise<void> => {
      await waitForLayout();
      const total = Math.max(1, numPagesRef.current);
      const pageNumber = clamp(Math.round(rawAnchor.page), 1, total);
      const anchor: PdfPointAnchor = {
        page: pageNumber,
        offset: Math.max(0, Math.floor(rawAnchor.offset)),
      };

      if (modeRef.current === "paginated") {
        if (currentPageRef.current !== pageNumber) {
          pageResetPendingRef.current = pageNumber;
          currentPageRef.current = pageNumber;
          setCurrentPage(pageNumber);
          await waitForFrame();
          await waitForFrame();
        }
        await scrollWithinPagedPage(pageNumber, anchor.offset);
        currentAnchorRef.current = anchor;
        lastReportedKeyRef.current = "";
        emitPosition(anchor);
        return;
      }

      const el = scrollElRef.current;
      const layouts = layoutsRef.current;
      if (!el || layouts.length === 0) return;
      const layout = layouts[pageNumber - 1];
      if (!layout) return;
      el.scrollTop = Math.max(0, layout.top);
      setScrollTopState(el.scrollTop);
      await waitForFrame();
      if (anchor.offset > 0) {
        const runtime = await waitForPageRuntime(pageNumber, 900);
        if (runtime) {
          const rangeAnchor = await resolveAnchorTargetRect(
            runtime,
            pageNumber,
            anchor.offset,
          );
          if (rangeAnchor) {
            const elRect = el.getBoundingClientRect();
            const delta = rangeAnchor.top - elRect.top - 14;
            el.scrollTop = clamp(
              el.scrollTop + delta,
              0,
              Math.max(0, el.scrollHeight - el.clientHeight),
            );
            setScrollTopState(el.scrollTop);
          }
        }
      }
      await waitForFrame();
      currentAnchorRef.current = anchor;
      lastReportedKeyRef.current = "";
      emitPosition(anchor);
    },
    [
      emitPosition,
      resolveAnchorTargetRect,
      scrollElRef,
      waitForLayout,
      waitForPageRuntime,
      scrollWithinPagedPage,
    ],
  );

  const settleZoomFocus = useCallback(
    (settle: PdfZoomFocusSettle) => {
      const viewer = scrollElRef.current;
      if (!viewer) return;
      if (modeRef.current === "paginated") {
        const pageEl = viewer.querySelector<HTMLElement>(
          `[data-pdf-page-number="${settle.pageNumber}"]`,
        );
        if (!pageEl) return;
        const pageRect = pageEl.getBoundingClientRect();
        const currentX = pageRect.left + settle.fractionX * pageRect.width;
        const currentY = pageRect.top + settle.fractionY * pageRect.height;
        const maxLeft = Math.max(0, viewer.scrollWidth - viewer.clientWidth);
        const maxTop = Math.max(0, viewer.scrollHeight - viewer.clientHeight);
        viewer.scrollLeft = clamp(
          viewer.scrollLeft + (currentX - settle.clientX),
          0,
          maxLeft,
        );
        viewer.scrollTop = clamp(
          viewer.scrollTop + (currentY - settle.clientY),
          0,
          maxTop,
        );
        return;
      }
      const layouts = layoutsRef.current;
      const layout = layouts.find(
        (entry) => entry.pageNumber === settle.pageNumber,
      );
      if (!layout) return;
      const boxNow = boxRef.current;
      const maxWidth = layouts.reduce(
        (max, entry) => Math.max(max, entry.width),
        0,
      );
      const stageWidth = Math.max(boxNow.width, maxWidth + SCROLLED_PAD_X * 2);
      const pageLeft = (stageWidth - layout.width) / 2;
      const viewerRect = viewer.getBoundingClientRect();
      const contentX = pageLeft + settle.fractionX * layout.width;
      const contentY = layout.top + settle.fractionY * layout.height;
      const lastLayout = layouts[layouts.length - 1];
      const totalHeight = lastLayout
        ? lastLayout.top + lastLayout.height + SCROLLED_PAD_BOTTOM
        : 0;
      const maxLeft = Math.max(0, stageWidth - boxNow.width);
      const maxTop = Math.max(0, totalHeight - boxNow.height);
      const nextLeft = clamp(
        contentX - (settle.clientX - viewerRect.left),
        0,
        maxLeft,
      );
      const nextTop = clamp(
        contentY - (settle.clientY - viewerRect.top),
        0,
        maxTop,
      );
      viewer.scrollLeft = nextLeft;
      viewer.scrollTop = nextTop;
      setScrollTopState(nextTop);
    },
    [scrollElRef],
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
        await waitForLayout();
        const total = Math.max(1, numPagesRef.current);
        if (modeRef.current === "paginated") {
          const nextPage = clamp(
            currentPageRef.current + (dir === "next" ? 1 : -1),
            1,
            total,
          );
          if (nextPage === currentPageRef.current) return false;
          pageResetPendingRef.current = null;
          currentPageRef.current = nextPage;
          setCurrentPage(nextPage);
          await waitForFrame();
          await waitForFrame();
          await waitForPageRuntime(nextPage, 1200);
          return true;
        }
        const el = scrollElRef.current;
        const layouts = layoutsRef.current;
        if (!el || layouts.length === 0) return false;
        const anchor = computeScrolledAnchor("top");
        const currentIdx = anchor.page - 1;
        if (dir === "next") {
          if (currentIdx >= layouts.length - 1) {
            const atBottom =
              el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
            if (atBottom) return false;
          }
          const nextLayout = layouts[Math.min(layouts.length - 1, currentIdx + 1)];
          const nextTop = nextLayout.top;
          if (Math.abs(el.scrollTop - nextTop) < 4) return false;
          el.scrollTo({ top: nextTop, behavior: "smooth" });
          return true;
        }
        if (currentIdx <= 0) {
          if (el.scrollTop <= 4) return false;
          el.scrollTo({ top: 0, behavior: "smooth" });
          return true;
        }
        const prevTop = layouts[currentIdx - 1].top;
        el.scrollTo({ top: prevTop, behavior: "smooth" });
        return true;
      },
      canTurnPage: (dir) => {
        if (modeRef.current !== "paginated") return false;
        const target = currentPageRef.current + (dir === "next" ? 1 : -1);
        return target >= 1 && target <= Math.max(1, numPagesRef.current);
      },
      settleZoomFocus,
      getCurrentPage: () => {
        if (modeRef.current === "paginated") return currentPageRef.current;
        return currentAnchorRef.current.page;
      },
      getCurrentAnchor: () => {
        if (modeRef.current === "scrolled") {
          return computeScrolledAnchor("top");
        }
        return currentAnchorRef.current;
      },
      scrollByFraction: (fraction, smooth = true) => {
        if (modeRef.current !== "scrolled") return;
        const el = scrollElRef.current;
        if (!el) return;
        const delta = Math.round(el.clientHeight * fraction);
        el.scrollTo({ top: el.scrollTop + delta, behavior: smooth ? "smooth" : "auto" });
      },
      getPercentageForAnchor,
      isAtStart: () => {
        if (modeRef.current === "paginated") return currentPageRef.current <= 1;
        const anchor = computeScrolledAnchor("top");
        return anchor.page === 1 && anchor.offset === 0;
      },
      isAtEnd: () => {
        const el = scrollElRef.current;
        if (modeRef.current === "paginated") {
          return currentPageRef.current >= numPagesRef.current;
        }
        if (!el) return true;
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      },
    }),
    [
      computeScrolledAnchor,
      getPercentageForAnchor,
      goToAnchorInternal,
      scrollElRef,
      settleZoomFocus,
      waitForLayout,
      waitForPageRuntime,
    ],
  );

  useLayoutEffect(() => {
    apiRef.current = handle;
    return () => {
      if (apiRef.current === handle) apiRef.current = null;
    };
  }, [apiRef, handle]);

  const pagedLayout = layoutResult.layouts[0];
  const pagedOverflowY = pagedLayout
    ? Math.max(0, pagedLayout.height + PAGED_PAD * 2 - box.height)
    : 0;
  const scrolledMaxWidth = layoutResult.scrolled
    ? layoutResult.layouts.reduce((max, l) => Math.max(max, l.width), 0) +
      SCROLLED_PAD_X * 2
    : 0;

  const scrolledLayouts = layoutResult.scrolled ? layoutResult.layouts : [];
  const rangeStart = scrolledRenderRange.start;
  const rangeEnd = scrolledRenderRange.end;
  const renderedLayouts = scrolledLayouts.slice(rangeStart, rangeEnd + 1);
  const topSpacer = renderedLayouts.length > 0 ? renderedLayouts[0].top : 0;
  const consumedHeight = renderedLayouts.reduce(
    (sum, layout) => sum + layout.height + SCROLLED_GAP,
    0,
  );
  const bottomSpacer = Math.max(
    0,
    layoutResult.totalHeight - topSpacer - consumedHeight,
  );

  const getPageTts = (pageNumber: number): PdfTtsHighlight | null => {
    if (!ttsHighlight || ttsHighlight.page !== pageNumber) return null;
    return ttsHighlight;
  };

  return (
    <div
      ref={scrollElRef}
      className={`neo-pdf-viewer${
        readingMode === "paginated" ? " neo-pdf-viewer--paginated" : ""
      }`}
      onContextMenu={(event) => event.preventDefault()}
    >
      {readingMode === "paginated" ? (
        pagedLayout ? (
          <div
            className="neo-pdf-stage neo-pdf-stage--paginated"
            style={{
              width: `${Math.max(box.width, pagedLayout.width + PAGED_PAD * 2)}px`,
              minHeight: `${Math.max(box.height, pagedLayout.height + PAGED_PAD * 2)}px`,
              padding: `${PAGED_PAD}px`,
              justifyContent: pagedOverflowY > 0 ? "flex-start" : "center",
              alignItems: "center",
              boxSizing: "border-box",
            }}
          >
            <PdfPageView
              key={pagedLayout.pageNumber}
              session={session}
              pageNumber={pagedLayout.pageNumber}
              width={pagedLayout.width}
              height={pagedLayout.height}
              scaleFactor={pagedLayout.scaleFactor}
              registry={registry}
              highlightSegments={highlightSegmentsByPage.get(pagedLayout.pageNumber) ?? []}
              ttsHighlight={getPageTts(pagedLayout.pageNumber)}
              onPageReady={handlePageReady}
              onLinkClick={onLinkClick}
            />
          </div>
        ) : null
      ) : (
        <div
          className="neo-pdf-stage"
          style={{
            width:
              scrolledMaxWidth > box.width
                ? `${scrolledMaxWidth}px`
                : "100%",
            minWidth: "100%",
            minHeight: `${layoutResult.totalHeight}px`,
          }}
        >
          {renderedLayouts.length > 0 && topSpacer > 0 && (
            <div style={{ height: `${topSpacer}px`, width: "100%", flex: "none" }} />
          )}
          {renderedLayouts.map((layout) => (
            <div
              key={layout.pageNumber}
              style={{
                width: `${layout.width}px`,
                flex: "none",
                marginBottom: `${SCROLLED_GAP}px`,
              }}
            >
              <PdfPageView
                session={session}
                pageNumber={layout.pageNumber}
                width={layout.width}
                height={layout.height}
                scaleFactor={layout.scaleFactor}
                registry={registry}
                highlightSegments={highlightSegmentsByPage.get(layout.pageNumber) ?? []}
                ttsHighlight={getPageTts(layout.pageNumber)}
                onPageReady={handlePageReady}
                onLinkClick={onLinkClick}
              />
            </div>
          ))}
          {renderedLayouts.length > 0 && bottomSpacer > 0 && (
            <div style={{ height: `${bottomSpacer}px`, width: "100%", flex: "none" }} />
          )}
        </div>
      )}
    </div>
  );
}
