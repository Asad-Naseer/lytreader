import type { ContextCardAnchor } from "./readerUtils";

const epubContainerCache = new WeakMap<HTMLElement, HTMLElement>();

export const getEpubContainer = (
  viewerEl: HTMLElement | null | undefined,
): HTMLElement | null => {
  if (!viewerEl) return null;
  const cached = epubContainerCache.get(viewerEl);
  if (cached && cached.isConnected && viewerEl.contains(cached)) {
    return cached;
  }
  const found = viewerEl.querySelector(".epub-container") as HTMLElement | null;
  if (found) {
    epubContainerCache.set(viewerEl, found);
  }
  return found;
};

export type HeldImageScrollLock = {
  targets: Array<{
    el: HTMLElement;
    prevOverflowY: string;
    prevTouchAction: string;
    prevOverscrollBehaviorY: string;
    scrollTop: number;
    scrollLeft: number;
  }>;
  docWin: Window | null;
  docScrollX: number;
  docScrollY: number;
};

export interface HeldImageState {
  el: HTMLElement;
  touchId: number;
  prevTransition: string;
  prevTransform: string;
  prevOpacity: string;
  bodyEl: HTMLElement | null;
  prevBodyContentEditable: string | null;
  ready: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  scrollLock: HeldImageScrollLock | null;
}

export interface ImageJsScrollState {
  active: boolean;
  touchId: number | null;
  lastScreenY: number;
  samples: Array<{ y: number; t: number }>;
  momentumRafId: number | null;
  boundaryStarted: boolean;
}

export interface HighlightGestureState {
  activeTouch: boolean;
  startX: number;
  startY: number;
  startScrollTop: number;
  startScrollLeft: number;
  movedOrScrolled: boolean;
  pointerStartX: number;
  pointerStartY: number;
  pointerMoved: boolean;
  lastTouchEndAt: number;
  touchStartAt: number;
  lastTouchHoldMs: number;
  mouseDownAt: number;
  lastMouseHoldMs: number;
}

export interface ViewerGestureState {
  activeTouch: boolean;
  startX: number;
  startY: number;
  touchMoved: boolean;
  lastTouchEndAt: number;
  pointerStartX: number;
  pointerStartY: number;
  pointerMoved: boolean;
}

export interface SurfaceClickParams {
  clientX: number;
  clientY: number;
  viewerRelativeX: number;
  detail: number;
  button: number;
  target: EventTarget | null;
  clickDoc: Document | null;
  isTouch: boolean;
}

export interface ScrollAnimTarget {
  el: Element | Window;
  targetTop: number;
  setAt: number;
}

export const createInitialHighlightGestureState = (): HighlightGestureState => ({
  activeTouch: false,
  startX: 0,
  startY: 0,
  startScrollTop: 0,
  startScrollLeft: 0,
  movedOrScrolled: false,
  pointerStartX: 0,
  pointerStartY: 0,
  pointerMoved: false,
  lastTouchEndAt: 0,
  touchStartAt: 0,
  lastTouchHoldMs: 0,
  mouseDownAt: 0,
  lastMouseHoldMs: 0,
});

export const createInitialViewerGestureState = (): ViewerGestureState => ({
  activeTouch: false,
  startX: 0,
  startY: 0,
  touchMoved: false,
  lastTouchEndAt: 0,
  pointerStartX: 0,
  pointerStartY: 0,
  pointerMoved: false,
});

export const createInitialImageJsScrollState = (): ImageJsScrollState => ({
  active: false,
  touchId: null,
  lastScreenY: 0,
  samples: [],
  momentumRafId: null,
  boundaryStarted: false,
});

export const getPercentageForCfi = (
  targetBook: any,
  cfi: string | null | undefined,
): number | null => {
  if (!targetBook?.locations || !cfi) return null;
  try {
    if (targetBook.locations.length() > 0) {
      const percentCfi = targetBook.locations.percentageFromCfi(cfi);
      if (typeof percentCfi === "number" && Number.isFinite(percentCfi)) {
        return Math.min(100, Math.max(0, Math.round(percentCfi * 100)));
      }
    }
  } catch {
    // Ignore if book/locations were destroyed
  }
  return null;
};

