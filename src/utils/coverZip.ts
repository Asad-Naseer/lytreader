export interface ZipEntryLike {
  dir?: boolean;
  async(type: "string"): Promise<string>;
  async(type: "uint8array"): Promise<Uint8Array>;
}

export interface ZipLike {
  files: Record<string, ZipEntryLike>;
}

export interface ManifestItem {
  id: string;
  href: string;
  resolvedHref: string;
  mediaType: string;
  properties: string[];
}

export interface ResolvedZipMatch {
  key: string;
  entry: ZipEntryLike;
  decodedLower: string;
}

export interface ExtractedCoverResult {
  coverUrl: string;
  imageKey: string;
}

export const IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".avif",
  ".svg",
];

export const HTML_EXTENSIONS = [".xhtml", ".html", ".htm", ".xml"];

export const EXACT_COVER_NAMES = new Set([
  "cover",
  "cover-image",
  "coverimage",
  "cover_image",
  "cover_img",
  "frontcover",
  "front-cover",
  "book-cover",
  "bookcover",
  "cover1",
  "cover0",
]);

export const SKIP_ICON_TERMS = [
  "logo",
  "icon",
  "badge",
  "publisher",
  "divider",
  "ornament",
  "separator",
  "colophon",
  "signature",
  "glyph",
];

export const BACK_COVER_TERMS = [
  "backcover",
  "back-cover",
  "back_cover",
  "coverback",
  "cover-back",
  "cover_back",
];

export const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

export const isValidImageDataUrl = (
  cover: string | undefined | null,
): boolean =>
  typeof cover === "string" &&
  cover.startsWith("data:image/") &&
  cover.includes(",");

export const toArrayBuffer = (input: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
  if (input instanceof ArrayBuffer) return input;
  const copy = new Uint8Array(input.byteLength);
  copy.set(
    new Uint8Array(input.buffer, input.byteOffset, input.byteLength),
  );
  return copy.buffer;
};

export const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const stripFragmentAndQuery = (href: string): string =>
  href.split("#")[0].split("?")[0].trim();

export const isExternalNonDataUrl = (href: string): boolean =>
  /^[a-z][a-z0-9+.-]*:/i.test(href) && !/^data:/i.test(href);

export const normalizePosixPath = (path: string): string => {
  const parts = path.replace(/\\/g, "/").split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
};

export const getDirname = (filePath: string): string => {
  const normalized = normalizePosixPath(filePath);
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx + 1) : "";
};

export const getBasenameLower = (filePath: string): string => {
  const clean = normalizePosixPath(
    safeDecodeURIComponent(stripFragmentAndQuery(filePath)),
  );
  const idx = clean.lastIndexOf("/");
  return (idx >= 0 ? clean.slice(idx + 1) : clean).toLowerCase();
};

export const getBasenameWithoutExtLower = (filePath: string): string => {
  const base = getBasenameLower(filePath);
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 ? base.slice(0, dotIdx) : base;
};

export const hasAnyExtension = (filePath: string, exts: string[]): boolean => {
  const clean = safeDecodeURIComponent(
    stripFragmentAndQuery(filePath),
  ).toLowerCase();
  return exts.some((ext) => clean.endsWith(ext));
};

export const isImageManifestItem = (item: ManifestItem): boolean => {
  const mime = item.mediaType.toLowerCase();
  if (mime.startsWith("image/")) return true;
  return hasAnyExtension(item.href, IMAGE_EXTENSIONS);
};

export const isHtmlCandidatePath = (filePath: string, mediaType?: string): boolean => {
  const mime = (mediaType ?? "").toLowerCase();
  if (mime.includes("html") || mime === "application/xhtml+xml") return true;
  return hasAnyExtension(filePath, HTML_EXTENSIONS);
};

export const getElementsByLocalName = (
  root: Document | Element,
  targetLocalName: string,
): Element[] => {
  const target = targetLocalName.toLowerCase();
  const all = root.getElementsByTagName("*");
  const matches: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const local = (
      el.localName || el.tagName.replace(/^.*:/, "")
    ).toLowerCase();
    if (local === target) {
      matches.push(el);
    }
  }
  return matches;
};

