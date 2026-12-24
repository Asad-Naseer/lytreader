import { EpubCFI } from "epubjs";
import { applyMediaFixToDocument } from "./readerDocLayout";
import {
  getActiveViewerIframe,
  getEpubContainer,
  isEpubContainerVerticallyScrollable,
  isIframeDocVerticallyScrollable,
} from "./readerDomUtils";
import type { ReadingMode } from "./readerUtils";

export interface ReadingAnchor {
  cfi: string;
  topOffset: number;
  mode: ReadingMode;
}

const SKIP_ANCHOR_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "SVG",
  "MATH",
  "AUDIO",
  "VIDEO",
  "TEMPLATE",
]);

const nextAnimationFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

const getActiveContentsAndDoc = (
  viewerEl: HTMLElement | null,
  activeContents: any,
  rendition: any,
): { contents: any; iframe: HTMLIFrameElement; doc: Document } | null => {
  const iframe = getActiveViewerIframe(viewerEl, activeContents);
  const doc = iframe?.contentDocument;
  if (!iframe || !doc?.body || !doc.defaultView) return null;

  let contents = activeContents;
  if (!contents || contents.document !== doc) {
    try {
      const raw = rendition?.getContents?.();
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      contents = list.find((c: any) => c?.document === doc) ?? activeContents;
    } catch {
      // Ignore if rendition is tearing down
    }
  }

  if (!contents) return null;
  return { contents, iframe, doc };
};

const getTokenStartOffsets = (text: string): number[] => {
  const offsets: number[] = [];
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    offsets.push(match.index);
  }
  return offsets;
};

const getCharRectAtOffset = (
  charRange: Range,
  node: Text,
  offset: number,
): DOMRect | null => {
  const len = node.nodeValue?.length ?? 0;
  if (len === 0) return null;
  const start = Math.max(0, Math.min(offset, len - 1));
  const end = Math.min(len, start + 1);
  charRange.setStart(node, start);
  charRange.setEnd(node, end);

  const rects = charRange.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.width > 0 || r.height > 0) return r;
  }
  const br = charRange.getBoundingClientRect();
  return br.width > 0 || br.height > 0 ? br : null;
};

const getNonEmptyRectsForRange = (doc: Document, range: Range): DOMRect[] => {
  if (range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE) {
    const textNode = range.startContainer as Text;
    const len = textNode.nodeValue?.length ?? 0;
    if (len > 0) {
      const probe = doc.createRange();
      const start =
        range.startOffset >= len
          ? Math.max(0, len - 1)
          : Math.max(0, range.startOffset);
      const end = Math.min(len, start + 1);
      probe.setStart(textNode, start);
      probe.setEnd(textNode, end);
      const probeRects = Array.from(probe.getClientRects()).filter(
        (r) => r.width > 0 || r.height > 0,
      );
      if (probeRects.length > 0) return probeRects;
      const br = probe.getBoundingClientRect();
      if (br.width > 0 || br.height > 0) return [br];
    }
  }

  if (range.collapsed && range.startContainer.nodeType === Node.ELEMENT_NODE) {
    const child = range.startContainer.childNodes[range.startOffset];
    if (child && child.nodeType === Node.ELEMENT_NODE) {
      const br = (child as Element).getBoundingClientRect();
      if (br.width > 0 || br.height > 0) return [br];
    }
  }

  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0,
  );
  if (rects.length > 0) return rects;

  const br = range.getBoundingClientRect();
  if (br.width > 0 || br.height > 0) return [br];
  return [];
};

const buildCollapsedCfiFromOffset = (
  contents: any,
  doc: Document,
  node: Text,
  offset: number,
): string | null => {
  if (typeof contents?.cfiFromRange !== "function") return null;
  try {
    const len = node.nodeValue?.length ?? 0;
    const safeOffset = Math.max(0, Math.min(offset, len));
    const range = doc.createRange();
    range.setStart(node, safeOffset);
    range.collapse(true);
    const raw = contents.cfiFromRange(range);
    const cfi = typeof raw === "string" ? raw : raw?.toString?.() ?? "";
    return cfi || null;
  } catch {
    return null;
  }
};