export const getActiveViewerIframe = (
  viewerEl: HTMLElement | null,
  activeContents: any,
): HTMLIFrameElement | null => {
  const candidate = activeContents?.window?.frameElement as
    | HTMLIFrameElement
    | null
    | undefined;
  if (candidate && candidate.isConnected && viewerEl?.contains(candidate)) {
    return candidate;
  }
  return viewerEl?.querySelector("iframe") ?? null;
};

export const isEpubContainerVerticallyScrollable = (
  epubContainer: HTMLElement | null,
): epubContainer is HTMLElement => {
  if (!epubContainer || epubContainer.clientHeight <= 0) return false;
  const overflowY = getComputedStyle(epubContainer).overflowY;
  if (
    overflowY !== "auto" &&
    overflowY !== "scroll" &&
    overflowY !== "overlay"
  ) {
    return false;
  }
  return epubContainer.scrollHeight > epubContainer.clientHeight + 3;
};

export const isIframeDocVerticallyScrollable = (
  iframe: HTMLIFrameElement | null,
  docWin: Window | null | undefined,
  doc: Document | null | undefined,
  docEl: HTMLElement | null | undefined,
): boolean => {
  if (!iframe || !docWin || !docEl || docEl.clientHeight <= 0) return false;
  const scrollingAttr = (
    iframe.getAttribute("scrolling") || ""
  ).toLowerCase();
  if (scrollingAttr === "no") return false;

  const docElOverflowY = docWin.getComputedStyle(docEl).overflowY;
  if (docElOverflowY === "hidden" || docElOverflowY === "clip") {
    return false;
  }
  if ((docElOverflowY === "visible" || !docElOverflowY) && doc?.body) {
    const bodyOverflowY = docWin.getComputedStyle(doc.body).overflowY;
    if (bodyOverflowY === "hidden" || bodyOverflowY === "clip") {
      return false;
    }
  }

  return docEl.scrollHeight > docEl.clientHeight + 3;
};

export const getScrollOffsets = (
  viewerEl: HTMLElement | null,
  doc?: Document | null,
) => {
  const epubContainer = getEpubContainer(viewerEl);
  const docWin = doc?.defaultView;
  return {
    top:
      (epubContainer?.scrollTop ?? 0) +
      (docWin?.scrollY ?? doc?.documentElement?.scrollTop ?? 0),
    left:
      (epubContainer?.scrollLeft ?? 0) +
      (docWin?.scrollX ?? doc?.documentElement?.scrollLeft ?? 0),
  };
};

export const applyVerticalScrollDelta = (
  viewerEl: HTMLElement | null,
  activeContents: any,
  doc: Document,
  dy: number,
) => {
  const epubContainer = getEpubContainer(viewerEl);

  if (isEpubContainerVerticallyScrollable(epubContainer)) {
    const prevTop = epubContainer.scrollTop;
    const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
    const nextTop = Math.max(0, Math.min(maxTop, prevTop + dy));
    epubContainer.scrollTop = nextTop;
    const actualTop = epubContainer.scrollTop;
    return {
      scrolled: actualTop - prevTop,
      remaining: dy - (actualTop - prevTop),
      isAtTop: actualTop <= 3,
      isAtBottom: actualTop >= maxTop - 3,
    };
  }

  const iframe =
    (doc.defaultView?.frameElement as HTMLIFrameElement | null) ??
    getActiveViewerIframe(viewerEl, activeContents);
  const docWin = doc.defaultView ?? null;
  const docEl = doc.documentElement as HTMLElement | null;

  if (
    docWin &&
    docEl &&
    isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
  ) {
    const prevTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
    const maxTop = docEl.scrollHeight - docEl.clientHeight;
    const nextTop = Math.max(0, Math.min(maxTop, prevTop + dy));
    docWin.scrollTo(docWin.scrollX ?? docEl.scrollLeft ?? 0, nextTop);
    const actualTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
    return {
      scrolled: actualTop - prevTop,
      remaining: dy - (actualTop - prevTop),
      isAtTop: actualTop <= 3,
      isAtBottom: actualTop >= maxTop - 3,
    };
  }

  return {
    scrolled: 0,
    remaining: dy,
    isAtTop: true,
    isAtBottom: true,
  };
};

