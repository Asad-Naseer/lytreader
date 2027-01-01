import { pdfjsLib, type PDFPageProxy } from "./pdfEngine";

export interface PdfPageTextItem {
  itemIndex: number;
  str: string;
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL: boolean;
}

export interface PdfPageTextModel {
  pageNumber: number;
  flatText: string;
  items: PdfPageTextItem[];
  chars: number;
}

export interface PdfPointAnchor {
  page: number;
  offset: number;
}

export interface PdfRangeAnchor {
  start: PdfPointAnchor;
  end: PdfPointAnchor;
}

interface RawTextItem {
  str: string;
  dir?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
  fontName?: string;
}

const getItemGeometry = (
  item: RawTextItem,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
): { x: number; y: number; width: number; height: number } => {
  const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
  const tx = pdfjsLib.Util.transform(viewport.transform, transform);
  const fontHeight = Math.hypot(tx[2], tx[3]) || (item.height ?? 10);
  const angle = Math.atan2(tx[1], tx[0]);
  const fontAscent = fontHeight;
  let x: number;
  let y: number;
  if (Math.abs(angle) < 0.001) {
    x = tx[4];
    y = tx[5] - fontAscent;
  } else {
    x = tx[4] + fontAscent * Math.sin(angle);
    y = tx[5] - fontAscent * Math.cos(angle);
  }
  const hScale = Math.hypot(tx[0], tx[1]) || 1;
  const width = Math.max(0, (item.width ?? 0) * hScale);
  return { x, y, width, height: fontHeight };
};

const needsSyntheticSpace = (
  prev: PdfPageTextItem,
  next: PdfPageTextItem,
): boolean => {
  if (!prev.str || !next.str) return false;
  if (/\s$/.test(prev.str) || /^\s/.test(next.str)) return false;
  const prevCenterY = prev.y + prev.height / 2;
  const nextCenterY = next.y + next.height / 2;
  const lineHeight = Math.max(prev.height, next.height, 1);
  if (Math.abs(nextCenterY - prevCenterY) > lineHeight * 0.55) {
    return true;
  }
  const gap = next.x - (prev.x + prev.width);
  return gap > Math.max(1, Math.min(prev.height, next.height) * 0.14);
};

/**
 * Detect fake-bold/drop-shadow overprints where a PDF draws the same text run
 * twice with a tiny offset. Both copies are returned by pdf.js; we keep one.
 */
const isOverprintDuplicate = (
  prev: PdfPageTextItem,
  next: PdfPageTextItem,
): boolean => {
  if (!prev.str || !next.str) return false;
  if (!prev.str.trim()) return false;
  if (prev.str !== next.str) return false;
  const minHeight = Math.min(prev.height, next.height);
  if (minHeight <= 0) return false;
  if (
    Math.abs(prev.height - next.height) >
    Math.max(0.75, Math.max(prev.height, next.height) * 0.1)
  ) {
    return false;
  }
  const prevCenterY = prev.y + prev.height / 2;
  const nextCenterY = next.y + next.height / 2;
  if (
    Math.abs(prevCenterY - nextCenterY) >
    Math.max(0.75, minHeight * 0.15)
  ) {
    return false;
  }
  const overlap =
    Math.min(prev.x + prev.width, next.x + next.width) -
    Math.max(prev.x, next.x);
  const minWidth = Math.min(prev.width, next.width);
  if (minWidth <= 0.5) {
    return Math.abs(prev.x - next.x) <= Math.max(1.5, minHeight * 0.2);
  }
  const overlapRatio = overlap / minWidth;
  const xDelta = Math.abs(prev.x - next.x);
  return (
    overlapRatio >= 0.8 ||
    (xDelta <= Math.max(1.5, minHeight * 0.2) && overlapRatio >= 0.5)
  );
};

