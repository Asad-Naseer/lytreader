import type {
  SelectionHandleEdge,
  SelectionHandlePoint,
  SelectionOverlayGeometry,
  SelectionOverlayRect,
} from "./readerUtils";
import type { CustomSelectionEntry, SelectionDragState } from "./selectionTypes";

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const normalizeSelectionRects = (
  rects: SelectionOverlayRect[],
): SelectionOverlayRect[] => {
  const EPS = 0.5;
  const bounds = rects
    .map((rect) => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }))
    .filter(
      (rect) =>
        rect.right - rect.left >= EPS && rect.bottom - rect.top >= EPS,
    );
  if (bounds.length === 0) return [];

  // Larger boxes first so full-line boxes absorb contained inline fragments.
  bounds.sort((a, b) => {
    const areaA = (a.right - a.left) * (a.bottom - a.top);
    const areaB = (b.right - b.left) * (b.bottom - b.top);
    return areaB - areaA || a.top - b.top || a.left - b.left;
  });

  const disjoint: RectBounds[] = [];
  for (const rect of bounds) {
    let pieces: RectBounds[] = [rect];
    for (const solid of disjoint) {
      const next: RectBounds[] = [];
      for (const piece of pieces) {
        if (
          solid.right <= piece.left + EPS ||
          solid.left >= piece.right - EPS ||
          solid.bottom <= piece.top + EPS ||
          solid.top >= piece.bottom - EPS
        ) {
          next.push(piece);
          continue;
        }
        if (piece.left < solid.left - EPS) {
          next.push({
            left: piece.left,
            right: solid.left,
            top: piece.top,
            bottom: piece.bottom,
          });
        }
        if (solid.right < piece.right - EPS) {
          next.push({
            left: solid.right,
            right: piece.right,
            top: piece.top,
            bottom: piece.bottom,
          });
        }
        const midLeft = Math.max(piece.left, solid.left);
        const midRight = Math.min(piece.right, solid.right);
        if (piece.top < solid.top - EPS) {
          next.push({
            left: midLeft,
            right: midRight,
            top: piece.top,
            bottom: solid.top,
          });
        }
        if (solid.bottom < piece.bottom - EPS) {
          next.push({
            left: midLeft,
            right: midRight,
            top: solid.bottom,
            bottom: piece.bottom,
          });
        }
      }
      pieces = next.filter(
        (piece) =>
          piece.right - piece.left >= EPS &&
          piece.bottom - piece.top >= EPS,
      );
      if (pieces.length === 0) break;
    }
    disjoint.push(...pieces);
  }

  // Join touching fragments on the same line so adjacent inline spans render
  // as one continuous highlight without seam artifacts.
  const merged: RectBounds[] = [];
  const sorted = [...disjoint].sort(
    (a, b) => a.top - b.top || a.left - b.left || a.bottom - b.bottom,
  );
  for (const rect of sorted) {
    const target = { ...rect };
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        const existing = merged[i];
        if (
          Math.abs(existing.top - target.top) <= EPS &&
          Math.abs(existing.bottom - target.bottom) <= EPS &&
          target.left <= existing.right + EPS &&
          target.right >= existing.left - EPS
        ) {
          target.left = Math.min(target.left, existing.left);
          target.right = Math.max(target.right, existing.right);
          target.top = Math.min(target.top, existing.top);
          target.bottom = Math.max(target.bottom, existing.bottom);
          merged.splice(i, 1);
          mergedAny = true;
        }
      }
    }
    merged.push(target);
  }

  return merged
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .map((rect) => ({
      left: rect.left,
      top: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }));
};

export const getRangeBoundaryClientRect = (
  entry: CustomSelectionEntry,
  edge: SelectionHandleEdge,
  resolveSelectionIframe: (contents: any, doc?: Document | null) => Element | null,
): {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
} | null => {
  const iframeEl =
    entry.iframeEl ?? resolveSelectionIframe(entry.contents, entry.doc);
  if (!iframeEl) return null;
  const iframeRect = iframeEl.getBoundingClientRect();
  let local: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    height: number;
  } | null = null;
  try {
    const boundary = entry.doc.createRange();
    const node =
      edge === "start"
        ? entry.range.startContainer
        : entry.range.endContainer;
    const offset =
      edge === "start" ? entry.range.startOffset : entry.range.endOffset;
    boundary.setStart(node, offset);
    boundary.collapse(true);
    const rect = boundary.getBoundingClientRect();
    if (
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.right) &&
      Number.isFinite(rect.bottom) &&
      rect.height > 0
    ) {
      local = {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
      };
    }
  } catch {
    local = null;
  }
  if (!local) {
    const raw = Array.from(entry.range.getClientRects()).filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    if (raw.length > 0) {
      const rect = edge === "start" ? raw[0] : raw[raw.length - 1];
      local = {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
      };
    }
  }
  if (!local) return null;
  return {
    left: iframeRect.left + local.left,
    right: iframeRect.left + local.right,
    top: iframeRect.top + local.top,
    bottom: iframeRect.top + local.bottom,
    height: local.height,
  };
};

