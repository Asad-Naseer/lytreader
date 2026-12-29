import type { SelectionHandleEdge, SelectionPageTurnResult } from "./readerUtils";
import type { CustomSelectionEntry, SelectionDragState, SelectionEdgeTurnTarget } from "./selectionTypes";

export function createSelectionDragMath(deps: Record<string, any>) {
  const {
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
  } = deps;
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
    return findCaretPointAt(entry.doc, localX, localY, entry.doc);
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

  return {
    caretPointForSelectionDrag,
    getSelectionEdgeAnchorPoint,
    applyTouchSelectionDragPoint,
    applySelectionDragPoint,
    normalizeSelectionDragPointer,
    isSelectionDragPointerWithinBounds,
    getSelectionEdgeTurnTarget,
    canTurnSelectionEdgeDirection,
    armSelectionEdgeTurn,
    updateSelectionEdgeAutoTurn,
    performSelectionEdgeTurn,
  };
}
