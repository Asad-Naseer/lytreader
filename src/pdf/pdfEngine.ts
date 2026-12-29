import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

let workerConfigured = false;

const configurePdfWorker = () => {
  if (workerConfigured) return;
  workerConfigured = true;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      workerUrl,
      document.baseURI,
    ).href;
  } catch {
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
  }
};

const getPdfAssetBase = (): string => {
  const base = typeof document !== "undefined" ? document.baseURI : undefined;
  return new URL("pdfjs/", base).href;
};

export const getPdfAssetUrl = (relativePath: string): string =>
  `${getPdfAssetBase()}${relativePath.replace(/^\/+/, "")}`;

export interface LoadedPdfDocument {
  doc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

export const isPdfPasswordError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return (
    err instanceof pdfjsLib.PasswordException ||
    name === "PasswordException" ||
    (err as { code?: number }).code === pdfjsLib.PasswordResponses.NEED_PASSWORD ||
    (err as { code?: number }).code ===
      pdfjsLib.PasswordResponses.INCORRECT_PASSWORD
  );
};

export const isPdfIncorrectPasswordError = (err: unknown): boolean =>
  Boolean(
    err &&
      typeof err === "object" &&
      ((err as { code?: number }).code ===
        pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ||
        (err as { name?: string }).name === "PasswordException" &&
          /incorrect/i.test((err as Error).message ?? "")),
  );

export const isPdfRenderCancelled = (err: unknown): boolean =>
  Boolean(err) &&
  (err instanceof pdfjsLib.RenderingCancelledException ||
    (err as { name?: string }).name === "RenderingCancelledException");

export const loadPdfDocument = async (
  data: ArrayBuffer,
  password?: string,
): Promise<LoadedPdfDocument> => {
  configurePdfWorker();
  // pdf.js transfers the input buffer to its worker; always pass a fresh copy
  // so the stored book ArrayBuffer in memory/IndexedDB stays intact.
  const bytes = new Uint8Array(data.slice(0));
  const task = pdfjsLib.getDocument({
    data: bytes,
    ...(password !== undefined ? { password } : {}),
    cMapUrl: getPdfAssetUrl("cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: getPdfAssetUrl("standard_fonts/"),
    wasmUrl: getPdfAssetUrl("wasm/"),
    iccUrl: getPdfAssetUrl("iccs/"),
  });
  try {
    const doc = await task.promise;
    return {
      doc,
      destroy: async () => {
        try {
          await task.destroy();
        } catch {
          // Ignore cleanup failures on already-destroyed documents
        }
      },
    };
  } catch (err) {
    try {
      await task.destroy();
    } catch {
      // Ignore cleanup failures
    }
    throw err;
  }
};

export { pdfjsLib };
export type { PDFDocumentProxy, PDFPageProxy };
