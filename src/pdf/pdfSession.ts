import {
  loadPdfDocument,
  pdfjsLib,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "./pdfEngine";
import {
  buildPdfPageTextModel,
  type PdfPageTextModel,
} from "./pdfText";

export interface PdfPageSize {
  width: number;
  height: number;
  userUnit: number;
}

export interface PdfOutlineEntry {
  label: string;
  pageNumber: number;
  subitems: PdfOutlineEntry[];
}

export interface PdfLinkArea {
  /** Normalized 0..1 fractions of the page box */
  left: number;
  top: number;
  width: number;
  height: number;
  url?: string;
  pageNumber?: number;
}

const clampPage = (pageNumber: number, numPages: number): number =>
  Math.min(Math.max(1, Math.floor(pageNumber)), Math.max(1, numPages));

export class PdfSession {
  readonly doc: PDFDocumentProxy;
  readonly numPages: number;
  private readonly destroyDoc: () => Promise<void>;
  private readonly pagePromises = new Map<number, Promise<PDFPageProxy>>();
  private readonly pageSizePromises = new Map<number, Promise<PdfPageSize>>();
  private readonly pageSizeCache = new Map<number, PdfPageSize>();
  private readonly pageTextPromises = new Map<number, Promise<PdfPageTextModel>>();
  private readonly pageTextCache = new Map<number, PdfPageTextModel>();
  private readonly pageTextContentPromises = new Map<number, Promise<unknown>>();
  private readonly pageTextContentCache = new Map<number, unknown>();
  private readonly linkCache = new Map<number, Promise<PdfLinkArea[]>>();
  private outlinePromise: Promise<PdfOutlineEntry[]> | null = null;
  private titlePromise: Promise<string> | null = null;
  private destroyed = false;

  private constructor(
    doc: PDFDocumentProxy,
    destroyDoc: () => Promise<void>,
  ) {
    this.doc = doc;
    this.numPages = doc.numPages;
    this.destroyDoc = destroyDoc;
  }

  static async load(
    data: ArrayBuffer,
    password?: string,
  ): Promise<PdfSession> {
    const loaded = await loadPdfDocument(data, password);
    return new PdfSession(loaded.doc, loaded.destroy);
  }

  clampPageNumber(pageNumber: number): number {
    return clampPage(clampPageNumberInt(pageNumber), this.numPages);
  }

  getPage(pageNumber: number): Promise<PDFPageProxy> {
    const num = this.clampPageNumber(pageNumber);
    let promise = this.pagePromises.get(num);
    if (!promise) {
      promise = this.doc.getPage(num);
      this.pagePromises.set(num, promise);
    }
    return promise;
  }

  async getPageSize(pageNumber: number): Promise<PdfPageSize> {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.pageSizeCache.get(num);
    if (cached) return cached;
    let promise = this.pageSizePromises.get(num);
    if (!promise) {
      promise = this.getPage(num).then((page) => {
        const viewport = page.getViewport({ scale: 1 });
        const size = {
          width: Math.max(1, viewport.width),
          height: Math.max(1, viewport.height),
          userUnit: viewport.userUnit || 1,
        };
        this.pageSizeCache.set(num, size);
        return size;
      });
      this.pageSizePromises.set(num, promise);
    }
    return promise;
  }

  async getPageTextContent(pageNumber: number): Promise<unknown> {
    const num = this.clampPageNumber(pageNumber);
    if (this.pageTextContentCache.has(num)) {
      return this.pageTextContentCache.get(num);
    }
    let promise = this.pageTextContentPromises.get(num);
    if (!promise) {
      promise = this.getPage(num).then(async (page) => {
        const content = await page.getTextContent();
        this.pageTextContentCache.set(num, content);
        return content;
      });
      this.pageTextContentPromises.set(num, promise);
    }
    return promise;
  }

  async getPageText(pageNumber: number): Promise<PdfPageTextModel> {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.pageTextCache.get(num);
    if (cached) return cached;
    let promise = this.pageTextPromises.get(num);
    if (!promise) {
      promise = (async () => {
        const [page, content] = await Promise.all([
          this.getPage(num),
          this.getPageTextContent(num),
        ]);
        const viewport = page.getViewport({ scale: 1 });
        const model = buildPdfPageTextModel(
          num,
          content as { items: Array<unknown> },
          viewport,
        );
        this.pageTextCache.set(num, model);
        return model;
      })();
      this.pageTextPromises.set(num, promise);
    }
    return promise;
  }

  getCachedPageText(pageNumber: number): PdfPageTextModel | null {
    return this.pageTextCache.get(pageNumber) ?? null;
  }

  getCachedPageSize(pageNumber: number): PdfPageSize | null {
    return this.pageSizeCache.get(pageNumber) ?? null;
  }

  async getOutline(): Promise<PdfOutlineEntry[]> {
    if (!this.outlinePromise) {
      this.outlinePromise = this.loadOutline().catch(() => []);
    }
    return this.outlinePromise;
  }

  private async resolveDestPageNumber(dest: unknown): Promise<number | null> {
    try {
      let resolved = dest;
      if (typeof resolved === "string") {
        resolved = await this.doc.getDestination(resolved);
      }
      if (!Array.isArray(resolved) || resolved.length === 0) return null;
      const pageRef = resolved[0];
      if (typeof pageRef === "number" && Number.isFinite(pageRef)) {
        // Explicit integer destinations are zero-based page indices.
        return this.clampPageNumber(pageRef + 1);
      }
      if (pageRef && typeof pageRef === "object") {
        const index = await this.doc.getPageIndex(pageRef as never);
        if (Number.isFinite(index)) return this.clampPageNumber(index + 1);
      }
    } catch {
      return null;
    }
    return null;
  }

  private async loadOutline(): Promise<PdfOutlineEntry[]> {
    const rawOutline = await this.doc.getOutline();
    if (!Array.isArray(rawOutline) || rawOutline.length === 0) return [];

    const convertItems = async (
      items: typeof rawOutline,
      depth: number,
    ): Promise<PdfOutlineEntry[]> => {
      const result: PdfOutlineEntry[] = [];
      if (depth > 12) return result;
      for (const item of items) {
        if (!item || typeof item.title !== "string") continue;
        const label = item.title.trim();
        if (!label) continue;
        const pageNumber = await this.resolveDestPageNumber(item.dest);
        const subitems =
          Array.isArray(item.items) && item.items.length > 0
            ? await convertItems(item.items, depth + 1)
            : [];
        if (pageNumber === null) {
          result.push(...subitems);
          continue;
        }
        result.push({ label, pageNumber, subitems });
      }
      return result;
    };

    return convertItems(rawOutline, 0);
  }

  async getTitle(): Promise<string> {
    if (!this.titlePromise) {
      this.titlePromise = this.doc
        .getMetadata()
        .then((meta) => {
          const info = (meta?.info ?? {}) as Record<string, unknown>;
          const title = info.Title;
          return typeof title === "string" ? title.trim() : "";
        })
        .catch(() => "");
    }
    return this.titlePromise;
  }

  async getLinks(pageNumber: number): Promise<PdfLinkArea[]> {
    const num = this.clampPageNumber(pageNumber);
    let cached = this.linkCache.get(num);
    if (cached) return cached;
    cached = (async () => {
      try {
        const page = await this.getPage(num);
        const annotations = await page.getAnnotations({
          intent: "display",
        });
        const viewport = page.getViewport({ scale: 1 });
        const areas: PdfLinkArea[] = [];
        for (const ann of annotations as Array<Record<string, unknown>>) {
          if (!ann || ann.subtype !== "Link") continue;
          const rawRect = ann.rect as number[] | undefined;
          if (!Array.isArray(rawRect) || rawRect.length !== 4) continue;
          const [x1, y1] = viewport.convertToViewportPoint(
            rawRect[0],
            rawRect[1],
          );
          const [x2, y2] = viewport.convertToViewportPoint(
            rawRect[2],
            rawRect[3],
          );
          const left = Math.min(x1, x2);
          const top = Math.min(y1, y2);
          const width = Math.abs(x2 - x1);
          const height = Math.abs(y2 - y1);
          if (width <= 0 || height <= 0) continue;

          let url: string | undefined;
          const rawUrl = ann.unsafeUrl ?? ann.url;
          if (typeof rawUrl === "string" && rawUrl.trim()) {
            const trimmed = rawUrl.trim();
            if (/^(?:javascript|data|file):/i.test(trimmed)) continue;
            url = trimmed;
          }

          let targetPage: number | undefined;
          if (ann.dest) {
            const resolved = await this.resolveDestPageNumber(ann.dest);
            if (resolved) targetPage = resolved;
          }
          if (!url && !targetPage) continue;
          areas.push({
            left: left / Math.max(1, viewport.width),
            top: top / Math.max(1, viewport.height),
            width: width / Math.max(1, viewport.width),
            height: height / Math.max(1, viewport.height),
            ...(url ? { url } : {}),
            ...(targetPage ? { pageNumber: targetPage } : {}),
          });
        }
        return areas;
      } catch {
        return [];
      }
    })();
    this.linkCache.set(num, cached);
    return cached;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pagePromises.clear();
    this.pageSizePromises.clear();
    this.pageTextPromises.clear();
    this.pageTextContentPromises.clear();
    this.linkCache.clear();
    void this.destroyDoc();
  }
}

const clampPageNumberInt = (n: number): number => {
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.round(n));
};

