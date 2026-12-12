import { useDraggableFloatingBar } from "./useDraggableFloatingBar";

interface ReturnPositionBarProps {
  isLight: boolean;
  showTtsBar: boolean;
  hasSyncNotice: boolean;
  hasBottomOverlay: boolean;
  onReturn: () => void;
  onDismiss: () => void;
}

export default function ReturnPositionBar({
  isLight,
  showTtsBar,
  hasSyncNotice,
  hasBottomOverlay,
  onReturn,
  onDismiss,
}: ReturnPositionBarProps) {
  const bottomClass =
    showTtsBar && hasSyncNotice
      ? "bottom-44"
      : showTtsBar || hasSyncNotice
        ? "bottom-24"
        : hasBottomOverlay
          ? "bottom-11"
          : "bottom-3";

  const {
    barRef,
    position,
    isDragging,
    showDragShield,
    barProps,
    dragShieldProps,
  } = useDraggableFloatingBar({
    isMovable: true,
    allowButtonDrag: true,
    bottomMargin: hasBottomOverlay ? 44 : 12,
    reclampKey: `${showTtsBar}-${hasSyncNotice}-${hasBottomOverlay}`,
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
        role="region"
        aria-label="Return to original reading position"
        style={{
          ...(position
            ? { left: `${position.x}px`, top: `${position.y}px` }
            : {}),
          WebkitTouchCallout: "none",
        }}
        className={`absolute ${
          position
            ? ""
            : `${bottomClass} left-1/2 -translate-x-1/2 transition-[bottom]`
        } z-20 w-fit max-w-[calc(100%-24px)] inline-flex items-center rounded-2xl border shadow-2xl backdrop-blur-xl p-1 gap-1 select-none touch-none ${
          isDragging ? "cursor-grabbing" : "cursor-grab"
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
        <div
          aria-hidden="true"
          className={`pl-1.5 pr-0.5 py-2 flex items-center justify-center shrink-0 ${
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

        <button
          type="button"
          onClick={onReturn}
          className={`flex items-center gap-2 min-w-0 px-2.5 py-1.5 rounded-xl text-xs sm:text-sm font-medium transition-colors touch-none ${
            isDragging ? "cursor-grabbing" : "cursor-pointer"
          } ${
            isLight
              ? "hover:bg-stone-900/[0.06] active:bg-stone-900/10 text-stone-800"
              : "hover:bg-white/[0.08] active:bg-white/[0.14] text-zinc-100"
          }`}
        >
          <span
            className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
              isLight
                ? "bg-amber-500/15 text-amber-800"
                : "bg-amber-500/20 text-amber-300"
            }`}
          >
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="9 14 4 9 9 4" />
              <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
            </svg>
          </span>
          <span className="truncate">Return to original position</span>
        </button>

        <div
          aria-hidden="true"
          className={`w-px h-5 shrink-0 ${
            isLight ? "bg-stone-900/10" : "bg-white/10"
          }`}
        />

        <button
          type="button"
          aria-label="Dismiss return to original position"
          onClick={onDismiss}
          className={`p-2 rounded-xl transition-colors shrink-0 touch-none ${
            isDragging ? "cursor-grabbing" : "cursor-pointer"
          } ${
            isLight
              ? "text-stone-500 hover:bg-stone-900/10 hover:text-stone-800"
              : "text-zinc-400 hover:bg-white/10 hover:text-white"
          }`}
        >
          <svg
            className="w-3.5 h-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </>
  );
}