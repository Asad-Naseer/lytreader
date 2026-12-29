import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HighlightColor } from "../../utils/sync";
import { HIGHLIGHT_COLOR_CONFIG } from "../../utils/highlightColors";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  SelectionOverlayGeometry,
} from "./readerUtils";
import {
  findContextCardPosition,
  getHandleObstacleRects,
  getUiBarObstacleRects,
} from "./contextCardLayout";
import DefineButton from "./DefineButton";
import HighlightColorPicker from "./HighlightColorPicker";

interface ReaderContextCardProps {
  containerRef: { readonly current: HTMLDivElement | null };
  anchor: ContextCardAnchor;
  selectionGeometry?: SelectionOverlayGeometry | null;
  showTtsBar: boolean;
  showHeaderFooter: boolean;
  selectionText: string;
  deleteMenu: DeleteMenuState | null;
  isLight: boolean;
  isModifiedHighlight?: boolean;
  onOpenNote: (cfi: string) => void;
  onToggleColors: () => void;
  colorOrder: HighlightColor[];
  onChangeColor: (cfi: string, color: HighlightColor) => void;
  onReorderColors: (fromIndex: number, toIndex: number) => void;
  onDeleteHighlight: (cfi: string) => void;
  onSaveHighlightChanges?: () => void;
  onCloseDeleteMenu: () => void;
  onDefine: (forceOnline: boolean) => void;
  onCopySelection: () => Promise<boolean> | boolean;
  onSearchSelection: () => void;
  onHighlightSelection: () => void;
  onCloseSelection: () => void;
}

