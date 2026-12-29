import localforage from "localforage";
import type { ReadingMode } from "./readerUtils";

import { READER_THEME_COLORS } from "../../theme";
import { applyDefaultAlignmentToDocument } from "./readerDocLayout";
import { applyThemeToDocument } from "./readerTheme";
import { captureReadingAnchor, restoreReadingAnchor } from "./readerPositionAnchor";
import { getEpubContainer } from "./readerDomUtils";
export function runReaderLoadSavedSettings(deps: Record<string, any>) {
  const {
    backwardsOnlyRef,
    backwardsOnlyUserChangedRef,
    fontSizeRef,
    readingModeRef,
    readingModeUserChangedRef,
    setBackwardsOnly,
    setFontSize,
    setReadingMode,
    setReadingModeLoaded,
  } = deps;
    let cancelled = false;
    const loadSavedSettings = async () => {
      const [savedFontSize, savedReadingMode, savedBackwardsOnly] =
        await Promise.all([
          localforage.getItem<number>("reader-font-size"),
          localforage.getItem<ReadingMode>("reader-reading-mode"),
          localforage.getItem<boolean>("reader-search-backwards-only"),
        ]);

      if (!cancelled && savedFontSize) {
        fontSizeRef.current = savedFontSize;
        setFontSize(savedFontSize);
      }
      if (
        !cancelled &&
        !readingModeUserChangedRef.current &&
        (savedReadingMode === "paginated" || savedReadingMode === "scrolled")
      ) {
        readingModeRef.current = savedReadingMode;
        setReadingMode(savedReadingMode);
      }
      if (
        !cancelled &&
        !backwardsOnlyUserChangedRef.current &&
        typeof savedBackwardsOnly === "boolean"
      ) {
        backwardsOnlyRef.current = savedBackwardsOnly;
        setBackwardsOnly(savedBackwardsOnly);
      }
      if (!cancelled) {
        setReadingModeLoaded(true);
      }
    };
    void loadSavedSettings();
    return () => {
      cancelled = true;
    };
}

export function runReaderFontSizeEffect(deps: Record<string, any>) {
  const {
    activeContentsRef,
    activeRenditionRef,
    anchorCaptureTimerRef,
    anchorRestoreGenRef,
    appliedRenditionFontSizeRef,
    fontSize,
    getCurrentCfi,
    hasCompletedInitialDisplayRef,
    isClosingRef,
    isRestoringAnchorRef,
    lastKnownCfiRef,
    liveAnchorRef,
    pendingRestoreAnchorRef,
    readingModeRef,
    refreshTtsHighlightRef,
    rendition,
    sessionAnchorRef,
    skipNextReadingTrackRef,
    suppressAnchorCaptureUntilRef,
    ttsBarOpenRef,
    viewerRef,
  } = deps;
    if (!rendition) return;
    if (appliedRenditionFontSizeRef.current === fontSize) return;
    appliedRenditionFontSizeRef.current = fontSize;

    let cancelled = false;
    const restoreGen = ++anchorRestoreGenRef.current;

    if (anchorCaptureTimerRef.current) {
      clearTimeout(anchorCaptureTimerRef.current);
      anchorCaptureTimerRef.current = null;
    }

    if (
      !pendingRestoreAnchorRef.current &&
      hasCompletedInitialDisplayRef.current
    ) {
      const fallbackCfi = getCurrentCfi() || lastKnownCfiRef.current;
      const baseAnchor =
        sessionAnchorRef.current ||
        liveAnchorRef.current ||
        captureReadingAnchor(
          viewerRef.current,
          activeContentsRef.current,
          rendition,
          readingModeRef.current,
        ) ||
        (fallbackCfi
          ? {
            cfi: fallbackCfi,
            topOffset: 0,
            mode: readingModeRef.current,
          }
          : null);
      if (baseAnchor) {
        sessionAnchorRef.current = baseAnchor;
        liveAnchorRef.current = baseAnchor;
        pendingRestoreAnchorRef.current = baseAnchor;
      }
    }

    if (
      hasCompletedInitialDisplayRef.current &&
      pendingRestoreAnchorRef.current
    ) {
      isRestoringAnchorRef.current = true;
      skipNextReadingTrackRef.current = true;
    }

    rendition.themes.fontSize(`${fontSize}%`);

    const anchorToRestore = pendingRestoreAnchorRef.current;
    if (!hasCompletedInitialDisplayRef.current || !anchorToRestore) {
      pendingRestoreAnchorRef.current = null;
      isRestoringAnchorRef.current = false;
      return;
    }

    const getViewportH = () => {
      const h = viewerRef.current?.clientHeight ?? 0;
      return h > 0 ? h : window.innerHeight || 800;
    };

    void restoreReadingAnchor(anchorToRestore, {
      viewerEl: viewerRef.current,
      activeContents: activeContentsRef.current,
      rendition,
      readingMode: readingModeRef.current,
      getViewportHeight: getViewportH,
      skipNextReadingTrackRef,
      isCancelled: () =>
        cancelled ||
        isClosingRef.current ||
        activeRenditionRef.current !== rendition ||
        anchorRestoreGenRef.current !== restoreGen,
    }).then(() => {
      if (
        cancelled ||
        isClosingRef.current ||
        activeRenditionRef.current !== rendition ||
        anchorRestoreGenRef.current !== restoreGen
      ) {
        return;
      }
      suppressAnchorCaptureUntilRef.current = Date.now() + 260;
      pendingRestoreAnchorRef.current = null;
      isRestoringAnchorRef.current = false;
      if (ttsBarOpenRef.current) {
        refreshTtsHighlightRef.current();
      }
    });

    return () => {
      cancelled = true;
    };
}

