import type { ContextCardAnchor } from "./readerUtils";

export const getVisibleRectForRange = (
  range: Range | null | undefined,
  container: HTMLElement | null,
  iframeEl: Element | null | undefined,
  preferredPoint?: { x: number; y: number } | null,
): DOMRect | null => {
  if (!range) return null;
  const rects = Array.from(range.getClientRects?.() ?? []).filter(
    (r) => r.width > 0 || r.height > 0,
  );
  if (rects.length === 0) {
    return range.getBoundingClientRect?.() ?? null;
  }
  if (!container) {
    return range.getBoundingClientRect?.() ?? rects[0];
  }

  const containerRect = container.getBoundingClientRect();
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetX = iframeRect ? iframeRect.left : 0;
  const offsetY = iframeRect ? iframeRect.top : 0;

  const visible = rects.filter(
    (r) =>
      offsetX + r.right > containerRect.left - 8 &&
      offsetX + r.left < containerRect.right + 8 &&
      offsetY + r.bottom > containerRect.top - 8 &&
      offsetY + r.top < containerRect.bottom + 8,
  );

  if (visible.length === 0) {
    return range.getBoundingClientRect?.() ?? rects[0];
  }

  if (preferredPoint) {
    let best = visible[0];
    let bestDist = Infinity;
    for (const r of visible) {
      const dx =
        preferredPoint.x < r.left
          ? r.left - preferredPoint.x
          : preferredPoint.x > r.right
            ? preferredPoint.x - r.right
            : 0;
      const dy =
        preferredPoint.y < r.top
          ? r.top - preferredPoint.y
          : preferredPoint.y > r.bottom
            ? preferredPoint.y - r.bottom
            : 0;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = r;
      }
    }
    return best;
  }

  const lastRect = visible[visible.length - 1];
  const sameColumn = visible.filter((r) => {
    const wrappedAcrossColumns =
      r.bottom < lastRect.top - 20 &&
      lastRect.left - r.right > containerRect.width * 0.12;
    if (wrappedAcrossColumns) return false;
    const rCenter = (r.left + r.right) / 2;
    const lastCenter = (lastRect.left + lastRect.right) / 2;
    return (
      Math.abs(rCenter - lastCenter) < Math.max(260, containerRect.width * 0.55)
    );
  });

  const targetRects = sameColumn.length > 0 ? sameColumn : [lastRect];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of targetRects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
};

export const combineDomRanges = (
  doc: Document | null | undefined,
  aRange: Range,
  bRange: Range,
): Range | null => {
  if (!doc) return null;
  try {
    const startRange =
      aRange.compareBoundaryPoints(Range.START_TO_START, bRange) <= 0
        ? aRange
        : bRange;
    const endRange =
      aRange.compareBoundaryPoints(Range.END_TO_END, bRange) >= 0
        ? aRange
        : bRange;
    const combined = doc.createRange();
    combined.setStart(startRange.startContainer, startRange.startOffset);
    combined.setEnd(endRange.endContainer, endRange.endOffset);
    return combined;
  } catch {
    return null;
  }
};

export const adjustDomRangeWithTarget = (
  doc: Document | null | undefined,
  anchorRange: Range,
  targetRange: Range,
  isPointTap: boolean,
): Range | null => {
  if (!doc) return null;
  try {
    const anchorStartsBeforeTarget =
      anchorRange.compareBoundaryPoints(Range.START_TO_START, targetRange) <= 0;
    const anchorEndsAfterTarget =
      anchorRange.compareBoundaryPoints(Range.END_TO_END, targetRange) >= 0;

    // Target word is inside the current highlight/selection.
    if (anchorStartsBeforeTarget && anchorEndsAfterTarget) {
      if (!isPointTap) {
        // An explicit drag selection inside the highlight defines the exact
        // new range.
        return targetRange.cloneRange();
      }

      const prefixRange = doc.createRange();
      prefixRange.setStart(
        anchorRange.startContainer,
        anchorRange.startOffset,
      );
      prefixRange.setEnd(targetRange.startContainer, targetRange.startOffset);
      const prefixLength = prefixRange
        .toString()
        .replace(/\s+/g, " ")
        .trim().length;

      const suffixRange = doc.createRange();
      suffixRange.setStart(targetRange.endContainer, targetRange.endOffset);
      suffixRange.setEnd(anchorRange.endContainer, anchorRange.endOffset);
      const suffixLength = suffixRange
        .toString()
        .replace(/\s+/g, " ")
        .trim().length;

      const trimmed = doc.createRange();
      if (prefixLength < suffixLength) {
        // Clicked word is in the left half: keep the right portion starting
        // at the word.
        trimmed.setStart(
          targetRange.startContainer,
          targetRange.startOffset,
        );
        trimmed.setEnd(anchorRange.endContainer, anchorRange.endOffset);
      } else {
        // Clicked word is in the right half (or exactly in the middle): keep
        // the left portion ending at the word.
        trimmed.setStart(
          anchorRange.startContainer,
          anchorRange.startOffset,
        );
        trimmed.setEnd(targetRange.endContainer, targetRange.endOffset);
      }
      return trimmed;
    }

    return combineDomRanges(doc, anchorRange, targetRange);
  } catch {
    return null;
  }
};

export const getCardAnchorFromRect = (
  container: HTMLElement | null,
  rect: DOMRect | null | undefined,
  iframeEl: Element | null | undefined,
): ContextCardAnchor | null => {
  if (!container || !rect) return null;

  const containerRect = container.getBoundingClientRect();
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetX = iframeRect ? iframeRect.left : 0;
  const offsetY = iframeRect ? iframeRect.top : 0;

  return {
    x: offsetX + rect.left + rect.width / 2 - containerRect.left,
    top: offsetY + rect.top - containerRect.top,
    bottom: offsetY + rect.bottom - containerRect.top,
  };
};

export const getCardAnchorFromPoint = (
  container: HTMLElement | null,
  clientX: number,
  clientY: number,
  iframeEl: Element | null | undefined,
): ContextCardAnchor | null => {
  if (!container) return null;

  const containerRect = container.getBoundingClientRect();
  const iframeRect = iframeEl?.getBoundingClientRect();
  const x = (iframeRect ? iframeRect.left : 0) + clientX - containerRect.left;
  const y = (iframeRect ? iframeRect.top : 0) + clientY - containerRect.top;

  return { x, top: y, bottom: y };
};

export const copyTextToClipboard = async (text: string): Promise<boolean> => {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    textarea.style.fontSize = "16px";
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
};