const isElementHidden = (
  el: Element | null,
  win: Window,
  cache?: Map<Element, boolean>,
): boolean => {
  const check = (node: Element | null): boolean => {
    if (!node || node === node.ownerDocument?.body) return false;
    const cached = cache?.get(node);
    if (cached !== undefined) return cached;
    let result = false;
    const tag = node.tagName.toUpperCase();
    if (
      SKIP_ANCHOR_TAGS.has(tag) ||
      node.getAttribute("aria-hidden") === "true"
    ) {
      result = true;
    } else {
      const style = win.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") {
        result = true;
      } else {
        result = check(node.parentElement);
      }
    }
    cache?.set(node, result);
    return result;
  };
  return check(el);
};

export const captureReadingAnchor = (
  viewerEl: HTMLElement | null,
  activeContents: any,
  rendition: any,
  readingMode: ReadingMode,
): ReadingAnchor | null => {
  const resolved = getActiveContentsAndDoc(viewerEl, activeContents, rendition);
  if (!resolved || !viewerEl) return null;

  const { contents, iframe, doc } = resolved;
  const win = doc.defaultView!;
  const epubContainer = getEpubContainer(viewerEl);
  const viewportEl = epubContainer || viewerEl;
  const viewportRect = viewportEl.getBoundingClientRect();
  const iframeRect = iframe.getBoundingClientRect();

  if (viewportRect.width <= 0 || viewportRect.height <= 0) return null;

  const offsetLeft = iframeRect.left - viewportRect.left;
  const offsetTop = iframeRect.top - viewportRect.top;

  const divisor = rendition?.manager?.layout?.divisor;
  const isTwoColumns =
    readingMode === "paginated" &&
    (typeof divisor === "number" ? divisor > 1 : viewportRect.width > 1000);
  const firstColMaxX = isTwoColumns
    ? viewportRect.width * 0.5
    : viewportRect.width;
  const paginatedTargetY = viewportRect.height * 0.45;

  let bestTextCandidate: {
    node: Text;
    offset: number;
    topInView: number;
    leftInView: number;
  } | null = null;

  let bestFirstColCandidate: {
    node: Text;
    offset: number;
    distY: number;
    topInView: number;
  } | null = null;

  let bestAnyColCandidate: {
    node: Text;
    offset: number;
    distY: number;
    topInView: number;
  } | null = null;

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const probeRange = doc.createRange();
  const charRange = doc.createRange();
  const hiddenCache = new Map<Element, boolean>();
  let current = walker.nextNode();

  while (current) {
    const textNode = current as Text;
    current = walker.nextNode();

    const value = textNode.nodeValue;
    if (!value || !/\S/.test(value)) continue;

    // Bounding-box check first so off-screen / display:none nodes skip getComputedStyle
    probeRange.selectNodeContents(textNode);
    const nodeRect = probeRange.getBoundingClientRect();
    if (nodeRect.width <= 0 && nodeRect.height <= 0) continue;

    const nodeLeft = offsetLeft + nodeRect.left;
    const nodeRight = offsetLeft + nodeRect.right;
    const nodeTop = offsetTop + nodeRect.top;
    const nodeBottom = offsetTop + nodeRect.bottom;

    if (readingMode === "paginated") {
      if (
        nodeRight <= 4 ||
        nodeLeft >= viewportRect.width - 4 ||
        nodeBottom <= 4 ||
        nodeTop >= viewportRect.height - 4
      ) {
        continue;
      }

      if (bestFirstColCandidate && nodeLeft >= firstColMaxX) {
        continue;
      }

      if (
        bestFirstColCandidate &&
        nodeTop - paginatedTargetY >= bestFirstColCandidate.distY
      ) {
        continue;
      }

      if (isElementHidden(textNode.parentElement, win, hiddenCache)) continue;

      const tokens = getTokenStartOffsets(value);
      if (tokens.length === 0) continue;

      let startSearchIdx = 0;
      if (nodeLeft < 4 && tokens.length > 8) {
        let lo = 0;
        let hi = tokens.length - 1;
        let found = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const tr = getCharRectAtOffset(charRange, textNode, tokens[mid]);
          if (!tr) {
            lo = mid + 1;
            continue;
          }
          const rRight = offsetLeft + tr.right;
          if (rRight <= 4) {
            lo = mid + 1;
          } else {
            found = mid;
            hi = mid - 1;
          }
        }
        startSearchIdx = Math.max(0, found - 2);
      }

      for (let i = startSearchIdx; i < tokens.length; i++) {
        const off = tokens[i];
        const tr = getCharRectAtOffset(charRange, textNode, off);
        if (!tr) continue;

        const rLeft = offsetLeft + tr.left;
        const rRight = offsetLeft + tr.right;
        const rTop = offsetTop + tr.top;
        const rBottom = offsetTop + tr.bottom;

        if (rLeft >= viewportRect.width - 4) break;
        if (
          rLeft >= 4 &&
          rRight <= viewportRect.width - 4 &&
          rBottom > 4 &&
          rTop < viewportRect.height - 4
        ) {
          const midX = (rLeft + rRight) / 2;
          const midY = (rTop + rBottom) / 2;
          const distY = Math.abs(midY - paginatedTargetY);

          if (midX < firstColMaxX) {
            if (!bestFirstColCandidate || distY < bestFirstColCandidate.distY) {
              bestFirstColCandidate = {
                node: textNode,
                offset: off,
                distY,
                topInView: rTop,
              };
            } else if (rTop - paginatedTargetY >= bestFirstColCandidate.distY) {
              break;
            }
          } else if (bestFirstColCandidate) {
            break;
          }

          if (!bestAnyColCandidate || distY < bestAnyColCandidate.distY) {
            bestAnyColCandidate = {
              node: textNode,
              offset: off,
              distY,
              topInView: rTop,
            };
          }
        }
      }

      continue;
    }

    // Scrolled mode: locate first visible character/word at or below top of viewport
    if (nodeBottom <= 6) continue;
    if (nodeTop >= viewportRect.height - 6) {
      if (bestTextCandidate) break;
      continue;
    }

    if (isElementHidden(textNode.parentElement, win, hiddenCache)) continue;

    const tokens = getTokenStartOffsets(value);
    if (tokens.length === 0) continue;

    let searchStart = 0;
    if (nodeTop < 6 && tokens.length > 8) {
      let lo = 0;
      let hi = tokens.length - 1;
      let found = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const tr = getCharRectAtOffset(charRange, textNode, tokens[mid]);
        if (!tr) {
          lo = mid + 1;
          continue;
        }
        const rBottom = offsetTop + tr.bottom;
        if (rBottom <= 6) {
          lo = mid + 1;
        } else {
          found = mid;
          hi = mid - 1;
        }
      }
      searchStart = Math.max(0, found - 2);
    }

    for (let i = searchStart; i < tokens.length; i++) {
      const off = tokens[i];
      const tr = getCharRectAtOffset(charRange, textNode, off);
      if (!tr) continue;

      const rTop = offsetTop + tr.top;
      const rBottom = offsetTop + tr.bottom;
      const rLeft = offsetLeft + tr.left;

      if (rTop >= viewportRect.height - 6) break;
      if (rBottom > 6) {
        if (
          !bestTextCandidate ||
          rTop < bestTextCandidate.topInView - 2 ||
          (Math.abs(rTop - bestTextCandidate.topInView) <= 2 &&
            rLeft < bestTextCandidate.leftInView)
        ) {
          bestTextCandidate = {
            node: textNode,
            offset: off,
            topInView: rTop,
            leftInView: rLeft,
          };
        }
        break;
      }
    }

    if (
      bestTextCandidate &&
      bestTextCandidate.topInView >= 0 &&
      nodeTop > bestTextCandidate.topInView + 60
    ) {
      break;
    }
  }

  const chosenPaginated = bestFirstColCandidate ?? bestAnyColCandidate;
  if (readingMode === "paginated" && chosenPaginated) {
    const cfi = buildCollapsedCfiFromOffset(
      contents,
      doc,
      chosenPaginated.node,
      chosenPaginated.offset,
    );
    if (cfi) {
      return {
        cfi,
        topOffset: 0,
        mode: readingMode,
      };
    }
  }

  if (bestTextCandidate) {
    const cfi = buildCollapsedCfiFromOffset(
      contents,
      doc,
      bestTextCandidate.node,
      bestTextCandidate.offset,
    );
    if (cfi) {
      const clampedTop = Math.max(
        0,
        Math.min(viewportRect.height - 20, bestTextCandidate.topInView),
      );
      return {
        cfi,
        topOffset: readingMode === "scrolled" ? clampedTop : 0,
        mode: readingMode,
      };
    }
  }

  // Fallback for image-only pages/viewports
  if (typeof contents?.cfiFromNode === "function") {
    const mediaNodes = doc.body.querySelectorAll("img, svg");
    for (let i = 0; i < mediaNodes.length; i++) {
      const el = mediaNodes[i];
      if (el.tagName.toLowerCase() === "svg" && el.closest("svg") !== el) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const rLeft = offsetLeft + rect.left;
      const rRight = offsetLeft + rect.right;
      const rTop = offsetTop + rect.top;
      const rBottom = offsetTop + rect.bottom;
      if (
        rRight > 8 &&
        rLeft < viewportRect.width - 8 &&
        rBottom > 8 &&
        rTop < viewportRect.height - 8
      ) {
        try {
          const rawCfi = contents.cfiFromNode(el);
          const cfi =
            typeof rawCfi === "string" ? rawCfi : rawCfi?.toString?.() ?? "";
          if (cfi) {
            return {
              cfi,
              topOffset:
                readingMode === "scrolled"
                  ? Math.max(0, Math.min(viewportRect.height - 20, rTop))
                  : 0,
              mode: readingMode,
            };
          }
        } catch {
          // Ignore CFI error on transient node
        }
      }
    }
  }

  return null;
};

