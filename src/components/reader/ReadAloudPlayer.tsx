import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ViewportRect } from "../../utils/readAloud";
import type { ReadingMode } from "./readerUtils";
import type { TtsStage } from "./useReadAloud";
import {
  useDraggableFloatingBar,
  type FloatingBarPosition,
} from "./useDraggableFloatingBar";

interface ReadAloudPlayerProps {
  isLight: boolean;
  ttsStage: TtsStage;
  ttsDownloadPercent: number | null;
  ttsError: string | null;
  ttsSpeed: number;
  ttsIsPlaying: boolean;
  containerRef?: { readonly current: HTMLDivElement | null };
  readingMode?: ReadingMode;
  isDoublePage?: boolean;
  hasTopOverlay?: boolean;
  hasBottomOverlay?: boolean;
  ttsHighlightVersion?: number;
  savedPosition?: FloatingBarPosition | null;
  onSavedPositionChange?: (position: FloatingBarPosition | null) => void;
  getActiveSentenceRects?: (
    containerEl: HTMLElement | null,
  ) => ViewportRect[];
  onBarRectChange?: (rect: ViewportRect | null) => void;
  onDismissError: () => void;
  onCycleSpeed: () => void;
  onStepSentence: (delta: -1 | 1) => void;
  onTogglePlayPause: () => void;
  onClose: () => void;
}

interface CandidateSlot {
  x: number;
  y: number;
}

const EDGE_MARGIN = 12;
const OVERLAP_PAD_X = 10;
const OVERLAP_PAD_Y = 8;

const rectsOverlap = (
  a: ViewportRect,
  b: ViewportRect,
  padX = 0,
  padY = 0,
): boolean =>
  a.right > b.left - padX &&
  a.left < b.right + padX &&
  a.bottom > b.top - padY &&
  a.top < b.bottom + padY;

const sameRect = (a: ViewportRect | null, b: ViewportRect | null): boolean =>
  a === b ||
  (Boolean(a && b) &&
    a!.left === b!.left &&
    a!.top === b!.top &&
    a!.right === b!.right &&
    a!.bottom === b!.bottom);

const getOverlapScore = (
  slot: { x: number; y: number },
  barW: number,
  barH: number,
  sentenceRects: ViewportRect[],
): { hasOverlap: boolean; area: number; overlapCenterX: number } => {
  const barRect: ViewportRect = {
    left: slot.x,
    top: slot.y,
    right: slot.x + barW,
    bottom: slot.y + barH,
  };

  let area = 0;
  let weightedCenterX = 0;
  let hasOverlap = false;

  for (const r of sentenceRects) {
    if (!rectsOverlap(r, barRect, OVERLAP_PAD_X, OVERLAP_PAD_Y)) continue;
    hasOverlap = true;
    const ix = Math.max(
      0,
      Math.min(r.right, barRect.right + OVERLAP_PAD_X) -
        Math.max(r.left, barRect.left - OVERLAP_PAD_X),
    );
    const iy = Math.max(
      0,
      Math.min(r.bottom, barRect.bottom + OVERLAP_PAD_Y) -
        Math.max(r.top, barRect.top - OVERLAP_PAD_Y),
    );
    const a = Math.max(1, ix * iy);
    area += a;
    weightedCenterX += ((r.left + r.right) / 2) * a;
  }

  return {
    hasOverlap,
    area,
    overlapCenterX: area > 0 ? weightedCenterX / area : barRect.left + barW / 2,
  };
};

const clampCoords = (
  x: number,
  y: number,
  barW: number,
  barH: number,
  cw: number,
  ch: number,
  topMargin: number,
  bottomMargin: number,
): FloatingBarPosition => {
  const minX = Math.min(EDGE_MARGIN, Math.max(0, (cw - barW) / 2));
  const maxX = Math.max(minX, cw - barW - minX);
  const minY = Math.min(topMargin, Math.max(0, (ch - barH) / 2));
  const maxY = Math.max(minY, ch - barH - bottomMargin);

  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
  };
};

