import type { ReadingMode } from "./readerUtils";
import { captureReadingAnchor } from "./readerPositionAnchor";
import { getEpubContainer } from "./readerDomUtils";

export function createReaderHelpers(deps: Record<string, any>) {
  const {
    activeContentsRef,
    activeRenditionRef,
    anchorCaptureTimerRef,
    anchorRestoreGenRef,
    anchorRestoreTimerRef,
    awaitingPostNavRelocateRef,
    explicitNavigationDepthRef,
    hasCompletedInitialDisplayRef,
    isApplyingSyncProgressRef,
    isClosingRef,
    isRestoringAnchorRef,
    liveAnchorRef,
    noteModalRef,
    overlayCfiRef,
    pendingBarToggleTimerRef,
    pendingRestoreAnchorRef,
    postNavRelocateFallbackTimerRef,
    readingModeRef,
    relocatedCountRef,
    rendition,
    restoreTimerRef,
    sessionAnchorRef,
    showSearchRef,
    showSidebarRef,
    suppressAnchorCaptureUntilRef,
    viewerRef,
  } = deps;
  const clearPendingBarToggleTimer = () => {
    if (pendingBarToggleTimerRef.current) {
      clearTimeout(pendingBarToggleTimerRef.current);
      pendingBarToggleTimerRef.current = null;
    }
  };

  const getCurrentCfi = (): string | null =>
    rendition?.currentLocation?.()?.start?.cfi ||
    rendition?.location?.start?.cfi ||
    null;

  const getEpubContainerScrollLeft = (): number | null => {
    const epubContainer = getEpubContainer(viewerRef.current);
    return epubContainer ? epubContainer.scrollLeft : null;
  };

  const clearPostNavFallbackTimer = () => {
    if (postNavRelocateFallbackTimerRef.current) {
      clearTimeout(postNavRelocateFallbackTimerRef.current);
      postNavRelocateFallbackTimerRef.current = null;
    }
  };

  const clearAnchorTimers = () => {
    if (anchorCaptureTimerRef.current) {
      clearTimeout(anchorCaptureTimerRef.current);
      anchorCaptureTimerRef.current = null;
    }
    if (anchorRestoreTimerRef.current) {
      clearTimeout(anchorRestoreTimerRef.current);
      anchorRestoreTimerRef.current = null;
    }
    clearPostNavFallbackTimer();
  };

  const resetReadingAnchors = () => {
    clearAnchorTimers();
    anchorRestoreGenRef.current += 1;
    liveAnchorRef.current = null;
    sessionAnchorRef.current = null;
    pendingRestoreAnchorRef.current = null;
    isRestoringAnchorRef.current = false;
    suppressAnchorCaptureUntilRef.current = 0;
  };

  const beginExplicitNavigation = (): number => {
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    resetReadingAnchors();
    explicitNavigationDepthRef.current += 1;
    awaitingPostNavRelocateRef.current = true;
    return relocatedCountRef.current;
  };

  const endExplicitNavigation = (startRelocatedCount: number) => {
    explicitNavigationDepthRef.current = Math.max(
      0,
      explicitNavigationDepthRef.current - 1,
    );
    if (explicitNavigationDepthRef.current > 0) return;

    if (relocatedCountRef.current > startRelocatedCount) {
      awaitingPostNavRelocateRef.current = false;
      scheduleLiveAnchorCapture(200);
      return;
    }

    clearPostNavFallbackTimer();
    postNavRelocateFallbackTimerRef.current = setTimeout(() => {
      postNavRelocateFallbackTimerRef.current = null;
      if (explicitNavigationDepthRef.current === 0) {
        awaitingPostNavRelocateRef.current = false;
        scheduleLiveAnchorCapture(200);
      }
    }, 500);
  };

  const markSyncExplicitNavigation = () => {
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    resetReadingAnchors();
    awaitingPostNavRelocateRef.current = true;
    clearPostNavFallbackTimer();
    postNavRelocateFallbackTimerRef.current = setTimeout(() => {
      postNavRelocateFallbackTimerRef.current = null;
      if (explicitNavigationDepthRef.current === 0) {
        awaitingPostNavRelocateRef.current = false;
        scheduleLiveAnchorCapture(200);
      }
    }, 500);
  };

  const scheduleLiveAnchorCapture = (delayMs = 240) => {
    if (
      isClosingRef.current ||
      !hasCompletedInitialDisplayRef.current ||
      isRestoringAnchorRef.current ||
      explicitNavigationDepthRef.current > 0 ||
      awaitingPostNavRelocateRef.current ||
      Date.now() < suppressAnchorCaptureUntilRef.current ||
      isApplyingSyncProgressRef.current ||
      overlayCfiRef.current !== null ||
      showSearchRef.current ||
      showSidebarRef.current ||
      Boolean(noteModalRef.current)
    ) {
      return;
    }
    if (anchorCaptureTimerRef.current) {
      clearTimeout(anchorCaptureTimerRef.current);
    }
    anchorCaptureTimerRef.current = setTimeout(() => {
      anchorCaptureTimerRef.current = null;
      if (
        isClosingRef.current ||
        !hasCompletedInitialDisplayRef.current ||
        isRestoringAnchorRef.current ||
        explicitNavigationDepthRef.current > 0 ||
        awaitingPostNavRelocateRef.current ||
        Date.now() < suppressAnchorCaptureUntilRef.current ||
        isApplyingSyncProgressRef.current ||
        overlayCfiRef.current !== null ||
        showSearchRef.current ||
        showSidebarRef.current ||
        Boolean(noteModalRef.current)
      ) {
        return;
      }
      const captured = captureReadingAnchor(
        viewerRef.current,
        activeContentsRef.current,
        activeRenditionRef.current,
        readingModeRef.current,
      );
      if (captured) {
        liveAnchorRef.current = captured;
        sessionAnchorRef.current = captured;
      }
    }, delayMs);
  };

  const formatPageInfo = (location: any, mode: ReadingMode): string | null => {
    const displayed = location?.start?.displayed;
    if (!displayed?.total) return null;
    const startPage = displayed.page;
    const endPage = location?.end?.displayed?.page;
    if (
      mode === "paginated" &&
      typeof endPage === "number" &&
      endPage > startPage
    ) {
      return `${startPage}–${endPage} / ${displayed.total}`;
    }
    return `${startPage} / ${displayed.total}`;
  };

  return {
    clearPendingBarToggleTimer,
    getCurrentCfi,
    getEpubContainerScrollLeft,
    clearPostNavFallbackTimer,
    clearAnchorTimers,
    resetReadingAnchors,
    beginExplicitNavigation,
    endExplicitNavigation,
    markSyncExplicitNavigation,
    scheduleLiveAnchorCapture,
    formatPageInfo,
  };
}
