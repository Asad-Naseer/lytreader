import type { PdfPageTextModel, PdfPageTextItem } from "../../../pdf/pdfText";

export interface PdfPageRuntime {
  pageNumber: number;
  pageEl: HTMLElement;
  textLayerEl: HTMLElement;
  textModel: PdfPageTextModel;
  textNodes: Array<Text | null>;
  itemByNode: WeakMap<Text, PdfPageTextItem>;
  scale: number;
}

export interface PdfDomPoint {
  node: Text;
  offset: number;
}

export const createPdfPageRuntime = (params: {
  pageNumber: number;
  pageEl: HTMLElement;
  textLayerEl: HTMLElement;
  textModel: PdfPageTextModel;
  textDivs: HTMLElement[];
  scale: number;
}): PdfPageRuntime => {
  const { pageNumber, pageEl, textLayerEl, textModel, textDivs, scale } =
    params;
  const textNodes: Array<Text | null> = new Array(textModel.items.length).fill(
    null,
  );
  const itemByNode = new WeakMap<Text, PdfPageTextItem>();
  for (let i = 0; i < textModel.items.length; i++) {
    const item = textModel.items[i];
    const div = textDivs[i];
    if (!item || !div) continue;
    let node: Text | null = null;
    for (let c = 0; c < div.childNodes.length; c++) {
      const child = div.childNodes[c];
      if (child.nodeType === Node.TEXT_NODE) {
        node = child as Text;
        break;
      }
    }
    if (!node && div.textContent) {
      node = document.createTextNode(div.textContent);
      div.textContent = "";
      div.appendChild(node);
    }
    if (node) {
      textNodes[i] = node;
      itemByNode.set(node, item);
    }
  }
  return {
    pageNumber,
    pageEl,
    textLayerEl,
    textModel,
    textNodes,
    itemByNode,
    scale,
  };
};

const findItemForOffsetStart = (
  runtime: PdfPageRuntime,
  offset: number,
): { index: number; item: PdfPageTextItem; node: Text; local: number } | null => {
  const { items } = runtime.textModel;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const node = runtime.textNodes[i];
    if (!node || !item.str) continue;
    if (offset < item.end) {
      const local = Math.max(0, Math.min(item.str.length, offset - item.start));
      return { index: i, item, node, local };
    }
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const node = runtime.textNodes[i];
    if (!node || !item.str) continue;
    return { index: i, item, node, local: item.str.length };
  }
  return null;
};

const findItemForOffsetEnd = (
  runtime: PdfPageRuntime,
  offset: number,
): { index: number; item: PdfPageTextItem; node: Text; local: number } | null => {
  const { items } = runtime.textModel;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const node = runtime.textNodes[i];
    if (!node || !item.str) continue;
    if (offset > item.start) {
      const local = Math.max(0, Math.min(item.str.length, offset - item.start));
      return { index: i, item, node, local };
    }
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const node = runtime.textNodes[i];
    if (!node || !item.str) continue;
    return { index: i, item, node, local: 0 };
  }
  return null;
};

export const getPdfDomPointForOffset = (
  runtime: PdfPageRuntime,
  rawOffset: number,
  side: "start" | "end",
): PdfDomPoint | null => {
  const offset = Math.max(0, Math.floor(rawOffset));
  const found =
    side === "start"
      ? findItemForOffsetStart(runtime, offset)
      : findItemForOffsetEnd(runtime, offset);
  if (!found) return null;
  return { node: found.node, offset: found.local };
};

export const getPdfOffsetFromDomPoint = (
  runtime: PdfPageRuntime,
  node: Node,
  offset: number,
): number | null => {
  if (node.nodeType === Node.TEXT_NODE) {
    const item = runtime.itemByNode.get(node as Text);
    if (!item) return null;
    return item.start + Math.max(0, Math.min(item.str.length, offset));
  }
  // Element container: find closest descendant text node around the offset
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    if (runtime.textLayerEl.contains(el) || el === runtime.textLayerEl) {
      const children = el.childNodes;
      for (let i = offset; i < children.length; i++) {
        const child = children[i];
        const textNode = findFirstTextNode(child);
        if (textNode) {
          const item = runtime.itemByNode.get(textNode);
          if (item) return item.start;
        }
      }
      for (let i = Math.min(offset - 1, children.length - 1); i >= 0; i--) {
        const child = children[i];
        const textNode =
          child.nodeType === Node.TEXT_NODE
            ? (child as Text)
            : findLastTextNode(child);
        if (!textNode) continue;
        const item = runtime.itemByNode.get(textNode);
        if (item) return item.end;
      }
    }
  }
  return null;
};

