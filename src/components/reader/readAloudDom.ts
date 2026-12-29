import {
  isRangeInPaginatedViewport,
  type ReadAloudSentence,
} from "../../utils/readAloud";
import type { ReadingMode } from "./readerUtils";

export const getActiveReaderDoc = (
  viewerEl: HTMLDivElement | null,
  activeContents: any,
): Document | null => {
  const iframeDoc =
    viewerEl?.querySelector("iframe")?.contentDocument ?? null;
  if (iframeDoc?.body) return iframeDoc;
  return activeContents?.document ?? null;
};

export const getContentsForDoc = (
  rendition: any,
  activeContents: any,
  targetDoc: Document | null,
) => {
  if (!targetDoc) return activeContents;
  if (activeContents?.document === targetDoc) {
    return activeContents;
  }
  try {
    const raw = rendition?.getContents?.();
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return (
      list.find((c: any) => c?.document === targetDoc) ??
      activeContents
    );
  } catch {
    return activeContents;
  }
};

export const ensureSentenceVisibleInPaginated = async (
  sentence: ReadAloudSentence | undefined,
  doc: Document | null,
  deps: {
    readingMode: ReadingMode;
    viewerEl: HTMLDivElement | null;
    rendition: any;
    activeContents: any;
    markUserInput: () => void;
  },
) => {
  if (deps.readingMode !== "paginated" || !sentence || !doc) return;
  if (isRangeInPaginatedViewport(sentence.range, deps.viewerEl, doc)) {
    return;
  }
  const contents = getContentsForDoc(
    deps.rendition,
    deps.activeContents,
    doc,
  );
  if (
    !deps.rendition ||
    !contents ||
    typeof contents.cfiFromRange !== "function"
  ) {
    return;
  }
  try {
    const collapsed = doc.createRange();
    collapsed.setStart(
      sentence.range.startContainer,
      sentence.range.startOffset,
    );
    collapsed.collapse(true);
    const rawCfi = contents.cfiFromRange(collapsed);
    const cfi =
      typeof rawCfi === "string" ? rawCfi : rawCfi?.toString?.() ?? "";
    if (cfi) {
      deps.markUserInput();
      await deps.rendition.display(cfi);
    }
  } catch {
    // Ignore transient range/CFI errors during chapter changes
  }
};

export const isRangeNearViewport = (
  range: Range | null | undefined,
  doc: Document | null | undefined,
  viewerEl: HTMLDivElement | null,
  readingMode: ReadingMode,
): boolean => {
  if (!range || !viewerEl || !doc?.defaultView) return false;

  if (readingMode === "paginated") {
    return isRangeInPaginatedViewport(range, viewerEl, doc);
  }

  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;

  const epubContainer = viewerEl.querySelector(
    ".epub-container",
  ) as HTMLElement | null;
  const viewportEl = epubContainer || viewerEl;
  const viewportRect = viewportEl.getBoundingClientRect();
  const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
  const offsetTop = iframeEl ? iframeEl.getBoundingClientRect().top : 0;

  const topInView = offsetTop + rect.top - viewportRect.top;
  const bottomInView = offsetTop + rect.bottom - viewportRect.top;
  return bottomInView > -120 && topInView < viewportRect.height + 120;
};