export const settleReaderLayout = async (
  viewerEl: HTMLElement | null,
  rendition: any,
  readingMode: ReadingMode,
  getViewportHeight: () => number,
  isCancelled?: () => boolean,
): Promise<void> => {
  await nextAnimationFrame();
  if (isCancelled?.()) return;

  const vh = getViewportHeight();
  try {
    const rawContents = rendition?.getContents?.();
    const list: any[] = Array.isArray(rawContents)
      ? rawContents
      : rawContents
        ? [rawContents]
        : [];
    for (const contents of list) {
      const doc = contents?.document;
      if (doc) {
        applyMediaFixToDocument(doc, vh, readingMode);
      }
      if (readingMode === "scrolled" && doc?.documentElement) {
        const currHeight = doc.documentElement.scrollHeight ?? 0;
        const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
        const frameHeight = frameEl?.clientHeight ?? 0;
        if (currHeight > 0 && Math.abs(currHeight - frameHeight) > 2) {
          try {
            contents?.expand?.();
          } catch {
            // Ignore if view was destroyed
          }
        }
      }
    }

    const views = rendition?.views?.();
    views?.forEach?.((view: any) => {
      if (readingMode === "paginated") {
        try {
          view?.expand?.();
        } catch {
          // Ignore if view was destroyed
        }
      }
    });
  } catch {
    // Ignore if rendition is tearing down
  }

  await nextAnimationFrame();
  if (isCancelled?.()) return;

  if (readingMode === "paginated") {
    const epubContainer = getEpubContainer(viewerEl);
    if (epubContainer && rendition?.manager?.layout?.delta) {
      await nextAnimationFrame();
    }
  }
};