export const buildPdfPageTextModel = (
  pageNumber: number,
  textContent: { items: Array<unknown> },
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
): PdfPageTextModel => {
  const items: PdfPageTextItem[] = [];
  const acceptedByText = new Map<string, PdfPageTextItem[]>();
  let flatText = "";
  let prevNonEmpty: PdfPageTextItem | null = null;
  let pendingBreak: "newline" | "space" | null = null;

  const rawItems = textContent.items as RawTextItem[];
  for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex++) {
    const raw = rawItems[itemIndex];
    if (!raw || typeof raw.str !== "string") continue;
    const geometry = getItemGeometry(raw, viewport);
    const entry: PdfPageTextItem = {
      itemIndex,
      str: raw.str,
      start: flatText.length,
      end: flatText.length,
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      height: geometry.height,
      hasEOL: Boolean(raw.hasEOL),
    };

    if (raw.str.length === 0) {
      if (raw.hasEOL) pendingBreak = "newline";
      items.push(entry);
      continue;
    }

    if (raw.str.trim()) {
      const sameText = acceptedByText.get(raw.str);
      if (sameText?.some((prev) => isOverprintDuplicate(prev, entry))) {
        if (raw.hasEOL) pendingBreak = "newline";
        continue;
      }
    }

    if (prevNonEmpty) {
      let separator = "";
      if (pendingBreak === "newline") {
        separator = "\n";
      } else if (
        pendingBreak === "space" ||
        needsSyntheticSpace(prevNonEmpty, entry)
      ) {
        separator = " ";
      }
      if (flatText.length > 0 && separator) {
        if (separator === "\n") {
          if (!flatText.endsWith("\n")) flatText += "\n";
        } else if (!flatText.endsWith(" ") && !flatText.endsWith("\n")) {
          flatText += separator;
        }
      }
    }

    entry.start = flatText.length;
    flatText += raw.str;
    entry.end = flatText.length;
    items.push(entry);
    if (raw.str.trim()) {
      const sameText = acceptedByText.get(raw.str);
      if (sameText) {
        sameText.push(entry);
      } else {
        acceptedByText.set(raw.str, [entry]);
      }
    }
    prevNonEmpty = entry;
    pendingBreak = raw.hasEOL ? "newline" : null;
  }

  return {
    pageNumber,
    flatText,
    items,
    chars: flatText.length,
  };
};

export const formatPdfPointAnchor = (anchor: PdfPointAnchor): string =>
  `pdf:${anchor.page}:${anchor.offset}`;

export const formatPdfRangeAnchor = (range: PdfRangeAnchor): string => {
  const { start, end } = range;
  if (start.page === end.page) {
    return `pdf:${start.page}:${start.offset}-${end.offset}`;
  }
  return `pdf:${start.page}:${start.offset}-${end.page}:${end.offset}`;
};

export const parsePdfPointAnchor = (
  value: string | null | undefined,
): PdfPointAnchor | null => {
  if (!value) return null;
  const match = /^pdf:(\d+):(\d+)$/.exec(value.trim());
  if (!match) return null;
  const page = Number(match[1]);
  const offset = Number(match[2]);
  if (!Number.isFinite(page) || page < 1 || !Number.isFinite(offset)) {
    return null;
  }
  return { page, offset: Math.max(0, Math.floor(offset)) };
};

