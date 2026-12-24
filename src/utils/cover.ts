interface ZipEntryLike {
  dir?: boolean;
  async(type: "string"): Promise<string>;
  async(type: "uint8array"): Promise<Uint8Array>;
}

interface ZipLike {
  files: Record<string, ZipEntryLike>;
}

interface EpubBookInternal {
  opened: Promise<unknown>;
  loaded: {
    metadata: Promise<{ title?: string }>;
  };
  archive?: {
    zip?: ZipLike;
  };
  coverUrl(): Promise<string | null>;
  destroy(): void;
}

interface ManifestItem {
  id: string;
  href: string;
  resolvedHref: string;
  mediaType: string;
  properties: string[];
}

interface ResolvedZipMatch {
  key: string;
  entry: ZipEntryLike;
  decodedLower: string;
}

interface ExtractedCoverResult {
  coverUrl: string;
  imageKey: string;
}

interface SpineEntry {
  index: number;
  item: ManifestItem;
  match: ResolvedZipMatch | null;
}

const IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".avif",
  ".svg",
];

const HTML_EXTENSIONS = [".xhtml", ".html", ".htm", ".xml"];

const EXACT_COVER_NAMES = new Set([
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

const SKIP_ICON_TERMS = [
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

const BACK_COVER_TERMS = [
  "backcover",
  "back-cover",
  "back_cover",
  "coverback",
  "cover-back",
  "cover_back",
];

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

export const isValidImageDataUrl = (
  cover: string | undefined | null,
): boolean =>
  typeof cover === "string" &&
  cover.startsWith("data:image/") &&
  cover.includes(",");

const toArrayBuffer = (input: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
  if (input instanceof ArrayBuffer) return input;
  const copy = new Uint8Array(input.byteLength);
  copy.set(
    new Uint8Array(input.buffer, input.byteOffset, input.byteLength),
  );
  return copy.buffer;
};

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripFragmentAndQuery = (href: string): string =>
  href.split("#")[0].split("?")[0].trim();

const isExternalNonDataUrl = (href: string): boolean =>
  /^[a-z][a-z0-9+.-]*:/i.test(href) && !/^data:/i.test(href);

const normalizePosixPath = (path: string): string => {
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

const getDirname = (filePath: string): string => {
  const normalized = normalizePosixPath(filePath);
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx + 1) : "";
};

const getBasenameLower = (filePath: string): string => {
  const clean = normalizePosixPath(
    safeDecodeURIComponent(stripFragmentAndQuery(filePath)),
  );
  const idx = clean.lastIndexOf("/");
  return (idx >= 0 ? clean.slice(idx + 1) : clean).toLowerCase();
};

const getBasenameWithoutExtLower = (filePath: string): string => {
  const base = getBasenameLower(filePath);
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 ? base.slice(0, dotIdx) : base;
};

const hasAnyExtension = (filePath: string, exts: string[]): boolean => {
  const clean = safeDecodeURIComponent(
    stripFragmentAndQuery(filePath),
  ).toLowerCase();
  return exts.some((ext) => clean.endsWith(ext));
};

const isImageManifestItem = (item: ManifestItem): boolean => {
  const mime = item.mediaType.toLowerCase();
  if (mime.startsWith("image/")) return true;
  return hasAnyExtension(item.href, IMAGE_EXTENSIONS);
};

const isHtmlCandidatePath = (filePath: string, mediaType?: string): boolean => {
  const mime = (mediaType ?? "").toLowerCase();
  if (mime.includes("html") || mime === "application/xhtml+xml") return true;
  return hasAnyExtension(filePath, HTML_EXTENSIONS);
};

const getElementsByLocalName = (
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

const parseXmlSafe = (text: string): Document | null => {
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

const parseHtmlSafe = (text: string): Document => {
  const cleaned = text.replace(/^\uFEFF/, "").trimStart();
  const parser = new DOMParser();
  const xhtmlDoc = parser.parseFromString(cleaned, "application/xhtml+xml");
  if (xhtmlDoc.getElementsByTagName("parsererror").length === 0) {
    return xhtmlDoc;
  }
  return parser.parseFromString(cleaned, "text/html");
};

class ZipLookup {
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

const detectImageMime = (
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

const bytesToDataUrl = async (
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

const getAttrInsensitive = (el: Element, attrName: string): string => {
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

const getSvgImageHref = (el: Element): string => {
  const xlink =
    el.getAttribute("xlink:href") ||
    el.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  if (xlink) return xlink;
  return el.getAttribute("href") || "";
};

const extractExternalHrefFromSvg = (svgText: string): string | null => {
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

const resolveImageBytesToResult = async (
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

interface HtmlImageCandidate {
  href: string;
  hint: string;
  isSvgImage: boolean;
}

interface HtmlCoverScan {
  candidates: HtmlImageCandidate[];
  titleText: string;
  bodyEl: Element | null;
}

const scanHtmlCoverInfo = (doc: Document): HtmlCoverScan => {
  const imgCandidates: HtmlImageCandidate[] = [];
  const svgCandidates: HtmlImageCandidate[] = [];
  const inputCandidates: HtmlImageCandidate[] = [];
  const objectCandidates: HtmlImageCandidate[] = [];
  const styleCandidates: HtmlImageCandidate[] = [];
  let titleText = "";
  let hasTitle = false;
  let bodyEl: Element | null = null;

  const allEls = doc.getElementsByTagName("*");
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    const local = (
      el.localName || el.tagName.replace(/^.*:/, "")
    ).toLowerCase();

    if (local === "img") {
      const src =
        getAttrInsensitive(el, "src") || getAttrInsensitive(el, "data-src");
      if (src.trim()) {
        const hint = [
          src,
          getAttrInsensitive(el, "id"),
          getAttrInsensitive(el, "alt"),
          getAttrInsensitive(el, "class"),
        ]
          .join(" ")
          .toLowerCase();
        imgCandidates.push({ href: src.trim(), hint, isSvgImage: false });
      }
    } else if (local === "image") {
      const href = getSvgImageHref(el).trim();
      if (href) {
        const hint = [
          href,
          getAttrInsensitive(el, "id"),
          getAttrInsensitive(el, "class"),
        ]
          .join(" ")
          .toLowerCase();
        svgCandidates.push({ href, hint, isSvgImage: true });
      }
    } else if (local === "input") {
      if (getAttrInsensitive(el, "type").toLowerCase() === "image") {
        const src = getAttrInsensitive(el, "src").trim();
        if (src) {
          inputCandidates.push({
            href: src,
            hint: src.toLowerCase(),
            isSvgImage: false,
          });
        }
      }
    } else if (local === "object") {
      const data = getAttrInsensitive(el, "data").trim();
      if (data) {
        const type = getAttrInsensitive(el, "type").toLowerCase();
        if (
          type.startsWith("image/") ||
          hasAnyExtension(data, IMAGE_EXTENSIONS)
        ) {
          objectCandidates.push({
            href: data,
            hint: data.toLowerCase(),
            isSvgImage: false,
          });
        }
      }
    } else if (local === "title" && !hasTitle) {
      hasTitle = true;
      titleText = (el.textContent ?? "").toLowerCase();
    } else if (local === "body" && !bodyEl) {
      bodyEl = el;
    }

    const style = el.getAttribute("style");
    if (style && style.includes("url(")) {
      const bgMatch = style.match(
        /background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+)['"]?\s*\)/i,
      );
      if (bgMatch?.[1]) {
        const href = bgMatch[1].trim();
        styleCandidates.push({
          href,
          hint: href.toLowerCase(),
          isSvgImage: false,
        });
      }
    }
  }

  return {
    candidates: [
      ...imgCandidates,
      ...svgCandidates,
      ...inputCandidates,
      ...objectCandidates,
      ...styleCandidates,
    ],
    titleText,
    bodyEl,
  };
};

const collectHtmlImageCandidates = (doc: Document): HtmlImageCandidate[] =>
  scanHtmlCoverInfo(doc).candidates;

type WinningCandidate =
  | { kind: "dataUrl"; coverUrl: string }
  | {
      kind: "match";
      match: ResolvedZipMatch;
      bytes: Uint8Array;
      mime: string;
    };

const tryExtractFromHtmlMatch = async (
  lookup: ZipLookup,
  htmlMatch: ResolvedZipMatch,
  opfDir: string,
  manifestByKey: Map<string, ManifestItem>,
  visited: Set<string>,
  requireCoverLikePage: boolean,
  preloadedHtml?: string,
): Promise<ExtractedCoverResult | null> => {
  const htmlText = preloadedHtml ?? (await htmlMatch.entry.async("string"));
  const doc = parseHtmlSafe(htmlText);
  const { candidates, titleText, bodyEl } = scanHtmlCoverInfo(doc);
  if (candidates.length === 0) return null;

  const htmlDir = getDirname(htmlMatch.key);
  const baseName = getBasenameLower(htmlMatch.key);
  const bodyRoot = bodyEl ?? doc.documentElement;
  const bodyTextLen = (bodyRoot?.textContent ?? "").replace(/\s+/g, "").length;

  const pageLooksLikeCover =
    baseName.includes("cover") ||
    baseName.includes("titlepage") ||
    baseName.includes("title-page") ||
    baseName.includes("title_page") ||
    titleText.includes("cover");

  const seenLocal = new Set<string>();
  let bestWinner: WinningCandidate | null = null;
  let bestScore = -Infinity;

  for (const candidate of candidates) {
    if (candidate.href.startsWith("data:image/")) {
      if (isValidImageDataUrl(candidate.href)) {
        const hasCoverHint = candidate.hint.includes("cover");
        const score = (hasCoverHint ? 1_000_000 : 0) + candidate.href.length;
        if (
          (!requireCoverLikePage ||
            pageLooksLikeCover ||
            hasCoverHint ||
            candidate.isSvgImage ||
            bodyTextLen <= 400) &&
          score > bestScore
        ) {
          bestScore = score;
          bestWinner = { kind: "dataUrl", coverUrl: candidate.href };
        }
      }
      continue;
    }

    const imgMatch =
      lookup.resolve(candidate.href, htmlDir, opfDir) ||
      lookup.findBySuffix(candidate.href, htmlDir);
    if (!imgMatch || visited.has(imgMatch.key) || seenLocal.has(imgMatch.key)) {
      continue;
    }
    seenLocal.add(imgMatch.key);

    const bytes = await imgMatch.entry.async("uint8array");
    const declaredMime = manifestByKey.get(imgMatch.key)?.mediaType;
    const mime = detectImageMime(bytes, declaredMime, imgMatch.key);
    if (!mime) continue;

    const imgBase = getBasenameLower(imgMatch.key);
    const hasCoverHint =
      candidate.hint.includes("cover") || imgBase.includes("cover");
    const isBackCover = BACK_COVER_TERMS.some(
      (term) => candidate.hint.includes(term) || imgBase.includes(term),
    );
    const hasSkipIconHint = SKIP_ICON_TERMS.some(
      (term) => candidate.hint.includes(term) || imgBase.includes(term),
    );

    if (requireCoverLikePage) {
      const allowedPage =
        pageLooksLikeCover ||
        hasCoverHint ||
        (candidate.isSvgImage && !hasSkipIconHint && bodyTextLen <= 400) ||
        (bodyTextLen <= 400 &&
          !hasSkipIconHint &&
          (bytes.length >= 8000 || mime === "image/svg+xml")) ||
        (bodyTextLen <= 150 && !hasSkipIconHint && bytes.length >= 3000);
      if (!allowedPage || isBackCover) continue;
    }

    let score = Math.min(bytes.length, 500_000);
    if (hasCoverHint && !isBackCover) score += 1_000_000;
    if (candidate.isSvgImage) score += 50_000;
    if (isBackCover) score -= 2_000_000;
    if (hasSkipIconHint) score -= 500_000;

    if (score > bestScore) {
      bestScore = score;
      bestWinner = { kind: "match", match: imgMatch, bytes, mime };
    }
  }

  if (!bestWinner) return null;
  if (bestWinner.kind === "dataUrl") {
    return { coverUrl: bestWinner.coverUrl, imageKey: "" };
  }

  visited.add(bestWinner.match.key);
  return await resolveImageBytesToResult(
    lookup,
    bestWinner.match,
    opfDir,
    manifestByKey,
    visited,
    bestWinner.bytes,
    bestWinner.mime,
  );
};

const tryExtractFromMatch = async (
  lookup: ZipLookup,
  match: ResolvedZipMatch | null,
  opfDir: string,
  manifestByKey: Map<string, ManifestItem>,
  requireCoverLikePage = false,
  visited = new Set<string>(),
): Promise<ExtractedCoverResult | null> => {
  if (!match || visited.has(match.key)) return null;
  visited.add(match.key);

  const bytes = await match.entry.async("uint8array");
  const declaredMime = manifestByKey.get(match.key)?.mediaType;
  const imgMime = detectImageMime(bytes, declaredMime, match.key);
  if (imgMime) {
    if (imgMime === "image/svg+xml") {
      const svgText = UTF8_DECODER.decode(bytes);
      const linkedHref = extractExternalHrefFromSvg(svgText);
      if (linkedHref) {
        const nestedMatch =
          lookup.resolve(linkedHref, getDirname(match.key), opfDir) ||
          lookup.findBySuffix(linkedHref, opfDir);
        if (nestedMatch) {
          const nestedResult = await tryExtractFromMatch(
            lookup,
            nestedMatch,
            opfDir,
            manifestByKey,
            false,
            visited,
          );
          if (nestedResult) return nestedResult;
        }
      }
    }
    const coverUrl = await bytesToDataUrl(bytes, imgMime);
    return coverUrl ? { coverUrl, imageKey: match.key } : null;
  }

  const head = UTF8_DECODER.decode(
    bytes.subarray(0, Math.min(bytes.length, 2048)),
  ).toLowerCase();
  if (
    isHtmlCandidatePath(match.key, declaredMime) ||
    head.includes("<html") ||
    head.includes("<!doctype html") ||
    head.includes("<body")
  ) {
    return await tryExtractFromHtmlMatch(
      lookup,
      match,
      opfDir,
      manifestByKey,
      visited,
      requireCoverLikePage,
      UTF8_DECODER.decode(bytes),
    );
  }

  return null;
};

const getExplicitNameRank = (name: string): number => {
  const lower = name.toLowerCase();
  if (lower === "cover" || lower === "cover-image" || lower === "coverimage") {
    return 0;
  }
  if (lower === "cover0" || lower === "cover1") return 1;
  if (EXACT_COVER_NAMES.has(lower)) return 2;
  if (/(?:^|[-_])cover(?:[-_]?0*1)?$/.test(lower)) return 3;
  return 4;
};

const extractCoverFromZip = async (zip: ZipLike): Promise<string> => {
  const lookup = new ZipLookup(zip);
  if (lookup.entries.length === 0) return "";

  let opfPath = "";
  const containerMatch = lookup.resolve("META-INF/container.xml");
  if (containerMatch) {
    const containerXml = await containerMatch.entry.async("string");
    const containerDoc = parseXmlSafe(containerXml);
    if (containerDoc) {
      const rootfiles = getElementsByLocalName(containerDoc, "rootfile");
      for (const rf of rootfiles) {
        const fullPath = getAttrInsensitive(rf, "full-path").trim();
        const mediaType = getAttrInsensitive(rf, "media-type").toLowerCase();
        if (
          fullPath &&
          (!mediaType || mediaType === "application/oebps-package+xml")
        ) {
          opfPath = fullPath;
          break;
        }
      }
      if (!opfPath && rootfiles[0]) {
        opfPath = getAttrInsensitive(rootfiles[0], "full-path").trim();
      }
    }
  }

  let opfMatch = opfPath ? lookup.resolve(opfPath) : null;
  if (!opfMatch) {
    opfMatch =
      lookup.entries.find((e) => e.key.toLowerCase().endsWith(".opf")) ?? null;
  }

  const manifestItems: ManifestItem[] = [];
  const manifestById = new Map<string, ManifestItem>();
  const manifestByIdLower = new Map<string, ManifestItem>();
  const manifestByKey = new Map<string, ManifestItem>();
  const spineEntries: SpineEntry[] = [];
  let opfDir = "";
  let opfDoc: Document | null = null;

  if (opfMatch) {
    opfDir = getDirname(opfMatch.key);
    const opfXml = await opfMatch.entry.async("string");
    opfDoc = parseXmlSafe(opfXml);

    if (opfDoc) {
      for (const itemEl of getElementsByLocalName(opfDoc, "item")) {
        const id = getAttrInsensitive(itemEl, "id").trim();
        const href = getAttrInsensitive(itemEl, "href").trim();
        if (!href) continue;

        const mediaType = getAttrInsensitive(itemEl, "media-type").trim();
        const propertiesRaw = getAttrInsensitive(itemEl, "properties").trim();
        const properties = propertiesRaw
          ? propertiesRaw.toLowerCase().split(/\s+/)
          : [];

        const resolved = lookup.resolve(href, opfDir, opfDir);
        const resolvedHref =
          resolved?.key ?? normalizePosixPath(`${opfDir}${href}`);

        const item: ManifestItem = {
          id,
          href,
          resolvedHref,
          mediaType,
          properties,
        };
        manifestItems.push(item);
        if (id) {
          manifestById.set(id, item);
          manifestByIdLower.set(id.toLowerCase(), item);
        }
        if (resolved && !manifestByKey.has(resolved.key)) {
          manifestByKey.set(resolved.key, item);
        }
      }

      const itemrefs = getElementsByLocalName(opfDoc, "itemref");
      for (const ref of itemrefs) {
        const idref = getAttrInsensitive(ref, "idref").trim();
        if (!idref) continue;
        const item =
          manifestById.get(idref) ?? manifestByIdLower.get(idref.toLowerCase());
        if (!item) continue;
        const match =
          lookup.resolve(item.href, opfDir, opfDir) ||
          lookup.findBySuffix(item.href, opfDir);
        spineEntries.push({
          index: spineEntries.length,
          item,
          match,
        });
      }
    }
  }

  // Only retain raw HTML for early spine items (indices 0..2) reused by getEarlySpineCover
  const earlySpineHtmlCache = new Map<number, string>();
  const spinePosCache = new Map<string, number>();

  const getSpineHtmlText = async (entry: SpineEntry): Promise<string> => {
    if (entry.index < 3 && earlySpineHtmlCache.has(entry.index)) {
      return earlySpineHtmlCache.get(entry.index)!;
    }
    if (!entry.match) {
      if (entry.index < 3) {
        earlySpineHtmlCache.set(entry.index, "");
      }
      return "";
    }
    const text = await entry.match.entry.async("string").catch(() => "");
    if (entry.index < 3) {
      earlySpineHtmlCache.set(entry.index, text);
    }
    return text;
  };

  const findImageSpinePositions = async (
    imageKeys: string[],
  ): Promise<Map<string, number>> => {
    const result = new Map<string, number>();
    const unresolved: Array<{
      key: string;
      rawBase: string;
      decodedBase: string;
      encodedBase: string;
    }> = [];
    const seen = new Set<string>();

    for (const imageKey of imageKeys) {
      if (!imageKey || seen.has(imageKey)) continue;
      seen.add(imageKey);
      const cached = spinePosCache.get(imageKey);
      if (cached !== undefined) {
        result.set(imageKey, cached);
        continue;
      }
      if (spineEntries.length === 0) {
        spinePosCache.set(imageKey, -1);
        result.set(imageKey, -1);
        continue;
      }
      const rawBase = imageKey
        .slice(imageKey.lastIndexOf("/") + 1)
        .toLowerCase();
      const decodedBase = safeDecodeURIComponent(rawBase).toLowerCase();
      const encodedBase = encodeURIComponent(decodedBase).toLowerCase();
      unresolved.push({ key: imageKey, rawBase, decodedBase, encodedBase });
    }

    if (unresolved.length === 0) return result;

    const remaining = new Map(unresolved.map((u) => [u.key, u]));

    for (const entry of spineEntries) {
      if (remaining.size === 0) break;
      if (!entry.match) continue;

      if (remaining.has(entry.match.key)) {
        spinePosCache.set(entry.match.key, entry.index);
        result.set(entry.match.key, entry.index);
        remaining.delete(entry.match.key);
        if (remaining.size === 0) break;
      }

      const htmlText = await getSpineHtmlText(entry);
      if (!htmlText) continue;

      const lowerText = htmlText.toLowerCase();
      const matchingKeys: string[] = [];
      for (const item of remaining.values()) {
        if (
          lowerText.includes(item.decodedBase) ||
          lowerText.includes(item.rawBase) ||
          lowerText.includes(item.encodedBase)
        ) {
          matchingKeys.push(item.key);
        }
      }
      if (matchingKeys.length === 0) continue;

      const htmlDir = getDirname(entry.match.key);
      const doc = parseHtmlSafe(htmlText);
      const candidates = collectHtmlImageCandidates(doc);
      const matchedInDoc = new Set<string>();
      for (const candidate of candidates) {
        if (candidate.href.startsWith("data:")) continue;
        const resolved =
          lookup.resolve(candidate.href, htmlDir, opfDir) ||
          lookup.findBySuffix(candidate.href, htmlDir);
        if (resolved && remaining.has(resolved.key)) {
          matchedInDoc.add(resolved.key);
        }
      }
      for (const key of matchedInDoc) {
        spinePosCache.set(key, entry.index);
        result.set(key, entry.index);
        remaining.delete(key);
      }
    }

    for (const key of remaining.keys()) {
      spinePosCache.set(key, -1);
      result.set(key, -1);
    }

    return result;
  };

  let earlySpinePromise: Promise<ExtractedCoverResult | null> | null = null;
  const getEarlySpineCover = (): Promise<ExtractedCoverResult | null> => {
    if (!earlySpinePromise) {
      earlySpinePromise = (async () => {
        const limit = Math.min(spineEntries.length, 3);
        let frontMatterOnly = true;

        for (let i = 0; i < limit; i++) {
          const entry = spineEntries[i];
          const baseNoExt = getBasenameWithoutExtLower(entry.item.href);
          const idLower = entry.item.id.toLowerCase();
          const explicitlyCoverNamed =
            idLower.includes("cover") ||
            idLower.includes("titlepage") ||
            idLower.includes("title-page") ||
            idLower.includes("title_page") ||
            baseNoExt.includes("cover") ||
            baseNoExt.includes("titlepage") ||
            baseNoExt.includes("title-page") ||
            baseNoExt.includes("title_page");

          if (i === 2 && !explicitlyCoverNamed && !frontMatterOnly) {
            break;
          }

          if (entry.match) {
            const result = await tryExtractFromMatch(
              lookup,
              entry.match,
              opfDir,
              manifestByKey,
              !explicitlyCoverNamed,
            );
            if (result) return result;

            const htmlText = await getSpineHtmlText(entry);
            if (htmlText) {
              const doc = parseHtmlSafe(htmlText);
              const bodyEl =
                getElementsByLocalName(doc, "body")[0] ?? doc.documentElement;
              const bodyTextLen = (bodyEl?.textContent ?? "").replace(
                /\s+/g,
                "",
              ).length;
              if (bodyTextLen > 600) {
                frontMatterOnly = false;
              }
            }
          }
        }

        return null;
      })();
    }
    return earlySpinePromise;
  };

  const selectBestFromMatches = async (
    matches: ResolvedZipMatch[],
    allowInteriorGuard: boolean,
  ): Promise<string> => {
    if (matches.length === 0) return "";

    const extracted: ExtractedCoverResult[] = [];
    const seenMatchKeys = new Set<string>();

    for (const match of matches) {
      if (seenMatchKeys.has(match.key)) continue;
      seenMatchKeys.add(match.key);
      const res = await tryExtractFromMatch(
        lookup,
        match,
        opfDir,
        manifestByKey,
        false,
      );
      if (res) {
        extracted.push(res);
      }
    }

    if (extracted.length === 0) return "";

    let chosen = extracted[0];
    let chosenSpinePos = -1;

    if (extracted.length > 1) {
      const posMap = await findImageSpinePositions(
        extracted.map((res) => res.imageKey),
      );
      const scored = extracted.map((res, idx) => ({
        res,
        idx,
        pos: posMap.get(res.imageKey) ?? -1,
      }));

      scored.sort((a, b) => {
        const rank = (pos: number) => {
          if (pos >= 0 && pos <= 2) return 0;
          if (pos === -1) return 1;
          return 2;
        };
        const ra = rank(a.pos);
        const rb = rank(b.pos);
        if (ra !== rb) return ra - rb;
        if (a.pos >= 0 && b.pos >= 0 && a.pos !== b.pos) {
          return a.pos - b.pos;
        }
        return a.idx - b.idx;
      });

      chosen = scored[0].res;
      chosenSpinePos = scored[0].pos;
    } else if (allowInteriorGuard && chosen.imageKey) {
      const posMap = await findImageSpinePositions([chosen.imageKey]);
      chosenSpinePos = posMap.get(chosen.imageKey) ?? -1;
    }

    if (allowInteriorGuard && chosen.imageKey) {
      const early = await getEarlySpineCover();
      if (early?.coverUrl && early.imageKey !== chosen.imageKey) {
        const interiorCutoff = Math.max(
          4,
          Math.floor(spineEntries.length * 0.85),
        );
        if (chosenSpinePos >= 3 && chosenSpinePos < interiorCutoff) {
          return early.coverUrl;
        }
      }
    }

    return chosen.coverUrl;
  };

  if (opfDoc) {
    // 1. EPUB 3 manifest properties="cover-image"
    const propMatches: ResolvedZipMatch[] = [];
    for (const item of manifestItems) {
      if (!item.properties.includes("cover-image")) continue;
      const match =
        lookup.resolve(item.href, opfDir, opfDir) ||
        lookup.findBySuffix(item.href, opfDir);
      if (match) propMatches.push(match);
    }
    const propCover = await selectBestFromMatches(propMatches, true);
    if (propCover) return propCover;

    // 2. EPUB 2 <meta name="cover" content="...">
    const metaMatches: ResolvedZipMatch[] = [];
    for (const metaEl of getElementsByLocalName(opfDoc, "meta")) {
      const nameAttr = getAttrInsensitive(metaEl, "name").trim().toLowerCase();
      const propAttr = getAttrInsensitive(metaEl, "property")
        .trim()
        .toLowerCase();
      if (
        nameAttr !== "cover" &&
        nameAttr !== "cover-image" &&
        propAttr !== "cover" &&
        propAttr !== "cover-image"
      ) {
        continue;
      }

      const content = (
        getAttrInsensitive(metaEl, "content") ||
        metaEl.textContent ||
        ""
      ).trim();
      if (!content) continue;

      const byId =
        manifestById.get(content) ??
        manifestByIdLower.get(content.toLowerCase());
      if (byId) {
        const match =
          lookup.resolve(byId.href, opfDir, opfDir) ||
          lookup.findBySuffix(byId.href, opfDir);
        if (match) metaMatches.push(match);
      }

      const byPath =
        lookup.resolve(content, opfDir, opfDir) ||
        lookup.findBySuffix(content, opfDir);
      if (byPath) metaMatches.push(byPath);
    }
    const metaCover = await selectBestFromMatches(metaMatches, true);
    if (metaCover) return metaCover;

    // 3. OPF <guide> <reference type="cover" ...>
    const references = getElementsByLocalName(opfDoc, "reference");
    const sortedRefs = [...references].sort((a, b) => {
      const ta = getAttrInsensitive(a, "type").trim().toLowerCase();
      const tb = getAttrInsensitive(b, "type").trim().toLowerCase();
      const scoreA = ta === "cover" ? 0 : ta.startsWith("cover") ? 1 : 2;
      const scoreB = tb === "cover" ? 0 : tb.startsWith("cover") ? 1 : 2;
      return scoreA - scoreB;
    });
    const guideMatches: ResolvedZipMatch[] = [];
    for (const refEl of sortedRefs) {
      const refType = getAttrInsensitive(refEl, "type").trim().toLowerCase();
      if (
        refType !== "cover" &&
        !refType.startsWith("cover") &&
        !refType.includes("coverimage")
      ) {
        continue;
      }
      const href = getAttrInsensitive(refEl, "href").trim();
      if (!href) continue;

      const match =
        lookup.resolve(href, opfDir, opfDir) ||
        lookup.findBySuffix(href, opfDir);
      if (match) guideMatches.push(match);
    }
    const guideCover = await selectBestFromMatches(guideMatches, true);
    if (guideCover) return guideCover;

    // 4. EPUB 3 Nav Landmarks (<nav epub:type="landmarks">)
    const navMatches: ResolvedZipMatch[] = [];
    for (const item of manifestItems) {
      if (!item.properties.includes("nav")) continue;
      const navMatch =
        lookup.resolve(item.href, opfDir, opfDir) ||
        lookup.findBySuffix(item.href, opfDir);
      if (!navMatch) continue;

      const navText = await navMatch.entry.async("string");
      const navDoc = parseHtmlSafe(navText);
      const navDir = getDirname(navMatch.key);

      for (const anchor of getElementsByLocalName(navDoc, "a")) {
        const epubType = (
          anchor.getAttribute("epub:type") ||
          anchor.getAttributeNS("http://www.idpf.org/2007/ops", "type") ||
          getAttrInsensitive(anchor, "type")
        )
          .toLowerCase()
          .split(/\s+/);
        if (!epubType.includes("cover")) continue;

        const href = getAttrInsensitive(anchor, "href").trim();
        if (!href) continue;

        const match =
          lookup.resolve(href, navDir, opfDir) ||
          lookup.findBySuffix(href, navDir);
        if (match) navMatches.push(match);
      }
    }
    const navCover = await selectBestFromMatches(navMatches, true);
    if (navCover) return navCover;
  }

  // 5. Early spine items (0% of the book — check BEFORE global manifest guessing so
  //    merged/omnibus EPUBs pick the first book's cover rather than a later book's)
  const earlySpine = await getEarlySpineCover();
  if (earlySpine?.coverUrl) return earlySpine.coverUrl;

  // 6. Manifest image heuristics (preferring earliest spine position, then cover IDs/names)
  if (manifestItems.length > 0) {
    interface ManifestCoverCandidate {
      match: ResolvedZipMatch;
      tier: number;
      nameRank: number;
      order: number;
      spinePos: number;
    }

    const imageItems = manifestItems.filter(isImageManifestItem);
    const pendingCandidates: Array<{
      match: ResolvedZipMatch;
      tier: number;
      nameRank: number;
      order: number;
    }> = [];

    for (let i = 0; i < imageItems.length; i++) {
      const item = imageItems[i];
      const idLower = item.id.toLowerCase();
      const baseNoExt = getBasenameWithoutExtLower(item.href);
      const isBack = BACK_COVER_TERMS.some(
        (term) => idLower.includes(term) || baseNoExt.includes(term),
      );
      if (isBack) continue;

      let tier = -1;
      let nameRank = 4;
      if (EXACT_COVER_NAMES.has(idLower)) {
        tier = 0;
        nameRank = getExplicitNameRank(idLower);
      } else if (EXACT_COVER_NAMES.has(baseNoExt)) {
        tier = 1;
        nameRank = getExplicitNameRank(baseNoExt);
      } else if (idLower.includes("cover") || baseNoExt.includes("cover")) {
        tier = 2;
        nameRank = Math.min(
          getExplicitNameRank(idLower),
          getExplicitNameRank(baseNoExt),
        );
      }

      if (tier === -1) continue;

      const match =
        lookup.resolve(item.href, opfDir, opfDir) ||
        lookup.findBySuffix(item.href, opfDir);
      if (!match) continue;

      pendingCandidates.push({
        match,
        tier,
        nameRank,
        order: i,
      });
    }

    const posMap = await findImageSpinePositions(
      pendingCandidates.map((c) => c.match.key),
    );
    const candidates: ManifestCoverCandidate[] = pendingCandidates.map((c) => ({
      ...c,
      spinePos: posMap.get(c.match.key) ?? -1,
    }));

    candidates.sort((a, b) => {
      if (a.spinePos >= 0 && b.spinePos >= 0 && a.spinePos !== b.spinePos) {
        return a.spinePos - b.spinePos;
      }
      if (a.spinePos >= 0 && a.spinePos <= 2 && b.spinePos !== a.spinePos) {
        return -1;
      }
      if (b.spinePos >= 0 && b.spinePos <= 2 && a.spinePos !== b.spinePos) {
        return 1;
      }
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.nameRank !== b.nameRank) return a.nameRank - b.nameRank;
      return a.order - b.order;
    });

    for (const candidate of candidates) {
      const result = await tryExtractFromMatch(
        lookup,
        candidate.match,
        opfDir,
        manifestByKey,
        false,
      );
      if (result?.coverUrl) return result.coverUrl;
    }
  }

  // 7. Unmanifested cover images directly in the ZIP archive
  const zipImageMatches = lookup.entries.filter((entry) => {
    if (!hasAnyExtension(entry.key, IMAGE_EXTENSIONS)) return false;
    const baseNoExt = getBasenameWithoutExtLower(entry.key);
    if (BACK_COVER_TERMS.some((term) => baseNoExt.includes(term))) {
      return false;
    }
    return EXACT_COVER_NAMES.has(baseNoExt) || baseNoExt.includes("cover");
  });

  if (zipImageMatches.length > 0) {
    const posMap = await findImageSpinePositions(
      zipImageMatches.map((match) => match.key),
    );
    const scoredZip = zipImageMatches.map((match, order) => {
      const baseNoExt = getBasenameWithoutExtLower(match.key);
      return {
        match,
        order,
        isExact: EXACT_COVER_NAMES.has(baseNoExt) ? 0 : 1,
        nameRank: getExplicitNameRank(baseNoExt),
        spinePos: posMap.get(match.key) ?? -1,
      };
    });

    scoredZip.sort((a, b) => {
      if (a.spinePos >= 0 && b.spinePos >= 0 && a.spinePos !== b.spinePos) {
        return a.spinePos - b.spinePos;
      }
      if (a.isExact !== b.isExact) return a.isExact - b.isExact;
      if (a.nameRank !== b.nameRank) return a.nameRank - b.nameRank;
      return a.match.key.length - b.match.key.length || a.order - b.order;
    });

    for (const item of scoredZip) {
      const result = await tryExtractFromMatch(
        lookup,
        item.match,
        "",
        manifestByKey,
        false,
      );
      if (result?.coverUrl) return result.coverUrl;
    }
  }

  return "";
};

const extractViaEpubJsFallback = async (
  epubBook: EpubBookInternal,
): Promise<string> => {
  const coverUrl = await epubBook.coverUrl();
  if (!coverUrl) return "";

  try {
    const response = await fetch(coverUrl);
    if (!response.ok) return "";
    const arrayBuffer = await response.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const mime = detectImageMime(
      bytes,
      response.headers.get("content-type") ?? undefined,
    );
    if (!mime) return "";
    return await bytesToDataUrl(bytes, mime);
  } finally {
    if (coverUrl.startsWith("blob:")) {
      URL.revokeObjectURL(coverUrl);
    }
  }
};

export const extractEpubDetails = async (
  arrayBuffer: ArrayBuffer,
  fallbackName: string,
  skipMetadata = false,
): Promise<{ cover: string; title: string }> => {
  const safeBuffer = toArrayBuffer(arrayBuffer);
  const { default: ePub } = await import("epubjs");
  const epubBook = ePub(safeBuffer) as unknown as EpubBookInternal;
  let cover = "";
  let title = fallbackName;

  try {
    let openedOk = false;
    try {
      await epubBook.opened;
      openedOk = true;
    } catch {
      openedOk = false;
    }

    const zip = epubBook.archive?.zip;
    if (zip?.files) {
      cover = await extractCoverFromZip(zip).catch(() => "");
    }

    if (openedOk) {
      if (!cover) {
        cover = await extractViaEpubJsFallback(epubBook).catch(() => "");
      }
      if (!skipMetadata) {
        const metadata = await epubBook.loaded.metadata.catch(() => null);
        if (metadata?.title) {
          title = metadata.title;
        }
      }
    }
  } catch (err) {
    console.warn("Could not extract EPUB cover/metadata:", err);
  } finally {
    try {
      epubBook.destroy();
    } catch {
      // Ignore cleanup errors on malformed books
    }
  }

  return { cover, title };
};

export const extractEpubCover = async (
  arrayBuffer: ArrayBuffer,
): Promise<string> => {
  const { cover } = await extractEpubDetails(arrayBuffer, "", true);
  return cover;
};