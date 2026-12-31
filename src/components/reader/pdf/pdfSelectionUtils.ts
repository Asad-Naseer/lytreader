import type { PdfSession } from "../../../pdf/pdfSession";
import {
  expandWordAtOffset,
  formatPdfRangeAnchor,
  getAnchorGeometryItem,
  getPdfRangeTextSync,
  normalizePdfRange,
  pageIntersection,
  parsePdfRangeAnchor,
  type PdfPageTextModel,
  type PdfPointAnchor,
  type PdfRangeAnchor,
} from "../../../pdf/pdfText";
import { getPdfPagePassages } from "../../../pdf/pdfPassages";
import {
  buildNormalizedReadAloudText,
  splitNormalizedTextIntoSentences,
} from "../../../utils/readAloudText";
import { encodePdfImageAnchor } from "./pdfExtractedPagedLayout";
import type {
  ContextCardAnchor,
  SelectionHandlePoint,
  SelectionOverlayGeometry,
  SelectionOverlayRect,
} from "../readerUtils";
import { normalizeSelectionRects } from "../selectionGeometry";
import { getCardAnchorFromRect } from "../readerRangeUtils";
import type { PdfPageRegistry, PdfPageRuntime } from "./pdfPageRuntime";
import {
  findAnchorOffsetAtPointInPage,
  findPageRuntimeForNode,
  getPdfPageBoundaryRect,
  getPdfPageRectForOffsets,
  getPdfRangeClientRect,
} from "./pdfPageRuntime";

export interface PdfHighlightHit {
  key: string;
  rect: DOMRect;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const encodePdfRangeKey = (range: PdfRangeAnchor): string =>
  formatPdfRangeAnchor(normalizePdfRange(range));

export const normalizePdfRangeAnchor = (
  range: PdfRangeAnchor,
): PdfRangeAnchor => normalizePdfRange(range);

export const isSamePdfAnchor = (
  a: PdfPointAnchor,
  b: PdfPointAnchor,
): boolean => a.page === b.page && a.offset === b.offset;

export const isSamePdfRange = (
  a: PdfRangeAnchor,
  b: PdfRangeAnchor,
): boolean => isSamePdfAnchor(a.start, b.start) && isSamePdfAnchor(a.end, b.end);

export const getPdfAnchorPercentage = (
  anchor: PdfPointAnchor,
  numPages: number,
  session: PdfSession | null,
): number => {
  const total = Math.max(1, numPages);
  const page = clamp(Math.round(anchor.page), 1, total);
  const model = session?.getCachedPageText(page) ?? null;
  const frac =
    model && model.chars > 0
      ? clamp(anchor.offset / model.chars, 0, 1)
      : 0;
  const percent = ((page - 1 + frac) / total) * 100;
  return clamp(Math.round(percent), 0, 100);
};

export const loadPdfRangeText = async (
  session: PdfSession,
  range: PdfRangeAnchor,
): Promise<{ text: string; pages: Map<number, PdfPageTextModel> }> => {
  const norm = normalizePdfRange(range);
  const pages = new Map<number, PdfPageTextModel>();
  const startPage = Math.max(1, norm.start.page);
  const endPage = Math.min(session.numPages, norm.end.page);
  const maxPages = 400;
  const upper = Math.min(endPage, startPage + maxPages - 1);
  const models = await Promise.all(
    Array.from({ length: Math.max(0, upper - startPage + 1) }, (_, i) =>
      session.getPageText(startPage + i).catch(() => null),
    ),
  );
  models.forEach((model, index) => {
    if (model) pages.set(startPage + index, model);
  });
  const text = getPdfRangeTextSync(pages, norm);
  return { text, pages };
};

export const getPdfRangeTextSyncSafe = (
  session: PdfSession | null,
  range: PdfRangeAnchor,
): string => {
  if (!session) return "";
  const norm = normalizePdfRange(range);
  const models = new Map<number, PdfPageTextModel>();
  for (let page = norm.start.page; page <= norm.end.page; page++) {
    const model = session.getCachedPageText(page);
    if (model) models.set(page, model);
  }
  return getPdfRangeTextSync(models, norm);
};

const getRuntimeFragmentRects = (runtime: PdfPageRuntime): DOMRect[] => {
  const rects: DOMRect[] = [];
  const raw =
    typeof runtime.pageEl.getClientRects === "function"
      ? runtime.pageEl.getClientRects()
      : null;
  if (raw) {
    for (let i = 0; i < raw.length; i++) {
      const rect = raw[i];
      if (rect.width > 0.5 && rect.height > 0.5) rects.push(rect);
    }
  }
  if (rects.length === 0) {
    const rect = runtime.pageEl.getBoundingClientRect();
    if (rect.width > 0.5 && rect.height > 0.5) rects.push(rect);
  }
  return rects;
};

const clampPointToRects = (
  rects: DOMRect[],
  clientX: number,
  clientY: number,
): { x: number; y: number; inside: boolean } => {
  let best: { x: number; y: number; dist: number; inside: boolean } | null =
    null;
  for (const rect of rects) {
    const inside =
      clientX >= rect.left - 2 &&
      clientX <= rect.right + 2 &&
      clientY >= rect.top - 2 &&
      clientY <= rect.bottom + 2;
    const x = clamp(clientX, rect.left + 1, rect.right - 1);
    const y = clamp(clientY, rect.top + 1, rect.bottom - 1);
    const dist = inside ? 0 : Math.hypot(clientX - x, clientY - y);
    if (!best || dist < best.dist) {
      best = { x, y, dist, inside };
    }
  }
  return best
    ? { x: best.x, y: best.y, inside: best.inside }
    : { x: clientX, y: clientY, inside: false };
};

const resolveRuntimeFromPoint = (
  registry: PdfPageRegistry,
  doc: Document,
  clientX: number,
  clientY: number,
): PdfPageRuntime | null => {
  try {
    const el = doc.elementFromPoint(clientX, clientY);
    if (el) {
      const fromEl = findPageRuntimeForNode(registry, el);
      if (fromEl) return fromEl;
    }
  } catch {
    // Ignore hit-test failures
  }
  const anyDoc = doc as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
  };
  let caretNode: Node | null = null;
  try {
    if (typeof anyDoc.caretRangeFromPoint === "function") {
      const range = anyDoc.caretRangeFromPoint(clientX, clientY);
      caretNode = range?.startContainer ?? null;
    } else if (typeof anyDoc.caretPositionFromPoint === "function") {
      caretNode = anyDoc.caretPositionFromPoint(clientX, clientY)?.offsetNode ?? null;
    }
  } catch {
    caretNode = null;
  }
  if (caretNode) {
    const fromCaret = findPageRuntimeForNode(registry, caretNode);
    if (fromCaret) return fromCaret;
  }
  return null;
};

