import { useEffect, useRef, useState } from "react";
import { EpubCFI } from "epubjs";
import localforage from "localforage";
import {
  clearHighlightTombstone,
  recordHighlightTombstone,
  type HighlightColor,
} from "../../utils/sync";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
  sortHighlightsDescending,
  type ContextCardAnchor,
  type DeleteMenuState,
  type HighlightItem,
  type NoteModalState,
  type ReadingMode,
  type SelectionEdgeTurnIndicator,
  type SelectionHandleEdge,
  type SelectionHandlePoint,
  type SelectionOverlayGeometry,
  type SelectionOverlayRect,
  type SelectionPageTurnResult,
  type TocItem,
} from "./readerUtils";
import {
  createInitialHighlightGestureState,
  getCardAnchorFromPoint,
  getCardAnchorFromRect,
  getScrollOffsets,
  getVisibleRectForRange,
  type HighlightGestureState,
} from "./readerDomUtils";
import { setDocumentSelectionTint } from "./readerTheme";

interface CustomSelectionEntry {
  range: Range;
  doc: Document;
  contents: any;
  iframeEl: Element | null;
}

type SelectionDragKind = "handle" | "mouse" | "touch";

interface SelectionDragState {
  kind: SelectionDragKind;
  edge: SelectionHandleEdge;
  entry: CustomSelectionEntry;
  fixedNode: Node;
  fixedOffset: number;
  originalRange: Range;
  pointerStartX: number;
  pointerStartY: number;
  offsetX: number;
  offsetY: number;
  moveThreshold: number;
  hasMoved: boolean;
  movingSide: SelectionHandleEdge | null;
  lastClientX: number;
  lastClientY: number;
  edgeDir: "prev" | "next" | null;
  edgeBlockedDir: "prev" | "next" | null;
  edgeTimer: ReturnType<typeof setTimeout> | null;
  edgeTurnInFlight: boolean;
  edgeTurnDir: "prev" | "next" | null;
  edgeHoldBroken: boolean;
  edgePaused: boolean;
  cancelled: boolean;
  activated: boolean;
  nativeRange: Range | null;
  wordRange: Range | null;
}

interface ActiveHighlightEdit {
  originalCfi: string;
  originalRange: Range;
  originalHighlight: HighlightItem;
  entry: CustomSelectionEntry;
  dirty: boolean;
}

const PAGED_EDGE_ZONE_PX = 32;
const PAGED_EDGE_FIRST_TURN_MS = 3000;
const PAGED_EDGE_REPEAT_TURN_MS = 1500;
const POINTER_EDGE_SLOP_PX = 3;

interface SelectionEdgeTurnTarget {
  direction: "prev" | "next";
  edgeOffset: number;
}

interface UseHighlightsParams {
  bookId: string;
  book: any;
  rendition: any;
  toc: TocItem[];
  locationsPromiseRef: { readonly current: Promise<any> | null };
  viewerRef: { readonly current: HTMLDivElement | null };
  readerViewportRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { current: any };
  readingModeRef: { readonly current: ReadingMode };
  turnPaginatedPageWithinChapterRef: {
    readonly current: (
      dir: "prev" | "next",
    ) => Promise<SelectionPageTurnResult>;
  };
  canTurnPaginatedPageWithinChapterRef: {
    readonly current: (dir: "prev" | "next") => boolean;
  };
  showSidebar: boolean;
  sidebarTab: "toc" | "highlights" | "photos";
  highlightColorOrder: HighlightColor[];
  clearPendingBarToggleTimer: () => void;
  onPrepareNoteOverlay: () => void;
  onCloseNoteOverlay: (closeFn: () => void) => void;
}

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Range.getClientRects() can return overlapping boxes (for example a full-line
// box plus boxes for nested inline spans). Drawing each box as its own
// translucent layer double-composites the overlap, so reduce them to a disjoint
// union before rendering.
const normalizeSelectionRects = (
  rects: SelectionOverlayRect[],
): SelectionOverlayRect[] => {
  const EPS = 0.5;
  const bounds = rects
    .map((rect) => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }))
    .filter(
      (rect) =>
        rect.right - rect.left >= EPS && rect.bottom - rect.top >= EPS,
    );
  if (bounds.length === 0) return [];

  // Larger boxes first so full-line boxes absorb contained inline fragments.
  bounds.sort((a, b) => {
    const areaA = (a.right - a.left) * (a.bottom - a.top);
    const areaB = (b.right - b.left) * (b.bottom - b.top);
    return areaB - areaA || a.top - b.top || a.left - b.left;
  });

  const disjoint: RectBounds[] = [];
  for (const rect of bounds) {
    let pieces: RectBounds[] = [rect];
    for (const solid of disjoint) {
      const next: RectBounds[] = [];
      for (const piece of pieces) {
        if (
          solid.right <= piece.left + EPS ||
          solid.left >= piece.right - EPS ||
          solid.bottom <= piece.top + EPS ||
          solid.top >= piece.bottom - EPS
        ) {
          next.push(piece);
          continue;
        }
        if (piece.left < solid.left - EPS) {
          next.push({
            left: piece.left,
            right: solid.left,
            top: piece.top,
            bottom: piece.bottom,
          });
        }
        if (solid.right < piece.right - EPS) {
          next.push({
            left: solid.right,
            right: piece.right,
            top: piece.top,
            bottom: piece.bottom,
          });
        }
        const midLeft = Math.max(piece.left, solid.left);
        const midRight = Math.min(piece.right, solid.right);
        if (piece.top < solid.top - EPS) {
          next.push({
            left: midLeft,
            right: midRight,
            top: piece.top,
            bottom: solid.top,
          });
        }
        if (solid.bottom < piece.bottom - EPS) {
          next.push({
            left: midLeft,
            right: midRight,
            top: solid.bottom,
            bottom: piece.bottom,
          });
        }
      }
      pieces = next.filter(
        (piece) =>
          piece.right - piece.left >= EPS &&
          piece.bottom - piece.top >= EPS,
      );
      if (pieces.length === 0) break;
    }
    disjoint.push(...pieces);
  }

  // Join touching fragments on the same line so adjacent inline spans render
  // as one continuous highlight without seam artifacts.
  const merged: RectBounds[] = [];
  const sorted = [...disjoint].sort(
    (a, b) => a.top - b.top || a.left - b.left || a.bottom - b.bottom,
  );
  for (const rect of sorted) {
    const target = { ...rect };
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        const existing = merged[i];
        if (
          Math.abs(existing.top - target.top) <= EPS &&
          Math.abs(existing.bottom - target.bottom) <= EPS &&
          target.left <= existing.right + EPS &&
          target.right >= existing.left - EPS
        ) {
          target.left = Math.min(target.left, existing.left);
          target.right = Math.max(target.right, existing.right);
          target.top = Math.min(target.top, existing.top);
          target.bottom = Math.max(target.bottom, existing.bottom);
          merged.splice(i, 1);
          mergedAny = true;
        }
      }
    }
    merged.push(target);
  }

  return merged
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .map((rect) => ({
      left: rect.left,
      top: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }));
};

