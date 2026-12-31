import type { PdfPageTextModel } from "./pdfText";

export interface PdfPagePassage {
  /** Start offset in the page's flatText */
  start: number;
  /** End offset in the page's flatText */
  end: number;
  /** First text item index included in the passage */
  itemStartIndex: number;
  /** Last text item index included in the passage */
  itemEndIndex: number;
  /** Vertical bounds in scale-1 page coordinates */
  top: number;
  bottom: number;
}

interface PassageAccumulator {
  start: number;
  end: number;
  itemStartIndex: number;
  itemEndIndex: number;
  lineTop: number;
  lineBottom: number;
  lineCenter: number;
  lineHeight: number;
}

const passagesCache = new WeakMap<PdfPageTextModel, PdfPagePassage[]>();

/**
 * Group the page's text items into paragraph-like passages using their
 * rendered line geometry. Consecutive lines stay in the same passage;
 * a larger vertical gap starts a new passage.
 */
export const getPdfPagePassages = (
  model: PdfPageTextModel,
): PdfPagePassage[] => {
  const cached = passagesCache.get(model);
  if (cached) return cached;
  const passages: PdfPagePassage[] = [];
  let current: PassageAccumulator | null = null;

  const flush = () => {
    if (!current) return;
    passages.push({
      start: current.start,
      end: current.end,
      itemStartIndex: current.itemStartIndex,
      itemEndIndex: current.itemEndIndex,
      top: current.lineTop,
      bottom: current.lineBottom,
    });
    current = null;
  };

  for (let i = 0; i < model.items.length; i++) {
    const item = model.items[i];
    if (!item || item.str.length === 0 || item.end <= item.start) continue;

    const height = Math.max(1, item.height);
    const top = item.y;
    const bottom = top + height;
    const center = top + height / 2;

    if (!current) {
      current = {
        start: item.start,
        end: item.end,
        itemStartIndex: i,
        itemEndIndex: i,
        lineTop: top,
        lineBottom: bottom,
        lineCenter: center,
        lineHeight: height,
      };
      continue;
    }

    const tolerance = Math.max(
      2,
      Math.min(height, current.lineHeight) * 0.45,
    );
    if (Math.abs(center - current.lineCenter) <= tolerance) {
      current.end = Math.max(current.end, item.end);
      current.itemEndIndex = i;
      current.lineTop = Math.min(current.lineTop, top);
      current.lineBottom = Math.max(current.lineBottom, bottom);
      current.lineCenter = (current.lineTop + current.lineBottom) / 2;
      current.lineHeight = Math.max(current.lineHeight, height);
      continue;
    }

    const rawGap = top - current.lineBottom;
    const gap = rawGap < 0 ? Math.abs(rawGap) : rawGap;
    const paragraphGap = Math.max(
      5,
      Math.min(height, current.lineHeight) * 0.55,
    );
    if (gap > paragraphGap) {
      flush();
      current = {
        start: item.start,
        end: item.end,
        itemStartIndex: i,
        itemEndIndex: i,
        lineTop: top,
        lineBottom: bottom,
        lineCenter: center,
        lineHeight: height,
      };
    } else {
      current.end = Math.max(current.end, item.end);
      current.itemEndIndex = i;
      current.lineTop = top;
      current.lineBottom = bottom;
      current.lineCenter = center;
      current.lineHeight = height;
    }
  }

  flush();
  passagesCache.set(model, passages);
  return passages;
};
