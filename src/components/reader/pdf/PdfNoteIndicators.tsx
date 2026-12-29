import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { registerBackHandler } from "../../../platform";
import type { HighlightItem, ReadingMode } from "../readerUtils";
import { parsePdfRangeAnchor, normalizePdfRange } from "../../../pdf/pdfText";
import { HIT_HALF_PX, computePopupCoords } from "../highlightNoteUtils";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import { getPdfPageRectForOffsets } from "./pdfPageRuntime";

interface PdfNoteIndicatorsProps {
  notedHighlights: HighlightItem[];
  registry: PdfPageRegistry;
  viewportRef: RefObject<HTMLDivElement | null>;
  viewerRef: RefObject<HTMLDivElement | null>;
  readingMode: ReadingMode;
  layoutVersion: string;
  showHeaderFooter: boolean;
  showTtsBar: boolean;
  hidden: boolean;
  hasContextCard: boolean;
  suppressDismissClickRef?: RefObject<boolean>;
  onOpenNoteModal: (cfi: string) => void;
}

interface IndicatorPosition {
  key: string;
  x: number;
  y: number;
  visible: boolean;
}

export default function PdfNoteIndicators({
  notedHighlights,
  registry,
  viewportRef,
  viewerRef,
  readingMode,
  layoutVersion,
  showHeaderFooter,
  showTtsBar,
  hidden,
  hasContextCard,
  suppressDismissClickRef,
  onOpenNoteModal,
}: PdfNoteIndicatorsProps) {
  const [activePopupCfi, setActivePopupCfi] = useState<string | null>(null);
  const [paintVersion, setPaintVersion] = useState(0);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const suppressResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [popupCoords, setPopupCoords] = useState<{ left: number; top: number } | null>(
    null,
  );
  const hasNotedHighlights = notedHighlights.length > 0;
  const activePopupHighlight = useMemo(
    () =>
      activePopupCfi
        ? notedHighlights.find((hl) => hl.cfi === activePopupCfi) ?? null
        : null,
    [activePopupCfi, notedHighlights],
  );

  // Repaint on scroll, resize, registry changes
  useEffect(() => {
    if (!hasNotedHighlights || hidden) return;
    const viewer = viewerRef.current;
    if (!viewer) return;
    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        setPaintVersion((v) => v + 1);
      });
    };
    const unsubscribe = registry.subscribe(schedule);
    viewer.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null;
    ro?.observe(viewer);
    if (viewportRef.current) ro?.observe(viewportRef.current);
    return () => {
      unsubscribe();
      viewer.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    hasNotedHighlights,
    hidden,
    registry,
    viewerRef,
    viewportRef,
    layoutVersion,
  ]);

  useEffect(() => {
    setPaintVersion((v) => v + 1);
    setPopupCoords(null);
  }, [notedHighlights, layoutVersion, readingMode, showHeaderFooter]);

  const positions = useMemo<IndicatorPosition[]>(() => {
    void paintVersion;
    const container = viewportRef.current;
    if (!container) return [];
    const containerRect = container.getBoundingClientRect();
    const out: IndicatorPosition[] = [];
    for (const hl of notedHighlights) {
      const range = parsePdfRangeAnchor(hl.cfi);
      if (!range) continue;
      const norm = normalizePdfRange(range);
      const runtime = registry.get(norm.start.page);
      if (!runtime) continue;
      const rects = getPdfPageRectForOffsets(
        runtime,
        norm.start.offset,
        Math.min(runtime.textModel.chars, norm.start.offset + 1),
      );
      const rect = rects[0] ?? null;
      if (!rect) continue;
      const x = rect.left - containerRect.left;
      const y = rect.top - containerRect.top;
      const visible =
        rect.right > containerRect.left + 4 &&
        rect.left < containerRect.right - 4 &&
        rect.bottom > containerRect.top + 4 &&
        rect.top < containerRect.bottom - 4;
      out.push({ key: hl.cfi, x, y, visible });
    }
    return out;
  }, [notedHighlights, paintVersion, registry, viewportRef, layoutVersion]);

  const activePosition = activePopupCfi
    ? positions.find((p) => p.key === activePopupCfi) ?? null
    : null;

  const updatePopupPosition = useCallback(() => {
    const popup = popupRef.current;
    const container = viewportRef.current;
    if (!popup || !container || !activePosition) {
      setPopupCoords(null);
      return;
    }
    const coords = computePopupCoords(
      {
        x: activePosition.x + HIT_HALF_PX,
        y: activePosition.y,
      },
      popup.offsetWidth || 240,
      popup.offsetHeight || 80,
      container.clientWidth,
      container.clientHeight,
      showTtsBar,
    );
    setPopupCoords(coords);
  }, [activePosition, showTtsBar, viewportRef]);

  useLayoutEffect(() => {
    updatePopupPosition();
  }, [
    updatePopupPosition,
    activePopupHighlight,
    paintVersion,
    showHeaderFooter,
    layoutVersion,
  ]);

  useEffect(() => {
    if (!activePopupCfi) return;
    return registerBackHandler(() => {
      setActivePopupCfi(null);
      return true;
    });
  }, [activePopupCfi]);

  useEffect(() => {
    if (!activePopupCfi) return;
    const clearResetTimer = () => {
      if (suppressResetTimerRef.current) {
        clearTimeout(suppressResetTimerRef.current);
        suppressResetTimerRef.current = null;
      }
    };
    const scheduleReset = () => {
      if (!suppressDismissClickRef?.current) return;
      clearResetTimer();
      suppressResetTimerRef.current = setTimeout(() => {
        suppressResetTimerRef.current = null;
        if (suppressDismissClickRef) suppressDismissClickRef.current = false;
      }, 400);
    };
    const handleOuterPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (
        target?.closest?.("[data-note-popup]") ||
        target?.closest?.("[data-note-indicator]")
      ) {
        return;
      }
      if (suppressDismissClickRef) suppressDismissClickRef.current = true;
      setActivePopupCfi(null);
    };
    document.addEventListener("pointerdown", handleOuterPointerDown, true);
    window.addEventListener("pointerup", scheduleReset, true);
    window.addEventListener("pointercancel", scheduleReset, true);
    return () => {
      document.removeEventListener("pointerdown", handleOuterPointerDown, true);
      window.removeEventListener("pointerup", scheduleReset, true);
      window.removeEventListener("pointercancel", scheduleReset, true);
      clearResetTimer();
      if (suppressDismissClickRef?.current) {
        suppressDismissClickRef.current = false;
      }
    };
  }, [activePopupCfi, suppressDismissClickRef]);

  useEffect(() => {
    if (hasContextCard && activePopupCfi) {
      setActivePopupCfi(null);
    }
  }, [hasContextCard, activePopupCfi]);

  const openPopup = useCallback(
    (cfi: string) => {
      setActivePopupCfi((prev) => (prev === cfi ? null : cfi));
    },
    [],
  );

  if (hidden || !hasNotedHighlights) return null;

  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-[6] overflow-hidden">
        {positions.map((pos) => {
          if (!pos.visible) return null;
          const isOpen = activePopupCfi === pos.key;
          return (
            <button
              key={pos.key}
              type="button"
              data-note-indicator="true"
              aria-label="View highlight note"
              aria-expanded={isOpen}
              title="View note"
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openPopup(pos.key);
              }}
              style={{
                left: `${pos.x - HIT_HALF_PX}px`,
                top: `${pos.y - HIT_HALF_PX}px`,
                width: `${HIT_HALF_PX * 2}px`,
                height: `${HIT_HALF_PX * 2}px`,
              }}
              className="pointer-events-auto group absolute flex items-center justify-center rounded-full cursor-pointer focus:outline-none"
            >
              <span
                className={`block w-4 h-4 rounded-full border-2 border-neo-border bg-neo-accent transition-[transform,opacity] duration-150 ${
                  isOpen
                    ? "opacity-100 scale-110"
                    : "opacity-70 group-hover:opacity-100 group-hover:scale-110"
                }`}
              />
            </button>
          );
        })}
      </div>

      {activePopupHighlight &&
        activePopupHighlight.note?.trim() &&
        activePosition?.visible && (
          <div
            ref={popupRef}
            data-note-popup="true"
            role="button"
            tabIndex={0}
            aria-label="Edit highlight note"
            title="Click to edit note"
            style={{
              left: popupCoords ? `${popupCoords.left}px` : "0px",
              top: popupCoords ? `${popupCoords.top}px` : "0px",
              visibility: popupCoords ? "visible" : "hidden",
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const targetCfi = activePopupHighlight.cfi;
              setActivePopupCfi(null);
              onOpenNoteModal(targetCfi);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                const targetCfi = activePopupHighlight.cfi;
                setActivePopupCfi(null);
                onOpenNoteModal(targetCfi);
              }
            }}
            className="neo-scroll group absolute z-[14] w-fit max-w-[min(260px,calc(100%-16px))] max-h-48 overflow-y-auto rounded-neo px-3 py-2.5 neo-floating cursor-pointer text-left"
          >
            <div className="flex items-start gap-2">
              <span
                className="mt-1 inline-block w-2 h-2 shrink-0 bg-neo-accent border border-neo-border"
                aria-hidden="true"
              />
              <p className="text-xs leading-relaxed whitespace-pre-wrap break-words min-w-0 flex-1 font-medium">
                {activePopupHighlight.note.trim()}
              </p>
              <svg
                className="w-3.5 h-3.5 shrink-0 mt-0.5 transition-opacity opacity-60 group-hover:opacity-100 text-neo-muted group-hover:text-neo-ink"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </div>
          </div>
        )}
    </>
  );
}