export const findPageRuntimeForNode = (
  registry: PdfPageRegistry,
  node: Node | null | undefined,
): PdfPageRuntime | null => {
  if (!node) return null;
  const el =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return null;
  const pageEl = el.closest("[data-pdf-page-number]");
  if (!pageEl) return null;
  const pageNumber = Number(
    (pageEl as HTMLElement).getAttribute("data-pdf-page-number"),
  );
  if (!Number.isFinite(pageNumber)) return null;
  return registry.get(pageNumber);
};

export const getPdfPageRectForOffsets = (
  runtime: PdfPageRuntime,
  startOffset: number,
  endOffset: number,
): DOMRect[] => {
  if (endOffset <= startOffset) return [];
  const start = getPdfDomPointForOffset(runtime, startOffset, "start");
  const end = getPdfDomPointForOffset(runtime, endOffset, "end");
  if (!start || !end) return [];
  const doc = runtime.pageEl.ownerDocument;
  // Collect rects from the individual text nodes inside the range instead of
  // one DOM Range across the whole page. Extracted pages use normal block
  // layout (paragraphs / figures), and Range.getClientRects() on a range that
  // crosses block elements also returns their full box rects (for example the
  // whole figure or paragraph width) as highlight rects.
  const walker = doc.createTreeWalker(runtime.textLayerEl, NodeFilter.SHOW_TEXT);
  const rects: DOMRect[] = [];
  let started = false;
  let seenEnd = false;
  let node = walker.nextNode();
  while (node) {
    const text = node as Text;
    if (!started) {
      if (text === end.node && text !== start.node) break;
      if (text !== start.node) {
        node = walker.nextNode();
        continue;
      }
      started = true;
    }
    const localStart =
      text === start.node
        ? Math.max(0, Math.min(text.length, start.offset))
        : 0;
    const localEnd =
      text === end.node
        ? Math.max(0, Math.min(text.length, end.offset))
        : text.length;
    if (localEnd > localStart) {
      try {
        const range = doc.createRange();
        range.setStart(text, localStart);
        range.setEnd(text, localEnd);
        const clientRects = range.getClientRects();
        for (let i = 0; i < clientRects.length; i++) {
          const rect = clientRects[i];
          if (rect.width > 0.5 && rect.height > 0.5) rects.push(rect);
        }
      } catch {
        // Ignore invalid DOM positions
      }
    }
    if (text === end.node) {
      seenEnd = true;
      break;
    }
    node = walker.nextNode();
  }
  return seenEnd ? rects : [];
};

const getTextNodeCharRect = (
  node: Text,
  start: number,
  end: number,
): DOMRect | null => {
  if (end <= start) return null;
  try {
    const range = node.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const clientRects = range.getClientRects();
    for (let i = 0; i < clientRects.length; i++) {
      const rect = clientRects[i];
      if (rect.width > 0.1 && rect.height > 0.1) return rect;
    }
    const bounding = range.getBoundingClientRect();
    return bounding.height > 0.1 ? bounding : null;
  } catch {
    return null;
  }
};

export const getPdfPageBoundaryRect = (
  runtime: PdfPageRuntime,
  rawOffset: number,
  edge: "start" | "end",
): DOMRect | null => {
  const offset = Math.max(0, Math.floor(rawOffset));
  if (edge === "start") {
    const found = findItemForOffsetStart(runtime, offset);
    if (!found || found.item.str.length === 0) return null;
    const local = Math.max(
      0,
      Math.min(found.item.str.length - 1, found.local),
    );
    return getTextNodeCharRect(
      found.node,
      local,
      Math.min(found.item.str.length, local + 1),
    );
  }
  const found = findItemForOffsetEnd(runtime, offset);
  if (!found || found.item.str.length === 0) return null;
  const local = Math.max(1, Math.min(found.item.str.length, found.local));
  return getTextNodeCharRect(found.node, local - 1, local);
};

export const getPdfPageRelativeRects = (
  runtime: PdfPageRuntime,
  startOffset: number,
  endOffset: number,
): Array<{ left: number; top: number; width: number; height: number }> => {
  const pageRect = runtime.pageEl.getBoundingClientRect();
  return getPdfPageRectForOffsets(runtime, startOffset, endOffset)
    .map((rect) => ({
      left: rect.left - pageRect.left,
      top: rect.top - pageRect.top,
      width: rect.width,
      height: rect.height,
    }))
    .filter((r) => r.width > 0.5 && r.height > 0.5);
};

export const getPdfRangeClientRect = (
  runtime: PdfPageRuntime,
  startOffset: number,
  endOffset: number,
): DOMRect | null => {
  const rects = getPdfPageRectForOffsets(runtime, startOffset, endOffset);
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
};

const findFirstTextNode = (node: Node): Text | null => {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  for (let i = 0; i < node.childNodes.length; i++) {
    const found = findFirstTextNode(node.childNodes[i]);
    if (found) return found;
  }
  return null;
};

const findLastTextNode = (node: Node): Text | null => {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  for (let i = node.childNodes.length - 1; i >= 0; i--) {
    const found = findLastTextNode(node.childNodes[i]);
    if (found) return found;
  }
  return null;
};