export function runReaderThemeEffect(deps: Record<string, any>) {
  const {
    rendition,
    theme,
    viewerRef,
  } = deps;
    if (!rendition) return;

    const readerThemeColors = READER_THEME_COLORS[theme as keyof typeof READER_THEME_COLORS];
    rendition.themes.override(
      "background",
      readerThemeColors.bg,
      true,
    );
    rendition.themes.override(
      "color",
      readerThemeColors.fg,
      true,
    );

    const syncRenderedTheme = (_section?: unknown, viewOrContents?: any) => {
      applyThemeToDocument(
        viewOrContents?.document ?? viewOrContents?.contents?.document,
        theme,
      );
      try {
        const allContents = rendition.getContents?.() ?? [];
        allContents.forEach((contents: any) => {
          applyThemeToDocument(contents?.document, theme);
        });
      } catch {
        // Ignore if rendition is tearing down
      }
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe: HTMLIFrameElement) => {
        applyThemeToDocument(iframe.contentDocument, theme);
      });
    };

    syncRenderedTheme();
    rendition.on("rendered", syncRenderedTheme);
    return () => {
      rendition.off("rendered", syncRenderedTheme);
    };
}

export function runReaderAlignmentEffect(deps: Record<string, any>) {
  const {
    rendition,
    viewerRef,
  } = deps;
    if (!rendition) return;

    const syncRenderedAlignment = (_section?: unknown, viewOrContents?: any) => {
      applyDefaultAlignmentToDocument(
        viewOrContents?.document ?? viewOrContents?.contents?.document,
      );
      try {
        const allContents = rendition.getContents?.() ?? [];
        allContents.forEach((contents: any) => {
          applyDefaultAlignmentToDocument(contents?.document);
        });
      } catch {
        // Ignore if rendition is tearing down
      }
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe: HTMLIFrameElement) => {
        applyDefaultAlignmentToDocument(iframe.contentDocument);
      });
    };

    syncRenderedAlignment();
    rendition.on("rendered", syncRenderedAlignment);
    return () => {
      rendition.off("rendered", syncRenderedAlignment);
    };
}

export function runReaderRestoreExternalEffect(deps: Record<string, any>) {
  const {
    lookupCfiRef,
    lookupScrollLeftRef,
    readingModeRef,
    rendition,
    restoreTimerRef,
    scheduleCfiRestore,
    viewerRef,
  } = deps;
    if (!rendition) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && lookupCfiRef.current) {
        const cfi = lookupCfiRef.current;
        const savedScrollLeft = lookupScrollLeftRef.current;
        lookupCfiRef.current = null;
        lookupScrollLeftRef.current = null;

        if (
          readingModeRef.current === "paginated" &&
          savedScrollLeft !== null
        ) {
          const epubContainer = getEpubContainer(viewerRef.current);
          if (
            epubContainer &&
            Math.abs(epubContainer.scrollLeft - savedScrollLeft) > 2
          ) {
            if (typeof rendition.manager?.scrollTo === "function") {
              rendition.manager.scrollTo(
                savedScrollLeft,
                epubContainer.scrollTop || 0,
                true,
              );
            } else {
              epubContainer.scrollLeft = savedScrollLeft;
            }
          }
          return;
        }

        scheduleCfiRestore(cfi);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (restoreTimerRef.current) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
    };
}