export const findPdfRuntimeAtPoint = (
  registry: PdfPageRegistry,
  clientX: number,
  clientY: number,
  options?: { clamp?: boolean },
): { runtime: PdfPageRuntime; offset: number } | null => {
  const runtimes = registry.values();
  if (runtimes.length === 0) return null;
  const doc = runtimes[0].pageEl.ownerDocument;
  let target: PdfPageRuntime | null = null;
  let pointX = clientX;
  let pointY = clientY;
  const direct = resolveRuntimeFromPoint(registry, doc, clientX, clientY);
  if (direct) {
    target = direct;
  } else if (options?.clamp) {
    // The pointer may be in the page margin (e.g. selection edge auto-turn).
    // Probe inward toward the viewport centre to find the page fragment
    // actually under the pointer's line before falling back to the nearest.
    const width = window.innerWidth || doc.documentElement?.clientWidth || 0;
    const dir = clientX > width / 2 ? -1 : 1;
    for (let d = 4; d <= 420; d += 8) {
      const probeX = clientX + dir * d;
      const found = resolveRuntimeFromPoint(registry, doc, probeX, clientY);
      if (found) {
        target = found;
        break;
      }
    }
  }
  if (!target) {
    if (!options?.clamp) return null;
    let best: {
      runtime: PdfPageRuntime;
      x: number;
      y: number;
      dist: number;
    } | null = null;
    for (const runtime of runtimes) {
      const rects = getRuntimeFragmentRects(runtime);
      for (const rect of rects) {
        const x = clamp(clientX, rect.left + 1, rect.right - 1);
        const y = clamp(clientY, rect.top + 1, rect.bottom - 1);
        const dist = Math.hypot(clientX - x, clientY - y);
        if (!best || dist < best.dist) {
          best = { runtime, x, y, dist };
        }
      }
    }
    if (!best || best.dist > 1200) return null;
    target = best.runtime;
    pointX = best.x;
    pointY = best.y;
  }
  const rects = getRuntimeFragmentRects(target);
  const clamped = clampPointToRects(rects, pointX, pointY);
  const useX = clamped.inside ? pointX : clamped.x;
  const useY = clamped.inside ? pointY : clamped.y;
  const found = findAnchorOffsetAtPointInPage(target, useX, useY);
  if (found === null) return null;
  return {
    runtime: target,
    offset: clamp(Math.floor(found), 0, target.textModel.chars),
  };
};