export const lockScrollForHeldImage = (
  viewerEl: HTMLElement | null,
  activeContents: any,
  doc: Document,
  imgTarget: HTMLElement,
): HeldImageScrollLock => {
  const targets: HeldImageScrollLock["targets"] = [];
  const seen = new Set<HTMLElement>();

  const lockEl = (
    el: HTMLElement | null | undefined,
    lockOverflowY: boolean,
  ) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    targets.push({
      el,
      prevOverflowY: el.style.overflowY,
      prevTouchAction: el.style.touchAction,
      prevOverscrollBehaviorY: el.style.overscrollBehaviorY,
      scrollTop: el.scrollTop,
      scrollLeft: el.scrollLeft,
    });
    if (lockOverflowY) {
      el.style.overflowY = "hidden";
    }
    el.style.touchAction = "none";
    el.style.overscrollBehaviorY = "none";
  };

  const epubContainer = getEpubContainer(viewerEl);
  if (isEpubContainerVerticallyScrollable(epubContainer)) {
    lockEl(epubContainer, true);
  }

  const iframe =
    (doc.defaultView?.frameElement as HTMLIFrameElement | null) ??
    getActiveViewerIframe(viewerEl, activeContents);
  const docWin = doc.defaultView ?? null;
  const docEl = doc.documentElement as HTMLElement | null;
  const iframeScrollable = isIframeDocVerticallyScrollable(
    iframe,
    docWin,
    doc,
    docEl,
  );
  const docScrollX = docWin?.scrollX ?? docEl?.scrollLeft ?? 0;
  const docScrollY = docWin?.scrollY ?? docEl?.scrollTop ?? 0;

  if (docEl) {
    lockEl(docEl, iframeScrollable);
  }
  if (doc.body) {
    lockEl(doc.body, false);
  }
  lockEl(imgTarget, false);

  return {
    targets,
    docWin,
    docScrollX,
    docScrollY,
  };
};

export const restoreHeldImageScrollLock = (
  scrollLock: HeldImageScrollLock | null,
) => {
  if (!scrollLock) return;
  for (const entry of scrollLock.targets) {
    entry.el.style.overflowY = entry.prevOverflowY;
    entry.el.style.touchAction = entry.prevTouchAction;
    entry.el.style.overscrollBehaviorY = entry.prevOverscrollBehaviorY;
    if (
      entry.prevOverflowY !== "hidden" &&
      Math.abs(entry.el.scrollTop - entry.scrollTop) > 1
    ) {
      entry.el.scrollTop = entry.scrollTop;
    }
    if (Math.abs(entry.el.scrollLeft - entry.scrollLeft) > 1) {
      entry.el.scrollLeft = entry.scrollLeft;
    }
  }
  if (
    scrollLock.docWin &&
    typeof scrollLock.docWin.scrollTo === "function"
  ) {
    const currX = scrollLock.docWin.scrollX ?? 0;
    const currY = scrollLock.docWin.scrollY ?? 0;
    if (
      Math.abs(currX - scrollLock.docScrollX) > 1 ||
      Math.abs(currY - scrollLock.docScrollY) > 1
    ) {
      scrollLock.docWin.scrollTo(
        scrollLock.docScrollX,
        scrollLock.docScrollY,
      );
    }
  }
};

export const stopImageScrollMomentum = (jsScroll: ImageJsScrollState) => {
  if (jsScroll.momentumRafId !== null) {
    cancelAnimationFrame(jsScroll.momentumRafId);
    jsScroll.momentumRafId = null;
  }
};

