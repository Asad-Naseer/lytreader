import type { SelectionHandleEdge } from "./readerUtils";
import type { CustomSelectionEntry, SelectionDragState } from "./selectionTypes";

export function createSelectionDragController(deps: Record<string, any>) {
  const {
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
  } = deps;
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

  return {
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
  };
}
