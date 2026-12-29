export interface SectionSearchMatch {
  cfi: string;
  excerpt: string;
}

export interface SectionSearchResult {
  matches: SectionSearchMatch[];
  totalOccurrences: number;
}

export interface SearchableSection {
  document?: Document | null;
  cfiFromRange: (range: Range) => string;
}

interface BlockSegment {
  displayText: string;
  normalizedText: string;
  charNodes: (Text | null)[];
  charOffsets: number[];
}

export const LONG_SEGMENT_THRESHOLD = 1200;
export const SNIPPET_RADIUS = 110;

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "caption",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

const SKIP_TAGS = new Set(["head", "script", "style", "noscript", "template"]);

const APOSTROPHE_CHARS = new Set([
  "'",
  "\u2018",
  "\u2019",
  "\u201B",
  "\u02BC",
  "\u2032",
  "\uFF07",
]);

const DOUBLE_QUOTE_CHARS = new Set([
  '"',
  "\u201C",
  "\u201D",
  "\u201E",
  "\u201F",
  "\u2033",
  "\uFF02",
]);

const HYPHEN_CHARS = new Set(["-", "\u2010", "\u2011"]);

const IGNORABLE_CHARS = new Set([
  "\u00AD",
  "\u200B",
  "\u200C",
  "\u200D",
  "\uFEFF",
]);

const IGNORABLE_RE = /[\u00AD\u200B\u200C\u200D\uFEFF]/;
const SPECIAL_UNICODE_FOLD_RE = /[\u0130\u017F\u212A]/;
const NON_ASCII_RE = /[^\x00-\x7F]/;

const WHITESPACE_RE = /[\s\u00A0]/;

function normalizeSearchChar(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code < 128) {
    if (code === 32 || (code >= 9 && code <= 13)) return " ";
    if (code >= 65 && code <= 90) return String.fromCharCode(code + 32);
    return ch;
  }
  if (WHITESPACE_RE.test(ch)) return " ";
  if (APOSTROPHE_CHARS.has(ch)) return "'";
  if (DOUBLE_QUOTE_CHARS.has(ch)) return '"';
  if (HYPHEN_CHARS.has(ch)) return "-";
  const lower = ch.toLowerCase();
  return lower.length === 1 ? lower : lower[0];
}

export interface NormalizedSearchTextWithMapping {
  normalized: string;
  sourceIndices: number[];
}

export function normalizeSearchTextWithMapping(
  input: string,
): NormalizedSearchTextWithMapping {
  let normalized = "";
  const sourceIndices: number[] = [];
  let prevWasSpace = true;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (IGNORABLE_CHARS.has(ch)) continue;

    const norm = normalizeSearchChar(ch);
    if (norm === " ") {
      if (!prevWasSpace) {
        normalized += " ";
        sourceIndices.push(i);
        prevWasSpace = true;
      }
      continue;
    }

    normalized += norm;
    sourceIndices.push(i);
    prevWasSpace = false;
  }

  if (normalized.endsWith(" ")) {
    normalized = normalized.slice(0, -1);
    sourceIndices.pop();
  }

  return { normalized, sourceIndices };
}

export function normalizeSearchText(input: string): string {
  return normalizeSearchTextWithMapping(input).normalized;
}

function buildQueryPattern(query: string): string | null {
  const normalized = normalizeSearchText(query);
  if (!normalized) return null;

  let pattern = "";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "'") {
      pattern += "['\\u2018\\u2019\\u201B\\u02BC\\u2032\\uFF07]";
    } else if (ch === '"') {
      pattern += '["\\u201C\\u201D\\u201E\\u201F\\u2033\\uFF02]';
    } else if (ch === "-") {
      pattern += "[-\\u2010\\u2011]";
    } else if (ch === " ") {
      pattern += "\\s+";
    } else {
      pattern += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }

  return pattern;
}

export function buildHighlightRegex(query: string): RegExp | null {
  const pattern = buildQueryPattern(query);
  return pattern ? new RegExp(`(${pattern})`, "gi") : null;
}

export function buildSearchMatchRegex(query: string): RegExp | null {
  const pattern = buildQueryPattern(query);
  return pattern ? new RegExp(pattern, "i") : null;
}

function collectBlockSegments(root: Element): BlockSegment[] {
  const segments: BlockSegment[] = [];
  let displayChars: string[] = [];
  let normChars: string[] = [];
  let charNodes: (Text | null)[] = [];
  let charOffsets: number[] = [];

  const flushSegment = () => {
    while (
      displayChars.length > 0 &&
      displayChars[displayChars.length - 1] === " "
    ) {
      displayChars.pop();
      normChars.pop();
      charNodes.pop();
      charOffsets.pop();
    }

    if (displayChars.length > 0) {
      segments.push({
        displayText: displayChars.join(""),
        normalizedText: normChars.join(""),
        charNodes,
        charOffsets,
      });
    }

    displayChars = [];
    normChars = [];
    charNodes = [];
    charOffsets = [];
  };

  const appendSyntheticSpace = () => {
    if (
      displayChars.length === 0 ||
      displayChars[displayChars.length - 1] === " "
    ) {
      return;
    }
    displayChars.push(" ");
    normChars.push(" ");
    charNodes.push(null);
    charOffsets.push(-1);
  };

  const appendTextNode = (textNode: Text) => {
    const data = textNode.data ?? textNode.nodeValue ?? "";
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (IGNORABLE_CHARS.has(ch)) continue;

      const norm = normalizeSearchChar(ch);
      if (norm === " ") {
        if (
          displayChars.length === 0 ||
          displayChars[displayChars.length - 1] === " "
        ) {
          continue;
        }
        displayChars.push(" ");
        normChars.push(" ");
        charNodes.push(textNode);
        charOffsets.push(i);
        continue;
      }

      displayChars.push(ch);
      normChars.push(norm);
      charNodes.push(textNode);
      charOffsets.push(i);
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      appendTextNode(node as Text);
      return;
    }

    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = (el.localName || el.tagName || "").toLowerCase();

    if (SKIP_TAGS.has(tag)) return;
    if (tag === "br") {
      appendSyntheticSpace();
      return;
    }

    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) {
      flushSegment();
    }

    for (let child = node.firstChild; child; child = child.nextSibling) {
      walk(child);
    }

    if (isBlock) {
      flushSegment();
    }
  };

  walk(root);
  flushSegment();

  return segments;
}

