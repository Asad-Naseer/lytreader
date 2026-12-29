import type {
  PdfPageImage,
  PdfPageImageRegion,
  PdfSession,
} from "../../../pdf/pdfSession";

export interface PdfImageRegionHit {
  pageNumber: number;
  pageEl: HTMLElement;
  fractionX: number;
  fractionY: number;
  pageWidth: number;
  pageHeight: number;
  region: PdfPageImageRegion;
}

export const findPdfPageAtClientPoint = (
  viewer: HTMLElement,
  clientX: number,
  clientY: number,
): { pageNumber: number; pageEl: HTMLElement; fractionX: number; fractionY: number } | null => {
  const pages = viewer.querySelectorAll<HTMLElement>(
    ".neo-pdf-page[data-pdf-page-number]",
  );
  for (const pageEl of pages) {
    const rect = pageEl.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      clientX < rect.left - 2 ||
      clientX > rect.right + 2 ||
      clientY < rect.top - 2 ||
      clientY > rect.bottom + 2
    ) {
      continue;
    }
    const pageNumber = Number(pageEl.dataset.pdfPageNumber);
    if (!Number.isFinite(pageNumber)) continue;
    return {
      pageNumber,
      pageEl,
      fractionX: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      fractionY: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  }
  return null;
};

const pickRegionAtFraction = (
  regions: PdfPageImageRegion[],
  fractionX: number,
  fractionY: number,
): PdfPageImageRegion | null => {
  if (regions.length === 0) return null;
  const pageWidth = regions[0].pageWidth;
  const pageHeight = regions[0].pageHeight;
  const px = fractionX * pageWidth;
  const py = fractionY * pageHeight;
  let best: PdfPageImageRegion | null = null;
  let bestArea = Infinity;
  for (const region of regions) {
    if (
      px < region.left - 2 ||
      px > region.left + region.width + 2 ||
      py < region.top - 2 ||
      py > region.top + region.height + 2
    ) {
      continue;
    }
    const area = region.width * region.height;
    if (area < bestArea) {
      bestArea = area;
      best = region;
    }
  }
  return best;
};

const pickImageAtFraction = (
  images: PdfPageImage[],
  fractionX: number,
  fractionY: number,
): PdfPageImage | null => {
  if (images.length === 0) return null;
  const pageWidth = images[0].pageWidth;
  const pageHeight = images[0].pageHeight;
  const px = fractionX * pageWidth;
  const py = fractionY * pageHeight;
  let best: PdfPageImage | null = null;
  let bestArea = Infinity;
  for (const image of images) {
    if (
      px < image.left - 2 ||
      px > image.left + image.width + 2 ||
      py < image.top - 2 ||
      py > image.top + image.height + 2
    ) {
      continue;
    }
    const area = image.width * image.height;
    if (area < bestArea) {
      bestArea = area;
      best = image;
    }
  }
  return best;
};

export const findCachedPdfImageHitAtClientPoint = (
  viewer: HTMLElement,
  session: PdfSession | null,
  clientX: number,
  clientY: number,
): PdfImageRegionHit | null => {
  if (!session) return null;
  const page = findPdfPageAtClientPoint(viewer, clientX, clientY);
  if (!page) return null;
  const regions = session.getCachedPageImageRegions(page.pageNumber);
  if (!regions || regions.length === 0) return null;
  const region = pickRegionAtFraction(
    regions,
    page.fractionX,
    page.fractionY,
  );
  if (!region) return null;
  return {
    ...page,
    pageWidth: region.pageWidth,
    pageHeight: region.pageHeight,
    region,
  };
};

export const resolvePdfImageUrlForHit = async (
  session: PdfSession,
  hit: PdfImageRegionHit,
): Promise<string | null> => {
  const images = await session.getPageImages(hit.pageNumber).catch(() => []);
  const image = pickImageAtFraction(
    images,
    hit.fractionX,
    hit.fractionY,
  );
  return image?.url ?? null;
};

export const resolvePdfImageUrlAtClientPoint = async (
  viewer: HTMLElement,
  session: PdfSession | null,
  clientX: number,
  clientY: number,
): Promise<string | null> => {
  if (!session) return null;
  const page = findPdfPageAtClientPoint(viewer, clientX, clientY);
  if (!page) return null;
  const regions = await session
    .getPageImageRegions(page.pageNumber)
    .catch(() => []);
  const region = pickRegionAtFraction(
    regions,
    page.fractionX,
    page.fractionY,
  );
  if (!region) return null;
  const images = await session.getPageImages(page.pageNumber).catch(() => []);
  const image = pickImageAtFraction(images, page.fractionX, page.fractionY);
  return image?.url ?? null;
};