export const renderPdfPageToCanvas = async (
  page: PDFPageProxy,
  options: {
    scale: number;
    outputScale?: number;
    background?: string;
  },
): Promise<HTMLCanvasElement> => {
  const viewport = page.getViewport({ scale: options.scale });
  const outputScale = Math.max(0.1, options.outputScale ?? 1);
  const maxPixels = 16_000_000;
  let safeOutputScale = outputScale;
  const projectedPixels = viewport.width * viewport.height * outputScale * outputScale;
  if (projectedPixels > maxPixels) {
    safeOutputScale = Math.max(
      0.5,
      Math.sqrt(maxPixels / (viewport.width * viewport.height)),
    );
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width * safeOutputScale));
  canvas.height = Math.max(1, Math.floor(viewport.height * safeOutputScale));
  const renderParams: Record<string, unknown> = {
    canvas,
    viewport,
    background: options.background ?? "#ffffff",
  };
  if (Math.abs(safeOutputScale - 1) > 0.001) {
    renderParams.transform = [
      safeOutputScale,
      0,
      0,
      safeOutputScale,
      0,
      0,
    ];
  }
  const task = page.render(renderParams as never);
  await task.promise;
  return canvas;
};

export const renderPdfPageThumbnail = async (
  session: PdfSession,
  pageNumber: number,
  maxWidth = 420,
): Promise<string> => {
  const page = await session.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.max(0.05, maxWidth / Math.max(1, base.width));
  const canvas = await renderPdfPageToCanvas(page, { scale, outputScale: 1 });
  try {
    return canvas.toDataURL("image/jpeg", 0.82);
  } catch {
    return "";
  }
};

export { pdfjsLib };
