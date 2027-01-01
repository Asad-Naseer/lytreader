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
import {
  loadCachedPdfPageImages,
  loadCachedPdfPageText,
  peekCachedPdfPageImages,
  peekCachedPdfPageText,
  storeCachedPdfPageImages,
  storeCachedPdfPageText,
  type PdfCachedPageImageData,
} from "./pdfExtractedCache";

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

export interface PdfPageImage {
  /** Stable identifier within the page */
  id: string;
  pageNumber: number;
  /** Bounds in scale-1 viewport coordinates (same space as text items) */
  left: number;
  top: number;
  width: number;
  height: number;
  url: string;
  naturalWidth: number;
  naturalHeight: number;
  pageWidth: number;
  pageHeight: number;
}

export interface PdfPageImageRegion {
  left: number;
  top: number;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
}

interface PdfRawImageData {
  width?: number;
  height?: number;
  kind?: number;
  data?: Uint8Array | Uint8ClampedArray;
  bitmap?: ImageBitmap | null;
  inverseDecode?: boolean;
}

const IMAGE_KIND = {
  GRAYSCALE_1BPP: 1,
  RGB_24BPP: 2,
  RGBA_32BPP: 3,
} as const;

const transformPoint = (
  matrix: number[],
  x: number,
  y: number,
): [number, number] => [
  matrix[0] * x + matrix[2] * y + matrix[4],
  matrix[1] * x + matrix[3] * y + matrix[5],
];

const getUnitSquareBounds = (
  matrix: number[],
): { left: number; top: number; right: number; bottom: number } => {
  const points = [
    transformPoint(matrix, 0, 0),
    transformPoint(matrix, 1, 0),
    transformPoint(matrix, 0, 1),
    transformPoint(matrix, 1, 1),
  ];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
};

const isFullPagePdfImage = (
  width: number,
  height: number,
  pageWidth: number,
  pageHeight: number,
): boolean => width >= pageWidth * 0.9 && height >= pageHeight * 0.9;

const inlinePdfImageFromArgs = (args: unknown[]): PdfRawImageData | null => {
  const first = args?.[0];
  if (!first || typeof first !== "object") return null;
  const candidate = first as PdfRawImageData & { data?: unknown };
  if (
    typeof candidate.width === "number" &&
    typeof candidate.height === "number" &&
    (candidate.bitmap || candidate.data)
  ) {
    return candidate;
  }
  return null;
};

const resolvePdfPageObject = (
  page: PDFPageProxy,
  objId: unknown,
): Promise<PdfRawImageData | null> =>
  new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: PdfRawImageData | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(null), 1000);
    try {
      const store =
        typeof objId === "string" && objId.startsWith("g_")
          ? page.commonObjs
          : page.objs;
      if (store.has(objId as never)) {
        finish(store.get(objId as never) as PdfRawImageData);
        return;
      }
      store.get(
        objId as never,
        (data: unknown) => finish((data as PdfRawImageData) ?? null),
        () => finish(null),
      );
    } catch {
      finish(null);
    }
  });

const convertRawImageToCanvas = (
  raw: PdfRawImageData,
): HTMLCanvasElement | null => {
  const width = Math.max(0, Math.floor(raw.width ?? 0));
  const height = Math.max(0, Math.floor(raw.height ?? 0));
  if (width <= 0 || height <= 0) return null;
  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;
  try {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    ctx = canvas.getContext("2d");
  } catch {
    return null;
  }
  if (!ctx) return null;
  if (raw.bitmap) {
    try {
      ctx.drawImage(raw.bitmap, 0, 0, width, height);
      return canvas;
    } catch {
      // The bitmap may already be closed by pdf.js after a page render; try
      // the raw pixel data below when it is still available.
    }
  }
  const src = raw.data;
  if (!src) return null;
  try {
    const imageData = ctx.createImageData(width, height);
    const dest = imageData.data;
    const kind = raw.kind ?? IMAGE_KIND.RGBA_32BPP;
    if (kind === IMAGE_KIND.RGBA_32BPP) {
      const count = Math.min(dest.length, src.length);
      dest.set(src.subarray(0, count));
    } else if (kind === IMAGE_KIND.RGB_24BPP) {
      let di = 0;
      for (let i = 0; i + 2 < src.length && di + 3 < dest.length; i += 3) {
        dest[di++] = src[i];
        dest[di++] = src[i + 1];
        dest[di++] = src[i + 2];
        dest[di++] = 255;
      }
    } else if (kind === IMAGE_KIND.GRAYSCALE_1BPP) {
      const inverse = Boolean(raw.inverseDecode);
      const widthBytes = Math.ceil(width / 8);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const byte = src[y * widthBytes + (x >> 3)] ?? 255;
          const bit = (byte >> (7 - (x & 7))) & 1;
          const value = inverse ? (bit ? 0 : 255) : bit ? 255 : 0;
          const di = (y * width + x) * 4;
          dest[di] = value;
          dest[di + 1] = value;
          dest[di + 2] = value;
          dest[di + 3] = 255;
        }
      }
    } else {
      return null;
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  } catch {
    return null;
  }
};

