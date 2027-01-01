export type BookFormat = "epub" | "pdf";

export interface BookFormatCarrier {
  name?: string | null;
  format?: string | null;
}

export const isBookFormat = (value: unknown): value is BookFormat =>
  value === "epub" || value === "pdf";

export const inferBookFormatFromName = (
  name: string | null | undefined,
): BookFormat => (/\.pdf$/i.test(name ?? "") ? "pdf" : "epub");

export const getBookFormat = (
  book: BookFormatCarrier | string | null | undefined,
): BookFormat => {
  if (typeof book === "string") return inferBookFormatFromName(book);
  if (!book) return "epub";
  if (isBookFormat(book.format)) return book.format;
  return inferBookFormatFromName(book.name);
};

export const stripBookExtension = (name: string): string =>
  name.replace(/\.(?:epub|pdf)$/i, "");

export const getBookFileExtension = (format: BookFormat): string =>
  format === "pdf" ? "pdf" : "epub";

export const getBookMimeType = (format: BookFormat): string =>
  format === "pdf" ? "application/pdf" : "application/epub+zip";

export const isSupportedBookFilename = (name: string): boolean =>
  /\.(?:epub|pdf)$/i.test(name);

export const sniffBookFormat = (
  data: ArrayBuffer | Uint8Array | null | undefined,
): BookFormat | null => {
  if (!data) return null;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "pdf";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  ) {
    return "epub";
  }
  return null;
};
