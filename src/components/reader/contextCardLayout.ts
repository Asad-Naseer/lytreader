import type { ContextCardAnchor } from "./readerUtils";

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

export function getHandleObstacleRects(container: HTMLElement): LayoutRect[] {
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

export function getUiBarObstacleRects(container: HTMLElement): LayoutRect[] {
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

export function findContextCardPosition({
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
