import { useRef, useState } from "react";
import type {
  SelectionHandleEdge,
  SelectionOverlayGeometry,
} from "./readerUtils";

interface SelectionOverlayProps {
  geometry: SelectionOverlayGeometry;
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
}

export default function SelectionOverlay({
  geometry,
  onDragStart,
  onDragMove,
  onDragEnd,
}: SelectionOverlayProps) {
  const dragRef = useRef<{ pointerId: number; edge: SelectionHandleEdge } | null>(
    null,
  );
  const [activeEdge, setActiveEdge] = useState<SelectionHandleEdge | null>(
    null,
  );

  const handlePointerDown =
    (edge: SelectionHandleEdge) =>
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is optional.
      }
      dragRef.current = { pointerId: event.pointerId, edge };
      setActiveEdge(edge);
      onDragStart(
        edge,
        event.clientX,
        event.clientY,
        event.pointerType || "mouse",
      );
    };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    onDragMove(drag.edge, event.clientX, event.clientY);
  };

  const handlePointerEnd =
    (cancelled: boolean) => (event: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = null;
      setActiveEdge(null);
      onDragEnd(drag.edge, event.clientX, event.clientY, cancelled);
    };

  const renderHandle = (edge: SelectionHandleEdge) => {
    const point = edge === "start" ? geometry.start : geometry.end;
    return (
      <button
        key={edge}
        type="button"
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
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd(false)}
        onPointerCancel={handlePointerEnd(true)}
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

  return (
    <div className="pointer-events-none absolute inset-0 z-[14]">
      {geometry.rects.map((rect, index) => (
        <div
          key={`${index}-${rect.left}-${rect.top}-${rect.width}-${rect.height}`}
          className="neo-selection-highlight"
          style={{
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
          }}
        />
      ))}
      {renderHandle("start")}
      {renderHandle("end")}
    </div>
  );
}