const clampPage = (pageNumber: number, numPages: number): number =>
  Math.min(Math.max(1, Math.floor(pageNumber)), Math.max(1, numPages));

export class PdfSession {
  readonly doc: PDFDocumentProxy;
  readonly numPages: number;
  private readonly destroyDoc: () => Promise<void>;
  private readonly cacheKey: string | null;
  private readonly pagePromises = new Map<number, Promise<PDFPageProxy>>();
  private readonly pageSizePromises = new Map<number, Promise<PdfPageSize>>();
  private readonly pageSizeCache = new Map<number, PdfPageSize>();
  private readonly pageTextPromises = new Map<number, Promise<PdfPageTextModel>>();
  private readonly pageTextCache = new Map<number, PdfPageTextModel>();
  private readonly pageTextContentPromises = new Map<number, Promise<unknown>>();
  private readonly pageTextContentCache = new Map<number, unknown>();
  private readonly linkCache = new Map<number, Promise<PdfLinkArea[]>>();
  private readonly pageImagePromises = new Map<number, Promise<PdfPageImage[]>>();
  private readonly pageImageCache = new Map<number, PdfPageImage[]>();
  private readonly pageImageRegionPromises = new Map<
    number,
    Promise<PdfPageImageRegion[]>
  >();
  private readonly pageImageRegionCache = new Map<
    number,
    PdfPageImageRegion[]
  >();
  private readonly imageObjectUrls = new Set<string>();
  private outlinePromise: Promise<PdfOutlineEntry[]> | null = null;
  private titlePromise: Promise<string> | null = null;
  private destroyed = false;

  private constructor(
    doc: PDFDocumentProxy,
    destroyDoc: () => Promise<void>,
    cacheKey?: string,
  ) {
    this.doc = doc;
    this.numPages = doc.numPages;
    this.destroyDoc = destroyDoc;
    this.cacheKey = cacheKey?.trim() ? cacheKey : null;
  }

  static async load(
    data: ArrayBuffer,
    password?: string,
    cacheKey?: string,
  ): Promise<PdfSession> {
    const loaded = await loadPdfDocument(data, password);
    return new PdfSession(loaded.doc, loaded.destroy, cacheKey);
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
    const cached = this.getCachedPageText(num);
    if (cached) return cached;
    let promise = this.pageTextPromises.get(num);
    if (!promise) {
      promise = (async () => {
        if (this.cacheKey) {
          const persisted = await loadCachedPdfPageText(this.cacheKey, num);
          if (persisted) {
            this.pageTextCache.set(num, persisted);
            return persisted;
          }
        }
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
        if (this.cacheKey) {
          storeCachedPdfPageText(this.cacheKey, num, model);
        }
        return model;
      })();
      this.pageTextPromises.set(num, promise);
    }
    return promise;
  }

  getCachedPageText(pageNumber: number): PdfPageTextModel | null {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.pageTextCache.get(num);
    if (cached) return cached;
    if (!this.cacheKey) return null;
    const memory = peekCachedPdfPageText(this.cacheKey, num);
    if (memory) {
      this.pageTextCache.set(num, memory);
      return memory;
    }
    return null;
  }

  getCachedPageSize(pageNumber: number): PdfPageSize | null {
    return this.pageSizeCache.get(pageNumber) ?? null;
  }

  getCachedPageImages(pageNumber: number): PdfPageImage[] | null {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.pageImageCache.get(num);
    if (cached) return cached;
    if (!this.cacheKey) return null;
    const memory = peekCachedPdfPageImages(this.cacheKey, num);
    if (memory) return this.materializePageImages(num, memory);
    return null;
  }

  private materializePageImages(
    num: number,
    cached: PdfCachedPageImageData[],
  ): PdfPageImage[] {
    if (this.destroyed) return [];
    const images: PdfPageImage[] = [];
    for (const { blob, ...rest } of cached) {
      let url: string;
      try {
        url = URL.createObjectURL(blob);
      } catch {
        continue;
      }
      this.imageObjectUrls.add(url);
      images.push({ ...rest, url });
    }
    this.pageImageCache.set(num, images);
    return images;
  }

