import type { HighlightColor } from "../../utils/sync";
import type { HighlightItem } from "./readerUtils";
import type { CustomSelectionEntry } from "./selectionTypes";

export function createSelectionCoreController(deps: Record<string, any>) {
  const {
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    getAttachHighlightAnnotation,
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
  } = deps;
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
      getAttachHighlightAnnotation()(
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

  return {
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
  };
}
