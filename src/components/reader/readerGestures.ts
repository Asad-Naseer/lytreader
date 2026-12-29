import {
  stopPaginatedScrollGuard,
} from "./readerPaginationFix";
import {
  stopImageScrollMomentum,
  clearHeldImageState,
} from "./readerDomUtils";
import {
  PAGINATED_SWIPE_MAX_HOLD_MS,
  PAGINATED_SWIPE_MAX_MS,
  PAGINATED_SWIPE_MIN_PX,
  enforcePin,
  finishMouseUpGesture,
  getPaginatedState,
  handlePaginatedWheel,
  isOverlayOrCardBlockingTurn,
  kickPinGuard,
  type ReaderGesturesContext,
} from "./readerGestureShared";

export type { ReaderGesturesContext } from "./readerGestureShared";
export { registerDocContentHooks } from "./readerDocHooks";

export const attachViewerInputListeners = (
  ctx: ReaderGesturesContext,
): (() => void) => {
  const { viewerEl } = ctx;
  const viewportEl = viewerEl.parentElement;
  const pState = getPaginatedState(viewerEl);
  let viewerSwipe: {
    active: boolean;
    startX: number;
    startY: number;
    startTime: number;
    firstMoveAt: number;
    hadSelectionAtStart: boolean;
    selectionSeenDuringTouch: boolean;
  } = {
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    firstMoveAt: 0,
    hadSelectionAtStart: false,
    selectionSeenDuringTouch: false,
  };

  const handleViewerScroll = () => {
    if (enforcePin(ctx)) {
      kickPinGuard(ctx, ctx.lastTapDocRef.current, 600);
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
      }
      return;
    }
    if (held || ctx.imageJsScrollRef.current.active) {
      return;
    }
    if (ctx.highlightGestureRef.current.activeTouch) {
      ctx.highlightGestureRef.current.movedOrScrolled = true;
    }
    if (ctx.viewerGestureRef.current.activeTouch) {
      ctx.viewerGestureRef.current.touchMoved = true;
    }
  };

  const handleViewportScroll = () => {
    if (enforcePin(ctx)) {
      kickPinGuard(ctx, ctx.lastTapDocRef.current, 600);
    }
  };

  const handleViewerWheel = (e: WheelEvent) => {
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

  const handleViewerMouseDown = (e: MouseEvent) => {
    stopImageScrollMomentum(ctx.imageJsScrollRef.current);
    ctx.scrollAnimTargetRef.current = null;
    ctx.clearPendingBarToggleTimer();
    kickPinGuard(ctx, ctx.lastTapDocRef.current, 450);
    const v = ctx.viewerGestureRef.current;
    v.pointerStartX = e.screenX;
    v.pointerStartY = e.screenY;
    v.pointerMoved = false;
    if (
      !(e.target instanceof Element && e.target.closest("iframe")) &&
      e.button === 0
    ) {
      const g = ctx.highlightGestureRef.current;
      const isTouchEmulated =
        g.activeTouch ||
        v.activeTouch ||
        Date.now() - Math.max(g.lastTouchEndAt, v.lastTouchEndAt) <= 600;
      if (!isTouchEmulated) {
        const activeDoc = ctx.lastTapDocRef.current;
        const currentSelText =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (ctx.pendingHighlight.current || currentSelText) {
          ctx.clearPointerSelectionDismissTimer();
          ctx.dismissedSelectionOnPointerRef.current = true;
          ctx.isMouseDownRef.current = true;
        }
      }
    }
    if (!ctx.hasCompletedInitialDisplayRef.current) return;
    const epubContainer = viewerEl.querySelector(".epub-container");
    if (e.target === epubContainer || e.button === 1) {
      ctx.hasUserInputRef.current = true;
    }
  };

  const handleViewerMouseMove = (e: MouseEvent) => {
    if (!e.buttons) return;
    enforcePin(ctx);
    const v = ctx.viewerGestureRef.current;
    if (
      Math.hypot(e.screenX - v.pointerStartX, e.screenY - v.pointerStartY) > 6
    ) {
      v.pointerMoved = true;
    }
  };

  const handleViewerTouchStart = (e: TouchEvent) => {
    if (!e.touches) return;
    stopImageScrollMomentum(ctx.imageJsScrollRef.current);
    ctx.scrollAnimTargetRef.current = null;
    kickPinGuard(ctx, ctx.lastTapDocRef.current, 600);
    if (ctx.heldImageRef.current?.ready && e.touches.length > 1) {
      if (e.cancelable) {
        e.preventDefault();
      }
      return;
    }
    const v = ctx.viewerGestureRef.current;
    const t = e.touches?.[0];
    if (e.touches.length > 1) {
      v.touchMoved = true;
      viewerSwipe.active = false;
      ctx.handleBoundaryTouchStartRef.current(e);
      return;
    }
    v.activeTouch = true;
    v.startX = t ? t.screenX : 0;
    v.startY = t ? t.screenY : 0;
    v.touchMoved = false;

    const targetInsideIframe =
      e.target instanceof Element && Boolean(e.target.closest("iframe"));
    if (
      ctx.readingModeRef.current === "paginated" &&
      !targetInsideIframe &&
      t
    ) {
      const sel = ctx.lastTapDocRef.current?.defaultView?.getSelection();
      viewerSwipe = {
        active: true,
        startX: t.screenX,
        startY: t.screenY,
        startTime: Date.now(),
        firstMoveAt: 0,
        hadSelectionAtStart: Boolean(sel && !sel.isCollapsed && sel.toString().trim()),
        selectionSeenDuringTouch: false,
      };
    } else {
      viewerSwipe.active = false;
    }

    ctx.handleBoundaryTouchStartRef.current(e);
  };

  const handleViewerTouchMove = (e: TouchEvent) => {
    if (!e.touches) return;
    enforcePin(ctx);
    if (ctx.heldImageRef.current?.ready) {
      if (e.cancelable) {
        e.preventDefault();
      }
      return;
    }
    if (e.touches.length > 1) {
      viewerSwipe.active = false;
    }
    const v = ctx.viewerGestureRef.current;
    const t = e.touches?.[0] || e.changedTouches?.[0];
    if (
      t &&
      v.activeTouch &&
      Math.hypot(t.screenX - v.startX, t.screenY - v.startY) > 6
    ) {
      v.touchMoved = true;
      if (ctx.hasCompletedInitialDisplayRef.current) {
        ctx.hasUserInputRef.current = true;
      }
    }
    if (viewerSwipe.active) {
      const sel = ctx.lastTapDocRef.current?.defaultView?.getSelection();
      if (
        (sel && !sel.isCollapsed && sel.toString().trim()) ||
        ctx.lastSelectionChangeAtRef.current >= viewerSwipe.startTime
      ) {
        viewerSwipe.selectionSeenDuringTouch = true;
        viewerSwipe.active = false;
      } else if (
        t &&
        Math.hypot(t.screenX - viewerSwipe.startX, t.screenY - viewerSwipe.startY) > 10
      ) {
        const now = Date.now();
        if (viewerSwipe.firstMoveAt === 0) {
          viewerSwipe.firstMoveAt = now;
        }
        if (viewerSwipe.firstMoveAt - viewerSwipe.startTime > PAGINATED_SWIPE_MAX_HOLD_MS) {
          viewerSwipe.active = false;
        }
      }
    }
    ctx.handleBoundaryTouchMoveRef.current(e, null);
  };

  const handleViewerTouchEnd = (e: TouchEvent) => {
    if (!e.touches) return;
    enforcePin(ctx);
    const v = ctx.viewerGestureRef.current;
    const isHeldImageReady = Boolean(ctx.heldImageRef.current?.ready);
    const t = e.changedTouches?.[0];
    if (
      !isHeldImageReady &&
      v.activeTouch &&
      t &&
      Math.hypot(t.screenX - v.startX, t.screenY - v.startY) > 10
    ) {
      v.touchMoved = true;
    }
    if (e.touches.length === 0) {
      const now = Date.now();
      v.activeTouch = false;
      v.lastTouchEndAt = now;
      kickPinGuard(ctx, ctx.lastTapDocRef.current, 500);
      if (
        ctx.readingModeRef.current === "paginated" &&
        viewerSwipe.active &&
        !viewerSwipe.hadSelectionAtStart &&
        !viewerSwipe.selectionSeenDuringTouch &&
        ctx.lastSelectionChangeAtRef.current < viewerSwipe.startTime &&
        !isHeldImageReady &&
        !isOverlayOrCardBlockingTurn(ctx) &&
        t
      ) {
        const dx = t.screenX - viewerSwipe.startX;
        const dy = t.screenY - viewerSwipe.startY;
        const dt = now - viewerSwipe.startTime;
        const holdBeforeMove =
          (viewerSwipe.firstMoveAt > 0 ? viewerSwipe.firstMoveAt : now) -
          viewerSwipe.startTime;
        const sel = ctx.lastTapDocRef.current?.defaultView?.getSelection();
        const hasSelectionNow = Boolean(
          sel && !sel.isCollapsed && sel.toString().trim(),
        );
        if (
          !hasSelectionNow &&
          holdBeforeMove <= PAGINATED_SWIPE_MAX_HOLD_MS &&
          Math.abs(dx) >= PAGINATED_SWIPE_MIN_PX &&
          Math.abs(dx) > Math.abs(dy) * 1.25 &&
          dt <= PAGINATED_SWIPE_MAX_MS &&
          now - pState.lastSwipeTurnAt > 180
        ) {
          pState.lastSwipeTurnAt = now;
          ctx.clearPendingBarToggleTimer();
          ctx.onPaginatedTurnRef.current(dx < 0 ? "next" : "prev");
        }
      }
      viewerSwipe.active = false;
      ctx.handleBoundaryTouchEndRef.current(isHeldImageReady);
    }
  };

  const handleViewerTouchCancel = (e: TouchEvent) => {
    if (!e.touches) return;
    const v = ctx.viewerGestureRef.current;
    v.activeTouch = false;
    v.touchMoved = true;
    v.lastTouchEndAt = Date.now();
    viewerSwipe.active = false;
    kickPinGuard(ctx, ctx.lastTapDocRef.current, 1500);
    ctx.handleBoundaryTouchEndRef.current(true);
  };

  const handleViewerClick = (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest("iframe")) {
      return;
    }
    if (e.button !== 0) return;

    const v = ctx.viewerGestureRef.current;
    const touchJustEnded =
      v.activeTouch || Date.now() - v.lastTouchEndAt < 1000;

    if ((touchJustEnded && v.touchMoved) || (!touchJustEnded && v.pointerMoved)) {
      return;
    }

    const viewerRect = viewerEl.getBoundingClientRect();
    ctx.handleSurfaceClickRef.current({
      clientX: e.clientX,
      clientY: e.clientY,
      viewerRelativeX: e.clientX - viewerRect.left,
      detail: typeof e.detail === "number" ? e.detail : 1,
      button: e.button,
      target: e.target,
      clickDoc: null,
      isTouch: touchJustEnded,
    });
  };

  const handleViewerDblClick = () => {
    ctx.clearPendingBarToggleTimer();
  };

  const handleHeldImageVisibility = () => {
    if (document.visibilityState === "hidden") {
      stopImageScrollMomentum(ctx.imageJsScrollRef.current);
      clearHeldImageState(ctx.heldImageRef);
    }
  };

  const handleWindowMouseMove = (e: MouseEvent) => {
    if (!(e.buttons & 1) || !ctx.isMouseDownRef.current) return;
    if (e.target instanceof Element && e.target.closest("iframe")) return;
    ctx.updateNativeMouseSelectionDrag(
      ctx.lastTapDocRef.current,
      ctx.activeContentsRef.current,
      e.clientX,
      e.clientY,
    );
  };

  const handleWindowMouseUp = (e: MouseEvent) => {
    finishMouseUpGesture(
      ctx,
      ctx.lastTapDocRef.current,
      ctx.activeContentsRef.current,
      e.clientX,
      e.clientY,
    );
  };

  viewportEl?.addEventListener("scroll", handleViewportScroll, {
    capture: true,
    passive: true,
  });
  viewerEl.addEventListener("scroll", handleViewerScroll, {
    capture: true,
    passive: true,
  });
  viewerEl.addEventListener("wheel", handleViewerWheel, {
    capture: true,
    passive: true,
  });
  viewerEl.addEventListener("mousedown", handleViewerMouseDown, true);
  viewerEl.addEventListener("mousemove", handleViewerMouseMove, true);
  viewerEl.addEventListener("touchstart", handleViewerTouchStart, {
    capture: true,
    passive: false,
  });
  viewerEl.addEventListener("touchmove", handleViewerTouchMove, {
    capture: true,
    passive: false,
  });
  viewerEl.addEventListener("touchend", handleViewerTouchEnd, {
    capture: true,
    passive: false,
  });
  viewerEl.addEventListener("touchcancel", handleViewerTouchCancel, {
    capture: true,
    passive: true,
  });
  viewerEl.addEventListener("click", handleViewerClick);
  viewerEl.addEventListener("dblclick", handleViewerDblClick);
  document.addEventListener("visibilitychange", handleHeldImageVisibility);
  window.addEventListener("mousemove", handleWindowMouseMove, true);
  window.addEventListener("mouseup", handleWindowMouseUp, true);

  return () => {
    if (pState.wheelIdleTimer) {
      clearTimeout(pState.wheelIdleTimer);
      pState.wheelIdleTimer = null;
    }
    stopPaginatedScrollGuard(ctx.activeRenditionRef.current);
    document.removeEventListener(
      "visibilitychange",
      handleHeldImageVisibility,
    );
    window.removeEventListener("mousemove", handleWindowMouseMove, true);
    window.removeEventListener("mouseup", handleWindowMouseUp, true);
    viewportEl?.removeEventListener("scroll", handleViewportScroll, true);
    viewerEl.removeEventListener("scroll", handleViewerScroll, true);
    viewerEl.removeEventListener("wheel", handleViewerWheel, true);
    viewerEl.removeEventListener("mousedown", handleViewerMouseDown, true);
    viewerEl.removeEventListener("mousemove", handleViewerMouseMove, true);
    viewerEl.removeEventListener("touchstart", handleViewerTouchStart, true);
    viewerEl.removeEventListener("touchmove", handleViewerTouchMove, true);
    viewerEl.removeEventListener("touchend", handleViewerTouchEnd, true);
    viewerEl.removeEventListener("touchcancel", handleViewerTouchCancel, true);
    viewerEl.removeEventListener("click", handleViewerClick);
    viewerEl.removeEventListener("dblclick", handleViewerDblClick);
  };
};
