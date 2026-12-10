import type { ContextCardAnchor } from "./readerUtils";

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
  const epubContainer = viewerEl?.querySelector(".epub-container");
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
  const epubContainer = viewerEl?.querySelector(
    ".epub-container",
  ) as HTMLElement | null;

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

  const epubContainer = viewerEl?.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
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
  const epubContainer = viewerEl?.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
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