import type { TocItem } from "../components/reader/readerUtils";
import type { PdfOutlineEntry } from "./pdfSession";

export interface FlatOutlineEntry {
  label: string;
  href: string;
  pageNumber: number;
  order: number;
}

export const PDF_TOC_HREF_PREFIX = "pdf-page:";

export const makePdfTocHref = (pageNumber: number, order: number): string =>
  `${PDF_TOC_HREF_PREFIX}${pageNumber}:${order}`;

export const parsePdfTocPage = (href: string): number | null => {
  if (!href.startsWith(PDF_TOC_HREF_PREFIX)) return null;
  const rest = href.slice(PDF_TOC_HREF_PREFIX.length);
  const page = Number(rest.split(":")[0]);
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : null;
};

export const buildPdfToc = (
  entries: PdfOutlineEntry[],
): { toc: TocItem[]; flat: FlatOutlineEntry[] } => {
  const flat: FlatOutlineEntry[] = [];
  let order = 0;

  const convert = (list: PdfOutlineEntry[]): TocItem[] =>
    list.map((entry) => {
      const currentOrder = order++;
      const href = makePdfTocHref(entry.pageNumber, currentOrder);
      flat.push({
        label: entry.label,
        href,
        pageNumber: entry.pageNumber,
        order: currentOrder,
      });
      const subitems =
        entry.subitems.length > 0 ? convert(entry.subitems) : undefined;
      return {
        id: href,
        href,
        label: entry.label,
        ...(subitems ? { subitems } : {}),
      };
    });

  const toc = convert(entries);
  return { toc, flat };
};

export const findPdfChapterForPage = (
  flat: FlatOutlineEntry[],
  pageNumber: number,
): { label: string; href: string } => {
  let best: FlatOutlineEntry | null = null;
  for (const entry of flat) {
    if (entry.pageNumber > pageNumber) continue;
    if (
      !best ||
      entry.pageNumber > best.pageNumber ||
      (entry.pageNumber === best.pageNumber && entry.order > best.order)
    ) {
      best = entry;
    }
  }
  if (best) return { label: best.label, href: best.href };
  return { label: "Unknown Chapter", href: "" };
};
