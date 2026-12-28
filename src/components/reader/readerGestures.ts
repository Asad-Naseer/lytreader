import {
  applyDefaultAlignmentToDocument,
  applyMediaFixToDocument,
  invalidateDocLayoutCache,
  stripEpubjsMediaConstraints,
} from "./readerDocLayout";
import {
  enforcePaginatedScrollPin,
  kickPaginatedScrollGuard,
  stopPaginatedScrollGuard,
} from "./readerPaginationFix";
import { applyThemeToDocument } from "./readerTheme";
import type { ShelfTheme } from "../../theme";
import {
  applyVerticalScrollDelta,
  clearHeldImageState,
  getImageTarget,
  getScrollOffsets,
  getWordRangeAtPoint,
  lockScrollForHeldImage,
  stopImageScrollMomentum,
  suppressImageOnlyLinkNavigation,
  type HeldImageState,
  type HighlightGestureState,
  type ImageJsScrollState,
  type ScrollAnimTarget,
  type SurfaceClickParams,
  type ViewerGestureState,
} from "./readerDomUtils";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  ReadingMode,
} from "./readerUtils";

const IMAGE_HOLD_MS = 320;
const TOUCH_EDITABLE_DELAY_MS = 260;
const TOUCH_LONG_PRESS_SELECT_MS = 420;
const PAGINATED_SWIPE_MIN_PX = 42;
const PAGINATED_SWIPE_MAX_MS = 600;
const PAGINATED_SWIPE_MAX_HOLD_MS = 220;
const PAGINATED_WHEEL_THRESHOLD = 50;
const PAGINATED_WHEEL_COOLDOWN_MS = 320;

export interface ReaderGesturesContext {
  viewerEl: HTMLDivElement;
  getViewerViewportHeight: () => number;
  isDestroyed: () => boolean;
  isClosingRef: { readonly current: boolean };
  themeRef: { readonly current: ShelfTheme };
  readingModeRef: { readonly current: ReadingMode };
  activeRenditionRef: { readonly current: any };
  activeContentsRef: { current: any };
  lastTapDocRef: { current: Document | null };
  lastTapViewportRef: { current: { x: number; y: number } | null };
  viewerGestureRef: { readonly current: ViewerGestureState };
  highlightGestureRef: { readonly current: HighlightGestureState };
  heldImageRef: { current: HeldImageState | null };
  imageJsScrollRef: { readonly current: ImageJsScrollState };
  scrollAnimTargetRef: { current: ScrollAnimTarget | null };
  suppressImageTapUntilRef: { current: number };
  lastImageDblOpenedAtRef: { current: number };
  hasCompletedInitialDisplayRef: { readonly current: boolean };
  hasUserInputRef: { current: boolean };
  isMouseDownRef: { current: boolean };
  isTouchSelectingRef: { current: boolean };
  lastSelectionChangeAtRef: { current: number };
  pendingHighlight: { current: { cfi: string; contents: any } | null };
  pendingSelectionRef: { current: { cfi: string; contents: any } | null };
  committedSelectionCfiRef: { current: string | null };
  dismissedSelectionOnPointerRef: { current: boolean };
  deleteMenuRef: { readonly current: DeleteMenuState | null };
  setSelectionText: (text: string) => void;
  setDeleteMenu: (menu: DeleteMenuState | null) => void;
  setContextCardAnchor: (anchor: ContextCardAnchor | null) => void;
  showSearchRef: { readonly current: boolean };
  showSidebarRef: { readonly current: boolean };
  noteModalRef: { readonly current: unknown };
  showKeybindsRef: { readonly current: boolean };
  clearPendingBarToggleTimer: () => void;
  clearSelectionCommitTimer: () => void;
  clearSelectionEmptyTimer: () => void;
  clearPointerSelectionDismissTimer: () => void;
  scheduleSelectionCommit: (
    doc: Document | null | undefined,
    contents: any,
  ) => void;
  scheduleSelectionEmptyCleanup: (doc: Document | null) => void;
  schedulePointerSelectionDismissReset: () => void;
  clearCustomSelection: (options?: {
    preserveNativeMouseEdge?: boolean;
  }) => void;
  hasCustomSelection: () => boolean;
  promoteTouchSelection: (
    doc: Document | null | undefined,
    contents: any,
  ) => boolean;
  startTouchSelectionDragFromRange: (
    doc: Document | null | undefined,
    contents: any,
    range: Range,
  ) => boolean;
  moveTouchSelectionDrag: (clientX: number, clientY: number) => void;
  endTouchSelectionDrag: () => boolean;
  cancelTouchSelectionDrag: () => void;
  isTouchSelectionDragActive: () => boolean;
  isCustomSelectionDragActive: () => boolean;
  updateNativeMouseSelectionDrag: (
    doc: Document | null | undefined,
    contents: any,
    clientX: number,
    clientY: number,
  ) => void;
  finishMouseSelectionDrag: (
    clientX?: number,
    clientY?: number,
    cancelled?: boolean,
  ) => "none" | "cancelled" | "finalized";
  abandonHighlightPreview: () => void;
  chapterOverscrollRef: {
    readonly current: {
      touchActive: boolean;
      touchLastY: number;
      touchPrevAtTop: boolean;
      touchPrevAtBottom: boolean;
      touchReadyToTrigger: boolean;
    };
  };
  resetChapterOverscrollRef: { readonly current: () => void };
  handleBoundaryWheelRef: { readonly current: (e: WheelEvent) => void };
  handleBoundaryTouchStartRef: { readonly current: (e: TouchEvent) => void };
  handleBoundaryTouchMoveRef: {
    readonly current: (e: TouchEvent, doc?: Document | null) => void;
  };
  handleBoundaryTouchEndRef: {
    readonly current: (cancelled?: boolean) => void;
  };
  handleSurfaceClickRef: {
    readonly current: (params: SurfaceClickParams) => void;
  };
  openImageElementRef: { readonly current: (el: Element) => boolean };
  onPaginatedTurnRef: { readonly current: (dir: "prev" | "next") => void };
}

