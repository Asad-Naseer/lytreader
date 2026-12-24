import type { ReadingMode } from "./readerUtils";
import { useDraggableFloatingBar } from "./useDraggableFloatingBar";

interface ExtendSelectionBarProps {
  isLight: boolean;
  readingMode?: ReadingMode;
  chapterMismatchNotice?: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onCancel: () => void;
}

export default function ExtendSelectionBar({
  readingMode = "paginated",
  chapterMismatchNotice = false,
  onPrevPage,
  onNextPage,
  onCancel,
}: ExtendSelectionBarProps) {
  const showPageButtons = readingMode === "paginated";
  const isMovable = true;

  const {
    barRef,
    position,
    isDragging,
    showDragShield,
    barProps,
    dragShieldProps,
  } = useDraggableFloatingBar({
    isMovable,
    reclampKey: chapterMismatchNotice,
  });

  return (
    <>
      {showDragShield && (
        <div
          aria-hidden="true"
          {...dragShieldProps}
          className="absolute inset-0 z-[19] cursor-grabbing touch-none"
        />
      )}

      <div
        ref={barRef}
        {...barProps}
        style={{
          ...(position
            ? { left: `${position.x}px`, top: `${position.y}px` }
            : {}),
          ...(isMovable ? { WebkitTouchCallout: "none" } : {}),
        }}
        className={`absolute ${
          position ? "" : "top-3 left-1/2 -translate-x-1/2"
        } z-20 w-[calc(100%-24px)] max-w-[440px] p-2 neo-floating flex items-center justify-between gap-2 ${
          isMovable
            ? `select-none touch-none ${
                isDragging ? "cursor-grabbing" : "cursor-grab"
              }`
            : ""
        }`}
      >
        {isMovable && (
          <div
            aria-hidden="true"
            className="px-0.5 flex items-center justify-center shrink-0 text-neo-muted"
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
              className="neo-btn neo-btn--icon-sm touch-manipulation"
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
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
              className="neo-btn neo-btn--icon-sm touch-manipulation"
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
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
          } text-xs font-bold leading-tight ${
            chapterMismatchNotice
              ? "text-neo-danger-soft-ink"
              : "text-neo-ink"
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
          className="neo-btn neo-btn--sm touch-manipulation shrink-0"
        >
          Cancel
        </button>
      </div>
    </>
  );
}