export const parseXmlSafe = (text: string): Document | null => {
  const cleaned = text.replace(/^\uFEFF/, "").trimStart();
  const parser = new DOMParser();
  let doc = parser.parseFromString(cleaned, "application/xml");
  if (doc.getElementsByTagName("parsererror").length === 0) {
    return doc;
  }
  const sanitized = cleaned.replace(
    /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g,
    "&amp;",
  );
  doc = parser.parseFromString(sanitized, "application/xml");
  if (doc.getElementsByTagName("parsererror").length === 0) {
    return doc;
  }
  return parser.parseFromString(cleaned, "text/html");
};

export const parseHtmlSafe = (text: string): Document => {
  const cleaned = text.replace(/^\uFEFF/, "").trimStart();
  const parser = new DOMParser();
  const xhtmlDoc = parser.parseFromString(cleaned, "application/xhtml+xml");
  if (xhtmlDoc.getElementsByTagName("parsererror").length === 0) {
    return xhtmlDoc;
  }
  return parser.parseFromString(cleaned, "text/html");
};

export class ZipLookup {
  private exactMap = new Map<string, ResolvedZipMatch>();
  private decodedMap = new Map<string, ResolvedZipMatch>();
  private lowerMap = new Map<string, ResolvedZipMatch>();
  public readonly entries: ResolvedZipMatch[] = [];

  constructor(zip: ZipLike) {
    for (const [rawKey, entry] of Object.entries(zip.files)) {
      if (!entry || entry.dir) continue;
      const normKey = normalizePosixPath(rawKey);
      const rawDecoded = safeDecodeURIComponent(normKey);
      const decodedLower = rawDecoded.toLowerCase();
      const match: ResolvedZipMatch = {
        key: normKey,
        entry,
        decodedLower,
      };
      this.entries.push(match);

      if (!this.exactMap.has(normKey)) {
        this.exactMap.set(normKey, match);
      }
      const decoded = normalizePosixPath(rawDecoded);
      if (!this.decodedMap.has(decoded)) {
        this.decodedMap.set(decoded, match);
      }
      const lower = decoded.toLowerCase();
      if (!this.lowerMap.has(lower)) {
        this.lowerMap.set(lower, match);
      }
    }
  }

  private lookupSingle(candidate: string): ResolvedZipMatch | null {
    const norm = normalizePosixPath(candidate);
    if (!norm) return null;

    const exact = this.exactMap.get(norm);
    if (exact) return exact;

    const decodedNorm = normalizePosixPath(safeDecodeURIComponent(norm));
    const decoded = this.decodedMap.get(decodedNorm);
    if (decoded) return decoded;

    return this.lowerMap.get(decodedNorm.toLowerCase()) ?? null;
  }

  public resolve(
    href: string,
    baseDir = "",
    opfDir = "",
  ): ResolvedZipMatch | null {
    const clean = stripFragmentAndQuery(href).replace(/\\/g, "/");
    if (!clean || isExternalNonDataUrl(clean)) return null;

    const candidates: string[] = [];
    if (clean.startsWith("/")) {
      const rootRel = clean.replace(/^\/+/, "");
      candidates.push(rootRel);
      if (opfDir) {
        candidates.push(`${opfDir}${rootRel}`);
      }
      if (baseDir && baseDir !== opfDir) {
        candidates.push(`${baseDir}${rootRel}`);
      }
    } else {
      if (baseDir) {
        candidates.push(`${baseDir}${clean}`);
      }
      if (opfDir && opfDir !== baseDir) {
        candidates.push(`${opfDir}${clean}`);
      }
      candidates.push(clean);
    }

    for (const candidate of candidates) {
      const hit = this.lookupSingle(candidate);
      if (hit) return hit;
    }

    return null;
  }

  public findBySuffix(href: string, preferredDir = ""): ResolvedZipMatch | null {
    const clean = normalizePosixPath(
      safeDecodeURIComponent(stripFragmentAndQuery(href)),
    ).toLowerCase();
    if (!clean) return null;

    const pref = preferredDir.toLowerCase();
    let firstMatch: ResolvedZipMatch | null = null;
    for (const item of this.entries) {
      const lowerKey = item.decodedLower;
      if (lowerKey === clean || lowerKey.endsWith(`/${clean}`)) {
        if (!firstMatch) {
          firstMatch = item;
        }
        if (pref && lowerKey.startsWith(pref)) {
          return item;
        }
      }
    }
    return firstMatch;
  }
}

