import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface FloatingBarPosition {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  isTouch: boolean;
  startClientX: number;
  startClientY: number;
  startBarX: number;
  startBarY: number;
  hasMoved: boolean;
  buttonEl: HTMLButtonElement | null;
  hasPointerCapture: boolean;
}

interface TouchFlowState {
  active: boolean;
  sawTouchStart: boolean;
  touchEnded: boolean;
  pointerEnded: boolean;
  suppressNextTouchEnd: boolean;
  pendingButton: HTMLButtonElement | null;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
}

interface UseDraggableFloatingBarOptions {
  isMovable?: boolean;
  allowButtonDrag?: boolean;
  bottomMargin?: number;
  reclampKey?: unknown;
  initialPosition?: FloatingBarPosition | null;
  onPositionChange?: (position: FloatingBarPosition | null) => void;
}

const EDGE_MARGIN = 12;
const BODY_DRAG_THRESHOLD_PX = 2;
const BUTTON_DRAG_THRESHOLD_PX = 6;
const TOUCHEND_FALLBACK_MS = 150;
const TOUCHEND_SUPPRESS_CLEANUP_MS = 300;

function createInitialTouchFlow(): TouchFlowState {
  return {
    active: false,
    sawTouchStart: false,
    touchEnded: false,
    pointerEnded: false,
    suppressNextTouchEnd: false,
    pendingButton: null,
    fallbackTimer: null,
  };
}

function clampBarPosition(
  x: number,
  y: number,
  barEl: HTMLElement,
  containerEl: HTMLElement,
  bottomMargin = EDGE_MARGIN,
): FloatingBarPosition {
  const containerWidth = containerEl.clientWidth;
  const containerHeight = containerEl.clientHeight;
  const barWidth = barEl.offsetWidth;
  const barHeight = barEl.offsetHeight;

  const minX = Math.min(
    EDGE_MARGIN,
    Math.max(0, (containerWidth - barWidth) / 2),
  );
  const maxX = Math.max(minX, containerWidth - barWidth - minX);

  const minY = Math.min(
    EDGE_MARGIN,
    Math.max(0, (containerHeight - barHeight) / 2),
  );
  const maxY = Math.max(minY, containerHeight - barHeight - bottomMargin);

  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
  };
}

