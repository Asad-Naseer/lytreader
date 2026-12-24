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
  type ExtendSelectionState,
  type HighlightItem,
  type NoteModalState,
  type TocItem,
} from "./readerUtils";
import {
  adjustDomRangeWithTarget,
  createInitialHighlightGestureState,
  getCardAnchorFromPoint,
  getCardAnchorFromRect,
  getScrollOffsets,
  getVisibleRectForRange,
  getWordRangeAtPoint,
  type HighlightGestureState,
} from "./readerDomUtils";

interface UseHighlightsParams {
  bookId: string;
  book: any;
  rendition: any;
  toc: TocItem[];
  locationsPromiseRef: { readonly current: Promise<any> | null };
  viewerRef: { readonly current: HTMLDivElement | null };
  readerViewportRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { current: any };
  showSidebar: boolean;
  sidebarTab: "toc" | "highlights" | "photos";
  clearPendingBarToggleTimer: () => void;
  onEnterExtendMode?: () => void;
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
  showSidebar,
  sidebarTab,
  clearPendingBarToggleTimer,
  onEnterExtendMode,
  onPrepareNoteOverlay,
  onCloseNoteOverlay,
}: UseHighlightsParams) {
  const bookHighlightsKey = `highlights-${bookId}`;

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

  const [extendSelection, setExtendSelection] =
    useState<ExtendSelectionState | null>(null);
  const extendSelectionRef = useRef<ExtendSelectionState | null>(null);
  extendSelectionRef.current = extendSelection;
  const extendSelectionPickingRef = useRef<boolean>(false);
  extendSelectionPickingRef.current = Boolean(extendSelection?.isPicking);

  const [isExtendingExisting, setIsExtendingExisting] =
    useState<boolean>(false);
  const extendedExistingHighlightRef = useRef<HighlightItem | null>(null);
  const hiddenExistingForPreviewRef = useRef<HighlightItem | null>(null);
  const previewHighlightCfiRef = useRef<string | null>(null);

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
      const raw = rendition?.getContents?.();
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return (
        list.find((c: any) => c?.document === targetDoc) ??
        activeContentsRef.current
      );
    } catch {
      return activeContentsRef.current;
    }
  };

  const getSpineIndexForCfi = (cfi: string | null | undefined): number | null => {
    if (!cfi || !book?.spine) return null;
    try {
      const item = book.spine.get(cfi);
      return typeof item?.index === "number" ? item.index : null;
    } catch {
      return null;
    }
  };

  const attachPreviewAnnotation = (targetRendition: any, cfi: string) => {
    if (!targetRendition || !cfi) return;
    if (renderedHighlightColorsRef.current.has(cfi)) return;
    const previewColor = normalizeHighlightColor(
      extendedExistingHighlightRef.current?.color,
    );
    try {
      targetRendition.annotations.remove(cfi, "highlight");
    } catch {
      // Ignore
    }
    try {
      targetRendition.annotations.add(
        "highlight",
        cfi,
        {},
        undefined,
        "epubjs-hl-preview",
        {
          fill: HIGHLIGHT_COLOR_CONFIG[previewColor].fill,
          "fill-opacity": "1",
          opacity: "0.3",
          "mix-blend-mode": "normal",
        },
      );
    } catch {
      // Will also re-attach on next rendered event if section isn't mounted yet
    }
  };

  const clearPreviewHighlight = () => {
    const previewCfi = previewHighlightCfiRef.current;
    if (!previewCfi) return;
    previewHighlightCfiRef.current = null;
    if (renderedHighlightColorsRef.current.has(previewCfi)) return;
    try {
      rendition?.annotations?.remove(previewCfi, "highlight");
    } catch {
      // Ignore if view isn't rendered
    }
  };

  const restoreHiddenExistingAnnotation = () => {
    const hidden = hiddenExistingForPreviewRef.current;
    if (!hidden || !rendition) return;
    hiddenExistingForPreviewRef.current = null;
    try {
      attachHighlightAnnotation(
        rendition,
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
      rendition?.annotations?.remove(hl.cfi, "highlight");
    } catch {
      // Ignore
    }
  };

  const setPreviewHighlight = (cfi: string | null) => {
    clearPreviewHighlight();

    const oldHl = extendedExistingHighlightRef.current;
    if (oldHl && cfi && cfi !== oldHl.cfi) {
      hideExistingAnnotationForPreview(oldHl);
    } else if (oldHl && (!cfi || cfi === oldHl.cfi)) {
      restoreHiddenExistingAnnotation();
    }

    if (!cfi || !rendition) return;
    if (renderedHighlightColorsRef.current.has(cfi)) {
      return;
    }
    previewHighlightCfiRef.current = cfi;
    attachPreviewAnnotation(rendition, cfi);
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

  const completeExtendWithRange = (
    targetRange: Range,
    contents: any,
    preferredPoint?: { x: number; y: number } | null,
    isPointTap = false,
  ): boolean => {
    const extendState = extendSelectionRef.current;
    const doc =
      targetRange.startContainer?.ownerDocument ||
      contents?.document ||
      lastTapDocRef.current;
    if (!extendState || !doc) return false;

    const targetContents = contents || getContentsForDoc(doc);
    let targetSpineIndex =
      typeof targetContents?.sectionIndex === "number"
        ? targetContents.sectionIndex
        : null;

    if (targetSpineIndex === null && targetContents?.cfiFromRange) {
      try {
        const rawTargetCfi = targetContents.cfiFromRange(targetRange);
        const targetCfi =
          typeof rawTargetCfi === "string"
            ? rawTargetCfi
            : rawTargetCfi?.toString?.() ?? "";
        targetSpineIndex = getSpineIndexForCfi(targetCfi);
      } catch {
        targetSpineIndex = null;
      }
    }

    if (
      extendState.spineIndex !== null &&
      targetSpineIndex !== null &&
      extendState.spineIndex !== targetSpineIndex
    ) {
      doc.defaultView?.getSelection()?.removeAllRanges();
      setExtendSelection((prev) =>
        prev ? { ...prev, chapterMismatchNotice: true } : prev,
      );
      return false;
    }

    const anchorRange = resolveRangeInDoc(
      extendState.anchorCfi,
      doc,
      targetContents,
    );
    if (!anchorRange) {
      doc.defaultView?.getSelection()?.removeAllRanges();
      setExtendSelection((prev) =>
        prev ? { ...prev, chapterMismatchNotice: true } : prev,
      );
      return false;
    }

    const adjustedRange = adjustDomRangeWithTarget(
      doc,
      anchorRange,
      targetRange,
      isPointTap,
    );
    if (!adjustedRange) return false;

    const adjustedText = adjustedRange.toString().replace(/\s+/g, " ").trim();
    if (!adjustedText) return false;

    let adjustedCfi = "";
    try {
      const rawAdjusted = targetContents?.cfiFromRange?.(adjustedRange);
      adjustedCfi =
        typeof rawAdjusted === "string"
          ? rawAdjusted
          : rawAdjusted?.toString?.() ?? "";
    } catch {
      adjustedCfi = "";
    }
    if (!adjustedCfi) return false;

    clearPendingBarToggleTimer();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    lastSelectedAtRef.current = Date.now();
    committedSelectionCfiRef.current = adjustedCfi;
    pendingSelectionRef.current = null;

    doc.defaultView?.getSelection()?.removeAllRanges();

    setExtendSelection(null);
    setDeleteMenu(null);
    setPreviewHighlight(adjustedCfi);
    pendingHighlight.current = { cfi: adjustedCfi, contents: targetContents };
    setSelectionText(adjustedText);

    const iframeEl =
      targetContents?.window?.frameElement ||
      (doc.defaultView?.frameElement as Element | null) ||
      viewerRef.current?.querySelector("iframe");
    const anchorRect =
      getVisibleRectForRange(
        targetRange,
        readerViewportRef.current,
        iframeEl,
        preferredPoint,
      ) || targetRange.getBoundingClientRect?.();

    if (anchorRect) {
      setContextCardAnchor(
        getCardAnchorFromRect(readerViewportRef.current, anchorRect, iframeEl),
      );
    } else if (preferredPoint) {
      setContextCardAnchor(
        getCardAnchorFromPoint(
          readerViewportRef.current,
          preferredPoint.x,
          preferredPoint.y,
          iframeEl,
        ),
      );
    }

    return true;
  };

  const handlePickExtendPoint = (
    clickDoc: Document,
    clientX: number,
    clientY: number,
  ): boolean => {
    if (!extendSelectionRef.current?.isPicking) return false;
    const wordRange = getWordRangeAtPoint(clickDoc, clientX, clientY);
    if (!wordRange) return false;
    const contents = getContentsForDoc(clickDoc);
    return completeExtendWithRange(
      wordRange,
      contents,
      { x: clientX, y: clientY },
      true,
    );
  };

  const handleStartExtendSelection = () => {
    const pending = pendingHighlight.current;
    if (!pending) return;

    const { cfi, contents } = pending;
    const spineIndex =
      getSpineIndexForCfi(cfi) ??
      (typeof contents?.sectionIndex === "number"
        ? contents.sectionIndex
        : null);

    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);

    setPreviewHighlight(cfi);
    onEnterExtendMode?.();
    setExtendSelection({
      anchorCfi: cfi,
      spineIndex,
      isPicking: true,
      existingHighlight: extendedExistingHighlightRef.current,
      chapterMismatchNotice: false,
    });
  };

  const handleStartExtendHighlight = async (cfi: string) => {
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

    const fallbackExisting: HighlightItem = existing ?? {
      cfi,
      text: "",
      color: "blue",
    };

    const spineIndex =
      getSpineIndexForCfi(cfi) ??
      (typeof activeContentsRef.current?.sectionIndex === "number"
        ? activeContentsRef.current.sectionIndex
        : null);

    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    clearPendingBarToggleTimer();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);

    extendedExistingHighlightRef.current = fallbackExisting;
    setIsExtendingExisting(true);
    clearPreviewHighlight();
    onEnterExtendMode?.();
    setExtendSelection({
      anchorCfi: cfi,
      spineIndex,
      isPicking: true,
      existingHighlight: fallbackExisting,
      chapterMismatchNotice: false,
    });
  };

  const cancelExtendSelection = () => {
    clearPreviewHighlight();
    restoreHiddenExistingAnnotation();
    extendedExistingHighlightRef.current = null;
    setIsExtendingExisting(false);
    setExtendSelection(null);
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setContextCardAnchor(null);
  };
  const cancelExtendSelectionRef = useRef(cancelExtendSelection);
  cancelExtendSelectionRef.current = cancelExtendSelection;

  const scheduleSelectionEmptyCleanup = (targetDoc: Document | null) => {
    if (pendingHighlight.current && !selectionEmptyTimerRef.current) {
      selectionEmptyTimerRef.current = setTimeout(() => {
        selectionEmptyTimerRef.current = null;
        if (previewHighlightCfiRef.current || extendedExistingHighlightRef.current) {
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
    clearPendingBarToggleTimer();
    lastSelectedAtRef.current = Date.now();
    committedSelectionCfiRef.current = cfiRange;
    const iframeEl =
      contents?.window?.frameElement ||
      viewerRef.current?.querySelector("iframe");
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

      if (extendSelectionRef.current?.isPicking) {
        pendingSelectionRef.current = null;
        completeExtendWithRange(range, contents, null, false);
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
        if (extendSelectionRef.current?.isPicking) {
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
        pendingHighlight.current = null;
        clearPreviewHighlight();
        restoreHiddenExistingAnnotation();
        extendedExistingHighlightRef.current = null;
        setIsExtendingExisting(false);
        activeDoc?.defaultView?.getSelection()?.removeAllRanges();
        (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
        setSelectionText("");
        const existingHighlight = highlightsByCfiRef.current.get(cfi);
        setDeleteMenu({
          cfi,
          hasNote: Boolean(existingHighlight?.note?.trim()),
          color: normalizeHighlightColor(existingHighlight?.color),
          showColors: false,
        });
        setContextCardAnchor(anchor);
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

    if (previewHighlightCfiRef.current) {
      attachPreviewAnnotation(targetRendition, previewHighlightCfiRef.current);
    }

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
    const range = await book.getRange(cfiRange);
    const text = range.toString();

    let percentage = 0;
    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      if (book.locations && book.locations.length() > 0) {
        const percentCfi = book.locations.percentageFromCfi(cfiRange);
        if (percentCfi > 0) {
          percentage = Math.round(percentCfi * 100);
        }
      }
    } catch (err) {
      console.error("Error waiting for locations to generate:", err);
    }

    let chapter = "Unknown Chapter";
    try {
      const spineItem = book.spine.get(cfiRange);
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

  const finalizeHighlight = async (cfiRange: string) => {
    if (!rendition || !book) return;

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
        color: "blue",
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
    if (!rendition || !book) return;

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

      if (previewHighlightCfiRef.current) {
        attachPreviewAnnotation(rendition, previewHighlightCfiRef.current);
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
    if (!rendition) return;

    rendition.annotations.remove(cfi, "highlight");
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
    if (!rendition) return;

    attachHighlightAnnotation(rendition, cfi, color);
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

    setDeleteMenu(null);
    setContextCardAnchor(null);
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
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
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    clearPreviewHighlight();
    restoreHiddenExistingAnnotation();
    extendedExistingHighlightRef.current = null;
    setIsExtendingExisting(false);
    setExtendSelection(null);

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setContextCardAnchor(null);
  };
  const closeContextUIRef = useRef(closeContextUI);
  closeContextUIRef.current = closeContextUI;

  const handleFinalizePendingHighlight = () => {
    if (!pendingHighlight.current || !rendition || !book) return;
    const { cfi, contents } = pendingHighlight.current;

    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");

    clearPreviewHighlight();

    const hiddenOld = hiddenExistingForPreviewRef.current;
    hiddenExistingForPreviewRef.current = null;
    const oldHighlight = extendedExistingHighlightRef.current || hiddenOld;
    extendedExistingHighlightRef.current = null;
    setIsExtendingExisting(false);
    setExtendSelection(null);

    if (oldHighlight) {
      const existingColor = normalizeHighlightColor(oldHighlight.color);
      if (oldHighlight.cfi !== cfi) {
        try {
          rendition.annotations.remove(oldHighlight.cfi, "highlight");
        } catch {
          // Ignore
        }
        renderedHighlightColorsRef.current.delete(oldHighlight.cfi);
        highlightsByCfiRef.current.delete(oldHighlight.cfi);
        syncNotedHighlightsFromMap(highlightsByCfiRef.current);

        attachHighlightAnnotation(rendition, cfi, existingColor);

        const savePromise = updateExtendedHighlight(oldHighlight, cfi).finally(
          () => {
            if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
              pendingHighlightSaveRef.current.delete(cfi);
            }
          },
        );
        pendingHighlightSaveRef.current.set(cfi, savePromise);
      } else {
        attachHighlightAnnotation(rendition, cfi, existingColor);
      }

      setDeleteMenu({
        cfi,
        hasNote: Boolean(oldHighlight.note?.trim()),
        color: existingColor,
        showColors: false,
      });
      return;
    }

    attachHighlightAnnotation(rendition, cfi, "blue");

    const savePromise = finalizeHighlight(cfi).finally(() => {
      if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
        pendingHighlightSaveRef.current.delete(cfi);
      }
    });
    pendingHighlightSaveRef.current.set(cfi, savePromise);

    // Immediately show highlight color options after creating the highlight
    setDeleteMenu({
      cfi,
      hasNote: false,
      color: "blue",
      showColors: true,
    });
  };

  const clearSelectionAndMenusForSync = () => {
    clearPreviewHighlight();
    hiddenExistingForPreviewRef.current = null;
    extendedExistingHighlightRef.current = null;
    setIsExtendingExisting(false);
    setExtendSelection(null);
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };

  const resetHighlightsForNewBook = (isCancelled: () => boolean) => {
    previewHighlightCfiRef.current = null;
    hiddenExistingForPreviewRef.current = null;
    extendedExistingHighlightRef.current = null;
    setIsExtendingExisting(false);
    setExtendSelection(null);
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

  return {
    selectionText,
    setSelectionText,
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
    extendSelection,
    extendSelectionRef,
    extendSelectionPickingRef,
    isExtendingExisting,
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
    handleStartExtendSelection,
    handleStartExtendHighlight,
    handlePickExtendPoint,
    cancelExtendSelection,
    cancelExtendSelectionRef,
    handleFinalizePendingHighlight,
    clearSelectionAndMenusForSync,
    resetHighlightsForNewBook,
  };
}