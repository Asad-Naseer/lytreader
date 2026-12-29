import {
  getImageTarget,
  stopImageScrollMomentum,
} from "./readerDomUtils";
import {
  enforcePin,
  finishMouseUpGesture,
  handlePaginatedWheel,
  kickPinGuard,
  type PaginatedDragState,
  type ReaderGesturesContext,
} from "./readerGestureShared";
import { createDocTouchController } from "./readerDocTouchController";

export function attachDocInteractions(
  ctx: ReaderGesturesContext,
  doc: Document,
  contents: any,
  pState: PaginatedDragState,
): () => void {
  const docWin = doc.defaultView;
  const {
    docSwipe,
    clearTouchEditableTimer,
    clearTouchLongPressTimer,
    hasTouchEditableTimer,
    hasActiveDocSelection,
    setBodyEditable,
    recordTapCoords,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    dispose: disposeTouchController,
  } = createDocTouchController(ctx, doc, contents, pState);

    const handleMouseDown = (e: MouseEvent) => {
      stopImageScrollMomentum(ctx.imageJsScrollRef.current);
      // Cancel any pending single-click bar toggle before click 2 of a double-click arrives
      ctx.clearPendingBarToggleTimer();
      if (e.button === 0 && e.detail >= 2 && getImageTarget(e.target)) {
        e.preventDefault();
      }
      recordTapCoords(e);
      ctx.lastTapDocRef.current = doc;
      ctx.activeContentsRef.current = contents;
      kickPinGuard(ctx, doc, 450);
      if (
        ctx.hasCompletedInitialDisplayRef.current &&
        (e.button === 1 ||
          (doc.documentElement && e.clientX > doc.documentElement.clientWidth))
      ) {
        ctx.hasUserInputRef.current = true;
      }
      const g = ctx.highlightGestureRef.current;
      if (!g.activeTouch && Date.now() - g.lastTouchEndAt > 600) {
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        if (!hasActiveDocSelection()) {
          setBodyEditable(false);
        }
        g.lastTouchEndAt = 0;
        g.movedOrScrolled = false;
        ctx.isTouchSelectingRef.current = false;
        ctx.isMouseDownRef.current = true;
        ctx.clearSelectionCommitTimer();
        if (e.button === 0) {
          g.mouseDownAt = Date.now();
          g.lastMouseHoldMs = 0;
          const currentSelText =
            doc.defaultView?.getSelection()?.toString().trim() || "";
          if (ctx.pendingHighlight.current || currentSelText) {
            ctx.clearPointerSelectionDismissTimer();
            ctx.dismissedSelectionOnPointerRef.current = true;
          }
        }
      }
      g.pointerStartX = e.screenX;
      g.pointerStartY = e.screenY;
      g.pointerMoved = false;
    };

    const handleMouseMove = (e: MouseEvent) => {
      const g = ctx.highlightGestureRef.current;
      if (!e.buttons) {
        ctx.isMouseDownRef.current = false;
        return;
      }
      enforcePin(ctx, doc);
      if (
        Math.hypot(e.screenX - g.pointerStartX, e.screenY - g.pointerStartY) > 6
      ) {
        g.pointerMoved = true;
      }
      if ((e.buttons & 1) && ctx.isMouseDownRef.current) {
        const iframeRect = doc.defaultView?.frameElement?.getBoundingClientRect();
        ctx.updateNativeMouseSelectionDrag(
          doc,
          contents,
          (iframeRect?.left ?? 0) + e.clientX,
          (iframeRect?.top ?? 0) + e.clientY,
        );
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      const iframeRect = doc.defaultView?.frameElement?.getBoundingClientRect();
      finishMouseUpGesture(
        ctx,
        doc,
        contents,
        (iframeRect?.left ?? 0) + e.clientX,
        (iframeRect?.top ?? 0) + e.clientY,
      );
    };

    const handleDocDblClick = (e: MouseEvent) => {
      ctx.clearPendingBarToggleTimer();
      const g = ctx.highlightGestureRef.current;
      const touchJustEnded =
        g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
      if (touchJustEnded) return;

      const imgTarget = getImageTarget(e.target);
      if (imgTarget) {
        e.preventDefault();
        e.stopPropagation();
        ctx.clearSelectionCommitTimer();
        ctx.clearSelectionEmptyTimer();
        ctx.pendingSelectionRef.current = null;
        ctx.committedSelectionCfiRef.current = null;
        ctx.pendingHighlight.current = null;
        ctx.setSelectionText("");
        ctx.setContextCardAnchor(null);
        doc.defaultView?.getSelection()?.removeAllRanges();

        const now = Date.now();
        if (now - ctx.lastImageDblOpenedAtRef.current > 250) {
          ctx.lastImageDblOpenedAtRef.current = now;
          ctx.openImageElementRef.current(imgTarget);
        }
      }
    };

    const handleSelectionChange = () => {
      ctx.activeContentsRef.current = contents;
      ctx.lastTapDocRef.current = doc;
      kickPinGuard(ctx, doc, 700);
      if (ctx.heldImageRef.current) {
        doc.defaultView?.getSelection()?.removeAllRanges();
        return;
      }

      if (ctx.isCustomSelectionDragActive()) {
        const activeSel = doc.defaultView?.getSelection();
        if (activeSel && !activeSel.isCollapsed) {
          activeSel.removeAllRanges();
        }
        return;
      }

      const sel = doc.defaultView?.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";

      if (!text) {
        if (ctx.hasCustomSelection()) {
          ctx.clearSelectionCommitTimer();
          return;
        }
        if (
          !ctx.highlightGestureRef.current.activeTouch &&
          !hasTouchEditableTimer()
        ) {
          setBodyEditable(false);
        }
        if (!ctx.highlightGestureRef.current.activeTouch) {
          clearTouchLongPressTimer();
        }
        ctx.clearSelectionCommitTimer();
        ctx.pendingSelectionRef.current = null;
        ctx.committedSelectionCfiRef.current = null;
        if (!ctx.isMouseDownRef.current) {
          ctx.scheduleSelectionEmptyCleanup(doc);
        }
        return;
      }

      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const preserveNativeMouseEdge =
        ctx.isMouseDownRef.current && !ctx.isTouchSelectingRef.current;
      clearTouchLongPressTimer();
      ctx.clearCustomSelection({ preserveNativeMouseEdge });
      ctx.abandonHighlightPreview();

      if (ctx.isTouchSelectingRef.current) {
        clearTouchEditableTimer();
        setBodyEditable(true);
      }

      docSwipe.selectionSeenDuringTouch = true;
      docSwipe.active = false;
      ctx.dismissedSelectionOnPointerRef.current = false;
      ctx.clearPointerSelectionDismissTimer();
      ctx.clearPendingBarToggleTimer();
      ctx.clearSelectionEmptyTimer();
      ctx.lastSelectionChangeAtRef.current = Date.now();
      ctx.pendingSelectionRef.current = null;
      ctx.committedSelectionCfiRef.current = null;

      ctx.setDeleteMenu(null);
      if (ctx.pendingHighlight.current) {
        ctx.pendingHighlight.current = null;
      }
      ctx.setSelectionText("");
      ctx.setContextCardAnchor(null);

      if (ctx.isTouchSelectingRef.current) {
        const gesture = ctx.highlightGestureRef.current;
        if (gesture.activeTouch && range) {
          if (ctx.startTouchSelectionDragFromRange(doc, contents, range)) {
            clearTouchEditableTimer();
            clearTouchLongPressTimer();
            setBodyEditable(false);
            doc.defaultView?.getSelection()?.removeAllRanges();
            return;
          }
        } else if (ctx.promoteTouchSelection(doc, contents)) {
          return;
        }
      }

      if (
        !ctx.highlightGestureRef.current.activeTouch &&
        !ctx.isMouseDownRef.current
      ) {
        ctx.scheduleSelectionCommit(doc, contents);
      }
    };

    const handleDocFocusIn = () => {
      kickPinGuard(ctx, doc, 600);
    };

    const handleDocClick = (e: MouseEvent) => {
      ctx.lastTapDocRef.current = doc;
      ctx.activeContentsRef.current = contents;
      if (
        ctx.hasCompletedInitialDisplayRef.current &&
        (e.target as Element | null)?.closest?.("a[href]")
      ) {
        ctx.hasUserInputRef.current = true;
      }
    };

    const handleDocScroll = () => {
      if (enforcePin(ctx, doc)) {
        kickPinGuard(ctx, doc, 600);
        return;
      }

      const held = ctx.heldImageRef.current;
      if (held?.ready) {
        if (held.scrollLock) {
          for (const entry of held.scrollLock.targets) {
            if (Math.abs(entry.el.scrollTop - entry.scrollTop) > 1) {
              entry.el.scrollTop = entry.scrollTop;
            }
            if (Math.abs(entry.el.scrollLeft - entry.scrollLeft) > 1) {
              entry.el.scrollLeft = entry.scrollLeft;
            }
          }
          if (held.scrollLock.docWin) {
            const { docWin: lockWin, docScrollX, docScrollY } = held.scrollLock;
            if (
              Math.abs((lockWin.scrollX ?? 0) - docScrollX) > 1 ||
              Math.abs((lockWin.scrollY ?? 0) - docScrollY) > 1
            ) {
              lockWin.scrollTo(docScrollX, docScrollY);
            }
          }
        }
        return;
      }
      if (held || ctx.imageJsScrollRef.current.active) {
        return;
      }
      if (ctx.highlightGestureRef.current.activeTouch) {
        ctx.highlightGestureRef.current.movedOrScrolled = true;
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
      }
    };

    const handleDocWheel = (e: WheelEvent) => {
      stopImageScrollMomentum(ctx.imageJsScrollRef.current);
      ctx.scrollAnimTargetRef.current = null;
      if (ctx.hasCompletedInitialDisplayRef.current) {
        ctx.hasUserInputRef.current = true;
      }
      if (ctx.readingModeRef.current === "paginated") {
        handlePaginatedWheel(ctx, e);
        return;
      }
      ctx.handleBoundaryWheelRef.current(e);
    };

    doc.addEventListener("touchstart", handleTouchStart, {
      capture: true,
      passive: false,
    });
    doc.addEventListener("touchmove", handleTouchMove, {
      capture: true,
      passive: false,
    });
    doc.addEventListener("touchend", handleTouchEnd, {
      capture: true,
      passive: false,
    });
    doc.addEventListener("touchcancel", handleTouchCancel, {
      capture: true,
      passive: true,
    });
    doc.addEventListener("mousedown", handleMouseDown, true);
    doc.addEventListener("mousemove", handleMouseMove, true);
    doc.addEventListener("mouseup", handleMouseUp, true);
    doc.addEventListener("dblclick", handleDocDblClick, true);
    doc.addEventListener("selectionchange", handleSelectionChange, {
      passive: true,
    });
    doc.addEventListener("focusin", handleDocFocusIn, true);
    doc.addEventListener("click", handleDocClick, true);
    doc.addEventListener("scroll", handleDocScroll, {
      capture: true,
      passive: true,
    });
    docWin?.addEventListener("scroll", handleDocScroll, {
      capture: true,
      passive: true,
    });
    doc.addEventListener("wheel", handleDocWheel, {
      capture: true,
      passive: true,
    });
  
  return () => {
    disposeTouchController();
    doc.removeEventListener("focusin", handleDocFocusIn, true);
    docWin?.removeEventListener("scroll", handleDocScroll, true);
  };
}