export const getPdfAnchorFromPoint = (
  registry: PdfPageRegistry,
  clientX: number,
  clientY: number,
  options?: { clamp?: boolean },
): { anchor: PdfPointAnchor; runtime: PdfPageRuntime } | null => {
  const found = findPdfRuntimeAtPoint(registry, clientX, clientY, options);
  if (!found) return null;
  return {
    anchor: {
      page: found.runtime.pageNumber,
      offset: found.offset,
    },
    runtime: found.runtime,
  };
};

const getRawRangeRects = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
): DOMRect[] => {
  const norm = normalizePdfRange(range);
  const rects: DOMRect[] = [];
  for (let page = norm.start.page; page <= norm.end.page; page++) {
    const runtime = registry.get(page);
    if (!runtime) continue;
    const chars = runtime.textModel.chars;
    let start = 0;
    let end = chars;
    if (page === norm.start.page) start = clamp(norm.start.offset, 0, chars);
    if (page === norm.end.page) end = clamp(norm.end.offset, 0, chars);
    if (page === norm.start.page && page === norm.end.page) {
      start = clamp(norm.start.offset, 0, chars);
      end = clamp(norm.end.offset, 0, chars);
    }
    if (end <= start) continue;
    rects.push(...getPdfPageRectForOffsets(runtime, start, end));
  }
  return rects;
};

export const getPdfRangeClientRects = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
): DOMRect[] => getRawRangeRects(range, registry);

export interface PdfRangeBoundaryInfo {
  x: number;
  y: number;
  lineTop: number;
  lineBottom: number;
}

export const getPdfRangeBoundaryClientInfo = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
  edge: "start" | "end",
): PdfRangeBoundaryInfo | null => {
  const norm = normalizePdfRange(range);
  const page = edge === "start" ? norm.start.page : norm.end.page;
  const offset = edge === "start" ? norm.start.offset : norm.end.offset;
  const runtime = registry.get(page);
  if (!runtime) return null;
  const chars = runtime.textModel.chars;
  if (chars <= 0) return null;
  const boundary = getPdfPageBoundaryRect(runtime, offset, edge);
  if (!boundary) return null;
  return {
    x: edge === "start" ? boundary.left : boundary.right,
    y: boundary.top + boundary.height / 2,
    lineTop: boundary.top,
    lineBottom: boundary.bottom,
  };
};

export const getPdfRangeBoundaryClientPoint = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
  edge: "start" | "end",
): { x: number; y: number } | null => {
  const info = getPdfRangeBoundaryClientInfo(range, registry, edge);
  if (!info) return null;
  return { x: info.x, y: info.y };
};

export const getPdfRangeClientRectUnion = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
): DOMRect | null => {
  const rects = getRawRangeRects(range, registry);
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
  return new DOMRect(
    left,
    top,
    Math.max(1, right - left),
    Math.max(1, bottom - top),
  );
};

export const getPdfSelectionCardAnchor = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
  container: HTMLElement | null,
  fallbackPoint?: { x: number; y: number } | null,
): ContextCardAnchor | null => {
  if (!container) return null;
  const containerRect = container.getBoundingClientRect();
  const rects = getRawRangeRects(range, registry).filter(
    (r) =>
      r.width > 0 &&
      r.height > 0 &&
      r.right > containerRect.left &&
      r.left < containerRect.right &&
      r.bottom > containerRect.top &&
      r.top < containerRect.bottom,
  );
  if (rects.length > 0) {
    const last = rects[rects.length - 1];
    return getCardAnchorFromRect(container, last, null);
  }
  if (fallbackPoint) {
    const y = fallbackPoint.y - containerRect.top;
    return {
      x: fallbackPoint.x - containerRect.left,
      top: y,
      bottom: y,
    };
  }
  const union = getPdfRangeClientRectUnion(range, registry);
  if (!union) return null;
  return getCardAnchorFromRect(container, union, null);
};

