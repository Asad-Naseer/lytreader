import type { Book, ReaderSyncUpdate } from "../App";
import { useRef, useEffect, useCallback } from "react";
import {
  type HighlightColor,
} from "../utils/highlightColors";
import type {
  SelectionPageTurnAvailability,
  SelectionPageTurnResult,
} from "./reader/readerUtils";
import { useReadAloud } from "./reader/useReadAloud";
import { runReaderBookInitialization } from "./reader/readerBookInitialization";
import { createReaderControls } from "./reader/readerControls";
import { createReaderGestureHandlers } from "./reader/readerGestureHandlers";
import { useReaderChromeEffects } from "./reader/useReaderChromeEffects";
import { useReaderCore } from "./reader/useReaderCore";
import ReaderView from "./reader/ReaderView";
import {
  runReaderLoadSavedSettings,
  runReaderFontSizeEffect,
  runReaderThemeEffect,
  runReaderAlignmentEffect,
  runReaderRestoreExternalEffect,
} from "./reader/readerEffects";
import {
  getEpubContainer,
  stopImageScrollMomentum,
} from "./reader/readerDomUtils";
import { useChapterOverscroll } from "./reader/useChapterOverscroll";
import { useHighlights } from "./reader/useHighlights";
import { useReadingStats } from "./reader/useReadingStats";
import { useReaderSync } from "./reader/useReaderSync";
import { useReaderNavigation } from "./reader/useReaderNavigation";
import type {
  DarkShelfTheme,
  LightShelfTheme,
  ShelfTheme,
} from "../theme";

interface readerProps {
  bookData: Book;
  onClose: () => void;
  onRegisterClose?: (closeFn: (() => Promise<void> | void) | null) => void;
  syncUpdate?: ReaderSyncUpdate | null;
  showKeybinds?: boolean;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
  initialTheme?: ShelfTheme;
  selectedLightTheme?: LightShelfTheme;
  selectedDarkTheme?: DarkShelfTheme;
  highlightColorOrder?: HighlightColor[];
  onThemeChange?: (theme: ShelfTheme) => void;
  onHighlightColorOrderChange?: (order: HighlightColor[]) => void;
}