export const detectImageMime = (
  bytes: Uint8Array,
  declaredMime?: string,
  filePath?: string,
): string | null => {
  if (bytes.length < 4) return null;

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }

  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(
      bytes[8],
      bytes[9],
      bytes[10],
      bytes[11],
    ).toLowerCase();
    if (brand === "avif" || brand === "avis") {
      return "image/avif";
    }
  }

  const head = UTF8_DECODER.decode(
    bytes.subarray(0, Math.min(bytes.length, 2048)),
  )
    .replace(/^\uFEFF/, "")
    .trimStart();
  const lowerHead = head.toLowerCase();

  const isHtmlDocument =
    lowerHead.includes("<!doctype html") ||
    lowerHead.includes("<html") ||
    lowerHead.includes("http://www.w3.org/1999/xhtml");

  if (!isHtmlDocument && /<svg[\s>]/i.test(head)) {
    return "image/svg+xml";
  }

  const looksLikeMarkup = lowerHead.startsWith("<");
  if (!looksLikeMarkup) {
    const normMime = declaredMime?.split(";")[0].trim().toLowerCase();
    if (
      normMime &&
      normMime.startsWith("image/") &&
      normMime !== "image/svg+xml"
    ) {
      return normMime;
    }

    if (filePath) {
      const cleanPath = safeDecodeURIComponent(
        stripFragmentAndQuery(filePath),
      ).toLowerCase();
      if (cleanPath.endsWith(".jpg") || cleanPath.endsWith(".jpeg")) {
        return "image/jpeg";
      }
      if (cleanPath.endsWith(".png")) return "image/png";
      if (cleanPath.endsWith(".gif")) return "image/gif";
      if (cleanPath.endsWith(".webp")) return "image/webp";
      if (cleanPath.endsWith(".bmp")) return "image/bmp";
      if (cleanPath.endsWith(".avif")) return "image/avif";
    }
  }

  return null;
};

export const bytesToDataUrl = async (
  bytes: Uint8Array,
  mime: string,
): Promise<string> => {
  let blob: Blob;
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    blob = new Blob([bytes.buffer], { type: mime });
  } else {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    blob = new Blob([copy.buffer], { type: mime });
  }
  return await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => resolve("");
    reader.readAsDataURL(blob);
  });
};

export const getAttrInsensitive = (el: Element, attrName: string): string => {
  const direct = el.getAttribute(attrName);
  if (direct !== null) return direct;
  const lower = attrName.toLowerCase();
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    if (attr.name.toLowerCase() === lower) {
      return attr.value;
    }
  }
  return "";
};

export const getSvgImageHref = (el: Element): string => {
  const xlink =
    el.getAttribute("xlink:href") ||
    el.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  if (xlink) return xlink;
  return el.getAttribute("href") || "";
};

export const extractExternalHrefFromSvg = (svgText: string): string | null => {
  const doc = parseXmlSafe(svgText);
  if (!doc) return null;
  const images = getElementsByLocalName(doc, "image");
  for (const imgEl of images) {
    const href = getSvgImageHref(imgEl).trim();
    if (href && !href.startsWith("data:") && !isExternalNonDataUrl(href)) {
      return href;
    }
  }
  return null;
};

export const resolveImageBytesToResult = async (
  lookup: ZipLookup,
  match: ResolvedZipMatch,
  opfDir: string,
  manifestByKey: Map<string, ManifestItem>,
  visited: Set<string>,
  preloadedBytes?: Uint8Array,
  preloadedMime?: string,
): Promise<ExtractedCoverResult | null> => {
  const bytes = preloadedBytes ?? (await match.entry.async("uint8array"));
  const declaredMime = manifestByKey.get(match.key)?.mediaType;
  const mime =
    preloadedMime ?? detectImageMime(bytes, declaredMime, match.key);
  if (!mime) return null;

  if (mime === "image/svg+xml") {
    const svgText = UTF8_DECODER.decode(bytes);
    const linkedHref = extractExternalHrefFromSvg(svgText);
    if (linkedHref) {
      const nestedMatch =
        lookup.resolve(linkedHref, getDirname(match.key), opfDir) ||
        lookup.findBySuffix(linkedHref, opfDir);
      if (nestedMatch && !visited.has(nestedMatch.key)) {
        visited.add(nestedMatch.key);
        const nestedResult = await resolveImageBytesToResult(
          lookup,
          nestedMatch,
          opfDir,
          manifestByKey,
          visited,
        );
        if (nestedResult) return nestedResult;
      }
    }
  }

  const coverUrl = await bytesToDataUrl(bytes, mime);
  return coverUrl ? { coverUrl, imageKey: match.key } : null;
};

