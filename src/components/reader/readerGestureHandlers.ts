import type { SurfaceClickParams } from "./readerDomUtils";

import { dataUrlToBlobUrl, getScrollOffsets, isImageOnlyInternalLink } from "./readerDomUtils";
const MOUSE_DBLCLICK_GUARD_MS = 150;

export function createReaderGestureHandlers(deps: Record<string, any>) {
  const {
    activeRenditionRef,
    book,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    closeContextUIRef,
    deleteMenuRef,
    dismissedSelectionOnPointerRef,
    handleSurfaceClickRef,
    hasUserInputRef,
    highlightClickClaimedRef,
    highlightGestureRef,
    isClosingRef,
    isMouseDownRef,
    jumpToSentenceAtPointRef,
    lastImageDblOpenedAtRef,
    lastSelectedAtRef,
    lastTapDocRef,
    markSyncExplicitNavigation,
    onPaginatedTurnRef,
    openImageElementRef,
    openedImageBlobUrlsRef,
    pauseReadAloudRef,
    pendingBarToggleTimerRef,
    pendingHighlight,
    readingModeRef,
    scrollAnimTargetRef,
    setContextCardAnchor,
    setDeleteMenu,
    setPhotoViewerUrl,
    setShowFontMenu,
    setShowHeaderFooter,
    showFontMenuRef,
    suppressImageTapUntilRef,
    suppressNoteDismissClickRef,
    ttsAudioUnlockedRef,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    unlockTtsAudioRef,
    viewerRef,
  } = deps;
  const handleOpenPhoto = (url: string) => {
    setPhotoViewerUrl(url);
  };

  const openImageElement = (el: Element): boolean => {
    let rawSrc = "";
    if (el.tagName.toLowerCase() === "img") {
      const imgEl = el as HTMLImageElement;
      rawSrc = imgEl.currentSrc || imgEl.getAttribute("src") || "";
    } else {
      rawSrc =
        el.getAttribute("href") ||
        el.getAttribute("xlink:href") ||
        (el as any).href?.baseVal ||
        "";
    }
    if (!rawSrc) return false;

    if (rawSrc.startsWith("data:")) {
      const blobUrl = dataUrlToBlobUrl(rawSrc);
      if (blobUrl) {
        openedImageBlobUrlsRef.current.push(blobUrl);
        handleOpenPhoto(blobUrl);
        return true;
      }
      return false;
    }

    if (
      rawSrc.startsWith("blob:") ||
      rawSrc.startsWith("http://") ||
      rawSrc.startsWith("https://")
    ) {
      handleOpenPhoto(rawSrc);
      return true;
    }

    const activeBook = book;
    if (
      activeBook?.archive &&
      typeof activeBook.archive.createUrl === "function"
    ) {
      try {
        const resolved = activeBook.path?.resolve
          ? activeBook.path.resolve(rawSrc)
          : rawSrc;
        void activeBook.archive
          .createUrl(resolved, { base64: false })
          .then((url: string) => {
            if (url) handleOpenPhoto(url);
          })
          .catch(() => { });
        return true;
      } catch {
        return false;
      }
    }

    return false;
  };
  openImageElementRef.current = openImageElement;

  const handleSurfaceClick = (params: SurfaceClickParams) => {
    if (highlightClickClaimedRef.current) {
      return;
    }
    if (Date.now() < suppressImageTapUntilRef.current) {
      return;
    }
    if (suppressNoteDismissClickRef.current) {
      suppressNoteDismissClickRef.current = false;
      clearPendingBarToggleTimer();
      return;
    }

    if (
      ttsBarOpenRef.current &&
      !ttsIsPlayingRef.current &&
      !ttsAudioUnlockedRef.current &&
      !pendingHighlight.current
    ) {
      unlockTtsAudioRef.current();
    }

    setTimeout(() => {
      if (
        isClosingRef.current ||
        highlightClickClaimedRef.current ||
        Date.now() < suppressImageTapUntilRef.current
      ) {
        return;
      }

      if (params.clickDoc) {
        const iframeWindow = params.clickDoc.defaultView;
        if (iframeWindow?.getSelection()?.toString().trim()) {
          clearPendingBarToggleTimer();
          return;
        }
        iframeWindow?.getSelection()?.removeAllRanges();
        (iframeWindow?.document?.activeElement as HTMLElement | null)?.blur?.();
      } else if (lastTapDocRef.current) {
        const lastDoc = lastTapDocRef.current;
        lastDoc.defaultView?.getSelection()?.removeAllRanges();
        (lastDoc.activeElement as HTMLElement | null)?.blur?.();
      }

      if (pendingHighlight.current || dismissedSelectionOnPointerRef.current) {
        clearPendingBarToggleTimer();
        clearPointerSelectionDismissTimer();
        dismissedSelectionOnPointerRef.current = false;
        closeContextUIRef.current();
        return;
      }

      const hadDeleteMenu = Boolean(deleteMenuRef.current);
      const hadFontMenu = Boolean(showFontMenuRef.current);

      setDeleteMenu(null);
      setContextCardAnchor(null);
      setShowFontMenu(false);

      if (hadDeleteMenu) {
        clearPendingBarToggleTimer();
        return;
      }

      const rawTarget = params.target as Node | null;
      const targetEl =
        rawTarget?.nodeType === 1
          ? (rawTarget as Element)
          : rawTarget?.parentElement;
      const linkEl = targetEl?.closest?.("a[href]") ?? null;
      const isLinkClick =
        Boolean(linkEl) && !isImageOnlyInternalLink(linkEl);
      if (isLinkClick) {
        clearPendingBarToggleTimer();
        return;
      }

      if (ttsBarOpenRef.current && !hadFontMenu && params.clickDoc) {
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        const scrollNow = getScrollOffsets(viewerRef.current, params.clickDoc);
        const scrollChangedSinceTouch =
          touchJustEnded &&
          (Math.abs(scrollNow.top - g.startScrollTop) > 2 ||
            Math.abs(scrollNow.left - g.startScrollLeft) > 2);
        const isHoldOrScroll = touchJustEnded
          ? g.movedOrScrolled ||
          scrollChangedSinceTouch ||
          g.lastTouchHoldMs > 320
          : g.pointerMoved || g.lastMouseHoldMs > 320;
        const isPrimaryButton =
          typeof params.button !== "number" || params.button === 0;
        const recentlySelected = Date.now() - lastSelectedAtRef.current < 400;

        if (
          isPrimaryButton &&
          !isHoldOrScroll &&
          !recentlySelected &&
          typeof params.clientX === "number" &&
          typeof params.clientY === "number"
        ) {
          if (
            jumpToSentenceAtPointRef.current(
              params.clickDoc,
              params.clientX,
              params.clientY,
            )
          ) {
            clearPendingBarToggleTimer();
            return;
          }
        }
      }

      const viewerWidth = viewerRef.current
        ? viewerRef.current.clientWidth
        : window.innerWidth;
      const clickX = Math.max(0, Math.min(viewerWidth, params.viewerRelativeX));
      const isPaginated = readingModeRef.current === "paginated";
      const edgeThreshold = isPaginated ? 0.18 : 0.01;
      const isLeftEdge = clickX < viewerWidth * edgeThreshold;
      const isRightEdge = clickX > viewerWidth * (1 - edgeThreshold);

      if (!isPaginated && (isLeftEdge || isRightEdge)) {
        clearPendingBarToggleTimer();
        if (ttsBarOpenRef.current) {
          pauseReadAloudRef.current(true);
        }
        markSyncExplicitNavigation();
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        if (isLeftEdge) {
          activeRenditionRef.current?.prev?.();
        } else {
          activeRenditionRef.current?.next?.();
        }
        return;
      }

      if (!params.isTouch && params.detail >= 2) {
        clearPendingBarToggleTimer();
        return;
      }

      if (params.isTouch) {
        clearPendingBarToggleTimer();
        if (isPaginated && (isLeftEdge || isRightEdge)) {
          onPaginatedTurnRef.current(isLeftEdge ? "prev" : "next");
        } else {
          setShowHeaderFooter((prev: boolean) => !prev);
        }
        return;
      }

      // Mouse on PC: wait briefly so double-clicking a word or image does not toggle bars or turn pages on click 1
      clearPendingBarToggleTimer();
      pendingBarToggleTimerRef.current = setTimeout(() => {
        pendingBarToggleTimerRef.current = null;
        if (
          isClosingRef.current ||
          highlightClickClaimedRef.current ||
          Date.now() < suppressImageTapUntilRef.current ||
          Date.now() - lastImageDblOpenedAtRef.current < 400 ||
          Date.now() - lastSelectedAtRef.current < 400 ||
          pendingHighlight.current ||
          deleteMenuRef.current ||
          isMouseDownRef.current
        ) {
          return;
        }
        const activeDoc = params.clickDoc || lastTapDocRef.current;
        const selText =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (selText) {
          return;
        }
        if (isPaginated && (isLeftEdge || isRightEdge)) {
          onPaginatedTurnRef.current(isLeftEdge ? "prev" : "next");
        } else {
          setShowHeaderFooter((prev: boolean) => !prev);
        }
      }, MOUSE_DBLCLICK_GUARD_MS);
    }, 0);
  };
  handleSurfaceClickRef.current = handleSurfaceClick;

  return {
    handleOpenPhoto,
    openImageElement,
    handleSurfaceClick,
  };
}