export function useDraggableFloatingBar({
  isMovable = true,
  allowButtonDrag = false,
  bottomMargin = EDGE_MARGIN,
  reclampKey,
  initialPosition = null,
  onPositionChange,
}: UseDraggableFloatingBarOptions = {}) {
  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const isMovableRef = useRef<boolean>(isMovable);
  isMovableRef.current = isMovable;
  const allowButtonDragRef = useRef<boolean>(allowButtonDrag);
  allowButtonDragRef.current = allowButtonDrag;
  const bottomMarginRef = useRef<number>(bottomMargin);
  bottomMarginRef.current = bottomMargin;
  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;

  const touchFlowRef = useRef<TouchFlowState>(createInitialTouchFlow());
  const cleanupWindowListenersRef = useRef<(() => void) | null>(null);
  const allowProgrammaticClickRef = useRef<boolean>(false);
  const suppressNextClickRef = useRef<boolean>(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [position, setPosition] = useState<FloatingBarPosition | null>(
    initialPosition ?? null,
  );

  useEffect(() => {
    onPositionChangeRef.current?.(position);
  }, [position]);

  const clearTouchFallbackTimer = () => {
    const flow = touchFlowRef.current;
    if (flow.fallbackTimer) {
      clearTimeout(flow.fallbackTimer);
      flow.fallbackTimer = null;
    }
  };

  const resetTouchFlow = () => {
    clearTouchFallbackTimer();
    touchFlowRef.current = createInitialTouchFlow();
  };

  const triggerButtonClick = (buttonEl: HTMLButtonElement | null) => {
    if (!buttonEl || !buttonEl.isConnected || buttonEl.disabled) return;
    allowProgrammaticClickRef.current = true;
    try {
      buttonEl.click();
    } finally {
      allowProgrammaticClickRef.current = false;
    }
  };

  const endDrag = (pointerId?: number, activateButton = false) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (typeof pointerId === "number" && drag.pointerId !== pointerId) return;

    dragRef.current = null;
    cleanupWindowListenersRef.current?.();
    cleanupWindowListenersRef.current = null;

    const barEl = barRef.current;
    if (barEl && drag.hasPointerCapture) {
      try {
        if (barEl.hasPointerCapture?.(drag.pointerId)) {
          barEl.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore if pointer capture is already released
      }
    }

    setIsDragging(false);

    if (drag.isTouch) {
      const flow = touchFlowRef.current;
      flow.pointerEnded = true;

      if (flow.sawTouchStart && !flow.touchEnded) {
        // On Chromium, pointerup fires before touchend. Keep the bar mounted
        // until touchend fires and calls preventDefault() so no compatibility
        // click can leak onto the reader surface underneath.
        flow.suppressNextTouchEnd = true;
        clearTouchFallbackTimer();

        if (activateButton && !drag.hasMoved && drag.buttonEl) {
          const btn = drag.buttonEl;
          flow.pendingButton = btn;
          flow.fallbackTimer = setTimeout(() => {
            resetTouchFlow();
            triggerButtonClick(btn);
          }, TOUCHEND_FALLBACK_MS);
        } else {
          flow.pendingButton = null;
          flow.fallbackTimer = setTimeout(() => {
            resetTouchFlow();
          }, TOUCHEND_SUPPRESS_CLEANUP_MS);
        }
        return;
      }

      // On iOS Safari, touchend has already fired and called preventDefault(),
      // or touch events are disabled on this browser (sawTouchStart === false).
      resetTouchFlow();
      if (activateButton && !drag.hasMoved && drag.buttonEl) {
        triggerButtonClick(drag.buttonEl);
      }
      return;
    }

    if (drag.buttonEl) {
      suppressNextClickRef.current = true;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickTimerRef.current = null;
        suppressNextClickRef.current = false;
      }, 0);

      if (activateButton && !drag.hasMoved) {
        triggerButtonClick(drag.buttonEl);
      }
    }
  };

  useEffect(() => {
    const barEl = barRef.current;
    if (!barEl || !isMovable) return;

    const handleNativeTouchStart = (e: TouchEvent) => {
      if (!isMovableRef.current) return;
      const targetEl =
        e.target instanceof Element
          ? e.target
          : ((e.target as Node | null)?.parentElement ?? null);
      const buttonEl = targetEl?.closest("button") ?? null;
      if (buttonEl && !allowButtonDragRef.current) return;

      clearTouchFallbackTimer();
      const flow = touchFlowRef.current;
      if (!flow.active) {
        touchFlowRef.current = {
          active: true,
          sawTouchStart: true,
          touchEnded: false,
          pointerEnded: false,
          suppressNextTouchEnd: true,
          pendingButton: null,
          fallbackTimer: null,
        };
      } else {
        flow.sawTouchStart = true;
        flow.touchEnded = false;
        flow.suppressNextTouchEnd = true;
      }
    };

    const handleNativeTouchEnd = (e: TouchEvent) => {
      if (e.touches.length > 0) return;
      const flow = touchFlowRef.current;
      if (
        !flow.active &&
        !flow.suppressNextTouchEnd &&
        !flow.pendingButton
      ) {
        return;
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      flow.touchEnded = true;
      flow.suppressNextTouchEnd = false;
      clearTouchFallbackTimer();

      const pendingBtn = flow.pendingButton;
      if (pendingBtn) {
        resetTouchFlow();
        triggerButtonClick(pendingBtn);
      } else if (flow.pointerEnded || !dragRef.current) {
        resetTouchFlow();
      }
    };

    const handleNativeTouchCancel = (e: TouchEvent) => {
      if (e.touches.length > 0) return;
      resetTouchFlow();
    };

    barEl.addEventListener("touchstart", handleNativeTouchStart, {
      capture: true,
      passive: true,
    });
    barEl.addEventListener("touchend", handleNativeTouchEnd, {
      capture: true,
      passive: false,
    });
    barEl.addEventListener("touchcancel", handleNativeTouchCancel, {
      capture: true,
      passive: true,
    });

    return () => {
      barEl.removeEventListener("touchstart", handleNativeTouchStart, true);
      barEl.removeEventListener("touchend", handleNativeTouchEnd, true);
      barEl.removeEventListener("touchcancel", handleNativeTouchCancel, true);
      resetTouchFlow();
    };
  }, [isMovable]);

  useEffect(() => {
    return () => {
      cleanupWindowListenersRef.current?.();
      cleanupWindowListenersRef.current = null;
      resetTouchFlow();
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isMovable) {
      endDrag(undefined, false);
      resetTouchFlow();
      setPosition(null);
    }
  }, [isMovable]);

  useLayoutEffect(() => {
    if (!isMovable || position === null) return;
    const barEl = barRef.current;
    const containerEl = barEl?.parentElement;
    if (!barEl || !containerEl) return;

    const reclamp = () => {
      setPosition((prev) => {
        if (!prev) return prev;
        const next = clampBarPosition(
          prev.x,
          prev.y,
          barEl,
          containerEl,
          bottomMargin,
        );
        if (next.x === prev.x && next.y === prev.y) return prev;
        return next;
      });
    };

    reclamp();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", reclamp);
      return () => window.removeEventListener("resize", reclamp);
    }

    const observer = new ResizeObserver(reclamp);
    observer.observe(containerEl);
    observer.observe(barEl);
    return () => observer.disconnect();
  }, [isMovable, position !== null, bottomMargin, reclampKey]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMovable) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const targetEl =
      e.target instanceof Element
        ? e.target
        : ((e.target as Node | null)?.parentElement ?? null);
    const buttonEl = targetEl?.closest("button") ?? null;
    if (buttonEl && !allowButtonDrag) return;
    if (dragRef.current) return;

    const barEl = barRef.current;
    const containerEl = barEl?.parentElement;
    if (!barEl || !containerEl) return;

    e.preventDefault();
    e.stopPropagation();

    suppressNextClickRef.current = false;
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }

    const isTouch = e.pointerType === "touch";
    if (isTouch) {
      clearTouchFallbackTimer();
      const flow = touchFlowRef.current;
      if (!flow.active) {
        touchFlowRef.current = {
          active: true,
          sawTouchStart: false,
          touchEnded: false,
          pointerEnded: false,
          suppressNextTouchEnd: true,
          pendingButton: null,
          fallbackTimer: null,
        };
      } else {
        flow.pointerEnded = false;
        flow.pendingButton = null;
        flow.suppressNextTouchEnd = true;
      }
    } else {
      resetTouchFlow();
    }

    const barRect = barEl.getBoundingClientRect();
    const containerRect = containerEl.getBoundingClientRect();
    const startBarX = barRect.left - containerRect.left - containerEl.clientLeft;
    const startBarY = barRect.top - containerRect.top - containerEl.clientTop;

    let hasPointerCapture = false;
    try {
      barEl.setPointerCapture?.(e.pointerId);
      hasPointerCapture = true;
    } catch {
      // Fallback drag shield & window listeners still handle tracking
    }

    dragRef.current = {
      pointerId: e.pointerId,
      isTouch,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBarX,
      startBarY,
      hasMoved: false,
      buttonEl,
      hasPointerCapture,
    };

    cleanupWindowListenersRef.current?.();

    let pendingMoveEvent: PointerEvent | null = null;
    let moveRafId: number | null = null;

    const applyMoveEvent = (ev: PointerEvent) => {
      const currentDrag = dragRef.current;
      if (!currentDrag || currentDrag.pointerId !== ev.pointerId) return;
      const currBarEl = barRef.current;
      const currContainerEl = currBarEl?.parentElement;
      if (!currBarEl || !currContainerEl) return;

      setPosition(
        clampBarPosition(
          currentDrag.startBarX + (ev.clientX - currentDrag.startClientX),
          currentDrag.startBarY + (ev.clientY - currentDrag.startClientY),
          currBarEl,
          currContainerEl,
          bottomMarginRef.current,
        ),
      );
    };

    const flushPendingMove = () => {
      if (moveRafId !== null) {
        cancelAnimationFrame(moveRafId);
        moveRafId = null;
      }
      const ev = pendingMoveEvent;
      pendingMoveEvent = null;
      if (ev) {
        applyMoveEvent(ev);
      }
    };

    const handleWindowPointerMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== moveEvent.pointerId) return;

      if (moveEvent.pointerType === "mouse" && (moveEvent.buttons & 1) === 0) {
        endDrag(moveEvent.pointerId, false);
        return;
      }

      const dx = moveEvent.clientX - drag.startClientX;
      const dy = moveEvent.clientY - drag.startClientY;
      const threshold = drag.buttonEl
        ? BUTTON_DRAG_THRESHOLD_PX
        : BODY_DRAG_THRESHOLD_PX;

      if (!drag.hasMoved && Math.hypot(dx, dy) < threshold) {
        return;
      }

      if (!drag.hasMoved) {
        drag.hasMoved = true;
        setIsDragging(true);
      }

      pendingMoveEvent = moveEvent;
      if (moveRafId !== null) return;
      moveRafId = requestAnimationFrame(() => {
        moveRafId = null;
        const ev = pendingMoveEvent;
        pendingMoveEvent = null;
        if (ev) {
          applyMoveEvent(ev);
        }
      });
    };

    const handleWindowPointerUp = (upEvent: PointerEvent) => {
      flushPendingMove();
      endDrag(upEvent.pointerId, true);
    };

    const handleWindowPointerCancel = (cancelEvent: PointerEvent) => {
      endDrag(cancelEvent.pointerId, false);
    };

    const handleWindowBlur = () => {
      endDrag(undefined, false);
    };

    window.addEventListener("pointermove", handleWindowPointerMove, true);
    window.addEventListener("pointerup", handleWindowPointerUp, true);
    window.addEventListener("pointercancel", handleWindowPointerCancel, true);
    window.addEventListener("blur", handleWindowBlur);

    cleanupWindowListenersRef.current = () => {
      if (moveRafId !== null) {
        cancelAnimationFrame(moveRafId);
        moveRafId = null;
      }
      pendingMoveEvent = null;
      window.removeEventListener("pointermove", handleWindowPointerMove, true);
      window.removeEventListener("pointerup", handleWindowPointerUp, true);
      window.removeEventListener(
        "pointercancel",
        handleWindowPointerCancel,
        true,
      );
      window.removeEventListener("blur", handleWindowBlur);
    };

    if (!buttonEl) {
      setIsDragging(true);
    }
  };

  const handleClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (allowProgrammaticClickRef.current) {
      return;
    }
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return {
    barRef,
    position,
    isDragging,
    showDragShield: isMovable && isDragging,
    barProps: {
      onClick: (e: ReactMouseEvent<HTMLDivElement>) => e.stopPropagation(),
      onClickCapture: handleClickCapture,
      onPointerDown: handlePointerDown,
      onLostPointerCapture: (e: ReactPointerEvent<HTMLDivElement>) =>
        endDrag(e.pointerId, false),
      onContextMenu: (e: ReactMouseEvent<HTMLDivElement>) => {
        if (isMovable) e.preventDefault();
      },
    },
    dragShieldProps: {
      onClick: (e: ReactMouseEvent<HTMLDivElement>) => e.stopPropagation(),
    },
  };
}