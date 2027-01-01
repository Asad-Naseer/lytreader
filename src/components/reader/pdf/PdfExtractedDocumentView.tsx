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
import localforage from "localforage";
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
import type { PdfPageRegistry, PdfPageRuntime } from "./pdfPageRuntime";
import {
  findAnchorOffsetAtPointInPage,
  getPdfDomPointForOffset,
  getPdfPageRectForOffsets,
  getPdfRangeClientRect,
} from "./pdfPageRuntime";
import { getPdfAnchorPercentage } from "./pdfSelectionUtils";
import type { PdfTtsHighlight } from "./usePdfReadAloud";
import { getPdfExtractedImageElementRect } from "./pdfReadAloudGeometry";
import { PAGINATED_MAX_WIDTH_CSS } from "../readerLayoutPolicy";
import PdfExtractedPage from "./PdfExtractedPage";
import { freezePagedView } from "./pdfPagedViewFreeze";
import {
  getPdfFrontMatterLayout,
  preloadPdfFrontMatterPages,
} from "./pdfExtractedFrontMatter";
import {
  decodePdfAnchorOffset,
  encodePdfImageAnchor,
  getPdfPagedColumnForRect,
  getPdfPagedLayoutGeometry,
  getPdfPagedLineHeight,
  getPdfPagedViewSnapshotKey,
  getPdfScrolledViewSnapshotKey,
  isPdfPagedViewSnapshot,
  isPdfScrolledViewSnapshot,
  isSamePdfPointAnchor,
  PDF_PAGED_PAD_BOTTOM,
  PDF_PAGED_PAD_TOP,
  type PdfPagedViewSnapshot,
  type PdfScrolledViewSnapshot,
} from "./pdfExtractedPagedLayout";

type TextCheckStatus = "checking" | "hasText" | "empty";

interface PdfExtractedDocumentViewProps {
  bookId: string;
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

const EXTRACTED_PAGE_HEIGHT_ESTIMATE = 720;
const PAGED_WINDOW_BEHIND = 2;
const PAGED_WINDOW_AHEAD = 5;
const PAGED_WINDOW_SIZE = PAGED_WINDOW_BEHIND + PAGED_WINDOW_AHEAD + 1;
const PAGED_EXTEND_BATCH = 4;
const PAGED_TRIM_WINDOW_SIZE = PAGED_WINDOW_SIZE + PAGED_EXTEND_BATCH * 2;
const PAGED_RESTORE_TIMEOUT_MS = 15000;
const PAGED_NAV_TIMEOUT_MS = 8000;
const PAGED_HISTORY_LIMIT = 40;
const MAX_PAGE_TOP_PADDING = 200;
const MAX_PAGE_TOP_MARGIN = 4096;
const PAGED_PHASE_MATCH_EPSILON = 0.2;

const getDefaultPageTopPadding = (pageNumber: number): number =>
  pageNumber === 1 ? 4 : 42;

const waitFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

const waitAnimationFrames = async (count = 2): Promise<void> => {
  for (let i = 0; i < count; i++) await waitFrame();
};

const findParagraphAnchorOffsetInColumn = (
  runtime: PdfPageRuntime,
  paragraph: HTMLElement,
  fragmentRect: DOMRect,
  colLeft: number,
  colRight: number,
  columnTop: number,
  columnBottom: number,
): number | null => {
  let best: { top: number; left: number; offset: number } | null = null;
  const spans = paragraph.querySelectorAll<HTMLElement>(
    "span[data-pdf-item-index]",
  );
  for (const span of spans) {
    const node = span.firstChild;
    const itemIndex = Number(span.dataset.pdfItemIndex);
    const item = runtime.textModel.items[itemIndex];
    if (!item || !node || node.nodeType !== Node.TEXT_NODE) continue;
    const textNode = node as Text;
    const range = span.ownerDocument.createRange();
    range.selectNodeContents(textNode);
    const lineRects = Array.from(range.getClientRects());
    for (const lineRect of lineRects) {
      if (lineRect.width <= 0.1 || lineRect.height <= 0.1) continue;
      if (lineRect.right <= colLeft - 1 || lineRect.left >= colRight + 1) {
        continue;
      }
      if (
        lineRect.bottom <= columnTop + 0.5 ||
        lineRect.top >= columnBottom - 0.5
      ) {
        continue;
      }
      if (
        lineRect.bottom <= fragmentRect.top - 2 ||
        lineRect.top >= fragmentRect.bottom + 2
      ) {
        continue;
      }
      let offset = item.start;
      if (lineRects.length > 1 && textNode.data.length > 0) {
        const charRange = span.ownerDocument.createRange();
        for (let i = 0; i < textNode.data.length; i++) {
          charRange.setStart(textNode, i);
          charRange.setEnd(textNode, i + 1);
          const charRect = charRange.getClientRects()[0];
          if (
            !charRect ||
            (charRect.width <= 0.05 && charRect.height <= 0.05)
          ) {
            continue;
          }
          if (
            charRect.right <= colLeft - 1 ||
            charRect.left >= colRight + 1
          ) {
            continue;
          }
          if (
            charRect.bottom <= columnTop + 0.5 ||
            charRect.top >= columnBottom - 0.5
          ) {
            continue;
          }
          if (
            Math.abs(charRect.top - lineRect.top) <=
            Math.max(2, lineRect.height * 0.5)
          ) {
            offset = Math.max(
              item.start,
              Math.min(Math.max(item.start, item.end - 1), item.start + i),
            );
            break;
          }
        }
      }
      const candidateTop = Math.max(lineRect.top, columnTop);
      if (
        !best ||
        candidateTop < best.top - 0.5 ||
        (Math.abs(candidateTop - best.top) <= 0.5 &&
          lineRect.left < best.left)
      ) {
        best = { top: candidateTop, left: lineRect.left, offset };
      }
    }
  }
  return best ? best.offset : null;
};

const pushPagedHistory = (
  stack: PdfPagedViewSnapshot[],
  snapshot: PdfPagedViewSnapshot | null,
) => {
  if (!snapshot) return;
  stack.push({
    ...snapshot,
    anchor: { ...snapshot.anchor },
  });
  if (stack.length > PAGED_HISTORY_LIMIT) stack.shift();
};

const getFirstFragmentRect = (el: HTMLElement): DOMRect | null => {
  const rects = el.getClientRects();
  let first: DOMRect | null = null;
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i];
    if (rect.width <= 0.5 || rect.height <= 0.5) continue;
    if (
      !first ||
      rect.left < first.left - 0.5 ||
      (Math.abs(rect.left - first.left) <= 0.5 && rect.top < first.top)
    ) {
      first = rect;
    }
  }
  if (first) return first;
  const rect = el.getBoundingClientRect();
  return rect.width > 0.5 && rect.height > 0.5 ? rect : null;
};

const getPdfPageAnchorRect = (
  runtime: PdfPageRuntime,
  pageEl: HTMLElement,
  rawOffset: number,
): DOMRect | null => {
  const chars = runtime.textModel.chars;
  const decoded = decodePdfAnchorOffset(chars, rawOffset);
  if (chars <= 0) {
    return decoded.kind === "image"
      ? getPdfExtractedImageElementRect(pageEl, decoded.imageIndex)
      : null;
  }
  if (decoded.kind === "image") {
    return (
      getPdfExtractedImageElementRect(pageEl, decoded.imageIndex) ??
      getPdfExtractedImageElementRect(pageEl, 0)
    );
  }
  const base = Math.max(0, Math.min(chars - 1, Math.floor(decoded.offset)));
  const tryOffset = (index: number): DOMRect | null => {
    const rect = getPdfRangeClientRect(
      runtime,
      index,
      Math.min(chars, index + 1),
    );
    return rect && rect.width > 0.1 && rect.height > 0.1 ? rect : null;
  };
  const direct = tryOffset(base);
  if (direct) return direct;
  const flat = runtime.textModel.flatText;
  let forward = base;
  while (forward < chars && /\s/.test(flat[forward] ?? "")) forward += 1;
  if (forward < chars) {
    const found = tryOffset(forward);
    if (found) return found;
  }
  let backward = base;
  while (backward >= 0 && /\s/.test(flat[backward] ?? "")) backward -= 1;
  if (backward >= 0) {
    const found = tryOffset(backward);
    if (found) return found;
  }
  return null;
};

const createPdfAnchorRangeReader = (
  runtime: PdfPageRuntime,
  rawOffset: number,
): (() => DOMRect | null) | null => {
  const chars = runtime.textModel.chars;
  if (chars <= 0) return null;
  const decoded = decodePdfAnchorOffset(chars, rawOffset);
  if (decoded.kind !== "text") return null;
  const base = Math.max(0, Math.min(chars - 1, Math.floor(decoded.offset)));
  const doc = runtime.pageEl.ownerDocument;
  const readUnionRect = (range: Range): DOMRect | null => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    let found = false;
    try {
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        if (rect.width <= 0.1 || rect.height <= 0.1) continue;
        found = true;
        left = Math.min(left, rect.left);
        top = Math.min(top, rect.top);
        right = Math.max(right, rect.right);
        bottom = Math.max(bottom, rect.bottom);
      }
    } catch {
      return null;
    }
    if (!found) return null;
    return new DOMRect(
      left,
      top,
      Math.max(1, right - left),
      Math.max(1, bottom - top),
    );
  };
  const tryRange = (index: number): Range | null => {
    const start = getPdfDomPointForOffset(runtime, index, "start");
    const end = getPdfDomPointForOffset(runtime, index + 1, "end");
    if (!start || !end) return null;
    try {
      const range = doc.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return readUnionRect(range) ? range : null;
    } catch {
      return null;
    }
  };
  let range = tryRange(base);
  if (!range) {
    const flat = runtime.textModel.flatText;
    let forward = base;
    while (forward < chars && /\s/.test(flat[forward] ?? "")) forward += 1;
    if (forward < chars) range = tryRange(forward);
  }
  if (!range) {
    const flat = runtime.textModel.flatText;
    let backward = base;
    while (backward >= 0 && /\s/.test(flat[backward] ?? "")) backward -= 1;
    if (backward >= 0) range = tryRange(backward);
  }
  if (!range) return null;
  const activeRange = range;
  return () => readUnionRect(activeRange);
};

interface OverlayRectOptions {
  highlightKey?: string;
  borderBottom?: string;
  border?: string;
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
    if (options?.border) {
      div.style.border = options.border;
      div.style.boxSizing = "border-box";
    }
    fragment.appendChild(div);
  }
};

