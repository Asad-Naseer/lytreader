import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import {
  clearHighlightTombstone,
  recordHighlightTombstone,
  type HighlightColor,
} from "../../utils/sync";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
} from "../../utils/highlightColors";
import {
  sortHighlightsDescending,
  type ContextCardAnchor,
  type DeleteMenuState,
  type HighlightItem,
  type NoteModalState,
  type ReadingMode,
  type SelectionEdgeTurnIndicator,
  type SelectionHandleEdge,
  type SelectionOverlayGeometry,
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
import { findCaretPointAt } from "./selectionDomUtils";
import {
  measureSelectionGeometry as measureSelectionGeometryImpl,
  getRangeBoundaryClientRect as getRangeBoundaryClientRectImpl,
} from "./selectionGeometry";
import { resolveRangeInDoc } from "./highlightNoteUtils";
import { createHighlightPersistence } from "./highlightPersistence";
import { createSelectionCoreController } from "./selectionCoreController";
import { createSelectionDragMath } from "./selectionDragMath";
import { createSelectionDragController } from "./selectionDragController";
import { createHighlightActionController } from "./highlightActionController";
import type {
  ActiveHighlightEdit,
  CustomSelectionEntry,
  SelectionDragState,
} from "./selectionTypes";
import { setDocumentSelectionTint } from "./readerTheme";

const PAGED_EDGE_ZONE_PX = 32;
const PAGED_EDGE_FIRST_TURN_MS = 3000;
const PAGED_EDGE_REPEAT_TURN_MS = 1500;
const POINTER_EDGE_SLOP_PX = 3;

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
  noteModalRef: { current: NoteModalState | null };
  onPrepareNoteOverlay: () => void;
  onCloseNoteOverlay: (closeFn: () => void) => void;
}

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
  noteModalRef,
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
  ) =>
    getRangeBoundaryClientRectImpl(entry, edge, resolveSelectionIframe);

  const measureSelectionGeometry = (entry: CustomSelectionEntry) =>
    measureSelectionGeometryImpl(entry, {
      readerViewportRef,
      selectionDragRef,
      selectionGeometryRef,
      resolveSelectionIframe,
    });

  const {
    clearCustomSelection,
    activateCustomSelection,
    restoreHiddenExistingAnnotation,
    hideExistingAnnotationForPreview,
    abandonHighlightPreview,
    discardActiveHighlightPreview,
    scheduleSelectionEmptyCleanup,
    schedulePointerSelectionDismissReset,
    openContextMenuForSelection,
    promoteTouchSelection,
  } = createSelectionCoreController({
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    getAttachHighlightAnnotation: () => attachHighlightAnnotation,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearSelectionCommitTimer,
    clearSelectionEdgeHold,
    clearSelectionEmptyTimer,
    committedSelectionCfiRef,
    computeCfiForRange,
    customSelectionRef,
    dismissedSelectionOnPointerRef,
    getCardAnchorFromRect,
    getVisibleRectForRange,
    hiddenExistingForPreviewRef,
    lastSelectedAtRef,
    lastSelectionChangeAtRef,
    lastTapDocRef,
    measureSelectionGeometry,
    normalizeHighlightColor,
    pendingHighlight,
    pendingSelectionRef,
    pointerSelectionDismissTimerRef,
    previewedExistingHighlightRef,
    readerViewportRef,
    renderedHighlightColorsRef,
    renditionRef,
    resolveSelectionIframe,
    selectionDragRef,
    selectionEmptyTimerRef,
    setContextCardAnchor,
    setCustomSelectionActive,
    setDeleteMenu,
    setIsHighlightModified,
    setSelectionEdgeTurnIndicator,
    setSelectionGeometryState,
    setSelectionHandlesHidden,
    setSelectionHighlightColor,
    setSelectionText,
  });
  const {
    getSelectionEdgeAnchorPoint,
    applySelectionDragPoint,
    normalizeSelectionDragPointer,
    updateSelectionEdgeAutoTurn,
  } = createSelectionDragMath({
    PAGED_EDGE_FIRST_TURN_MS,
    PAGED_EDGE_REPEAT_TURN_MS,
    PAGED_EDGE_ZONE_PX,
    POINTER_EDGE_SLOP_PX,
    canTurnPaginatedPageWithinChapterRef,
    clearPointerSelectionDismissTimer,
    clearSelectionCommitTimer,
    clearSelectionEdgeHold,
    clearSelectionEdgeTimer,
    clearSelectionEmptyTimer,
    committedSelectionCfiRef,
    customSelectionRef,
    dismissedSelectionOnPointerRef,
    edgeTurnIndicatorTokenRef,
    findCaretPointAt,
    getRangeBoundaryClientRect,
    measureSelectionGeometry,
    pendingHighlight,
    pendingSelectionRef,
    readerViewportRef,
    readingModeRef,
    resolveSelectionIframe,
    selectionDragRef,
    setContextCardAnchor,
    setCustomSelectionActive,
    setDeleteMenu,
    setSelectionEdgeTurnIndicator,
    setSelectionGeometryState,
    setSelectionHandlesHidden,
    setSelectionHighlightColor,
    setSelectionText,
    turnPaginatedPageWithinChapterRef,
  });
  const {
    beginSelectionHandleDrag,
    moveSelectionHandleDrag,
    endSelectionHandleDrag,
    updateNativeMouseSelectionDrag,
    finishMouseSelectionDrag,
    startTouchSelectionDragFromRange,
    moveTouchSelectionDrag,
    endTouchSelectionDrag,
    cancelTouchSelectionDrag,
    isTouchSelectionDragActive,
    isCustomSelectionDragActive,
    refreshCustomSelectionGeometry,
    scheduleSelectionCommit,
  } = createSelectionDragController({
    abandonHighlightPreview,
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    applySelectionDragPoint,
    clearCustomSelection,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearSelectionCommitTimer,
    clearSelectionEdgeHold,
    clearSelectionEmptyTimer,
    committedSelectionCfiRef,
    computeCfiForRange,
    customSelectionRef,
    dismissedSelectionOnPointerRef,
    getCardAnchorFromRect,
    getContentsForDoc,
    getSelectionEdgeAnchorPoint,
    getVisibleRectForRange,
    highlightClickClaimedRef,
    highlightGestureRef,
    isMouseDownRef,
    isTouchSelectingRef,
    lastSelectedAtRef,
    lastSelectionChangeAtRef,
    lastTapViewportRef,
    measureSelectionGeometry,
    normalizeHighlightColor,
    normalizeSelectionDragPointer,
    openContextMenuForSelection,
    pendingHighlight,
    pendingSelectionRef,
    previewedExistingHighlightRef,
    readerViewportRef,
    readingModeRef,
    resolveSelectionIframe,
    selectionCommitTimerRef,
    selectionDragRef,
    setContextCardAnchor,
    setCustomSelectionActive,
    setDeleteMenu,
    setIsHighlightModified,
    setSelectionEdgeTurnIndicator,
    setSelectionGeometryState,
    setSelectionHandlesHidden,
    setSelectionHighlightColor,
    setSelectionText,
    updateSelectionEdgeAutoTurn,
  });
  const {
    attachHighlightAnnotation,
    syncHighlightsOnRendition,
    finalizeHighlight,
    updateExtendedHighlight,
  } = createHighlightPersistence({
    HIGHLIGHT_COLOR_CONFIG,
    activateCustomSelection,
    activeContentsRef,
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    book,
    bookHighlightsKey,
    bookId,
    bookRef,
    clearCustomSelection,
    clearHighlightTombstone,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    customSelectionRef,
    defaultHighlightColorRef,
    dismissedSelectionOnPointerRef,
    getCardAnchorFromPoint,
    getCardAnchorFromRect,
    getContentsForDoc,
    getScrollOffsets,
    getVisibleRectForRange,
    hiddenExistingForPreviewRef,
    hideExistingAnnotationForPreview,
    highlightClickClaimedRef,
    highlightGestureRef,
    highlightsByCfiRef,
    highlightsLoadGenRef,
    highlightsLoadedRef,
    lastSelectedAtRef,
    lastTapDocRef,
    lastTapViewportRef,
    localforage,
    locationsPromiseRef,
    normalizeHighlightColor,
    pendingHighlight,
    pendingHighlightSaveRef,
    previewedExistingHighlightRef,
    readerViewportRef,
    recordHighlightTombstone,
    renderedHighlightColorsRef,
    renditionRef,
    resolveRangeInDoc,
    resolveSelectionIframe,
    restoreHiddenExistingAnnotation,
    setContextCardAnchor,
    setDeleteMenu,
    setHighlightsList,
    setIsHighlightModified,
    setSelectionText,
    sortHighlightsDescending,
    syncNotedHighlightsFromMap,
    toc,
    viewerRef,
  });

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

  const closeNoteModalRef = useRef<() => void>(() => {});
  const closeContextUIRef = useRef<() => void>(() => {});

  const {
    handleRemoveHighlight,
    handleChangeHighlightColor,
    closeNoteModal,
    handleOpenNoteModal,
    handleSaveHighlightNote,
    closeContextUI,
    handleFinalizePendingHighlight,
    clearSelectionAndMenusForSync,
    resetHighlightsForNewBook,
  } = createHighlightActionController({
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    attachHighlightAnnotation,
    bookHighlightsKey,
    bookId,
    bookRef,
    clearCustomSelection,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    closeContextUIRef,
    closeNoteModalRef,
    committedSelectionCfiRef,
    createInitialHighlightGestureState,
    defaultHighlightColorRef,
    discardActiveHighlightPreview,
    dismissedSelectionOnPointerRef,
    finalizeHighlight,
    hiddenExistingForPreviewRef,
    highlightClickClaimedRef,
    highlightGestureRef,
    highlightsByCfiRef,
    highlightsLoadGenRef,
    highlightsLoadedRef,
    isMouseDownRef,
    isTouchSelectingRef,
    lastSelectedAtRef,
    lastSelectionChangeAtRef,
    lastTapDocRef,
    normalizeHighlightColor,
    onCloseNoteOverlay,
    onPrepareNoteOverlay,
    pendingHighlight,
    pendingHighlightSaveRef,
    pendingSelectionRef,
    previewedExistingHighlightRef,
    recordHighlightTombstone,
    renderedHighlightColorsRef,
    renditionRef,
    restoreHiddenExistingAnnotation,
    setContextCardAnchor,
    setDeleteMenu,
    setHighlightsList,
    setIsHighlightModified,
    setNoteModal,
    setNotedHighlights,
    setSelectionText,
    sortHighlightsDescending,
    syncNotedHighlightsFromMap,
    updateExtendedHighlight,
    useRef,
  });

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