export interface ChapterOverscrollState {
  direction: "prev" | "next";
  progress: number;
}

interface ChapterOverscrollIndicatorProps {
  chapterOverscroll: ChapterOverscrollState | null;
  isLight: boolean;
  showTtsBar: boolean;
  orientation?: "vertical" | "horizontal";
}

export default function ChapterOverscrollIndicator({
  chapterOverscroll,
  isLight,
  showTtsBar,
  orientation = "vertical",
}: ChapterOverscrollIndicatorProps) {
  if (!chapterOverscroll) return null;

  const overscrollRadius = 17;
  const overscrollCircumference = 2 * Math.PI * overscrollRadius;
  const isOverscrollComplete = chapterOverscroll.progress >= 1;
  const isHorizontal = orientation === "horizontal";

  return (
    <div
      aria-hidden="true"
      data-chapter-overscroll={chapterOverscroll.direction}
      data-chapter-overscroll-orientation={orientation}
      data-overscroll-progress={chapterOverscroll.progress.toFixed(3)}
      className={`pointer-events-none absolute z-10 ${
        isHorizontal
          ? `top-1/2 -translate-y-1/2 ${
              chapterOverscroll.direction === "prev" ? "left-3" : "right-3"
            }`
          : `left-1/2 -translate-x-1/2 ${
              chapterOverscroll.direction === "prev"
                ? "top-5"
                : showTtsBar
                  ? "bottom-24"
                  : "bottom-5"
            }`
      }`}
    >
      <div
        style={{
          opacity: Math.min(1, 0.35 + chapterOverscroll.progress * 0.65),
          transform: `scale(${
            isOverscrollComplete
              ? 1.06
              : 0.88 + chapterOverscroll.progress * 0.12
          })`,
        }}
        className="relative w-11 h-11 rounded-full flex items-center justify-center transition-[opacity,transform] duration-150 ease-out"
      >
        <svg className="w-11 h-11 -rotate-90" viewBox="0 0 44 44">
          <circle
            cx="22"
            cy="22"
            r={overscrollRadius}
            fill="none"
            stroke={
              isLight
                ? "rgba(95, 86, 71, 0.35)"
                : "rgba(184, 173, 153, 0.3)"
            }
            strokeWidth="2"
          />
          <circle
            cx="22"
            cy="22"
            r={overscrollRadius}
            fill="none"
            stroke={
              isOverscrollComplete
                ? isLight
                  ? "#16a34a"
                  : "#4ade80"
                : isLight
                  ? "#14120e"
                  : "var(--neo-ink)"
            }
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={overscrollCircumference}
            strokeDashoffset={
              overscrollCircumference * (1 - chapterOverscroll.progress)
            }
            className="transition-[stroke-dashoffset,stroke] duration-100 ease-out"
          />
        </svg>
        <svg
          className={`w-4 h-4 absolute transition-colors duration-150 ${
            isOverscrollComplete
              ? "text-neo-success-soft-ink"
              : "text-neo-ink"
          }`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {isHorizontal ? (
            chapterOverscroll.direction === "prev" ? (
              <polyline points="15 18 9 12 15 6" />
            ) : (
              <polyline points="9 18 15 12 9 6" />
            )
          ) : chapterOverscroll.direction === "prev" ? (
            <polyline points="18 15 12 9 6 15" />
          ) : (
            <polyline points="6 9 12 15 18 9" />
          )}
        </svg>
      </div>
    </div>
  );
}