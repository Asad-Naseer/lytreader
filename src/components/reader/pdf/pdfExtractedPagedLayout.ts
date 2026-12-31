import type { PdfPointAnchor } from "../../../pdf/pdfText";

// Match epub.js's reflowable paginated layout:
// - body padding: 20px top/bottom, gap / 2 left/right (box-sizing: border-box)
// - gap: even floor(width / 12)
// - dual columns: columnWidth = width / 2 - gap, pitch = width / 2
// - single column: content width = width - gap, pitch = width
export const PDF_PAGED_PAD_TOP = 20;
export const PDF_PAGED_PAD_BOTTOM = 20;

export interface PdfPagedLayoutGeometry {
  cols: number;
  gap: number;
  padX: number;
  contentWidth: number;
  columnWidth: number;
  advance: number;
  contentHeight: number;
}

export const getPdfPagedLineHeight = (textSizePercent: number): number =>
  Math.round((16 * textSizePercent) / 100 * 1.68 * 1000) / 1000;

export const getPdfPagedLayoutGeometry = (
  viewportWidth: number,
  viewportHeight: number,
  cols: number,
  lineHeight?: number,
): PdfPagedLayoutGeometry => {
  const width = Math.max(1, viewportWidth);
  const height = Math.max(1, viewportHeight);
  const section = Math.floor(width / 12);
  const gap = section % 2 === 0 ? section : Math.max(0, section - 1);
  const padX = gap / 2;
  const contentWidth = Math.max(1, width - gap);
  const columnCount = cols === 2 ? 2 : 1;
  const columnWidth =
    columnCount === 2 ? Math.max(1, width / 2 - gap) : contentWidth;
  const advance = columnWidth + gap;
  const rawContentHeight = Math.max(
    1,
    height - PDF_PAGED_PAD_TOP - PDF_PAGED_PAD_BOTTOM,
  );
  const contentHeight =
    lineHeight && lineHeight > 0
      ? Math.max(1, Math.floor(rawContentHeight / lineHeight) * lineHeight)
      : rawContentHeight;
  return {
    cols: columnCount,
    gap,
    padX,
    contentWidth,
    columnWidth,
    advance,
    contentHeight,
  };
};

export const getPdfPagedColumnForContentLeft = (
  contentLeft: number,
  geometry: PdfPagedLayoutGeometry,
  totalColumns: number,
): number => {
  const count = Math.max(1, totalColumns);
  const tolerance = Math.min(4, Math.max(1, geometry.advance * 0.01));
  const column = Math.floor(
    (contentLeft + tolerance) / Math.max(1, geometry.advance),
  );
  return Math.min(Math.max(0, column), count - 1);
};

export const getPdfPagedColumnForRect = (
  rect: DOMRect,
  trackRect: DOMRect,
  geometry: PdfPagedLayoutGeometry,
  totalColumns: number,
): number =>
  getPdfPagedColumnForContentLeft(
    rect.left - trackRect.left - geometry.padX,
    geometry,
    totalColumns,
  );

// Image-only anchors use offsets beyond the text length so they round-trip
// through the existing `pdf:<page>:<offset>` progress format.
export const encodePdfImageAnchor = (
  page: number,
  chars: number,
  imageIndex: number,
): PdfPointAnchor => {
  const index = Math.max(0, Math.floor(imageIndex));
  if (chars <= 0 && index === 0) return { page, offset: 0 };
  return { page, offset: Math.max(0, chars) + 1 + index };
};

export type DecodedPdfAnchorOffset =
  | { kind: "text"; offset: number }
  | { kind: "image"; imageIndex: number };

export const decodePdfAnchorOffset = (
  chars: number,
  rawOffset: number,
): DecodedPdfAnchorOffset => {
  const offset = Math.max(0, Math.floor(rawOffset));
  if (offset > chars) {
    return {
      kind: "image",
      imageIndex: Math.max(0, offset - chars - 1),
    };
  }
  if (chars <= 0) {
    return {
      kind: "image",
      imageIndex: offset === 0 ? 0 : Math.max(0, offset - 1),
    };
  }
  return { kind: "text", offset };
};

