import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import { formatPdfPointAnchor } from "../../../pdf/pdfText";
import { getPdfPagePassages } from "../../../pdf/pdfPassages";
import {
  findPdfChapterForPage,
  type FlatOutlineEntry,
} from "../../../pdf/pdfOutline";
import type { SearchResult } from "../readerUtils";
import {
  LONG_SEGMENT_THRESHOLD,
  SNIPPET_RADIUS,
  extractWindowExcerpt,
  normalizeSearchTextWithMapping,
} from "../readerSearch";
import { getPdfAnchorPercentage } from "./pdfSelectionUtils";

const WHITESPACE_RE = /[\s\u00A0]/;
const IGNORABLE_CHARS = new Set([
  "\u00AD",
  "\u200B",
  "\u200C",
  "\u200D",
  "\uFEFF",
]);

interface DisplayTextMapping {
  display: string;
  /** flatText offset for each character of display */
  rawOffsets: number[];
}

const buildDisplayText = (
  raw: string,
  baseOffset: number,
): DisplayTextMapping => {
  let display = "";
  const rawOffsets: number[] = [];
  let pendingSpaceRaw = -1;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (IGNORABLE_CHARS.has(ch)) continue;
    if (WHITESPACE_RE.test(ch)) {
      if (display.length > 0 && pendingSpaceRaw < 0) pendingSpaceRaw = i;
      continue;
    }
    if (pendingSpaceRaw >= 0) {
      display += " ";
      rawOffsets.push(baseOffset + pendingSpaceRaw);
      pendingSpaceRaw = -1;
    }
    display += ch;
    rawOffsets.push(baseOffset + i);
  }

  return { display, rawOffsets };
};

export interface PdfPageSearchResult {
  results: SearchResult[];
  occurrences: number;
}

export const searchPdfPageMatches = (
  session: PdfSession,
  pageNumber: number,
  model: PdfPageTextModel,
  regex: RegExp,
  totalPages: number,
  outlineFlat: FlatOutlineEntry[],
): PdfPageSearchResult => {
  if (!model.flatText) return { results: [], occurrences: 0 };

  const chapterEntry = outlineFlat.length
    ? findPdfChapterForPage(outlineFlat, pageNumber)
    : null;
  const chapter =
    chapterEntry && chapterEntry.href ? chapterEntry.label : `Page ${pageNumber}`;

  const results: SearchResult[] = [];
  let occurrences = 0;
  const passages = getPdfPagePassages(model);

  for (const passage of passages) {
    const raw = model.flatText.slice(passage.start, passage.end);
    if (!raw) continue;
    const { display, rawOffsets } = buildDisplayText(raw, passage.start);
    if (!display) continue;

    const normalized = normalizeSearchTextWithMapping(display);
    if (!normalized.normalized) continue;
    const isLongPassage =
      normalized.normalized.length > LONG_SEGMENT_THRESHOLD;
    let addedPassageResult = false;
    let lastWindowEnd = -1;

    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalized.normalized)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const matchStartNorm = match.index;
      const matchEndNorm = matchStartNorm + match[0].length;
      const displayStart = normalized.sourceIndices[matchStartNorm];
      const displayEndRaw =
        normalized.sourceIndices[matchEndNorm - 1] ?? displayStart;
      const displayEnd = displayEndRaw + 1;

      occurrences += 1;

      const needsCard = isLongPassage
        ? displayStart >= lastWindowEnd
        : !addedPassageResult;
      if (!needsCard) continue;

      const rawStart = rawOffsets[displayStart] ?? passage.start;
      const anchor = { page: pageNumber, offset: rawStart };
      let excerpt: string;
      if (isLongPassage) {
        const extracted = extractWindowExcerpt(
          display,
          displayStart,
          Math.min(display.length, displayEnd),
          SNIPPET_RADIUS,
        );
        excerpt = extracted.excerpt;
        lastWindowEnd = extracted.winEnd;
      } else {
        addedPassageResult = true;
        excerpt = display;
      }

      results.push({
        cfi: formatPdfPointAnchor(anchor),
        excerpt,
        chapter,
        percentage: getPdfAnchorPercentage(anchor, totalPages, session),
      });
    }
  }

  return { results, occurrences };
};
