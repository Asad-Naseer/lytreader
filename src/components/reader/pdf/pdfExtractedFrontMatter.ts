import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import { getPdfPagePassages } from "../../../pdf/pdfPassages";
import { getPdfPagedLayoutGeometry } from "./pdfExtractedPagedLayout";

// Leading front matter (cover, title, contents, illustrations, etc.) often
// contains image-only or short pages that otherwise share columns with the
// next page. Keep those pages in discrete columns until the first page whose
// text is tall enough to fill a column, then resume normal continuous flow.
export const PAGED_FRONT_MATTER_SCAN_PAGES = 12;
const APPROX_CHAR_WIDTH_EM = 0.52;
const FRONT_MATTER_BODY_TEXT_CHARS = 500;

export interface PdfFrontMatterLayout {
  // Last page (>= 2) that should begin in its own column, or 0 for none.
  columnBreakEnd: number;
  // Last leading front-matter page before the first body-text page.
  frontMatterEnd: number;
}

export const preloadPdfFrontMatterPages = async (
  session: Pick<PdfSession, "getPageText">,
  totalPages: number,
): Promise<void> => {
  const end = Math.min(Math.max(1, totalPages), PAGED_FRONT_MATTER_SCAN_PAGES);
  for (let page = 1; page <= end; page++) {
    try {
      await session.getPageText(page);
    } catch {
      // Ignore per-page failures; the layout pass treats missing models as
      // short pages.
    }
  }
};

const estimatePageHeight = (
  model: PdfPageTextModel,
  columnWidth: number,
  lineHeight: number,
  fontSizePx: number,
): number => {
  const passages = getPdfPagePassages(model);
  // Paginated pages reserve two lines for top padding, one for the page label
  // and border, then each passage adds wrapped lines plus a 1em bottom margin.
  let height = lineHeight * 3 + 1;
  const flatText = model.flatText;
  const avgCharWidth = fontSizePx * APPROX_CHAR_WIDTH_EM;
  for (let i = 0; i < passages.length; i++) {
    const passage = passages[i];
    const text = flatText
      .slice(passage.start, passage.end)
      .replace(/\s+/g, " ")
      .trim();
    const lines = Math.max(
      1,
      Math.ceil((text.length * avgCharWidth) / Math.max(1, columnWidth)),
    );
    height += lines * lineHeight + fontSizePx;
  }
  return height;
};

export const getPdfFrontMatterLayout = (
  session: Pick<PdfSession, "getCachedPageText">,
  totalPages: number,
  width: number,
  height: number,
  cols: number,
  textSizePercent: number,
  lineHeight: number,
): PdfFrontMatterLayout => {
  if (totalPages <= 1 || width <= 0 || height <= 0) {
    return { columnBreakEnd: 0, frontMatterEnd: 0 };
  }
  const geometry = getPdfPagedLayoutGeometry(
    width,
    height,
    cols,
    lineHeight,
  );
  const fontSizePx = (16 * textSizePercent) / 100;
  const scanLimit = Math.min(totalPages, PAGED_FRONT_MATTER_SCAN_PAGES);
  let hasText = false;
  let columnBreakEnd: number | null = null;
  let frontMatterEnd: number | null = null;
  let scannedPages = 0;
  for (let page = 1; page <= scanLimit; page++) {
    const model = session.getCachedPageText(page);
    if (!model) break;
    scannedPages = page;
    const flatText = model.flatText;
    if (flatText.trim()) hasText = true;
    if (
      frontMatterEnd === null &&
      flatText.replace(/\s+/g, "").length >= FRONT_MATTER_BODY_TEXT_CHARS
    ) {
      frontMatterEnd = page === 1 ? 0 : page - 1;
    }
    if (columnBreakEnd === null) {
      const estimatedHeight = estimatePageHeight(
        model,
        geometry.columnWidth,
        lineHeight,
        fontSizePx,
      );
      if (estimatedHeight >= geometry.contentHeight) {
        columnBreakEnd = page === 1 ? 0 : page;
      }
    }
    if (columnBreakEnd !== null && frontMatterEnd !== null) break;
  }
  if (!hasText) return { columnBreakEnd: 0, frontMatterEnd: 0 };
  return {
    columnBreakEnd:
      columnBreakEnd ?? (frontMatterEnd ?? scannedPages),
    frontMatterEnd: frontMatterEnd ?? 0,
  };
};
