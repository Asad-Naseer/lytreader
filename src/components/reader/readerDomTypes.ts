export type HeldImageScrollLock = {
  targets: Array<{
    el: HTMLElement;
    prevOverflowY: string;
    prevTouchAction: string;
    prevOverscrollBehaviorY: string;
    scrollTop: number;
    scrollLeft: number;
  }>;
  docWin: Window | null;
  docScrollX: number;
  docScrollY: number;
};

export interface HeldImageState {
  el: HTMLElement;
  touchId: number;
  prevTransition: string;
  prevTransform: string;
  prevOpacity: string;
  bodyEl: HTMLElement | null;
  prevBodyContentEditable: string | null;
  ready: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  scrollLock: HeldImageScrollLock | null;
}

export interface ImageJsScrollState {
  active: boolean;
  touchId: number | null;
  lastScreenY: number;
  samples: Array<{ y: number; t: number }>;
  momentumRafId: number | null;
  boundaryStarted: boolean;
}

export interface HighlightGestureState {
  activeTouch: boolean;
  startX: number;
  startY: number;
  startScrollTop: number;
  startScrollLeft: number;
  movedOrScrolled: boolean;
  pointerStartX: number;
  pointerStartY: number;
  pointerMoved: boolean;
  lastTouchEndAt: number;
  touchStartAt: number;
  lastTouchHoldMs: number;
  mouseDownAt: number;
  lastMouseHoldMs: number;
}

export interface ViewerGestureState {
  activeTouch: boolean;
  startX: number;
  startY: number;
  touchMoved: boolean;
  lastTouchEndAt: number;
  pointerStartX: number;
  pointerStartY: number;
  pointerMoved: boolean;
}

export interface SurfaceClickParams {
  clientX: number;
  clientY: number;
  viewerRelativeX: number;
  detail: number;
  button: number;
  target: EventTarget | null;
  clickDoc: Document | null;
  isTouch: boolean;
}

export interface ScrollAnimTarget {
  el: Element | Window;
  targetTop: number;
  setAt: number;
}

export const createInitialHighlightGestureState = (): HighlightGestureState => ({
  activeTouch: false,
  startX: 0,
  startY: 0,
  startScrollTop: 0,
  startScrollLeft: 0,
  movedOrScrolled: false,
  pointerStartX: 0,
  pointerStartY: 0,
  pointerMoved: false,
  lastTouchEndAt: 0,
  touchStartAt: 0,
  lastTouchHoldMs: 0,
  mouseDownAt: 0,
  lastMouseHoldMs: 0,
});

export const createInitialViewerGestureState = (): ViewerGestureState => ({
  activeTouch: false,
  startX: 0,
  startY: 0,
  touchMoved: false,
  lastTouchEndAt: 0,
  pointerStartX: 0,
  pointerStartY: 0,
  pointerMoved: false,
});

export const createInitialImageJsScrollState = (): ImageJsScrollState => ({
  active: false,
  touchId: null,
  lastScreenY: 0,
  samples: [],
  momentumRafId: null,
  boundaryStarted: false,
});