  async getPageImages(pageNumber: number): Promise<PdfPageImage[]> {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.getCachedPageImages(num);
    if (cached) return cached;
    let promise = this.pageImagePromises.get(num);
    if (!promise) {
      promise = (async () => {
        if (this.cacheKey) {
          const persisted = await loadCachedPdfPageImages(this.cacheKey, num);
          if (persisted) {
            return this.materializePageImages(num, persisted);
          }
        }
        const extracted = await this.extractPageImages(num);
        if (this.cacheKey) {
          storeCachedPdfPageImages(this.cacheKey, num, extracted);
        }
        this.setPageImageRegionsFromImages(num, extracted);
        return this.materializePageImages(num, extracted);
      })().catch(() => {
        this.pageImageCache.set(num, []);
        return [];
      });
      this.pageImagePromises.set(num, promise);
    }
    return promise;
  }

  getCachedPageImageRegions(pageNumber: number): PdfPageImageRegion[] | null {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.pageImageRegionCache.get(num);
    if (cached) return cached;
    const images = this.getCachedPageImages(num);
    if (images) {
      return this.setPageImageRegionsFromImages(num, images);
    }
    return null;
  }

  private async pageHasExtractableText(num: number): Promise<boolean> {
    try {
      const model = await this.getPageText(num);
      return model.flatText.trim().length > 0;
    } catch {
      return false;
    }
  }

  private setPageImageRegionsFromImages(
    num: number,
    images: Array<
      Pick<PdfPageImageRegion, "left" | "top" | "width" | "height" | "pageWidth" | "pageHeight">
    >,
  ): PdfPageImageRegion[] {
    const regions = images.map((image) => ({
      left: image.left,
      top: image.top,
      width: image.width,
      height: image.height,
      pageWidth: image.pageWidth,
      pageHeight: image.pageHeight,
    }));
    this.pageImageRegionCache.set(num, regions);
    return regions;
  }

  async getPageImageRegions(pageNumber: number): Promise<PdfPageImageRegion[]> {
    const num = this.clampPageNumber(pageNumber);
    const cached = this.getCachedPageImageRegions(num);
    if (cached) return cached;
    let promise = this.pageImageRegionPromises.get(num);
    if (!promise) {
      promise = (async () => {
        if (this.cacheKey) {
          const persisted = await loadCachedPdfPageImages(this.cacheKey, num);
          if (persisted) {
            return this.setPageImageRegionsFromImages(num, persisted);
          }
        }
        const regions = await this.extractPageImageRegions(num);
        this.pageImageRegionCache.set(num, regions);
        return regions;
      })().catch(() => {
        this.pageImageRegionCache.set(num, []);
        return [];
      });
      this.pageImageRegionPromises.set(num, promise);
    }
    return promise;
  }