interface PaginatedDragState {
  wheelAccum: number;
  wheelDirection: -1 | 0 | 1;
  wheelIdleTimer: ReturnType<typeof setTimeout> | null;
  wheelCooldownUntil: number;
  lastSwipeTurnAt: number;
}

const paginatedStateMap = new WeakMap<HTMLDivElement, PaginatedDragState>();

const getPaginatedState = (
  viewerEl: HTMLDivElement,
): PaginatedDragState => {
  let state = paginatedStateMap.get(viewerEl);
  if (!state) {
    state = {
      wheelAccum: 0,
      wheelDirection: 0,
      wheelIdleTimer: null,
      wheelCooldownUntil: 0,
      lastSwipeTurnAt: 0,
    };
    paginatedStateMap.set(viewerEl, state);
  }
  return state;
};

const findTouchById = (
  touches: TouchList | null | undefined,
  id: number | null,
): Touch | null => {
  if (!touches) return null;
  if (id === null) return touches[0] ?? null;
  for (let i = 0; i < touches.length; i++) {
    const item = touches[i];
    if (item.identifier === id) return item;
  }
  return null;
};

const enforcePin = (
  ctx: ReaderGesturesContext,
  doc: Document | null = ctx.lastTapDocRef.current,
): boolean => {
  if (ctx.readingModeRef.current !== "paginated") return false;
  return enforcePaginatedScrollPin(ctx.activeRenditionRef.current, doc);
};

const kickPinGuard = (
  ctx: ReaderGesturesContext,
  doc: Document | null = ctx.lastTapDocRef.current,
  durationMs = 500,
) => {
  if (ctx.readingModeRef.current !== "paginated") return;
  enforcePin(ctx, doc);
  kickPaginatedScrollGuard(
    ctx.activeRenditionRef.current,
    () => ctx.lastTapDocRef.current,
    () =>
      ctx.readingModeRef.current === "paginated" &&
      (ctx.highlightGestureRef.current.activeTouch ||
        ctx.viewerGestureRef.current.activeTouch ||
        ctx.isMouseDownRef.current),
    durationMs,
  );
};

const isOverlayOrCardBlockingTurn = (ctx: ReaderGesturesContext): boolean =>
  Boolean(
    ctx.showSearchRef.current ||
      ctx.showSidebarRef.current ||
      ctx.noteModalRef.current ||
      ctx.showKeybindsRef.current ||
      ctx.pendingHighlight.current ||
      ctx.deleteMenuRef.current,
  );

const handlePaginatedWheel = (
  ctx: ReaderGesturesContext,
  e: WheelEvent,
) => {
  if (ctx.readingModeRef.current !== "paginated") return;
  if (isOverlayOrCardBlockingTurn(ctx)) return;

  const multiplier =
    e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * multiplier;
  const dy = e.deltaY * multiplier;
  const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
  if (!Number.isFinite(delta) || Math.abs(delta) < 4) return;

  const pState = getPaginatedState(ctx.viewerEl);
  const now = Date.now();
  if (now < pState.wheelCooldownUntil) return;

  const dir: -1 | 1 = delta > 0 ? 1 : -1;
  if (pState.wheelDirection !== dir) {
    pState.wheelAccum = 0;
    pState.wheelDirection = dir;
  }
  pState.wheelAccum += delta;

  if (pState.wheelIdleTimer) {
    clearTimeout(pState.wheelIdleTimer);
  }
  pState.wheelIdleTimer = setTimeout(() => {
    pState.wheelIdleTimer = null;
    pState.wheelAccum = 0;
    pState.wheelDirection = 0;
  }, 180);

  if (Math.abs(pState.wheelAccum) >= PAGINATED_WHEEL_THRESHOLD) {
    pState.wheelAccum = 0;
    pState.wheelDirection = 0;
    if (pState.wheelIdleTimer) {
      clearTimeout(pState.wheelIdleTimer);
      pState.wheelIdleTimer = null;
    }
    pState.wheelCooldownUntil = now + PAGINATED_WHEEL_COOLDOWN_MS;
    ctx.clearPendingBarToggleTimer();
    ctx.onPaginatedTurnRef.current(dir > 0 ? "next" : "prev");
  }
};