export default function ReaderContextCard({
  containerRef,
  anchor,
  selectionGeometry,
  showTtsBar,
  showHeaderFooter,
  selectionText,
  deleteMenu,
  isModifiedHighlight = false,
  onOpenNote,
  onToggleColors,
  colorOrder,
  onChangeColor,
  onReorderColors,
  onDeleteHighlight,
  onSaveHighlightChanges,
  onCloseDeleteMenu,
  onDefine,
  onCopySelection,
  onSearchSelection,
  onHighlightSelection,
  onCloseSelection,
}: ReaderContextCardProps) {
  const contextCardRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [layoutVersion, setLayoutVersion] = useState<number>(0);
  const [contextCardCoords, setContextCardCoords] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const clearCopiedTimer = () => {
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  };

  useEffect(() => {
    clearCopiedTimer();
    setCopied(false);
    return () => {
      clearCopiedTimer();
    };
  }, [selectionText, deleteMenu, anchor]);

  useEffect(() => {
    const container = containerRef.current;
    const card = contextCardRef.current;
    if (!container || !card) return;
    let lastCardWidth = card.offsetWidth;
    let lastCardHeight = card.offsetHeight;
    let lastContainerWidth = container.clientWidth;
    let lastContainerHeight = container.clientHeight;
    let rafId = 0;
    const checkSizes = () => {
      rafId = 0;
      const cardWidth = card.offsetWidth;
      const cardHeight = card.offsetHeight;
      const containerWidth = container.clientWidth;
      const containerHeight = container.clientHeight;
      if (
        cardWidth !== lastCardWidth ||
        cardHeight !== lastCardHeight ||
        containerWidth !== lastContainerWidth ||
        containerHeight !== lastContainerHeight
      ) {
        lastCardWidth = cardWidth;
        lastCardHeight = cardHeight;
        lastContainerWidth = containerWidth;
        lastContainerHeight = containerHeight;
        setLayoutVersion((version) => version + 1);
      }
    };
    const scheduleCheck = () => {
      if (!rafId) rafId = requestAnimationFrame(checkSizes);
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleCheck)
        : null;
    resizeObserver?.observe(card);
    resizeObserver?.observe(container);
    window.addEventListener("resize", scheduleCheck);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleCheck);
    };
  }, [containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const card = contextCardRef.current;
    if (!anchor || !container || !card) {
      setContextCardCoords(null);
      return;
    }

    const nextCoords = findContextCardPosition({
      anchor,
      cardWidth: card.offsetWidth,
      cardHeight: card.offsetHeight,
      containerWidth: container.clientWidth,
      containerHeight: container.clientHeight,
      showTtsBar,
      handleRects: getHandleObstacleRects(container),
      barRects: showHeaderFooter ? getUiBarObstacleRects(container) : [],
    });
    setContextCardCoords((previous) =>
      previous &&
      Math.abs(previous.left - nextCoords.left) < 0.5 &&
      Math.abs(previous.top - nextCoords.top) < 0.5
        ? previous
        : nextCoords,
    );
  }, [
    anchor,
    selectionGeometry,
    showTtsBar,
    showHeaderFooter,
    selectionText,
    deleteMenu,
    copied,
    isModifiedHighlight,
    containerRef,
    layoutVersion,
  ]);

  const handleCopyClick = async () => {
    clearCopiedTimer();
    const ok = await onCopySelection();
    if (!ok) {
      onCloseSelection();
      return;
    }
    setCopied(true);
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
      onCloseSelection();
    }, 650);
  };

  return (
    <div
      ref={contextCardRef}
      data-reader-context-card="true"
      style={{
        left: contextCardCoords ? `${contextCardCoords.left}px` : "0px",
        top: contextCardCoords ? `${contextCardCoords.top}px` : "0px",
        visibility: contextCardCoords ? "visible" : "hidden",
      }}
      className="absolute z-[15] max-w-[calc(100%-16px)] p-1.5 neo-floating"
    >
      {deleteMenu ? (
        isModifiedHighlight ? (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                clearCopiedTimer();
                onSaveHighlightChanges?.();
              }}
              className="neo-btn neo-btn--sm"
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span>Save Highlight</span>
            </button>
            <button
              onClick={onCloseDeleteMenu}
              aria-label="Close context card"
              className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
            >
              <svg
                className="w-3.5 h-3.5"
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
        ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              onClick={() => onOpenNote(deleteMenu.cfi)}
              className="neo-btn neo-btn--sm"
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
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span>{deleteMenu.hasNote ? "Edit Note" : "Add Note"}</span>
            </button>

            <button
              type="button"
              onClick={onToggleColors}
              aria-expanded={Boolean(deleteMenu.showColors)}
              className="neo-btn neo-btn--sm"
            >
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 border-2 border-neo-border ${
                  HIGHLIGHT_COLOR_CONFIG[deleteMenu.color].dotClass
                }`}
              />
              <span>Change Color</span>
            </button>

            <button
              onClick={() => onDeleteHighlight(deleteMenu.cfi)}
              className="neo-btn neo-btn--sm neo-btn--danger-hover"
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
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
              <span>Delete Highlight</span>
            </button>

            <button
              onClick={onCloseDeleteMenu}
              aria-label="Close context card"
              className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
            >
              <svg
                className="w-3.5 h-3.5"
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

          {deleteMenu.showColors && (
            <HighlightColorPicker
              colors={colorOrder}
              selectedColor={deleteMenu.color}
              onSelect={(color) => onChangeColor(deleteMenu.cfi, color)}
              onReorder={onReorderColors}
            />
          )}
        </div>
        )
      ) : (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <DefineButton
            onTap={() => {
              clearCopiedTimer();
              onDefine(false);
            }}
            onHold={() => {
              clearCopiedTimer();
              onDefine(true);
            }}
          />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCopyClick()}
            className={`neo-btn neo-btn--sm ${
              copied ? "neo-btn--active" : ""
            }`}
          >
            {copied ? (
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            ) : (
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            onClick={() => {
              clearCopiedTimer();
              onSearchSelection();
            }}
            className="neo-btn neo-btn--sm"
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
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <span>Search</span>
          </button>
          <button
            onClick={() => {
              clearCopiedTimer();
              onHighlightSelection();
            }}
            className="neo-btn neo-btn--sm"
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
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            <span>Highlight</span>
          </button>
          <button
            onClick={() => {
              clearCopiedTimer();
              onCloseSelection();
            }}
            aria-label="Cancel selection"
            className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
          >
            <svg
              className="w-3.5 h-3.5"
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
      )}
    </div>
  );
}