export default function ReadAloudPlayer({
  ttsStage,
  ttsDownloadPercent,
  ttsError,
  ttsSpeed,
  ttsIsPlaying,
  containerRef,
  readingMode = "scrolled",
  isDoublePage = false,
  hasTopOverlay = false,
  hasBottomOverlay = false,
  ttsHighlightVersion = 0,
  savedPosition = null,
  onSavedPositionChange,
  getActiveSentenceRects,
  onBarRectChange,
  onDismissError,
  onCycleSpeed,
  onStepSentence,
  onTogglePlayPause,
  onClose,
}: ReadAloudPlayerProps) {
  const topMargin = hasTopOverlay ? 68 : EDGE_MARGIN;
  const bottomMargin = hasBottomOverlay ? 60 : EDGE_MARGIN;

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
    bottomMargin,
    reclampKey: `${ttsStage}-${Boolean(ttsError)}-${hasTopOverlay}-${hasBottomOverlay}`,
    initialPosition: savedPosition,
    onPositionChange: onSavedPositionChange,
  });

  const [autoCoords, setAutoCoords] = useState<FloatingBarPosition | null>(
    null,
  );
  const lastReportedRectRef = useRef<ViewportRect | null>(null);
  const onBarRectChangeRef = useRef(onBarRectChange);
  onBarRectChangeRef.current = onBarRectChange;
  const getActiveSentenceRectsRef = useRef(getActiveSentenceRects);
  getActiveSentenceRectsRef.current = getActiveSentenceRects;

  useEffect(() => {
    return () => {
      lastReportedRectRef.current = null;
      onBarRectChangeRef.current?.(null);
    };
  }, []);

  useLayoutEffect(() => {
    const barEl = barRef.current;
    const containerEl = containerRef?.current || barEl?.parentElement || null;
    if (!barEl || !containerEl) return;

    const reportRect = (x: number, y: number, bw: number, bh: number) => {
      const nextRect: ViewportRect = {
        left: Math.round(x),
        top: Math.round(y),
        right: Math.round(x + bw),
        bottom: Math.round(y + bh),
      };
      if (!sameRect(lastReportedRectRef.current, nextRect)) {
        lastReportedRectRef.current = nextRect;
        onBarRectChangeRef.current?.(nextRect);
      }
    };

    const computeLayout = () => {
      const cw = containerEl.clientWidth;
      const ch = containerEl.clientHeight;
      const bw = barEl.offsetWidth || 340;
      const bh = barEl.offsetHeight || 68;
      if (cw <= 0 || ch <= 0) return;

      const sentenceRects =
        readingMode === "paginated"
          ? getActiveSentenceRectsRef.current?.(containerEl) ?? []
          : [];

      const bottomCenter = clampCoords(
        (cw - bw) / 2,
        ch - bh - bottomMargin,
        bw,
        bh,
        cw,
        ch,
        topMargin,
        bottomMargin,
      );

      // If the user manually dragged the bar, keep it there unless the active sentence covers it
      if (position !== null) {
        const clampedManual = clampCoords(
          position.x,
          position.y,
          bw,
          bh,
          cw,
          ch,
          EDGE_MARGIN,
          bottomMargin,
        );
        const manualCheck =
          readingMode === "paginated" && sentenceRects.length > 0
            ? getOverlapScore(clampedManual, bw, bh, sentenceRects)
            : { hasOverlap: false, area: 0, overlapCenterX: 0 };

        if (!manualCheck.hasOverlap) {
          setAutoCoords((prev) => (prev === null ? prev : null));
          reportRect(clampedManual.x, clampedManual.y, bw, bh);
          return;
        }
      }

      const topCenter = clampCoords(
        (cw - bw) / 2,
        topMargin,
        bw,
        bh,
        cw,
        ch,
        topMargin,
        bottomMargin,
      );

      let chosen: CandidateSlot = bottomCenter;

      if (readingMode === "paginated" && sentenceRects.length > 0) {
        const baseCheck = getOverlapScore(bottomCenter, bw, bh, sentenceRects);

        if (baseCheck.hasOverlap) {
          const canUseTwoColumns = isDoublePage && cw >= bw * 2 + 48;
          const candidates: CandidateSlot[] = [];

          if (canUseTwoColumns) {
            const leftCol = clampCoords(
              cw * 0.25 - bw / 2,
              ch - bh - bottomMargin,
              bw,
              bh,
              cw,
              ch,
              topMargin,
              bottomMargin,
            );
            const rightCol = clampCoords(
              cw * 0.75 - bw / 2,
              ch - bh - bottomMargin,
              bw,
              bh,
              cw,
              ch,
              topMargin,
              bottomMargin,
            );

            if (baseCheck.overlapCenterX < cw / 2) {
              candidates.push(rightCol);
              candidates.push(leftCol);
            } else {
              candidates.push(leftCol);
              candidates.push(rightCol);
            }
          }

          candidates.push(topCenter);

          let bestSlot: CandidateSlot | null = null;
          let bestArea = Infinity;

          for (const cand of candidates) {
            const res = getOverlapScore(cand, bw, bh, sentenceRects);
            if (!res.hasOverlap) {
              bestSlot = cand;
              bestArea = 0;
              break;
            }
            if (res.area < bestArea) {
              bestArea = res.area;
              bestSlot = cand;
            }
          }

          if (
            bestSlot &&
            (bestArea === 0 ||
              bestArea < baseCheck.area * 0.85 ||
              bestSlot.y < ch / 2)
          ) {
            chosen = bestSlot;
          }
        }
      }

      setAutoCoords((prev) =>
        prev && prev.x === chosen.x && prev.y === chosen.y
          ? prev
          : { x: chosen.x, y: chosen.y },
      );
      reportRect(chosen.x, chosen.y, bw, bh);
    };

    computeLayout();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", computeLayout);
      return () => window.removeEventListener("resize", computeLayout);
    }

    const observer = new ResizeObserver(computeLayout);
    observer.observe(containerEl);
    observer.observe(barEl);
    return () => observer.disconnect();
  }, [
    containerRef,
    barRef,
    readingMode,
    isDoublePage,
    hasTopOverlay,
    hasBottomOverlay,
    topMargin,
    bottomMargin,
    ttsHighlightVersion,
    ttsStage,
    ttsError,
    position,
  ]);

  const isTtsBusy =
    ttsStage === "downloading" ||
    ttsStage === "loading" ||
    ttsStage === "synthesizing";

  const activeCoords = autoCoords ?? position;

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
          ...(activeCoords
            ? { left: `${activeCoords.x}px`, top: `${activeCoords.y}px` }
            : {}),
          WebkitTouchCallout: "none",
        }}
        className={`absolute ${
          activeCoords
            ? isDragging
              ? ""
              : "transition-[left,top] duration-200 ease-out"
            : `${hasBottomOverlay ? "bottom-14" : "bottom-3"} left-1/2 -translate-x-1/2`
        } z-20 w-[calc(100%-24px)] max-w-sm select-none touch-none ${
          isDragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="neo-floating p-2.5 sm:p-3 flex flex-col gap-2.5">
          {(ttsStage === "downloading" || ttsStage === "loading") && (
            <div className="px-1 flex flex-col gap-1.5">
              <div className="flex items-center justify-between font-mono text-[11px] font-bold text-neo-muted">
                <span>
                  {ttsStage === "downloading"
                    ? "Downloading voice..."
                    : "Loading voice..."}
                </span>
                {ttsStage === "downloading" && ttsDownloadPercent !== null && (
                  <span className="tabular-nums text-neo-ink">
                    {ttsDownloadPercent}%
                  </span>
                )}
              </div>
              <div className="neo-progress">
                <div
                  className={`neo-progress__bar ${
                    ttsStage === "loading" || ttsDownloadPercent === null
                      ? "w-full animate-pulse"
                      : ""
                  }`}
                  style={
                    ttsStage === "downloading" && ttsDownloadPercent !== null
                      ? { width: `${ttsDownloadPercent}%` }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {ttsError && (
            <div className="px-2.5 py-1.5 rounded-neo border-2 border-neo-border bg-neo-danger-soft text-neo-danger-soft-ink text-[11px] font-bold flex items-center justify-between gap-2">
              <span className="leading-snug">{ttsError}</span>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss read aloud error"
                className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
              >
                <svg
                  className="w-3 h-3"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-1.5 sm:gap-2">
            {/* Drag Handle + Speed Control */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <div
                aria-hidden="true"
                className="px-0.5 flex items-center justify-center shrink-0 text-neo-muted"
              >
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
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
                onClick={onCycleSpeed}
                aria-label="Playback speed"
                className="neo-btn neo-btn--sm h-11 min-w-[3.25rem] px-2.5 text-xs sm:text-sm tabular-nums shrink-0 touch-manipulation"
              >
                {ttsSpeed}×
              </button>
            </div>

            {/* Transport Controls */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onStepSentence(-1)}
                aria-label="Previous line"
                className="neo-btn neo-btn--icon-lg h-11 touch-manipulation"
              >
                <svg
                  className="w-5 h-5"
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
                onClick={onTogglePlayPause}
                aria-label={
                  ttsIsPlaying ? "Pause read aloud" : "Play read aloud"
                }
                className={`neo-btn neo-btn--icon-lg touch-manipulation ${
                  ttsIsPlaying ? "neo-btn--active" : ""
                }`}
              >
                {isTtsBusy && ttsIsPlaying ? (
                  <span className="w-5 h-5 rounded-full border-2 border-neo-accent-ink border-t-transparent animate-spin" />
                ) : ttsIsPlaying ? (
                  <svg
                    className="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <rect x="6" y="5" width="4" height="14" rx="1" />
                    <rect x="14" y="5" width="4" height="14" rx="1" />
                  </svg>
                ) : (
                  <svg
                    className="w-5 h-5 translate-x-[1px]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <polygon points="6 4 20 12 6 20 6 4" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                onClick={() => onStepSentence(1)}
                aria-label="Next line"
                className="neo-btn neo-btn--icon-lg touch-manipulation"
              >
                <svg
                  className="w-5 h-5"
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

            {/* Close Read Aloud */}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close read aloud"
              className="neo-btn neo-btn--icon-lg neo-btn--danger-hover touch-manipulation shrink-0"
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}