  private async extractPageImages(
    num: number,
  ): Promise<PdfCachedPageImageData[]> {
    const page = await this.getPage(num);
    const viewport = page.getViewport({ scale: 1 });
    const pageWidth = Math.max(1, viewport.width);
    const pageHeight = Math.max(1, viewport.height);
    const opList = await page.getOperatorList();
    const ops = pdfjsLib.OPS;
    const fnArray = opList.fnArray as number[];
    const argsArray = opList.argsArray as unknown[][];
    const baseMatrix = viewport.transform.slice();
    let matrix = baseMatrix.slice();
    const stack: number[][] = [];
    const blobBySource = new Map<string, Promise<Blob | null>>();
    const candidates: Array<{
      matrix: number[];
      raw: PdfRawImageData;
      sourceKey: string;
    }> = [];

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i] ?? [];
      if (fn === ops.save) {
        stack.push(matrix.slice());
      } else if (fn === ops.restore) {
        matrix = stack.pop() ?? baseMatrix.slice();
      } else if (fn === ops.transform && args.length >= 6) {
        matrix = pdfjsLib.Util.transform(matrix, args as number[]);
      } else if (fn === ops.paintFormXObjectBegin) {
        stack.push(matrix.slice());
        const formMatrix = args[0];
        if (Array.isArray(formMatrix) && formMatrix.length >= 6) {
          matrix = pdfjsLib.Util.transform(matrix, formMatrix as number[]);
        }
      } else if (fn === ops.paintFormXObjectEnd) {
        matrix = stack.pop() ?? baseMatrix.slice();
      } else if (fn === ops.paintImageXObject) {
        const objId = args[0];
        const raw = await resolvePdfPageObject(page, objId);
        if (raw) {
          candidates.push({
            matrix: matrix.slice(),
            raw,
            sourceKey: `obj:${String(objId)}`,
          });
        }
      } else if (fn === ops.paintInlineImageXObject) {
        const raw = inlinePdfImageFromArgs(args);
        if (raw) {
          candidates.push({
            matrix: matrix.slice(),
            raw,
            sourceKey: `inline:${i}`,
          });
        }
      } else if (fn === ops.paintImageXObjectRepeat) {
        const objId = args[0];
        const scaleX = Number(args[1] ?? 1);
        const scaleY = Number(args[2] ?? 1);
        const positions = Array.isArray(args[3])
          ? (args[3] as number[])
          : [];
        const raw = await resolvePdfPageObject(page, objId);
        if (raw) {
          for (let p = 0; p + 1 < positions.length; p += 2) {
            candidates.push({
              matrix: pdfjsLib.Util.transform(matrix, [
                scaleX,
                0,
                0,
                scaleY,
                positions[p],
                positions[p + 1],
              ]),
              raw,
              sourceKey: `obj:${String(objId)}`,
            });
          }
        }
      } else if (fn === ops.paintInlineImageXObjectGroup) {
        const raw = inlinePdfImageFromArgs(args);
        const map = Array.isArray(args[1]) ? args[1] : [];
        if (raw) {
          for (const entry of map) {
            const transform = (entry as { transform?: number[] })?.transform;
            if (!Array.isArray(transform) || transform.length < 6) continue;
            candidates.push({
              matrix: pdfjsLib.Util.transform(
                matrix,
                transform as number[],
              ),
              raw,
              sourceKey: `inline-group:${i}`,
            });
          }
        }
      }
    }

    const getImageBlob = (sourceKey: string, raw: PdfRawImageData) => {
      let existing = blobBySource.get(sourceKey);
      if (existing) return existing;
      existing = (async () => {
        try {
          const canvas = convertRawImageToCanvas(raw);
          if (!canvas) return null;
          return await new Promise<Blob | null>((resolve) => {
            try {
              canvas.toBlob((value) => resolve(value), "image/png");
            } catch {
              resolve(null);
            }
          });
        } catch {
          return null;
        }
      })();
      blobBySource.set(sourceKey, existing);
      return existing;
    };

    const images: PdfCachedPageImageData[] = [];
    let imageIndex = 0;
    let pageHasText: boolean | null = null;
    const hasExtractableText = async (): Promise<boolean> => {
      if (pageHasText === null) {
        pageHasText = await this.pageHasExtractableText(num);
      }
      return pageHasText;
    };
    for (const candidate of candidates) {
      const bounds = getUnitSquareBounds(candidate.matrix);
      const width = bounds.right - bounds.left;
      const height = bounds.bottom - bounds.top;
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width < 10 ||
        height < 10
      ) {
        continue;
      }
      const naturalWidth = Math.max(1, Math.floor(candidate.raw.width ?? 0));
      const naturalHeight = Math.max(1, Math.floor(candidate.raw.height ?? 0));
      if (naturalWidth < 8 || naturalHeight < 8) continue;
      // Ignore full-page background layers: on text pages they are redundant
      // page backdrops/scans, while image-only pages keep real full-page
      // covers/scans (still skipping low-resolution background fills).
      if (isFullPagePdfImage(width, height, pageWidth, pageHeight)) {
        if (naturalWidth < 64 || naturalHeight < 64) continue;
        if (await hasExtractableText()) continue;
      }
      const blob = await getImageBlob(candidate.sourceKey, candidate.raw);
      if (!blob || this.destroyed) continue;
      const image: PdfCachedPageImageData = {
        id: `${num}:${imageIndex++}`,
        pageNumber: num,
        left: bounds.left,
        top: bounds.top,
        width,
        height,
        blob,
        naturalWidth,
        naturalHeight,
        pageWidth,
        pageHeight,
      };
      // Avoid exact duplicate placements (e.g. soft masks over the same image).
      if (
        images.some(
          (existing) =>
            existing.blob === image.blob &&
            Math.abs(existing.left - image.left) < 1 &&
            Math.abs(existing.top - image.top) < 1 &&
            Math.abs(existing.width - image.width) < 1 &&
            Math.abs(existing.height - image.height) < 1,
        )
      ) {
        continue;
      }
      images.push(image);
      if (images.length >= 60) break;
    }
    images.sort((a, b) => a.top - b.top || a.left - b.left);
    return images;
  }

  private async extractPageImageRegions(
    num: number,
  ): Promise<PdfPageImageRegion[]> {
    const page = await this.getPage(num);
    const viewport = page.getViewport({ scale: 1 });
    const pageWidth = Math.max(1, viewport.width);
    const pageHeight = Math.max(1, viewport.height);
    const opList = await page.getOperatorList();
    const ops = pdfjsLib.OPS;
    const fnArray = opList.fnArray as number[];
    const argsArray = opList.argsArray as unknown[][];
    const baseMatrix = viewport.transform.slice();
    let matrix = baseMatrix.slice();
    const stack: number[][] = [];
    const candidates: Array<{ matrix: number[]; raw: PdfRawImageData }> = [];

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i] ?? [];
      if (fn === ops.save) {
        stack.push(matrix.slice());
      } else if (fn === ops.restore) {
        matrix = stack.pop() ?? baseMatrix.slice();
      } else if (fn === ops.transform && args.length >= 6) {
        matrix = pdfjsLib.Util.transform(matrix, args as number[]);
      } else if (fn === ops.paintFormXObjectBegin) {
        stack.push(matrix.slice());
        const formMatrix = args[0];
        if (Array.isArray(formMatrix) && formMatrix.length >= 6) {
          matrix = pdfjsLib.Util.transform(matrix, formMatrix as number[]);
        }
      } else if (fn === ops.paintFormXObjectEnd) {
        matrix = stack.pop() ?? baseMatrix.slice();
      } else if (fn === ops.paintImageXObject) {
        const raw = await resolvePdfPageObject(page, args[0]);
        if (raw) candidates.push({ matrix: matrix.slice(), raw });
      } else if (fn === ops.paintInlineImageXObject) {
        const raw = inlinePdfImageFromArgs(args);
        if (raw) candidates.push({ matrix: matrix.slice(), raw });
      } else if (fn === ops.paintImageXObjectRepeat) {
        const raw = await resolvePdfPageObject(page, args[0]);
        if (!raw) continue;
        const scaleX = Number(args[1] ?? 1);
        const scaleY = Number(args[2] ?? 1);
        const positions = Array.isArray(args[3])
          ? (args[3] as number[])
          : [];
        for (let p = 0; p + 1 < positions.length; p += 2) {
          candidates.push({
            matrix: pdfjsLib.Util.transform(matrix, [
              scaleX,
              0,
              0,
              scaleY,
              positions[p],
              positions[p + 1],
            ]),
            raw,
          });
        }
      } else if (fn === ops.paintInlineImageXObjectGroup) {
        const raw = inlinePdfImageFromArgs(args);
        if (!raw) continue;
        const map = Array.isArray(args[1]) ? args[1] : [];
        for (const entry of map) {
          const transform = (entry as { transform?: number[] })?.transform;
          if (!Array.isArray(transform) || transform.length < 6) continue;
          candidates.push({
            matrix: pdfjsLib.Util.transform(matrix, transform as number[]),
            raw,
          });
        }
      }
    }

    const regions: PdfPageImageRegion[] = [];
    let pageHasText: boolean | null = null;
    const hasExtractableText = async (): Promise<boolean> => {
      if (pageHasText === null) {
        pageHasText = await this.pageHasExtractableText(num);
      }
      return pageHasText;
    };
    for (const candidate of candidates) {
      const bounds = getUnitSquareBounds(candidate.matrix);
      const width = bounds.right - bounds.left;
      const height = bounds.bottom - bounds.top;
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width < 10 ||
        height < 10
      ) {
        continue;
      }
      const naturalWidth = Math.max(
        1,
        Math.floor(candidate.raw.width ?? 0),
      );
      const naturalHeight = Math.max(
        1,
        Math.floor(candidate.raw.height ?? 0),
      );
      if (naturalWidth < 8 || naturalHeight < 8) continue;
      if (isFullPagePdfImage(width, height, pageWidth, pageHeight)) {
        if (naturalWidth < 64 || naturalHeight < 64) continue;
        if (await hasExtractableText()) continue;
      }
      const region: PdfPageImageRegion = {
        left: bounds.left,
        top: bounds.top,
        width,
        height,
        pageWidth,
        pageHeight,
      };
      if (
        regions.some(
          (existing) =>
            Math.abs(existing.left - region.left) < 1 &&
            Math.abs(existing.top - region.top) < 1 &&
            Math.abs(existing.width - region.width) < 1 &&
            Math.abs(existing.height - region.height) < 1,
        )
      ) {
        continue;
      }
      regions.push(region);
      if (regions.length >= 60) break;
    }
    regions.sort((a, b) => a.top - b.top || a.left - b.left);
    return regions;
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
    this.pageImagePromises.clear();
    this.pageImageCache.clear();
    this.pageImageRegionPromises.clear();
    this.pageImageRegionCache.clear();
    for (const url of this.imageObjectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke failures
      }
    }
    this.imageObjectUrls.clear();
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
