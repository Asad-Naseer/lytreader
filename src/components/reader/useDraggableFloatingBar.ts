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
  startClientX: number;
  startClientY: number;
  startBarX: number;
  startBarY: number;
  hasMoved: boolean;
  buttonEl: HTMLButtonElement | null;
  hasPointerCapture: boolean;
}

interface UseDraggableFloatingBarOptions {
  isMovable?: boolean;
  allowButtonDrag?: boolean;
  bottomMargin?: number;
  reclampKey?: unknown;
}

const EDGE_MARGIN = 12;
const BODY_DRAG_THRESHOLD_PX = 2;
const BUTTON_DRAG_THRESHOLD_PX = 6;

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
}: UseDraggableFloatingBarOptions = {}) {
  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const bottomMarginRef = useRef<number>(bottomMargin);
  bottomMarginRef.current = bottomMargin;

  const cleanupWindowListenersRef = useRef<(() => void) | null>(null);
  const allowProgrammaticClickRef = useRef<boolean>(false);
  const suppressNextClickRef = useRef<boolean>(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [position, setPosition] = useState<FloatingBarPosition | null>(null);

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

    if (drag.buttonEl) {
      suppressNextClickRef.current = true;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickTimerRef.current = null;
        suppressNextClickRef.current = false;
      }, 0);

      if (
        activateButton &&
        !drag.hasMoved &&
        drag.buttonEl.isConnected &&
        !drag.buttonEl.disabled
      ) {
        allowProgrammaticClickRef.current = true;
        try {
          drag.buttonEl.click();
        } finally {
          allowProgrammaticClickRef.current = false;
        }
      }
    }
  };

  useEffect(() => {
    return () => {
      cleanupWindowListenersRef.current?.();
      cleanupWindowListenersRef.current = null;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isMovable) {
      endDrag(undefined, false);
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
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBarX,
      startBarY,
      hasMoved: false,
      buttonEl,
      hasPointerCapture,
    };

    cleanupWindowListenersRef.current?.();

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

      const currBarEl = barRef.current;
      const currContainerEl = currBarEl?.parentElement;
      if (!currBarEl || !currContainerEl) return;

      setPosition(
        clampBarPosition(
          drag.startBarX + dx,
          drag.startBarY + dy,
          currBarEl,
          currContainerEl,
          bottomMarginRef.current,
        ),
      );
    };

    const handleWindowPointerUp = (upEvent: PointerEvent) => {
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