export function useHighlights({
  bookId,
  book,
  rendition,
  toc,
  locationsPromiseRef,
  viewerRef,
  readerViewportRef,
  activeContentsRef,
  readingModeRef,
  turnPaginatedPageWithinChapterRef,
  canTurnPaginatedPageWithinChapterRef,
  showSidebar,
  sidebarTab,
  highlightColorOrder,
  clearPendingBarToggleTimer,
  onPrepareNoteOverlay,
  onCloseNoteOverlay,
}: UseHighlightsParams) {
  const bookHighlightsKey = `highlights-${bookId}`;
  const defaultHighlightColor = highlightColorOrder[0] ?? "blue";
  const defaultHighlightColorRef = useRef<HighlightColor>(defaultHighlightColor);
  defaultHighlightColorRef.current = defaultHighlightColor;

  const [selectionText, setSelectionText] = useState<string>("");
  const [highlightsList, setHighlightsList] = useState<HighlightItem[]>([]);
  const [notedHighlights, setNotedHighlights] = useState<HighlightItem[]>([]);
  const [highlightsSearch, setHighlightsSearch] = useState<string>("");
  const [deleteMenu, setDeleteMenu] = useState<DeleteMenuState | null>(null);
  const deleteMenuRef = useRef(deleteMenu);
  deleteMenuRef.current = deleteMenu;

  const [noteModal, setNoteModal] = useState<NoteModalState | null>(null);
  const noteModalRef = useRef(noteModal);
  noteModalRef.current = noteModal;

  const [contextCardAnchor, setContextCardAnchor] =
    useState<ContextCardAnchor | null>(null);

  const [isHighlightModified, setIsHighlightModified] = useState(false);
  const previewedExistingHighlightRef = useRef<HighlightItem | null>(null);
  const hiddenExistingForPreviewRef = useRef<HighlightItem | null>(null);
  // Event listeners registered during the reader mount effect close over the
  // callbacks from that render, when rendition/book state can still be null.
  // Keep live refs so preview restore/finalize helpers always see the current
  // rendition even inside those long-lived listeners.
  const renditionRef = useRef(rendition);
  renditionRef.current = rendition;
  const bookRef = useRef(book);
  bookRef.current = book;

  const pendingHighlight = useRef<{ cfi: string; contents: any } | null>(null);
  const pendingHighlightSaveRef = useRef<Map<string, Promise<void>>>(new Map());
  const renderedHighlightColorsRef = useRef<Map<string, HighlightColor>>(
    new Map(),
  );
  const highlightsByCfiRef = useRef<Map<string, HighlightItem>>(new Map());
  const highlightsLoadedRef = useRef<boolean>(false);
  const highlightsLoadGenRef = useRef<number>(0);
  const lastTapViewportRef = useRef<{ x: number; y: number } | null>(null);
  const highlightGestureRef = useRef<HighlightGestureState>(
    createInitialHighlightGestureState(),
  );
  const highlightClickClaimedRef = useRef<boolean>(false);
  const lastTapDocRef = useRef<Document | null>(null);
  const lastSelectedAtRef = useRef<number>(0);
  const isMouseDownRef = useRef<boolean>(false);
  const isTouchSelectingRef = useRef<boolean>(false);
  const pendingSelectionRef = useRef<{ cfi: string; contents: any } | null>(
    null,
  );
  const committedSelectionCfiRef = useRef<string | null>(null);
  const lastSelectionChangeAtRef = useRef<number>(0);
  const selectionCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const selectionEmptyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pointerSelectionDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const dismissedSelectionOnPointerRef = useRef<boolean>(false);
  const [selectionGeometry, setSelectionGeometry] =
    useState<SelectionOverlayGeometry | null>(null);
  const selectionGeometryRef = useRef<SelectionOverlayGeometry | null>(null);
  const setSelectionGeometryState = (
    next: SelectionOverlayGeometry | null,
  ) => {
    selectionGeometryRef.current = next;
    setSelectionGeometry(next);
  };
  const [selectionHighlightColor, setSelectionHighlightColor] =
    useState<HighlightColor | null>(null);
  const [selectionEdgeTurnIndicator, setSelectionEdgeTurnIndicator] =
    useState<SelectionEdgeTurnIndicator | null>(null);
  const edgeTurnIndicatorTokenRef = useRef(0);
  const [customSelectionActive, setCustomSelectionActive] = useState(false);
  const [selectionHandlesHidden, setSelectionHandlesHidden] = useState(false);
  const customSelectionRef = useRef<CustomSelectionEntry | null>(null);
  const selectionDragRef = useRef<SelectionDragState | null>(null);
  const activeHighlightEditRef = useRef<ActiveHighlightEdit | null>(null);
  const previewTintColorRef = useRef<HighlightColor | null>(null);

  const clearSelectionEdgeTimer = (
    drag: SelectionDragState | null | undefined,
  ) => {
    if (drag?.edgeTimer) {
      clearTimeout(drag.edgeTimer);
      drag.edgeTimer = null;
    }
  };

  const clearSelectionEdgeHold = (
    drag: SelectionDragState | null | undefined,
    blockedDir: "prev" | "next" | null = null,
  ) => {
    if (drag) {
      clearSelectionEdgeTimer(drag);
      drag.edgeDir = null;
      drag.edgeBlockedDir = blockedDir;
    }
    setSelectionEdgeTurnIndicator(null);
  };

  const pauseSelectionEdgeAutoTurn = () => {
    const drag = selectionDragRef.current;
    if (!drag) return;
    drag.edgePaused = true;
    if (drag.edgeTurnInFlight) drag.edgeHoldBroken = true;
    clearSelectionEdgeHold(drag);
  };

  const syncNotedHighlightsFromMap = (map: Map<string, HighlightItem>) => {
    const nextNoted: HighlightItem[] = [];
    map.forEach((hl) => {
      if (hl.note?.trim()) {
        nextNoted.push(hl);
      }
    });
    setNotedHighlights((prev) => {
      if (
        prev.length === nextNoted.length &&
        prev.every(
          (item, i) =>
            item.cfi === nextNoted[i].cfi &&
            item.note === nextNoted[i].note &&
            item.noteUpdatedAt === nextNoted[i].noteUpdatedAt,
        )
      ) {
        return prev;
      }
      return nextNoted;
    });
  };

  const clearSelectionCommitTimer = () => {
    if (selectionCommitTimerRef.current) {
      clearTimeout(selectionCommitTimerRef.current);
      selectionCommitTimerRef.current = null;
    }
  };

  const clearSelectionEmptyTimer = () => {
    if (selectionEmptyTimerRef.current) {
      clearTimeout(selectionEmptyTimerRef.current);
      selectionEmptyTimerRef.current = null;
    }
  };

  const clearPointerSelectionDismissTimer = () => {
    if (pointerSelectionDismissTimerRef.current) {
      clearTimeout(pointerSelectionDismissTimerRef.current);
      pointerSelectionDismissTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (pointerSelectionDismissTimerRef.current) {
        clearTimeout(pointerSelectionDismissTimerRef.current);
        pointerSelectionDismissTimerRef.current = null;
      }
    };
  }, []);

  const getContentsForDoc = (targetDoc: Document | null) => {
    if (!targetDoc) return activeContentsRef.current;
    if (activeContentsRef.current?.document === targetDoc) {
      return activeContentsRef.current;
    }
    try {
      const raw = renditionRef.current?.getContents?.();
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return (
        list.find((c: any) => c?.document === targetDoc) ??
        activeContentsRef.current
      );
    } catch {
      return activeContentsRef.current;
    }
  };

  const getRenderedDocs = (extraDoc?: Document | null): Document[] => {
    const docs = new Set<Document>();
    const add = (doc: Document | null | undefined) => {
      if (doc?.documentElement) docs.add(doc);
    };
    add(extraDoc);
    add(lastTapDocRef.current);
    add(activeContentsRef.current?.document);
    add(pendingHighlight.current?.contents?.document);
    try {
      const raw = renditionRef.current?.getContents?.();
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      list.forEach((contents: any) => add(contents?.document));
    } catch {
      // Ignore while rendition is tearing down
    }
    try {
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe) => {
        add(iframe.contentDocument);
      });
    } catch {
      // Ignore inaccessible frames
    }
    return Array.from(docs);
  };

  const applyPreviewSelectionTint = (
    color: HighlightColor | null,
    extraDoc?: Document | null,
  ) => {
    const resolved = color ? normalizeHighlightColor(color) : null;
    previewTintColorRef.current = resolved;
    const fill = resolved ? HIGHLIGHT_COLOR_CONFIG[resolved].fill : null;
    getRenderedDocs(extraDoc).forEach((doc) => {
      setDocumentSelectionTint(doc, fill);
    });
  };

  const resolveSelectionIframe = (
    contents: any,
    doc?: Document | null,
  ): Element | null =>
    contents?.window?.frameElement ||
    (doc?.defaultView?.frameElement as Element | null) ||
    viewerRef.current?.querySelector(".epub-container iframe") ||
    viewerRef.current?.querySelector("iframe");

  const computeCfiForRange = (contents: any, range: Range): string | null => {
    try {
      const rawCfi = contents?.cfiFromRange?.(range);
      if (!rawCfi) return null;
      const cfi = typeof rawCfi === "string" ? rawCfi : rawCfi.toString();
      return cfi || null;
    } catch {
      return null;
    }
  };

  const getRangeBoundaryClientRect = (
    entry: CustomSelectionEntry,
    edge: SelectionHandleEdge,
  ): {
    left: number;
    right: number;
    top: number;
    bottom: number;
    height: number;
  } | null => {
    const iframeEl =
      entry.iframeEl ?? resolveSelectionIframe(entry.contents, entry.doc);
    if (!iframeEl) return null;
    const iframeRect = iframeEl.getBoundingClientRect();
    let local: {
      left: number;
      right: number;
      top: number;
      bottom: number;
      height: number;
    } | null = null;
    try {
      const boundary = entry.doc.createRange();
      const node =
        edge === "start"
          ? entry.range.startContainer
          : entry.range.endContainer;
      const offset =
        edge === "start" ? entry.range.startOffset : entry.range.endOffset;
      boundary.setStart(node, offset);
      boundary.collapse(true);
      const rect = boundary.getBoundingClientRect();
      if (
        Number.isFinite(rect.left) &&
        Number.isFinite(rect.top) &&
        Number.isFinite(rect.right) &&
        Number.isFinite(rect.bottom) &&
        rect.height > 0
      ) {
        local = {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      }
    } catch {
      local = null;
    }
    if (!local) {
      const raw = Array.from(entry.range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (raw.length > 0) {
        const rect = edge === "start" ? raw[0] : raw[raw.length - 1];
        local = {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      }
    }
    if (!local) return null;
    return {
      left: iframeRect.left + local.left,
      right: iframeRect.left + local.right,
      top: iframeRect.top + local.top,
      bottom: iframeRect.top + local.bottom,
      height: local.height,
    };
  };

  const measureSelectionGeometry = (
    entry: CustomSelectionEntry,
  ): SelectionOverlayGeometry | null => {
    const container = readerViewportRef.current;
    const iframeEl =
      entry.iframeEl ?? resolveSelectionIframe(entry.contents, entry.doc);
    if (!container || !iframeEl) return null;
    if (
      !entry.doc.contains(entry.range.startContainer) ||
      !entry.doc.contains(entry.range.endContainer)
    ) {
      return null;
    }

    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframeEl.getBoundingClientRect();
    const clipLeft = Math.max(containerRect.left, iframeRect.left);
    const clipTop = Math.max(containerRect.top, iframeRect.top);
    const clipRight = Math.min(containerRect.right, iframeRect.right);
    const clipBottom = Math.min(containerRect.bottom, iframeRect.bottom);
    if (clipRight <= clipLeft || clipBottom <= clipTop) return null;

    const rects: SelectionOverlayRect[] = [];
    const rawRects = Array.from(entry.range.getClientRects());
    for (const raw of rawRects) {
      if (raw.width <= 0 || raw.height <= 0) continue;
      const absLeft = iframeRect.left + raw.left;
      const absTop = iframeRect.top + raw.top;
      const absRight = iframeRect.left + raw.right;
      const absBottom = iframeRect.top + raw.bottom;
      const left = Math.max(absLeft, clipLeft) - containerRect.left;
      const top = Math.max(absTop, clipTop) - containerRect.top;
      const right = Math.min(absRight, clipRight) - containerRect.left;
      const bottom = Math.min(absBottom, clipBottom) - containerRect.top;
      if (right - left < 0.5 || bottom - top < 0.5) continue;
      rects.push({
        left,
        top,
        width: right - left,
        height: bottom - top,
      });
    }
    const normalizedRects = normalizeSelectionRects(rects);
    if (normalizedRects.length === 0) return null;

    const clampX = (value: number) =>
      Math.max(12, Math.min(containerRect.width - 12, value));
    const makePoint = (
      edge: SelectionHandleEdge,
    ): SelectionHandlePoint | null => {
      // Use the actual range boundary caret rather than the first/last
      // visible normalized rect. Sorting rects by top-left interleaves
      // columns in a spread and misplaces offscreen endpoints on the
      // current page.
      const boundary = getRangeBoundaryClientRect(entry, edge);
      if (!boundary) return null;
      const anchorX = edge === "start" ? boundary.left : boundary.right;
      const lineTop = boundary.top;
      const lineBottom = boundary.bottom;
      if (
        anchorX < clipLeft - 0.5 ||
        anchorX > clipRight + 0.5 ||
        lineBottom <= clipTop + 0.5 ||
        lineTop >= clipBottom - 0.5
      ) {
        return null;
      }
      const rectTop = lineTop - containerRect.top;
      const height = Math.max(1, lineBottom - lineTop);
      const spaceBelow = containerRect.height - (rectTop + height);
      const spaceAbove = rectTop;
      const placement: "above" | "below" =
        spaceBelow >= 46 || spaceBelow >= spaceAbove ? "below" : "above";
      return {
        x: clampX(anchorX - containerRect.left),
        y: placement === "below" ? rectTop + height : rectTop,
        placement,
      };
    };

    let start = makePoint("start");
    let end = makePoint("end");
    const drag = selectionDragRef.current;
    if (
      drag &&
      drag.entry === entry &&
      drag.hasMoved &&
      drag.movingSide &&
      drag.movingSide !== drag.edge
    ) {
      const swapped = start;
      start = end;
      end = swapped;
    }
    if (drag && drag.entry === entry) {
      // Keep the actively dragged handle mounted even if a page turn or
      // layout refresh temporarily moves its endpoint offscreen. Unmounting
      // the handle would drop pointer capture and could strand the drag.
      const previous = selectionGeometryRef.current;
      if (!start && drag.edge === "start" && previous?.start) {
        start = previous.start;
      }
      if (!end && drag.edge === "end" && previous?.end) {
        end = previous.end;
      }
    }
    return { rects: normalizedRects, start, end };
  };

  const clearCustomSelection = (options?: {
    preserveNativeMouseEdge?: boolean;
  }) => {
    const drag = selectionDragRef.current;
    const preserveNativeMouseEdge = Boolean(
      options?.preserveNativeMouseEdge &&
        drag &&
        drag.kind === "mouse" &&
        !drag.activated,
    );
    if (drag && !preserveNativeMouseEdge) {
      drag.cancelled = true;
      clearSelectionEdgeHold(drag);
      drag.edgeTurnInFlight = false;
      drag.edgeTurnDir = null;
      drag.edgeHoldBroken = false;
      selectionDragRef.current = null;
    }
    customSelectionRef.current = null;
    if (!preserveNativeMouseEdge) {
      setSelectionEdgeTurnIndicator(null);
    }
    setSelectionGeometryState(null);
    setSelectionHighlightColor(null);
    setCustomSelectionActive(false);
    setSelectionHandlesHidden(false);
  };

  const activateCustomSelection = (
    range: Range,
    doc: Document,
    contents: any,
    iframeElOverride?: Element | null,
    highlightColor: HighlightColor | null = null,
  ) => {
    const iframeEl =
      iframeElOverride ?? resolveSelectionIframe(contents, doc);
    const entry: CustomSelectionEntry = {
      range: range.cloneRange(),
      doc,
      contents,
      iframeEl,
    };
    const activeDrag = selectionDragRef.current;
    if (activeDrag) {
      activeDrag.cancelled = true;
      clearSelectionEdgeHold(activeDrag);
    }
    selectionDragRef.current = null;
    setSelectionEdgeTurnIndicator(null);
    customSelectionRef.current = entry;
    setSelectionGeometryState(measureSelectionGeometry(entry));
    setSelectionHighlightColor(
      highlightColor ? normalizeHighlightColor(highlightColor) : null,
    );
    setCustomSelectionActive(true);
    setSelectionHandlesHidden(false);
    setIsHighlightModified(false);
  };

  const restoreHiddenExistingAnnotation = () => {
    const hidden = hiddenExistingForPreviewRef.current;
    const activeRendition = renditionRef.current;
    if (!hidden || !activeRendition) return;
    hiddenExistingForPreviewRef.current = null;
    try {
      attachHighlightAnnotation(
        activeRendition,
        hidden.cfi,
        normalizeHighlightColor(hidden.color),
      );
    } catch {
      // Will also be applied on next `rendered` event
    }
  };

  const hideExistingAnnotationForPreview = (hl: HighlightItem) => {
    if (hiddenExistingForPreviewRef.current?.cfi === hl.cfi) return;
    restoreHiddenExistingAnnotation();
    hiddenExistingForPreviewRef.current = hl;
    renderedHighlightColorsRef.current.delete(hl.cfi);
    try {
      renditionRef.current?.annotations?.remove(hl.cfi, "highlight");
    } catch {
      // Ignore
    }
  };

  const abandonHighlightPreview = () => {
    const hadPreview =
      activeHighlightEditRef.current !== null ||
      previewedExistingHighlightRef.current !== null ||
      hiddenExistingForPreviewRef.current !== null;
    if (!hadPreview) return;
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    restoreHiddenExistingAnnotation();
    applyPreviewSelectionTint(null);
    setIsHighlightModified(false);
  };

  const discardActiveHighlightPreview = (restoreAnnotation = true) => {
    const hadActiveEdit = activeHighlightEditRef.current !== null;
    clearCustomSelection();
    activeHighlightEditRef.current = null;
    if (restoreAnnotation) {
      restoreHiddenExistingAnnotation();
    } else {
      hiddenExistingForPreviewRef.current = null;
    }
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
    applyPreviewSelectionTint(null);
    if (hadActiveEdit) {
      pendingHighlight.current?.contents?.window
        ?.getSelection()
        ?.removeAllRanges();
      pendingHighlight.current = null;
      setSelectionText("");
    }
  };

  const resolveRangeInDoc = (
    cfi: string,
    doc: Document,
    contents: any,
  ): Range | null => {
    try {
      const r = contents?.range?.(cfi);
      if (r && r.startContainer?.ownerDocument === doc) {
        return r;
      }
    } catch {
      // Fallback below
    }
    try {
      const parsed = new EpubCFI(cfi);
      const r = parsed.toRange(doc);
      if (r && r.startContainer?.ownerDocument === doc) {
        return r;
      }
    } catch {
      // Ignore
    }
    return null;
  };

  const scheduleSelectionEmptyCleanup = (targetDoc: Document | null) => {
    if (customSelectionRef.current) return;
    if (pendingHighlight.current && !selectionEmptyTimerRef.current) {
      selectionEmptyTimerRef.current = setTimeout(() => {
        selectionEmptyTimerRef.current = null;
        if (customSelectionRef.current) return;
        if (previewedExistingHighlightRef.current) {
          return;
        }
        const currentSel = targetDoc?.defaultView?.getSelection();
        const currentText =
          currentSel && !currentSel.isCollapsed
            ? currentSel.toString().trim()
            : "";
        if (!currentText && pendingHighlight.current) {
          pendingHighlight.current = null;
          setSelectionText("");
          setContextCardAnchor(null);
        }
      }, 50);
    }
  };

  const schedulePointerSelectionDismissReset = () => {
    if (dismissedSelectionOnPointerRef.current) {
      clearPointerSelectionDismissTimer();
      pointerSelectionDismissTimerRef.current = setTimeout(() => {
        pointerSelectionDismissTimerRef.current = null;
        dismissedSelectionOnPointerRef.current = false;
      }, 120);
    }
  };

  const openContextMenuForSelection = (
    cfiRange: string,
    contents: any,
    range: Range,
    text: string,
  ) => {
    abandonHighlightPreview();
    clearPendingBarToggleTimer();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    lastSelectionChangeAtRef.current = Date.now();
    lastSelectedAtRef.current = Date.now();
    committedSelectionCfiRef.current = cfiRange;
    pendingSelectionRef.current = null;
    const doc =
      range.startContainer?.ownerDocument ||
      contents?.document ||
      lastTapDocRef.current;
    const iframeEl = resolveSelectionIframe(contents, doc);
    const rect =
      getVisibleRectForRange(range, readerViewportRef.current, iframeEl) ||
      range?.getBoundingClientRect?.() ||
      range?.getClientRects?.()?.[0];

    setDeleteMenu(null);
    pendingHighlight.current = { cfi: cfiRange, contents };
    setSelectionText(text);
    setContextCardAnchor(
      getCardAnchorFromRect(readerViewportRef.current, rect, iframeEl),
    );
    if (doc) {
      activateCustomSelection(range, doc, contents, iframeEl);
      doc.defaultView?.getSelection()?.removeAllRanges();
    }
  };

  const promoteTouchSelection = (
    doc: Document | null | undefined,
    contents: any,
  ): boolean => {
    if (!doc?.defaultView) return false;
    const sel = doc.defaultView.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    const text = range.toString().trim();
    if (!text) return false;
    const cfiRange = computeCfiForRange(contents, range);
    if (!cfiRange) return false;
    openContextMenuForSelection(cfiRange, contents, range, text);
    return true;
  };

  const caretPointForSelectionDrag = (
    entry: CustomSelectionEntry,
    clientX: number,
    clientY: number,
  ): { node: Node; offset: number } | null => {
    const iframeEl =
      entry.iframeEl ?? resolveSelectionIframe(entry.contents, entry.doc);
    if (!iframeEl) return null;
    const iframeRect = iframeEl.getBoundingClientRect();
    const localX = Math.max(
      0,
      Math.min(iframeRect.width, clientX - iframeRect.left),
    );
    const localY = Math.max(
      0,
      Math.min(iframeRect.height, clientY - iframeRect.top),
    );
    const anyDoc = entry.doc as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
    };
    if (typeof anyDoc.caretRangeFromPoint === "function") {
      const caret = anyDoc.caretRangeFromPoint(localX, localY);
      if (
        caret?.startContainer &&
        entry.doc.contains(caret.startContainer)
      ) {
        return {
          node: caret.startContainer,
          offset: caret.startOffset,
        };
      }
    }
    if (typeof anyDoc.caretPositionFromPoint === "function") {
      const caret = anyDoc.caretPositionFromPoint(localX, localY);
      if (caret?.offsetNode && entry.doc.contains(caret.offsetNode)) {
        return { node: caret.offsetNode, offset: caret.offset };
      }
    }
    return null;
  };

  const getSelectionEdgeAnchorPoint = (
    entry: CustomSelectionEntry,
    edge: SelectionHandleEdge,
  ): { x: number; y: number } | null => {
    const boundary = getRangeBoundaryClientRect(entry, edge);
    if (!boundary) return null;
    return {
      x: edge === "start" ? boundary.left : boundary.right,
      y: boundary.top + boundary.height / 2,
    };
  };

  const applyTouchSelectionDragPoint = (
    drag: SelectionDragState,
    pointerClientX: number,
    pointerClientY: number,
  ) => {
    const caret = caretPointForSelectionDrag(
      drag.entry,
      pointerClientX,
      pointerClientY,
    );
    if (!caret) return;
    const wordRange = drag.wordRange;
    if (!wordRange) return;
    const doc = drag.entry.doc;
    try {
      const wordStartRange = doc.createRange();
      wordStartRange.setStart(wordRange.startContainer, wordRange.startOffset);
      wordStartRange.collapse(true);
      const wordEndRange = doc.createRange();
      wordEndRange.setStart(wordRange.endContainer, wordRange.endOffset);
      wordEndRange.collapse(true);
      const caretRange = doc.createRange();
      caretRange.setStart(caret.node, caret.offset);
      caretRange.collapse(true);
      const beforeWord =
        caretRange.compareBoundaryPoints(
          Range.START_TO_START,
          wordStartRange,
        ) <= 0;
      const afterWord =
        caretRange.compareBoundaryPoints(
          Range.START_TO_START,
          wordEndRange,
        ) >= 0;
      let nextRange: Range;
      if (beforeWord) {
        nextRange = doc.createRange();
        nextRange.setStart(caret.node, caret.offset);
        nextRange.setEnd(wordRange.endContainer, wordRange.endOffset);
        drag.movingSide = "start";
        drag.fixedNode = wordRange.endContainer;
        drag.fixedOffset = wordRange.endOffset;
      } else if (afterWord) {
        nextRange = doc.createRange();
        nextRange.setStart(wordRange.startContainer, wordRange.startOffset);
        nextRange.setEnd(caret.node, caret.offset);
        drag.movingSide = "end";
        drag.fixedNode = wordRange.startContainer;
        drag.fixedOffset = wordRange.startOffset;
      } else {
        // Pointer is still over the originally selected word.
        nextRange = wordRange.cloneRange();
        drag.movingSide = null;
        drag.fixedNode = wordRange.startContainer;
        drag.fixedOffset = wordRange.startOffset;
      }
      if (!nextRange.toString().trim()) return;
      drag.entry.range = nextRange;
      customSelectionRef.current = drag.entry;
      const nextGeometry = measureSelectionGeometry(drag.entry);
      if (nextGeometry) {
        setSelectionGeometryState(nextGeometry);
      }
    } catch {
      // Ignore invalid transient ranges while dragging.
    }
  };

  const applySelectionDragPoint = (
    drag: SelectionDragState,
    pointerClientX: number,
    pointerClientY: number,
  ) => {
    if (drag.kind === "touch") {
      applyTouchSelectionDragPoint(drag, pointerClientX, pointerClientY);
      return;
    }
    const caret = caretPointForSelectionDrag(
      drag.entry,
      pointerClientX - drag.offsetX,
      pointerClientY - drag.offsetY,
    );
    if (!caret) return;
    const doc = drag.entry.doc;
    try {
      const fixedRange = doc.createRange();
      fixedRange.setStart(drag.fixedNode, drag.fixedOffset);
      fixedRange.collapse(true);
      const movingRange = doc.createRange();
      movingRange.setStart(caret.node, caret.offset);
      movingRange.collapse(true);
      const movingFirst =
        movingRange.compareBoundaryPoints(
          Range.START_TO_START,
          fixedRange,
        ) < 0;
      const nextRange = doc.createRange();
      if (movingFirst) {
        nextRange.setStart(
          movingRange.startContainer,
          movingRange.startOffset,
        );
        nextRange.setEnd(fixedRange.startContainer, fixedRange.startOffset);
      } else {
        nextRange.setStart(
          fixedRange.startContainer,
          fixedRange.startOffset,
        );
        nextRange.setEnd(
          movingRange.startContainer,
          movingRange.startOffset,
        );
      }
      if (!nextRange.toString().trim()) return;
      drag.movingSide = movingFirst ? "start" : "end";
      drag.entry.range = nextRange;
      customSelectionRef.current = drag.entry;
      const nextGeometry = measureSelectionGeometry(drag.entry);
      if (nextGeometry) {
        setSelectionGeometryState(nextGeometry);
      }
    } catch {
      // Ignore invalid transient ranges while dragging.
    }
  };

  const normalizeSelectionDragPointer = (
    clientX: number,
    clientY: number,
  ) => {
    const viewportWidth =
      window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight || 0;
    const normalizeAxis = (value: number, max: number) => {
      // Window borders, fractional layout offsets, and iframe coordinate
      // rounding can report a pointer resting at the viewport edge as a few
      // pixels outside it (e.g. -0.5 or -1). Treat that as the edge itself.
      if (value < 0 && value >= -POINTER_EDGE_SLOP_PX) return 0;
      if (value > max && value <= max + POINTER_EDGE_SLOP_PX) return max;
      return value;
    };
    return {
      clientX: normalizeAxis(clientX, viewportWidth),
      clientY: normalizeAxis(clientY, viewportHeight),
      viewportWidth,
      viewportHeight,
    };
  };

  const isSelectionDragPointerWithinBounds = (
    clientX: number,
    clientY: number,
  ): boolean => {
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    if (
      pointer.clientX < 0 ||
      pointer.clientY < 0 ||
      pointer.clientX > pointer.viewportWidth ||
      pointer.clientY > pointer.viewportHeight
    ) {
      return false;
    }
    const container = readerViewportRef.current;
    if (!container) return true;
    const containerRect = container.getBoundingClientRect();
    return (
      pointer.clientX >= containerRect.left - 2 &&
      pointer.clientX <= containerRect.right + 2 &&
      pointer.clientY >= containerRect.top - 2 &&
      pointer.clientY <= containerRect.bottom + 2
    );
  };

  const getSelectionEdgeTurnTarget = (
    drag: SelectionDragState,
    clientX: number,
    clientY: number,
  ): SelectionEdgeTurnTarget | null => {
    if (readingModeRef.current !== "paginated") return null;
    if (drag.edgePaused) return null;
    if (!isSelectionDragPointerWithinBounds(clientX, clientY)) return null;
    const container = readerViewportRef.current;
    if (!container) return null;
    const iframeEl =
      drag.entry.iframeEl ??
      resolveSelectionIframe(drag.entry.contents, drag.entry.doc);
    if (!iframeEl) return null;
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframeEl.getBoundingClientRect();
    const top = Math.max(containerRect.top, iframeRect.top);
    const bottom = Math.min(containerRect.bottom, iframeRect.bottom);
    if (bottom <= top) return null;
    if (pointer.clientY < top - 12 || pointer.clientY > bottom + 12) {
      return null;
    }
    const left = containerRect.left;
    const right = containerRect.right;
    if (right <= left) return null;
    const edgeX = Math.max(left, Math.min(right, pointer.clientX));
    if (edgeX >= right - PAGED_EDGE_ZONE_PX) {
      return { direction: "next", edgeOffset: 0 };
    }
    if (edgeX <= left + PAGED_EDGE_ZONE_PX) {
      return { direction: "prev", edgeOffset: 0 };
    }
    return null;
  };

  const canTurnSelectionEdgeDirection = (direction: "prev" | "next") => {
    try {
      return canTurnPaginatedPageWithinChapterRef.current(direction);
    } catch {
      return false;
    }
  };

  const armSelectionEdgeTurn = (
    drag: SelectionDragState,
    target: SelectionEdgeTurnTarget,
    delayMs: number,
  ) => {
    clearSelectionEdgeTimer(drag);
    drag.edgeDir = target.direction;
    drag.edgeBlockedDir = null;
    edgeTurnIndicatorTokenRef.current += 1;
    setSelectionEdgeTurnIndicator({
      direction: target.direction,
      durationMs: delayMs,
      edgeOffset: target.edgeOffset,
      token: edgeTurnIndicatorTokenRef.current,
    });
    drag.edgeTimer = setTimeout(() => {
      drag.edgeTimer = null;
      void performSelectionEdgeTurn(drag);
    }, delayMs);
  };

  const updateSelectionEdgeAutoTurn = (
    drag: SelectionDragState,
    clientX: number,
    clientY: number,
  ) => {
    if (drag.cancelled || !drag.hasMoved) return;
    const withinBounds = isSelectionDragPointerWithinBounds(clientX, clientY);
    drag.edgePaused = !withinBounds;
    const target = withinBounds
      ? getSelectionEdgeTurnTarget(drag, clientX, clientY)
      : null;
    if (drag.edgeTurnInFlight) {
      if (!target || target.direction !== drag.edgeTurnDir) {
        drag.edgeHoldBroken = true;
      }
      return;
    }
    if (!target) {
      clearSelectionEdgeHold(drag);
      return;
    }
    if (drag.edgeBlockedDir === target.direction) {
      clearSelectionEdgeTimer(drag);
      drag.edgeDir = null;
      setSelectionEdgeTurnIndicator(null);
      return;
    }
    if (drag.edgeDir === target.direction && drag.edgeTimer) return;
    clearSelectionEdgeTimer(drag);
    drag.edgeDir = null;
    if (!canTurnSelectionEdgeDirection(target.direction)) {
      clearSelectionEdgeHold(drag, target.direction);
      return;
    }
    armSelectionEdgeTurn(drag, target, PAGED_EDGE_FIRST_TURN_MS);
  };

  const performSelectionEdgeTurn = async (
    drag: SelectionDragState,
  ) => {
    if (
      selectionDragRef.current !== drag ||
      drag.cancelled ||
      !drag.hasMoved ||
      drag.edgeTurnInFlight
    ) {
      return;
    }
    const direction = drag.edgeDir;
    if (!direction) return;
    const armedTarget = getSelectionEdgeTurnTarget(
      drag,
      drag.lastClientX,
      drag.lastClientY,
    );
    if (!armedTarget || armedTarget.direction !== direction) {
      clearSelectionEdgeHold(drag);
      return;
    }
    if (!canTurnSelectionEdgeDirection(direction)) {
      clearSelectionEdgeHold(drag, direction);
      return;
    }
    drag.edgeTurnInFlight = true;
    drag.edgeTurnDir = direction;
    drag.edgeHoldBroken = false;
    clearSelectionEdgeTimer(drag);
    drag.edgeDir = null;
    setSelectionEdgeTurnIndicator(null);
    if (drag.kind === "mouse" && !drag.activated) {
      const nativeRange = drag.nativeRange;
      if (!nativeRange) {
        drag.edgeTurnInFlight = false;
        drag.edgeTurnDir = null;
        clearSelectionEdgeHold(drag, direction);
        return;
      }
      drag.fixedNode =
        direction === "next"
          ? nativeRange.startContainer
          : nativeRange.endContainer;
      drag.fixedOffset =
        direction === "next" ? nativeRange.startOffset : nativeRange.endOffset;
      drag.originalRange = nativeRange.cloneRange();
    }
    let result: SelectionPageTurnResult = "unavailable";
    try {
      result = await turnPaginatedPageWithinChapterRef.current(direction);
    } catch {
      result = "unavailable";
    }
    drag.edgeTurnInFlight = false;
    drag.edgeTurnDir = null;
    if (
      selectionDragRef.current !== drag ||
      drag.cancelled ||
      !drag.hasMoved
    ) {
      return;
    }
    if (drag.edgePaused) {
      drag.edgeHoldBroken = false;
      clearSelectionEdgeHold(drag);
      return;
    }
    if (result !== "turned") {
      drag.edgeHoldBroken = false;
      clearSelectionEdgeHold(drag, direction);
      return;
    }
    if (drag.kind === "mouse" && !drag.activated) {
      drag.activated = true;
      customSelectionRef.current = drag.entry;
      setSelectionHighlightColor(null);
      setCustomSelectionActive(true);
      setSelectionHandlesHidden(true);
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
      clearPointerSelectionDismissTimer();
      dismissedSelectionOnPointerRef.current = false;
      pendingHighlight.current = null;
      pendingSelectionRef.current = null;
      committedSelectionCfiRef.current = null;
      setDeleteMenu(null);
      setSelectionText("");
      setContextCardAnchor(null);
      drag.entry.doc.defaultView?.getSelection()?.removeAllRanges();
    }
    applySelectionDragPoint(drag, drag.lastClientX, drag.lastClientY);
    drag.edgeBlockedDir = null;
    const currentTarget = getSelectionEdgeTurnTarget(
      drag,
      drag.lastClientX,
      drag.lastClientY,
    );
    const continuing = Boolean(
      currentTarget &&
        currentTarget.direction === direction &&
        !drag.edgeHoldBroken,
    );
    drag.edgeHoldBroken = false;
    if (!currentTarget) {
      clearSelectionEdgeHold(drag);
      return;
    }
    if (!canTurnSelectionEdgeDirection(currentTarget.direction)) {
      clearSelectionEdgeHold(drag, currentTarget.direction);
      return;
    }
    armSelectionEdgeTurn(
      drag,
      currentTarget,
      continuing ? PAGED_EDGE_REPEAT_TURN_MS : PAGED_EDGE_FIRST_TURN_MS,
    );
  };

  const beginSelectionHandleDrag = (
    edge: SelectionHandleEdge,
    clientX: number,
    clientY: number,
    pointerType: string,
  ) => {
    const entry = customSelectionRef.current;
    if (!entry) return;
    const range = entry.range;
    const anchor = getSelectionEdgeAnchorPoint(entry, edge);
    const fixedNode =
      edge === "start" ? range.endContainer : range.startContainer;
    const fixedOffset =
      edge === "start" ? range.endOffset : range.startOffset;
    if (selectionDragRef.current) {
      selectionDragRef.current.cancelled = true;
      clearSelectionEdgeHold(selectionDragRef.current);
    } else {
      setSelectionEdgeTurnIndicator(null);
    }
    selectionDragRef.current = {
      kind: "handle",
      edge,
      entry,
      fixedNode,
      fixedOffset,
      originalRange: range.cloneRange(),
      pointerStartX: clientX,
      pointerStartY: clientY,
      offsetX: anchor ? clientX - anchor.x : 0,
      offsetY: anchor ? clientY - anchor.y : 0,
      moveThreshold: pointerType === "touch" ? 5 : 3,
      hasMoved: false,
      movingSide: null,
      lastClientX: clientX,
      lastClientY: clientY,
      edgeDir: null,
      edgeBlockedDir: null,
      edgeTimer: null,
      edgeTurnInFlight: false,
      edgeTurnDir: null,
      edgeHoldBroken: false,
      edgePaused: false,
      cancelled: false,
      activated: true,
      nativeRange: null,
      wordRange: null,
    };
    setSelectionHandlesHidden(false);
    clearPendingBarToggleTimer();
  };

  const moveSelectionHandleDrag = (
    edge: SelectionHandleEdge,
    clientX: number,
    clientY: number,
  ) => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "handle" || drag.edge !== edge) return;
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    const pointerX = pointer.clientX;
    const pointerY = pointer.clientY;
    drag.lastClientX = pointerX;
    drag.lastClientY = pointerY;
    if (!drag.hasMoved) {
      const distance = Math.hypot(
        pointerX - drag.pointerStartX,
        pointerY - drag.pointerStartY,
      );
      if (distance < drag.moveThreshold) return;
      drag.hasMoved = true;
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
      clearPointerSelectionDismissTimer();
      dismissedSelectionOnPointerRef.current = false;
      setDeleteMenu(null);
      setContextCardAnchor(null);
    }
    applySelectionDragPoint(drag, pointerX, pointerY);
    updateSelectionEdgeAutoTurn(drag, pointerX, pointerY);
  };

  const endSelectionHandleDrag = (
    edge: SelectionHandleEdge,
    clientX: number,
    clientY: number,
    cancelled: boolean,
  ) => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "handle" || drag.edge !== edge) return;
    drag.cancelled = true;
    clearSelectionEdgeHold(drag);
    drag.edgeTurnInFlight = false;
    drag.edgeTurnDir = null;
    drag.edgeHoldBroken = false;
    if (!drag.hasMoved) {
      selectionDragRef.current = null;
      return;
    }
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    drag.lastClientX = pointer.clientX;
    drag.lastClientY = pointer.clientY;
    if (cancelled) {
      drag.entry.range = drag.originalRange.cloneRange();
      customSelectionRef.current = drag.entry;
    } else {
      applySelectionDragPoint(drag, drag.lastClientX, drag.lastClientY);
    }
    const entry = customSelectionRef.current ?? drag.entry;
    let text = entry.range.toString().trim();
    let cfi = computeCfiForRange(entry.contents, entry.range);
    if (!text || !cfi) {
      entry.range = drag.originalRange.cloneRange();
      customSelectionRef.current = entry;
      text = entry.range.toString().trim();
      cfi = computeCfiForRange(entry.contents, entry.range);
    }
    selectionDragRef.current = null;
    if (!text || !cfi) {
      clearCustomSelection();
      return;
    }
    const iframeEl = resolveSelectionIframe(entry.contents, entry.doc);
    setSelectionGeometryState(measureSelectionGeometry(entry));
    committedSelectionCfiRef.current = cfi;
    pendingSelectionRef.current = null;
    pendingHighlight.current = { cfi, contents: entry.contents };
    lastSelectedAtRef.current = Date.now();
    lastSelectionChangeAtRef.current = Date.now();
    const rect =
      getVisibleRectForRange(
        entry.range,
        readerViewportRef.current,
        iframeEl,
      ) ||
      entry.range.getBoundingClientRect?.() ||
      entry.range.getClientRects?.()?.[0];
    const anchor = getCardAnchorFromRect(
      readerViewportRef.current,
      rect,
      iframeEl,
    );
    setContextCardAnchor(anchor);

    const activeEdit = activeHighlightEditRef.current;
    if (activeEdit && activeEdit.entry === entry) {
      activeEdit.dirty = cfi !== activeEdit.originalCfi;
      setIsHighlightModified(activeEdit.dirty);
      setSelectionText("");
      setDeleteMenu({
        cfi: activeEdit.originalCfi,
        hasNote: Boolean(activeEdit.originalHighlight.note?.trim()),
        color: normalizeHighlightColor(activeEdit.originalHighlight.color),
        showColors: false,
      });
      entry.doc.defaultView?.getSelection()?.removeAllRanges();
      return;
    }

    setIsHighlightModified(false);
    setSelectionHandlesHidden(false);
    setDeleteMenu(null);
    setSelectionText(text);
    entry.doc.defaultView?.getSelection()?.removeAllRanges();
  };

  const updateNativeMouseSelectionDrag = (
    doc: Document | null | undefined,
    contents: any,
    clientX: number,
    clientY: number,
  ) => {
    if (readingModeRef.current !== "paginated") return;
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    const pointerX = pointer.clientX;
    const pointerY = pointer.clientY;
    const existing = selectionDragRef.current;
    if (existing && existing.kind !== "mouse") return;
    if (existing?.activated) {
      // Once an edge turn promotes the drag to a custom selection, the native
      // range is cleared. Keep tracking pointer movement anyway so leaving the
      // edge still cancels the repeat turn while the button is held.
      existing.lastClientX = pointerX;
      existing.lastClientY = pointerY;
      applySelectionDragPoint(existing, pointerX, pointerY);
      updateSelectionEdgeAutoTurn(existing, pointerX, pointerY);
      return;
    }
    if (!doc) return;
    const sel = doc.defaultView?.getSelection();
    const nativeRange =
      sel && !sel.isCollapsed && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const text = nativeRange ? nativeRange.toString().trim() : "";
    if (!nativeRange || !text) {
      if (existing) {
        existing.cancelled = true;
        clearSelectionEdgeHold(existing);
        selectionDragRef.current = null;
      }
      return;
    }
    let drag = existing;
    if (!drag) {
      const targetContents = contents ?? getContentsForDoc(doc);
      const iframeEl = resolveSelectionIframe(targetContents, doc);
      if (!iframeEl) return;
      const entry: CustomSelectionEntry = {
        range: nativeRange.cloneRange(),
        doc,
        contents: targetContents,
        iframeEl,
      };
      drag = {
        kind: "mouse",
        edge: "end",
        entry,
        fixedNode: nativeRange.startContainer,
        fixedOffset: nativeRange.startOffset,
        originalRange: nativeRange.cloneRange(),
        pointerStartX: pointerX,
        pointerStartY: pointerY,
        offsetX: 0,
        offsetY: 0,
        moveThreshold: 0,
        hasMoved: true,
        movingSide: null,
        lastClientX: pointerX,
        lastClientY: pointerY,
        edgeDir: null,
        edgeBlockedDir: null,
        edgeTimer: null,
        edgeTurnInFlight: false,
        edgeTurnDir: null,
        edgeHoldBroken: false,
        edgePaused: false,
        cancelled: false,
        activated: false,
        nativeRange: nativeRange.cloneRange(),
        wordRange: null,
      };
      selectionDragRef.current = drag;
    } else {
      drag.nativeRange = nativeRange.cloneRange();
      drag.lastClientX = pointerX;
      drag.lastClientY = pointerY;
    }
    updateSelectionEdgeAutoTurn(drag, pointerX, pointerY);
  };

  const finishMouseSelectionDrag = (
    clientX?: number,
    clientY?: number,
    cancelled = false,
  ): "none" | "cancelled" | "finalized" => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "mouse") return "none";
    if (
      (typeof clientX === "number" && Number.isFinite(clientX)) ||
      (typeof clientY === "number" && Number.isFinite(clientY))
    ) {
      const nextX =
        typeof clientX === "number" && Number.isFinite(clientX)
          ? clientX
          : drag.lastClientX;
      const nextY =
        typeof clientY === "number" && Number.isFinite(clientY)
          ? clientY
          : drag.lastClientY;
      const pointer = normalizeSelectionDragPointer(nextX, nextY);
      if (typeof clientX === "number" && Number.isFinite(clientX)) {
        drag.lastClientX = pointer.clientX;
      }
      if (typeof clientY === "number" && Number.isFinite(clientY)) {
        drag.lastClientY = pointer.clientY;
      }
    }
    drag.cancelled = true;
    clearSelectionEdgeHold(drag);
    drag.edgeTurnInFlight = false;
    drag.edgeTurnDir = null;
    drag.edgeHoldBroken = false;
    if (!drag.activated) {
      selectionDragRef.current = null;
      return "cancelled";
    }
    if (!cancelled) {
      applySelectionDragPoint(drag, drag.lastClientX, drag.lastClientY);
    }
    selectionDragRef.current = null;
    if (cancelled) {
      clearCustomSelection();
      pendingHighlight.current = null;
      setSelectionText("");
      setContextCardAnchor(null);
      setDeleteMenu(null);
      return "finalized";
    }
    const entry = customSelectionRef.current ?? drag.entry;
    let text = entry.range.toString().trim();
    let cfi = computeCfiForRange(entry.contents, entry.range);
    if (!text || !cfi) {
      entry.range = drag.originalRange.cloneRange();
      customSelectionRef.current = entry;
      text = entry.range.toString().trim();
      cfi = computeCfiForRange(entry.contents, entry.range);
    }
    setSelectionHandlesHidden(false);
    if (!text || !cfi) {
      clearCustomSelection();
      return "finalized";
    }
    const iframeEl = resolveSelectionIframe(entry.contents, entry.doc);
    setSelectionGeometryState(measureSelectionGeometry(entry));
    committedSelectionCfiRef.current = cfi;
    pendingSelectionRef.current = null;
    pendingHighlight.current = { cfi, contents: entry.contents };
    lastSelectedAtRef.current = Date.now();
    lastSelectionChangeAtRef.current = Date.now();
    clearPendingBarToggleTimer();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    const rect =
      getVisibleRectForRange(
        entry.range,
        readerViewportRef.current,
        iframeEl,
      ) ||
      entry.range.getBoundingClientRect?.() ||
      entry.range.getClientRects?.()?.[0];
    setContextCardAnchor(
      getCardAnchorFromRect(readerViewportRef.current, rect, iframeEl),
    );
    setIsHighlightModified(false);
    setDeleteMenu(null);
    setSelectionText(text);
    entry.doc.defaultView?.getSelection()?.removeAllRanges();
    // Suppress the synthetic click that can follow the mouseup of a drag.
    highlightClickClaimedRef.current = true;
    setTimeout(() => {
      highlightClickClaimedRef.current = false;
    }, 120);
    return "finalized";
  };

  const startTouchSelectionDragFromRange = (
    doc: Document | null | undefined,
    contents: any,
    range: Range,
  ): boolean => {
    if (!doc || !contents) return false;
    const baseRange = range.cloneRange();
    const text = baseRange.toString().trim();
    if (!text) return false;
    const iframeEl = resolveSelectionIframe(contents, doc);
    if (!iframeEl) return false;
    abandonHighlightPreview();
    clearCustomSelection();
    activeHighlightEditRef.current = null;
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    pendingHighlight.current = null;
    setDeleteMenu(null);
    setSelectionText("");
    setContextCardAnchor(null);
    const entry: CustomSelectionEntry = {
      range: baseRange.cloneRange(),
      doc,
      contents,
      iframeEl,
    };
    const startPoint = lastTapViewportRef.current;
    const drag: SelectionDragState = {
      kind: "touch",
      edge: "end",
      entry,
      fixedNode: baseRange.startContainer,
      fixedOffset: baseRange.startOffset,
      originalRange: baseRange.cloneRange(),
      pointerStartX: startPoint?.x ?? 0,
      pointerStartY: startPoint?.y ?? 0,
      offsetX: 0,
      offsetY: 0,
      moveThreshold: 0,
      hasMoved: false,
      movingSide: null,
      lastClientX: startPoint?.x ?? 0,
      lastClientY: startPoint?.y ?? 0,
      edgeDir: null,
      edgeBlockedDir: null,
      edgeTimer: null,
      edgeTurnInFlight: false,
      edgeTurnDir: null,
      edgeHoldBroken: false,
      edgePaused: false,
      cancelled: false,
      activated: true,
      nativeRange: null,
      wordRange: baseRange.cloneRange(),
    };
    selectionDragRef.current = drag;
    customSelectionRef.current = entry;
    setSelectionHighlightColor(null);
    setCustomSelectionActive(true);
    setSelectionGeometryState(measureSelectionGeometry(entry));
    setSelectionHandlesHidden(true);
    setIsHighlightModified(false);
    return true;
  };

  const moveTouchSelectionDrag = (clientX: number, clientY: number) => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "touch" || drag.cancelled) return;
    const pointer = normalizeSelectionDragPointer(clientX, clientY);
    drag.hasMoved = true;
    drag.lastClientX = pointer.clientX;
    drag.lastClientY = pointer.clientY;
    applySelectionDragPoint(drag, pointer.clientX, pointer.clientY);
    updateSelectionEdgeAutoTurn(drag, pointer.clientX, pointer.clientY);
  };

  const endTouchSelectionDrag = (): boolean => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "touch") return false;
    drag.cancelled = true;
    clearSelectionEdgeHold(drag);
    drag.edgeTurnInFlight = false;
    drag.edgeTurnDir = null;
    drag.edgeHoldBroken = false;
    selectionDragRef.current = null;
    const entry = customSelectionRef.current ?? drag.entry;
    let text = entry.range.toString().trim();
    let cfi = computeCfiForRange(entry.contents, entry.range);
    if (!text || !cfi) {
      entry.range = drag.originalRange.cloneRange();
      customSelectionRef.current = entry;
      text = entry.range.toString().trim();
      cfi = computeCfiForRange(entry.contents, entry.range);
    }
    setSelectionHandlesHidden(false);
    if (!text || !cfi) {
      clearCustomSelection();
      pendingHighlight.current = null;
      setSelectionText("");
      setContextCardAnchor(null);
      return false;
    }
    openContextMenuForSelection(cfi, entry.contents, entry.range, text);
    return true;
  };

  const cancelTouchSelectionDrag = () => {
    const drag = selectionDragRef.current;
    if (!drag || drag.kind !== "touch") return;
    drag.cancelled = true;
    clearSelectionEdgeHold(drag);
    drag.edgeTurnInFlight = false;
    drag.edgeTurnDir = null;
    drag.edgeHoldBroken = false;
    selectionDragRef.current = null;
    customSelectionRef.current = null;
    setSelectionGeometryState(null);
    setSelectionHighlightColor(null);
    setCustomSelectionActive(false);
    setSelectionHandlesHidden(false);
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
  };

  const isTouchSelectionDragActive = (): boolean => {
    const drag = selectionDragRef.current;
    return Boolean(drag && drag.kind === "touch" && !drag.cancelled);
  };

  const isCustomSelectionDragActive = (): boolean => {
    const drag = selectionDragRef.current;
    return Boolean(
      drag &&
        !drag.cancelled &&
        (drag.kind === "touch" || (drag.kind === "mouse" && drag.activated)),
    );
  };

  const refreshCustomSelectionGeometry = () => {
    const entry = customSelectionRef.current;
    if (!entry) {
      setSelectionGeometryState(null);
      return;
    }
    if (
      !entry.doc.contains(entry.range.startContainer) ||
      !entry.doc.contains(entry.range.endContainer)
    ) {
      clearCustomSelection();
      pendingHighlight.current = null;
      setSelectionText("");
      setContextCardAnchor(null);
      return;
    }
    const nextGeometry = measureSelectionGeometry(entry);
    if (!nextGeometry && selectionDragRef.current?.entry === entry) {
      // Keep the overlay mounted while a page turn temporarily moves the
      // dragged range offscreen; unmounting would drop pointer capture.
      return;
    }
    setSelectionGeometryState(nextGeometry);
  };

  const scheduleSelectionCommit = (
    doc: Document | null | undefined,
    contents: any,
  ) => {
    clearSelectionCommitTimer();
    if (!doc || !contents) return;

    const settleMs = isTouchSelectingRef.current ? 350 : 120;
    const elapsedSinceChange = Date.now() - lastSelectionChangeAtRef.current;
    const delay = Math.max(
      isTouchSelectingRef.current ? 150 : 50,
      settleMs - elapsedSinceChange,
    );

    selectionCommitTimerRef.current = setTimeout(() => {
      selectionCommitTimerRef.current = null;

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!doc.defaultView) {
        return;
      }

      const sel = doc.defaultView.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      const text = range.toString().trim();
      if (!text) {
        return;
      }

      const quietTime = Date.now() - lastSelectionChangeAtRef.current;
      const requiredQuiet = isTouchSelectingRef.current ? 350 : 120;
      if (quietTime < requiredQuiet) {
        scheduleSelectionCommit(doc, contents);
        return;
      }

      let cfiRange: string | null = null;
      try {
        const rawCfi = contents.cfiFromRange?.(range);
        if (rawCfi) {
          cfiRange = typeof rawCfi === "string" ? rawCfi : rawCfi.toString();
        }
      } catch {
        // Fallback to pendingSelectionRef below
      }

      if (!cfiRange) {
        cfiRange = pendingSelectionRef.current?.cfi || null;
      }
      if (!cfiRange) {
        return;
      }

      pendingSelectionRef.current = null;
      openContextMenuForSelection(cfiRange, contents, range, text);
    }, delay);
  };

  const attachHighlightAnnotation = (
    targetRendition: any,
    cfi: string,
    color?: HighlightColor,
  ) => {
    const resolvedColor = normalizeHighlightColor(color);
    const colorStyle = HIGHLIGHT_COLOR_CONFIG[resolvedColor];

    try {
      targetRendition.annotations.remove(cfi, "highlight");
    } catch {
      // Ignore if annotation wasn't attached yet
    }
    renderedHighlightColorsRef.current.set(cfi, resolvedColor);
    targetRendition.annotations.add(
      "highlight",
      cfi,
      {},
      (e: MouseEvent | TouchEvent) => {
        if (e.type !== "click") {
          return;
        }

        const activeDoc =
          lastTapDocRef.current ||
          viewerRef.current?.querySelector("iframe")?.contentDocument ||
          null;
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        const scrollNow = getScrollOffsets(viewerRef.current, activeDoc);
        const scrollChangedSinceTouch =
          touchJustEnded &&
          (Math.abs(scrollNow.top - g.startScrollTop) > 2 ||
            Math.abs(scrollNow.left - g.startScrollLeft) > 2);

        if (
          (touchJustEnded && (g.movedOrScrolled || scrollChangedSinceTouch)) ||
          g.pointerMoved ||
          Date.now() - lastSelectedAtRef.current < 400
        ) {
          return;
        }

        const activeSelection =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (activeSelection) {
          return;
        }

        clearPendingBarToggleTimer();
        clearPointerSelectionDismissTimer();
        dismissedSelectionOnPointerRef.current = false;
        highlightClickClaimedRef.current = true;
        setTimeout(() => {
          highlightClickClaimedRef.current = false;
          if (!pendingHighlight.current) {
            activeDoc?.defaultView?.getSelection()?.removeAllRanges();
            (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
          }
        }, 0);

        const targetEl = e.target as Element | null;
        const iframeEl = targetEl?.ownerDocument?.defaultView?.frameElement;
        const rect = targetEl?.getBoundingClientRect?.();
        const childRects = Array.from(
          targetEl?.querySelectorAll?.("rect") ?? [],
        )
          .map((r) => r.getBoundingClientRect())
          .filter((r) => r.width > 0 || r.height > 0);

        const tap = lastTapViewportRef.current;
        const matchedRect =
          tap && childRects.length > 0
            ? childRects.find(
                (r) =>
                  tap.x >= r.left - 8 &&
                  tap.x <= r.right + 8 &&
                  tap.y >= r.top - 8 &&
                  tap.y <= r.bottom + 8,
              )
            : null;

        const effectiveRect =
          matchedRect ||
          (rect && (rect.width > 0 || rect.height > 0) ? rect : childRects[0]);

        const rectAnchor = effectiveRect
          ? getCardAnchorFromRect(
              readerViewportRef.current,
              effectiveRect,
              iframeEl,
            )
          : null;
        const tapAnchor = tap
          ? getCardAnchorFromPoint(
              readerViewportRef.current,
              tap.x,
              tap.y,
              null,
            )
          : null;

        const anchor =
          rectAnchor && tapAnchor && matchedRect
            ? { x: tapAnchor.x, top: rectAnchor.top, bottom: rectAnchor.bottom }
            : rectAnchor || tapAnchor;

        pendingHighlight.current?.contents?.window
          ?.getSelection()
          ?.removeAllRanges();
        clearCustomSelection();
        restoreHiddenExistingAnnotation();
        applyPreviewSelectionTint(null);
        activeHighlightEditRef.current = null;
        previewedExistingHighlightRef.current = null;
        pendingHighlight.current = null;
        activeDoc?.defaultView?.getSelection()?.removeAllRanges();
        (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
        setSelectionText("");

        const existingHighlight = highlightsByCfiRef.current.get(cfi) ?? {
          cfi,
          text: "",
          color: resolvedColor,
        };
        const annotationDoc = targetEl?.ownerDocument;
        const targetContents =
          (annotationDoc && annotationDoc !== document
            ? getContentsForDoc(annotationDoc)
            : null) ??
          getContentsForDoc(activeDoc) ??
          activeContentsRef.current;
        const targetDoc = targetContents?.document ?? activeDoc ?? null;
        const previewRange =
          targetDoc && targetContents
            ? resolveRangeInDoc(cfi, targetDoc, targetContents)
            : null;
        let previewAnchor: ContextCardAnchor | null = null;

        if (previewRange && targetDoc && targetContents) {
          const previewIframeEl = resolveSelectionIframe(
            targetContents,
            targetDoc,
          );
          activateCustomSelection(
            previewRange,
            targetDoc,
            targetContents,
            previewIframeEl,
            resolvedColor,
          );
          const previewEntry = customSelectionRef.current;
          previewedExistingHighlightRef.current = existingHighlight;
          setIsHighlightModified(false);
          hideExistingAnnotationForPreview(existingHighlight);
          pendingHighlight.current = { cfi, contents: targetContents };
          applyPreviewSelectionTint(resolvedColor, targetDoc);
          if (previewEntry) {
            activeHighlightEditRef.current = {
              originalCfi: cfi,
              originalRange: previewRange.cloneRange(),
              originalHighlight: existingHighlight,
              entry: previewEntry,
              dirty: false,
            };
          }
          const previewRect = getVisibleRectForRange(
            previewRange,
            readerViewportRef.current,
            previewIframeEl,
          );
          previewAnchor = getCardAnchorFromRect(
            readerViewportRef.current,
            previewRect,
            previewIframeEl,
          );
        }

        setDeleteMenu({
          cfi,
          hasNote: Boolean(existingHighlight.note?.trim()),
          color: normalizeHighlightColor(existingHighlight.color),
          showColors: false,
        });
        setContextCardAnchor(previewAnchor ?? anchor);
      },
      "epubjs-hl",
      {
        fill: colorStyle.fill,
        "fill-opacity": "1",
        opacity: "0.3",
        "mix-blend-mode": "normal",
      },
    );
  };

  const syncHighlightsOnRendition = async (targetRendition: any) => {
    if (!targetRendition) return;
    const loadGen = ++highlightsLoadGenRef.current;
    const savedHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    if (highlightsLoadGenRef.current !== loadGen) return;

    const nextMap = new Map<string, HighlightItem>();
    for (const hl of savedHighlights) {
      nextMap.set(hl.cfi, hl);
    }
    highlightsByCfiRef.current = nextMap;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(nextMap);
    const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

    for (const existingCfi of Array.from(
      renderedHighlightColorsRef.current.keys(),
    )) {
      if (!nextCfis.has(existingCfi)) {
        try {
          targetRendition.annotations.remove(existingCfi, "highlight");
        } catch {
          // Ignore if view isn't rendered
        }
        renderedHighlightColorsRef.current.delete(existingCfi);
      }
    }

    savedHighlights.forEach((hl) => {
      if (hiddenExistingForPreviewRef.current?.cfi === hl.cfi) return;
      const nextColor = normalizeHighlightColor(hl.color);
      if (renderedHighlightColorsRef.current.get(hl.cfi) !== nextColor) {
        try {
          attachHighlightAnnotation(targetRendition, hl.cfi, nextColor);
        } catch {
          // Will also be applied on next `rendered` event
        }
      }
    });

    setDeleteMenu((prev) => {
      if (!prev) return prev;
      if (!nextCfis.has(prev.cfi)) {
        setContextCardAnchor(null);
        return null;
      }
      const updatedHl = nextMap.get(prev.cfi);
      return {
        ...prev,
        hasNote: Boolean(updatedHl?.note?.trim()),
        color: normalizeHighlightColor(updatedHl?.color),
      };
    });

    const sortedData = sortHighlightsDescending(savedHighlights);
    setHighlightsList(sortedData);
  };

  const resolveHighlightMetadata = async (cfiRange: string) => {
    const activeBook = bookRef.current ?? book;
    const range = await activeBook.getRange(cfiRange);
    const text = range.toString();

    let percentage = 0;
    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      if (activeBook.locations && activeBook.locations.length() > 0) {
        const percentCfi = activeBook.locations.percentageFromCfi(cfiRange);
        if (percentCfi > 0) {
          percentage = Math.round(percentCfi * 100);
        }
      }
    } catch (err) {
      console.error("Error waiting for locations to generate:", err);
    }

    let chapter = "Unknown Chapter";
    try {
      const spineItem = activeBook.spine.get(cfiRange);
      if (spineItem) {
        const searchToc = (items: TocItem[], href: string): string | null => {
          for (const item of items) {
            if (item.href === href || item.href.split("#")[0] === href)
              return item.label;
            if (item.subitems && item.subitems.length > 0) {
              const found = searchToc(item.subitems, href);
              if (found) return found;
            }
          }
          return null;
        };

        const foundTitle = searchToc(toc, spineItem.href);
        if (foundTitle) chapter = foundTitle.trim();
      }
    } catch (error) {
      console.error("Error fetching chapter title for highlight:", error);
    }

    return { text, chapter, percentage };
  };

  const finalizeHighlight = async (
    cfiRange: string,
    color: HighlightColor = defaultHighlightColorRef.current,
  ) => {
    if (!renditionRef.current || !bookRef.current) return;

    const { text, chapter, percentage } =
      await resolveHighlightMetadata(cfiRange);

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    if (!existingHighlights.find((h) => h.cfi === cfiRange)) {
      const newHighlight: HighlightItem = {
        cfi: cfiRange,
        text: text,
        chapter,
        percentage,
        color,
        createdAt: Date.now(),
      };
      existingHighlights.push(newHighlight);
      await localforage.setItem(bookHighlightsKey, existingHighlights);
      await clearHighlightTombstone(bookId, cfiRange);
      highlightsByCfiRef.current.set(cfiRange, newHighlight);
    }
  };

  const updateExtendedHighlight = async (
    oldHighlight: HighlightItem,
    newCfi: string,
  ) => {
    if (!renditionRef.current || !bookRef.current) return;

    const pendingOldSave = pendingHighlightSaveRef.current.get(oldHighlight.cfi);
    if (pendingOldSave) {
      await pendingOldSave;
    }

    const { text, chapter, percentage } =
      await resolveHighlightMetadata(newCfi);

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const latestOld =
      existingHighlights.find((h) => h.cfi === oldHighlight.cfi) ??
      oldHighlight;

    const filtered = existingHighlights.filter(
      (h) => h.cfi !== oldHighlight.cfi && h.cfi !== newCfi,
    );
    const updatedHighlight: HighlightItem = {
      ...latestOld,
      cfi: newCfi,
      text,
      chapter,
      percentage,
      color: normalizeHighlightColor(latestOld.color),
      createdAt: Date.now(),
    };
    filtered.push(updatedHighlight);

    await localforage.setItem(bookHighlightsKey, filtered);
    if (oldHighlight.cfi !== newCfi) {
      await recordHighlightTombstone(bookId, oldHighlight.cfi);
    }
    await clearHighlightTombstone(bookId, newCfi);

    const map = new Map<string, HighlightItem>();
    for (const h of filtered) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);
    setHighlightsList(sortHighlightsDescending(filtered));
  };

  useEffect(() => {
    if (!rendition || !book) return;
    const handleSelected = (cfiRange: string, contents: any) => {
      lastSelectedAtRef.current = Date.now();
      if (committedSelectionCfiRef.current === cfiRange) {
        return;
      }
      const doc = contents?.document || lastTapDocRef.current;
      if (doc) {
        lastTapDocRef.current = doc;
      }
      if (contents) {
        activeContentsRef.current = contents;
      }
      pendingSelectionRef.current = { cfi: cfiRange, contents };

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!selectionCommitTimerRef.current) {
        scheduleSelectionCommit(doc, contents);
      }
    };

    rendition.on("selected", handleSelected);

    return () => {
      rendition.off("selected", handleSelected);
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
    };
  }, [rendition, book]);

  useEffect(() => {
    if (!rendition) return;

    const applySavedHighlights = async () => {
      if (!highlightsLoadedRef.current) {
        const loadGen = highlightsLoadGenRef.current;
        const savedHighlights: HighlightItem[] =
          (await localforage.getItem(bookHighlightsKey)) || [];
        if (highlightsLoadGenRef.current !== loadGen) return;
        if (!highlightsLoadedRef.current) {
          const nextMap = new Map<string, HighlightItem>();
          for (const hl of savedHighlights) {
            nextMap.set(hl.cfi, hl);
          }
          highlightsByCfiRef.current = nextMap;
          highlightsLoadedRef.current = true;
          syncNotedHighlightsFromMap(nextMap);
        }
      }

      const activeMap = highlightsByCfiRef.current;

      for (const existingCfi of Array.from(
        renderedHighlightColorsRef.current.keys(),
      )) {
        if (
          !activeMap.has(existingCfi) &&
          !pendingHighlightSaveRef.current.has(existingCfi)
        ) {
          try {
            rendition.annotations.remove(existingCfi, "highlight");
          } catch {
            // Ignore
          }
          renderedHighlightColorsRef.current.delete(existingCfi);
        }
      }

      activeMap.forEach((hl) => {
        if (hiddenExistingForPreviewRef.current?.cfi === hl.cfi) return;
        const nextColor = normalizeHighlightColor(hl.color);
        if (renderedHighlightColorsRef.current.get(hl.cfi) !== nextColor) {
          attachHighlightAnnotation(rendition, hl.cfi, nextColor);
        }
      });

      if (previewTintColorRef.current) {
        applyPreviewSelectionTint(previewTintColorRef.current);
      }
    };

    rendition.on("rendered", applySavedHighlights);

    return () => {
      rendition.off("rendered", applySavedHighlights);
    };
  }, [rendition, bookId]);

  useEffect(() => {
    if (showSidebar && sidebarTab === "highlights") {
      const load = async () => {
        if (pendingHighlightSaveRef.current.size > 0) {
          await Promise.all(pendingHighlightSaveRef.current.values());
        }

        if (highlightsLoadedRef.current) {
          setHighlightsList(
            sortHighlightsDescending(
              Array.from(highlightsByCfiRef.current.values()),
            ),
          );
          return;
        }

        const loadGen = highlightsLoadGenRef.current;
        const data =
          await localforage.getItem<HighlightItem[]>(bookHighlightsKey);
        if (highlightsLoadGenRef.current !== loadGen) return;

        if (data) {
          const nextMap = new Map<string, HighlightItem>();
          for (const hl of data) {
            nextMap.set(hl.cfi, hl);
          }
          highlightsByCfiRef.current = nextMap;
          highlightsLoadedRef.current = true;
          syncNotedHighlightsFromMap(nextMap);

          const sortedData = sortHighlightsDescending(data);
          setHighlightsList(sortedData);
        } else {
          highlightsByCfiRef.current = new Map();
          highlightsLoadedRef.current = true;
          syncNotedHighlightsFromMap(highlightsByCfiRef.current);
          setHighlightsList([]);
        }
      };
      void load();
    }
  }, [showSidebar, sidebarTab, bookHighlightsKey]);

  const handleRemoveHighlight = async (cfi: string) => {
    const activeRendition = renditionRef.current;
    if (!activeRendition) return;

    discardActiveHighlightPreview(false);
    activeRendition.annotations.remove(cfi, "highlight");
    renderedHighlightColorsRef.current.delete(cfi);
    highlightsByCfiRef.current.delete(cfi);
    syncNotedHighlightsFromMap(highlightsByCfiRef.current);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const updatedHighlights = existingHighlights.filter((h) => h.cfi !== cfi);
    await localforage.setItem(bookHighlightsKey, updatedHighlights);
    await recordHighlightTombstone(bookId, cfi);
  };

  const handleChangeHighlightColor = async (
    cfi: string,
    color: HighlightColor,
  ) => {
    const activeRendition = renditionRef.current;
    if (!activeRendition) return;

    discardActiveHighlightPreview(false);
    attachHighlightAnnotation(activeRendition, cfi, color);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const now = Date.now();
    const updatedHighlights = existingHighlights.map((item) =>
      item.cfi === cfi
        ? {
            ...item,
            color,
            colorUpdatedAt: now,
          }
        : item,
    );

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);
    setHighlightsList(sortHighlightsDescending(updatedHighlights));
  };

  const closeNoteModal = () => {
    onCloseNoteOverlay(() => setNoteModal(null));
  };
  const closeNoteModalRef = useRef(closeNoteModal);
  closeNoteModalRef.current = closeNoteModal;

  const handleOpenNoteModal = async (cfi: string) => {
    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    let existing = highlightsByCfiRef.current.get(cfi);
    if (!existing) {
      const saved =
        (await localforage.getItem<HighlightItem[]>(bookHighlightsKey)) || [];
      const map = new Map<string, HighlightItem>();
      for (const h of saved) {
        map.set(h.cfi, h);
      }
      highlightsByCfiRef.current = map;
      highlightsLoadedRef.current = true;
      syncNotedHighlightsFromMap(map);
      existing = map.get(cfi);
    }

    closeContextUI();
    clearPendingBarToggleTimer();
    onPrepareNoteOverlay();

    const initialNote = existing?.note ?? "";
    setNoteModal({
      cfi,
      highlightText: existing?.text ?? "",
      initialNote,
    });
  };

  const handleSaveHighlightNote = async (cfi: string, rawNote: string) => {
    const trimmed = rawNote.trim();
    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    const updatedHighlights = existingHighlights.map((item) => {
      if (item.cfi !== cfi) return item;
      const nextItem: HighlightItem = {
        ...item,
        noteUpdatedAt: Date.now(),
      };
      if (trimmed) {
        nextItem.note = trimmed;
      } else {
        delete nextItem.note;
      }
      return nextItem;
    });

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);

    const sortedData = sortHighlightsDescending(updatedHighlights);
    setHighlightsList(sortedData);
    closeNoteModal();
  };

  const closeContextUI = () => {
    clearCustomSelection();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    restoreHiddenExistingAnnotation();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };
  const closeContextUIRef = useRef(closeContextUI);
  closeContextUIRef.current = closeContextUI;

  const handleFinalizePendingHighlight = () => {
    const activeRendition = renditionRef.current;
    if (!pendingHighlight.current || !activeRendition || !bookRef.current)
      return;
    const { cfi, contents } = pendingHighlight.current;

    clearCustomSelection();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");

    applyPreviewSelectionTint(null);

    const hiddenOld = hiddenExistingForPreviewRef.current;
    hiddenExistingForPreviewRef.current = null;
    const oldHighlight = previewedExistingHighlightRef.current || hiddenOld;
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);

    if (oldHighlight) {
      const existingColor = normalizeHighlightColor(oldHighlight.color);
      if (oldHighlight.cfi !== cfi) {
        try {
          activeRendition.annotations.remove(oldHighlight.cfi, "highlight");
        } catch {
          // Ignore
        }
        renderedHighlightColorsRef.current.delete(oldHighlight.cfi);
        highlightsByCfiRef.current.delete(oldHighlight.cfi);
        syncNotedHighlightsFromMap(highlightsByCfiRef.current);

        attachHighlightAnnotation(activeRendition, cfi, existingColor);

        const savePromise = updateExtendedHighlight(oldHighlight, cfi).finally(
          () => {
            if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
              pendingHighlightSaveRef.current.delete(cfi);
            }
          },
        );
        pendingHighlightSaveRef.current.set(cfi, savePromise);
      } else {
        attachHighlightAnnotation(activeRendition, cfi, existingColor);
      }

      // Saving changes to an existing highlight dismisses the card and handles.
      setDeleteMenu(null);
      setContextCardAnchor(null);
      return;
    }

    const defaultColor = defaultHighlightColorRef.current;
    attachHighlightAnnotation(activeRendition, cfi, defaultColor);

    const savePromise = finalizeHighlight(cfi, defaultColor).finally(() => {
      if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
        pendingHighlightSaveRef.current.delete(cfi);
      }
    });
    pendingHighlightSaveRef.current.set(cfi, savePromise);

    // Immediately show highlight color options after creating the highlight
    setDeleteMenu({
      cfi,
      hasNote: false,
      color: defaultColor,
      showColors: true,
    });
  };

  const clearSelectionAndMenusForSync = () => {
    clearCustomSelection();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    hiddenExistingForPreviewRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };

  const resetHighlightsForNewBook = (isCancelled: () => boolean) => {
    clearCustomSelection();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    hiddenExistingForPreviewRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
    renderedHighlightColorsRef.current = new Map();
    highlightsByCfiRef.current = new Map();
    highlightsLoadedRef.current = false;
    const loadGen = ++highlightsLoadGenRef.current;
    setNotedHighlights([]);
    pendingHighlightSaveRef.current = new Map();
    highlightGestureRef.current = createInitialHighlightGestureState();
    highlightClickClaimedRef.current = false;
    lastTapDocRef.current = null;
    lastSelectedAtRef.current = 0;
    isMouseDownRef.current = false;
    isTouchSelectingRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    lastSelectionChangeAtRef.current = 0;
    dismissedSelectionOnPointerRef.current = false;
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();

    localforage
      .getItem<HighlightItem[]>(bookHighlightsKey)
      .then((saved) => {
        if (
          isCancelled() ||
          highlightsLoadGenRef.current !== loadGen ||
          highlightsLoadedRef.current
        ) {
          return;
        }
        const map = new Map<string, HighlightItem>();
        if (Array.isArray(saved)) {
          for (const h of saved) {
            map.set(h.cfi, h);
          }
        }
        highlightsByCfiRef.current = map;
        highlightsLoadedRef.current = true;
        syncNotedHighlightsFromMap(map);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!customSelectionActive) return;
    let rafId = 0;
    const scheduleRefresh = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        refreshCustomSelectionGeometry();
      });
    };
    const entry = customSelectionRef.current;
    const container = readerViewportRef.current;
    const viewer = viewerRef.current;
    const iframeEl =
      entry?.iframeEl ??
      resolveSelectionIframe(entry?.contents, entry?.doc) ??
      viewer?.querySelector("iframe");
    const doc = entry?.doc;
    const docWin = doc?.defaultView;
    const epubContainer = viewer?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleRefresh)
        : null;
    if (container) resizeObserver?.observe(container);
    if (iframeEl) resizeObserver?.observe(iframeEl);

    window.addEventListener("resize", scheduleRefresh);
    window.addEventListener("scroll", scheduleRefresh, true);
    document.addEventListener("scroll", scheduleRefresh, true);
    viewer?.addEventListener("scroll", scheduleRefresh, true);
    container?.addEventListener("scroll", scheduleRefresh, true);
    epubContainer?.addEventListener("scroll", scheduleRefresh, true);
    doc?.addEventListener("scroll", scheduleRefresh, true);
    docWin?.addEventListener("scroll", scheduleRefresh, true);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleRefresh);
      window.removeEventListener("scroll", scheduleRefresh, true);
      document.removeEventListener("scroll", scheduleRefresh, true);
      viewer?.removeEventListener("scroll", scheduleRefresh, true);
      container?.removeEventListener("scroll", scheduleRefresh, true);
      epubContainer?.removeEventListener("scroll", scheduleRefresh, true);
      doc?.removeEventListener("scroll", scheduleRefresh, true);
      docWin?.removeEventListener("scroll", scheduleRefresh, true);
    };
  }, [customSelectionActive]);

  return {
    selectionText,
    setSelectionText,
    selectionGeometry,
    selectionHighlightColor,
    selectionEdgeTurnIndicator,
    selectionHandlesHidden,
    isHighlightModified,
    clearCustomSelection,
    hasCustomSelection: () => Boolean(customSelectionRef.current),
    promoteTouchSelection,
    startTouchSelectionDragFromRange,
    moveTouchSelectionDrag,
    endTouchSelectionDrag,
    cancelTouchSelectionDrag,
    updateNativeMouseSelectionDrag,
    finishMouseSelectionDrag,
    isTouchSelectionDragActive,
    isCustomSelectionDragActive,
    abandonHighlightPreview,
    beginSelectionHandleDrag,
    moveSelectionHandleDrag,
    endSelectionHandleDrag,
    pauseSelectionEdgeAutoTurn,
    highlightsList,
    notedHighlights,
    highlightsSearch,
    setHighlightsSearch,
    deleteMenu,
    setDeleteMenu,
    deleteMenuRef,
    noteModal,
    noteModalRef,
    contextCardAnchor,
    setContextCardAnchor,
    pendingHighlight,
    lastTapViewportRef,
    highlightGestureRef,
    highlightClickClaimedRef,
    lastTapDocRef,
    lastSelectedAtRef,
    isMouseDownRef,
    isTouchSelectingRef,
    pendingSelectionRef,
    committedSelectionCfiRef,
    lastSelectionChangeAtRef,
    dismissedSelectionOnPointerRef,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    clearPointerSelectionDismissTimer,
    scheduleSelectionEmptyCleanup,
    schedulePointerSelectionDismissReset,
    scheduleSelectionCommit,
    syncHighlightsOnRendition,
    handleRemoveHighlight,
    handleChangeHighlightColor,
    handleOpenNoteModal,
    handleSaveHighlightNote,
    closeNoteModal,
    closeNoteModalRef,
    closeContextUI,
    closeContextUIRef,
    handleFinalizePendingHighlight,
    clearSelectionAndMenusForSync,
    resetHighlightsForNewBook,
  };
}