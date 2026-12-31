export interface ViewportRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ReadAloudImageInfo {
  element: Element;
}

export interface ReadAloudSentence {
  index: number;
  text: string;
  speechText: string;
  range: Range;
  image?: ReadAloudImageInfo;
}

interface SegmenterCtor {
  new (
    locales?: string | string[],
    options?: { granularity?: "grapheme" | "word" | "sentence" },
  ): {
    segment: (
      input: string,
    ) => Iterable<{ segment: string; index: number; input: string }>;
  };
}

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "SVG",
  "MATH",
  "AUDIO",
  "VIDEO",
  "TEMPLATE",
]);

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TD",
  "TH",
  "TR",
  "UL",
]);

const BLOCK_DISPLAYS = new Set([
  "block",
  "flex",
  "grid",
  "list-item",
  "table",
  "table-caption",
  "table-cell",
  "table-row",
]);

const MAX_SENTENCE_CHARS = 320;
const SOFT_HYPHEN_RE = /\u00AD/g;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

const cleanTextForSpeech = (raw: string): string =>
  raw
    .replace(SOFT_HYPHEN_RE, "")
    .replace(ZERO_WIDTH_RE, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const segmentSentenceSpans = (
  text: string,
): Array<{ start: number; end: number }> => {
  const spans: Array<{ start: number; end: number }> = [];
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor })
    .Segmenter;

  if (Segmenter) {
    const segmenter = new Segmenter("en", { granularity: "sentence" });
    for (const seg of segmenter.segment(text)) {
      const segStart = seg.index;
      const segEnd = segStart + seg.segment.length;
      if (segEnd > segStart) {
        spans.push({ start: segStart, end: segEnd });
      }
    }
  } else {
    const regex = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|\s+|$)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      if (match[0].length === 0) break;
      spans.push({ start: match.index, end: match.index + match[0].length });
    }
  }

  if (spans.length === 0 && text.length > 0) {
    spans.push({ start: 0, end: text.length });
  }

  return spans;
};

const splitLongSpan = (
  text: string,
  start: number,
  end: number,
): Array<{ start: number; end: number }> => {
  if (end - start <= MAX_SENTENCE_CHARS) {
    return [{ start, end }];
  }

  const out: Array<{ start: number; end: number }> = [];
  let cursor = start;

  while (cursor < end) {
    while (cursor < end && /\s/.test(text[cursor])) {
      cursor++;
    }
    if (cursor >= end) break;

    if (end - cursor <= MAX_SENTENCE_CHARS) {
      out.push({ start: cursor, end });
      break;
    }

    const windowEnd = Math.min(end, cursor + MAX_SENTENCE_CHARS);
    let splitAt = -1;

    // Prefer splitting at strong clause punctuation first
    for (let i = windowEnd - 1; i >= cursor + 120; i--) {
      const ch = text[i];
      if (ch === ";" || ch === ":" || ch === "—" || ch === "–") {
        splitAt = i + 1;
        break;
      }
    }

    // Fallback to comma
    if (splitAt === -1) {
      for (let i = windowEnd - 1; i >= cursor + 120; i--) {
        if (text[i] === ",") {
          splitAt = i + 1;
          break;
        }
      }
    }

    // Fallback to whitespace boundary
    if (splitAt === -1) {
      for (let i = windowEnd - 1; i >= cursor + 80; i--) {
        if (/\s/.test(text[i])) {
          splitAt = i;
          break;
        }
      }
    }

    if (splitAt === -1 || splitAt <= cursor) {
      splitAt = windowEnd;
    }

    out.push({ start: cursor, end: splitAt });
    cursor = splitAt;
  }

  return out;
};

export interface NormalizedReadAloudText {
  normalized: string;
  charStarts: number[];
  charEnds: number[];
}

export interface ReadAloudSentenceSpan {
  start: number;
  end: number;
  text: string;
  speechText: string;
}

export const buildNormalizedReadAloudText = (
  raw: string,
  baseOffset = 0,
): NormalizedReadAloudText => {
  const chars: string[] = [];
  const charStarts: number[] = [];
  const charEnds: number[] = [];
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (
      ch === "\u00AD" ||
      ch === "\u200B" ||
      ch === "\u200C" ||
      ch === "\u200D" ||
      ch === "\uFEFF"
    ) {
      i++;
      continue;
    }
    if (/\s|\u00A0/.test(ch)) {
      const wsStart = i;
      while (i < raw.length && /\s|\u00A0/.test(raw[i])) i++;
      if (chars.length > 0 && pendingSpaceStart === -1) {
        pendingSpaceStart = wsStart;
        pendingSpaceEnd = i;
      }
      continue;
    }
    if (pendingSpaceStart !== -1) {
      chars.push(" ");
      charStarts.push(baseOffset + pendingSpaceStart);
      charEnds.push(baseOffset + pendingSpaceEnd);
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }
    chars.push(ch);
    charStarts.push(baseOffset + i);
    charEnds.push(baseOffset + i + 1);
    i++;
  }
  return { normalized: chars.join(""), charStarts, charEnds };
};