const getTextNodeClientRect = (node: Text): DOMRect | null => {
  try {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    let best: DOMRect | null = null;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.width <= 0 && r.height <= 0) continue;
      if (!best) best = r;
    }
    if (best) return best;
    const rect = range.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 ? rect : null;
  } catch {
    return null;
  }
};

const findNearestItemNode = (
  runtime: PdfPageRuntime,
  clientX: number,
  clientY: number,
): Text | null => {
  // Fragmented pages in CSS multicol have one border box per column. Restrict
  // the nearest-item search to the fragment containing the pointer so a line
  // in an offscreen column is never picked over the visible one.
  const fragments: DOMRect[] = [];
  const rawFragments =
    typeof runtime.pageEl.getClientRects === "function"
      ? runtime.pageEl.getClientRects()
      : null;
  if (rawFragments && rawFragments.length > 0) {
    for (let i = 0; i < rawFragments.length; i++) {
      const rect = rawFragments[i];
      if (rect.width > 0.5 && rect.height > 0.5) fragments.push(rect);
    }
  }
  let activeFragment: DOMRect | null = null;
  if (fragments.length > 1) {
    let bestDist = Infinity;
    for (const rect of fragments) {
      const x = Math.max(rect.left, Math.min(rect.right, clientX));
      const y = Math.max(rect.top, Math.min(rect.bottom, clientY));
      const dist = Math.hypot(clientX - x, clientY - y);
      if (dist < bestDist) {
        bestDist = dist;
        activeFragment = rect;
      }
    }
  }
  let bestNode: Text | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < runtime.textNodes.length; i++) {
    const node = runtime.textNodes[i];
    const item = runtime.textModel.items[i];
    if (!node || !item || !node.isConnected || !item.str) continue;
    const rect = getTextNodeClientRect(node);
    if (!rect) continue;
    if (activeFragment) {
      const overlapsFragment =
        rect.right >= activeFragment.left - 1 &&
        rect.left <= activeFragment.right + 1 &&
        rect.bottom >= activeFragment.top - 1 &&
        rect.top <= activeFragment.bottom + 1;
      if (!overlapsFragment) continue;
    }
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
    const score = dy * 4 + dx;
    if (score < bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }
  return bestNode;
};

export const findAnchorOffsetAtPointInPage = (
  runtime: PdfPageRuntime,
  clientX: number,
  clientY: number,
): number | null => {
  const pageRect = runtime.pageEl.getBoundingClientRect();
  if (
    clientX < pageRect.left - 4 ||
    clientX > pageRect.right + 4 ||
    clientY < pageRect.top - 4 ||
    clientY > pageRect.bottom + 4
  ) {
    return null;
  }
  const doc = runtime.pageEl.ownerDocument;
  const anyDoc = doc as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const range = anyDoc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      if (range.startContainer.nodeType === Node.TEXT_NODE) {
        const offset = getPdfOffsetFromDomPoint(
          runtime,
          range.startContainer,
          range.startOffset,
        );
        if (offset !== null) return offset;
      } else if (isNodeInsideRuntime(runtime, range.startContainer)) {
        const node = findNearestItemNode(runtime, clientX, clientY);
        const item = node ? runtime.itemByNode.get(node) : null;
        if (item) {
          const rect = getTextNodeClientRect(node as Text);
          if (rect && rect.width > 0) {
            const frac = Math.max(
              0,
              Math.min(1, (clientX - rect.left) / rect.width),
            );
            return item.start + Math.round(frac * item.str.length);
          }
          return item.start;
        }
      }
    }
  }
  const nearest = findNearestItemNode(runtime, clientX, clientY);
  if (!nearest) return null;
  const item = runtime.itemByNode.get(nearest);
  if (!item) return null;
  const rect = getTextNodeClientRect(nearest);
  if (!rect || rect.width <= 0) return item.start;
  const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return item.start + Math.round(frac * item.str.length);
};

const isNodeInsideRuntime = (runtime: PdfPageRuntime, node: Node): boolean => {
  const el =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(el && runtime.pageEl.contains(el));
};

export class PdfPageRegistry {
  private runtimes = new Map<number, PdfPageRuntime>();
  private version = 0;
  private listeners = new Set<() => void>();

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  set(runtime: PdfPageRuntime) {
    this.runtimes.set(runtime.pageNumber, runtime);
    this.emit();
  }

  delete(pageNumber: number) {
    if (this.runtimes.delete(pageNumber)) this.emit();
  }

  get(pageNumber: number): PdfPageRuntime | null {
    return this.runtimes.get(pageNumber) ?? null;
  }

  values(): PdfPageRuntime[] {
    return Array.from(this.runtimes.values());
  }

  clear() {
    if (this.runtimes.size === 0) return;
    this.runtimes.clear();
    this.emit();
  }
}