export const parsePdfRangeAnchor = (
  value: string | null | undefined,
): PdfRangeAnchor | null => {
  if (!value) return null;
  const match = /^pdf:(\d+):(\d+)-(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const startPage = Number(match[1]);
  const startOffset = Number(match[2]);
  const endPage = match[4] !== undefined ? Number(match[3]) : startPage;
  const endOffset = Number(match[4] !== undefined ? match[4] : match[3]);
  if (
    !Number.isFinite(startPage) ||
    !Number.isFinite(startOffset) ||
    !Number.isFinite(endPage) ||
    !Number.isFinite(endOffset) ||
    startPage < 1 ||
    endPage < 1
  ) {
    return null;
  }
  return {
    start: { page: startPage, offset: Math.max(0, Math.floor(startOffset)) },
    end: { page: endPage, offset: Math.max(0, Math.floor(endOffset)) },
  };
};

export const isPdfAnchorString = (value: string | null | undefined): boolean =>
  typeof value === "string" && value.startsWith("pdf:");

export const comparePdfAnchors = (
  a: PdfPointAnchor,
  b: PdfPointAnchor,
): number => (a.page !== b.page ? a.page - b.page : a.offset - b.offset);

export const normalizePdfRange = (
  range: PdfRangeAnchor,
): PdfRangeAnchor => {
  if (comparePdfAnchors(range.start, range.end) <= 0) return range;
  return { start: { ...range.end }, end: { ...range.start } };
};

export const getPdfRangeKey = (range: PdfRangeAnchor): string =>
  formatPdfRangeAnchor(normalizePdfRange(range));

export const clampAnchorOffset = (
  anchor: PdfPointAnchor,
  pageLength: number,
): PdfPointAnchor => {
  const max = Math.max(0, pageLength);
  return {
    page: anchor.page,
    offset: Math.min(max, Math.max(0, Math.floor(anchor.offset))),
  };
};

export const pageIntersection = (
  range: PdfRangeAnchor,
  pageNumber: number,
  pageLength: number,
): { start: number; end: number } | null => {
  const norm = normalizePdfRange(range);
  if (pageNumber < norm.start.page || pageNumber > norm.end.page) {
    return null;
  }
  const start =
    pageNumber === norm.start.page ? Math.min(pageLength, norm.start.offset) : 0;
  const end =
    pageNumber === norm.end.page
      ? Math.min(pageLength, norm.end.offset)
      : pageLength;
  if (end <= start) return null;
  return { start: Math.max(0, start), end: Math.max(0, end) };
};

export const formatPdfSelectedText = (raw: string): string => {
  const cleaned = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned;
};

export const expandWordAtOffset = (
  flatText: string,
  offset: number,
): { start: number; end: number } | null => {
  if (!flatText) return null;
  let idx = Math.min(Math.max(0, Math.floor(offset)), flatText.length - 1);
  const isSpace = (ch: string) => /\s/.test(ch);

  if (isSpace(flatText[idx] ?? "")) {
    let left = idx - 1;
    while (left >= 0 && isSpace(flatText[left])) left--;
    let right = idx + 1;
    while (right < flatText.length && isSpace(flatText[right])) right++;
    if (left >= 0) {
      idx = left;
    } else if (right < flatText.length) {
      idx = right;
    } else {
      return null;
    }
  }

  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locales?: string,
        options?: { granularity: "word" },
      ) => {
        segment: (
          input: string,
        ) => Iterable<{ segment: string; index: number; isWordLike?: boolean }>;
      };
    }
  ).Segmenter;

  if (Segmenter) {
    const segmenter = new Segmenter("en", { granularity: "word" });
    for (const seg of segmenter.segment(flatText)) {
      const segStart = seg.index;
      const segEnd = segStart + seg.segment.length;
      if (idx < segStart || idx >= segEnd) continue;
      if (seg.isWordLike) {
        return { start: segStart, end: segEnd };
      }
      break;
    }
  }

  let start = idx;
  let end = idx + 1;
  while (start > 0 && !isSpace(flatText[start - 1])) start--;
  while (end < flatText.length && !isSpace(flatText[end])) end++;
  if (end <= start) return null;
  return { start, end };
};

export const getPdfRangeTextSync = (
  pages: Map<number, PdfPageTextModel>,
  range: PdfRangeAnchor,
): string => {
  const norm = normalizePdfRange(range);
  const parts: string[] = [];
  for (let page = norm.start.page; page <= norm.end.page; page++) {
    const model = pages.get(page);
    if (!model) continue;
    const intersection = pageIntersection(norm, page, model.flatText.length);
    if (!intersection) continue;
    parts.push(model.flatText.slice(intersection.start, intersection.end));
  }
  return formatPdfSelectedText(parts.join("\n"));
};

export const getAnchorGeometryItem = (
  model: PdfPageTextModel,
  offset: number,
): PdfPageTextItem | null => {
  if (!model.items.length) return null;
  const clamped = Math.min(Math.max(0, offset), Math.max(0, model.flatText.length - 1));
  for (let i = 0; i < model.items.length; i++) {
    const item = model.items[i];
    if (item.str.length === 0) continue;
    if (clamped >= item.start && clamped < item.end) return item;
  }
  for (let i = model.items.length - 1; i >= 0; i--) {
    const item = model.items[i];
    if (item.str.length > 0 && clamped >= item.start) return item;
  }
  return null;
};
