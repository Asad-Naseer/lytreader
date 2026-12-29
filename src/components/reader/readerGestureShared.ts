import {
  enforcePaginatedScrollPin,
  kickPaginatedScrollGuard,
} from "./readerPaginationFix";
import type { ShelfTheme } from "../../theme";
import type {
  HeldImageState,
  HighlightGestureState,
  ImageJsScrollState,
  ScrollAnimTarget,
  SurfaceClickParams,
  ViewerGestureState,
} from "./readerDomTypes";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  ReadingMode,
} from "./readerUtils";

export const IMAGE_HOLD_MS = 320;
export const TOUCH_EDITABLE_DELAY_MS = 260;
export const TOUCH_LONG_PRESS_SELECT_MS = 420;
export const PAGINATED_SWIPE_MIN_PX = 42;
export const PAGINATED_SWIPE_MAX_MS = 600;
export const PAGINATED_SWIPE_MAX_HOLD_MS = 220;
export const PAGINATED_WHEEL_THRESHOLD = 50;
export const PAGINATED_WHEEL_COOLDOWN_MS = 320;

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

export interface PaginatedDragState {
  wheelAccum: number;
  wheelDirection: -1 | 0 | 1;
  wheelIdleTimer: ReturnType<typeof setTimeout> | null;
  wheelCooldownUntil: number;
  lastSwipeTurnAt: number;
}

const paginatedStateMap = new WeakMap<HTMLDivElement, PaginatedDragState>();

export const getPaginatedState = (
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

export const findTouchById = (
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

export const enforcePin = (
  ctx: ReaderGesturesContext,
  doc: Document | null = ctx.lastTapDocRef.current,
): boolean => {
  if (ctx.readingModeRef.current !== "paginated") return false;
  return enforcePaginatedScrollPin(ctx.activeRenditionRef.current, doc);
};

export const kickPinGuard = (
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

export const isOverlayOrCardBlockingTurn = (ctx: ReaderGesturesContext): boolean =>
  Boolean(
    ctx.showSearchRef.current ||
      ctx.showSidebarRef.current ||
      ctx.noteModalRef.current ||
      ctx.showKeybindsRef.current ||
      ctx.pendingHighlight.current ||
      ctx.deleteMenuRef.current,
  );

export const handlePaginatedWheel = (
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

export const finishMouseUpGesture = (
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