const buildHandlePointFromBoundary = (
  anchorX: number,
  lineTop: number,
  lineBottom: number,
  container: HTMLElement | null,
): SelectionHandlePoint | null => {
  if (!container) return null;
  const containerRect = container.getBoundingClientRect();
  if (
    anchorX < containerRect.left - 0.5 ||
    anchorX > containerRect.right + 0.5 ||
    lineBottom <= containerRect.top + 0.5 ||
    lineTop >= containerRect.bottom - 0.5
  ) {
    return null;
  }
  const clampX = (value: number) =>
    Math.max(12, Math.min(containerRect.width - 12, value));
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

export const getPdfHandlePointForAnchor = (
  anchor: PdfPointAnchor,
  edge: "start" | "end",
  registry: PdfPageRegistry,
  container: HTMLElement | null,
): SelectionHandlePoint | null => {
  if (!container) return null;
  const runtime = registry.get(anchor.page);
  if (!runtime) return null;
  const boundary = getPdfPageBoundaryRect(runtime, anchor.offset, edge);
  if (!boundary) return null;
  return buildHandlePointFromBoundary(
    edge === "start" ? boundary.left : boundary.right,
    boundary.top,
    boundary.bottom,
    container,
  );
};

export const buildPdfSelectionGeometry = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
  container: HTMLElement | null,
): SelectionOverlayGeometry | null => {
  if (!container) return null;
  const containerRect = container.getBoundingClientRect();
  const rawRects = getRawRangeRects(range, registry);
  const clipLeft = containerRect.left;
  const clipTop = containerRect.top;
  const clipRight = containerRect.right;
  const clipBottom = containerRect.bottom;

  const clipped: SelectionOverlayRect[] = [];
  for (const raw of rawRects) {
    if (raw.width <= 0.5 || raw.height <= 0.5) continue;
    const left = Math.max(raw.left, clipLeft) - containerRect.left;
    const top = Math.max(raw.top, clipTop) - containerRect.top;
    const right = Math.min(raw.right, clipRight) - containerRect.left;
    const bottom = Math.min(raw.bottom, clipBottom) - containerRect.top;
    if (right - left < 0.5 || bottom - top < 0.5) continue;
    clipped.push({ left, top, width: right - left, height: bottom - top });
  }
  const rects = normalizeSelectionRects(clipped);

  const makePoint = (edge: "start" | "end"): SelectionHandlePoint | null => {
    const boundary = getPdfRangeBoundaryClientInfo(range, registry, edge);
    if (!boundary) return null;
    return buildHandlePointFromBoundary(
      boundary.x,
      boundary.lineTop,
      boundary.lineBottom,
      container,
    );
  };

  const start = makePoint("start");
  const end = makePoint("end");
  // Keep handles available for a collapsed live-drag range so the dragged
  // handle stays mounted (and keeps pointer capture) while crossing the other
  // boundary. With no rects and no visible boundary there is nothing to show.
  if (rects.length === 0 && !start && !end) return null;
  return { rects, start, end };
};

const getHighlightSpanScore = (range: PdfRangeAnchor): number => {
  const norm = normalizePdfRange(range);
  if (norm.start.page === norm.end.page) {
    return Math.max(1, norm.end.offset - norm.start.offset);
  }
  return (
    (norm.end.page - norm.start.page) * 1_000_000 +
    Math.max(0, norm.end.offset) +
    Math.max(0, 1_000_000 - norm.start.offset)
  );
};

