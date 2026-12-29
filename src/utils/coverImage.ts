import {
  BACK_COVER_TERMS,
  IMAGE_EXTENSIONS,
  SKIP_ICON_TERMS,
  UTF8_DECODER,
  ZipLookup,
  bytesToDataUrl,
  detectImageMime,
  extractExternalHrefFromSvg,
  getAttrInsensitive,
  getBasenameLower,
  getDirname,
  getSvgImageHref,
  hasAnyExtension,
  isHtmlCandidatePath,
  isValidImageDataUrl,
  parseHtmlSafe,
  resolveImageBytesToResult,
  type ExtractedCoverResult,
  type ManifestItem,
  type ResolvedZipMatch,
} from "./coverZip";

export interface HtmlImageCandidate {
  href: string;
  hint: string;
  isSvgImage: boolean;
}

export interface HtmlCoverScan {
  candidates: HtmlImageCandidate[];
  titleText: string;
  bodyEl: Element | null;
}

export const scanHtmlCoverInfo = (doc: Document): HtmlCoverScan => {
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

export const collectHtmlImageCandidates = (doc: Document): HtmlImageCandidate[] =>
  scanHtmlCoverInfo(doc).candidates;

type WinningCandidate =
  | { kind: "dataUrl"; coverUrl: string }
  | {
      kind: "match";
      match: ResolvedZipMatch;
      bytes: Uint8Array;
      mime: string;
    };

export const tryExtractFromHtmlMatch = async (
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

export const tryExtractFromMatch = async (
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

