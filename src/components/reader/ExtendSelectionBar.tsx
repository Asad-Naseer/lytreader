import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ReadingMode } from "./readerUtils";

interface ExtendSelectionBarProps {
  isLight: boolean;
  readingMode?: ReadingMode;
  chapterMismatchNotice?: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onCancel: () => void;
}

interface BarPosition {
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
}

const EDGE_MARGIN = 12;

function clampBarPosition(
  x: number,
  y: number,
  barEl: HTMLElement,
  containerEl: HTMLElement,
): BarPosition {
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
  const maxY = Math.max(minY, containerHeight - barHeight - minY);

  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
  };
}

export default function ExtendSelectionBar({
  isLight,
  readingMode = "paginated",
  chapterMismatchNotice = false,
  onPrevPage,
  onNextPage,
  onCancel,
}: ExtendSelectionBarProps) {
  const showPageButtons = readingMode === "paginated";
  const isMovable = readingMode === "paginated";

  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [position, setPosition] = useState<BarPosition | null>(null);

  const endDrag = (pointerId?: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (typeof pointerId === "number" && drag.pointerId !== pointerId) return;

    const barEl = barRef.current;
    if (barEl) {
      try {
        if (barEl.hasPointerCapture?.(drag.pointerId)) {
          barEl.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore if pointer capture is already released
      }
    }

    dragRef.current = null;
    setIsDragging(false);
  };

  useEffect(() => {
    if (!isMovable) {
      dragRef.current = null;
      setIsDragging(false);
      setPosition(null);
    }
  }, [isMovable]);

  useEffect(() => {
    if (!isDragging) return;

    const handleWindowPointerEnd = (e: PointerEvent) => {
      endDrag(e.pointerId);
    };
    const handleWindowBlur = () => {
      endDrag();
    };

    window.addEventListener("pointerup", handleWindowPointerEnd, true);
    window.addEventListener("pointercancel", handleWindowPointerEnd, true);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      window.removeEventListener("pointerup", handleWindowPointerEnd, true);
      window.removeEventListener("pointercancel", handleWindowPointerEnd, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [isDragging]);

  useLayoutEffect(() => {
    if (!isMovable || position === null) return;
    const barEl = barRef.current;
    const containerEl = barEl?.parentElement;
    if (!barEl || !containerEl) return;

    const reclamp = () => {
      setPosition((prev) => {
        if (!prev) return prev;
        const next = clampBarPosition(prev.x, prev.y, barEl, containerEl);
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
  }, [isMovable, position !== null, chapterMismatchNotice]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMovable) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest("button")) return;
    if (dragRef.current) return;

    const barEl = barRef.current;
    const containerEl = barEl?.parentElement;
    if (!barEl || !containerEl) return;

    e.preventDefault();
    e.stopPropagation();

    const barRect = barEl.getBoundingClientRect();
    const containerRect = containerEl.getBoundingClientRect();
    const startBarX = barRect.left - containerRect.left - containerEl.clientLeft;
    const startBarY = barRect.top - containerRect.top - containerEl.clientTop;

    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBarX,
      startBarY,
      hasMoved: false,
    };

    try {
      barEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Fallback drag shield & window listeners still handle tracking
    }

    setIsDragging(true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMovable) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      endDrag(e.pointerId);
      return;
    }

    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (!drag.hasMoved && Math.hypot(dx, dy) < 2) {
      return;
    }
    drag.hasMoved = true;

    const barEl = barRef.current;
    const containerEl = barEl?.parentElement;
    if (!barEl || !containerEl) return;

    setPosition(
      clampBarPosition(
        drag.startBarX + dx,
        drag.startBarY + dy,
        barEl,
        containerEl,
      ),
    );
  };

  return (
    <>
      {isMovable && isDragging && (
        <div
          aria-hidden="true"
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => endDrag(e.pointerId)}
          onPointerCancel={(e) => endDrag(e.pointerId)}
          onClick={(e) => e.stopPropagation()}
          className="absolute inset-0 z-[19] cursor-grabbing touch-none"
        />
      )}

      <div
        ref={barRef}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => endDrag(e.pointerId)}
        onPointerCancel={(e) => endDrag(e.pointerId)}
        onLostPointerCapture={(e) => endDrag(e.pointerId)}
        onContextMenu={(e) => {
          if (isMovable) e.preventDefault();
        }}
        style={{
          ...(position
            ? { left: `${position.x}px`, top: `${position.y}px` }
            : {}),
          ...(isMovable ? { WebkitTouchCallout: "none" } : {}),
        }}
        className={`absolute ${
          position ? "" : "top-3 left-1/2 -translate-x-1/2"
        } z-20 w-[calc(100%-24px)] max-w-[424px] rounded-2xl border shadow-2xl backdrop-blur-xl px-2.5 py-2 flex items-center justify-between gap-2 ${
          isMovable
            ? `select-none touch-none ${
                isDragging ? "cursor-grabbing" : "cursor-grab"
              }`
            : ""
        } ${
          isLight
            ? `bg-[#fdfaf3]/95 text-stone-800 ${
                isDragging ? "border-stone-900/25" : "border-stone-900/10"
              }`
            : `bg-[#18181c]/95 text-zinc-100 ${
                isDragging ? "border-white/25" : "border-white/10"
              }`
        }`}
      >
        {isMovable && (
          <div
            aria-hidden="true"
            className={`px-0.5 flex items-center justify-center shrink-0 ${
              isLight ? "text-stone-400" : "text-zinc-500"
            }`}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor">
              <circle cx="5.5" cy="3.5" r="1.2" />
              <circle cx="10.5" cy="3.5" r="1.2" />
              <circle cx="5.5" cy="8" r="1.2" />
              <circle cx="10.5" cy="8" r="1.2" />
              <circle cx="5.5" cy="12.5" r="1.2" />
              <circle cx="10.5" cy="12.5" r="1.2" />
            </svg>
          </div>
        )}

        {showPageButtons && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onPrevPage}
              aria-label="Previous page"
              className={`w-9 h-9 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
              }`}
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onNextPage}
              aria-label="Next page"
              className={`w-9 h-9 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
              }`}
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>
        )}

        <span
          className={`flex-1 ${
            showPageButtons ? "text-center px-1" : "text-left pl-1.5 pr-1"
          } text-xs font-medium leading-tight ${
            chapterMismatchNotice
              ? isLight
                ? "text-amber-700"
                : "text-amber-300"
              : isLight
                ? "text-stone-700"
                : "text-zinc-200"
          }`}
        >
          {chapterMismatchNotice
            ? "Stay in the original chapter"
            : readingMode === "scrolled"
              ? "Scroll & tap or select to adjust"
              : "Tap or select end text"}
        </span>

        <button
          type="button"
          onClick={onCancel}
          className={`h-9 px-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer touch-manipulation shrink-0 ${
            isLight
              ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] text-stone-700 border-stone-900/10"
              : "bg-white/[0.07] hover:bg-white/[0.14] text-zinc-200 border-white/10"
          }`}
        >
          Cancel
        </button>
      </div>
    </>
  );
}