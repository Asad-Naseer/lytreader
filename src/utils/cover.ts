import {
  BACK_COVER_TERMS,
  EXACT_COVER_NAMES,
  IMAGE_EXTENSIONS,
  ZipLookup,
  bytesToDataUrl,
  detectImageMime,
  getAttrInsensitive,
  getBasenameWithoutExtLower,
  getDirname,
  getElementsByLocalName,
  hasAnyExtension,
  isImageManifestItem,
  toArrayBuffer,
  normalizePosixPath,
  parseHtmlSafe,
  parseXmlSafe,
  safeDecodeURIComponent,
  type ExtractedCoverResult,
  type ManifestItem,
  type ResolvedZipMatch,
  type ZipLike,
} from "./coverZip";
import {
  collectHtmlImageCandidates,
  tryExtractFromMatch,
} from "./coverImage";
import { sniffBookFormat } from "./bookFormat";

export { isValidImageDataUrl } from "./coverZip";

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

interface SpineEntry {
  index: number;
  item: ManifestItem;
  match: ResolvedZipMatch | null;
}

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

const EPUB_OPEN_TIMEOUT_MS = 8000;
const EPUB_COVER_TIMEOUT_MS = 8000;
const EPUB_METADATA_TIMEOUT_MS = 4000;

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("EPUB operation timed out")),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export const extractEpubDetails = async (
  arrayBuffer: ArrayBuffer,
  fallbackName: string,
  skipMetadata = false,
): Promise<{ cover: string; title: string }> => {
  const safeBuffer = toArrayBuffer(arrayBuffer);
  // epub.js can leave its `opened` promise pending forever when given
  // non-ZIP data (for example a PDF uploaded as .epub); reject early.
  if (sniffBookFormat(safeBuffer) !== "epub") {
    return { cover: "", title: fallbackName };
  }
  const { default: ePub } = await import("epubjs");
  const epubBook = ePub(safeBuffer) as unknown as EpubBookInternal;
  let cover = "";
  let title = fallbackName;

  try {
    let openedOk = false;
    try {
      await withTimeout(epubBook.opened, EPUB_OPEN_TIMEOUT_MS);
      openedOk = true;
    } catch {
      openedOk = false;
    }

    const zip = epubBook.archive?.zip;
    if (zip?.files) {
      cover = await withTimeout(
        extractCoverFromZip(zip),
        EPUB_COVER_TIMEOUT_MS,
      ).catch(() => "");
    }

    if (openedOk) {
      if (!cover) {
        cover = await withTimeout(
          extractViaEpubJsFallback(epubBook),
          EPUB_COVER_TIMEOUT_MS,
        ).catch(() => "");
      }
      if (!skipMetadata) {
        const metadata = await withTimeout(
          epubBook.loaded.metadata,
          EPUB_METADATA_TIMEOUT_MS,
        ).catch(() => null);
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