export const findPdfHighlightAtPoint = (
  clientX: number,
  clientY: number,
  highlights: Array<{ cfi: string; createdAt?: number }>,
  registry: PdfPageRegistry,
  hiddenKey?: string | null,
): PdfHighlightHit | null => {
  let best: {
    key: string;
    rect: DOMRect;
    span: number;
    createdAt: number;
  } | null = null;
  for (let index = 0; index < highlights.length; index++) {
    const highlight = highlights[index];
    if (hiddenKey && highlight.cfi === hiddenKey) continue;
    const range = parsePdfRangeAnchor(highlight.cfi);
    if (!range) continue;
    const norm = normalizePdfRange(range);
    const span = getHighlightSpanScore(norm);
    const createdAt = highlight.createdAt ?? 0;
    for (let page = norm.start.page; page <= norm.end.page; page++) {
      const runtime = registry.get(page);
      if (!runtime) continue;
      const intersection = pageIntersection(
        norm,
        page,
        runtime.textModel.chars,
      );
      if (!intersection) continue;
      const rects = getPdfPageRectForOffsets(
        runtime,
        intersection.start,
        intersection.end,
      );
      for (const rect of rects) {
        if (
          clientX >= rect.left - 2 &&
          clientX <= rect.right + 2 &&
          clientY >= rect.top - 2 &&
          clientY <= rect.bottom + 2
        ) {
          if (
            !best ||
            span < best.span ||
            (span === best.span && createdAt > best.createdAt)
          ) {
            best = { key: highlight.cfi, rect, span, createdAt };
          }
          break;
        }
      }
    }
  }
  return best ? { key: best.key, rect: best.rect } : null;
};

export const getPdfParagraphRangeAtPoint = (
  registry: PdfPageRegistry,
  clientX: number,
  clientY: number,
): { range: PdfRangeAnchor; runtime: PdfPageRuntime } | null => {
  const found = getPdfAnchorFromPoint(registry, clientX, clientY);
  if (!found) return null;
  const { runtime, anchor } = found;
  const passages = getPdfPagePassages(runtime.textModel);
  if (passages.length === 0) return null;
  let passage =
    passages.find(
      (item) => anchor.offset >= item.start && anchor.offset < item.end,
    ) ?? null;
  if (!passage) {
    let bestDistance = Infinity;
    for (const item of passages) {
      const distance =
        anchor.offset < item.start
          ? item.start - anchor.offset
          : anchor.offset > item.end
            ? anchor.offset - item.end
            : 0;
      if (distance < bestDistance) {
        bestDistance = distance;
        passage = item;
      }
    }
  }
  if (!passage) return null;
  const startOffset = Math.max(0, passage.start);
  const endOffset = Math.max(startOffset + 1, passage.end);
  return {
    runtime,
    range: {
      start: { page: anchor.page, offset: startOffset },
      end: { page: anchor.page, offset: endOffset },
    },
  };
};

export const getPdfFirstRectForRange = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
): DOMRect | null => {
  const rects = getRawRangeRects(range, registry);
  return rects[0] ?? null;
};

export interface PdfReadAloudImageBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
}

export interface PdfReadAloudImageInfo {
  index: number;
  bounds: PdfReadAloudImageBounds;
}

export interface PdfReadAloudImageSource extends PdfReadAloudImageBounds {
  index: number;
}

export interface PdfReadAloudSentence {
  index: number;
  page: number;
  /** Text start offset, or the encoded image anchor offset for image items. */
  start: number;
  /** Text end offset, or encoded anchor offset + 1 for image items. */
  end: number;
  text: string;
  speechText: string;
  image?: PdfReadAloudImageInfo;
}

export const extractPdfPageSentences = (
  model: PdfPageTextModel,
  indexOffset = 0,
): PdfReadAloudSentence[] => {
  const raw = model.flatText;
  if (!raw) return [];
  const normalized = buildNormalizedReadAloudText(raw);
  const spans = splitNormalizedTextIntoSentences(normalized.normalized);
  const out: PdfReadAloudSentence[] = [];
  for (const span of spans) {
    const start = normalized.charStarts[span.start];
    const end = normalized.charEnds[span.end - 1];
    if (start === undefined || end === undefined || end <= start) continue;
    out.push({
      index: indexOffset + out.length,
      page: model.pageNumber,
      start,
      end,
      text: span.text,
      speechText: span.speechText,
    });
  }
  return out;
};

const getPdfSentenceTop = (
  model: PdfPageTextModel,
  sentence: PdfReadAloudSentence,
): number => {
  for (let i = 0; i < model.items.length; i++) {
    const item = model.items[i];
    if (!item || !item.str || item.end <= item.start) continue;
    if (item.end > sentence.start) return item.y;
  }
  return Number.POSITIVE_INFINITY;
};

/**
 * Merge page images into the read-aloud sentence sequence in visual order.
 * Image items speak "Image" and carry an image anchor offset so navigation
 * works across both extracted-text and fixed-layout modes.
 */