export const clearHeldImageState = (heldImageRef: {
  current: HeldImageState | null;
}) => {
  const held = heldImageRef.current;
  if (!held) return;
  if (held.timer) {
    clearTimeout(held.timer);
  }
  held.el.style.transition = held.prevTransition;
  held.el.style.transform = held.prevTransform;
  held.el.style.opacity = held.prevOpacity;
  if (held.bodyEl && held.prevBodyContentEditable !== null) {
    held.bodyEl.setAttribute("contenteditable", held.prevBodyContentEditable);
  }
  restoreHeldImageScrollLock(held.scrollLock);
  heldImageRef.current = null;
};

export const getActiveScrollInfo = (
  viewerEl: HTMLElement | null,
  activeContents: any,
) => {
  const epubContainer = getEpubContainer(viewerEl);
  const iframe = getActiveViewerIframe(viewerEl, activeContents);
  const doc = iframe?.contentDocument;
  const docWin = iframe?.contentWindow;
  const docEl = doc?.documentElement;

  if (isEpubContainerVerticallyScrollable(epubContainer)) {
    const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
    const scrollTop = epubContainer.scrollTop;
    return {
      scrollTop,
      maxTop,
      isAtTop: scrollTop <= 3,
      isAtBottom: scrollTop >= maxTop - 3,
    };
  }

  if (
    docWin &&
    docEl &&
    isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
  ) {
    const maxTop = docEl.scrollHeight - docEl.clientHeight;
    const scrollTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
    return {
      scrollTop,
      maxTop,
      isAtTop: scrollTop <= 3,
      isAtBottom: scrollTop >= maxTop - 3,
    };
  }

  return {
    scrollTop: 0,
    maxTop: 0,
    isAtTop: true,
    isAtBottom: true,
  };
};

export const getImageTarget = (
  target: EventTarget | null,
): HTMLElement | null => {
  const node = target as Node | null;
  if (!node) return null;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el || typeof el.closest !== "function") return null;
  const img = el.closest("img");
  if (img) return img as HTMLElement;
  const svgImg = el.closest("image");
  if (svgImg) return svgImg as unknown as HTMLElement;
  const svg = el.closest("svg");
  if (svg) {
    const innerImage = svg.querySelector("image");
    if (innerImage) return innerImage as unknown as HTMLElement;
  }
  return null;
};

export const isImageOnlyInternalLink = (
  el: Element | null,
): el is HTMLAnchorElement => {
  if (!el || el.tagName.toLowerCase() !== "a") return false;
  const anchor = el as HTMLAnchorElement;
  const href = anchor.getAttribute("href");
  if (!href) return false;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return false;
  if (anchor.textContent?.trim()) return false;
  return Boolean(anchor.querySelector("img, image"));
};

// Some EPUBs wrap cover/frontmatter images in links (often back to the nav/TOC).
// Keep image interactions from triggering that link navigation.
export const suppressImageOnlyLinkNavigation = (doc: Document) => {
  doc.querySelectorAll("a[href]").forEach((el) => {
    if (!isImageOnlyInternalLink(el)) return;
    el.onclick = (event: MouseEvent) => {
      event.preventDefault();
    };
  });
};

export const dataUrlToBlobUrl = (dataUrl: string): string | null => {
  try {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const payload = dataUrl.slice(commaIdx + 1);
    const mimeMatch = /^data:([^;,]+)/i.exec(header);
    const mime = mimeMatch?.[1] || "image/png";

    let blob: Blob;
    if (/;base64/i.test(header)) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      blob = new Blob([bytes], { type: mime });
    } else {
      const decoded = decodeURIComponent(payload);
      blob = new Blob([decoded], { type: mime });
    }

    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
};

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