function createCfiForMatch(
  doc: Document,
  section: SearchableSection,
  startNode: Text,
  startOffset: number,
  endNode: Text,
  endOffset: number,
): string | null {
  try {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return section.cfiFromRange(range);
  } catch {
    try {
      const fallbackRange = doc.createRange();
      fallbackRange.setStart(startNode, startOffset);
      fallbackRange.collapse(true);
      return section.cfiFromRange(fallbackRange);
    } catch {
      return null;
    }
  }
}

export function extractWindowExcerpt(
  displayText: string,
  matchStart: number,
  matchEnd: number,
  radius: number,
): { excerpt: string; winStart: number; winEnd: number } {
  let winStart = Math.max(0, matchStart - radius);
  if (winStart > 0) {
    const spaceAfter = displayText.indexOf(" ", winStart);
    if (spaceAfter !== -1 && spaceAfter < matchStart) {
      winStart = spaceAfter + 1;
    }
  }

  let winEnd = Math.min(displayText.length, matchEnd + radius);
  if (winEnd < displayText.length) {
    const spaceBefore = displayText.lastIndexOf(" ", winEnd);
    if (spaceBefore !== -1 && spaceBefore >= matchEnd) {
      winEnd = spaceBefore;
    }
  }

  let excerpt = displayText.slice(winStart, winEnd).trim();
  if (winStart > 0) excerpt = `...${excerpt}`;
  if (winEnd < displayText.length) excerpt = `${excerpt}...`;

  return { excerpt, winStart, winEnd };
}

export function searchSectionForMatches(
  section: SearchableSection,
  query: string,
  isBeforeCutoff?: (cfi: string) => boolean,
  precheckRegex?: RegExp | null,
): SectionSearchResult {
  const doc = section.document;
  const normalizedQuery = normalizeSearchText(query);
  if (!doc || !normalizedQuery) {
    return { matches: [], totalOccurrences: 0 };
  }

  const root =
    doc.body || doc.querySelector("body") || doc.documentElement || null;
  if (!root) {
    return { matches: [], totalOccurrences: 0 };
  }

  // Fast textContent pre-check skips DOM walking and char-array mapping on non-matching chapters
  const quickRegex =
    precheckRegex === undefined ? buildSearchMatchRegex(query) : precheckRegex;
  if (quickRegex && !NON_ASCII_RE.test(normalizedQuery)) {
    const rawText = root.textContent || "";
    const canPrecheck =
      !IGNORABLE_RE.test(rawText) &&
      !SPECIAL_UNICODE_FOLD_RE.test(rawText) &&
      (!normalizedQuery.includes(" ") ||
        root.getElementsByTagName("br").length === 0);
    if (canPrecheck && !quickRegex.test(rawText)) {
      return { matches: [], totalOccurrences: 0 };
    }
  }

  const segments = collectBlockSegments(root);
  const matches: SectionSearchMatch[] = [];
  let totalOccurrences = 0;
  const queryLen = normalizedQuery.length;

  for (const segment of segments) {
    const isLongSegment = segment.normalizedText.length > LONG_SEGMENT_THRESHOLD;
    let searchFrom = 0;
    let lastWindowEnd = -1;
    let addedSegmentMatch = false;

    while (searchFrom <= segment.normalizedText.length - queryLen) {
      const pos = segment.normalizedText.indexOf(normalizedQuery, searchFrom);
      if (pos === -1) break;

      const matchEnd = pos + queryLen;
      searchFrom = matchEnd;

      const startNode = segment.charNodes[pos];
      const endNode = segment.charNodes[matchEnd - 1];
      if (!startNode || !endNode) continue;
      const startOffset = segment.charOffsets[pos];
      const endOffset = segment.charOffsets[matchEnd - 1] + 1;

      const needsCard = isLongSegment
        ? pos >= lastWindowEnd
        : !addedSegmentMatch;

      let cfi: string | null = null;
      if (isBeforeCutoff) {
        cfi = createCfiForMatch(
          doc,
          section,
          startNode,
          startOffset,
          endNode,
          endOffset,
        );
        if (!cfi || !isBeforeCutoff(cfi)) {
          continue;
        }
      } else if (needsCard) {
        cfi = createCfiForMatch(
          doc,
          section,
          startNode,
          startOffset,
          endNode,
          endOffset,
        );
        if (!cfi) continue;
      }

      totalOccurrences += 1;

      if (!needsCard || !cfi) continue;

      if (!isLongSegment) {
        addedSegmentMatch = true;
        matches.push({
          cfi,
          excerpt: segment.displayText,
        });
      } else {
        const { excerpt, winEnd } = extractWindowExcerpt(
          segment.displayText,
          pos,
          matchEnd,
          SNIPPET_RADIUS,
        );
        lastWindowEnd = winEnd;
        matches.push({
          cfi,
          excerpt,
        });
      }
    }
  }

  return { matches, totalOccurrences };
}