export const splitNormalizedTextIntoSentences = (
  normalized: string,
): ReadAloudSentenceSpan[] => {
  if (!normalized || !SPEAKABLE_RE.test(normalized)) return [];
  const out: ReadAloudSentenceSpan[] = [];
  const baseSpans = segmentSentenceSpans(normalized);
  for (const baseSpan of baseSpans) {
    const subSpans = splitLongSpan(normalized, baseSpan.start, baseSpan.end);
    for (const span of subSpans) {
      let start = span.start;
      let end = span.end;
      while (start < end && /\s/.test(normalized[start])) start++;
      while (end > start && /\s/.test(normalized[end - 1])) end--;
      if (end <= start) continue;
      const text = normalized.slice(start, end);
      const speechText = cleanTextForSpeech(text);
      if (!speechText || !SPEAKABLE_RE.test(speechText)) continue;
      out.push({ start, end, text, speechText });
    }
  }
  return out;
};

const SVG_IMAGE_SKIP_ANCESTORS =
  "defs, symbol, mask, clipPath, pattern, marker";

export const extractChapterSentences = (
  doc: Document | null | undefined,
): ReadAloudSentence[] => {
  if (!doc?.body) return [];

  const win = doc.defaultView;
  const sentences: ReadAloudSentence[] = [];
  let currentTextNodes: Text[] = [];
  const imageInstances = new WeakSet<Element>();

  const flushBlock = () => {
    if (currentTextNodes.length === 0) return;

    const nodes = currentTextNodes;
    currentTextNodes = [];

    const normChars: string[] = [];
    const charNodes: Text[] = [];
    const charStarts: number[] = [];
    const charEnds: number[] = [];
    let pendingSpaceNode: Text | null = null;
    let pendingSpaceStart = -1;
    let pendingSpaceEnd = -1;
    const whitespaceRe = /\s|\u00A0/;

    for (const textNode of nodes) {
      const raw = textNode.nodeValue || "";
      let i = 0;

      while (i < raw.length) {
        const ch = raw[i];

        if (
          ch === "\u00AD" ||
          ch === "\u200B" ||
          ch === "\u200C" ||
          ch === "\u200D" ||
          ch === "\uFEFF"
        ) {
          i++;
          continue;
        }

        if (whitespaceRe.test(ch)) {
          const wsStart = i;
          while (i < raw.length && whitespaceRe.test(raw[i])) {
            i++;
          }
          if (normChars.length > 0 && pendingSpaceNode === null) {
            pendingSpaceNode = textNode;
            pendingSpaceStart = wsStart;
            pendingSpaceEnd = i;
          }
        } else {
          if (pendingSpaceNode !== null) {
            normChars.push(" ");
            charNodes.push(pendingSpaceNode);
            charStarts.push(pendingSpaceStart);
            charEnds.push(pendingSpaceEnd);
            pendingSpaceNode = null;
          }
          normChars.push(ch);
          charNodes.push(textNode);
          charStarts.push(i);
          charEnds.push(i + 1);
          i++;
        }
      }
    }

    if (normChars.length === 0) {
      return;
    }
    const normalized = normChars.join("");
    const sentenceSpans = splitNormalizedTextIntoSentences(normalized);
    for (const span of sentenceSpans) {
      const start = span.start;
      const end = span.end;
      const startRefNode = charNodes[start];
      const endRefNode = charNodes[end - 1];
      if (!startRefNode || !endRefNode) continue;

      try {
        const range = doc.createRange();
        range.setStart(startRefNode, charStarts[start]);
        range.setEnd(endRefNode, charEnds[end - 1]);

        sentences.push({
          index: sentences.length,
          text: span.text,
          speechText: span.speechText,
          range,
        });
      } catch {
        // Ignore invalid range edges
      }
    }
  };

  const isHiddenElement = (el: Element, style: CSSStyleDeclaration | null) =>
    el.getAttribute("aria-hidden") === "true" ||
    Boolean(
      style && (style.display === "none" || style.visibility === "hidden"),
    );

  const appendImageSentence = (imageEl: Element) => {
    if (imageInstances.has(imageEl)) return;
    if (imageEl.getAttribute("aria-hidden") === "true") return;
    const imageStyle = win ? win.getComputedStyle(imageEl) : null;
    if (isHiddenElement(imageEl, imageStyle)) return;
    if (imageEl.namespaceURI === "http://www.w3.org/2000/svg") {
      if (
        typeof imageEl.closest === "function" &&
        imageEl.closest(SVG_IMAGE_SKIP_ANCESTORS)
      ) {
        return;
      }
    }
    let range: Range;
    try {
      range = doc.createRange();
      range.selectNode(imageEl);
    } catch {
      return;
    }
    imageInstances.add(imageEl);
    flushBlock();
    sentences.push({
      index: sentences.length,
      text: "Image",
      speechText: "Image",
      range,
      image: { element: imageEl },
    });
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName.toUpperCase();
      const style = win ? win.getComputedStyle(el) : null;
      if (isHiddenElement(el, style)) return;

      if (tag === "IMG") {
        appendImageSentence(el);
        return;
      }

      if (tag === "SVG") {
        const svgImages = el.querySelectorAll("image");
        for (let i = 0; i < svgImages.length; i++) {
          appendImageSentence(svgImages[i]);
        }
        return;
      }

      if (SKIP_TAGS.has(tag)) return;

      if (tag === "BR" || tag === "HR") {
        flushBlock();
        return;
      }

      const isBlock =
        BLOCK_TAGS.has(tag) ||
        (style ? BLOCK_DISPLAYS.has(style.display) : false);

      if (isBlock) flushBlock();

      for (let child = el.firstChild; child; child = child.nextSibling) {
        walk(child);
      }

      if (isBlock) flushBlock();
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      currentTextNodes.push(node as Text);
    }
  };

  walk(doc.body);
  flushBlock();

  return sentences;
};

