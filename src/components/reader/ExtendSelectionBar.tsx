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
  isLight,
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