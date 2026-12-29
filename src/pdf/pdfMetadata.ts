import { PdfSession, renderPdfPageThumbnail } from "./pdfSession";

const loadSession = async (arrayBuffer: ArrayBuffer): Promise<PdfSession | null> => {
  try {
    return await PdfSession.load(arrayBuffer);
  } catch {
    return null;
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
      try {
        cover = await renderPdfPageThumbnail(session, 1, 480);
      } catch {
        cover = "";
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
