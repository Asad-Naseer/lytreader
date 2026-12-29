import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { HighlightColor } from "../../utils/sync";
import {
  isAndroid,
  setSelectionGestureExclusionRects,
} from "../../platform";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
} from "../../utils/highlightColors";
import {
  type SelectionEdgeTurnIndicator,
  type SelectionHandleEdge,
  type SelectionHandlePoint,
  type SelectionOverlayGeometry,
} from "./readerUtils";

interface SelectionOverlayProps {
  geometry?: SelectionOverlayGeometry | null;
  highlightColor?: HighlightColor | null;
  edgeTurnIndicator?: SelectionEdgeTurnIndicator | null;
  hideHandles?: boolean;
  onDragStart: (
    edge: SelectionHandleEdge,
    clientX: number,
    clientY: number,
    pointerType: string,
  ) => void;
  onDragMove: (edge: SelectionHandleEdge, clientX: number, clientY: number) => void;
  onDragEnd: (
    edge: SelectionHandleEdge,
    clientX: number,
    clientY: number,
    cancelled: boolean,
  ) => void;
  onDragOutOfBounds?: () => void;
}

interface SelectionDragPointer {
  pointerId: number;
  edge: SelectionHandleEdge;
  lastClientX: number;
  lastClientY: number;
}

