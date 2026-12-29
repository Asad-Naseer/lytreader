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
