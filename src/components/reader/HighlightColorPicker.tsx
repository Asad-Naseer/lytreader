import { useEffect, useRef, useState } from "react";
import type { HighlightColor } from "../../utils/sync";
import { HIGHLIGHT_COLOR_CONFIG, reorderHighlightColors } from "../../utils/highlightColors";
import { armSyntheticClickGuard } from "./clickGuard";

interface HighlightColorPickerProps {
  colors: HighlightColor[];
  selectedColor: HighlightColor;
  onSelect: (color: HighlightColor) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
}

interface HighlightColorDragState {
  key: HighlightColor;
  currentIndex: number;
  dragging: boolean;
  order: HighlightColor[];
}

function moveColorToIndex(
  order: HighlightColor[],
  key: HighlightColor,
  targetIndex: number,
): HighlightColor[] {
  const fromIndex = order.indexOf(key);
  const clamped = Math.max(0, Math.min(order.length - 1, targetIndex));
  if (fromIndex < 0 || fromIndex === clamped) return order;
  return reorderHighlightColors(order, fromIndex, clamped);
}

export default function HighlightColorPicker({
  colors,
  selectedColor,
  onSelect,
  onReorder,
}: HighlightColorPickerProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [dragState, setDragState] = useState<HighlightColorDragState | null>(
    null,
  );
  const dragRef = useRef<{
    pointerId: number;
    key: HighlightColor;
    originalIndex: number;
    currentIndex: number;
    order: HighlightColor[];
    startX: number;
    startY: number;
    dragging: boolean;
  } | null>(null);
  const dragActive = dragState !== null;
  const callbacksRef = useRef({ colors, onSelect, onReorder });

  useEffect(() => {
    callbacksRef.current = { colors, onSelect, onReorder };
  }, [colors, onSelect, onReorder]);

  const findNearestColorKey = (
    clientX: number,
    clientY: number,
  ): HighlightColor | null => {
    const row = rowRef.current;
    if (!row) return null;
    const buttons = Array.from(
      row.querySelectorAll<HTMLElement>("[data-highlight-color-key]"),
    );
    let bestKey: HighlightColor | null = null;
    let bestDistance = Infinity;
    buttons.forEach((button) => {
      const key = button.dataset.highlightColorKey as
        | HighlightColor
        | undefined;
      if (!key) return;
      const rect = button.getBoundingClientRect();
      const dx = clientX - (rect.left + rect.right) / 2;
      const dy = clientY - (rect.top + rect.bottom) / 2;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestKey = key;
      }
    });
    return bestKey;
  };

  useEffect(() => {
    if (!dragActive) return;
    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.dragging) {
        const distance = Math.hypot(
          event.clientX - drag.startX,
          event.clientY - drag.startY,
        );
        if (distance < 6) return;
        drag.dragging = true;
      }
      const nearestKey = findNearestColorKey(event.clientX, event.clientY);
      if (nearestKey) {
        const targetIndex = drag.order.indexOf(nearestKey);
        if (targetIndex >= 0 && targetIndex !== drag.currentIndex) {
          const nextOrder = moveColorToIndex(
            drag.order,
            drag.key,
            targetIndex,
          );
          if (nextOrder !== drag.order) {
            drag.order = nextOrder;
            drag.currentIndex = nextOrder.indexOf(drag.key);
          }
        }
      }
      setDragState({
        key: drag.key,
        currentIndex: drag.currentIndex,
        dragging: true,
        order: drag.order,
      });
    };
    const finishDrag = (event: PointerEvent, cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      setDragState(null);
      if (cancelled) return;
      // The card can unmount during these callbacks; arm before calling them
      // so the compatibility click from this same gesture is consumed.
      armSyntheticClickGuard();
      if (drag.dragging) {
        const finalIndex = drag.order.indexOf(drag.key);
        if (finalIndex >= 0 && finalIndex !== drag.originalIndex) {
          callbacksRef.current.onReorder(drag.originalIndex, finalIndex);
        }
      } else {
        callbacksRef.current.onSelect(drag.key);
      }
    };
    const handlePointerUp = (event: PointerEvent) => finishDrag(event, false);
    const handlePointerCancel = (event: PointerEvent) =>
      finishDrag(event, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", handlePointerCancel, true);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
      dragRef.current = null;
    };
  }, [dragActive]);

  const handlePointerDown = (
    index: number,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button !== 0) return;
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional; window listeners handle dragging.
    }
    const color = callbacksRef.current.colors[index];
    if (!color) return;
    const order = [...callbacksRef.current.colors];
    dragRef.current = {
      pointerId: event.pointerId,
      key: color,
      originalIndex: index,
      currentIndex: index,
      order,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
    setDragState({
      key: color,
      currentIndex: index,
      dragging: false,
      order,
    });
  };

  const displayedColors = dragState ? dragState.order : colors;

  return (
    <div className="pt-2 border-t-2 border-neo-border flex items-center justify-center">
      <div
        ref={rowRef}
        className="flex flex-wrap items-center justify-center gap-1.5"
      >
        {displayedColors.map((colorKey, index) => {
          const cfg = HIGHLIGHT_COLOR_CONFIG[colorKey];
          const isSelected = selectedColor === colorKey;
          const isDragging =
            dragState?.dragging && dragState.key === colorKey;
          return (
            <button
              key={colorKey}
              type="button"
              draggable={false}
              data-highlight-color-key={colorKey}
              data-highlight-color-index={index}
              aria-label={`${cfg.label} color${index === 0 ? " (default)" : ""}`}
              onPointerDown={(event) => handlePointerDown(index, event)}
              onClick={(event) => {
                if (event.detail === 0) onSelect(colorKey);
              }}
              onContextMenu={(event) => event.preventDefault()}
              onDragStart={(event) => event.preventDefault()}
              style={{ touchAction: "none" }}
              className={`neo-btn neo-btn--sm select-none cursor-grab active:cursor-grabbing ${
                isSelected ? "neo-btn--active" : ""
              } ${isDragging ? "opacity-50" : ""}`}
            >
              <span
                className={`w-3 h-3 rounded-full shrink-0 border-2 border-neo-border ${cfg.dotClass}`}
              />
              <span>{cfg.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