export const restoreReadingAnchor = async (
  anchor: ReadingAnchor | null | undefined,
  params: {
    viewerEl: HTMLElement | null;
    activeContents: any;
    rendition: any;
    readingMode: ReadingMode;
    getViewportHeight: () => number;
    skipNextReadingTrackRef: { current: boolean };
    isCancelled?: () => boolean;
  },
): Promise<boolean> => {
  const {
    viewerEl,
    activeContents,
    rendition,
    readingMode,
    getViewportHeight,
    skipNextReadingTrackRef,
    isCancelled,
  } = params;

  if (!anchor?.cfi || !viewerEl || !rendition || isCancelled?.()) {
    return false;
  }

  await settleReaderLayout(
    viewerEl,
    rendition,
    readingMode,
    getViewportHeight,
    isCancelled,
  );
  if (isCancelled?.()) return false;

  const resolved = getActiveContentsAndDoc(viewerEl, activeContents, rendition);
  if (!resolved) {
    skipNextReadingTrackRef.current = true;
    await rendition.display(anchor.cfi);
    return true;
  }

  const { contents, iframe, doc } = resolved;
  const docWin = doc.defaultView!;
  const docEl = doc.documentElement;
  const epubContainer = getEpubContainer(viewerEl);

  let range: Range | null = null;
  try {
    range =
      (typeof contents.range === "function"
        ? contents.range(anchor.cfi)
        : null) ?? new EpubCFI(anchor.cfi).toRange(doc);
  } catch {
    range = null;
  }

  if (!range) {
    skipNextReadingTrackRef.current = true;
    await rendition.display(anchor.cfi);
    return true;
  }

  const rects = getNonEmptyRectsForRange(doc, range);
  if (rects.length === 0) {
    skipNextReadingTrackRef.current = true;
    await rendition.display(anchor.cfi);
    return true;
  }

  const anchorRect = rects[0];
  skipNextReadingTrackRef.current = true;

  if (readingMode === "paginated") {
    const manager = rendition.manager;
    const container = (manager?.container || epubContainer) as HTMLElement | null;
    const delta = manager?.layout?.delta;

    if (container && Number.isFinite(delta) && delta > 0) {
      const anchorLeftInDoc = anchorRect.left + (docWin.scrollX ?? 0);
      const viewportWidth =
        container.getBoundingClientRect().width ||
        container.offsetWidth ||
        delta;
      const maxScrollLeft = Math.max(0, container.scrollWidth - viewportWidth);
      const spreadIdx = Math.max(0, Math.floor((anchorLeftInDoc + 2) / delta));
      const targetLeft = Math.min(maxScrollLeft, spreadIdx * delta);

      if (typeof manager?.scrollTo === "function") {
        manager.scrollTo(targetLeft, container.scrollTop || 0, true);
      } else {
        container.scrollLeft = targetLeft;
      }
      rendition.reportLocation?.();
      return true;
    }

    await rendition.display(anchor.cfi);
    return true;
  }

  // Scrolled mode: restore exact vertical reading line back to its viewport top offset
  if (isEpubContainerVerticallyScrollable(epubContainer)) {
    const containerRect = epubContainer.getBoundingClientRect();
    const iframeRect = iframe.getBoundingClientRect();
    const currentTopInViewport =
      iframeRect.top + anchorRect.top - containerRect.top;
    const deltaY = currentTopInViewport - anchor.topOffset;
    const maxTop = Math.max(
      0,
      epubContainer.scrollHeight - epubContainer.clientHeight,
    );
    const targetTop = Math.max(
      0,
      Math.min(maxTop, epubContainer.scrollTop + deltaY),
    );
    if (Math.abs(epubContainer.scrollTop - targetTop) > 0.5) {
      epubContainer.scrollTop = targetTop;
    }
    rendition.reportLocation?.();
    return true;
  }

  if (docEl && isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)) {
    const currentTopInViewport = anchorRect.top;
    const deltaY = currentTopInViewport - anchor.topOffset;
    const maxTop = Math.max(0, docEl.scrollHeight - docEl.clientHeight);
    const currY = docWin.scrollY ?? docEl.scrollTop ?? 0;
    const targetTop = Math.max(0, Math.min(maxTop, currY + deltaY));
    if (Math.abs(currY - targetTop) > 0.5) {
      docWin.scrollTo(docWin.scrollX ?? docEl.scrollLeft ?? 0, targetTop);
    }
    rendition.reportLocation?.();
    return true;
  }

  await rendition.display(anchor.cfi);
  return true;
};