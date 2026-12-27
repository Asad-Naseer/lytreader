import type { ReadingMode } from "../components/reader/readerUtils";
import { READ_ALOUD_HIGHLIGHT_COLORS, type ShelfTheme } from "../theme";

export const PIPER_VOICE_ID = "en_GB-jenny_dioco-medium";

export const TTS_SPEED_OPTIONS = [0.85, 1, 1.25, 1.5, 1.75, 2] as const;
export const TTS_SPEED_STORAGE_KEY = "reader-tts-speed";

export interface ReadAloudSentence {
  index: number;
  text: string;
  speechText: string;
  range: Range;
}

export interface ViewportRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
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

const TTS_HIGHLIGHT_ATTR = "data-lyt-tts-highlight";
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

export const extractChapterSentences = (
  doc: Document | null | undefined,
): ReadAloudSentence[] => {
  if (!doc?.body) return [];

  const win = doc.defaultView;
  const sentences: ReadAloudSentence[] = [];
  let currentTextNodes: Text[] = [];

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
    if (!SPEAKABLE_RE.test(normalized)) {
      return;
    }

    const baseSpans = segmentSentenceSpans(normalized);
    for (const baseSpan of baseSpans) {
      const subSpans = splitLongSpan(normalized, baseSpan.start, baseSpan.end);

      for (const span of subSpans) {
        let start = span.start;
        let end = span.end;

        while (start < end && /\s/.test(normalized[start])) {
          start++;
        }
        while (end > start && /\s/.test(normalized[end - 1])) {
          end--;
        }

        if (end <= start) continue;

        const slice = normalized.slice(start, end);
        const speechText = cleanTextForSpeech(slice);
        if (!speechText || !SPEAKABLE_RE.test(speechText)) continue;

        const startRefNode = charNodes[start];
        const endRefNode = charNodes[end - 1];
        if (!startRefNode || !endRefNode) continue;

        try {
          const range = doc.createRange();
          range.setStart(startRefNode, charStarts[start]);
          range.setEnd(endRefNode, charEnds[end - 1]);

          sentences.push({
            index: sentences.length,
            text: slice,
            speechText,
            range,
          });
        } catch {
          // Ignore invalid range edges
        }
      }
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName.toUpperCase();

      if (SKIP_TAGS.has(tag)) return;
      if (el.getAttribute("aria-hidden") === "true") return;

      const style = win ? win.getComputedStyle(el) : null;
      if (
        style &&
        (style.display === "none" || style.visibility === "hidden")
      ) {
        return;
      }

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

export const isRangeInPaginatedViewport = (
  range: Range | null | undefined,
  viewerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
): boolean => {
  if (!range || !viewerEl || !doc?.defaultView) return true;
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 && r.height > 0,
  );
  if (rects.length === 0) return true;

  const epubContainer = viewerEl.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
  const viewportEl = epubContainer || viewerEl;
  const viewportRect = viewportEl.getBoundingClientRect();
  const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetLeft = iframeRect ? iframeRect.left : 0;
  const offsetTop = iframeRect ? iframeRect.top : 0;

  // Check the start rect so multi-column wrapping sentences stay on their starting page until the next sentence starts
  const firstRect = rects[0];
  const leftInView = offsetLeft + firstRect.left - viewportRect.left;
  const rightInView = offsetLeft + firstRect.right - viewportRect.left;
  const topInView = offsetTop + firstRect.top - viewportRect.top;
  const bottomInView = offsetTop + firstRect.bottom - viewportRect.top;

  return (
    rightInView > 4 &&
    leftInView < viewportRect.width - 4 &&
    bottomInView > 4 &&
    topInView < viewportRect.height - 4
  );
};

export const findStartingSentenceIndex = (
  sentences: ReadAloudSentence[],
  viewerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
  readingMode: ReadingMode = "scrolled",
): number => {
  if (sentences.length === 0) return 0;
  if (!viewerEl || !doc?.defaultView) return 0;

  const epubContainer = viewerEl.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
  const viewportEl = epubContainer || viewerEl;
  const viewportRect = viewportEl.getBoundingClientRect();
  const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetLeft = iframeRect ? iframeRect.left : 0;
  const offsetTop = iframeRect ? iframeRect.top : 0;

  if (readingMode === "paginated") {
    let firstOverlappingIdx = -1;

    for (let i = 0; i < sentences.length; i++) {
      const rects = Array.from(sentences[i].range.getClientRects()).filter(
        (r) => r.width > 0.5 && r.height > 0.5,
      );
      if (rects.length === 0) continue;

      const firstRect = rects[0];
      const startLeft = offsetLeft + firstRect.left - viewportRect.left;
      const startRight = offsetLeft + firstRect.right - viewportRect.left;
      const startTop = offsetTop + firstRect.top - viewportRect.top;
      const startBottom = offsetTop + firstRect.bottom - viewportRect.top;

      if (
        startRight > 8 &&
        startLeft < viewportRect.width - 8 &&
        startBottom > 8 &&
        startTop < viewportRect.height - 8
      ) {
        return i;
      }

      if (firstOverlappingIdx === -1) {
        for (let j = 0; j < rects.length; j++) {
          const r = rects[j];
          const leftInView = offsetLeft + r.left - viewportRect.left;
          const rightInView = offsetLeft + r.right - viewportRect.left;
          const topInView = offsetTop + r.top - viewportRect.top;
          const bottomInView = offsetTop + r.bottom - viewportRect.top;
          if (
            rightInView > 12 &&
            leftInView < viewportRect.width - 12 &&
            bottomInView > 12 &&
            topInView < viewportRect.height - 12
          ) {
            firstOverlappingIdx = i;
            break;
          }
        }
      }
    }

    return firstOverlappingIdx !== -1 ? firstOverlappingIdx : 0;
  }

  for (let i = 0; i < sentences.length; i++) {
    const rect = sentences[i].range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    const bottomInViewport = offsetTop + rect.bottom - viewportRect.top;
    if (bottomInViewport > 18) {
      return i;
    }
  }

  return 0;
};

export const findSentenceIndexAtPoint = (
  sentences: ReadAloudSentence[],
  doc: Document | null | undefined,
  clientX: number,
  clientY: number,
): number => {
  if (!doc?.body || sentences.length === 0) return -1;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return -1;

  const docElRect = doc.documentElement?.getBoundingClientRect();
  const bodyRect = doc.body.getBoundingClientRect();
  const minTop = Math.min(bodyRect.top, docElRect?.top ?? bodyRect.top);
  const maxBottom = Math.max(
    bodyRect.bottom,
    docElRect?.bottom ?? bodyRect.bottom,
  );
  if (clientY < minTop - 8 || clientY > maxBottom + 8) {
    return -1;
  }

  const isPointNearSentence = (
    sentence: ReadAloudSentence,
    padX: number,
    padY: number,
  ): boolean => {
    const rects = sentence.range.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.width <= 0 && r.height <= 0) continue;
      if (
        clientX >= r.left - padX &&
        clientX <= r.right + padX &&
        clientY >= r.top - padY &&
        clientY <= r.bottom + padY
      ) {
        return true;
      }
    }
    return false;
  };

  let caretRange: Range | null = null;
  const anyDoc = doc as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  if (typeof anyDoc.caretRangeFromPoint === "function") {
    caretRange = anyDoc.caretRangeFromPoint(clientX, clientY);
  } else if (typeof anyDoc.caretPositionFromPoint === "function") {
    const pos = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      try {
        const r = doc.createRange();
        r.setStart(pos.offsetNode, pos.offset);
        r.collapse(true);
        caretRange = r;
      } catch {
        caretRange = null;
      }
    }
  }

  if (caretRange) {
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      try {
        if (
          s.range.compareBoundaryPoints(Range.START_TO_START, caretRange) <=
            0 &&
          s.range.compareBoundaryPoints(Range.END_TO_END, caretRange) >= 0 &&
          isPointNearSentence(s, 18, 8)
        ) {
          return i;
        }
      } catch {
        // Ignore cross-root comparison errors
      }
    }
  }

  let bestIdx = -1;
  let bestScore = Infinity;

  for (let i = 0; i < sentences.length; i++) {
    const rects = sentences[i].range.getClientRects();
    for (let j = 0; j < rects.length; j++) {
      const r = rects[j];
      if (r.width <= 0 || r.height <= 0) continue;

      const dx =
        clientX < r.left
          ? r.left - clientX
          : clientX > r.right
            ? clientX - r.right
            : 0;
      const dy =
        clientY < r.top
          ? r.top - clientY
          : clientY > r.bottom
            ? clientY - r.bottom
            : 0;

      if (dx <= 20 && dy <= 8) {
        const score = dy * 4 + dx;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
    }
  }

  return bestIdx;
};

interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const mergeLineRects = (rects: DOMRect[]): SimpleRect[] => {
  const filtered: SimpleRect[] = [];
  for (const r of rects) {
    if (r.width <= 1 || r.height <= 1) continue;
    filtered.push({
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    });
  }

  if (filtered.length <= 1) return filtered;

  filtered.sort((a, b) =>
    Math.abs(a.top - b.top) < 4 ? a.left - b.left : a.top - b.top,
  );

  const merged: SimpleRect[] = [filtered[0]];
  for (let i = 1; i < filtered.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = filtered[i];

    const sameLine =
      Math.abs(prev.top - curr.top) <= 6 &&
      Math.abs(prev.bottom - curr.bottom) <= 6;
    const overlapsOrTouches = curr.left <= prev.right + 4;

    if (sameLine && overlapsOrTouches) {
      prev.left = Math.min(prev.left, curr.left);
      prev.top = Math.min(prev.top, curr.top);
      prev.right = Math.max(prev.right, curr.right);
      prev.bottom = Math.max(prev.bottom, curr.bottom);
    } else {
      merged.push(curr);
    }
  }

  return merged;
};

export const getSentenceViewportRects = (
  range: Range | null | undefined,
  containerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
): ViewportRect[] => {
  if (!range || !containerEl || !doc?.defaultView) return [];

  const containerRect = containerEl.getBoundingClientRect();
  const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetLeft = iframeRect ? iframeRect.left - containerRect.left : 0;
  const offsetTop = iframeRect ? iframeRect.top - containerRect.top : 0;

  const merged = mergeLineRects(Array.from(range.getClientRects()));
  const out: ViewportRect[] = [];

  for (const r of merged) {
    const left = offsetLeft + r.left;
    const top = offsetTop + r.top;
    const right = offsetLeft + r.right;
    const bottom = offsetTop + r.bottom;
    if (
      right > 0 &&
      left < containerRect.width &&
      bottom > 0 &&
      top < containerRect.height
    ) {
      out.push({ left, top, right, bottom });
    }
  }

  return out;
};

