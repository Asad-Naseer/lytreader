import type { ReadingMode } from "../components/reader/readerUtils";
import { READ_ALOUD_HIGHLIGHT_COLORS, type ShelfTheme } from "../theme";
import { getCaretRangeAtPoint } from "../components/reader/selectionDomUtils";
import type { ReadAloudSentence, ViewportRect } from "./readAloudText";

export {
  extractChapterSentences,
  type ReadAloudImageInfo,
  type ReadAloudSentence,
  type ViewportRect,
} from "./readAloudText";

export const PIPER_VOICE_ID = "en_GB-jenny_dioco-medium";

export const TTS_SPEED_OPTIONS = [0.85, 1, 1.25, 1.5, 1.75, 2] as const;
export const TTS_SPEED_STORAGE_KEY = "reader-tts-speed";

const TTS_HIGHLIGHT_ATTR = "data-lyt-tts-highlight";

const getImageSentenceRect = (
  sentence: ReadAloudSentence,
): DOMRect | null => {
  if (!sentence.image) return null;
  const element = sentence.image.element;
  if (!element.isConnected) return null;
  return element.getBoundingClientRect();
};

export const getSentenceClientRects = (
  sentence: ReadAloudSentence,
): DOMRect[] => {
  if (sentence.image) {
    const rect = getImageSentenceRect(sentence);
    return rect && (rect.width > 0 || rect.height > 0) ? [rect] : [];
  }
  return Array.from(sentence.range.getClientRects());
};

export const getSentenceBoundingRect = (
  sentence: ReadAloudSentence,
): DOMRect => {
  if (sentence.image) {
    const rect = getImageSentenceRect(sentence);
    return rect ?? new DOMRect(0, 0, 0, 0);
  }
  return sentence.range.getBoundingClientRect();
};

export const isSentenceInPaginatedViewport = (
  sentence: ReadAloudSentence | null | undefined,
  viewerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
): boolean => {
  if (!sentence || !viewerEl || !doc?.defaultView) return true;
  const rects = getSentenceClientRects(sentence).filter(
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
      const rects = getSentenceClientRects(sentences[i]).filter(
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
    const rect = getSentenceBoundingRect(sentences[i]);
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
    const rects = getSentenceClientRects(sentence);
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

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (!sentence.image) continue;
    if (isPointNearSentence(sentence, 2, 2)) return i;
  }

  const caretRange = getCaretRangeAtPoint(doc, clientX, clientY);

  if (caretRange) {
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      if (s.image) continue;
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
    const rects = getSentenceClientRects(sentences[i]);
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
  sentence: ReadAloudSentence | null | undefined,
  containerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
): ViewportRect[] => {
  if (!sentence || !containerEl || !doc?.defaultView) return [];

  const containerRect = containerEl.getBoundingClientRect();
  const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
  const iframeRect = iframeEl?.getBoundingClientRect();
  const offsetLeft = iframeRect ? iframeRect.left - containerRect.left : 0;
  const offsetTop = iframeRect ? iframeRect.top - containerRect.top : 0;

  const merged = sentence.image
    ? getSentenceClientRects(sentence)
    : mergeLineRects(Array.from(sentence.range.getClientRects()));
  const out: ViewportRect[] = [];

  for (const r of merged) {
    if (r.right - r.left <= 0.5 || r.bottom - r.top <= 0.5) continue;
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

export const highlightSentence = (
  doc: Document | null | undefined,
  sentence: ReadAloudSentence | null | undefined,
  theme: ShelfTheme,
) => {
  if (!doc?.documentElement || !sentence) return;

  clearSentenceHighlight(doc);

  const win = doc.defaultView;
  const scrollX = win?.scrollX ?? doc.documentElement.scrollLeft ?? 0;
  const scrollY = win?.scrollY ?? doc.documentElement.scrollTop ?? 0;
  const imageRect = sentence.image
    ? getImageSentenceRect(sentence)
    : null;
  const rects = sentence.image
    ? imageRect && imageRect.width > 0.5 && imageRect.height > 0.5
      ? [imageRect]
      : []
    : mergeLineRects(Array.from(sentence.range.getClientRects()));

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

  if (sentence.image) {
    for (const r of rects) {
      const box = doc.createElement("div");
      box.className = "neo-epub-tts-rect neo-epub-tts-image-rect";
      box.style.position = "absolute";
      box.style.left = `${r.left + scrollX}px`;
      box.style.top = `${r.top + scrollY}px`;
      box.style.width = `${r.right - r.left}px`;
      box.style.height = `${r.bottom - r.top}px`;
      box.style.backgroundColor = bgColor;
      box.style.border = `1.5px solid ${borderColor}`;
      box.style.boxSizing = "border-box";
      box.style.borderRadius = "3px";
      box.style.pointerEvents = "none";
      layer.appendChild(box);
    }
  } else {
    for (const r of rects) {
      const box = doc.createElement("div");
      box.className = "neo-epub-tts-rect";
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
  }

  // Append to <html> after <body> so body DOM indices & CFIs remain untouched
  doc.documentElement.appendChild(layer);
};

export const scrollSentenceIntoView = (
  sentence: ReadAloudSentence | null | undefined,
  viewerEl: HTMLElement | null | undefined,
  doc: Document | null | undefined,
  readingMode: ReadingMode = "scrolled",
) => {
  if (readingMode === "paginated") return;
  if (!sentence || !viewerEl || !doc?.defaultView) return;

  const rect = getSentenceBoundingRect(sentence);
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