export default function Reader({
  bookData,
  onClose,
  onRegisterClose,
  syncUpdate,
  showKeybinds = false,
  onOpenKeybinds,
  onCloseKeybinds,
  initialTheme,
  selectedLightTheme = "light",
  selectedDarkTheme = "dark",
  highlightColorOrder,
  onThemeChange,
  onHighlightColorOrderChange,
}: readerProps) {
  const core = useReaderCore({
    bookData,
    initialTheme,
    highlightColorOrder,
    showKeybinds,
    onOpenKeybinds,
    onCloseKeybinds,
  });
  const {
    activeContentsRef,
    activeRenditionRef,
    backwardsOnly,
    backwardsOnlyRef,
    backwardsOnlyUserChangedRef,
    book,
    canTurnPaginatedPageWithinChapterRef,
    clearAnchorTimers,
    clearPendingBarToggleTimer,
    colorNotice,
    colorNoticeTimerRef,
    colorOrder,
    currentChapter,
    currentChapterHref,
    currentPercentage,
    definitionResult,
    dictionaryPromptQuery,
    fontSize,
    fontSizeRef,
    getCurrentCfi,
    getEpubContainerScrollLeft,
    handleCloseRef,
    handleSurfaceClickRef,
    hasCompletedInitialDisplayRef,
    hasInitialSavedProgressRef,
    hasUserInputRef,
    heldImageRef,
    highlightColorHintSeenRef,
    imageJsScrollRef,
    isApplyingSyncProgressRef,
    isClosingRef,
    isDoublePage,
    isLight,
    lastKnownCfiRef,
    locationsPromiseRef,
    lookupCfiRef,
    markSyncExplicitNavigation,
    noteModalRef,
    onCloseKeybindsRef,
    onOpenKeybindsRef,
    openedImageBlobUrlsRef,
    overlayCfiRef,
    overlayInputFocusedRef,
    overlayScrollLeftRef,
    pageInfo,
    pendingBarToggleTimerRef,
    photoViewerUrl,
    readerContainerRef,
    readerViewportRef,
    readingMode,
    readingModeLoaded,
    readingModeRef,
    readingModeUserChangedRef,
    rendition,
    restoreTimerRef,
    returnOriginCfi,
    scrollAnimTargetRef,
    searchQuery,
    setBackwardsOnly,
    setDefinitionResult,
    setFontSize,
    setPhotoViewerUrl,
    setReadingMode,
    setReadingModeLoaded,
    setSearchQuery,
    setShowFontMenu,
    setShowHeaderFooter,
    setShowHighlightColorInfo,
    setShowSearch,
    setShowSidebar,
    setSidebarTab,
    setTheme,
    setTtsBarRect,
    setTtsPlayerPosition,
    showFontMenu,
    showHeaderFooter,
    showHighlightColorInfo,
    showKeybindsRef,
    showSearch,
    showSearchRef,
    showSidebar,
    showSidebarRef,
    sidebarTab,
    suppressNoteDismissClickRef,
    theme,
    toc,
    toggleThemeRef,
    ttsBarRect,
    ttsPlayerPosition,
    turnPaginatedPageWithinChapterRef,
    viewerRef,
  } = core;

  // Read Aloud (Piper TTS)
  const {
    ttsBarOpen,
    ttsIsPlaying,
    ttsStage,
    ttsDownloadPercent,
    ttsSpeed,
    ttsError,
    ttsHighlightVersion,
    setTtsError,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    ttsAudioUnlockedRef,
    ttsBookTitleRef,
    ttsToggleRef,
    ttsStepRef,
    jumpToSentenceAtPointRef,
    getActiveReaderDoc,
    getActiveSentenceRects,
    unlockTtsAudio,
    pauseReadAloud,
    closeReadAloud,
    resetReadAloud,
    refreshTtsHighlight,
    handleOpenReadAloud,
    handleToggleTtsPlayPause,
    handleStepTtsSentence,
    cycleTtsSpeed,
  } = useReadAloud({
    book,
    rendition,
    viewerRef,
    activeContentsRef,
    theme,
    fontSize,
    readingMode,
    currentChapter,
    isClosingRef,
    hasUserInputRef,
    scrollAnimTargetRef,
    onOpenPlayer: () => {
      setShowFontMenu(false);
      setShowHeaderFooter(false);
    },
  });

  const pauseReadAloudRef = useRef(pauseReadAloud);
  pauseReadAloudRef.current = pauseReadAloud;
  const unlockTtsAudioRef = useRef(unlockTtsAudio);
  unlockTtsAudioRef.current = unlockTtsAudio;
  const getActiveReaderDocRef = useRef(getActiveReaderDoc);
  getActiveReaderDocRef.current = getActiveReaderDoc;
  const refreshTtsHighlightRef = useRef(refreshTtsHighlight);
  refreshTtsHighlightRef.current = refreshTtsHighlight;

  useEffect(() => {
    if (!ttsBarOpen) {
      setTtsPlayerPosition(null);
    }
  }, [ttsBarOpen]);

  // Active reading WPM, time & daily progress tracking
  const {
    skipNextReadingTrackRef,
    hasUserMovedRef,
    restoreIgnoreCfiRef,
    resumeActiveReadingTimer,
    flushTrailingReadingTimeBeforeOverlay,
    flushClosingPercentage,
    resetReadingStats,
    initReadingAnchor,
    captureRelocationDelta,
    recordRelocatedStats,
  } = useReadingStats({
    bookId: bookData.id,
    book,
    rendition,
    overlayCfiRef,
    isClosingRef,
    hasCompletedInitialDisplayRef,
    isApplyingSyncProgressRef,
    hasUserInputRef,
    lastKnownCfiRef,
    getCurrentCfi,
  });

  const displayCfi = async (cfi: string) => {
    if (!rendition) return;
    skipNextReadingTrackRef.current = true;
    scrollAnimTargetRef.current = null;
    stopImageScrollMomentum(imageJsScrollRef.current);
    await rendition.display(cfi);
    await rendition.display(cfi);
  };

  const scheduleCfiRestore = (cfi: string | null) => {
    if (!cfi || !rendition) return;
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = setTimeout(() => {
      restoreTimerRef.current = null;
      void displayCfi(cfi);
    }, 250);
  };

  const closeOverlayAndRestore = (setOverlayOpen: (open: boolean) => void) => {
    const cfi = overlayCfiRef.current;
    const savedScrollLeft = overlayScrollLeftRef.current;
    overlayCfiRef.current = null;
    overlayScrollLeftRef.current = null;
    overlayInputFocusedRef.current = false;
    if (!hasUserMovedRef.current && cfi) {
      restoreIgnoreCfiRef.current = cfi;
    }
    setOverlayOpen(false);
    resumeActiveReadingTimer();

    if (readingModeRef.current === "paginated") {
      if (savedScrollLeft !== null) {
        const currentScrollLeft = getEpubContainerScrollLeft();
        if (
          currentScrollLeft !== null &&
          Math.abs(currentScrollLeft - savedScrollLeft) > 2
        ) {
          const epubContainer = getEpubContainer(viewerRef.current);
          if (epubContainer) {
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
        }
      }
      return;
    }

    scheduleCfiRestore(cfi);
  };

  // Selection, highlights, colors & notes modal
  const {
    selectionText,
    setSelectionText,
    selectionGeometry,
    selectionHighlightColor,
    selectionEdgeTurnIndicator,
    selectionHandlesHidden,
    isHighlightModified,
    clearCustomSelection,
    hasCustomSelection,
    promoteTouchSelection,
    startTouchSelectionDragFromRange,
    moveTouchSelectionDrag,
    endTouchSelectionDrag,
    cancelTouchSelectionDrag,
    updateNativeMouseSelectionDrag,
    finishMouseSelectionDrag,
    isTouchSelectionDragActive,
    isCustomSelectionDragActive,
    abandonHighlightPreview,
    beginSelectionHandleDrag,
    moveSelectionHandleDrag,
    endSelectionHandleDrag,
    pauseSelectionEdgeAutoTurn,
    highlightsList,
    notedHighlights,
    highlightsSearch,
    setHighlightsSearch,
    deleteMenu,
    setDeleteMenu,
    deleteMenuRef,
    noteModal,
    contextCardAnchor,
    setContextCardAnchor,
    pendingHighlight,
    lastTapViewportRef,
    highlightGestureRef,
    highlightClickClaimedRef,
    lastTapDocRef,
    lastSelectedAtRef,
    isMouseDownRef,
    isTouchSelectingRef,
    pendingSelectionRef,
    committedSelectionCfiRef,
    lastSelectionChangeAtRef,
    dismissedSelectionOnPointerRef,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    clearPointerSelectionDismissTimer,
    scheduleSelectionEmptyCleanup,
    schedulePointerSelectionDismissReset,
    scheduleSelectionCommit,
    syncHighlightsOnRendition,
    handleRemoveHighlight,
    handleChangeHighlightColor,
    handleOpenNoteModal,
    handleSaveHighlightNote,
    closeNoteModal,
    closeNoteModalRef,
    closeContextUI,
    closeContextUIRef,
    handleFinalizePendingHighlight,
    clearSelectionAndMenusForSync,
    resetHighlightsForNewBook,
  } = useHighlights({
    bookId: bookData.id,
    book,
    rendition,
    toc,
    locationsPromiseRef,
    viewerRef,
    readerViewportRef,
    activeContentsRef,
    readingModeRef,
    turnPaginatedPageWithinChapterRef,
    canTurnPaginatedPageWithinChapterRef,
    showSidebar,
    sidebarTab,
    highlightColorOrder: colorOrder,
    clearPendingBarToggleTimer,
    noteModalRef,
    onPrepareNoteOverlay: () => {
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
      setShowHeaderFooter(false);
    },
    onCloseNoteOverlay: (closeFn) => {
      closeOverlayAndRestore(closeFn);
    },
  });

  useEffect(() => {
    if (!ttsBarOpen || showSidebar || showSearch || noteModal) {
      setTtsBarRect(null);
    }
  }, [ttsBarOpen, showSidebar, showSearch, noteModal]);

  const handleOpenNoteModalRef = useRef(handleOpenNoteModal);
  handleOpenNoteModalRef.current = handleOpenNoteModal;
  const openHighlightNoteModal = useCallback((cfi: string) => {
    void handleOpenNoteModalRef.current(cfi);
  }, []);

  // Live Dropbox sync updates & toast notice
  const {
    syncNotice,
    dismissSyncNotice,
    showReaderSyncNotice,
    formatUpdatedItemsMessage,
    pendingSyncUpdateRef,
    syncAppliedThemeRef,
    applySyncUpdate,
    resetSyncForNewBook,
  } = useReaderSync({
    bookId: bookData.id,
    rendition,
    syncUpdate,
    activeRenditionRef,
    isClosingRef,
    setTheme,
    syncHighlightsOnRendition,
    clearSelectionAndMenusForSync,
    ttsBarOpenRef,
    pauseReadAloudRef,
    restoreTimerRef,
    restoreIgnoreCfiRef,
    scrollAnimTargetRef,
    skipNextReadingTrackRef,
    overlayCfiRef,
    lookupCfiRef,
    hasCompletedInitialDisplayRef,
    hasInitialSavedProgressRef,
    hasUserInputRef,
    lastKnownCfiRef,
    isApplyingSyncProgressRef,
    initReadingAnchor,
  });

  // Chapter boundary overscroll pull indicator & triggering (scrolled mode)
  const {
    chapterOverscroll,
    chapterOverscrollRef,
    resetChapterOverscroll,
    resetChapterOverscrollRef,
    handleBoundaryWheelRef,
    handleBoundaryTouchStartRef,
    handleBoundaryTouchMoveRef,
    handleBoundaryTouchEndRef,
  } = useChapterOverscroll({
    book,
    readingModeRef,
    viewerRef,
    activeContentsRef,
    activeRenditionRef,
    heldImageRef,
    showSearchRef,
    showSidebarRef,
    noteModalRef,
    showKeybindsRef,
    pendingHighlight,
    deleteMenuRef,
    scrollAnimTargetRef,
    ttsBarOpenRef,
    pauseReadAloudRef,
    hasUserInputRef,
    clearPendingBarToggleTimer,
  });

  const turnPaginatedPage = (dir: "prev" | "next"): Promise<unknown> | undefined => {
    if (ttsBarOpenRef.current) {
      pauseReadAloudRef.current(true);
    }
    markSyncExplicitNavigation();
    hasUserInputRef.current = true;
    scrollAnimTargetRef.current = null;
    if (dir === "next") {
      return activeRenditionRef.current?.next?.();
    }
    return activeRenditionRef.current?.prev?.();
  };
  const onPaginatedTurnRef = useRef(turnPaginatedPage);
  onPaginatedTurnRef.current = turnPaginatedPage;

  const getPaginatedPageTurnAvailability = (
    dir: "prev" | "next",
  ): SelectionPageTurnAvailability => {
    if (readingModeRef.current !== "paginated") return "unavailable";
    const currentRendition = activeRenditionRef.current;
    if (!currentRendition) return "unavailable";
    let location: any = null;
    try {
      location = currentRendition.currentLocation?.();
    } catch {
      location = null;
    }
    const startDisplayed = location?.start?.displayed;
    const endDisplayed = location?.end?.displayed;
    const startPage = Number(startDisplayed?.page);
    const endPage = Number(endDisplayed?.page);
    const total = Number(endDisplayed?.total ?? startDisplayed?.total);
    if (
      !Number.isFinite(startPage) ||
      !Number.isFinite(endPage) ||
      !Number.isFinite(total) ||
      total <= 0
    ) {
      return "unavailable";
    }
    if (dir === "next" && endPage >= total) return "boundary";
    if (dir === "prev" && startPage <= 1) return "boundary";
    return "available";
  };
  const canTurnPaginatedPageWithinChapter = (dir: "prev" | "next") =>
    getPaginatedPageTurnAvailability(dir) === "available";
  const turnPaginatedPageWithinChapter = async (
    dir: "prev" | "next",
  ): Promise<SelectionPageTurnResult> => {
    const availability = getPaginatedPageTurnAvailability(dir);
    if (availability !== "available") return availability;

    const turnResult = turnPaginatedPage(dir);
    try {
      if (turnResult && typeof turnResult.then === "function") {
        await turnResult;
      }
    } catch {
      return "unavailable";
    }
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
    return "turned";
  };
  turnPaginatedPageWithinChapterRef.current =
    turnPaginatedPageWithinChapter;
  canTurnPaginatedPageWithinChapterRef.current =
    canTurnPaginatedPageWithinChapter;

  const closeSearchOverlayRef = useRef(() =>
    closeOverlayAndRestore(setShowSearch),
  );
  closeSearchOverlayRef.current = () => closeOverlayAndRestore(setShowSearch);
  const closeSidebarOverlayRef = useRef(() =>
    closeOverlayAndRestore(setShowSidebar),
  );
  closeSidebarOverlayRef.current = () => closeOverlayAndRestore(setShowSidebar);

  // Keyboard shortcuts, A/S smooth scroll & rendition click
  useReaderNavigation({
    rendition,
    readingModeRef,
    viewerRef,
    activeContentsRef,
    scrollAnimTargetRef,
    highlightGestureRef,
    hasUserInputRef,
    showKeybindsRef,
    onOpenKeybindsRef,
    onCloseKeybindsRef,
    noteModalRef,
    closeNoteModalRef,
    showSearchRef,
    closeSearchOverlayRef,
    showSidebarRef,
    closeSidebarOverlayRef,
    handleCloseRef,
    toggleThemeRef,
    ttsBarOpenRef,
    ttsToggleRef,
    ttsStepRef,
    pauseReadAloudRef,
    getActiveReaderDocRef,
    handleSurfaceClickRef,
  });

  useReaderChromeEffects({
    showSearch,
    closeSearchOverlayRef,
    showSidebar,
    closeSidebarOverlayRef,
    noteModal,
    closeNoteModalRef,
    contextCardAnchor,
    selectionText,
    deleteMenu,
    showFontMenu,
    closeContextUIRef,
    setShowFontMenu,
    highlightColorHintSeenRef,
    colorNoticeTimerRef,
    onRegisterClose,
    handleCloseRef,
    clearAnchorTimers,
    pendingBarToggleTimerRef,
    openedImageBlobUrlsRef,
  });

  // Load saved local font size, reading mode, and search settings on initial mount
  useEffect(() => {
    return runReaderLoadSavedSettings({
      backwardsOnlyRef,
      backwardsOnlyUserChangedRef,
      fontSizeRef,
      readingModeRef,
      readingModeUserChangedRef,
      setBackwardsOnly,
      setFontSize,
      setReadingMode,
      setReadingModeLoaded,
    });
  }, []);

  const {
    handleOpenPhoto,
  } = createReaderGestureHandlers({
    ...core,
    clearPointerSelectionDismissTimer,
    closeContextUIRef,
    deleteMenuRef,
    dismissedSelectionOnPointerRef,
    highlightClickClaimedRef,
    highlightGestureRef,
    isMouseDownRef,
    jumpToSentenceAtPointRef,
    lastSelectedAtRef,
    lastTapDocRef,
    onPaginatedTurnRef,
    pauseReadAloudRef,
    pendingHighlight,
    setContextCardAnchor,
    setDeleteMenu,
    ttsAudioUnlockedRef,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    unlockTtsAudioRef,
  });

  // Initialize book & rendition
  useEffect(() => {
    return runReaderBookInitialization({
      ...core,
      abandonHighlightPreview,
      applySyncUpdate,
      bookData,
      cancelTouchSelectionDrag,
      captureRelocationDelta,
      chapterOverscrollRef,
      clearCustomSelection,
      clearPointerSelectionDismissTimer,
      clearSelectionCommitTimer,
      clearSelectionEmptyTimer,
      committedSelectionCfiRef,
      deleteMenuRef,
      dismissedSelectionOnPointerRef,
      endTouchSelectionDrag,
      finishMouseSelectionDrag,
      formatUpdatedItemsMessage,
      handleBoundaryTouchEndRef,
      handleBoundaryTouchMoveRef,
      handleBoundaryTouchStartRef,
      handleBoundaryWheelRef,
      hasCustomSelection,
      highlightGestureRef,
      initReadingAnchor,
      isCustomSelectionDragActive,
      isMouseDownRef,
      isTouchSelectingRef,
      isTouchSelectionDragActive,
      lastSelectionChangeAtRef,
      lastTapDocRef,
      lastTapViewportRef,
      moveTouchSelectionDrag,
      onPaginatedTurnRef,
      pendingHighlight,
      pendingSelectionRef,
      pendingSyncUpdateRef,
      promoteTouchSelection,
      recordRelocatedStats,
      refreshTtsHighlightRef,
      resetChapterOverscrollRef,
      resetHighlightsForNewBook,
      resetReadAloud,
      resetReadingStats,
      resetSyncForNewBook,
      schedulePointerSelectionDismissReset,
      scheduleSelectionCommit,
      scheduleSelectionEmptyCleanup,
      setContextCardAnchor,
      setDeleteMenu,
      setSelectionText,
      showReaderSyncNotice,
      skipNextReadingTrackRef,
      startTouchSelectionDragFromRange,
      syncAppliedThemeRef,
      syncHighlightsOnRendition,
      ttsBarOpenRef,
      ttsBookTitleRef,
      updateNativeMouseSelectionDrag,
    });
  }, [bookData, readingMode, readingModeLoaded]);

  // Apply font size whenever it changes and keep the exact reading anchor pinned
  useEffect(() => {
    return runReaderFontSizeEffect({
      ...core,
      refreshTtsHighlightRef,
      skipNextReadingTrackRef,
      ttsBarOpenRef,
    });
  }, [fontSize, rendition]);

  // Apply theme across rendered views
  useEffect(() => {
    return runReaderThemeEffect(core);
  }, [theme, rendition]);

  // Apply default justification alignment across rendered views
  useEffect(() => {
    return runReaderAlignmentEffect(core);
  }, [rendition]);

  // Restore position when returning from external dictionary/photo tab
  useEffect(() => {
    return runReaderRestoreExternalEffect({
      ...core,
      scheduleCfiRestore,
    });
  }, [rendition]);

  const {
    changeFontSize,
    toggleLightDarkTheme,
    handleChangeReadingMode,
    openOverlayWithCfi,
    handleClose,
    handleDictionaryLookup,
    handleDefinitionModalLookup,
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
  } = createReaderControls({
    ...core,
    clearPointerSelectionDismissTimer,
    clearSelectionAndMenusForSync,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    closeContextUI,
    closeReadAloud,
    dismissedSelectionOnPointerRef,
    displayCfi,
    flushClosingPercentage,
    flushTrailingReadingTimeBeforeOverlay,
    handleChangeHighlightColor,
    onClose,
    onHighlightColorOrderChange,
    onThemeChange,
    pauseReadAloud,
    resetChapterOverscroll,
    resetReadAloud,
    resumeActiveReadingTimer,
    scheduleCfiRestore,
    selectedDarkTheme,
    selectedLightTheme,
    selectionText,
    skipNextReadingTrackRef,
    ttsBarOpenRef,
  });

  const readerViewProps = {
    backwardsOnly,
    beginSelectionHandleDrag,
    book,
    bookData,
    changeFontSize,
    chapterOverscroll,
    closeContextUI,
    closeNoteModal,
    closeOverlayAndRestore,
    closeReadAloud,
    colorNotice,
    colorOrder,
    contextCardAnchor,
    currentChapter,
    currentChapterHref,
    currentPercentage,
    cycleTtsSpeed,
    definitionResult,
    deleteMenu,
    dictionaryPromptQuery,
    dismissColorNotice,
    dismissSyncNotice,
    endSelectionHandleDrag,
    fontSize,
    getActiveSentenceRects,
    handleChangeHighlightColorWithHint,
    handleChangeReadingMode,
    handleClose,
    handleCopySelection,
    handleDefinitionModalLookup,
    handleDictionaryLookup,
    handleDictionaryPromptCancel,
    handleDictionaryPromptDeclined,
    handleDictionaryPromptDownloaded,
    handleDismissReturnPosition,
    handleFinalizePendingHighlight,
    handleOpenPhoto,
    handleOpenReadAloud,
    handleRemoveHighlight,
    handleReorderHighlightColors,
    handleReturnToOriginalPosition,
    handleSaveHighlightNote,
    handleSearchSelection,
    handleSelectHighlight,
    handleSelectSearchResult,
    handleSelectTocItem,
    handleStepTtsSentence,
    handleToggleTtsPlayPause,
    hasUserInputRef,
    highlightsList,
    highlightsSearch,
    isDoublePage,
    isHighlightModified,
    isLight,
    locationsPromiseRef,
    markSyncExplicitNavigation,
    moveSelectionHandleDrag,
    notedHighlights,
    noteModal,
    openHighlightNoteModal,
    openOverlayWithCfi,
    overlayInputFocusedRef,
    pageInfo,
    pauseReadAloud,
    pauseSelectionEdgeAutoTurn,
    photoViewerUrl,
    readerContainerRef,
    readerViewportRef,
    readingMode,
    rendition,
    returnOriginCfi,
    scrollAnimTargetRef,
    searchQuery,
    selectedDarkTheme,
    selectedLightTheme,
    selectionEdgeTurnIndicator,
    selectionGeometry,
    selectionHandlesHidden,
    selectionHighlightColor,
    selectionText,
    setDefinitionResult,
    setDeleteMenu,
    setHighlightsSearch,
    setPhotoViewerUrl,
    setSearchQuery,
    setShowFontMenu,
    setShowHeaderFooter,
    setShowHighlightColorInfo,
    setShowSearch,
    setShowSidebar,
    setSidebarTab,
    setTtsBarRect,
    setTtsError,
    setTtsPlayerPosition,
    showFontMenu,
    showHeaderFooter,
    showHighlightColorInfo,
    showSearch,
    showSidebar,
    sidebarTab,
    suppressNoteDismissClickRef,
    syncNotice,
    theme,
    toc,
    toggleBackwardsOnly,
    toggleLightDarkTheme,
    ttsBarOpen,
    ttsBarOpenRef,
    ttsBarRect,
    ttsDownloadPercent,
    ttsError,
    ttsHighlightVersion,
    ttsIsPlaying,
    ttsPlayerPosition,
    ttsSpeed,
    ttsStage,
    viewerRef,
  };

  return <ReaderView {...readerViewProps} />;
}