export const clearSentenceHighlight = (doc: Document | null | undefined) => {
  if (!doc?.documentElement) return;
  const existing = doc.documentElement.querySelectorAll(
    `[${TTS_HIGHLIGHT_ATTR}="true"]`,
  );
  existing.forEach((el) => el.remove());
};

export const highlightSentenceRange = (
  doc: Document | null | undefined,
  range: Range | null | undefined,
  theme: ShelfTheme,
) => {
  if (!doc?.documentElement || !range) return;

  clearSentenceHighlight(doc);

  const win = doc.defaultView;
  const scrollX = win?.scrollX ?? doc.documentElement.scrollLeft ?? 0;
  const scrollY = win?.scrollY ?? doc.documentElement.scrollTop ?? 0;
  const rects = mergeLineRects(Array.from(range.getClientRects()));

  if (rects.length === 0) return;

  const layer = doc.createElement("div");
  layer.setAttribute(TTS_HIGHLIGHT_ATTR, "true");
  layer.style.position = "absolute";
  layer.style.top = "0";
  layer.style.left = "0";
  layer.style.width = "0";
  layer.style.height = "0";
  layer.style.pointerEvents = "none";
  layer.style.zIndex = "1";

  const { background: bgColor, border: borderColor } =
    READ_ALOUD_HIGHLIGHT_COLORS[theme] ?? READ_ALOUD_HIGHLIGHT_COLORS.light;

  for (const r of rects) {
    const box = doc.createElement("div");
    box.style.position = "absolute";
    box.style.left = `${r.left + scrollX - 2}px`;
    box.style.top = `${r.top + scrollY}px`;
    box.style.width = `${r.right - r.left + 4}px`;
    box.style.height = `${r.bottom - r.top}px`;
    box.style.backgroundColor = bgColor;
    box.style.borderBottom = `1.5px solid ${borderColor}`;
    box.style.borderRadius = "3px";
    box.style.pointerEvents = "none";
    layer.appendChild(box);
  }

  // Append to <html> after <body> so body DOM indices & CFIs remain untouched
  doc.documentElement.appendChild(layer);
};

export const scrollSentenceIntoView = (
  range: Range | null | undefined,
  viewerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
  readingMode: ReadingMode = "scrolled",
) => {
  if (readingMode === "paginated") return;
  if (!range || !viewerEl || !doc?.defaultView) return;

  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const epubContainer = viewerEl.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
  const docWin = doc.defaultView;
  const docEl = doc.documentElement;

  if (
    epubContainer &&
    epubContainer.scrollHeight > epubContainer.clientHeight + 2
  ) {
    const containerRect = epubContainer.getBoundingClientRect();
    const iframeEl = docWin.frameElement as HTMLElement | null;
    const iframeRect = iframeEl?.getBoundingClientRect();
    const offsetTop = iframeRect ? iframeRect.top : 0;

    const topInView = offsetTop + rect.top - containerRect.top;
    const bottomInView = offsetTop + rect.bottom - containerRect.top;
    const viewH = epubContainer.clientHeight;

    if (topInView < 48 || bottomInView > viewH * 0.78) {
      const targetOffset = viewH * 0.28;
      const delta = topInView - targetOffset;
      const maxTop = epubContainer.scrollHeight - viewH;
      const nextTop = Math.max(
        0,
        Math.min(maxTop, epubContainer.scrollTop + delta),
      );
      epubContainer.scrollTo({ top: nextTop, behavior: "smooth" });
    }
    return;
  }

  if (docEl && docEl.scrollHeight > docEl.clientHeight + 2) {
    const viewH = docEl.clientHeight || viewerEl.clientHeight;
    if (rect.top < 48 || rect.bottom > viewH * 0.78) {
      const targetOffset = viewH * 0.28;
      const delta = rect.top - targetOffset;
      const maxTop = docEl.scrollHeight - viewH;
      const nextTop = Math.max(
        0,
        Math.min(maxTop, (docWin.scrollY ?? docEl.scrollTop ?? 0) + delta),
      );
      docWin.scrollTo({ top: nextTop, behavior: "smooth" });
    }
  }
};