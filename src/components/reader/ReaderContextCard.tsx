import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HighlightColor } from "../../utils/sync";
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_CONFIG,
  type ContextCardAnchor,
  type DeleteMenuState,
  type SelectionOverlayGeometry,
} from "./readerUtils";

interface ReaderContextCardProps {
  containerRef: { readonly current: HTMLDivElement | null };
  anchor: ContextCardAnchor;
  selectionGeometry?: SelectionOverlayGeometry | null;
  showTtsBar: boolean;
  selectionText: string;
  deleteMenu: DeleteMenuState | null;
  isLight: boolean;
  isExtendingExisting?: boolean;
  onOpenNote: (cfi: string) => void;
  onToggleColors: () => void;
  onChangeColor: (cfi: string, color: HighlightColor) => void;
  onDeleteHighlight: (cfi: string) => void;
  onExtendExistingHighlight?: (cfi: string) => void;
  onCloseDeleteMenu: () => void;
  onDefine: (forceOnline: boolean) => void;
  onCopySelection: () => Promise<boolean> | boolean;
  onSearchSelection: () => void;
  onHighlightSelection: () => void;
  onExtendSelection?: () => void;
  onCloseSelection: () => void;
}

const DEFINE_HOLD_MS = 500;
const DEFINE_CANCEL_MOVE_PX = 14;

function DefineButton({
  onTap,
  onHold,
}: {
  onTap: () => void;
  onHold: () => void;
}) {
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const heldRef = useRef(false);
  const suppressClickRef = useRef(false);
  const onTapRef = useRef(onTap);
  const onHoldRef = useRef(onHold);

  useEffect(() => {
    onTapRef.current = onTap;
    onHoldRef.current = onHold;
  }, [onTap, onHold]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const clearResetTimer = () => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearHoldTimer();
      clearResetTimer();
    };
  }, []);

  const scheduleClickReset = () => {
    clearResetTimer();
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null;
      suppressClickRef.current = false;
    }, 60);
  };

  const cancelPress = () => {
    pressRef.current = null;
    heldRef.current = false;
    clearHoldTimer();
  };

  const handlePointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button !== 0 || pressRef.current) return;
    clearHoldTimer();
    clearResetTimer();
    heldRef.current = false;
    suppressClickRef.current = true;
    pressRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional.
    }
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      if (!pressRef.current) return;
      pressRef.current = null;
      heldRef.current = true;
      onHoldRef.current();
    }, DEFINE_HOLD_MS);
  };

  const handlePointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.startX;
    const dy = event.clientY - press.startY;
    if (dx * dx + dy * dy > DEFINE_CANCEL_MOVE_PX * DEFINE_CANCEL_MOVE_PX) {
      cancelPress();
      scheduleClickReset();
    }
  };

  const handlePointerUp = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) {
      scheduleClickReset();
      return;
    }
    pressRef.current = null;
    clearHoldTimer();
    if (!heldRef.current) {
      onTapRef.current();
    }
    heldRef.current = false;
    scheduleClickReset();
  };

  const handlePointerCancel = () => {
    cancelPress();
    scheduleClickReset();
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (event.detail === 0) {
      onTapRef.current();
    }
  };

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(event) => event.preventDefault()}
      onBlur={cancelPress}
      onClick={handleClick}
      title="Tap to define · Hold to search Google"
      aria-label="Define. Hold to search Google."
      className="neo-btn neo-btn--sm neo-define-btn"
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
        <circle cx="12" cy="12" r="9" />
        <line x1="3.6" y1="9" x2="20.4" y2="9" />
        <line x1="3.6" y1="15" x2="20.4" y2="15" />
        <path d="M12 3a14.5 14.5 0 0 0 0 18" />
        <path d="M12 3a14.5 14.5 0 0 1 0 18" />
      </svg>
      <span>Define</span>
    </button>
  );
}

export default function ReaderContextCard({
  containerRef,
  anchor,
  selectionGeometry,
  showTtsBar,
  selectionText,
  deleteMenu,
  isExtendingExisting = false,
  onOpenNote,
  onToggleColors,
  onChangeColor,
  onDeleteHighlight,
  onExtendExistingHighlight,
  onCloseDeleteMenu,
  onDefine,
  onCopySelection,
  onSearchSelection,
  onHighlightSelection,
  onExtendSelection,
  onCloseSelection,
}: ReaderContextCardProps) {
  const contextCardRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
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

  useLayoutEffect(() => {
    const container = containerRef.current;
    const card = contextCardRef.current;
    if (!anchor || !container || !card) {
      setContextCardCoords(null);
      return;
    }

    const cardWidth = card.offsetWidth;
    const cardHeight = card.offsetHeight;
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    const minTop = 12;
    const maxTop = Math.max(
      minTop,
      containerHeight - cardHeight - (showTtsBar ? 92 : 16),
    );

    const left = Math.max(
      8,
      Math.min(anchor.x - cardWidth / 2, containerWidth - cardWidth - 8),
    );

    let clearAboveY = anchor.top;
    let clearBelowY = anchor.bottom;
    if (selectionGeometry) {
      for (const point of [selectionGeometry.start, selectionGeometry.end]) {
        if (!point) continue;
        if (point.placement === "above") {
          clearAboveY = Math.min(clearAboveY, point.y - 32);
        } else {
          clearBelowY = Math.max(clearBelowY, point.y + 32);
        }
      }
    }
    const aboveTop = clearAboveY - cardHeight - 10;
    const belowTop = clearBelowY + 14;
    const preferredTop = aboveTop >= minTop ? aboveTop : belowTop;
    const top = Math.max(minTop, Math.min(preferredTop, maxTop));

    setContextCardCoords({ left, top });
  }, [
    anchor,
    selectionGeometry,
    showTtsBar,
    selectionText,
    deleteMenu,
    copied,
    isExtendingExisting,
    containerRef,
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
      style={{
        left: contextCardCoords ? `${contextCardCoords.left}px` : "0px",
        top: contextCardCoords ? `${contextCardCoords.top}px` : "0px",
        visibility: contextCardCoords ? "visible" : "hidden",
      }}
      className="absolute z-[15] max-w-[calc(100%-16px)] p-1.5 neo-floating"
    >
      {deleteMenu ? (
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

            {onExtendExistingHighlight && (
              <button
                type="button"
                onClick={() => onExtendExistingHighlight(deleteMenu.cfi)}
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
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
                <span>Extend</span>
              </button>
            )}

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
            <div className="pt-2 border-t-2 border-neo-border flex flex-wrap items-center justify-center gap-1.5">
              {HIGHLIGHT_COLORS.map((colorKey) => {
                const cfg = HIGHLIGHT_COLOR_CONFIG[colorKey];
                const isSelected = deleteMenu.color === colorKey;
                return (
                  <button
                    key={colorKey}
                    type="button"
                    onClick={() => onChangeColor(deleteMenu.cfi, colorKey)}
                    className={`neo-btn neo-btn--sm ${
                      isSelected ? "neo-btn--active" : ""
                    }`}
                  >
                    <span
                      className={`w-3 h-3 rounded-full shrink-0 border-2 border-neo-border ${cfg.dotClass}`}
                    />
                    <span>{cfg.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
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
            <span>{isExtendingExisting ? "Save Highlight" : "Highlight"}</span>
          </button>
          {onExtendSelection && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                clearCopiedTimer();
                onExtendSelection();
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
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
              <span>Extend</span>
            </button>
          )}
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
