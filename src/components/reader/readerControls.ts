import type { HighlightColor } from "../../utils/highlightColors";
import type { ReadingMode } from "./readerUtils";

import localforage from "localforage";
import { HIGHLIGHT_COLOR_CONFIG, HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY, reorderHighlightColors } from "../../utils/highlightColors";
import { captureReadingAnchor } from "./readerPositionAnchor";
import { clearHeldImageState, copyTextToClipboard, stopImageScrollMomentum } from "./readerDomUtils";
import { getDictionarySnapshot, initDictionary, lookupDictionaryWord } from "../../dictionary/store";
import { getToggledLightDarkTheme } from "../../theme";
import { openExternalUrl } from "../../platform";
import { touchSettingsMeta } from "../../utils/sync";
export function createReaderControls(deps: Record<string, any>) {
  const {
    activeContentsRef,
    activeRenditionRef,
    anchorCaptureTimerRef,
    backwardsOnlyRef,
    backwardsOnlyUserChangedRef,
    beginExplicitNavigation,
    clearAnchorTimers,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearSelectionAndMenusForSync,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    closeContextUI,
    closeReadAloud,
    colorNoticeTimerRef,
    colorOrder,
    dictionaryPromptQuery,
    dismissedSelectionOnPointerRef,
    displayCfi,
    endExplicitNavigation,
    flushClosingPercentage,
    flushTrailingReadingTimeBeforeOverlay,
    fontSizeRef,
    getCurrentCfi,
    getEpubContainerScrollLeft,
    handleChangeHighlightColor,
    handleCloseRef,
    hasCompletedInitialDisplayRef,
    hasUserInputRef,
    heldImageRef,
    highlightColorHintSeenRef,
    imageJsScrollRef,
    isClosingRef,
    isRestoringAnchorRef,
    lastKnownCfiRef,
    liveAnchorRef,
    lookupCfiRef,
    lookupScrollLeftRef,
    onClose,
    onHighlightColorOrderChange,
    onThemeChange,
    overlayCfiRef,
    overlayInputFocusedRef,
    overlayScrollLeftRef,
    pauseReadAloud,
    pendingRestoreAnchorRef,
    readingMode,
    readingModeRef,
    readingModeUserChangedRef,
    rendition,
    reopenCfiRef,
    resetChapterOverscroll,
    resetReadAloud,
    restoreTimerRef,
    resumeActiveReadingTimer,
    returnOriginCfi,
    scheduleCfiRestore,
    scrollAnimTargetRef,
    selectedDarkTheme,
    selectedLightTheme,
    selectionText,
    sessionAnchorRef,
    setBackwardsOnly,
    setColorNotice,
    setDefinitionResult,
    setDictionaryPromptQuery,
    setFontSize,
    setReadingMode,
    setReturnOriginCfi,
    setSearchQuery,
    setShowFontMenu,
    setShowHeaderFooter,
    setShowHighlightColorInfo,
    setShowSearch,
    setShowSidebar,
    setTheme,
    skipNextReadingTrackRef,
    theme,
    toggleThemeRef,
    ttsBarOpenRef,
    viewerRef,
  } = deps;
  const changeFontSize = (delta: number) => {
    const prev = fontSizeRef.current;
    const next = Math.min(300, Math.max(50, prev + delta));
    if (next === prev) return;

    if (
      hasCompletedInitialDisplayRef.current &&
      !isRestoringAnchorRef.current
    ) {
      if (anchorCaptureTimerRef.current) {
        clearTimeout(anchorCaptureTimerRef.current);
        anchorCaptureTimerRef.current = null;
      }
      const baseAnchor =
        sessionAnchorRef.current ||
        captureReadingAnchor(
          viewerRef.current,
          activeContentsRef.current,
          activeRenditionRef.current,
          readingModeRef.current,
        ) ||
        liveAnchorRef.current;
      if (baseAnchor) {
        sessionAnchorRef.current = baseAnchor;
        liveAnchorRef.current = baseAnchor;
        pendingRestoreAnchorRef.current = baseAnchor;
      }
    }
    if (hasCompletedInitialDisplayRef.current) {
      isRestoringAnchorRef.current = true;
    }

    fontSizeRef.current = next;
    setFontSize(next);
    void localforage.setItem("reader-font-size", next);
  };

  const toggleLightDarkTheme = () => {
    const nextTheme = getToggledLightDarkTheme(
      theme,
      selectedLightTheme,
      selectedDarkTheme,
    );
    setTheme(nextTheme);
    onThemeChange?.(nextTheme);
    void localforage.setItem("reader-theme", nextTheme);
    void touchSettingsMeta("theme");
  };
  toggleThemeRef.current = toggleLightDarkTheme;

  const handleChangeReadingMode = (nextMode: ReadingMode) => {
    if (nextMode === readingMode) return;
    readingModeUserChangedRef.current = true;
    clearPendingBarToggleTimer();
    clearSelectionAndMenusForSync();
    if (ttsBarOpenRef.current) {
      resetReadAloud();
    }
    flushTrailingReadingTimeBeforeOverlay();
    const cfi =
      sessionAnchorRef.current?.cfi ||
      captureReadingAnchor(
        viewerRef.current,
        activeContentsRef.current,
        activeRenditionRef.current,
        readingModeRef.current,
      )?.cfi ||
      getCurrentCfi() ||
      lastKnownCfiRef.current;
    if (cfi) {
      reopenCfiRef.current = cfi;
    }
    setShowFontMenu(false);
    setShowHeaderFooter(false);
    readingModeRef.current = nextMode;
    setReadingMode(nextMode);
    void localforage.setItem("reader-reading-mode", nextMode);
  };

  const openOverlayWithCfi = (setOverlayOpen: (open: boolean) => void) => {
    closeContextUI();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    clearPendingBarToggleTimer();
    stopImageScrollMomentum(imageJsScrollRef.current);
    clearHeldImageState(heldImageRef);
    resetChapterOverscroll();
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    flushTrailingReadingTimeBeforeOverlay();
    overlayCfiRef.current = getCurrentCfi();
    overlayScrollLeftRef.current =
      readingModeRef.current === "paginated"
        ? getEpubContainerScrollLeft()
        : null;
    overlayInputFocusedRef.current = false;
    setOverlayOpen(true);
    setShowHeaderFooter(false);
  };

  const handleClose = async () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    clearAnchorTimers();
    clearPendingBarToggleTimer();
    closeContextUI();
    stopImageScrollMomentum(imageJsScrollRef.current);
    clearHeldImageState(heldImageRef);
    closeReadAloud();
    try {
      await flushClosingPercentage();
    } catch (err) {
      console.error("Failed to record closing reading percentage:", err);
    } finally {
      onClose();
    }
  };
  handleCloseRef.current = handleClose;

  const openGoogleDictionarySearch = (query: string) => {
    lookupCfiRef.current = getCurrentCfi();
    lookupScrollLeftRef.current =
      readingModeRef.current === "paginated"
        ? getEpubContainerScrollLeft()
        : null;
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent("define " + query)}`;
    void openExternalUrl(searchUrl, theme);
    closeContextUI();
  };

  const completeSingleWordDictionaryLookup = async (
    query: string,
    allowPrompt: boolean,
  ) => {
    await initDictionary();
    const dictionary = getDictionarySnapshot();
    if (dictionary.installed) {
      const result = await lookupDictionaryWord(query);
      if (result) {
        closeContextUI();
        setDictionaryPromptQuery(null);
        setDefinitionResult(result);
        return;
      }
      openGoogleDictionarySearch(query);
      return;
    }
    if (!allowPrompt || dictionary.promptSeen) {
      openGoogleDictionarySearch(query);
      return;
    }
    closeContextUI();
    setDictionaryPromptQuery(query);
  };

  const handleDictionaryLookup = (forceOnline: boolean) => {
    const query = selectionText.replace(/\s+/g, " ").trim();
    if (!query) return;
    if (forceOnline || /\s/.test(query)) {
      openGoogleDictionarySearch(query);
      return;
    }
    void completeSingleWordDictionaryLookup(query, true);
  };

  const handleDefinitionModalLookup = (
    rawQuery: string,
    forceOnline: boolean,
  ) => {
    const query = rawQuery.replace(/\s+/g, " ").trim();
    if (!query) return;
    if (forceOnline || /\s/.test(query)) {
      openGoogleDictionarySearch(query);
      return;
    }
    void completeSingleWordDictionaryLookup(query, true);
  };

  const showColorNotice = (message: string) => {
    if (colorNoticeTimerRef.current) {
      clearTimeout(colorNoticeTimerRef.current);
    }
    setColorNotice(message);
    colorNoticeTimerRef.current = setTimeout(() => {
      colorNoticeTimerRef.current = null;
      setColorNotice(null);
    }, 3600);
  };

  const dismissColorNotice = () => {
    if (colorNoticeTimerRef.current) {
      clearTimeout(colorNoticeTimerRef.current);
      colorNoticeTimerRef.current = null;
    }
    setColorNotice(null);
  };

  const handleChangeHighlightColorWithHint = (
    cfi: string,
    color: HighlightColor,
  ) => {
    void handleChangeHighlightColor(cfi, color);
    if (!highlightColorHintSeenRef.current) {
      highlightColorHintSeenRef.current = true;
      void localforage
        .setItem(HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY, true)
        .catch(() => {});
      setShowHighlightColorInfo(true);
    }
  };

  const handleReorderHighlightColors = (
    fromIndex: number,
    toIndex: number,
  ) => {
    const nextOrder = reorderHighlightColors(colorOrder, fromIndex, toIndex);
    if (
      nextOrder.length === colorOrder.length &&
      nextOrder.every((color: HighlightColor, index: number) => color === colorOrder[index])
    ) {
      return;
    }
    onHighlightColorOrderChange?.(nextOrder);
    if (nextOrder[0] !== colorOrder[0]) {
      showColorNotice(
        `Default color changed to ${HIGHLIGHT_COLOR_CONFIG[nextOrder[0]].label} color`,
      );
    }
  };

  const handleDictionaryPromptDownloaded = () => {
    const query = dictionaryPromptQuery;
    setDictionaryPromptQuery(null);
    if (query) void completeSingleWordDictionaryLookup(query, false);
  };

  const handleDictionaryPromptDeclined = () => {
    const query = dictionaryPromptQuery;
    setDictionaryPromptQuery(null);
    if (query) openGoogleDictionarySearch(query);
  };

  const handleDictionaryPromptCancel = () => {
    setDictionaryPromptQuery(null);
  };

  const handleCopySelection = async (): Promise<boolean> => {
    if (!selectionText) return false;
    return copyTextToClipboard(selectionText);
  };

  const toggleBackwardsOnly = () => {
    backwardsOnlyUserChangedRef.current = true;
    const next = !backwardsOnlyRef.current;
    backwardsOnlyRef.current = next;
    setBackwardsOnly(next);
    void localforage.setItem("reader-search-backwards-only", next);
  };

  const handleSearchSelection = () => {
    const selected = selectionText.replace(/\s+/g, " ").trim();
    openOverlayWithCfi(setShowSearch);
    if (selected) {
      setSearchQuery(selected);
      closeContextUI();
    }
  };

  const handleSelectSearchResult = async (cfi: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    const startRelocatedCount = beginExplicitNavigation();
    const hadInputFocus = overlayInputFocusedRef.current;
    const originCfi =
      overlayCfiRef.current || getCurrentCfi() || lastKnownCfiRef.current;
    overlayCfiRef.current = null;
    overlayScrollLeftRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    resumeActiveReadingTimer();
    setShowSearch(false);
    if (originCfi) {
      setReturnOriginCfi((prev: string | null) => prev ?? originCfi);
    }
    try {
      await displayCfi(cfi);
      if (hadInputFocus) {
        scheduleCfiRestore(cfi);
      }
    } finally {
      endExplicitNavigation(startRelocatedCount);
    }
  };

  const handleSelectTocItem = async (href: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    const startRelocatedCount = beginExplicitNavigation();
    const originCfi =
      overlayCfiRef.current || getCurrentCfi() || lastKnownCfiRef.current;
    overlayCfiRef.current = null;
    overlayScrollLeftRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    scrollAnimTargetRef.current = null;
    stopImageScrollMomentum(imageJsScrollRef.current);
    skipNextReadingTrackRef.current = true;
    resumeActiveReadingTimer();
    if (originCfi) {
      setReturnOriginCfi((prev: string | null) => prev ?? originCfi);
    }
    setShowSidebar(false);
    setShowHeaderFooter(false);
    try {
      await rendition?.display?.(href);
    } finally {
      endExplicitNavigation(startRelocatedCount);
    }
  };

  const handleSelectHighlight = async (cfi: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    const startRelocatedCount = beginExplicitNavigation();
    const hadInputFocus = overlayInputFocusedRef.current;
    const originCfi =
      overlayCfiRef.current || getCurrentCfi() || lastKnownCfiRef.current;
    overlayCfiRef.current = null;
    overlayScrollLeftRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    resumeActiveReadingTimer();
    setShowSidebar(false);
    if (originCfi) {
      setReturnOriginCfi((prev: string | null) => prev ?? originCfi);
    }
    try {
      await displayCfi(cfi);
      if (hadInputFocus) {
        scheduleCfiRestore(cfi);
      }
    } finally {
      endExplicitNavigation(startRelocatedCount);
    }
  };

  const handleReturnToOriginalPosition = async () => {
    const targetCfi = returnOriginCfi;
    if (!targetCfi || !rendition || isClosingRef.current) return;
    const startRelocatedCount = beginExplicitNavigation();
    setReturnOriginCfi(null);
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    closeContextUI();
    setShowFontMenu(false);
    hasUserInputRef.current = true;
    resumeActiveReadingTimer();
    try {
      await displayCfi(targetCfi);
    } finally {
      endExplicitNavigation(startRelocatedCount);
    }
  };

  const handleDismissReturnPosition = () => {
    setReturnOriginCfi(null);
  };

  return {
    changeFontSize,
    toggleLightDarkTheme,
    handleChangeReadingMode,
    openOverlayWithCfi,
    handleClose,
    openGoogleDictionarySearch,
    completeSingleWordDictionaryLookup,
    handleDictionaryLookup,
    handleDefinitionModalLookup,
    showColorNotice,
    dismissColorNotice,
    handleChangeHighlightColorWithHint,
    handleReorderHighlightColors,
    handleDictionaryPromptDownloaded,
    handleDictionaryPromptDeclined,
    handleDictionaryPromptCancel,
    handleCopySelection,
    toggleBackwardsOnly,
    handleSearchSelection,
    handleSelectSearchResult,
    handleSelectTocItem,
    handleSelectHighlight,
    handleReturnToOriginalPosition,
    handleDismissReturnPosition,
  };
}