export const measureSelectionGeometry = (
  entry: CustomSelectionEntry,
  deps: {
    readerViewportRef: { readonly current: HTMLDivElement | null };
    selectionDragRef: { readonly current: SelectionDragState | null };
    selectionGeometryRef: { readonly current: SelectionOverlayGeometry | null };
    resolveSelectionIframe: (contents: any, doc?: Document | null) => Element | null;
  },
): SelectionOverlayGeometry | null => {
  const {
    readerViewportRef,
    selectionDragRef,
    selectionGeometryRef,
    resolveSelectionIframe,
  } = deps;
  const container = readerViewportRef.current;
  const iframeEl =
    entry.iframeEl ?? resolveSelectionIframe(entry.contents, entry.doc);
  if (!container || !iframeEl) return null;
  if (
    !entry.doc.contains(entry.range.startContainer) ||
    !entry.doc.contains(entry.range.endContainer)
  ) {
    return null;
  }

  const containerRect = container.getBoundingClientRect();
  const iframeRect = iframeEl.getBoundingClientRect();
  const clipLeft = Math.max(containerRect.left, iframeRect.left);
  const clipTop = Math.max(containerRect.top, iframeRect.top);
  const clipRight = Math.min(containerRect.right, iframeRect.right);
  const clipBottom = Math.min(containerRect.bottom, iframeRect.bottom);
  if (clipRight <= clipLeft || clipBottom <= clipTop) return null;

  const rects: SelectionOverlayRect[] = [];
  const rawRects = Array.from(entry.range.getClientRects());
  for (const raw of rawRects) {
    if (raw.width <= 0 || raw.height <= 0) continue;
    const absLeft = iframeRect.left + raw.left;
    const absTop = iframeRect.top + raw.top;
    const absRight = iframeRect.left + raw.right;
    const absBottom = iframeRect.top + raw.bottom;
    const left = Math.max(absLeft, clipLeft) - containerRect.left;
    const top = Math.max(absTop, clipTop) - containerRect.top;
    const right = Math.min(absRight, clipRight) - containerRect.left;
    const bottom = Math.min(absBottom, clipBottom) - containerRect.top;
    if (right - left < 0.5 || bottom - top < 0.5) continue;
    rects.push({
      left,
      top,
      width: right - left,
      height: bottom - top,
    });
  }
  const normalizedRects = normalizeSelectionRects(rects);
  if (normalizedRects.length === 0) return null;

  const clampX = (value: number) =>
    Math.max(12, Math.min(containerRect.width - 12, value));
  const makePoint = (
    edge: SelectionHandleEdge,
  ): SelectionHandlePoint | null => {
    // Use the actual range boundary caret rather than the first/last
    // visible normalized rect. Sorting rects by top-left interleaves
    // columns in a spread and misplaces offscreen endpoints on the
    // current page.
    const boundary = getRangeBoundaryClientRect(entry, edge, resolveSelectionIframe);
    if (!boundary) return null;
    const anchorX = edge === "start" ? boundary.left : boundary.right;
    const lineTop = boundary.top;
    const lineBottom = boundary.bottom;
    if (
      anchorX < clipLeft - 0.5 ||
      anchorX > clipRight + 0.5 ||
      lineBottom <= clipTop + 0.5 ||
      lineTop >= clipBottom - 0.5
    ) {
      return null;
    }
    const rectTop = lineTop - containerRect.top;
    const height = Math.max(1, lineBottom - lineTop);
    const spaceBelow = containerRect.height - (rectTop + height);
    const spaceAbove = rectTop;
    const placement: "above" | "below" =
      spaceBelow >= 46 || spaceBelow >= spaceAbove ? "below" : "above";
    return {
      x: clampX(anchorX - containerRect.left),
      y: placement === "below" ? rectTop + height : rectTop,
      placement,
    };
  };

  let start = makePoint("start");
  let end = makePoint("end");
  const drag = selectionDragRef.current;
  if (
    drag &&
    drag.entry === entry &&
    drag.hasMoved &&
    drag.movingSide &&
    drag.movingSide !== drag.edge
  ) {
    const swapped = start;
    start = end;
    end = swapped;
  }
  if (drag && drag.entry === entry) {
    // Keep the actively dragged handle mounted even if a page turn or
    // layout refresh temporarily moves its endpoint offscreen. Unmounting
    // the handle would drop pointer capture and could strand the drag.
    const previous = selectionGeometryRef.current;
    if (!start && drag.edge === "start" && previous?.start) {
      start = previous.start;
    }
    if (!end && drag.edge === "end" && previous?.end) {
      end = previous.end;
    }
  }
  return { rects: normalizedRects, start, end };
};