export default function SelectionOverlay({
  geometry = null,
  highlightColor = null,
  edgeTurnIndicator = null,
  hideHandles = false,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragOutOfBounds,
}: SelectionOverlayProps) {
  const highlightFill = highlightColor
    ? HIGHLIGHT_COLOR_CONFIG[normalizeHighlightColor(highlightColor)].fill
    : null;
  const dragRef = useRef<SelectionDragPointer | null>(null);
  const callbacksRef = useRef({
    onDragMove,
    onDragEnd,
    onDragOutOfBounds,
  });
  useLayoutEffect(() => {
    callbacksRef.current = {
      onDragMove,
      onDragEnd,
      onDragOutOfBounds,
    };
  }, [onDragMove, onDragEnd, onDragOutOfBounds]);
  const [activeEdge, setActiveEdge] = useState<SelectionHandleEdge | null>(
    null,
  );

  // Exclude visible handle hit areas from Android's system edge-back gesture.
  useEffect(() => {
    if (!isAndroid) return;
    if (activeEdge) return;
    if (hideHandles || !geometry) {
      setSelectionGestureExclusionRects([]);
      return;
    }
    const points = [geometry.start, geometry.end].filter(
      (point): point is SelectionHandlePoint => point !== null,
    );
    if (points.length === 0) {
      setSelectionGestureExclusionRects([]);
      return;
    }
    setSelectionGestureExclusionRects(
      points.map((point) => {
        const top =
          point.placement === "above" ? point.y - 44 : point.y;
        return {
          left: point.x - 24,
          top: top - 4,
          right: point.x + 24,
          bottom: top + 48,
        };
      }),
    );
  }, [geometry, activeEdge, hideHandles]);

  useEffect(() => {
    if (!isAndroid) return;
    return () => {
      setSelectionGestureExclusionRects([]);
    };
  }, []);

  // Manage the active drag at window level so pointer release is still caught
  // when capture is lost, the pointer leaves the page, or the browser window
  // loses focus.
  useLayoutEffect(() => {
    if (!activeEdge) return;
    const effectPointerId = dragRef.current?.pointerId;

    const finish = (
      clientX: number,
      clientY: number,
      cancelled: boolean,
      pointerId?: number,
    ) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;
      dragRef.current = null;
      setActiveEdge(null);
      callbacksRef.current.onDragEnd(
        drag.edge,
        clientX,
        clientY,
        cancelled,
      );
    };

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.pointerType !== "touch" && (event.buttons & 1) === 0) {
        event.preventDefault();
        event.stopPropagation();
        finish(drag.lastClientX, drag.lastClientY, false, event.pointerId);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      drag.lastClientX = event.clientX;
      drag.lastClientY = event.clientY;
      callbacksRef.current.onDragMove(
        drag.edge,
        event.clientX,
        event.clientY,
      );
    };

    const handlePointerUp = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.clientX, event.clientY, false, event.pointerId);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.clientX, event.clientY, true, event.pointerId);
    };

    const handleLostPointerCapture = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      finish(drag.lastClientX, drag.lastClientY, false, event.pointerId);
    };

    const handleBlur = () => {
      const drag = dragRef.current;
      if (!drag) return;
      finish(drag.lastClientX, drag.lastClientY, true);
    };

    const handlePointerLeaveDocument = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (event.relatedTarget) return;
      const viewportWidth = window.innerWidth || 0;
      const viewportHeight = window.innerHeight || 0;
      const outsideViewport =
        event.clientX <= 0 ||
        event.clientY <= 0 ||
        event.clientX >= viewportWidth ||
        event.clientY >= viewportHeight;
      if (!outsideViewport) return;
      callbacksRef.current.onDragOutOfBounds?.();
    };

    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", handlePointerCancel, true);
    window.addEventListener(
      "lostpointercapture",
      handleLostPointerCapture,
      true,
    );
    window.addEventListener("blur", handleBlur);
    document.addEventListener(
      "pointerleave",
      handlePointerLeaveDocument,
      true,
    );

    return () => {
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
      window.removeEventListener(
        "lostpointercapture",
        handleLostPointerCapture,
        true,
      );
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener(
        "pointerleave",
        handlePointerLeaveDocument,
        true,
      );
      const drag = dragRef.current;
      if (drag && drag.pointerId === effectPointerId) {
        dragRef.current = null;
        callbacksRef.current.onDragEnd(
          drag.edge,
          drag.lastClientX,
          drag.lastClientY,
          true,
        );
      }
    };
  }, [activeEdge]);

  const handlePointerDown =
    (edge: SelectionHandleEdge) =>
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is optional; window listeners handle the drag.
      }
      // The 44px hit targets can overlap on short selections (as well as while
      // crossing handles). Resolve the grabbed handle by nearest grip center so
      // the visual handle under the pointer always wins.
      let resolvedEdge = edge;
      let bestDistance = Infinity;
      const handles =
        event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
          ".neo-selection-handle[data-edge]",
        );
      if (handles && handles.length > 1) {
        handles.forEach((node) => {
          const handleEdge = node.dataset.edge as SelectionHandleEdge;
          const rect = node.getBoundingClientRect();
          const distance = Math.hypot(
            event.clientX - (rect.left + rect.width / 2),
            event.clientY - (rect.top + rect.height / 2),
          );
          if (distance < bestDistance - 0.5) {
            bestDistance = distance;
            resolvedEdge = handleEdge;
          }
        });
      }
      dragRef.current = {
        pointerId: event.pointerId,
        edge: resolvedEdge,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      };
      setActiveEdge(resolvedEdge);
      onDragStart(
        resolvedEdge,
        event.clientX,
        event.clientY,
        event.pointerType || "mouse",
      );
    };

  const renderHandle = (edge: SelectionHandleEdge) => {
    const point = edge === "start" ? geometry?.start : geometry?.end;
    if (!point) return null;
    return (
      <button
        key={edge}
        type="button"
        data-edge={edge}
        aria-label={
          edge === "start"
            ? "Drag to adjust selection start"
            : "Drag to adjust selection end"
        }
        className={`neo-selection-handle neo-selection-handle--${point.placement} ${
          activeEdge === edge ? "neo-selection-handle--active" : ""
        }`}
        style={{ left: `${point.x}px`, top: `${point.y}px` }}
        onPointerDown={handlePointerDown(edge)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <span className="neo-selection-handle__grip" aria-hidden="true" />
      </button>
    );
  };

  const renderEdgeTurnIndicator = () => {
    if (!edgeTurnIndicator) return null;
    const { direction, durationMs, edgeOffset, token } = edgeTurnIndicator;
    const arrow = (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline
          points={
            direction === "prev"
              ? "15 5.5 8.5 12 15 18.5"
              : "9 5.5 15.5 12 9 18.5"
          }
        />
      </svg>
    );
    const style: CSSProperties & { "--neo-edge-turn-ms": string } = {
      ...(direction === "prev"
        ? { left: `${edgeOffset + 4}px` }
        : { right: `${edgeOffset + 4}px` }),
      "--neo-edge-turn-ms": `${durationMs}ms`,
    };
    return (
      <div
        key={token}
        className={`neo-selection-edge-turn neo-selection-edge-turn--${direction}`}
        data-direction={direction}
        data-turn-token={token}
        data-duration-ms={durationMs}
        style={style}
        aria-hidden="true"
      >
        <span className="neo-selection-edge-turn__arrow neo-selection-edge-turn__arrow--base">
          {arrow}
        </span>
        <span
          className="neo-selection-edge-turn__fill"
          data-edge-turn-fill
        >
          <span className="neo-selection-edge-turn__arrow neo-selection-edge-turn__arrow--fill">
            {arrow}
          </span>
        </span>
      </div>
    );
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-[14]">
      {geometry?.rects.map((rect, index) => (
        <div
          key={`${index}-${rect.left}-${rect.top}-${rect.width}-${rect.height}`}
          className="neo-selection-highlight"
          style={{
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            ...(highlightFill
              ? { backgroundColor: highlightFill, opacity: 0.3 }
              : null),
          }}
        />
      ))}
      {!hideHandles && (
        <>
          {renderHandle("start")}
          {renderHandle("end")}
        </>
      )}
      {renderEdgeTurnIndicator()}
    </div>
  );
}