const isInlineTextHost = (el: Element): boolean => {
  const tag = el.tagName;
  if (
    tag === "BR" ||
    tag === "HR" ||
    tag === "IMG" ||
    tag === "SVG" ||
    tag === "VIDEO" ||
    tag === "AUDIO" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON"
  ) {
    return false;
  }
  const display =
    el.ownerDocument?.defaultView?.getComputedStyle(el).display ?? "";
  if (!display) {
    return true;
  }
  return (
    display === "inline" ||
    display === "contents" ||
    display.startsWith("ruby")
  );
};

const findEdgeTextInInline = (
  root: Node,
  direction: 1 | -1,
): Text | null => {
  const children = root.childNodes;
  for (
    let i = direction > 0 ? 0 : children.length - 1;
    i >= 0 && i < children.length;
    i += direction
  ) {
    const child = children[i];
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child as Text).nodeValue) return child as Text;
      continue;
    }
    if (child.nodeType === Node.ELEMENT_NODE) {
      if (!isInlineTextHost(child as Element)) return null;
      const found = findEdgeTextInInline(child, direction);
      if (found) return found;
    }
  }
  return null;
};

const getAdjacentInlineTextNode = (
  doc: Document,
  textNode: Text,
  direction: 1 | -1,
): Text | null => {
  let current: Node | null = textNode;
  while (current && current !== doc.body && current !== doc.documentElement) {
    let sibling =
      direction > 0 ? current.nextSibling : current.previousSibling;
    while (sibling) {
      if (sibling.nodeType === Node.TEXT_NODE) {
        if ((sibling as Text).nodeValue) return sibling as Text;
      } else if (sibling.nodeType === Node.ELEMENT_NODE) {
        const el = sibling as Element;
        if (!isInlineTextHost(el)) return null;
        const found = findEdgeTextInInline(el, direction);
        if (found) return found;
      }
      sibling = direction > 0 ? sibling.nextSibling : sibling.previousSibling;
    }
    const parent: Node | null = current.parentNode;
    if (!parent || parent === doc.body) return null;
    if (
      parent.nodeType === Node.ELEMENT_NODE &&
      !isInlineTextHost(parent as Element)
    ) {
      return null;
    }
    current = parent;
  }
  return null;
};

