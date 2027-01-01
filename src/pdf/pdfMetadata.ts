import { PdfSession, renderPdfPageThumbnail } from "./pdfSession";

const COVER_MAX_WIDTH = 480;
const COVER_ASPECT_RATIO = 2 / 3;
const COVER_ASPECT_TOLERANCE = 0.04;

type CoverEdgeColors = {
  top: string;
  bottom: string;
  left: string;
  right: string;
};

const FALLBACK_EDGE_COLORS: CoverEdgeColors = {
  top: "#ffffff",
  bottom: "#ffffff",
  left: "#ffffff",
  right: "#ffffff",
};

const sampleCoverEdgeColors = (
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): CoverEdgeColors => {
  try {
    const sampleWidth = Math.max(1, Math.min(64, sourceWidth));
    const sampleHeight = Math.max(1, Math.min(64, sourceHeight));
    const sample = document.createElement("canvas");
    sample.width = sampleWidth;
    sample.height = sampleHeight;
    const ctx = sample.getContext("2d", { willReadFrequently: true });
    if (!ctx) return FALLBACK_EDGE_COLORS;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, sampleWidth, sampleHeight);
    ctx.drawImage(source, 0, 0, sampleWidth, sampleHeight);
    const { data } = ctx.getImageData(0, 0, sampleWidth, sampleHeight);

    const average = (points: Array<[number, number]>): string => {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (const [x, y] of points) {
        const index = (y * sampleWidth + x) * 4;
        r += data[index];
        g += data[index + 1];
        b += data[index + 2];
        count += 1;
      }
      if (count === 0) return "#ffffff";
      return `rgb(${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)})`;
    };

    // Skip the outermost pixel row/column to avoid 1px PDF/JPEG border artifacts.
    const inset = sampleWidth > 4 && sampleHeight > 4 ? 1 : 0;
    const topPoints: Array<[number, number]> = [];
    const bottomPoints: Array<[number, number]> = [];
    const leftPoints: Array<[number, number]> = [];
    const rightPoints: Array<[number, number]> = [];
    for (let x = 0; x < sampleWidth; x++) {
      topPoints.push([x, inset]);
      bottomPoints.push([x, sampleHeight - 1 - inset]);
    }
    for (let y = 0; y < sampleHeight; y++) {
      leftPoints.push([inset, y]);
      rightPoints.push([sampleWidth - 1 - inset, y]);
    }
    return {
      top: average(topPoints),
      bottom: average(bottomPoints),
      left: average(leftPoints),
      right: average(rightPoints),
    };
  } catch {
    return FALLBACK_EDGE_COLORS;
  }
};

const shouldFitCoverToCardAspect = (
  sourceWidth: number,
  sourceHeight: number,
): boolean => {
  if (sourceWidth <= 0 || sourceHeight <= 0) return false;
  const ratio = sourceWidth / sourceHeight;
  return (
    Math.abs(ratio - COVER_ASPECT_RATIO) / COVER_ASPECT_RATIO >
    COVER_ASPECT_TOLERANCE
  );
};

const sourceToCoverDataUrl = (
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxWidth = COVER_MAX_WIDTH,
): string => {
  if (sourceWidth <= 0 || sourceHeight <= 0) return "";
  const fitToCard = shouldFitCoverToCardAspect(sourceWidth, sourceHeight);
  let scale = Math.min(1, maxWidth / sourceWidth);
  if (fitToCard) {
    const maxHeight = maxWidth / COVER_ASPECT_RATIO;
    scale = Math.min(scale, maxHeight / sourceHeight);
  }
  const contentWidth = Math.max(1, Math.round(sourceWidth * scale));
  const contentHeight = Math.max(1, Math.round(sourceHeight * scale));

  let canvasWidth = contentWidth;
  let canvasHeight = contentHeight;
  let drawX = 0;
  let drawY = 0;
  if (fitToCard) {
    const contentRatio = contentWidth / contentHeight;
    if (contentRatio > COVER_ASPECT_RATIO) {
      // Wider than the 2:3 shelf card: pad top/bottom with the cover's edge colors.
      canvasHeight = Math.max(
        contentHeight,
        Math.round(contentWidth / COVER_ASPECT_RATIO),
      );
      drawY = Math.round((canvasHeight - contentHeight) / 2);
    } else {
      // Taller than the 2:3 shelf card: pad left/right with the cover's edge colors.
      canvasWidth = Math.max(
        contentWidth,
        Math.round(contentHeight * COVER_ASPECT_RATIO),
      );
      drawX = Math.round((canvasWidth - contentWidth) / 2);
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  if (fitToCard) {
    const edge = sampleCoverEdgeColors(source, sourceWidth, sourceHeight);
    if (canvasWidth > contentWidth) {
      ctx.fillStyle = edge.left;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      ctx.fillStyle = edge.right;
      ctx.fillRect(
        drawX + contentWidth,
        0,
        canvasWidth - drawX - contentWidth,
        canvasHeight,
      );
    } else {
      ctx.fillStyle = edge.top;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      ctx.fillStyle = edge.bottom;
      ctx.fillRect(
        0,
        drawY + contentHeight,
        canvasWidth,
        canvasHeight - drawY - contentHeight,
      );
    }
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(drawX, drawY, contentWidth, contentHeight);
  const edgeInset =
    fitToCard && sourceWidth > 8 && sourceHeight > 8 ? 2 : 0;
  ctx.drawImage(
    source,
    edgeInset,
    edgeInset,
    sourceWidth - edgeInset * 2,
    sourceHeight - edgeInset * 2,
    drawX,
    drawY,
    contentWidth,
    contentHeight,
  );
  try {
    return canvas.toDataURL("image/jpeg", 0.86);
  } catch {
    return "";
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
    return sourceToCoverDataUrl(source, sourceWidth, sourceHeight, maxWidth);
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

const dataUrlToCoverDataUrl = async (
  dataUrl: string,
  maxWidth = COVER_MAX_WIDTH,
): Promise<string> => {
  if (!dataUrl) return "";
  const response = await fetch(dataUrl);
  if (!response.ok) return "";
  return blobToCoverDataUrl(await response.blob(), maxWidth);
};

const loadSession = async (arrayBuffer: ArrayBuffer): Promise<PdfSession | null> => {
  try {
    return await PdfSession.load(arrayBuffer);
  } catch {
    return null;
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
          const rendered = await renderPdfPageThumbnail(
            session,
            1,
            COVER_MAX_WIDTH,
          );
          cover = await dataUrlToCoverDataUrl(rendered, COVER_MAX_WIDTH);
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