export const mergePdfReadAloudImages = (
  model: PdfPageTextModel,
  sentences: PdfReadAloudSentence[],
  images: PdfReadAloudImageSource[],
): PdfReadAloudSentence[] => {
  if (images.length === 0) return sentences;
  const sortedImages = images
    .slice()
    .sort((a, b) => a.top - b.top || a.left - b.left || a.index - b.index);
  const out: PdfReadAloudSentence[] = [];
  let nextImage = 0;
  const pushImage = (source: PdfReadAloudImageSource) => {
    const anchor = encodePdfImageAnchor(
      model.pageNumber,
      model.chars,
      source.index,
    );
    out.push({
      index: out.length,
      page: model.pageNumber,
      start: anchor.offset,
      end: anchor.offset + 1,
      text: "Image",
      speechText: "Image",
      image: {
        index: source.index,
        bounds: {
          left: source.left,
          top: source.top,
          width: source.width,
          height: source.height,
          pageWidth: source.pageWidth,
          pageHeight: source.pageHeight,
        },
      },
    });
  };
  for (const sentence of sentences) {
    const sentenceTop = getPdfSentenceTop(model, sentence);
    while (
      nextImage < sortedImages.length &&
      sortedImages[nextImage].top < sentenceTop
    ) {
      pushImage(sortedImages[nextImage++]);
    }
    out.push({ ...sentence, index: out.length });
  }
  while (nextImage < sortedImages.length) {
    pushImage(sortedImages[nextImage++]);
  }
  return out;
};

export const pdfTextEndsMidSentence = (raw: string): boolean => {
  const normalized = buildNormalizedReadAloudText(raw).normalized.trim();
  if (!normalized) return false;
  const withoutTrailingClosers = normalized.replace(
    /[\s"'”’)\]}»]+$/u,
    "",
  );
  if (!withoutTrailingClosers) return false;
  return !/[.!?…。！？]$/u.test(withoutTrailingClosers);
};

export const getPdfWordRangeAtPoint = (
  registry: PdfPageRegistry,
  clientX: number,
  clientY: number,
): { range: PdfRangeAnchor; runtime: PdfPageRuntime } | null => {
  const found = getPdfAnchorFromPoint(registry, clientX, clientY);
  if (!found) return null;
  const { runtime, anchor } = found;
  const word = expandWordAtOffset(runtime.textModel.flatText, anchor.offset);
  if (!word) return null;
  return {
    runtime,
    range: {
      start: { page: anchor.page, offset: word.start },
      end: { page: anchor.page, offset: word.end },
    },
  };
};

export const getPdfRangeGeometryItem = (
  session: PdfSession | null,
  anchor: PdfPointAnchor,
) => {
  if (!session) return null;
  const model = session.getCachedPageText(anchor.page);
  if (!model) return null;
  return getAnchorGeometryItem(model, anchor.offset);
};

export const getPdfRangeClientRectFallback = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
): DOMRect | null => {
  const norm = normalizePdfRange(range);
  const runtime = registry.get(norm.start.page);
  if (!runtime) return null;
  return getPdfRangeClientRect(runtime, norm.start.offset, norm.end.offset);
};

export const getVisiblePdfSelectionRect = (
  range: PdfRangeAnchor,
  registry: PdfPageRegistry,
  container: HTMLElement | null,
): DOMRect | null => {
  if (!container) return null;
  const containerRect = container.getBoundingClientRect();
  const rects = getRawRangeRects(range, registry).filter(
    (r) =>
      r.width > 0 &&
      r.height > 0 &&
      r.right > containerRect.left - 8 &&
      r.left < containerRect.right + 8 &&
      r.bottom > containerRect.top - 8 &&
      r.top < containerRect.bottom + 8,
  );
  return rects[rects.length - 1] ?? null;
};

export const getPdfRangeSentencesForPages = (
  session: PdfSession,
  startPage: number,
  endPage: number,
): Promise<PdfReadAloudSentence[]> => {
  const pages: number[] = [];
  const first = Math.max(1, startPage);
  const last = Math.min(session.numPages, endPage);
  for (let page = first; page <= last; page++) pages.push(page);
  return Promise.all(
    pages.map((page) => session.getPageText(page).catch(() => null)),
  ).then((models) => {
    const out: PdfReadAloudSentence[] = [];
    for (const model of models) {
      if (!model) continue;
      out.push(...extractPdfPageSentences(model, out.length));
    }
    // Reindex sequentially
    return out.map((sentence, index) => ({ ...sentence, index }));
  });
};