const finishMouseUpGesture = (
  ctx: ReaderGesturesContext,
  targetDoc: Document | null = ctx.lastTapDocRef.current,
  targetContents: any = ctx.activeContentsRef.current,
  viewportX?: number,
  viewportY?: number,
) => {
  const g = ctx.highlightGestureRef.current;
  if (g.mouseDownAt > 0) {
    g.lastMouseHoldMs = Date.now() - g.mouseDownAt;
    g.mouseDownAt = 0;
  }
  if (!ctx.isMouseDownRef.current) return;
  ctx.isMouseDownRef.current = false;
  const dragResult = ctx.finishMouseSelectionDrag(viewportX, viewportY);
  kickPinGuard(ctx, targetDoc, 450);
  if (dragResult === "finalized") {
    return;
  }
  const sel = targetDoc?.defaultView?.getSelection();
  const selText = sel && !sel.isCollapsed ? sel.toString().trim() : "";
  if (targetDoc && targetContents && sel && !sel.isCollapsed && selText) {
    ctx.dismissedSelectionOnPointerRef.current = false;
    ctx.clearPointerSelectionDismissTimer();
    ctx.scheduleSelectionCommit(targetDoc, targetContents);
    return;
  }
  ctx.scheduleSelectionEmptyCleanup(targetDoc);
  ctx.schedulePointerSelectionDismissReset();
};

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

