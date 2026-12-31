import type { ReadingMode } from "./readerUtils";

interface ChapterLocation {
  start?: {
    index?: number;
  };
}

interface ChapterSection {
  href?: string;
}

interface ReadAloudRendition {
  currentLocation?: () => ChapterLocation | undefined;
  next: () => Promise<unknown> | unknown;
  prev: () => Promise<unknown> | unknown;
  display: (target: string) => Promise<unknown> | unknown;
  on: (event: string, callback: (...args: unknown[]) => void) => void;
  off: (event: string, callback: (...args: unknown[]) => void) => void;
}

interface ReadAloudBook {
  spine?: {
    spineItems?: unknown[];
    get?: (index: number) => ChapterSection | undefined;
  };
}

interface NavigateChapterForTtsDeps {
  rendition: ReadAloudRendition | null | undefined;
  book: ReadAloudBook | null | undefined;
  viewerRef: { readonly current: HTMLDivElement | null };
  readingModeRef: { readonly current: ReadingMode };
  hasUserInputRef: { current: boolean };
  scrollAnimTargetRef: {
    current: {
      el: Element | Window;
      targetTop: number;
      setAt: number;
    } | null;
  };
  isClosingRef: { readonly current: boolean };
  ttsSessionGenRef: { readonly current: number };
}

export const navigateChapterForTts = async (
  direction: "prev" | "next",
  prevDoc: Document | null,
  expectedGen: number,
  {
    rendition,
    book,
    viewerRef,
    readingModeRef,
    hasUserInputRef,
    scrollAnimTargetRef,
    isClosingRef,
    ttsSessionGenRef,
  }: NavigateChapterForTtsDeps,
): Promise<Document | null> => {
  if (!rendition || !book) return null;

  const currentLoc = rendition.currentLocation?.();
  const totalSpineItems = book.spine?.spineItems?.length ?? 0;
  const currentSpineIndex = currentLoc?.start?.index;
  const adjacentOffset = direction === "next" ? 1 : -1;
  if (
    totalSpineItems > 0 &&
    typeof currentSpineIndex === "number" &&
    (direction === "next"
      ? currentSpineIndex >= totalSpineItems - 1
      : currentSpineIndex <= 0)
  ) {
    return null;
  }

  hasUserInputRef.current = true;
  scrollAnimTargetRef.current = null;

  let settled = false;
  let cleanupWait: () => void = () => {};

  const renderedPromise = new Promise<Document | null>((resolve) => {
    const onRendered = (...args: unknown[]) => {
      const contents = args[1] as { document?: Document } | null | undefined;
      const doc =
        contents?.document ||
        viewerRef.current?.querySelector("iframe")?.contentDocument ||
        null;
      if (doc && doc !== prevDoc) {
        settled = true;
        cleanupWait?.();
        resolve(doc);
      }
    };

    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanupWait?.();
        const fallbackDoc =
          viewerRef.current?.querySelector("iframe")?.contentDocument || null;
        resolve(fallbackDoc && fallbackDoc !== prevDoc ? fallbackDoc : null);
      }
    }, 2500);

    cleanupWait = () => {
      clearTimeout(timeoutId);
      rendition.off("rendered", onRendered);
    };

    rendition.on("rendered", onRendered);
  });

  try {
    if (direction === "next") {
      await rendition.next();
    } else {
      await rendition.prev();
    }
    if (
      (direction !== "next" || readingModeRef.current === "paginated") &&
      expectedGen === ttsSessionGenRef.current &&
      !isClosingRef.current
    ) {
      const afterLoc = rendition.currentLocation?.();
      const afterDoc =
        viewerRef.current?.querySelector("iframe")?.contentDocument || null;
      if (
        afterDoc === prevDoc &&
        typeof currentSpineIndex === "number" &&
        afterLoc?.start?.index === currentSpineIndex
      ) {
        const adjacentSection = book.spine?.get?.(
          currentSpineIndex + adjacentOffset,
        );
        if (adjacentSection?.href) {
          await rendition.display(adjacentSection.href);
        }
      }
    }
  } catch {
    cleanupWait?.();
    return null;
  }

  if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
    cleanupWait?.();
    return null;
  }

  const immediateDoc =
    viewerRef.current?.querySelector("iframe")?.contentDocument || null;
  if (immediateDoc && immediateDoc !== prevDoc && immediateDoc.body) {
    cleanupWait?.();
    return immediateDoc;
  }

  return renderedPromise;
};
