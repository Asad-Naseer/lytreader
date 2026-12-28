import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HighlightColor } from "../../utils/sync";
import {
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

const DEFINE_HOLD_MS = 500;
const DEFINE_CANCEL_MOVE_PX = 14;

const CARD_SIDE_MARGIN_PX = 8;
const CARD_MIN_TOP_PX = 12;
const CARD_BOTTOM_MARGIN_PX = 16;
const CARD_TTS_BOTTOM_MARGIN_PX = 92;
const CARD_HANDLE_GAP_PX = 8;

interface LayoutRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function rectsIntersect(a: LayoutRect, b: LayoutRect) {
  return (
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

function inflateRect(rect: LayoutRect, gap: number): LayoutRect {
  return {
    left: rect.left - gap,
    top: rect.top - gap,
    right: rect.right + gap,
    bottom: rect.bottom + gap,
  };
}

function clampValue(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function uniquePositions(
  values: number[],
  min: number,
  max: number,
): number[] {
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .map((value) => clampValue(value, min, max))
    .sort((a, b) => a - b);
  const unique: number[] = [];
  for (const value of sorted) {
    if (
      unique.length === 0 ||
      Math.abs(value - unique[unique.length - 1]) > 0.25
    ) {
      unique.push(value);
    }
  }
  return unique;
}

function getHandleObstacleRects(container: HTMLElement): LayoutRect[] {
  const containerRect = container.getBoundingClientRect();
  const rects: LayoutRect[] = [];
  const handles = container.querySelectorAll<HTMLElement>(
    ".neo-selection-handle",
  );
  for (const handle of Array.from(handles)) {
    const rect = handle.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    rects.push({
      left: rect.left - containerRect.left,
      top: rect.top - containerRect.top,
      right: rect.right - containerRect.left,
      bottom: rect.bottom - containerRect.top,
    });
  }
  return rects;
}

function getUiBarObstacleRects(container: HTMLElement): LayoutRect[] {
  const containerRect = container.getBoundingClientRect();
  const root = container.parentElement;
  if (
    !root ||
    containerRect.width <= 0 ||
    containerRect.height <= 0
  ) {
    return [];
  }
  const rects: LayoutRect[] = [];
  const bars = root.querySelectorAll<HTMLElement>(
    ".neo-reader-topbar, .neo-reader-footer",
  );
  for (const bar of Array.from(bars)) {
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const left = Math.max(rect.left, containerRect.left);
    const top = Math.max(rect.top, containerRect.top);
    const right = Math.min(rect.right, containerRect.right);
    const bottom = Math.min(rect.bottom, containerRect.bottom);
    if (right <= left || bottom <= top) continue;
    rects.push({
      left: left - containerRect.left,
      top: top - containerRect.top,
      right: right - containerRect.left,
      bottom: bottom - containerRect.top,
    });
  }
  return rects;
}

function findContextCardPosition({
  anchor,
  cardWidth,
  cardHeight,
  containerWidth,
  containerHeight,
  showTtsBar,
  handleRects,
  barRects,
}: {
  anchor: ContextCardAnchor;
  cardWidth: number;
  cardHeight: number;
  containerWidth: number;
  containerHeight: number;
  showTtsBar: boolean;
  handleRects: LayoutRect[];
  barRects: LayoutRect[];
}): { left: number; top: number } {
  const obstacleRects = [...handleRects, ...barRects];
  const minLeft = CARD_SIDE_MARGIN_PX;
  const maxLeft = Math.max(
    minLeft,
    containerWidth - cardWidth - CARD_SIDE_MARGIN_PX,
  );
  const minTop = CARD_MIN_TOP_PX;
  const maxTop = Math.max(
    minTop,
    containerHeight -
      cardHeight -
      (showTtsBar ? CARD_TTS_BOTTOM_MARGIN_PX : CARD_BOTTOM_MARGIN_PX),
  );
  const idealLeft = clampValue(anchor.x - cardWidth / 2, minLeft, maxLeft);
  const aboveTop = anchor.top - cardHeight - 10;
  const belowTop = anchor.bottom + 14;

  const scoreVertical = (top: number) => {
    const bottom = top + cardHeight;
    if (bottom <= anchor.top - 10) {
      return Math.max(0, anchor.top - 10 - bottom);
    }
    if (top >= anchor.bottom + 10) {
      return top - (anchor.bottom + 10) + 4;
    }
    // Prefer positions that do not cover the anchor text unless there is no
    // alternative.
    return 500 + Math.abs(top - anchor.top);
  };

  const findBest = (gap: number) => {
    const obstacles = obstacleRects.map((rect) => inflateRect(rect, gap));
    const xs = uniquePositions(
      [
        idealLeft,
        minLeft,
        maxLeft,
        ...obstacles.flatMap((obstacle) => [
          obstacle.left - cardWidth,
          obstacle.right,
        ]),
      ],
      minLeft,
      maxLeft,
    );
    const ys = uniquePositions(
      [
        aboveTop,
        belowTop,
        minTop,
        maxTop,
        ...obstacles.flatMap((obstacle) => [
          obstacle.top - cardHeight,
          obstacle.bottom,
        ]),
      ],
      minTop,
      maxTop,
    );

    let best: { left: number; top: number; score: number } | null = null;
    for (const top of ys) {
      for (const left of xs) {
        const rect: LayoutRect = {
          left,
          top,
          right: left + cardWidth,
          bottom: top + cardHeight,
        };
        if (obstacles.some((obstacle) => rectsIntersect(rect, obstacle))) {
          continue;
        }
        const score =
          scoreVertical(top) + Math.abs(left - idealLeft) * 0.35;
        if (!best || score < best.score) {
          best = { left, top, score };
        }
      }
    }
    return best;
  };

  for (const gap of [CARD_HANDLE_GAP_PX, 4, 0]) {
    const best = findBest(gap);
    if (best) return { left: best.left, top: best.top };
  }

  // Extremely small viewport: pick the position with the least obstacle
  // overlap rather than clamping blindly onto a handle or UI bar.
  const xs = uniquePositions(
    [
      idealLeft,
      minLeft,
      maxLeft,
      ...obstacleRects.flatMap((rect) => [rect.left - cardWidth, rect.right]),
    ],
    minLeft,
    maxLeft,
  );
  const ys = uniquePositions(
    [
      aboveTop,
      belowTop,
      minTop,
      maxTop,
      ...obstacleRects.flatMap((rect) => [
        rect.top - cardHeight,
        rect.bottom,
      ]),
    ],
    minTop,
    maxTop,
  );
  let fallback: { left: number; top: number; score: number } | null = null;
  for (const top of ys) {
    for (const left of xs) {
      const rect: LayoutRect = {
        left,
        top,
        right: left + cardWidth,
        bottom: top + cardHeight,
      };
      let overlapArea = 0;
      for (const bar of barRects) {
        const overlapWidth = Math.max(
          0,
          Math.min(rect.right, bar.right) - Math.max(rect.left, bar.left),
        );
        const overlapHeight = Math.max(
          0,
          Math.min(rect.bottom, bar.bottom) - Math.max(rect.top, bar.top),
        );
        overlapArea += overlapWidth * overlapHeight;
      }
      let handleOverlapArea = 0;
      for (const handle of handleRects) {
        const overlapWidth = Math.max(
          0,
          Math.min(rect.right, handle.right) -
            Math.max(rect.left, handle.left),
        );
        const overlapHeight = Math.max(
          0,
          Math.min(rect.bottom, handle.bottom) -
            Math.max(rect.top, handle.top),
        );
        handleOverlapArea += overlapWidth * overlapHeight;
      }
      const score =
        overlapArea * 10000 +
        handleOverlapArea * 100 +
        scoreVertical(top) +
        Math.abs(left - idealLeft) * 0.35;
      if (!fallback || score < fallback.score) {
        fallback = { left, top, score };
      }
    }
  }
  return fallback
    ? { left: fallback.left, top: fallback.top }
    : { left: idealLeft, top: clampValue(belowTop, minTop, maxTop) };
}

export function DefineButton({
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
  const next = [...order];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(clamped, 0, moved);
  return next;
}

function HighlightColorPicker({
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
