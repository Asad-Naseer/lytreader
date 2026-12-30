import { PdfSession, renderPdfPageThumbnail } from "./pdfSession";

const COVER_MAX_WIDTH = 480;

const loadSession = async (arrayBuffer: ArrayBuffer): Promise<PdfSession | null> => {
  try {
    return await PdfSession.load(arrayBuffer);
  } catch {
    return null;
  }
};

const blobToCoverDataUrl = async (
  blob: Blob,
  maxWidth = COVER_MAX_WIDTH,
): Promise<string> => {
  let source: CanvasImageSource | null = null;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let bitmap: ImageBitmap | null = null;
  let objectUrl = "";
  let imageEl: HTMLImageElement | null = null;
  try {
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(blob);
        source = bitmap;
        sourceWidth = bitmap.width;
        sourceHeight = bitmap.height;
      } catch {
        bitmap = null;
      }
    }
    if (!source) {
      objectUrl = URL.createObjectURL(blob);
      imageEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Could not decode cover image"));
        img.src = objectUrl;
      });
      source = imageEl;
      sourceWidth = imageEl.naturalWidth;
      sourceHeight = imageEl.naturalHeight;
    }
    if (!source || sourceWidth <= 0 || sourceHeight <= 0) return "";
    const scale = Math.min(1, maxWidth / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    try {
      return canvas.toDataURL("image/jpeg", 0.86);
    } catch {
      return "";
    }
  } catch {
    return "";
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        // Ignore bitmap cleanup failures
      }
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    void imageEl;
  }
};

const extractEmbeddedPdfCover = async (session: PdfSession): Promise<string> => {
  try {
    const images = await session.getPageImages(1);
    if (images.length === 0) return "";
    const candidates = images
      .map((image) => {
        const pageWidth = Math.max(1, image.pageWidth);
        const pageHeight = Math.max(1, image.pageHeight);
        const width = Math.max(
          0,
          Math.min(pageWidth, image.left + image.width) - Math.max(0, image.left),
        );
        const height = Math.max(
          0,
          Math.min(pageHeight, image.top + image.height) - Math.max(0, image.top),
        );
        const coverage = (width * height) / (pageWidth * pageHeight);
        return { image, coverage, area: width * height };
      })
      .filter(
        ({ image, coverage }) =>
          coverage >= 0.5 &&
          image.naturalWidth >= 64 &&
          image.naturalHeight >= 64,
      )
      .sort((a, b) => b.coverage - a.coverage || b.area - a.area);
    const best = candidates[0]?.image;
    if (!best) return "";
    const response = await fetch(best.url);
    if (!response.ok) return "";
    const blob = await response.blob();
    return blobToCoverDataUrl(blob, COVER_MAX_WIDTH);
  } catch {
    return "";
  }
};

export const extractPdfDetails = async (
  arrayBuffer: ArrayBuffer,
  fallbackName: string,
  skipMetadata = false,
): Promise<{ cover: string; title: string }> => {
  const session = await loadSession(arrayBuffer);
  if (!session) return { cover: "", title: fallbackName };

  let cover = "";
  let title = fallbackName;
  try {
    if (!skipMetadata) {
      const metaTitle = await session.getTitle();
      if (metaTitle) title = metaTitle;
    }
    if (session.numPages > 0) {
      cover = await extractEmbeddedPdfCover(session);
      if (!cover) {
        try {
          cover = await renderPdfPageThumbnail(session, 1, COVER_MAX_WIDTH);
        } catch {
          cover = "";
        }
      }
    }
  } finally {
    session.destroy();
  }
  return { cover, title };
};

export const extractPdfCover = async (
  arrayBuffer: ArrayBuffer,
): Promise<string> => {
  const { cover, title } = await extractPdfDetails(arrayBuffer, "", true);
  void title;
  return cover;
};