export const registerDocContentHooks = (
  newRendition: any,
  ctx: ReaderGesturesContext,
) => {
  newRendition.hooks.content.register((contents: any) => {
    const doc = contents.document as Document;
    const docWin = doc.defaultView;
    const body = doc.body;
    const pState = getPaginatedState(ctx.viewerEl);
    ctx.activeContentsRef.current = contents;
    ctx.lastTapDocRef.current = doc;
    // Measure alignment before theme mutates attributes and injects styles
    applyDefaultAlignmentToDocument(doc);
    applyThemeToDocument(doc, ctx.themeRef.current);
    suppressImageOnlyLinkNavigation(doc);

    let lastExpandedHeight = 0;
    let expandRafId: number | null = null;
    const scheduleMediaExpand = () => {
      if (ctx.isDestroyed() || !doc.body) return;
      const win = doc.defaultView || window;
      if (expandRafId !== null) {
        win.cancelAnimationFrame(expandRafId);
      }
      expandRafId = win.requestAnimationFrame(() => {
        expandRafId = null;
        if (ctx.isDestroyed() || !doc.body) return;
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        if (ctx.readingModeRef.current !== "scrolled") {
          return;
        }
        const currHeight = doc.documentElement?.scrollHeight ?? 0;
        const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
        const frameHeight = frameEl?.clientHeight ?? 0;
        if (
          currHeight > 0 &&
          (currHeight !== lastExpandedHeight ||
            Math.abs(currHeight - frameHeight) > 2)
        ) {
          lastExpandedHeight = currHeight;
          try {
            contents?.expand?.();
          } catch {
            // Ignore if view was destroyed
          }
        }
      });
    };

    applyMediaFixToDocument(
      doc,
      ctx.getViewerViewportHeight(),
      ctx.readingModeRef.current,
    );
    scheduleMediaExpand();

    if (
      typeof contents?.addStylesheetRules === "function" &&
      !contents.__lytPatchedAddStylesheetRules
    ) {
      const origAddStylesheetRules = contents.addStylesheetRules.bind(contents);
      contents.__lytPatchedAddStylesheetRules = true;
      contents.addStylesheetRules = (...args: any[]) => {
        const result = origAddStylesheetRules(...args);
        invalidateDocLayoutCache(doc);
        if (
          ctx.readingModeRef.current === "scrolled" &&
          stripEpubjsMediaConstraints(doc)
        ) {
          scheduleMediaExpand();
        }
        return result;
      };
    }

    const handleMediaResourceLoad = (e: Event) => {
      const targetName = (e.target as Element | null)?.nodeName?.toLowerCase();
      if (
        targetName === "img" ||
        targetName === "image" ||
        targetName === "link" ||
        targetName === "svg"
      ) {
        if (targetName === "link" || targetName === "svg") {
          invalidateDocLayoutCache(doc);
        }
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        scheduleMediaExpand();
      }
    };
    doc.addEventListener("load", handleMediaResourceLoad, true);

    const isOwnReaderStyleNode = (node: Node): boolean =>
      node.nodeType === 1 &&
      ((node as Element).id?.startsWith("lyt-reader-") ?? false);

    let headObserver: MutationObserver | null = null;
    if (doc.head && typeof MutationObserver !== "undefined") {
      headObserver = new MutationObserver((mutations) => {
        const hasRelevantMutation = mutations.some((m) => {
          for (let i = 0; i < m.addedNodes.length; i++) {
            if (!isOwnReaderStyleNode(m.addedNodes[i])) return true;
          }
          for (let i = 0; i < m.removedNodes.length; i++) {
            if (!isOwnReaderStyleNode(m.removedNodes[i])) return true;
          }
          return false;
        });
        if (!hasRelevantMutation) return;
        invalidateDocLayoutCache(doc);
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        scheduleMediaExpand();
      });
      headObserver.observe(doc.head, { childList: true });
    }

    if (body) {
      body.setAttribute("tabindex", "-1");
      body.setAttribute("contenteditable", "false");
      body.setAttribute("inputmode", "none");
      body.setAttribute("spellcheck", "false");
      body.setAttribute("data-reader-content", "true");
    }

    let touchEditableTimer: ReturnType<typeof setTimeout> | null = null;
    let touchLongPressTimer: ReturnType<typeof setTimeout> | null = null;
    const clearTouchEditableTimer = () => {
      if (touchEditableTimer !== null) {
        clearTimeout(touchEditableTimer);
        touchEditableTimer = null;
      }
    };
    const clearTouchLongPressTimer = () => {
      if (touchLongPressTimer !== null) {
        clearTimeout(touchLongPressTimer);
        touchLongPressTimer = null;
      }
    };
    const hasActiveDocSelection = (): boolean => {
      const sel = doc.defaultView?.getSelection();
      return Boolean(sel && !sel.isCollapsed && sel.toString().trim());
    };
    const setBodyEditable = (editable: boolean) => {
      if (!doc.body) return;
      const next = editable ? "true" : "false";
      if (doc.body.getAttribute("contenteditable") !== next) {
        doc.body.setAttribute("contenteditable", next);
      }
    };

    const preventDefault = (e: Event) => {
      e.preventDefault();
    };
    doc.addEventListener("beforeinput", preventDefault);
    doc.addEventListener("paste", preventDefault);
    doc.addEventListener("cut", preventDefault);
    doc.addEventListener("drop", preventDefault);
    doc.addEventListener("dragstart", preventDefault);
    doc.addEventListener("contextmenu", preventDefault);

    let docSwipe: {
      active: boolean;
      touchId: number | null;
      startX: number;
      startY: number;
      startTime: number;
      firstMoveAt: number;
      hadSelectionAtStart: boolean;
      selectionSeenDuringTouch: boolean;
    } = {
      active: false,
      touchId: null,
      startX: 0,
      startY: 0,
      startTime: 0,
      firstMoveAt: 0,
      hadSelectionAtStart: false,
      selectionSeenDuringTouch: false,
    };

    const recordTapCoords = (e: MouseEvent | TouchEvent) => {
      const touch =
        "touches" in e && e.touches?.length
          ? e.touches[0]
          : "changedTouches" in e && e.changedTouches?.length
            ? e.changedTouches[0]
            : null;
      const cx = touch ? touch.clientX : (e as MouseEvent).clientX;
      const cy = touch ? touch.clientY : (e as MouseEvent).clientY;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
      const iframeRect = doc.defaultView?.frameElement?.getBoundingClientRect();
      ctx.lastTapViewportRef.current = {
        x: (iframeRect?.left ?? 0) + cx,
        y: (iframeRect?.top ?? 0) + cy,
      };
    };

    const handleTouchStart = (e: TouchEvent) => {
      clearTouchEditableTimer();
      clearTouchLongPressTimer();
      if (ctx.isTouchSelectionDragActive()) {
        ctx.cancelTouchSelectionDrag();
        setBodyEditable(false);
      }
      stopImageScrollMomentum(ctx.imageJsScrollRef.current);
      ctx.scrollAnimTargetRef.current = null;
      ctx.clearPendingBarToggleTimer();
      kickPinGuard(ctx, doc, 600);

      if (ctx.heldImageRef.current?.ready && e.touches.length > 1) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      clearHeldImageState(ctx.heldImageRef);
      ctx.imageJsScrollRef.current.active = false;
      ctx.imageJsScrollRef.current.touchId = null;
      ctx.imageJsScrollRef.current.boundaryStarted = false;
      ctx.imageJsScrollRef.current.samples = [];

      recordTapCoords(e);
      ctx.lastTapDocRef.current = doc;
      ctx.activeContentsRef.current = contents;
      ctx.isMouseDownRef.current = false;
      ctx.isTouchSelectingRef.current = true;
      ctx.clearSelectionCommitTimer();
      const g = ctx.highlightGestureRef.current;
      if (e.touches.length > 1) {
        g.movedOrScrolled = true;
        docSwipe.active = false;
        if (!hasActiveDocSelection()) {
          setBodyEditable(false);
        }
        ctx.handleBoundaryTouchStartRef.current(e);
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      const scroll = getScrollOffsets(ctx.viewerEl, doc);
      g.activeTouch = true;
      g.startX = t.screenX;
      g.startY = t.screenY;
      g.startScrollTop = scroll.top;
      g.startScrollLeft = scroll.left;
      g.movedOrScrolled = false;
      g.touchStartAt = Date.now();
      g.lastTouchHoldMs = 0;

      if (ctx.readingModeRef.current === "paginated") {
        const currentSel = doc.defaultView?.getSelection();
        docSwipe = {
          active: true,
          touchId: t.identifier,
          startX: t.screenX,
          startY: t.screenY,
          startTime: Date.now(),
          firstMoveAt: 0,
          hadSelectionAtStart: Boolean(
            currentSel && !currentSel.isCollapsed && currentSel.toString().trim(),
          ),
          selectionSeenDuringTouch: false,
        };
      } else {
        docSwipe.active = false;
      }

      ctx.handleBoundaryTouchStartRef.current(e);

      const imgTarget = getImageTarget(e.target);
      const isOverlayOpen = Boolean(
        ctx.showSearchRef.current ||
          ctx.showSidebarRef.current ||
          ctx.noteModalRef.current ||
          ctx.showKeybindsRef.current,
      );
      const rawTarget = e.target as Node | null;
      const targetEl =
        rawTarget?.nodeType === 1
          ? (rawTarget as Element)
          : rawTarget?.parentElement;
      const isLinkTarget = Boolean(targetEl?.closest?.("a[href]"));

      if (imgTarget && !isOverlayOpen) {
        clearTouchEditableTimer();
        setBodyEditable(false);
        const touchId = t.identifier;
        let bodyEl: HTMLElement | null = null;
        let prevBodyContentEditable: string | null = null;
        if (doc.body && doc.body.hasAttribute("contenteditable")) {
          bodyEl = doc.body;
          prevBodyContentEditable = doc.body.getAttribute("contenteditable");
          doc.body.setAttribute("contenteditable", "false");
        }

        const prevTransition = imgTarget.style.transition;
        const prevTransform = imgTarget.style.transform;
        const prevOpacity = imgTarget.style.opacity;
        const timer = setTimeout(() => {
          const held = ctx.heldImageRef.current;
          if (
            !held ||
            held.el !== imgTarget ||
            !ctx.highlightGestureRef.current.activeTouch ||
            ctx.highlightGestureRef.current.movedOrScrolled ||
            ctx.imageJsScrollRef.current.active
          ) {
            return;
          }
          held.ready = true;
          docSwipe.active = false;
          held.scrollLock = lockScrollForHeldImage(
            ctx.viewerEl,
            ctx.activeContentsRef.current,
            doc,
            imgTarget,
          );
          imgTarget.style.transition =
            "transform 140ms ease, opacity 140ms ease";
          imgTarget.style.transform = "scale(0.97)";
          imgTarget.style.opacity = "0.8";
          try {
            navigator.vibrate?.(12);
          } catch {
            // Ignore if vibrate not supported
          }
          doc.defaultView?.getSelection()?.removeAllRanges();
        }, IMAGE_HOLD_MS);

        ctx.heldImageRef.current = {
          el: imgTarget,
          touchId,
          prevTransition,
          prevTransform,
          prevOpacity,
          bodyEl,
          prevBodyContentEditable,
          ready: false,
          timer,
          scrollLock: null,
        };
      } else if (!imgTarget && !isLinkTarget && !isOverlayOpen) {
        const startClientX = t.clientX;
        const startClientY = t.clientY;
        touchEditableTimer = setTimeout(() => {
          touchEditableTimer = null;
          if (
            ctx.isDestroyed() ||
            !ctx.highlightGestureRef.current.activeTouch ||
            ctx.highlightGestureRef.current.movedOrScrolled ||
            ctx.heldImageRef.current ||
            ctx.imageJsScrollRef.current.active
          ) {
            return;
          }
          setBodyEditable(true);
        }, TOUCH_EDITABLE_DELAY_MS);
        touchLongPressTimer = setTimeout(() => {
          touchLongPressTimer = null;
          const gest = ctx.highlightGestureRef.current;
          if (
            ctx.isDestroyed() ||
            !gest.activeTouch ||
            gest.movedOrScrolled ||
            ctx.heldImageRef.current ||
            ctx.imageJsScrollRef.current.active ||
            ctx.isTouchSelectionDragActive()
          ) {
            return;
          }
          const wordRange = getWordRangeAtPoint(
            doc,
            startClientX,
            startClientY,
          );
          if (!wordRange) return;
          if (ctx.startTouchSelectionDragFromRange(doc, contents, wordRange)) {
            clearTouchEditableTimer();
            setBodyEditable(false);
            doc.defaultView?.getSelection()?.removeAllRanges();
          }
        }, TOUCH_LONG_PRESS_SELECT_MS);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      enforcePin(ctx, doc);
      const held = ctx.heldImageRef.current;
      if (held?.ready) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      if (ctx.isTouchSelectionDragActive()) {
        const t = e.touches[0] ?? e.changedTouches?.[0];
        if (t) {
          const iframeRect =
            doc.defaultView?.frameElement?.getBoundingClientRect();
          ctx.moveTouchSelectionDrag(
            (iframeRect?.left ?? 0) + t.clientX,
            (iframeRect?.top ?? 0) + t.clientY,
          );
        }
        if (e.cancelable) {
          e.preventDefault();
        }
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        const dragG = ctx.highlightGestureRef.current;
        dragG.movedOrScrolled = true;
        if (ctx.hasCompletedInitialDisplayRef.current) {
          ctx.hasUserInputRef.current = true;
        }
        return;
      }

      if (ctx.readingModeRef.current === "paginated") {
        if (e.touches.length > 1) {
          docSwipe.active = false;
        } else {
          const currentSel = doc.defaultView?.getSelection();
          if (
            (currentSel && !currentSel.isCollapsed && currentSel.toString().trim()) ||
            ctx.lastSelectionChangeAtRef.current >= docSwipe.startTime
          ) {
            docSwipe.selectionSeenDuringTouch = true;
            docSwipe.active = false;
          } else if (docSwipe.active) {
            const swTouch =
              (docSwipe.touchId !== null
                ? findTouchById(e.touches, docSwipe.touchId)
                : null) || e.touches[0];
            if (
              swTouch &&
              Math.hypot(
                swTouch.screenX - docSwipe.startX,
                swTouch.screenY - docSwipe.startY,
              ) > 10
            ) {
              const now = Date.now();
              if (docSwipe.firstMoveAt === 0) {
                docSwipe.firstMoveAt = now;
              }
              if (docSwipe.firstMoveAt - docSwipe.startTime > PAGINATED_SWIPE_MAX_HOLD_MS) {
                docSwipe.active = false;
              }
            }
          }
        }
      }

      const jsScroll = ctx.imageJsScrollRef.current;
      if (jsScroll.active && jsScroll.touchId !== null) {
        const touch = findTouchById(e.touches, jsScroll.touchId);
        if (!touch) return;
        if (e.cancelable) {
          e.preventDefault();
        }
        const currY = touch.screenY;
        const dy = jsScroll.lastScreenY - currY;
        jsScroll.lastScreenY = currY;
        const now = Date.now();
        jsScroll.samples.push({ y: currY, t: now });
        if (jsScroll.samples.length > 8) {
          jsScroll.samples.shift();
        }

        if (Math.abs(dy) >= 0.5) {
          const res = applyVerticalScrollDelta(
            ctx.viewerEl,
            ctx.activeContentsRef.current,
            doc,
            dy,
          );
          if (
            Math.abs(res.remaining) > 0.5 &&
            (res.isAtTop || res.isAtBottom)
          ) {
            if (!jsScroll.boundaryStarted) {
              jsScroll.boundaryStarted = true;
              ctx.chapterOverscrollRef.current.touchActive = true;
              ctx.chapterOverscrollRef.current.touchReadyToTrigger = false;
              ctx.chapterOverscrollRef.current.touchLastY = currY + dy;
              ctx.chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
              ctx.chapterOverscrollRef.current.touchPrevAtBottom =
                res.isAtBottom;
            }
            ctx.handleBoundaryTouchMoveRef.current(e, doc);
          } else if (jsScroll.boundaryStarted) {
            jsScroll.boundaryStarted = false;
            ctx.chapterOverscrollRef.current.touchActive = false;
            ctx.resetChapterOverscrollRef.current();
          }
        }
        return;
      }

      const g = ctx.highlightGestureRef.current;
      if (g.activeTouch) {
        if (e.touches.length > 1) {
          g.movedOrScrolled = true;
          clearTouchEditableTimer();
          clearTouchLongPressTimer();
          if (!hasActiveDocSelection()) {
            setBodyEditable(false);
          }
          clearHeldImageState(ctx.heldImageRef);
        } else {
          const t =
            (held
              ? findTouchById(e.touches, held.touchId)
              : null) ||
            e.touches[0] ||
            e.changedTouches?.[0];
          const moveSlop = held ? 16 : 10;
          const dist =
            t && Number.isFinite(t.screenX) && Number.isFinite(t.screenY)
              ? Math.hypot(t.screenX - g.startX, t.screenY - g.startY)
              : 0;
          if (dist > moveSlop) {
            g.movedOrScrolled = true;
            clearTouchEditableTimer();
            clearTouchLongPressTimer();
            if (!hasActiveDocSelection()) {
              setBodyEditable(false);
            }
            if (ctx.hasCompletedInitialDisplayRef.current) {
              ctx.hasUserInputRef.current = true;
            }
            if (held && t) {
              const absDx = Math.abs(t.screenX - g.startX);
              const absDy = Math.abs(t.screenY - g.startY);
              clearHeldImageState(ctx.heldImageRef);
              if (
                ctx.readingModeRef.current === "scrolled" &&
                absDy >= absDx * 0.75
              ) {
                jsScroll.active = true;
                jsScroll.touchId = t.identifier;
                jsScroll.lastScreenY = t.screenY;
                jsScroll.samples = [{ y: t.screenY, t: Date.now() }];
                jsScroll.boundaryStarted = false;
                const initialDy = g.startY - t.screenY;
                if (e.cancelable) {
                  e.preventDefault();
                }
                const res = applyVerticalScrollDelta(
                  ctx.viewerEl,
                  ctx.activeContentsRef.current,
                  doc,
                  initialDy,
                );
                if (
                  Math.abs(res.remaining) > 0.5 &&
                  (res.isAtTop || res.isAtBottom)
                ) {
                  jsScroll.boundaryStarted = true;
                  ctx.chapterOverscrollRef.current.touchActive = true;
                  ctx.chapterOverscrollRef.current.touchReadyToTrigger = false;
                  ctx.chapterOverscrollRef.current.touchLastY = t.screenY;
                  ctx.chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
                  ctx.chapterOverscrollRef.current.touchPrevAtBottom =
                    res.isAtBottom;
                }
                return;
              }
            } else {
              clearHeldImageState(ctx.heldImageRef);
            }
          } else if (!held) {
            const scroll = getScrollOffsets(ctx.viewerEl, doc);
            if (
              Math.abs(scroll.top - g.startScrollTop) > 2 ||
              Math.abs(scroll.left - g.startScrollLeft) > 2
            ) {
              g.movedOrScrolled = true;
              clearTouchEditableTimer();
              clearTouchLongPressTimer();
              if (!hasActiveDocSelection()) {
                setBodyEditable(false);
              }
              if (ctx.hasCompletedInitialDisplayRef.current) {
                ctx.hasUserInputRef.current = true;
              }
            }
          }
        }
      }
      ctx.handleBoundaryTouchMoveRef.current(e, doc);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      enforcePin(ctx, doc);
      const g = ctx.highlightGestureRef.current;
      const heldAtEnd = ctx.heldImageRef.current;
      const isHeldImageReady = Boolean(heldAtEnd?.ready);
      const heldTouchEnded =
        !heldAtEnd ||
        e.touches.length === 0 ||
        findTouchById(e.changedTouches, heldAtEnd.touchId) !== null;

      if (isHeldImageReady && !heldTouchEnded) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      if (ctx.isTouchSelectionDragActive()) {
        if (e.touches.length > 0) return;
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        const now = Date.now();
        g.activeTouch = false;
        g.lastTouchEndAt = now;
        g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
        g.touchStartAt = 0;
        g.movedOrScrolled = true;
        docSwipe.active = false;
        docSwipe.selectionSeenDuringTouch = true;
        setBodyEditable(false);
        const finalized = ctx.endTouchSelectionDrag();
        kickPinGuard(ctx, doc, 500);
        if (e.cancelable) {
          e.preventDefault();
        }
        if (finalized) {
          ctx.suppressImageTapUntilRef.current = now + 450;
        }
        ctx.handleBoundaryTouchEndRef.current(false);
        return;
      }

      const jsScroll = ctx.imageJsScrollRef.current;
      if (jsScroll.active) {
        const jsScrollEnded =
          e.touches.length === 0 ||
          findTouchById(e.changedTouches, jsScroll.touchId) !== null;
        if (jsScrollEnded) {
          const now = Date.now();
          const recent = jsScroll.samples.filter((s) => now - s.t <= 110);
          if (recent.length >= 2 && !jsScroll.boundaryStarted) {
            const first = recent[0];
            const last = recent[recent.length - 1];
            const dt = last.t - first.t;
            if (dt >= 12) {
              let velocity = ((first.y - last.y) / dt) * 16;
              if (Math.abs(velocity) > 1.5) {
                velocity = Math.max(-45, Math.min(45, velocity));
                const step = () => {
                  if (
                    ctx.isDestroyed() ||
                    ctx.isClosingRef.current ||
                    Math.abs(velocity) < 0.4
                  ) {
                    jsScroll.momentumRafId = null;
                    return;
                  }
                  const res = applyVerticalScrollDelta(
                    ctx.viewerEl,
                    ctx.activeContentsRef.current,
                    doc,
                    velocity,
                  );
                  if (Math.abs(res.scrolled) < 0.3) {
                    jsScroll.momentumRafId = null;
                    return;
                  }
                  velocity *= 0.94;
                  jsScroll.momentumRafId = requestAnimationFrame(step);
                };
                jsScroll.momentumRafId = requestAnimationFrame(step);
              }
            }
          }
          const hadBoundary = jsScroll.boundaryStarted;
          jsScroll.active = false;
          jsScroll.touchId = null;
          jsScroll.samples = [];
          jsScroll.boundaryStarted = false;
          g.activeTouch = false;
          g.lastTouchEndAt = now;
          g.touchStartAt = 0;
          clearTouchEditableTimer();
          clearTouchLongPressTimer();
          if (!hasActiveDocSelection()) {
            setBodyEditable(false);
          }
          ctx.suppressImageTapUntilRef.current = now + 400;
          if (e.cancelable) {
            e.preventDefault();
          }
          ctx.handleBoundaryTouchEndRef.current(!hadBoundary);
        }
        return;
      }

      if (!isHeldImageReady) {
        const t =
          (heldAtEnd
            ? findTouchById(e.changedTouches, heldAtEnd.touchId)
            : null) || e.changedTouches?.[0];
        const moveSlop = heldAtEnd ? 16 : 10;
        if (
          g.activeTouch &&
          t &&
          Number.isFinite(t.screenX) &&
          Number.isFinite(t.screenY) &&
          Math.hypot(t.screenX - g.startX, t.screenY - g.startY) > moveSlop
        ) {
          g.movedOrScrolled = true;
        }
        if (!heldAtEnd) {
          const scroll = getScrollOffsets(ctx.viewerEl, doc);
          if (
            g.activeTouch &&
            (Math.abs(scroll.top - g.startScrollTop) > 2 ||
              Math.abs(scroll.left - g.startScrollLeft) > 2)
          ) {
            g.movedOrScrolled = true;
          }
        }
      }

      if (e.touches.length === 0 || (isHeldImageReady && heldTouchEnded)) {
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        g.activeTouch = false;
        const now = Date.now();
        g.lastTouchEndAt = now;
        g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
        g.touchStartAt = 0;
        kickPinGuard(ctx, doc, 500);

        const held = ctx.heldImageRef.current;
        const shouldOpenHeldImage = Boolean(
          held &&
            (held.ready ||
              (!g.movedOrScrolled && g.lastTouchHoldMs >= IMAGE_HOLD_MS)),
        );
        const targetImgEl = held?.el ?? null;
        clearHeldImageState(ctx.heldImageRef);

        if (shouldOpenHeldImage && targetImgEl) {
          setBodyEditable(false);
          docSwipe.active = false;
          if (e.cancelable) {
            e.preventDefault();
          }
          ctx.suppressImageTapUntilRef.current = now + 600;
          ctx.clearPendingBarToggleTimer();
          ctx.clearSelectionCommitTimer();
          doc.defaultView?.getSelection()?.removeAllRanges();
          ctx.openImageElementRef.current(targetImgEl);
        } else {
          const sel = doc.defaultView?.getSelection();
          const hasSelectionNow = Boolean(
            sel && !sel.isCollapsed && sel.toString().trim(),
          );
          const isQuickTap =
            !g.movedOrScrolled && g.lastTouchHoldMs < TOUCH_EDITABLE_DELAY_MS;
          if (!hasSelectionNow || isQuickTap) {
            setBodyEditable(false);
          }

          const swipeTouch =
            (docSwipe.touchId !== null
              ? findTouchById(e.changedTouches, docSwipe.touchId)
              : null) || e.changedTouches?.[0];

          const holdBeforeMove =
            (docSwipe.firstMoveAt > 0 ? docSwipe.firstMoveAt : now) -
            docSwipe.startTime;

          if (
            ctx.readingModeRef.current === "paginated" &&
            docSwipe.active &&
            !docSwipe.hadSelectionAtStart &&
            !docSwipe.selectionSeenDuringTouch &&
            ctx.lastSelectionChangeAtRef.current < docSwipe.startTime &&
            !hasSelectionNow &&
            !isOverlayOrCardBlockingTurn(ctx) &&
            swipeTouch
          ) {
            const dx = swipeTouch.screenX - docSwipe.startX;
            const dy = swipeTouch.screenY - docSwipe.startY;
            const dt = now - docSwipe.startTime;
            if (
              holdBeforeMove <= PAGINATED_SWIPE_MAX_HOLD_MS &&
              Math.abs(dx) >= PAGINATED_SWIPE_MIN_PX &&
              Math.abs(dx) > Math.abs(dy) * 1.25 &&
              dt <= PAGINATED_SWIPE_MAX_MS &&
              now - pState.lastSwipeTurnAt > 180
            ) {
              pState.lastSwipeTurnAt = now;
              g.movedOrScrolled = true;
              ctx.suppressImageTapUntilRef.current = now + 350;
              ctx.clearPendingBarToggleTimer();
              ctx.clearSelectionCommitTimer();
              ctx.onPaginatedTurnRef.current(dx < 0 ? "next" : "prev");
            }
          }
          docSwipe.active = false;

          if (hasSelectionNow) {
            ctx.scheduleSelectionCommit(doc, contents);
          }
        }
        ctx.handleBoundaryTouchEndRef.current(isHeldImageReady);
      }
    };

    const handleTouchCancel = (e: TouchEvent) => {
      const held = ctx.heldImageRef.current;
      if (held?.ready) {
        const canceledHeldTouch =
          findTouchById(e.changedTouches, held.touchId) !== null;
        if (!canceledHeldTouch && e.touches.length > 0) {
          return;
        }
      }
      clearTouchEditableTimer();
      clearTouchLongPressTimer();
      if (ctx.isTouchSelectionDragActive()) {
        ctx.cancelTouchSelectionDrag();
      }
      docSwipe.active = false;
      kickPinGuard(ctx, doc, 1500);
      const jsScroll = ctx.imageJsScrollRef.current;
      jsScroll.active = false;
      jsScroll.touchId = null;
      jsScroll.samples = [];
      jsScroll.boundaryStarted = false;
      const g = ctx.highlightGestureRef.current;
      g.activeTouch = false;
      g.movedOrScrolled = true;
      g.lastTouchEndAt = Date.now();
      g.touchStartAt = 0;
      g.lastTouchHoldMs = 9999;
      ctx.isMouseDownRef.current = false;
      ctx.clearSelectionCommitTimer();
      clearHeldImageState(ctx.heldImageRef);
      if (!hasActiveDocSelection()) {
        setBodyEditable(false);
      }
      ctx.handleBoundaryTouchEndRef.current(true);
    };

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
          touchEditableTimer === null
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

    if (typeof contents?.on === "function") {
      contents.on("unload", () => {
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        if (ctx.isTouchSelectionDragActive()) {
          ctx.cancelTouchSelectionDrag();
        }
        if (expandRafId !== null) {
          (doc.defaultView || window).cancelAnimationFrame(expandRafId);
          expandRafId = null;
        }
        doc.removeEventListener("load", handleMediaResourceLoad, true);
        doc.removeEventListener("focusin", handleDocFocusIn, true);
        docWin?.removeEventListener("scroll", handleDocScroll, true);
        headObserver?.disconnect();
        headObserver = null;
      });
    }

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
  });
};