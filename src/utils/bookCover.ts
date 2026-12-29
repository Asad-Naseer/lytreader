import type { BookFormat } from "./bookFormat";
import { extractEpubCover, extractEpubDetails } from "./cover";

export const extractBookDetails = async (
  arrayBuffer: ArrayBuffer,
  fallbackName: string,
  format: BookFormat,
  skipMetadata = false,
): Promise<{ cover: string; title: string }> => {
  if (format === "pdf") {
    const { extractPdfDetails } = await import("../pdf/pdfMetadata");
    return extractPdfDetails(arrayBuffer, fallbackName, skipMetadata);
  }
  return extractEpubDetails(arrayBuffer, fallbackName, skipMetadata);
};

export const extractBookCover = async (
  arrayBuffer: ArrayBuffer,
  format: BookFormat,
): Promise<string> => {
  if (format === "pdf") {
    const { extractPdfCover } = await import("../pdf/pdfMetadata");
    return extractPdfCover(arrayBuffer);
  }
  return extractEpubCover(arrayBuffer);
};