export interface PdfPagedViewSnapshot {
  version: 1;
  anchor: PdfPointAnchor;
  rangeStart: number;
  rangeEnd: number;
  leftColumn: number;
  cols: number;
  width: number;
  height: number;
  textSizePercent: number;
  // Height of the virtual prefix spacer (truncated pages before rangeStart)
  // within its column. Preserves column-break phase across window trims and
  // exact restores when the snapshot layout geometry matches.
  prefixHeight?: number;
  // First-column phase for pages seen in this layout, so prepending trimmed
  // pages restores the same column breaks after reopening from the library.
  pagePhases?: Record<string, number>;
  // Per-page top padding overrides that resolve multicol fragmentation dead
  // zones (page number -> padding in px). Restored only when geometry matches.
  pageTopPadding?: Record<string, number>;
  // Per-page top margin overrides (page number -> margin in px). Negative
  // values can close a page gap by up to the paginated margin-bottom; positive
  // values open additional space above a page. Restored with matching geometry.
  pageTopMargin?: Record<string, number>;
}

export const getPdfPagedViewSnapshotKey = (bookId: string): string =>
  `lytreader-pdf-paged-view-v1-${bookId}`;

export const isPdfPagedViewSnapshot = (
  value: unknown,
): value is PdfPagedViewSnapshot => {
  if (!value || typeof value !== "object") return false;
  const snap = value as Partial<PdfPagedViewSnapshot>;
  return (
    snap.version === 1 &&
    Boolean(snap.anchor) &&
    Number.isFinite(snap.anchor?.page) &&
    Number.isFinite(snap.anchor?.offset) &&
    Number.isFinite(snap.rangeStart) &&
    Number.isFinite(snap.rangeEnd) &&
    Number.isFinite(snap.leftColumn) &&
    Number.isFinite(snap.cols) &&
    Number.isFinite(snap.width) &&
    Number.isFinite(snap.height) &&
    Number.isFinite(snap.textSizePercent) &&
    (snap.prefixHeight === undefined ||
      (Number.isFinite(snap.prefixHeight) && (snap.prefixHeight ?? 0) >= 0)) &&
    (snap.pagePhases === undefined ||
      (Boolean(snap.pagePhases) &&
        typeof snap.pagePhases === "object" &&
        !Array.isArray(snap.pagePhases) &&
        Object.values(snap.pagePhases).every(
          (value) => Number.isFinite(value) && value >= 0,
        ))) &&
    (snap.pageTopPadding === undefined ||
      (Boolean(snap.pageTopPadding) &&
        typeof snap.pageTopPadding === "object" &&
        !Array.isArray(snap.pageTopPadding) &&
        Object.entries(snap.pageTopPadding).every(
          ([key, value]) =>
            Number.isFinite(Number(key)) &&
            Number(key) >= 1 &&
            Number.isFinite(value) &&
            value >= 0 &&
            value <= 200,
        ))) &&
    (snap.pageTopMargin === undefined ||
      (Boolean(snap.pageTopMargin) &&
        typeof snap.pageTopMargin === "object" &&
        !Array.isArray(snap.pageTopMargin) &&
        Object.entries(snap.pageTopMargin).every(
          ([key, value]) =>
            Number.isFinite(Number(key)) &&
            Number(key) >= 1 &&
            Number.isFinite(value) &&
            value >= -4096 &&
            value <= 4096,
        )))
  );
};

export interface PdfScrolledViewSnapshot {
  version: 1;
  anchor: PdfPointAnchor;
  scrollTop: number;
  rangeStart: number;
  rangeEnd: number;
  width: number;
  height: number;
  textSizePercent: number;
  pageHeights: Record<string, number>;
}

export const getPdfScrolledViewSnapshotKey = (bookId: string): string =>
  `lytreader-pdf-scrolled-view-v1-${bookId}`;

export const isPdfScrolledViewSnapshot = (
  value: unknown,
): value is PdfScrolledViewSnapshot => {
  if (!value || typeof value !== "object") return false;
  const snap = value as Partial<PdfScrolledViewSnapshot>;
  return (
    snap.version === 1 &&
    Boolean(snap.anchor) &&
    Number.isFinite(snap.anchor?.page) &&
    Number.isFinite(snap.anchor?.offset) &&
    Number.isFinite(snap.scrollTop) &&
    (snap.scrollTop ?? -1) >= 0 &&
    Number.isFinite(snap.rangeStart) &&
    Number.isFinite(snap.rangeEnd) &&
    Number.isFinite(snap.width) &&
    Number.isFinite(snap.height) &&
    Number.isFinite(snap.textSizePercent) &&
    Boolean(snap.pageHeights) &&
    typeof snap.pageHeights === "object" &&
    !Array.isArray(snap.pageHeights)
  );
};

export const isSamePdfPointAnchor = (
  a: PdfPointAnchor,
  b: PdfPointAnchor,
): boolean => a.page === b.page && a.offset === b.offset;