function PdfExtractedDocumentView({
  bookId,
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
  const pagedLineHeight = getPdfPagedLineHeight(textSizePercent);
  const trackRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const imageTtsOverlayRef = useRef<HTMLDivElement>(null);
  const [textStatus, setTextStatus] = useState<TextCheckStatus>("checking");
  const textStatusRef = useRef<TextCheckStatus>("checking");
  const [box, setBox] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const boxRef = useRef(box);
  boxRef.current = box;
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
  const [pagedPrefixHeight, setPagedPrefixHeightState] = useState(0);
  const pagedPrefixHeightRef = useRef(0);
  const [pagedPageTopPadding, setPagedPageTopPaddingState] = useState<
    Record<number, number>
  >({});
  const pagedPageTopPaddingRef = useRef<Record<number, number>>({});
  const [pagedPageTopMargin, setPagedPageTopMarginState] = useState<
    Record<number, number>
  >({});
  const pagedPageTopMarginRef = useRef<Record<number, number>>({});
  const pagedPagePhasesRef = useRef<Map<number, number>>(new Map());
  const rememberPagedPagePhasesRef = useRef<() => void>(() => {});
  const pagedFrontMatterBreakEndRef = useRef(0);
  const pagedFrontMatterEndRef = useRef(0);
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
  const pagedAlignModeRef = useRef<"page" | "anchor" | null>(null);
  const previousReadingModeRef = useRef<ReadingMode>(readingMode);
  const pendingPagedEntryFromScrolledRef = useRef(false);
  const pagedEntrySourceScrolledAnchorRef = useRef<PdfPointAnchor | null>(null);
  const pagedEntryDisplayedAnchorRef = useRef<PdfPointAnchor | null>(null);
  const pagedEntryNavigateFlagRef = useRef(false);
  const pendingScrolledRoundTripRef = useRef<{
    source: PdfPointAnchor;
    displayed: PdfPointAnchor;
  } | null>(null);
  const pinnedReapplyIdRef = useRef(0);
  const allowPinnedSyncReflowRef = useRef(false);
  const lastReportedKeyRef = useRef("");
  const scrollRafRef = useRef<number | null>(null);
  const isDoublePageRef = useRef(isDoublePage);
  isDoublePageRef.current = isDoublePage;
  const getColsPerSpread = useCallback(
    () =>
      readingModeRef.current === "paginated" && isDoublePageRef.current ? 2 : 1,
    [],
  );
  const layoutVersion = `${textSizePercent}:${textStatus}:${readingMode}${isDoublePage ? ":double" : ""}`;
  const navTokenRef = useRef(0);
  const navigationInFlightRef = useRef(false);
  const pagedTurnChainRef = useRef<Promise<boolean>>(Promise.resolve(false));
  const pagedTurnEpochRef = useRef(0);
  const snapshotKey = bookId ? getPdfPagedViewSnapshotKey(bookId) : "";
  const scrolledSnapshotKey = bookId
    ? getPdfScrolledViewSnapshotKey(bookId)
    : "";
  const pagedSnapshotRef = useRef<PdfPagedViewSnapshot | null>(null);
  const snapshotLoadRef = useRef<{
    key: string;
    promise: Promise<PdfPagedViewSnapshot | null>;
  } | null>(null);
  const snapshotWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastSnapshotJsonRef = useRef("");
  const scrolledSnapshotRef = useRef<PdfScrolledViewSnapshot | null>(null);
  const scrolledSnapshotLoadRef = useRef<{
    key: string;
    promise: Promise<PdfScrolledViewSnapshot | null>;
  } | null>(null);
  const scrolledSnapshotWriteChainRef = useRef<Promise<void>>(
    Promise.resolve(),
  );
  const lastScrolledSnapshotJsonRef = useRef("");
  const pendingScrolledSnapshotRef = useRef<PdfScrolledViewSnapshot | null>(
    null,
  );
  const scrolledSnapshotSaveTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const scrolledJumpSeqRef = useRef(0);
  const scrolledJumpStartedRef = useRef(false);
  const pagedBackStackRef = useRef<PdfPagedViewSnapshot[]>([]);
  const pagedForwardStackRef = useRef<PdfPagedViewSnapshot[]>([]);

  useLayoutEffect(() => {
    if (previousReadingModeRef.current !== readingMode) {
      const previousMode = previousReadingModeRef.current;
      previousReadingModeRef.current = readingMode;
      if (previousMode === "scrolled" && readingMode === "paginated") {
        pendingPagedEntryFromScrolledRef.current = true;
        pendingScrolledRoundTripRef.current = null;
      } else if (previousMode === "paginated" && readingMode === "scrolled") {
        const source = pagedEntrySourceScrolledAnchorRef.current;
        const displayed = pagedEntryDisplayedAnchorRef.current;
        pendingScrolledRoundTripRef.current =
          source && displayed && !pagedEntryNavigateFlagRef.current
            ? { source: { ...source }, displayed: { ...displayed } }
            : null;
        pagedEntrySourceScrolledAnchorRef.current = null;
        pagedEntryDisplayedAnchorRef.current = null;
        pagedEntryNavigateFlagRef.current = false;
        pendingPagedEntryFromScrolledRef.current = false;
      }
    }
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
    pagedPrefixHeightRef.current = 0;
    setPagedPrefixHeightState(0);
    pagedPageTopPaddingRef.current = {};
    setPagedPageTopPaddingState({});
    pagedPageTopMarginRef.current = {};
    setPagedPageTopMarginState({});
    pagedPagePhasesRef.current.clear();
    pendingPagedEntryFromScrolledRef.current = false;
    pagedEntrySourceScrolledAnchorRef.current = null;
    pagedEntryDisplayedAnchorRef.current = null;
    pagedEntryNavigateFlagRef.current = false;
    pendingScrolledRoundTripRef.current = null;
    const initialEnd = Math.min(total, 4);
    const initialRange = { start: 1, end: Math.max(1, initialEnd) };
    scrollRangeRef.current = initialRange;
    setScrollRange(initialRange);
    pageCountRef.current = 1;
    setPageCount(1);
    pinnedPagedAnchorRef.current = null;
    navTokenRef.current += 1;
    pagedTurnEpochRef.current += 1;
    pagedTurnChainRef.current = Promise.resolve(false);
    navigationInFlightRef.current = false;
    pagedSnapshotRef.current = null;
    snapshotLoadRef.current = null;
    lastSnapshotJsonRef.current = "";
    scrolledSnapshotRef.current = null;
    scrolledSnapshotLoadRef.current = null;
    lastScrolledSnapshotJsonRef.current = "";
    pendingScrolledSnapshotRef.current = null;
    scrolledJumpSeqRef.current += 1;
    scrolledJumpStartedRef.current = false;
    if (scrolledSnapshotSaveTimerRef.current !== null) {
      clearTimeout(scrolledSnapshotSaveTimerRef.current);
      scrolledSnapshotSaveTimerRef.current = null;
    }
    pagedBackStackRef.current = [];
    pagedForwardStackRef.current = [];
    setHeightVersion((version) => version + 1);
  }, [bookId, numPages, session]);

  // History snapshots depend on exact layout geometry; discard them whenever
  // the page box or typography changes.
  useEffect(() => {
    pagedBackStackRef.current = [];
    pagedForwardStackRef.current = [];
    pagedPageTopPaddingRef.current = {};
    setPagedPageTopPaddingState({});
    pagedPageTopMarginRef.current = {};
    setPagedPageTopMarginState({});
  }, [box.height, box.width, isDoublePage, readingMode, textSizePercent]);

  // Page phases only depend on paginated geometry, not on the active reading
  // mode. Keep them across scrolled/paginated toggles so returning to paged
  // mode can restore the original column breaks instead of restarting pages
  // at the top of a column.
  useEffect(() => {
    pagedPagePhasesRef.current.clear();
  }, [box.height, box.width, isDoublePage, textSizePercent]);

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
            await preloadPdfFrontMatterPages(session, total);
            if (cancelled) return;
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

  const pagedFrontMatterLayout = useMemo(() => {
    if (
      textStatus !== "hasText" ||
      numPages <= 0 ||
      box.width <= 0 ||
      box.height <= 0
    ) {
      return { columnBreakEnd: 0, frontMatterEnd: 0 };
    }
    return getPdfFrontMatterLayout(
      session,
      numPages,
      box.width,
      box.height,
      isDoublePage ? 2 : 1,
      textSizePercent,
      pagedLineHeight,
    );
  }, [
    box.height,
    box.width,
    isDoublePage,
    numPages,
    pagedLineHeight,
    session,
    textSizePercent,
    textStatus,
  ]);
  pagedFrontMatterBreakEndRef.current =
    pagedFrontMatterLayout.columnBreakEnd;
  pagedFrontMatterEndRef.current = pagedFrontMatterLayout.frontMatterEnd;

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

  const loadPagedSnapshot = useCallback((): Promise<PdfPagedViewSnapshot | null> => {
    if (!snapshotKey) return Promise.resolve(null);
    if (pagedSnapshotRef.current) return Promise.resolve(pagedSnapshotRef.current);
    if (snapshotLoadRef.current?.key === snapshotKey) {
      return snapshotLoadRef.current.promise;
    }
    const promise = localforage
      .getItem<PdfPagedViewSnapshot>(snapshotKey)
      .then((value) => {
        if (isPdfPagedViewSnapshot(value)) {
          if (!pagedSnapshotRef.current) pagedSnapshotRef.current = value;
          return pagedSnapshotRef.current;
        }
        return pagedSnapshotRef.current;
      })
      .catch(() => pagedSnapshotRef.current);
    snapshotLoadRef.current = { key: snapshotKey, promise };
    return promise;
  }, [snapshotKey]);

  const capturePagedViewSnapshot = useCallback(
    (anchor?: PdfPointAnchor | null): PdfPagedViewSnapshot | null => {
      if (
        readingModeRef.current !== "paginated" ||
        textStatusRef.current !== "hasText"
      ) {
        return null;
      }
      const viewer = scrollElRef.current;
      if (!viewer) return null;
      const width = Math.round(viewer.clientWidth);
      const height = Math.round(viewer.clientHeight);
      if (width <= 0 || height <= 0) return null;
      const targetAnchor = anchor ?? currentAnchorRef.current;
      const cols = getColsPerSpread();
      const geometry = getPdfPagedLayoutGeometry(width, height, cols, pagedLineHeight);
      const maxColumn = Math.max(0, pageCountRef.current - 1);
      const leftColumn = clamp(
        Math.round(viewer.scrollLeft / Math.max(1, geometry.advance)),
        0,
        maxColumn,
      );
      const range = pagedRangeRef.current;
      rememberPagedPagePhasesRef.current();
      const pagePhases: Record<string, number> = {};
      for (const [page, phase] of pagedPagePhasesRef.current) {
        if (
          Number.isFinite(page) &&
          page >= 1 &&
          Number.isFinite(phase) &&
          phase >= 0
        ) {
          pagePhases[String(Math.round(page))] =
            Math.round(phase * 100) / 100;
        }
      }
      const pageTopPadding: Record<string, number> = {};
      for (const [page, padding] of Object.entries(
        pagedPageTopPaddingRef.current,
      )) {
        if (
          Number.isFinite(Number(page)) &&
          Number(page) >= 1 &&
          Number.isFinite(padding) &&
          padding >= 0 &&
          padding <= MAX_PAGE_TOP_PADDING
        ) {
          pageTopPadding[String(Math.round(Number(page)))] =
            Math.round(padding * 100) / 100;
        }
      }
      const pageTopMargin: Record<string, number> = {};
      for (const [page, margin] of Object.entries(
        pagedPageTopMarginRef.current,
      )) {
        if (
          Number.isFinite(Number(page)) &&
          Number(page) >= 1 &&
          Number.isFinite(margin) &&
          margin >= -MAX_PAGE_TOP_MARGIN &&
          margin <= MAX_PAGE_TOP_MARGIN
        ) {
          pageTopMargin[String(Math.round(Number(page)))] =
            Math.round(margin * 100) / 100;
        }
      }
      return {
        version: 1,
        anchor: { page: targetAnchor.page, offset: targetAnchor.offset },
        rangeStart: range.start,
        rangeEnd: range.end,
        leftColumn,
        cols,
        width,
        height,
        textSizePercent,
        prefixHeight: pagedPrefixHeightRef.current,
        pagePhases:
          Object.keys(pagePhases).length > 0 ? pagePhases : undefined,
        pageTopPadding:
          Object.keys(pageTopPadding).length > 0
            ? pageTopPadding
            : undefined,
        pageTopMargin:
          Object.keys(pageTopMargin).length > 0
            ? pageTopMargin
            : undefined,
      };
    },
    [getColsPerSpread, pagedLineHeight, scrollElRef, textSizePercent],
  );

  const savePagedSnapshot = useCallback(
    (anchor?: PdfPointAnchor | null) => {
      if (!snapshotKey) return;
      const snapshot = capturePagedViewSnapshot(anchor);
      if (!snapshot) return;
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastSnapshotJsonRef.current) return;
      lastSnapshotJsonRef.current = serialized;
      pagedSnapshotRef.current = snapshot;
      snapshotWriteChainRef.current = snapshotWriteChainRef.current
        .catch(() => {})
        .then(() => localforage.setItem(snapshotKey, snapshot))
        .then(() => undefined)
        .catch(() => {});
    },
    [capturePagedViewSnapshot, snapshotKey],
  );

  const savePagedSnapshotRef = useRef(savePagedSnapshot);
  savePagedSnapshotRef.current = savePagedSnapshot;
  useEffect(
    () => () => {
      if (readingModeRef.current === "paginated") {
        rememberPagedPagePhasesRef.current();
        savePagedSnapshotRef.current(currentAnchorRef.current);
      }
    },
    [],
  );

  const loadScrolledSnapshot =
    useCallback((): Promise<PdfScrolledViewSnapshot | null> => {
      if (!scrolledSnapshotKey) return Promise.resolve(null);
      if (scrolledSnapshotRef.current) {
        return Promise.resolve(scrolledSnapshotRef.current);
      }
      if (scrolledSnapshotLoadRef.current?.key === scrolledSnapshotKey) {
        return scrolledSnapshotLoadRef.current.promise;
      }
      const promise = localforage
        .getItem<PdfScrolledViewSnapshot>(scrolledSnapshotKey)
        .then((value) => {
          if (isPdfScrolledViewSnapshot(value)) {
            if (!scrolledSnapshotRef.current) {
              scrolledSnapshotRef.current = value;
            }
            return scrolledSnapshotRef.current;
          }
          return scrolledSnapshotRef.current;
        })
        .catch(() => scrolledSnapshotRef.current);
      scrolledSnapshotLoadRef.current = {
        key: scrolledSnapshotKey,
        promise,
      };
      return promise;
    }, [scrolledSnapshotKey]);

  const captureScrolledViewSnapshot = useCallback(
    (anchor?: PdfPointAnchor | null): PdfScrolledViewSnapshot | null => {
      if (
        readingModeRef.current !== "scrolled" ||
        textStatusRef.current !== "hasText"
      ) {
        return null;
      }
      const viewer = scrollElRef.current;
      if (!viewer) return null;
      const width = Math.round(viewer.clientWidth);
      const height = Math.round(viewer.clientHeight);
      if (width <= 0 || height <= 0) return null;
      const targetAnchor = anchor ?? currentAnchorRef.current;
      const range = scrollRangeRef.current;
      const pageHeights: Record<string, number> = {};
      for (const [page, h] of pageHeightsRef.current) {
        if (Number.isFinite(page) && Number.isFinite(h) && h > 0) {
          pageHeights[String(Math.round(page))] = h;
        }
      }
      return {
        version: 1,
        anchor: { page: targetAnchor.page, offset: targetAnchor.offset },
        scrollTop: Math.max(0, viewer.scrollTop),
        rangeStart: range.start,
        rangeEnd: range.end,
        width,
        height,
        textSizePercent,
        pageHeights,
      };
    },
    [scrollElRef, textSizePercent],
  );

  const writeScrolledSnapshot = useCallback(
    (snapshot: PdfScrolledViewSnapshot) => {
      if (!scrolledSnapshotKey) return;
      const serialized = JSON.stringify(snapshot);
      scrolledSnapshotRef.current = snapshot;
      if (serialized === lastScrolledSnapshotJsonRef.current) return;
      lastScrolledSnapshotJsonRef.current = serialized;
      scrolledSnapshotWriteChainRef.current =
        scrolledSnapshotWriteChainRef.current
          .catch(() => {})
          .then(() => localforage.setItem(scrolledSnapshotKey, snapshot))
          .then(() => undefined)
          .catch(() => {});
    },
    [scrolledSnapshotKey],
  );

  const saveScrolledSnapshot = useCallback(
    (anchor?: PdfPointAnchor | null) => {
      if (!scrolledSnapshotKey) return;
      if (!scrolledJumpStartedRef.current) return;
      const snapshot = captureScrolledViewSnapshot(anchor);
      if (!snapshot) return;
      pendingScrolledSnapshotRef.current = null;
      writeScrolledSnapshot(snapshot);
    },
    [captureScrolledViewSnapshot, scrolledSnapshotKey, writeScrolledSnapshot],
  );

  const scheduleScrolledSnapshotSave = useCallback(
    (delay = 160) => {
      if (!scrolledSnapshotKey) return;
      if (!scrolledJumpStartedRef.current) return;
      if (
        readingModeRef.current !== "scrolled" ||
        jumpInProgressRef.current !== null
      ) {
        return;
      }
      const snapshot = captureScrolledViewSnapshot(currentAnchorRef.current);
      if (!snapshot) return;
      scrolledSnapshotRef.current = snapshot;
      pendingScrolledSnapshotRef.current = snapshot;
      if (scrolledSnapshotSaveTimerRef.current !== null) {
        clearTimeout(scrolledSnapshotSaveTimerRef.current);
      }
      scrolledSnapshotSaveTimerRef.current = setTimeout(() => {
        scrolledSnapshotSaveTimerRef.current = null;
        const pending = pendingScrolledSnapshotRef.current;
        pendingScrolledSnapshotRef.current = null;
        if (!pending) return;
        if (readingModeRef.current !== "scrolled") return;
        if (jumpInProgressRef.current !== null) return;
        writeScrolledSnapshot(pending);
      }, delay);
    },
    [
      captureScrolledViewSnapshot,
      scrolledSnapshotKey,
      writeScrolledSnapshot,
    ],
  );

  const writeScrolledSnapshotRef = useRef(writeScrolledSnapshot);
  writeScrolledSnapshotRef.current = writeScrolledSnapshot;

  useEffect(
    () => () => {
      if (scrolledSnapshotSaveTimerRef.current !== null) {
        clearTimeout(scrolledSnapshotSaveTimerRef.current);
        scrolledSnapshotSaveTimerRef.current = null;
      }
      const pending =
        pendingScrolledSnapshotRef.current ?? scrolledSnapshotRef.current;
      pendingScrolledSnapshotRef.current = null;
      if (pending && scrolledJumpStartedRef.current) {
        writeScrolledSnapshotRef.current(pending);
      }
    },
    [],
  );

  const seedScrolledPageHeights = useCallback(
    (heights: Record<string, number>) => {
      const next = new Map<number, number>();
      for (const [key, value] of Object.entries(heights)) {
        const page = Number(key);
        if (
          Number.isFinite(page) &&
          page >= 1 &&
          Number.isFinite(value) &&
          value > 0
        ) {
          next.set(Math.round(page), value);
        }
      }
      pageHeightsRef.current = next;
      setHeightVersion((version) => version + 1);
    },
    [],
  );

  const computePagedAnchorForColumn = useCallback(
    (startColumn: number): PdfPointAnchor => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      if (!viewer || !track) return currentAnchorRef.current;
      const viewportWidth = Math.max(1, viewer.clientWidth);
      const viewportHeight = Math.max(1, viewer.clientHeight);
      const cols = getColsPerSpread();
      const geometry = getPdfPagedLayoutGeometry(
        viewportWidth,
        viewportHeight,
        cols,
        pagedLineHeight,
      );
      const totalColumns = Math.max(1, pageCountRef.current);
      const start = clamp(
        Math.round(startColumn),
        0,
        Math.max(0, totalColumns - 1),
      );
      const wantedEnd = Math.min(totalColumns, start + cols);
      const viewerRect = viewer.getBoundingClientRect();
      const trackRect = track.getBoundingClientRect();
      const columnTop = viewerRect.top + PDF_PAGED_PAD_TOP;
      const columnBottom = columnTop + geometry.contentHeight;
      type Candidate = {
        column: number;
        top: number;
        left: number;
        order: number;
        page: number;
        offset: number;
      };
      const candidates: Candidate[] = [];
      let order = 0;
      const addCandidate = (
        column: number,
        rect: DOMRect,
        page: number,
        offset: number,
      ) => {
        if (rect.width <= 0.5 || rect.height <= 0.5) return;
        if (rect.bottom <= columnTop + 0.5 || rect.top >= columnBottom - 0.5) {
          return;
        }
        const colLeft =
          trackRect.left + geometry.padX + column * geometry.advance;
        const colRight = colLeft + geometry.columnWidth;
        if (rect.right <= colLeft + 1 || rect.left >= colRight - 1) return;
        candidates.push({
          column,
          top: Math.max(rect.top, columnTop),
          left: rect.left,
          order: order++,
          page,
          offset,
        });
      };
      const runtimes = Array.from(registryRef.current.values());
      for (const runtime of runtimes) {
        const pageEl = runtime.pageEl;
        if (!pageEl?.isConnected) continue;
        const paragraphs = pageEl.querySelectorAll<HTMLElement>(
          ".neo-pdf-text-page__paragraph",
        );
        for (const paragraph of paragraphs) {
          const rects = paragraph.getClientRects();
          for (let i = 0; i < rects.length; i++) {
            const rect = rects[i];
            if (rect.width <= 0.5 || rect.height <= 0.5) continue;
            if (rect.bottom <= columnTop + 0.5 || rect.top >= columnBottom - 0.5) {
              continue;
            }
            const column = getPdfPagedColumnForRect(
              rect,
              trackRect,
              geometry,
              totalColumns,
            );
            if (column < start || column >= wantedEnd) continue;
            const colLeft =
              trackRect.left + geometry.padX + column * geometry.advance;
            const colRight = colLeft + geometry.columnWidth;
            if (rect.right <= colLeft + 1 || rect.left >= colRight - 1) {
              continue;
            }
            const probeX = clamp(
              Math.max(rect.left + 2, colLeft + 2),
              colLeft + 1,
              colRight - 1,
            );
            const probeY = clamp(
              rect.top + Math.min(10, Math.max(2, rect.height / 2)),
              columnTop + 1,
              columnBottom - 1,
            );
            const byPoint = findAnchorOffsetAtPointInPage(runtime, probeX, probeY);
            const byLine = findParagraphAnchorOffsetInColumn(
              runtime,
              paragraph,
              rect,
              colLeft,
              colRight,
              columnTop,
              columnBottom,
            );
            const offset = byLine ?? byPoint;
            if (offset === null) continue;
            addCandidate(column, rect, runtime.pageNumber, offset);
          }
        }
        const figures = Array.from(
          pageEl.querySelectorAll<HTMLElement>("[data-pdf-extracted-image]"),
        );
        for (let imageIndex = 0; imageIndex < figures.length; imageIndex++) {
          const figure = figures[imageIndex];
          const visual =
            figure.querySelector<HTMLElement>("img, button") ?? figure;
          const rect = visual.getBoundingClientRect();
          if (rect.width <= 0.5 || rect.height <= 0.5) continue;
          if (rect.bottom <= columnTop + 0.5 || rect.top >= columnBottom - 0.5) {
            continue;
          }
          const column = getPdfPagedColumnForRect(
            rect,
            trackRect,
            geometry,
            totalColumns,
          );
          if (column < start || column >= wantedEnd) continue;
          const encoded = encodePdfImageAnchor(
            runtime.pageNumber,
            runtime.textModel.chars,
            imageIndex,
          );
          addCandidate(column, rect, encoded.page, encoded.offset);
        }
      }
      if (candidates.length > 0) {
        candidates.sort(
          (a, b) =>
            a.column - b.column ||
            a.top - b.top ||
            a.left - b.left ||
            a.order - b.order,
        );
        const best = candidates[0];
        return { page: best.page, offset: best.offset };
      }
      // Fallback for columns whose visible page has no text or figure (for
      // example a blank/cover page): use the page section fragment itself so
      // the reported anchor never sticks to a stale page from before a turn.
      let pageFallback: { column: number; top: number; page: number } | null =
        null;
      const pageEls = viewer.querySelectorAll<HTMLElement>(
        "[data-pdf-text-page]",
      );
      for (const pageEl of pageEls) {
        const pageNumber = Number(pageEl.dataset.pdfPageNumber);
        if (!Number.isFinite(pageNumber)) continue;
        const rects = pageEl.getClientRects();
        for (let i = 0; i < rects.length; i++) {
          const rect = rects[i];
          if (rect.width <= 0.5 || rect.height <= 0.5) continue;
          if (rect.bottom <= columnTop + 0.5 || rect.top >= columnBottom - 0.5) {
            continue;
          }
          const column = getPdfPagedColumnForRect(
            rect,
            trackRect,
            geometry,
            totalColumns,
          );
          if (column < start || column >= wantedEnd) continue;
          const top = Math.max(rect.top, columnTop);
          if (
            !pageFallback ||
            column < pageFallback.column ||
            (column === pageFallback.column && top < pageFallback.top - 0.5)
          ) {
            pageFallback = { column, top, page: pageNumber };
          }
        }
      }
      if (pageFallback) return { page: pageFallback.page, offset: 0 };
      const fallbackPage = clamp(
        pagedPageRef.current || currentAnchorRef.current.page,
        1,
        Math.max(1, numPagesRef.current),
      );
      return { page: fallbackPage, offset: 0 };
    },
    [getColsPerSpread, pagedLineHeight, scrollElRef],
  );

  const computeTopAnchor = useCallback((): PdfPointAnchor => {
    const viewer = scrollElRef.current;
    if (!viewer) return currentAnchorRef.current;
    if (readingModeRef.current === "paginated") {
      const pageWidth = Math.max(1, viewer.clientWidth);
      const pageHeight = Math.max(1, viewer.clientHeight);
      const count = Math.max(1, pageCountRef.current);
      const cols = getColsPerSpread();
      const { advance } = getPdfPagedLayoutGeometry(
        pageWidth,
        pageHeight,
        cols,
      );
      const column = clamp(
        Math.round(viewer.scrollLeft / Math.max(1, advance)),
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
  }, [computePagedAnchorForColumn, getColsPerSpread, scrollElRef]);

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

  const setPagedPrefixHeight = useCallback(
    (nextHeight: number) => {
      const height = Number.isFinite(nextHeight)
        ? Math.max(0, Math.round(nextHeight * 100) / 100)
        : 0;
      if (Math.abs(height - pagedPrefixHeightRef.current) < 0.01) return;
      pagedPrefixHeightRef.current = height;
      setPagedPrefixHeightState(height);
    },
    [],
  );

  const applyPagedPrefixHeightNow = useCallback(
    (nextHeight: number) => {
      const height = Number.isFinite(nextHeight)
        ? Math.max(0, Math.round(nextHeight * 100) / 100)
        : 0;
      setPagedPrefixHeight(height);
      const prefixEl =
        scrollElRef.current?.querySelector<HTMLElement>(
          ".neo-pdf-text-paged-prefix",
        );
      if (prefixEl) prefixEl.style.height = `${height}px`;
      return height;
    },
    [scrollElRef, setPagedPrefixHeight],
  );

  const applyPagedPageTopStylesNow = useCallback(
    (
      paddingMap: Record<number, number>,
      marginMap: Record<number, number>,
    ) => {
      const viewer = scrollElRef.current;
      if (!viewer) return;
      const pageEls = viewer.querySelectorAll<HTMLElement>(
        "[data-pdf-text-page]",
      );
      for (let i = 0; i < pageEls.length; i++) {
        const el = pageEls[i];
        const pageNumber = Number(el.dataset.pdfPageNumber);
        const pad = paddingMap[pageNumber];
        el.style.paddingTop = pad === undefined ? "" : `${pad}px`;
        const margin = marginMap[pageNumber];
        el.style.marginTop = margin === undefined ? "" : `${margin}px`;
      }
    },
    [scrollElRef],
  );

  const setPagedPageTopPaddingMap = useCallback(
    (next: Record<number, number>) => {
      pagedPageTopPaddingRef.current = next;
      setPagedPageTopPaddingState(next);
    },
    [],
  );

  const setPagedPageTopMarginMap = useCallback(
    (next: Record<number, number>) => {
      pagedPageTopMarginRef.current = next;
      setPagedPageTopMarginState(next);
    },
    [],
  );

  const waitForPagedPrefixHeightApplied = useCallback(
    async (expected: number, token: number): Promise<boolean> => {
      const rounded = Math.round(expected * 100) / 100;
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        if (token !== navTokenRef.current) return false;
        const prefixEl = scrollElRef.current?.querySelector<HTMLElement>(
          ".neo-pdf-text-paged-prefix",
        );
        const applied = prefixEl
          ? parseFloat(prefixEl.style.height || "")
          : NaN;
        if (Number.isFinite(applied) && Math.abs(applied - rounded) <= 0.05) {
          return token === navTokenRef.current;
        }
        await waitFrame();
      }
      return false;
    },
    [scrollElRef],
  );

  const waitForPagedPageTopPadding = useCallback(
    async (
      expected: Record<number, number>,
      token: number,
    ): Promise<boolean> => {
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        if (token !== navTokenRef.current) return false;
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        const pageEls = viewer.querySelectorAll<HTMLElement>(
          "[data-pdf-text-page]",
        );
        let applied = true;
        for (let i = 0; i < pageEls.length; i++) {
          const el = pageEls[i];
          const pageNumber = Number(el.dataset.pdfPageNumber);
          const want = expected[pageNumber];
          const inline = el.style.paddingTop || "";
          if (want === undefined) {
            if (inline !== "") {
              applied = false;
              break;
            }
          } else {
            const value = parseFloat(inline);
            if (!Number.isFinite(value) || Math.abs(value - want) > 0.05) {
              applied = false;
              break;
            }
          }
        }
        if (applied) {
          return token === navTokenRef.current;
        }
        await waitFrame();
      }
      return false;
    },
    [scrollElRef],
  );

  const waitForPagedPageTopMargin = useCallback(
    async (
      expected: Record<number, number>,
      token: number,
    ): Promise<boolean> => {
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        if (token !== navTokenRef.current) return false;
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        const pageEls = viewer.querySelectorAll<HTMLElement>(
          "[data-pdf-text-page]",
        );
        let applied = true;
        for (let i = 0; i < pageEls.length; i++) {
          const el = pageEls[i];
          const pageNumber = Number(el.dataset.pdfPageNumber);
          const want = expected[pageNumber];
          const inline = el.style.marginTop || "";
          if (want === undefined) {
            if (inline !== "") {
              applied = false;
              break;
            }
          } else {
            const value = parseFloat(inline);
            if (!Number.isFinite(value) || Math.abs(value - want) > 0.05) {
              applied = false;
              break;
            }
          }
        }
        if (applied) {
          return token === navTokenRef.current;
        }
        await waitFrame();
      }
      return false;
    },
    [scrollElRef],
  );

  const getPagedColumnTop = useCallback((): number => {
    const viewer = scrollElRef.current;
    if (!viewer) return 0;
    return viewer.getBoundingClientRect().top + PDF_PAGED_PAD_TOP;
  }, [scrollElRef]);

  const getPagedContentHeight = useCallback((): number => {
    const viewer = scrollElRef.current;
    if (!viewer) return 1;
    return getPdfPagedLayoutGeometry(
      Math.max(1, viewer.clientWidth),
      Math.max(1, viewer.clientHeight),
      getColsPerSpread(),
      pagedLineHeight,
    ).contentHeight;
  }, [getColsPerSpread, pagedLineHeight, scrollElRef]);

  const getPageTopPhase = useCallback(
    (pageElement: HTMLElement | null): number | null => {
      if (!pageElement) return null;
      const rects = pageElement.getClientRects();
      // A page can span multiple columns. Its first fragment is the leftmost
      // column (not necessarily the one with the smallest top, because the
      // continuation in the next column starts at the column top).
      let firstRect: DOMRect | null = null;
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        if (rect.width <= 0.5 || rect.height <= 0.5) continue;
        if (
          !firstRect ||
          rect.left < firstRect.left - 0.5 ||
          (Math.abs(rect.left - firstRect.left) <= 0.5 &&
            rect.top < firstRect.top)
        ) {
          firstRect = rect;
        }
      }
      let top: number;
      if (!firstRect) {
        const rect = pageElement.getBoundingClientRect();
        if (rect.width <= 0.5 || rect.height <= 0.5) return null;
        top = rect.top;
      } else {
        top = firstRect.top;
      }
      const contentHeight = Math.max(1, getPagedContentHeight());
      const relative = top - getPagedColumnTop();
      const phase = ((relative % contentHeight) + contentHeight) % contentHeight;
      return Math.abs(phase - contentHeight) < 0.5 ? 0 : phase;
    },
    [getPagedColumnTop, getPagedContentHeight],
  );

  const getPreferredPagedPrefix = useCallback((pageNumber: number): number => {
    const page = Math.max(1, Math.round(pageNumber));
    if (page <= pagedFrontMatterBreakEndRef.current) return 0;
    return pagedPagePhasesRef.current.get(page) ?? 0;
  }, []);

  const rememberPagedPagePhases = useCallback(() => {
    const viewer = scrollElRef.current;
    if (!viewer) return;
    const pageEls = viewer.querySelectorAll<HTMLElement>(
      "[data-pdf-text-page]",
    );
    for (let i = 0; i < pageEls.length; i++) {
      const el = pageEls[i];
      const pageNumber = Number(el.dataset.pdfPageNumber);
      if (!Number.isFinite(pageNumber)) continue;
      const phase = getPageTopPhase(el);
      if (phase !== null) {
        pagedPagePhasesRef.current.set(pageNumber, phase);
      }
    }
  }, [getPageTopPhase, scrollElRef]);

  rememberPagedPagePhasesRef.current = rememberPagedPagePhases;

  const mergePagedSnapshotPagePhases = useCallback(
    (snapshot: PdfPagedViewSnapshot) => {
      if (!snapshot.pagePhases) return;
      const viewer = scrollElRef.current;
      if (!viewer) return;
      const width = Math.max(1, viewer.clientWidth);
      const height = Math.max(1, viewer.clientHeight);
      const cols = getColsPerSpread();
      if (
        Math.abs(width - snapshot.width) > 1 ||
        Math.abs(height - snapshot.height) > 1 ||
        snapshot.cols !== cols ||
        snapshot.textSizePercent !== textSizePercent
      ) {
        return;
      }
      for (const [key, value] of Object.entries(snapshot.pagePhases)) {
        const page = Number(key);
        if (
          Number.isFinite(page) &&
          page >= 1 &&
          Number.isFinite(value) &&
          value >= 0
        ) {
          pagedPagePhasesRef.current.set(Math.round(page), value);
        }
      }
    },
    [getColsPerSpread, scrollElRef, textSizePercent],
  );

  // Shift the paged column phase so the target anchor sits near the top of its
  // column instead of appearing wherever it happened to fall in the flow.
  // Page-start anchors align the page block (label + separator) to the column
  // top; mid-page anchors align the anchor line/image to the content top.
  const alignPagedAnchorToTop = useCallback(
    async (
      pageNumber: number,
      offset: number,
      token: number,
      timeoutMs = PAGED_NAV_TIMEOUT_MS,
    ): Promise<boolean> => {
      const viewer = scrollElRef.current;
      if (!viewer || readingModeRef.current !== "paginated") return false;
      const deadline = performance.now() + timeoutMs;
      const waitForReady = async () => {
        while (true) {
          if (token !== navTokenRef.current) return null;
          const width = Math.max(1, viewer.clientWidth);
          const height = Math.max(1, viewer.clientHeight);
          const runtime = registryRef.current.get(pageNumber);
          const pageEl =
            (runtime?.pageEl?.isConnected ? runtime.pageEl : null) ??
            viewer.querySelector<HTMLElement>(
              `[data-pdf-page-number="${pageNumber}"]`,
            );
          if (width > 0 && height > 0 && runtime && pageEl) {
            return { runtime, pageEl };
          }
          if (performance.now() >= deadline) return null;
          await waitFrame();
        }
      };
      const measurePhase = async () => {
        const ready = await waitForReady();
        if (!ready) return null;
        return getPageTopPhase(ready.pageEl);
      };
      const measureAnchorRel = async () => {
        const ready = await waitForReady();
        if (!ready) return null;
        const rect = getPdfPageAnchorRect(
          ready.runtime,
          ready.pageEl,
          offset,
        );
        if (!rect || rect.width <= 0.1 || rect.height <= 0.1) return null;
        const columnTop =
          viewer.getBoundingClientRect().top + PDF_PAGED_PAD_TOP;
        return rect.top - columnTop;
      };
      const applyPrefixHeight = async (next: number): Promise<boolean> => {
        if (token !== navTokenRef.current) return false;
        // Apply directly to the DOM before committing state so layout can be
        // measured immediately without waiting extra animation frames.
        applyPagedPrefixHeightNow(next);
        return token === navTokenRef.current;
      };

      pagedAlignModeRef.current = null;
      const ready = await waitForReady();
      if (!ready) return false;
      const contentHeight = Math.max(1, getPagedContentHeight());
      const lineHeight =
        parseFloat(
          stageRef.current
            ? window.getComputedStyle(stageRef.current).lineHeight
            : "",
        ) || 27;

      let alignPageBlock = offset <= 0;
      if (!alignPageBlock) {
        const anchorRect = getPdfPageAnchorRect(
          ready.runtime,
          ready.pageEl,
          offset,
        );
        const firstChild = ready.pageEl.querySelector<HTMLElement>(
          ".neo-pdf-text-page__content > *",
        );
        if (anchorRect && firstChild) {
          const firstRect = getFirstFragmentRect(firstChild);
          if (
            firstRect &&
            Math.abs(anchorRect.top - firstRect.top) <=
              Math.max(4, lineHeight * 0.6)
          ) {
            alignPageBlock = true;
          }
        }
      }
      pagedAlignModeRef.current = alignPageBlock ? "page" : "anchor";

      if (alignPageBlock) {
        const phase = await measurePhase();
        if (phase === null) return false;
        const normalized = Math.min(phase, contentHeight - phase);
        if (normalized <= 1) return true;
        const next =
          ((pagedPrefixHeightRef.current - phase) % contentHeight +
            contentHeight) %
          contentHeight;
        if (!(await applyPrefixHeight(next))) return false;
        // One correction pass handles fragmentation pushes at page headers.
        const after = await measurePhase();
        if (after === null) return false;
        const afterNormalized = Math.min(after, contentHeight - after);
        if (afterNormalized <= 1) return true;
        if (Math.abs(after - phase) > 2) {
          const retry =
            ((pagedPrefixHeightRef.current - after) % contentHeight +
              contentHeight) %
            contentHeight;
          return applyPrefixHeight(retry);
        }
        return token === navTokenRef.current;
      }

      let rel = await measureAnchorRel();
      if (rel === null) return false;
      const normalize = (value: number) =>
        ((value % contentHeight) + contentHeight) % contentHeight;
      let normRel = normalize(rel);
      if (normRel <= 12) return true;
      let bestPrefix = pagedPrefixHeightRef.current;
      let bestRel = normRel;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (token !== navTokenRef.current) return false;
        const currentPrefix = pagedPrefixHeightRef.current;
        const next =
          ((currentPrefix - normRel) % contentHeight + contentHeight) %
          contentHeight;
        if (Math.abs(next - currentPrefix) < 0.01) break;
        if (!(await applyPrefixHeight(next))) return false;
        const nextRel = await measureAnchorRel();
        if (nextRel === null) break;
        rel = nextRel;
        normRel = normalize(rel);
        const improved = normRel < bestRel - 0.5;
        if (improved) {
          bestRel = normRel;
          bestPrefix = next;
        }
        if (normRel <= 12) return true;
        if (!improved) break;
        // Fragmentation kept the anchor attached to its page header; accept
        // the stable position instead of oscillating between columns.
        if (attempt > 0) break;
      }
      if (Math.abs(bestPrefix - pagedPrefixHeightRef.current) > 0.01) {
        await applyPrefixHeight(bestPrefix);
      }
      return token === navTokenRef.current;
    },
    [
      applyPagedPrefixHeightNow,
      getPageTopPhase,
      getPagedContentHeight,
      scrollElRef,
    ],
  );

  const isPagedAnchorAtColumnTop = useCallback(
    (pageNumber: number, offset: number): boolean => {
      const viewer = scrollElRef.current;
      if (!viewer) return false;
      const runtime = registryRef.current.get(pageNumber);
      const pageEl =
        runtime?.pageEl?.isConnected
          ? runtime.pageEl
          : viewer.querySelector<HTMLElement>(
              `[data-pdf-page-number="${pageNumber}"]`,
            );
      const mode = pagedAlignModeRef.current;
      if (!runtime || !pageEl || !mode) return false;
      const contentHeight = Math.max(1, getPagedContentHeight());
      if (mode === "page") {
        const phase = getPageTopPhase(pageEl);
        if (phase === null) return false;
        return Math.min(phase, contentHeight - phase) <= 2;
      }
      const anchorRect = getPdfPageAnchorRect(runtime, pageEl, offset);
      if (!anchorRect) return false;
      const columnTop =
        viewer.getBoundingClientRect().top + PDF_PAGED_PAD_TOP;
      const rel = anchorRect.top - columnTop;
      const norm =
        ((rel % contentHeight) + contentHeight) % contentHeight;
      return Math.min(norm, contentHeight - norm) <= 8;
    },
    [getPageTopPhase, getPagedContentHeight, scrollElRef],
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
      timeoutMs = PAGED_NAV_TIMEOUT_MS,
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
        await waitFrame();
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

  const waitForPagedRangeRendered = useCallback(
    async (
      startPage: number,
      endPage: number,
      timeoutMs: number,
      token?: number,
    ): Promise<boolean> => {
      const viewer = scrollElRef.current;
      if (!viewer) return false;
      const deadline = performance.now() + timeoutMs;
      while (true) {
        if (token !== undefined && token !== navTokenRef.current) return false;
        const pages = viewer.querySelectorAll<HTMLElement>(
          "[data-pdf-text-page]",
        );
        if (pages.length === endPage - startPage + 1) {
          const first = Number(pages[0].dataset.pdfPageNumber);
          const last = Number(pages[pages.length - 1].dataset.pdfPageNumber);
          if (first === startPage && last === endPage) return true;
        }
        if (performance.now() >= deadline) return false;
        await waitFrame();
      }
    },
    [scrollElRef],
  );

  const waitForPagedRangeRuntimes = useCallback(
    async (
      startPage: number,
      endPage: number,
      timeoutMs: number,
      token?: number,
    ): Promise<boolean> => {
      const total = Math.max(1, numPagesRef.current);
      const start = clamp(startPage, 1, total);
      const end = clamp(endPage, start, total);
      const deadline = performance.now() + timeoutMs;
      while (true) {
        if (token !== undefined && token !== navTokenRef.current) return false;
        let ready = true;
        for (let page = start; page <= end; page++) {
          if (!registryRef.current.get(page)) {
            ready = false;
            break;
          }
        }
        if (ready) return true;
        if (performance.now() >= deadline) return false;
        await waitFrame();
      }
    },
    [],
  );

  // Measure the number of extracted paged columns after layout/content changes.
  const measurePagedColumns = useCallback((): number => {
    if (readingModeRef.current !== "paginated") return pageCountRef.current;
    const viewer = scrollElRef.current;
    const stage = stageRef.current;
    if (!viewer || !stage) return pageCountRef.current;
    const pageWidth = viewer.clientWidth;
    const pageHeight = viewer.clientHeight;
    if (pageWidth <= 0 || pageHeight <= 0) return pageCountRef.current;
    const cols = getColsPerSpread();
    const { gap, advance } = getPdfPagedLayoutGeometry(
      pageWidth,
      pageHeight,
      cols,
    );
    const rawWidth = stage.scrollWidth;
    if (rawWidth <= 0) return pageCountRef.current;
    const count = Math.max(
      1,
      Math.ceil((rawWidth + gap - 1) / Math.max(1, advance)),
    );
    if (count !== pageCountRef.current) {
      pageCountRef.current = count;
      // Widen/narrow the track immediately so callers can clamp or set
      // scrollLeft without waiting for React to commit the new page count.
      const track = trackRef.current;
      if (track) {
        const nextTrackWidth =
          Math.max(1, pageWidth) +
          Math.max(0, count - 1) * Math.max(1, advance);
        track.style.width = `${nextTrackWidth}px`;
      }
      setPageCount(count);
    }
    return count;
  }, [getColsPerSpread, scrollElRef]);

  const measurePagedColumnsSettled = useCallback(async (): Promise<number> => {
    // Track width is applied synchronously in measurePagedColumns, so callers
    // can clamp or set scrollLeft right after measuring.
    return Math.max(1, measurePagedColumns());
  }, [measurePagedColumns]);

  const computePagedColumnForAnchorNow = useCallback(
    (pageNumber: number, offset: number): number | null => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      if (!viewer || !track) return null;
      const pageWidth = Math.max(1, viewer.clientWidth);
      const pageHeight = Math.max(1, viewer.clientHeight);
      if (pageWidth <= 0 || pageHeight <= 0) return null;
      const runtime = registryRef.current.get(pageNumber);
      if (!runtime) return null;
      const rect = getPdfPageAnchorRect(runtime, runtime.pageEl, offset);
      if (!rect || rect.width <= 0.1 || rect.height <= 0.1) return null;
      const cols = getColsPerSpread();
      const geometry = getPdfPagedLayoutGeometry(
        pageWidth,
        pageHeight,
        cols,
      );
      const count = Math.max(1, pageCountRef.current);
      const trackRect = track.getBoundingClientRect();
      return getPdfPagedColumnForRect(rect, trackRect, geometry, count);
    },
    [getColsPerSpread, scrollElRef],
  );

  const extendPagedRangeForward = useCallback(
    async (
      extraPages = PAGED_EXTEND_BATCH,
      timeoutMs = PAGED_NAV_TIMEOUT_MS,
      token?: number,
    ): Promise<boolean> => {
      const total = Math.max(1, numPagesRef.current);
      const range = pagedRangeRef.current;
      const nextEnd = Math.min(total, range.end + extraPages);
      if (nextEnd <= range.end) return false;
      const next = { start: range.start, end: nextEnd };
      applyPagedRange(next);
      const rendered = await waitForPagedRangeRendered(
        next.start,
        next.end,
        timeoutMs,
        token,
      );
      if (!rendered) return false;
      const ready = await waitForPagedRangeRuntimes(
        range.end + 1,
        nextEnd,
        timeoutMs,
        token,
      );
      if (!ready) return false;
      measurePagedColumns();
      return true;
    },
    [
      applyPagedRange,
      measurePagedColumns,
      waitForPagedRangeRendered,
      waitForPagedRangeRuntimes,
    ],
  );

  const isLastPagedColumnFull = useCallback(
    (lastColumn: number): boolean => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      const stage = stageRef.current;
      if (!viewer || !track || !stage) return false;
      const viewportWidth = Math.max(1, viewer.clientWidth);
      const viewportHeight = Math.max(1, viewer.clientHeight);
      const geometry = getPdfPagedLayoutGeometry(
        viewportWidth,
        viewportHeight,
        getColsPerSpread(),
        pagedLineHeight,
      );
      const viewerRect = viewer.getBoundingClientRect();
      const trackRect = track.getBoundingClientRect();
      const colLeft =
        trackRect.left + geometry.padX + lastColumn * geometry.advance;
      const colRight = colLeft + geometry.columnWidth;
      const columnTop = viewerRect.top + PDF_PAGED_PAD_TOP;
      const columnBottom = columnTop + geometry.contentHeight;
      const lineHeight =
        parseFloat(window.getComputedStyle(stage).lineHeight) || 27;
      const pageEls = stage.querySelectorAll<HTMLElement>(
        "[data-pdf-text-page]",
      );
      for (let i = pageEls.length - 1; i >= 0; i--) {
        const content = pageEls[i].querySelector<HTMLElement>(
          ".neo-pdf-text-page__content",
        );
        if (!content) continue;
        const children = content.children;
        for (let j = children.length - 1; j >= 0; j--) {
          const child = children[j] as HTMLElement;
          if (child.classList.contains("neo-pdf-text-page__empty")) continue;
          const rects = child.getClientRects();
          let maxBottom = -Infinity;
          for (let r = 0; r < rects.length; r++) {
            const rect = rects[r];
            if (rect.width <= 0.5 || rect.height <= 0.5) continue;
            if (rect.right <= colLeft + 0.5 || rect.left >= colRight - 0.5) {
              continue;
            }
            if (rect.top > columnBottom) continue;
            if (rect.bottom > maxBottom) maxBottom = rect.bottom;
          }
          if (maxBottom > -Infinity) {
            return (
              columnBottom - maxBottom <= Math.max(8, lineHeight * 1.05)
            );
          }
        }
      }
      return false;
    },
    [getColsPerSpread, pagedLineHeight, scrollElRef],
  );

  const ensurePagedCoverageForSpread = useCallback(
    async (
      leftColumn: number,
      timeoutMs = PAGED_RESTORE_TIMEOUT_MS,
      token?: number,
    ): Promise<number> => {
      const total = Math.max(1, numPagesRef.current);
      let attempts = 0;
      while (attempts < 24) {
        if (token !== undefined && token !== navTokenRef.current) {
          return Math.max(1, pageCountRef.current);
        }
        const count = await measurePagedColumnsSettled();
        const cols = getColsPerSpread();
        const range = pagedRangeRef.current;
        if (range.end >= total) break;
        if (count > leftColumn + cols) break;
        if (
          count === leftColumn + cols &&
          isLastPagedColumnFull(count - 1)
        ) {
          break;
        }
        const extended = await extendPagedRangeForward(
          PAGED_EXTEND_BATCH,
          timeoutMs,
          token,
        );
        if (!extended) break;
        attempts += 1;
      }
      return Math.max(1, measurePagedColumns());
    },
    [
      extendPagedRangeForward,
      getColsPerSpread,
      isLastPagedColumnFull,
      measurePagedColumns,
      measurePagedColumnsSettled,
    ],
  );

  const setPagedScrollColumn = useCallback(
    async (column: number, token?: number): Promise<boolean> => {
      const viewer = scrollElRef.current;
      if (!viewer) return false;
      const viewportWidth = Math.max(1, viewer.clientWidth);
      const viewportHeight = Math.max(1, viewer.clientHeight);
      const geometry = getPdfPagedLayoutGeometry(
        viewportWidth,
        viewportHeight,
        getColsPerSpread(),
        pagedLineHeight,
      );
      const targetLeft = Math.max(0, column * geometry.advance);
      viewer.scrollTop = 0;
      viewer.scrollLeft = targetLeft;
      if (token !== undefined && token !== navTokenRef.current) return false;
      if (Math.abs(viewer.scrollLeft - targetLeft) > 1.5) {
        viewer.scrollLeft = targetLeft;
        await waitFrame();
        if (token !== undefined && token !== navTokenRef.current) return false;
        if (Math.abs(viewer.scrollLeft - targetLeft) > 1.5) {
          viewer.scrollLeft = targetLeft;
        }
      }
      return Math.abs(viewer.scrollLeft - targetLeft) <= 1.5;
    },
    [getColsPerSpread, pagedLineHeight, scrollElRef],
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
        scheduleScrolledSnapshotSave(160);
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
    scheduleScrolledSnapshotSave,
    scrollElRef,
    syncScrolledRange,
    textStatus,
  ]);

  const locatePagedColumnForAnchor = useCallback(
    async (
      pageNumber: number,
      offset: number,
      knownPageEl?: HTMLElement | null,
      timeoutMs = PAGED_RESTORE_TIMEOUT_MS,
    ): Promise<number | null> => {
      const viewer = scrollElRef.current;
      const track = trackRef.current;
      if (!viewer || !track) return null;
      const deadline = performance.now() + timeoutMs;
      while (true) {
        const pageWidth = Math.max(1, viewer.clientWidth);
        const pageHeight = Math.max(1, viewer.clientHeight);
        if (pageWidth <= 0 || pageHeight <= 0) {
          if (performance.now() >= deadline) return null;
          await waitFrame();
          continue;
        }
        const registryNow = registryRef.current;
        const runtime = registryNow.get(pageNumber);
        if (!runtime) {
          if (performance.now() >= deadline) return null;
          await waitFrame();
          continue;
        }
        const pageEl =
          (knownPageEl?.isConnected ? knownPageEl : null) ??
          viewer.querySelector<HTMLElement>(
            `[data-pdf-page-number="${pageNumber}"]`,
          ) ??
          (runtime.pageEl?.isConnected ? runtime.pageEl : null);
        if (!pageEl) {
          if (performance.now() >= deadline) return null;
          await waitFrame();
          continue;
        }
        const count = Math.max(1, await measurePagedColumnsSettled());
        const rect = getPdfPageAnchorRect(runtime, pageEl, offset);
        if (rect && rect.width > 0.1 && rect.height > 0.1) {
          const geometry = getPdfPagedLayoutGeometry(
            pageWidth,
            pageHeight,
            getColsPerSpread(),
          );
          return getPdfPagedColumnForRect(
            rect,
            track.getBoundingClientRect(),
            geometry,
            count,
          );
        }
        if (performance.now() >= deadline) return null;
        await waitFrame();
      }
    },
    [getColsPerSpread, measurePagedColumnsSettled, scrollElRef],
  );

  const alignPagedReferenceAnchor = useCallback(
    async (
      pageNumber: number,
      offset: number,
      token: number,
      timeoutMs: number,
      requireBackColumn: boolean,
    ): Promise<boolean> => {
      const qualifies = async (): Promise<boolean> => {
        if (!isPagedAnchorAtColumnTop(pageNumber, offset)) {
          return false;
        }
        if (!requireBackColumn) {
          return true;
        }
        const column = await locatePagedColumnForAnchor(
          pageNumber,
          offset,
          undefined,
          timeoutMs,
        );
        if (token !== navTokenRef.current) return false;
        const cols = getColsPerSpread();
        return (
          column !== null &&
          column >= cols &&
          (column > cols || pagedPrefixHeightRef.current <= 0.5)
        );
      };
      await alignPagedAnchorToTop(pageNumber, offset, token, timeoutMs);
      if (token !== navTokenRef.current) return false;
      if (await qualifies()) return true;
      const alignMode = pagedAlignModeRef.current;
      if (alignMode !== "anchor" && alignMode !== "page") return false;

      const viewer = scrollElRef.current;
      const runtime = registryRef.current.get(pageNumber);
      const pageEl =
        (runtime?.pageEl?.isConnected ? runtime.pageEl : null) ??
        viewer?.querySelector<HTMLElement>(
          `[data-pdf-page-number="${pageNumber}"]`,
        );
      const prefixEl = viewer?.querySelector<HTMLElement>(
        ".neo-pdf-text-paged-prefix",
      );
      const track = trackRef.current;
      if (!viewer || !runtime || !pageEl || !prefixEl || !track) return false;

      const contentHeight = Math.max(1, getPagedContentHeight());
      const columnTop = viewer.getBoundingClientRect().top + PDF_PAGED_PAD_TOP;
      const trackRect = track.getBoundingClientRect();
      const cols = getColsPerSpread();
      const geometry = getPdfPagedLayoutGeometry(
        Math.max(1, viewer.clientWidth),
        Math.max(1, viewer.clientHeight),
        cols,
      );
      const computedPad = parseFloat(
        window.getComputedStyle(pageEl).paddingTop,
      );
      const basePad = Number.isFinite(computedPad)
        ? Math.round(computedPad * 100) / 100
        : getDefaultPageTopPadding(pageNumber);
      const computedMargin = parseFloat(
        window.getComputedStyle(pageEl).marginTop,
      );
      const baseMargin = Number.isFinite(computedMargin)
        ? Math.round(computedMargin * 100) / 100
        : 0;
      const computedMarginBottom = parseFloat(
        window.getComputedStyle(pageEl).marginBottom,
      );
      const maxNegativeMargin = Math.min(
        MAX_PAGE_TOP_MARGIN,
        Number.isFinite(computedMarginBottom)
          ? Math.max(0, Math.round(computedMarginBottom * 100) / 100)
          : Math.round(pagedLineHeight * 100) / 100,
      );
      const previousPadMap = pagedPageTopPaddingRef.current;
      const previousMarginMap = pagedPageTopMarginRef.current;
      const previousPrefix = pagedPrefixHeightRef.current;
      const originalPrefixStyle = prefixEl.style.height;
      const originalPaddingStyle = pageEl.style.paddingTop;
      const originalMarginStyle = pageEl.style.marginTop;

      const normalizePhase = (value: number) =>
        ((value % contentHeight) + contentHeight) % contentHeight;
      const readAnchorRect =
        alignMode === "anchor"
          ? createPdfAnchorRangeReader(runtime, offset)
          : null;
      const columnQualifies = (column: number, prefix: number) =>
        !requireBackColumn ||
        (column >= cols && (column > cols || prefix <= 0.5));

      type AlignMatch = {
        prefix: number;
        pad: number;
        margin: number;
        column: number;
      };
      type MeasureOutcome = {
        phase: number;
        norm: number;
        column: number;
        matched: boolean;
      };

      // Each probe forces a full multicol layout. Keep the search strictly
      // bounded so unusual fragmentation dead zones cannot freeze the reader
      // for seconds; exact matches are still found on the normal fast paths.
      const searchStartedAt = performance.now();
      let probeCount = 0;
      const MAX_ALIGN_PROBES = 80;
      const MAX_ALIGN_SEARCH_MS = 32;
      const canProbe = () =>
        token === navTokenRef.current &&
        probeCount < MAX_ALIGN_PROBES &&
        performance.now() - searchStartedAt < MAX_ALIGN_SEARCH_MS;

      const measureAt = (
        pad: number,
        prefix: number,
        margin = baseMargin,
      ): MeasureOutcome | null => {
        prefixEl.style.height = `${prefix}px`;
        pageEl.style.marginTop = `${margin}px`;
        pageEl.style.paddingTop = `${pad}px`;
        if (alignMode === "anchor") {
          const rect = readAnchorRect
            ? readAnchorRect()
            : getPdfPageAnchorRect(runtime, pageEl, offset);
          if (!rect || rect.width <= 0.1 || rect.height <= 0.1) return null;
          const rel = rect.top - columnTop;
          const phase = normalizePhase(rel);
          const column = getPdfPagedColumnForRect(
            rect,
            trackRect,
            geometry,
            1_000_000,
          );
          return {
            phase,
            norm: phase,
            column,
            matched: phase <= 8 && columnQualifies(column, prefix),
          };
        }
        const phase = getPageTopPhase(pageEl);
        if (phase === null) return null;
        const norm = Math.min(phase, contentHeight - phase);
        const firstRect = getFirstFragmentRect(pageEl);
        if (!firstRect) return null;
        const column = getPdfPagedColumnForRect(
          firstRect,
          trackRect,
          geometry,
          1_000_000,
        );
        return {
          phase,
          norm,
          column,
          matched: norm <= 2 && columnQualifies(column, prefix),
        };
      };

      const measureCandidate = (
        pad: number,
        prefix: number,
        margin = baseMargin,
      ): MeasureOutcome | null => {
        if (!canProbe()) return null;
        probeCount += 1;
        return measureAt(pad, prefix, margin);
      };
      const findMatch = (
        pad: number,
        prefix: number,
        margin = baseMargin,
      ): AlignMatch | null => {
        const outcome = measureCandidate(pad, prefix, margin);
        if (!outcome || !outcome.matched) return null;
        return { prefix, pad, margin, column: outcome.column };
      };

      const basePrefix = normalizePhase(pagedPrefixHeightRef.current);
      const candidatePrefixesFor = (predicted: number): number[] => {
        const values: number[] = [];
        const seen = new Set<number>();
        const push = (value: number) => {
          const rounded = Math.round(normalizePhase(value) * 100) / 100;
          const key = Math.round(rounded * 100);
          if (seen.has(key)) return;
          seen.add(key);
          values.push(rounded);
        };
        push(predicted);
        const gridDown = Math.floor(predicted / 8) * 8;
        push(gridDown);
        push(gridDown + 8);
        push(gridDown - 8);
        push(predicted + pagedLineHeight);
        push(predicted - pagedLineHeight);
        return values;
      };
      const tryAtConfigured = (
        pad: number,
        margin: number,
        baseOutcome: MeasureOutcome | null,
      ): AlignMatch | null => {
        if (baseOutcome?.matched) {
          return {
            prefix: basePrefix,
            pad,
            margin,
            column: baseOutcome.column,
          };
        }
        if (!baseOutcome || !canProbe()) return null;
        const predictedPrefix = normalizePhase(
          basePrefix - baseOutcome.phase,
        );
        const prefixes = candidatePrefixesFor(predictedPrefix);
        for (const prefix of prefixes) {
          if (Math.abs(prefix - basePrefix) < 0.01) continue;
          const found = findMatch(pad, prefix, margin);
          if (found) return found;
          if (!canProbe()) break;
        }
        return null;
      };

      const marginCandidates: number[] = [];
      const seenMargins = new Set<number>();
      const pushMargin = (value: number) => {
        const rounded =
          Math.round(
            Math.min(
              MAX_PAGE_TOP_MARGIN,
              Math.max(-MAX_PAGE_TOP_MARGIN, value),
            ) * 100,
          ) / 100;
        const key = Math.round(rounded * 100);
        if (seenMargins.has(key)) return;
        seenMargins.add(key);
        marginCandidates.push(rounded);
      };
      if (maxNegativeMargin > 0.5) {
        pushMargin(-maxNegativeMargin);
        pushMargin(-maxNegativeMargin * 0.75);
        pushMargin(-maxNegativeMargin * 0.5);
        pushMargin(-maxNegativeMargin * 0.25);
      }
      pushMargin(0);

      let match: AlignMatch | null = null;
      const initialOutcome = measureCandidate(
        basePad,
        basePrefix,
        baseMargin,
      );
      if (initialOutcome?.matched) {
        match = {
          prefix: basePrefix,
          pad: basePad,
          margin: baseMargin,
          column: initialOutcome.column,
        };
      }

      if (!match && alignMode === "page") {
        match = tryAtConfigured(basePad, baseMargin, initialOutcome);
        if (!match) {
          for (const margin of marginCandidates) {
            if (!canProbe()) break;
            if (Math.abs(margin - baseMargin) < 0.01) continue;
            const outcome = measureCandidate(basePad, basePrefix, margin);
            if (outcome?.matched) {
              match = {
                prefix: basePrefix,
                pad: basePad,
                margin,
                column: outcome.column,
              };
              break;
            }
            match = tryAtConfigured(basePad, margin, outcome);
            if (match) break;
          }
        }
        if (!match && initialOutcome) {
          // Page-mode dead zone: a positive top margin can push the page to
          // the top of the next column when the preceding content leaves too
          // little room for the page's minimum fragment.
          const pushMarginValue =
            Math.round(
              Math.min(
                MAX_PAGE_TOP_MARGIN,
                baseMargin + (contentHeight - initialOutcome.phase),
              ) * 100,
            ) / 100;
          if (Math.abs(pushMarginValue - baseMargin) >= 0.01) {
            const outcome = measureCandidate(
              basePad,
              basePrefix,
              pushMarginValue,
            );
            if (outcome?.matched) {
              match = {
                prefix: basePrefix,
                pad: basePad,
                margin: pushMarginValue,
                column: outcome.column,
              };
            } else {
              match = tryAtConfigured(basePad, pushMarginValue, outcome);
            }
          }
        }
        if (!match) {
          for (let prefix = 0; prefix < contentHeight; prefix += 8) {
            if (!canProbe()) break;
            const rounded = Math.round(prefix * 100) / 100;
            const outcome = measureCandidate(basePad, rounded, baseMargin);
            if (outcome?.matched) {
              match = {
                prefix: rounded,
                pad: basePad,
                margin: baseMargin,
                column: outcome.column,
              };
              break;
            }
          }
        }
      }

      if (!match && alignMode === "anchor" && initialOutcome) {
        const initialPhase = initialOutcome.phase;
        // 1. Direct padding targets derived from the measured phase. Padding is
        // linear for first-fragment anchors and moves line breaks for later
        // fragments, so a handful of predicted pads resolves most cases.
        const directPads: number[] = [];
        const seenDirectPads = new Set<number>();
        const pushDirectPad = (value: number) => {
          const rounded =
            Math.round(
              Math.min(MAX_PAGE_TOP_PADDING, Math.max(0, value)) * 100,
            ) / 100;
          const key = Math.round(rounded * 100);
          if (seenDirectPads.has(key)) return;
          if (Math.abs(rounded - basePad) < 0.01) return;
          seenDirectPads.add(key);
          directPads.push(rounded);
        };
        for (const target of [7, 8, 6, 4, 0]) {
          pushDirectPad(basePad - (initialPhase - target));
        }
        for (const pad of directPads) {
          const found = findMatch(pad, basePrefix, baseMargin);
          if (found) {
            match = found;
            break;
          }
          if (!canProbe()) break;
        }

        // 2. Negative margins combined with leftover padding reduction.
        if (!match) {
          for (const target of [7, 8, 6, 0]) {
            if (!canProbe()) break;
            const needed = initialPhase - target;
            if (needed <= 0) continue;
            const padReduction = Math.min(basePad, needed);
            const pad = Math.round(Math.max(0, basePad - padReduction) * 100) / 100;
            const margin = baseMargin - (needed - padReduction);
            if (margin < -maxNegativeMargin - 0.01) continue;
            if (
              Math.abs(pad - basePad) < 0.01 &&
              Math.abs(margin - baseMargin) < 0.01
            ) {
              continue;
            }
            const found = findMatch(
              pad,
              basePrefix,
              Math.round(margin * 100) / 100,
            );
            if (found) {
              match = found;
              break;
            }
          }
        }

        // 3. Padding grid scan at the base prefix/margin. Reducing padding
        // first pulls content upward; increasing it can move a line to the top
        // of the next column.
        if (!match) {
          const scanPads: number[] = [];
          const seenScanPads = new Set<number>();
          const pushScanPad = (value: number) => {
            const rounded =
              Math.round(
                Math.min(MAX_PAGE_TOP_PADDING, Math.max(0, value)) * 100,
              ) / 100;
            const key = Math.round(rounded * 100);
            if (seenScanPads.has(key)) return;
            if (Math.abs(rounded - basePad) < 0.01) return;
            seenScanPads.add(key);
            scanPads.push(rounded);
          };
          for (let pad = basePad - 8; pad > 0; pad -= 8) pushScanPad(pad);
          pushScanPad(0);
          for (let pad = basePad + 8; pad <= MAX_PAGE_TOP_PADDING; pad += 8) {
            pushScanPad(pad);
          }
          for (const pad of scanPads) {
            if (!canProbe()) break;
            const outcome = measureCandidate(pad, basePrefix, baseMargin);
            if (outcome?.matched) {
              match = {
                prefix: basePrefix,
                pad,
                margin: baseMargin,
                column: outcome.column,
              };
              break;
            }
            if (pad <= 0.01 && outcome) {
              const padZeroPhase = outcome.phase;
              if (padZeroPhase > 8) {
                for (const target of [7, 8]) {
                  if (!canProbe()) break;
                  const margin = baseMargin - (padZeroPhase - target);
                  if (
                    margin < -maxNegativeMargin - 0.01 ||
                    Math.abs(margin - baseMargin) < 0.01
                  ) {
                    continue;
                  }
                  const found = findMatch(
                    0,
                    basePrefix,
                    Math.round(margin * 100) / 100,
                  );
                  if (found) {
                    match = found;
                    break;
                  }
                }
              }
            }
            if (match) break;
          }
        }

        // 4. Margin candidates at the base padding.
        if (!match) {
          for (const margin of marginCandidates) {
            if (!canProbe()) break;
            if (Math.abs(margin - baseMargin) < 0.01) continue;
            const found = findMatch(basePad, basePrefix, margin);
            if (found) {
              match = found;
              break;
            }
          }
        }

        // 5. Predicted prefix candidates.
        if (!match) {
          match = tryAtConfigured(basePad, baseMargin, initialOutcome);
        }

        // 6. Remaining prefix grid scan within the probe budget.
        if (!match) {
          for (let prefix = 0; prefix < contentHeight; prefix += 8) {
            if (!canProbe()) break;
            const rounded = Math.round(prefix * 100) / 100;
            const outcome = measureCandidate(basePad, rounded, baseMargin);
            if (outcome?.matched) {
              match = {
                prefix: rounded,
                pad: basePad,
                margin: baseMargin,
                column: outcome.column,
              };
              break;
            }
          }
        }
      }

      prefixEl.style.height = originalPrefixStyle;
      pageEl.style.paddingTop = originalPaddingStyle;
      pageEl.style.marginTop = originalMarginStyle;
      if (!match || token !== navTokenRef.current) return false;

      // Apply the match directly to the DOM so measurements inside
      // `qualifies()` see it immediately, then commit the same values to
      // React state without waiting extra frames for style application.
      applyPagedPrefixHeightNow(match.prefix);
      let nextPadMap = previousPadMap;
      if (Math.abs(match.pad - basePad) > 0.01) {
        pageEl.style.paddingTop = `${match.pad}px`;
        nextPadMap = { ...previousPadMap, [pageNumber]: match.pad };
        setPagedPageTopPaddingMap(nextPadMap);
      }
      let nextMarginMap = previousMarginMap;
      if (Math.abs(match.margin - baseMargin) > 0.01) {
        pageEl.style.marginTop = `${match.margin}px`;
        nextMarginMap = { ...previousMarginMap, [pageNumber]: match.margin };
        setPagedPageTopMarginMap(nextMarginMap);
      }
      pagedAlignModeRef.current = alignMode;
      if (await qualifies()) return true;
      if (token !== navTokenRef.current) return false;

      setPagedPageTopPaddingMap(previousPadMap);
      setPagedPageTopMarginMap(previousMarginMap);
      applyPagedPrefixHeightNow(previousPrefix);
      prefixEl.style.height = originalPrefixStyle;
      pageEl.style.paddingTop = originalPaddingStyle;
      pageEl.style.marginTop = originalMarginStyle;
      return false;
    },
    [
      alignPagedAnchorToTop,
      applyPagedPrefixHeightNow,
      getColsPerSpread,
      getPageTopPhase,
      getPagedContentHeight,
      isPagedAnchorAtColumnTop,
      locatePagedColumnForAnchor,
      pagedLineHeight,
      scrollElRef,
      setPagedPageTopMarginMap,
      setPagedPageTopPaddingMap,
    ],
  );

  const reapplyPinnedPagedAnchor = useCallback(
    (allowDuringNavigation = false) => {
      const anchor = pinnedPagedAnchorRef.current;
      const viewer = scrollElRef.current;
      if (
        !anchor ||
        !viewer ||
        readingModeRef.current !== "paginated" ||
        (navigationInFlightRef.current && !allowDuringNavigation)
      ) {
        return;
      }
      const reapplyId = ++pinnedReapplyIdRef.current;
      const token = navTokenRef.current;
      const applyColumn = (column: number | null) => {
        if (
          reapplyId !== pinnedReapplyIdRef.current ||
          token !== navTokenRef.current ||
          pinnedPagedAnchorRef.current !== anchor ||
          readingModeRef.current !== "paginated" ||
          (navigationInFlightRef.current && !allowDuringNavigation)
        ) {
          return;
        }
        const currentViewer = scrollElRef.current;
        if (!currentViewer || column === null) return;
        const geometry = getPdfPagedLayoutGeometry(
          Math.max(1, currentViewer.clientWidth),
          Math.max(1, currentViewer.clientHeight),
          getColsPerSpread(),
        );
        const nextLeft = column * geometry.advance;
        if (Math.abs(currentViewer.scrollLeft - nextLeft) > 1) {
          currentViewer.scrollLeft = nextLeft;
        }
      };
      applyColumn(computePagedColumnForAnchorNow(anchor.page, anchor.offset));
      if (allowDuringNavigation) return;
      void (async () => {
        const column = await locatePagedColumnForAnchor(
          anchor.page,
          anchor.offset,
        );
        applyColumn(column);
      })();
    },
    [
      computePagedColumnForAnchorNow,
      getColsPerSpread,
      locatePagedColumnForAnchor,
      scrollElRef,
    ],
  );

  const restorePagedViewSnapshot = useCallback(
    async (
      snapshot: PdfPagedViewSnapshot,
      token: number,
      timeoutMs = PAGED_NAV_TIMEOUT_MS,
    ): Promise<boolean> => {
      const viewer = scrollElRef.current;
      if (!viewer) return false;
      const total = Math.max(1, numPagesRef.current);
      const anchor: PdfPointAnchor = {
        page: clamp(Math.round(snapshot.anchor.page), 1, total),
        offset: Math.max(0, Math.floor(snapshot.anchor.offset)),
      };
      let start = clamp(Math.round(snapshot.rangeStart), 1, total);
      let end = clamp(
        Math.max(Math.round(snapshot.rangeEnd), start),
        start,
        total,
      );
      const currentContentHeight = Math.max(1, getPagedContentHeight());
      const width = Math.max(1, viewer.clientWidth);
      const height = Math.max(1, viewer.clientHeight);
      const cols = getColsPerSpread();
      const geometryMatches =
        Math.abs(width - snapshot.width) <= 1 &&
        Math.abs(height - snapshot.height) <= 1 &&
        snapshot.cols === cols &&
        snapshot.textSizePercent === textSizePercent;
      let rangeAdjusted = false;
      if (start > anchor.page || end < anchor.page) {
        const around = buildPagedWindowAround(anchor.page, total);
        start = around.start;
        end = around.end;
        rangeAdjusted = true;
      }
      if (pagedPageRef.current !== anchor.page) {
        pagedPageRef.current = anchor.page;
        setPagedPage(anchor.page);
      }
      if (geometryMatches) {
        mergePagedSnapshotPagePhases(snapshot);
      }
      const savedPrefix =
        start <= pagedFrontMatterBreakEndRef.current
          ? 0
          : !rangeAdjusted &&
              typeof snapshot.prefixHeight === "number" &&
              Number.isFinite(snapshot.prefixHeight) &&
              snapshot.prefixHeight >= 0
            ? snapshot.prefixHeight % currentContentHeight
            : getPreferredPagedPrefix(start);
      const restoredPadding: Record<number, number> = {};
      if (!rangeAdjusted && geometryMatches && snapshot.pageTopPadding) {
        for (const [key, value] of Object.entries(snapshot.pageTopPadding)) {
          const page = Number(key);
          if (
            Number.isFinite(page) &&
            page >= 1 &&
            Number.isFinite(value) &&
            value >= 0 &&
            value <= MAX_PAGE_TOP_PADDING
          ) {
            restoredPadding[Math.round(page)] = value;
          }
        }
      }
      const restoredMargin: Record<number, number> = {};
      if (!rangeAdjusted && geometryMatches && snapshot.pageTopMargin) {
        for (const [key, value] of Object.entries(snapshot.pageTopMargin)) {
          const page = Number(key);
          if (
            Number.isFinite(page) &&
            page >= 1 &&
            Number.isFinite(value) &&
            value >= -MAX_PAGE_TOP_MARGIN &&
            value <= MAX_PAGE_TOP_MARGIN
          ) {
            restoredMargin[Math.round(page)] = value;
          }
        }
      }
      setPagedPageTopPaddingMap(restoredPadding);
      setPagedPageTopMarginMap(restoredMargin);
      applyPagedPageTopStylesNow(restoredPadding, restoredMargin);
      applyPagedRange({ start, end });
      applyPagedPrefixHeightNow(savedPrefix);
      const rendered = await waitForPagedRangeRendered(
        start,
        end,
        timeoutMs,
        token,
      );
      if (token !== navTokenRef.current) return false;
      if (!rendered) return false;
      await waitForPagedRangeRuntimes(start, end, timeoutMs, token);
      if (token !== navTokenRef.current) return false;
      if (document.fonts && document.fonts.status !== "loaded") {
        try {
          await document.fonts.ready;
        } catch {
          // Ignore font loading errors
        }
        if (token !== navTokenRef.current) return false;
      }
      if (!(await waitForPagedPageTopPadding(restoredPadding, token))) {
        if (token !== navTokenRef.current) return false;
      }
      if (!(await waitForPagedPageTopMargin(restoredMargin, token))) {
        if (token !== navTokenRef.current) return false;
      }
      if (!(await waitForPagedPrefixHeightApplied(savedPrefix, token))) {
        if (token !== navTokenRef.current) return false;
      }
      if (rangeAdjusted || !geometryMatches) {
        await alignPagedReferenceAnchor(
          anchor.page,
          anchor.offset,
          token,
          timeoutMs,
          false,
        );
        if (token !== navTokenRef.current) return false;
      }
      rememberPagedPagePhases();
      const count = await measurePagedColumnsSettled();
      if (token !== navTokenRef.current) return false;
      let targetColumn = await locatePagedColumnForAnchor(
        anchor.page,
        anchor.offset,
        undefined,
        timeoutMs,
      );
      if (token !== navTokenRef.current) return false;
      if (targetColumn === null) {
        if (
          geometryMatches &&
          snapshot.leftColumn >= 0 &&
          snapshot.leftColumn < count
        ) {
          targetColumn = snapshot.leftColumn;
        } else {
          targetColumn = 0;
        }
      }
      if (targetColumn === null) targetColumn = 0;
      await ensurePagedCoverageForSpread(targetColumn, timeoutMs, token);
      if (token !== navTokenRef.current) return false;
      const settledCount = await measurePagedColumnsSettled();
      targetColumn = clamp(targetColumn, 0, Math.max(0, settledCount - 1));
      await setPagedScrollColumn(targetColumn, token);
      if (token !== navTokenRef.current) return false;
      const displayedAnchor = computePagedAnchorForColumn(targetColumn);
      pinnedPagedAnchorRef.current = displayedAnchor;
      currentAnchorRef.current = displayedAnchor;
      lastReportedKeyRef.current = "";
      emitPosition(displayedAnchor);
      savePagedSnapshot(displayedAnchor);
      return true;
    },
    [
      alignPagedReferenceAnchor,
      applyPagedPageTopStylesNow,
      applyPagedPrefixHeightNow,
      applyPagedRange,
      buildPagedWindowAround,
      computePagedAnchorForColumn,
      emitPosition,
      ensurePagedCoverageForSpread,
      getColsPerSpread,
      getPagedContentHeight,
      getPreferredPagedPrefix,
      locatePagedColumnForAnchor,
      measurePagedColumnsSettled,
      mergePagedSnapshotPagePhases,
      rememberPagedPagePhases,
      savePagedSnapshot,
      scrollElRef,
      setPagedPageTopMarginMap,
      setPagedPageTopPaddingMap,
      setPagedScrollColumn,
      textSizePercent,
      waitForPagedPageTopMargin,
      waitForPagedPageTopPadding,
      waitForPagedPrefixHeightApplied,
      waitForPagedRangeRendered,
      waitForPagedRangeRuntimes,
    ],
  );

  const restoreScrolledViewSnapshot = useCallback(
    async (
      snapshot: PdfScrolledViewSnapshot,
      jumpSeq: number,
      timeoutMs = PAGED_RESTORE_TIMEOUT_MS,
    ): Promise<boolean> => {
      const viewer = scrollElRef.current;
      if (!viewer || readingModeRef.current !== "scrolled") return false;
      const total = Math.max(1, numPagesRef.current);
      const width = Math.max(1, viewer.clientWidth);
      const height = Math.max(1, viewer.clientHeight);
      if (
        Math.abs(width - snapshot.width) > 1 ||
        Math.abs(height - snapshot.height) > 1 ||
        snapshot.textSizePercent !== textSizePercent
      ) {
        return false;
      }
      const start = clamp(Math.round(snapshot.rangeStart), 1, total);
      const end = clamp(
        Math.max(Math.round(snapshot.rangeEnd), start),
        start,
        total,
      );
      seedScrolledPageHeights(snapshot.pageHeights);
      applyScrollRange({ start, end });
      await waitAnimationFrames(1);
      const rendered = await waitForPagedRangeRendered(
        start,
        end,
        timeoutMs,
      );
      if (scrolledJumpSeqRef.current !== jumpSeq) return false;
      if (!rendered) return false;
      await waitForPagedRangeRuntimes(start, end, timeoutMs);
      if (scrolledJumpSeqRef.current !== jumpSeq) return false;
      await waitAnimationFrames(2);
      try {
        await document.fonts?.ready;
      } catch {
        // Ignore font loading errors
      }
      if (scrolledJumpSeqRef.current !== jumpSeq) return false;
      if (readingModeRef.current !== "scrolled") return false;
      const targetTop = Math.max(0, snapshot.scrollTop);
      viewer.scrollLeft = 0;
      viewer.scrollTop = targetTop;
      await waitAnimationFrames(2);
      measureScrolledPages();
      await waitAnimationFrames(2);
      if (scrolledJumpSeqRef.current !== jumpSeq) return false;
      const maxTop = Math.max(0, viewer.scrollHeight - viewer.clientHeight);
      const clampedTop = Math.min(maxTop, targetTop);
      if (Math.abs(viewer.scrollTop - clampedTop) > 0.5) {
        viewer.scrollTop = clampedTop;
        await waitAnimationFrames(2);
      }
      if (scrolledJumpSeqRef.current !== jumpSeq) return false;
      const settledAnchor = computeTopAnchor();
      currentAnchorRef.current = settledAnchor;
      lastReportedKeyRef.current = "";
      emitPosition(settledAnchor);
      saveScrolledSnapshot(settledAnchor);
      return true;
    },
    [
      applyScrollRange,
      computeTopAnchor,
      emitPosition,
      measureScrolledPages,
      saveScrolledSnapshot,
      scrollElRef,
      seedScrolledPageHeights,
      textSizePercent,
      waitForPagedRangeRendered,
      waitForPagedRangeRuntimes,
    ],
  );

  const goToAnchorInternal = useCallback(
    async (
      rawAnchor: PdfPointAnchor,
      opts?: { keepVisible?: boolean },
    ): Promise<void> => {
      const viewer = scrollElRef.current;
      if (!viewer) return;
      const total = Math.max(1, numPagesRef.current);
      let pageNumber = clamp(Math.round(rawAnchor.page), 1, total);
      let anchor: PdfPointAnchor = {
        page: pageNumber,
        offset: Math.max(0, Math.floor(rawAnchor.offset)),
      };
      if (readingModeRef.current !== "paginated") {
        const roundTrip = pendingScrolledRoundTripRef.current;
        pendingScrolledRoundTripRef.current = null;
        if (roundTrip && isSamePdfPointAnchor(anchor, roundTrip.displayed)) {
          pageNumber = clamp(Math.round(roundTrip.source.page), 1, total);
          anchor = {
            page: pageNumber,
            offset: Math.max(0, Math.floor(roundTrip.source.offset)),
          };
        }
      }

      if (readingModeRef.current === "paginated") {
        const enteredFromScrolled =
          pendingPagedEntryFromScrolledRef.current;
        pendingPagedEntryFromScrolledRef.current = false;
        if (!enteredFromScrolled) {
          pagedEntryNavigateFlagRef.current = true;
        }
        const token = ++navTokenRef.current;
        navigationInFlightRef.current = true;
        const keepVisible = opts?.keepVisible === true;
        try {
          pinnedPagedAnchorRef.current = anchor;
          const cols = getColsPerSpread();
          let handled = false;
          if (!keepVisible) {
            const snapshot = await loadPagedSnapshot();
            if (token !== navTokenRef.current) return;
            if (snapshot) {
              mergePagedSnapshotPagePhases(snapshot);
              if (
                isSamePdfPointAnchor(snapshot.anchor, anchor) &&
                anchor.page >= snapshot.rangeStart &&
                anchor.page <= snapshot.rangeEnd &&
                snapshot.rangeStart >= 1 &&
                snapshot.rangeStart <= total
              ) {
                handled = await restorePagedViewSnapshot(
                  snapshot,
                  token,
                  PAGED_RESTORE_TIMEOUT_MS,
                );
                if (token !== navTokenRef.current) return;
              }
            }
          }
          if (!handled) {
            const rangeBefore = pagedRangeRef.current;
            const breakEnd = pagedFrontMatterBreakEndRef.current;
            const frontMatterEnd = pagedFrontMatterEndRef.current;
            const canonicalMidFrontMatter =
              breakEnd > 0 &&
              pageNumber > breakEnd &&
              pageNumber <= frontMatterEnd;
            if (keepVisible) {
              showPagedPage(pageNumber);
            } else {
              // Anchor navigation starts the window at the target page so the
              // prefix spacer directly controls that page's column phase and
              // the anchor can be aligned to the top of a column.
              setPagedPageTopPaddingMap({});
              setPagedPageTopMarginMap({});
              applyPagedPageTopStylesNow({}, {});
              const windowStart = canonicalMidFrontMatter
                ? Math.max(1, breakEnd)
                : clamp(pageNumber, 1, total);
              const windowEnd = Math.min(
                total,
                Math.max(windowStart + PAGED_WINDOW_SIZE - 1, pageNumber),
              );
              if (pagedPageRef.current !== windowStart) {
                pagedPageRef.current = windowStart;
                setPagedPage(windowStart);
              }
              applyPagedRange({ start: windowStart, end: windowEnd });
            }
            if (
              pagedRangeRef.current.start !== rangeBefore.start ||
              pagedRangeRef.current.end !== rangeBefore.end
            ) {
              applyPagedPrefixHeightNow(
                getPreferredPagedPrefix(pagedRangeRef.current.start),
              );
            }
            const targetPage = await waitForTargetPage(
              pageNumber,
              PAGED_RESTORE_TIMEOUT_MS,
            );
            if (token !== navTokenRef.current) return;
            if (!targetPage) {
              currentAnchorRef.current = anchor;
              lastReportedKeyRef.current = "";
              emitPosition(anchor);
              return;
            }
            const range = pagedRangeRef.current;
            await waitForPagedRangeRendered(
              range.start,
              range.end,
              PAGED_RESTORE_TIMEOUT_MS,
              token,
            );
            if (token !== navTokenRef.current) return;
            await waitForPagedRangeRuntimes(
              range.start,
              range.end,
              PAGED_RESTORE_TIMEOUT_MS,
              token,
            );
            if (token !== navTokenRef.current) return;
            if (document.fonts && document.fonts.status !== "loaded") {
              try {
                await document.fonts.ready;
              } catch {
                // Ignore font loading errors
              }
              if (token !== navTokenRef.current) return;
            }
            if (!keepVisible) {
              if (!(await waitForPagedPageTopPadding({}, token))) {
                if (token !== navTokenRef.current) return;
              }
              if (!(await waitForPagedPageTopMargin({}, token))) {
                if (token !== navTokenRef.current) return;
              }
              if (
                !(await waitForPagedPrefixHeightApplied(
                  pagedPrefixHeightRef.current,
                  token,
                ))
              ) {
                if (token !== navTokenRef.current) return;
              }
              if (!canonicalMidFrontMatter) {
                await alignPagedReferenceAnchor(
                  pageNumber,
                  anchor.offset,
                  token,
                  PAGED_RESTORE_TIMEOUT_MS,
                  false,
                );
                if (token !== navTokenRef.current) return;
              }
            }
            const count = await measurePagedColumnsSettled();
            let column = await locatePagedColumnForAnchor(
              pageNumber,
              anchor.offset,
              targetPage,
              PAGED_RESTORE_TIMEOUT_MS,
            );
            if (token !== navTokenRef.current) return;
            if (column === null) column = 0;
            column = clamp(column, 0, Math.max(0, count - 1));
            if (keepVisible) {
              const geometry = getPdfPagedLayoutGeometry(
                Math.max(1, viewer.clientWidth),
                Math.max(1, viewer.clientHeight),
                cols,
              );
              const currentLeft = clamp(
                Math.round(viewer.scrollLeft / Math.max(1, geometry.advance)),
                0,
                Math.max(0, count - 1),
              );
              const visible =
                column >= currentLeft && column < currentLeft + cols;
              if (visible) {
                const runtime = registryRef.current.get(pageNumber);
                const rect = runtime
                  ? getPdfPageAnchorRect(runtime, runtime.pageEl, anchor.offset)
                  : null;
                const viewerRect = viewer.getBoundingClientRect();
                if (
                  rect &&
                  rect.width > 0.1 &&
                  rect.height > 0.1 &&
                  rect.right > viewerRect.left + 1 &&
                  rect.left < viewerRect.right - 1 &&
                  rect.bottom > viewerRect.top + PDF_PAGED_PAD_TOP - 1 &&
                  rect.top < viewerRect.bottom - PDF_PAGED_PAD_BOTTOM + 1
                ) {
                  return;
                }
              }
            }
            await ensurePagedCoverageForSpread(
              column,
              PAGED_RESTORE_TIMEOUT_MS,
              token,
            );
            if (token !== navTokenRef.current) return;
            const settledCount = await measurePagedColumnsSettled();
            column = clamp(column, 0, Math.max(0, settledCount - 1));
            await setPagedScrollColumn(column, token);
            if (token !== navTokenRef.current) return;
            const displayedAnchor = computePagedAnchorForColumn(column);
            pinnedPagedAnchorRef.current = displayedAnchor;
            currentAnchorRef.current = displayedAnchor;
            lastReportedKeyRef.current = "";
            emitPosition(displayedAnchor);
            savePagedSnapshot(displayedAnchor);
          }
        } finally {
          if (token === navTokenRef.current) {
            navigationInFlightRef.current = false;
            if (enteredFromScrolled) {
              pagedEntrySourceScrolledAnchorRef.current = { ...anchor };
              pagedEntryDisplayedAnchorRef.current = {
                ...currentAnchorRef.current,
              };
              pagedEntryNavigateFlagRef.current = false;
            }
          }
        }
        return;
      }

      scrolledJumpStartedRef.current = true;
      const jumpSeq = ++scrolledJumpSeqRef.current;
      jumpInProgressRef.current = pageNumber;
      pendingScrolledEmitRef.current = false;
      try {
        if (!opts?.keepVisible) {
          const snapshot = await loadScrolledSnapshot();
          if (
            jumpSeq !== scrolledJumpSeqRef.current ||
            readingModeRef.current !== "scrolled"
          ) {
            return;
          }
          if (snapshot && isSamePdfPointAnchor(snapshot.anchor, anchor)) {
            const restored = await restoreScrolledViewSnapshot(
              snapshot,
              jumpSeq,
              PAGED_RESTORE_TIMEOUT_MS,
            );
            if (jumpSeq !== scrolledJumpSeqRef.current) return;
            if (restored) return;
          }
        }
        const targetPage = await waitForTargetPage(pageNumber);
        if (jumpSeq !== scrolledJumpSeqRef.current) return;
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
          if (
            jumpSeq !== scrolledJumpSeqRef.current ||
            readingModeRef.current !== "scrolled"
          ) {
            return;
          }
          if (!runtime) {
            scrollPageToTop();
            return;
          }
          const chars = runtime.textModel.chars;
          const decoded = decodePdfAnchorOffset(chars, anchor.offset);
          let rect: DOMRect | null = null;
          if (decoded.kind === "image") {
            rect = getPdfExtractedImageElementRect(
              runtime.pageEl,
              decoded.imageIndex,
            );
          } else if (chars > 0) {
            const clampedOffset = clamp(
              decoded.offset,
              0,
              Math.max(0, chars - 1),
            );
            rect = getPdfRangeClientRect(
              runtime,
              clampedOffset,
              Math.min(chars, clampedOffset + 1),
            );
          }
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
        await waitAnimationFrames(2);
        await scrollToOffset();
        if (jumpSeq !== scrolledJumpSeqRef.current) return;
        currentAnchorRef.current = anchor;
        lastReportedKeyRef.current = "";
        emitPosition(anchor);
      } finally {
        if (jumpSeq === scrolledJumpSeqRef.current) {
          jumpInProgressRef.current = null;
          pendingScrolledEmitRef.current = false;
          if (readingModeRef.current === "scrolled") {
            syncScrolledRange();
            scheduleScrolledSnapshotSave(180);
          }
        }
      }
    },
    [
      alignPagedReferenceAnchor,
      applyPagedPageTopStylesNow,
      applyPagedPrefixHeightNow,
      applyPagedRange,
      computePagedAnchorForColumn,
      emitPosition,
      ensurePagedCoverageForSpread,
      getColsPerSpread,
      getPreferredPagedPrefix,
      loadPagedSnapshot,
      loadScrolledSnapshot,
      locatePagedColumnForAnchor,
      measurePagedColumnsSettled,
      mergePagedSnapshotPagePhases,
      restorePagedViewSnapshot,
      restoreScrolledViewSnapshot,
      savePagedSnapshot,
      scheduleScrolledSnapshotSave,
      scrollElRef,
      setPagedPageTopMarginMap,
      setPagedPageTopPaddingMap,
      setPagedScrollColumn,
      showPagedPage,
      syncScrolledRange,
      waitForPagedPageTopMargin,
      waitForPagedPageTopPadding,
      waitForPagedPrefixHeightApplied,
      waitForPagedRangeRendered,
      waitForPagedRangeRuntimes,
      waitForRuntime,
      waitForTargetPage,
    ],
  );

  const trimPagedWindowStart = useCallback(async () => {
    if (readingModeRef.current !== "paginated") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    const range = pagedRangeRef.current;
    const size = range.end - range.start + 1;
    const limit = PAGED_TRIM_WINDOW_SIZE;
    if (size <= limit) return;
    const anchor = currentAnchorRef.current;
    const remove = Math.min(
      size - limit,
      Math.max(0, anchor.page - range.start - PAGED_WINDOW_BEHIND),
    );
    if (remove <= 0) return;
    const newStart = range.start + remove;
    const keptPageEl = viewer.querySelector<HTMLElement>(
      `[data-pdf-page-number="${newStart}"]`,
    );
    rememberPagedPagePhases();
    const keptPhase = getPageTopPhase(keptPageEl);
    if (keptPhase === null) return;
    const token = navTokenRef.current;
    // Replace the removed pages by a spacer matching the kept page's old
    // column phase. Column breaks for everything from newStart onward remain
    // identical, so trimming never shifts or skips the visible content.
    pinnedPagedAnchorRef.current = anchor;
    allowPinnedSyncReflowRef.current = true;
    applyPagedPrefixHeightNow(keptPhase);
    applyPagedRange({ start: newStart, end: range.end });
    const rendered = await waitForPagedRangeRendered(
      newStart,
      range.end,
      PAGED_NAV_TIMEOUT_MS,
      token,
    );
    if (token !== navTokenRef.current) {
      allowPinnedSyncReflowRef.current = false;
      return;
    }
    if (!rendered) {
      allowPinnedSyncReflowRef.current = false;
      return;
    }
    allowPinnedSyncReflowRef.current = false;
    const count = Math.max(1, measurePagedColumns());
    const column = computePagedColumnForAnchorNow(anchor.page, anchor.offset);
    if (column !== null) {
      const geometry = getPdfPagedLayoutGeometry(
        Math.max(1, viewer.clientWidth),
        Math.max(1, viewer.clientHeight),
        getColsPerSpread(),
      );
      const targetColumn = clamp(column, 0, Math.max(0, count - 1));
      const targetLeft = Math.max(0, targetColumn * geometry.advance);
      viewer.scrollTop = 0;
      if (Math.abs(viewer.scrollLeft - targetLeft) > 1) {
        viewer.scrollLeft = targetLeft;
      }
    }
    pinnedPagedAnchorRef.current = anchor;
    currentAnchorRef.current = anchor;
    lastReportedKeyRef.current = "";
    emitPosition(anchor);
    savePagedSnapshot(anchor);
  }, [
    applyPagedPrefixHeightNow,
    applyPagedRange,
    computePagedColumnForAnchorNow,
    emitPosition,
    getColsPerSpread,
    getPageTopPhase,
    measurePagedColumns,
    rememberPagedPagePhases,
    savePagedSnapshot,
    scrollElRef,
    waitForPagedRangeRendered,
  ]);

  const handle: PdfDocumentHandle = useMemo(
    () => ({
      goToPage: async (pageNumber, opts) => {
        pagedBackStackRef.current = [];
        pagedForwardStackRef.current = [];
        pagedTurnEpochRef.current += 1;
        await goToAnchorInternal({
          page: pageNumber,
          offset: opts?.offset ?? 0,
        });
      },
      goToAnchor: async (anchor, opts) => {
        pagedBackStackRef.current = [];
        pagedForwardStackRef.current = [];
        pagedTurnEpochRef.current += 1;
        await goToAnchorInternal(anchor, opts);
      },
      turnPage: async (dir) => {
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        if (readingModeRef.current === "paginated") {
          const epoch = pagedTurnEpochRef.current;
          const run = async (): Promise<boolean> => {
            if (
              epoch !== pagedTurnEpochRef.current ||
              readingModeRef.current !== "paginated" ||
              !scrollElRef.current
            ) {
              return false;
            }
            const token = ++navTokenRef.current;
            navigationInFlightRef.current = true;
            const startSnapshot = capturePagedViewSnapshot(
              currentAnchorRef.current,
            );
            const freezeViewer = scrollElRef.current;
            const freezeTrack = trackRef.current;
            const freeze =
              freezeViewer && freezeTrack
                ? freezePagedView(freezeViewer, freezeTrack)
                : null;
            try {
              const cols = getColsPerSpread();
            let count = await measurePagedColumnsSettled();
            if (token !== navTokenRef.current) return false;
            const getCurrentLeftColumn = () => {
              const geometry = getPdfPagedLayoutGeometry(
                Math.max(1, viewer.clientWidth),
                Math.max(1, viewer.clientHeight),
                cols,
              );
              return clamp(
                Math.round(viewer.scrollLeft / Math.max(1, geometry.advance)),
                0,
                Math.max(0, count - 1),
              );
            };
            const adoptColumn = async (target: number) => {
              const freshCount = Math.max(
                1,
                await measurePagedColumnsSettled(),
              );
              if (token !== navTokenRef.current) return false;
              const startColumn = clamp(
                target,
                0,
                Math.max(0, freshCount - 1),
              );
              const scrolled = await setPagedScrollColumn(startColumn, token);
              if (!scrolled || token !== navTokenRef.current) return false;
              const anchor = computePagedAnchorForColumn(startColumn);
              pinnedPagedAnchorRef.current = anchor;
              currentAnchorRef.current = anchor;
              lastReportedKeyRef.current = "";
              emitPosition(anchor);
              savePagedSnapshot(anchor);
              return true;
            };
            if (dir === "next") {
              if (pagedForwardStackRef.current.length > 0) {
                const nextSnapshot = pagedForwardStackRef.current.pop();
                if (nextSnapshot) {
                  const restored = await restorePagedViewSnapshot(
                    nextSnapshot,
                    token,
                    PAGED_NAV_TIMEOUT_MS,
                  );
                  if (token !== navTokenRef.current) return false;
                  if (restored) {
                    pushPagedHistory(pagedBackStackRef.current, startSnapshot);
                    return true;
                  }
                }
                pagedBackStackRef.current = [];
                pagedForwardStackRef.current = [];
              }
              const startColumn = getCurrentLeftColumn();
              const target = startColumn + cols;
              if (target >= count) {
                const total = Math.max(1, numPagesRef.current);
                let attempts = 0;
                while (
                  target >= count &&
                  pagedRangeRef.current.end < total &&
                  attempts < 16
                ) {
                  const extended = await extendPagedRangeForward(
                    PAGED_EXTEND_BATCH,
                    PAGED_NAV_TIMEOUT_MS,
                    token,
                  );
                  if (token !== navTokenRef.current) return false;
                  if (!extended) break;
                  count = await measurePagedColumnsSettled();
                  if (token !== navTokenRef.current) return false;
                  attempts += 1;
                }
                if (target >= count) return false;
              }
              await ensurePagedCoverageForSpread(
                target,
                PAGED_NAV_TIMEOUT_MS,
                token,
              );
              if (token !== navTokenRef.current) return false;
              count = await measurePagedColumnsSettled();
              if (token !== navTokenRef.current) return false;
              if (target >= count) return false;
              const adopted = await adoptColumn(target);
              if (adopted) {
                pushPagedHistory(pagedBackStackRef.current, startSnapshot);
                pagedForwardStackRef.current = [];
                await trimPagedWindowStart();
              }
              return adopted;
            }
            if (pagedBackStackRef.current.length > 0) {
              const prevSnapshot = pagedBackStackRef.current.pop();
              if (prevSnapshot) {
                const restored = await restorePagedViewSnapshot(
                  prevSnapshot,
                  token,
                  PAGED_NAV_TIMEOUT_MS,
                );
                if (token !== navTokenRef.current) return false;
                if (restored) {
                  pushPagedHistory(pagedForwardStackRef.current, startSnapshot);
                  return true;
                }
              }
              pagedBackStackRef.current = [];
              pagedForwardStackRef.current = [];
            }
            const startColumn = getCurrentLeftColumn();
            const range = pagedRangeRef.current;
            const backTargetColumn = startColumn - cols;
            // Do not expose a trimmed window's first column when it starts
            // with a blank phase spacer; prepend the previous pages instead so
            // the backward step lands on a full column of text.
            const canAdoptBackColumn =
              startColumn > 0 &&
              (range.start <= 1 ||
                (backTargetColumn >= 0 &&
                  (backTargetColumn > 0 ||
                    pagedPrefixHeightRef.current <= 0.5)));
            if (canAdoptBackColumn) {
              const adopted = await adoptColumn(
                Math.max(0, backTargetColumn),
              );
              if (adopted) {
                pushPagedHistory(pagedForwardStackRef.current, startSnapshot);
              }
              return adopted;
            }
            if (range.start <= 1) {
              return startColumn > 0;
            }
            // Prepend earlier pages. Keep the currently displayed anchor as
            // the reference, then move one spread back from its new column.
            const referenceAnchor = currentAnchorRef.current;
            let newStart = Math.max(1, range.start - 1);
            const maxPrepend = Math.min(
              PAGED_EXTEND_BATCH,
              range.start - 1,
            );
            // Preserve the existing window-start page phase while prepending
            // earlier pages. This keeps all already-laid-out pages in the same
            // columns, while the preceding page content fills the former
            // prefix space above the preserved first page instead of trying to
            // force a new (fragmentation-prone) column break on the reference
            // anchor.
            const preservedStartPage = range.start;
            const preservedStartEl = viewer.querySelector<HTMLElement>(
              `[data-pdf-page-number="${preservedStartPage}"]`,
            );
            const preservedStartPhase = getPageTopPhase(preservedStartEl);
            const originalRange = { ...range };
            const originalPrefix = pagedPrefixHeightRef.current;
            const originalTopPaddingMap = pagedPageTopPaddingRef.current;
            const originalTopMarginMap = pagedPageTopMarginRef.current;
            let phasePreserved = false;
            let imagePageBlocked = false;
            let canonicalFrontMatter = false;
            if (preservedStartPhase !== null) {
              const targetPhase = preservedStartPhase;
              const alignPreservedStartPhase = (
                contentHeight: number,
              ): boolean => {
                const seenPhases: number[] = [];
                for (let attempt = 0; attempt < 5; attempt += 1) {
                  if (token !== navTokenRef.current) return false;
                  const startEl = viewer.querySelector<HTMLElement>(
                    `[data-pdf-page-number="${preservedStartPage}"]`,
                  );
                  const phase = getPageTopPhase(startEl);
                  if (phase === null) return false;
                  const delta = targetPhase - phase;
                  const circular =
                    ((delta % contentHeight) + contentHeight) % contentHeight;
                  if (
                    Math.min(circular, contentHeight - circular) <=
                    PAGED_PHASE_MATCH_EPSILON
                  ) {
                    return true;
                  }
                  if (
                    seenPhases.some(
                      (previousPhase) =>
                        Math.abs(previousPhase - phase) <= 0.02,
                    )
                  ) {
                    return false;
                  }
                  seenPhases.push(phase);
                  const nextPrefix =
                    (((pagedPrefixHeightRef.current + delta) %
                      contentHeight) +
                      contentHeight) %
                    contentHeight;
                  applyPagedPrefixHeightNow(nextPrefix);
                }
                return false;
              };
              // Prepending at least one spread of pages fills the previous
              // spread in dual-page mode (and when front-matter pages start
              // in their own columns) instead of repeating a boundary page.
              const initialPrependBatch = Math.min(
                maxPrepend,
                Math.max(1, cols),
              );
              for (
                let batch = initialPrependBatch;
                batch <= maxPrepend;
                batch += 1
              ) {
                const candidateStart = Math.max(1, range.start - batch);
                newStart = candidateStart;
                const basePrefix = getPreferredPagedPrefix(candidateStart);
                applyPagedPrefixHeightNow(basePrefix);
                applyPagedRange({ start: candidateStart, end: range.end });
                const rendered = await waitForPagedRangeRendered(
                  candidateStart,
                  range.end,
                  PAGED_NAV_TIMEOUT_MS,
                  token,
                );
                if (token !== navTokenRef.current) return false;
                if (!rendered) return false;
                await waitForPagedRangeRuntimes(
                  candidateStart,
                  range.start - 1,
                  PAGED_NAV_TIMEOUT_MS,
                  token,
                );
                if (token !== navTokenRef.current) return false;
                applyPagedPageTopStylesNow(
                  pagedPageTopPaddingRef.current,
                  pagedPageTopMarginRef.current,
                );
                if (
                  candidateStart <= pagedFrontMatterBreakEndRef.current
                ) {
                  canonicalFrontMatter = true;
                  break;
                }
                const contentHeight = Math.max(1, getPagedContentHeight());
                let phaseOk = alignPreservedStartPhase(contentHeight);
                if (token !== navTokenRef.current) return false;
                if (!phaseOk) {
                  // A page that overflows its column by a small amount can
                  // trap the following page's phase in a fragmentation dead
                  // zone. Removing the preceding page's top gap lets it fit
                  // cleanly so the preserved page starts at the column top.
                  const lastPrependPage = preservedStartPage - 1;
                  const previousPadMap = pagedPageTopPaddingRef.current;
                  if (
                    lastPrependPage >= candidateStart &&
                    previousPadMap[lastPrependPage] !== 0
                  ) {
                    const nextPadMap = {
                      ...previousPadMap,
                      [lastPrependPage]: 0,
                    };
                    setPagedPageTopPaddingMap(nextPadMap);
                    applyPagedPageTopStylesNow(
                      nextPadMap,
                      pagedPageTopMarginRef.current,
                    );
                    if (token !== navTokenRef.current) return false;
                    phaseOk = alignPreservedStartPhase(contentHeight);
                    if (token !== navTokenRef.current) return false;
                    if (!phaseOk) {
                      setPagedPageTopPaddingMap(previousPadMap);
                      applyPagedPageTopStylesNow(
                        previousPadMap,
                        pagedPageTopMarginRef.current,
                      );
                      if (token !== navTokenRef.current) return false;
                    }
                  }
                }
                if (!phaseOk) {
                  let addedImageOnly = false;
                  for (
                    let page = candidateStart;
                    page < preservedStartPage;
                    page += 1
                  ) {
                    const model = await sessionRef.current
                      .getPageText(page)
                      .catch(() => null);
                    if (!model || model.chars > 0) continue;
                    const images = await sessionRef.current
                      .getPageImages(page)
                      .catch(() => []);
                    if (images.length > 0) {
                      addedImageOnly = true;
                      break;
                    }
                  }
                  if (addedImageOnly) {
                    imagePageBlocked = true;
                    break;
                  }
                  continue;
                }
                const candidateColumn = await locatePagedColumnForAnchor(
                  referenceAnchor.page,
                  referenceAnchor.offset,
                  undefined,
                  PAGED_NAV_TIMEOUT_MS,
                );
                if (token !== navTokenRef.current) return false;
                if (
                  candidateColumn !== null &&
                  candidateColumn >= cols &&
                  (candidateColumn > cols ||
                    pagedPrefixHeightRef.current <= 0.5)
                ) {
                  phasePreserved = true;
                  break;
                }
              }
            }
            if (
              imagePageBlocked &&
              backTargetColumn >= 0 &&
              (backTargetColumn > 0 ||
                range.start <= 1 ||
                originalPrefix <= 0.5)
            ) {
              setPagedPageTopPaddingMap(originalTopPaddingMap);
              setPagedPageTopMarginMap(originalTopMarginMap);
              applyPagedPageTopStylesNow(
                originalTopPaddingMap,
                originalTopMarginMap,
              );
              applyPagedPrefixHeightNow(originalPrefix);
              applyPagedRange(originalRange);
              const restored = await waitForPagedRangeRendered(
                originalRange.start,
                originalRange.end,
                PAGED_NAV_TIMEOUT_MS,
                token,
              );
              if (token !== navTokenRef.current) return false;
              if (!restored) return false;
              const adopted = await adoptColumn(backTargetColumn);
              if (adopted) {
                pushPagedHistory(pagedForwardStackRef.current, startSnapshot);
              }
              return adopted;
            }
            if (!phasePreserved && !canonicalFrontMatter) {
              // Fallback: align the reference anchor directly, adjusting the
              // anchor page's top padding if fragmentation snaps the baseline.
              // Prepending the full batch at once usually provides enough
              // preceding columns; retrying smaller batches only repeats the
              // same fragmentation dead zone.
              {
                const candidateStart = Math.max(1, range.start - maxPrepend);
                newStart = candidateStart;
                const basePrefix = getPreferredPagedPrefix(candidateStart);
                applyPagedPrefixHeightNow(basePrefix);
                applyPagedRange({ start: candidateStart, end: range.end });
                const prependRendered = await waitForPagedRangeRendered(
                  candidateStart,
                  range.end,
                  PAGED_NAV_TIMEOUT_MS,
                  token,
                );
                if (token !== navTokenRef.current) return false;
                if (!prependRendered) return false;
                await waitForPagedRangeRuntimes(
                  candidateStart,
                  range.start - 1,
                  PAGED_NAV_TIMEOUT_MS,
                  token,
                );
                if (token !== navTokenRef.current) return false;
                applyPagedPageTopStylesNow(
                  pagedPageTopPaddingRef.current,
                  pagedPageTopMarginRef.current,
                );
                await alignPagedReferenceAnchor(
                  referenceAnchor.page,
                  referenceAnchor.offset,
                  token,
                  PAGED_NAV_TIMEOUT_MS,
                  true,
                );
                if (token !== navTokenRef.current) return false;
              }
            }
            count = await measurePagedColumnsSettled();
            if (token !== navTokenRef.current) return false;
            let referenceColumn = await locatePagedColumnForAnchor(
              referenceAnchor.page,
              referenceAnchor.offset,
              undefined,
              PAGED_NAV_TIMEOUT_MS,
            );
            if (token !== navTokenRef.current) return false;
            if (referenceColumn === null) {
              referenceColumn =
                computePagedColumnForAnchorNow(
                  referenceAnchor.page,
                  referenceAnchor.offset,
                ) ?? 0;
            }
            let attempts = 0;
            while (
              !phasePreserved &&
              !canonicalFrontMatter &&
              newStart > 1 &&
              attempts < 8 &&
              (referenceColumn < cols ||
                (referenceColumn === cols &&
                  pagedPrefixHeightRef.current > 0.5))
            ) {
              const prevStart = newStart;
              newStart = Math.max(1, newStart - 1);
              const basePrefix = getPreferredPagedPrefix(newStart);
              applyPagedPrefixHeightNow(basePrefix);
              applyPagedRange({ start: newStart, end: range.end });
              const rendered = await waitForPagedRangeRendered(
                newStart,
                range.end,
                PAGED_NAV_TIMEOUT_MS,
                token,
              );
              if (token !== navTokenRef.current) return false;
              if (!rendered) return false;
              await waitForPagedRangeRuntimes(
                newStart,
                prevStart - 1,
                PAGED_NAV_TIMEOUT_MS,
                token,
              );
              if (token !== navTokenRef.current) return false;
              applyPagedPageTopStylesNow(
                pagedPageTopPaddingRef.current,
                pagedPageTopMarginRef.current,
              );
              await alignPagedReferenceAnchor(
                referenceAnchor.page,
                referenceAnchor.offset,
                token,
                PAGED_NAV_TIMEOUT_MS,
                true,
              );
              if (token !== navTokenRef.current) return false;
              count = await measurePagedColumnsSettled();
              if (token !== navTokenRef.current) return false;
              const nextRef = await locatePagedColumnForAnchor(
                referenceAnchor.page,
                referenceAnchor.offset,
                undefined,
                PAGED_NAV_TIMEOUT_MS,
              );
              if (token !== navTokenRef.current) return false;
              referenceColumn =
                nextRef ??
                computePagedColumnForAnchorNow(
                  referenceAnchor.page,
                  referenceAnchor.offset,
                ) ??
                referenceColumn;
              attempts += 1;
            }
            const limit = PAGED_TRIM_WINDOW_SIZE;
            if (range.end - newStart + 1 > limit) {
              const end = Math.min(
                range.end,
                Math.max(referenceAnchor.page, newStart + limit - 1),
              );
              applyPagedRange({ start: newStart, end });
              const rendered = await waitForPagedRangeRendered(
                newStart,
                end,
                PAGED_NAV_TIMEOUT_MS,
                token,
              );
              if (token !== navTokenRef.current) return false;
              if (!rendered) return false;
              count = await measurePagedColumnsSettled();
              if (token !== navTokenRef.current) return false;
            }
            // If the reference anchor could not be aligned to a column top
            // (fragmentation dead zones can snap a prefix phase), the column
            // containing it still holds the preceding text above the anchor.
            // Include it instead of stepping past it and skipping that text.
            let referenceAtColumnTop =
              phasePreserved ||
              isPagedAnchorAtColumnTop(
                referenceAnchor.page,
                referenceAnchor.offset,
              );
            if (canonicalFrontMatter && !referenceAtColumnTop) {
              const runtime = registryRef.current.get(referenceAnchor.page);
              const pageEl =
                (runtime?.pageEl?.isConnected ? runtime.pageEl : null) ??
                viewer.querySelector<HTMLElement>(
                  `[data-pdf-page-number="${referenceAnchor.page}"]`,
                );
              const contentHeight = Math.max(1, getPagedContentHeight());
              if (runtime && pageEl) {
                if (referenceAnchor.offset <= 0) {
                  const phase = getPageTopPhase(pageEl);
                  if (phase !== null) {
                    referenceAtColumnTop =
                      Math.min(phase, contentHeight - phase) <= 2;
                  }
                } else {
                  const rect = getPdfPageAnchorRect(
                    runtime,
                    pageEl,
                    referenceAnchor.offset,
                  );
                  if (rect) {
                    const columnTop =
                      viewer.getBoundingClientRect().top +
                      PDF_PAGED_PAD_TOP;
                    const rel = rect.top - columnTop;
                    const norm =
                      ((rel % contentHeight) + contentHeight) %
                      contentHeight;
                    referenceAtColumnTop =
                      Math.min(norm, contentHeight - norm) <= 8;
                  }
                }
              }
            }
            const backStep = referenceAtColumnTop ? cols : cols - 1;
            const target = Math.max(0, referenceColumn - backStep);
            const adopted = await adoptColumn(target);
            if (adopted) {
              pushPagedHistory(pagedForwardStackRef.current, startSnapshot);
            }
            return adopted;
          } finally {
              freeze?.release();
              if (token === navTokenRef.current) {
                navigationInFlightRef.current = false;
              }
            }
          };
          const next = pagedTurnChainRef.current
            .catch(() => false)
            .then(run, run)
            .then((result) => {
              if (result) pagedEntryNavigateFlagRef.current = true;
              return result;
            });
          pagedTurnChainRef.current = next.catch(() => false);
          return next;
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
          const { advance } = getPdfPagedLayoutGeometry(
            Math.max(1, viewer.clientWidth),
            Math.max(1, viewer.clientHeight),
            cols,
          );
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / Math.max(1, advance)),
            0,
            Math.max(0, count - 1),
          );
          const total = Math.max(1, numPagesRef.current);
          const range = pagedRangeRef.current;
          if (dir === "next") {
            return (
              pagedForwardStackRef.current.length > 0 ||
              currentColumn + cols < count ||
              range.end < total
            );
          }
          return (
            pagedBackStackRef.current.length > 0 ||
            currentColumn > 0 ||
            range.start > 1
          );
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
          const count = Math.max(1, measurePagedColumns());
          const cols = getColsPerSpread();
          const { advance } = getPdfPagedLayoutGeometry(
            Math.max(1, viewer.clientWidth),
            Math.max(1, viewer.clientHeight),
            cols,
          );
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / Math.max(1, advance)),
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
          const cols = getColsPerSpread();
          const { advance } = getPdfPagedLayoutGeometry(
            Math.max(1, viewer.clientWidth),
            Math.max(1, viewer.clientHeight),
            cols,
          );
          const currentColumn = clamp(
            Math.round(viewer.scrollLeft / Math.max(1, advance)),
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
      alignPagedReferenceAnchor,
      applyPagedPageTopStylesNow,
      applyPagedPrefixHeightNow,
      applyPagedRange,
      capturePagedViewSnapshot,
      computePagedAnchorForColumn,
      computeTopAnchor,
      computePagedColumnForAnchorNow,
      emitPosition,
      ensurePagedCoverageForSpread,
      extendPagedRangeForward,
      getColsPerSpread,
      getPageTopPhase,
      getPagedContentHeight,
      getPreferredPagedPrefix,
      goToAnchorInternal,
      isPagedAnchorAtColumnTop,
      locatePagedColumnForAnchor,
      measurePagedColumns,
      measurePagedColumnsSettled,
      restorePagedViewSnapshot,
      savePagedSnapshot,
      scrollElRef,
      setPagedPageTopMarginMap,
      setPagedPageTopPaddingMap,
      setPagedScrollColumn,
      trimPagedWindowStart,
      waitForPagedRangeRendered,
      waitForPagedRangeRuntimes,
    ],
  );

  useLayoutEffect(() => {
    apiRef.current = handle;
    return () => {
      if (apiRef.current === handle) apiRef.current = null;
    };
  }, [apiRef, handle]);

  useEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    if (readingMode === "paginated" && pinnedPagedAnchorRef.current) return;
    const timer = setTimeout(() => {
      if (
        readingMode === "paginated" &&
        (navigationInFlightRef.current || pinnedPagedAnchorRef.current)
      ) {
        return;
      }
      const anchor = computeTopAnchor();
      emitPosition(anchor);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    computeTopAnchor,
    emitPosition,
    layoutVersion,
    readingMode,
    scrollElRef,
    textStatus,
  ]);

  // Persist the paged view snapshot when layout/range settles.
  useEffect(() => {
    if (readingMode !== "paginated" || textStatus !== "hasText") return;
    const timer = setTimeout(() => {
      if (readingModeRef.current !== "paginated") return;
      if (navigationInFlightRef.current) return;
      savePagedSnapshot(currentAnchorRef.current);
    }, 120);
    return () => clearTimeout(timer);
  }, [
    box.height,
    box.width,
    layoutVersion,
    pageCount,
    pagedRange.end,
    pagedRange.start,
    readingMode,
    savePagedSnapshot,
    textStatus,
  ]);

  // Persist the scrolled view snapshot when layout/range settles.
  useEffect(() => {
    if (readingMode !== "scrolled" || textStatus !== "hasText") return;
    if (jumpInProgressRef.current !== null) return;
    scheduleScrolledSnapshotSave(180);
  }, [
    box.height,
    box.width,
    heightVersion,
    layoutVersion,
    readingMode,
    scheduleScrolledSnapshotSave,
    scrollRange.end,
    scrollRange.start,
    textStatus,
  ]);

  // Measure paged columns after layout changes.
  useLayoutEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    if (readingMode === "paginated") {
      if (box.width <= 0 || box.height <= 0) return;
      measurePagedColumns();
      const allowDuringNav = allowPinnedSyncReflowRef.current;
      if (allowDuringNav) allowPinnedSyncReflowRef.current = false;
      if (
        pinnedPagedAnchorRef.current &&
        (!navigationInFlightRef.current || allowDuringNav)
      ) {
        reapplyPinnedPagedAnchor(allowDuringNav);
      }
      if (navigationInFlightRef.current) return;
      // Clamp scroll to a valid column start after reflow.
      const cols = getColsPerSpread();
      const { advance } = getPdfPagedLayoutGeometry(
        Math.max(1, viewer.clientWidth),
        Math.max(1, viewer.clientHeight),
        cols,
      );
      const count = Math.max(1, pageCountRef.current);
      const column = clamp(
        Math.round(viewer.scrollLeft / Math.max(1, advance)),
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
    getColsPerSpread,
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
      const anchor = computeTopAnchor();
      emitPosition(anchor);
      scheduleScrolledSnapshotSave(160);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    computeTopAnchor,
    emitPosition,
    measureScrolledPages,
    readingMode,
    scheduleScrolledSnapshotSave,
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
    const imageLayer = imageTtsOverlayRef.current;
    const track = trackRef.current;
    if (!layer || !track) return;
    const hasHighlights = highlightSegmentsByPage.size > 0;
    const hasTts = Boolean(
      ttsHighlight && (ttsHighlight.image || ttsHighlight.end > ttsHighlight.start),
    );
    if (!hasHighlights && !hasTts) {
      if (layer.childElementCount > 0) layer.replaceChildren();
      if (imageLayer && imageLayer.childElementCount > 0) {
        imageLayer.replaceChildren();
      }
      return;
    }
    const trackRect = track.getBoundingClientRect();
    const fragment = document.createDocumentFragment();
    const imageFragment = document.createDocumentFragment();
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
    if (
      ttsHighlight &&
      (ttsHighlight.image || ttsHighlight.end > ttsHighlight.start)
    ) {
      const runtime = registry.get(ttsHighlight.page);
      if (runtime) {
        const ttsBorder = `1.5px solid ${String(ttsHighlight.border)}`;
        if (ttsHighlight.image) {
          const rect = getPdfExtractedImageElementRect(
            runtime.pageEl,
            ttsHighlight.image.index,
          );
          if (rect) {
            appendOverlayRects(
              imageFragment,
              trackRect,
              "neo-pdf-tts-rect neo-pdf-tts-image-rect",
              [rect],
              String(ttsHighlight.background),
              { border: ttsBorder },
            );
          }
        } else {
          const rawRects = getPdfPageRectForOffsets(
            runtime,
            ttsHighlight.start,
            ttsHighlight.end,
          );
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
    }
    layer.replaceChildren(fragment);
    if (imageLayer) imageLayer.replaceChildren(imageFragment);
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
    pagedPrefixHeight,
    pagedRange.end,
    pagedRange.start,
    scrollRange.end,
    scrollRange.start,
  ]);

  const isPaged = readingMode === "paginated";
  const colsPerSpread = isPaged && isDoublePage ? 2 : 1;
  const pagedGeometry = getPdfPagedLayoutGeometry(
    Math.max(1, box.width),
    Math.max(1, box.height),
    colsPerSpread,
    pagedLineHeight,
  );
  const padX = pagedGeometry.padX;
  const contentWidth = pagedGeometry.contentWidth;
  const columnGap = pagedGeometry.gap;
  const columnWidth = pagedGeometry.columnWidth;
  const pagedAdvance = pagedGeometry.advance;
  const trackWidth =
    Math.max(1, box.width) +
    Math.max(0, Math.max(1, pageCount) - 1) * pagedAdvance;
  const contentHeight = pagedGeometry.contentHeight;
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
        lineHeight: `${pagedLineHeight}px`,
        ["--neo-pdf-page-content-height" as string]: `${contentHeight}px`,
        ["--neo-pdf-lh" as string]: `${pagedLineHeight}px`,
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
                  paddingTop: `${PDF_PAGED_PAD_TOP}px`,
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
              <>
                <div
                  className="neo-pdf-text-paged-prefix"
                  aria-hidden="true"
                  style={{
                    height: `${pagedPrefixHeight}px`,
                    margin: 0,
                    padding: 0,
                    border: 0,
                    breakInside: "auto",
                    pointerEvents: "none",
                  }}
                />
                {pagedPageNumbers.map((pageNumber) => (
                  <PdfExtractedPage
                    key={pageNumber}
                    session={session}
                    pageNumber={pageNumber}
                    registry={registry}
                    onOpenImage={onOpenImage}
                    topPadding={pagedPageTopPadding[pageNumber]}
                    topMargin={pagedPageTopMargin[pageNumber]}
                    columnBreakBefore={
                      pageNumber >= 2 &&
                      pageNumber <= pagedFrontMatterLayout.columnBreakEnd &&
                      pageNumber > pagedRange.start
                    }
                  />
                ))}
              </>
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
          <div
            ref={imageTtsOverlayRef}
            className="neo-pdf-text-image-overlay-layer"
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );
}

export default memo(PdfExtractedDocumentView);