export const getWordRangeAtPoint = (
  doc: Document | null | undefined,
  clientX: number,
  clientY: number,
): Range | null => {
  if (!doc?.body) return null;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;

  const anyDoc = doc as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  let caretNode: Node | null = null;
  let caretOffset = 0;

  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const r = anyDoc.caretRangeFromPoint(clientX, clientY);
    if (r) {
      caretNode = r.startContainer;
      caretOffset = r.startOffset;
    }
  } else if (typeof anyDoc.caretPositionFromPoint === "function") {
    const pos = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      caretNode = pos.offsetNode;
      caretOffset = pos.offset;
    }
  }

  const buildWordRangeAt = (textNode: Text, rawOffset: number): Range | null => {
    const text = textNode.nodeValue ?? "";
    if (!text.trim()) return null;

    let idx = Math.max(0, Math.min(text.length - 1, rawOffset));
    if (/\s/.test(text[idx])) {
      if (idx > 0 && !/\s/.test(text[idx - 1])) {
        idx -= 1;
      } else if (idx + 1 < text.length && !/\s/.test(text[idx + 1])) {
        idx += 1;
      } else {
        let left = idx - 1;
        let right = idx + 1;
        let found = -1;
        while (left >= 0 || right < text.length) {
          if (left >= 0 && !/\s/.test(text[left])) {
            found = left;
            break;
          }
          if (right < text.length && !/\s/.test(text[right])) {
            found = right;
            break;
          }
          left--;
          right++;
        }
        if (found === -1) return null;
        idx = found;
      }
    }

    let start = idx;
    let end = idx + 1;
    while (start > 0 && !/\s/.test(text[start - 1])) {
      start--;
    }
    while (end < text.length && !/\s/.test(text[end])) {
      end++;
    }
    if (start >= end) return null;

    // Words split by inline markup (e.g. <em>Wall</em>breaker) should still be
    // selected as one word when extending a highlight.
    let startNode: Node = textNode;
    let startOffset = start;
    if (start === 0) {
      let prev = getAdjacentInlineTextNode(doc, textNode, -1);
      while (prev) {
        const prevText = prev.nodeValue ?? "";
        if (!prevText) {
          prev = getAdjacentInlineTextNode(doc, prev, -1);
          continue;
        }
        if (/\s/.test(prevText[prevText.length - 1])) break;
        let prevStart = prevText.length;
        while (prevStart > 0 && !/\s/.test(prevText[prevStart - 1])) {
          prevStart--;
        }
        startNode = prev;
        startOffset = prevStart;
        if (prevStart > 0) break;
        prev = getAdjacentInlineTextNode(doc, prev, -1);
      }
    }

    let endNode: Node = textNode;
    let endOffset = end;
    if (end === text.length) {
      let next = getAdjacentInlineTextNode(doc, textNode, 1);
      while (next) {
        const nextText = next.nodeValue ?? "";
        if (!nextText) {
          next = getAdjacentInlineTextNode(doc, next, 1);
          continue;
        }
        if (/\s/.test(nextText[0])) break;
        let nextEnd = 0;
        while (nextEnd < nextText.length && !/\s/.test(nextText[nextEnd])) {
          nextEnd++;
        }
        endNode = next;
        endOffset = nextEnd;
        if (nextEnd < nextText.length) break;
        next = getAdjacentInlineTextNode(doc, next, 1);
      }
    }

    try {
      const range = doc.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      return range;
    } catch {
      return null;
    }
  };

  const isRangeNearPoint = (range: Range, maxDist = 42): boolean => {
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 0 || r.height > 0,
    );
    for (const r of rects) {
      const dx =
        clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy =
        clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      if (Math.hypot(dx, dy) <= maxDist) return true;
    }
    return false;
  };

  if (caretNode && caretNode.nodeType === Node.TEXT_NODE) {
    const wordRange = buildWordRangeAt(caretNode as Text, caretOffset);
    if (wordRange && isRangeNearPoint(wordRange, 48)) {
      return wordRange;
    }
  }

  // Fallback: locate the closest visible text node / word near the tapped coordinates
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let bestTextNode: Text | null = null;
  let bestNodeDist = Infinity;

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (textNode.nodeValue && /\S/.test(textNode.nodeValue)) {
      const r = doc.createRange();
      r.selectNodeContents(textNode);
      const rects = r.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        if (rect.width <= 0 && rect.height <= 0) continue;
        const dx =
          clientX < rect.left
            ? rect.left - clientX
            : clientX > rect.right
              ? clientX - rect.right
              : 0;
        const dy =
          clientY < rect.top
            ? rect.top - clientY
            : clientY > rect.bottom
              ? clientY - rect.bottom
              : 0;
        if (dx <= 90 && dy <= 44) {
          const score = dy * 3 + dx;
          if (score < bestNodeDist) {
            bestNodeDist = score;
            bestTextNode = textNode;
          }
        }
      }
    }
    current = walker.nextNode();
  }

  if (!bestTextNode) return null;

  const text = bestTextNode.nodeValue ?? "";
  let bestWordRange: Range | null = null;
  let bestWordDist = Infinity;
  const tokenRe = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    const r = buildWordRangeAt(bestTextNode, match.index);
    if (!r) continue;
    const rects = r.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.width <= 0 && rect.height <= 0) continue;
      const dx =
        clientX < rect.left
          ? rect.left - clientX
          : clientX > rect.right
            ? clientX - rect.right
            : 0;
      const dy =
        clientY < rect.top
          ? rect.top - clientY
          : clientY > rect.bottom
            ? clientY - rect.bottom
            : 0;
      const score = dy * 3 + dx;
      if (score < bestWordDist) {
        bestWordDist = score;
        bestWordRange = r;
      }
    }
  }

  return bestWordRange;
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