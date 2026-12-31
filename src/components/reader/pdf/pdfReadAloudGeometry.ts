import type { PdfReadAloudImageBounds, PdfReadAloudImageInfo } from "./pdfSelectionUtils";
import {
  getPdfPageRectForOffsets,
  type PdfPageRuntime,
} from "./pdfPageRuntime";

export interface PdfReadAloudGeometryItem {
  start: number;
  end: number;
  image?: PdfReadAloudImageInfo | null;
}

export interface PdfRelativeImageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const getPdfExtractedImageElementRect = (
  pageEl: HTMLElement,
  imageIndex: number,
): DOMRect | null => {
  const figures = pageEl.querySelectorAll<HTMLElement>(
    "[data-pdf-extracted-image]",
  );
  if (figures.length === 0) return null;
  const index = Math.max(
    0,
    Math.min(figures.length - 1, Math.floor(imageIndex)),
  );
  const figure = figures[index];
  const visual = figure.querySelector<HTMLElement>("img, button") ?? figure;
  const rect = visual.getBoundingClientRect();
  if (rect.width > 0.5 && rect.height > 0.5) return rect;
  const rects = visual.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    if (rects[i].width > 0.5 && rects[i].height > 0.5) return rects[i];
  }
  return null;
};

export const getPdfFixedImageRelativeRect = (
  pageEl: HTMLElement,
  bounds: PdfReadAloudImageBounds,
): PdfRelativeImageRect | null => {
  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width <= 0.5 || pageRect.height <= 0.5) return null;
  const pageWidth = bounds.pageWidth > 0 ? bounds.pageWidth : 1;
  const pageHeight = bounds.pageHeight > 0 ? bounds.pageHeight : 1;
  const left = (bounds.left / pageWidth) * pageRect.width;
  const top = (bounds.top / pageHeight) * pageRect.height;
  const width = (bounds.width / pageWidth) * pageRect.width;
  const height = (bounds.height / pageHeight) * pageRect.height;
  if (width <= 0.5 || height <= 0.5) return null;
  return { left, top, width, height };
};

export const getPdfFixedImageClientRect = (
  runtime: PdfPageRuntime,
  bounds: PdfReadAloudImageBounds,
): DOMRect | null => {
  const pageRect = runtime.pageEl.getBoundingClientRect();
  const rel = getPdfFixedImageRelativeRect(runtime.pageEl, bounds);
  if (!rel) return null;
  return new DOMRect(
    pageRect.left + rel.left,
    pageRect.top + rel.top,
    rel.width,
    rel.height,
  );
};

export const getPdfReadAloudItemClientRects = (
  runtime: PdfPageRuntime,
  item: PdfReadAloudGeometryItem,
  extractedMode: boolean,
): DOMRect[] => {
  if (item.image) {
    if (extractedMode) {
      const rect = getPdfExtractedImageElementRect(
        runtime.pageEl,
        item.image.index,
      );
      return rect ? [rect] : [];
    }
    const rect = getPdfFixedImageClientRect(runtime, item.image.bounds);
    return rect ? [rect] : [];
  }
  return getPdfPageRectForOffsets(runtime, item.start, item.end);
};
