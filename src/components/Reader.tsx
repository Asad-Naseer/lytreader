import type { Book, ReaderSyncUpdate } from "../App";
import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import ePub from "epubjs";
import localforage from "localforage";
import { touchProgressMeta, touchSettingsMeta } from "../utils/sync";
import {
  HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY,
  normalizeHighlightColorOrder,
  reorderHighlightColors,
  type HighlightColor,
} from "../utils/highlightColors";
import {
  HIGHLIGHT_COLOR_CONFIG,
  type ReadingMode,
  type SelectionPageTurnAvailability,
  type SelectionPageTurnResult,
  type TocItem,
} from "./reader/readerUtils";
import { useReadAloud } from "./reader/useReadAloud";
import { applyThemeToDocument } from "./reader/readerTheme";
import {
  applyDefaultAlignmentToDocument,
  applyMediaFixToDocument,
} from "./reader/readerDocLayout";
import {
  clearHeldImageState,
  copyTextToClipboard,
  createInitialImageJsScrollState,
  createInitialViewerGestureState,
  dataUrlToBlobUrl,
  getEpubContainer,
  getPercentageForCfi,
  isImageOnlyInternalLink,
  getScrollOffsets,
  stopImageScrollMomentum,
  type HeldImageState,
  type ImageJsScrollState,
  type ScrollAnimTarget,
  type SurfaceClickParams,
  type ViewerGestureState,
} from "./reader/readerDomUtils";
import { useChapterOverscroll } from "./reader/useChapterOverscroll";
import { useHighlights } from "./reader/useHighlights";
import { useReadingStats } from "./reader/useReadingStats";
import { useReaderSync } from "./reader/useReaderSync";
import { useReaderNavigation } from "./reader/useReaderNavigation";
import {
  attachViewerInputListeners,
  registerDocContentHooks,
  type ReaderGesturesContext,
} from "./reader/readerGestures";
import { attachPaginatedNavigationFix } from "./reader/readerPaginationFix";
import {
  captureReadingAnchor,
  restoreReadingAnchor,
  settleReaderLayout,
  type ReadingAnchor,
} from "./reader/readerPositionAnchor";
import type { FloatingBarPosition } from "./reader/useDraggableFloatingBar";
import type { ViewportRect } from "../utils/readAloud";
import ChapterOverscrollIndicator from "./reader/ChapterOverscrollIndicator";
import ReaderTopBar from "./reader/ReaderTopBar";
import ReaderFooter from "./reader/ReaderFooter";
import ReadAloudPlayer from "./reader/ReadAloudPlayer";
import ReturnPositionBar from "./reader/ReturnPositionBar";
import ReaderSyncToast from "./reader/ReaderSyncToast";
import HighlightNoteModal from "./reader/HighlightNoteModal";
import HighlightNoteIndicators from "./reader/HighlightNoteIndicators";
import BookSearchModal from "./reader/BookSearchModal";
import ReaderSidebar from "./reader/ReaderSidebar";
import ReaderContextCard from "./reader/ReaderContextCard";
import SelectionOverlay from "./reader/SelectionOverlay";
import ImageViewerModal from "./ImageViewerModal";
import DictionaryPromptModal from "./DictionaryPromptModal";
import DictionaryDefinitionModal from "./DictionaryDefinitionModal";
import HighlightColorInfoModal from "./reader/HighlightColorInfoModal";
import {
  getDictionarySnapshot,
  initDictionary,
  lookupDictionaryWord,
} from "../dictionary/store";
import type { DictionaryLookupResult } from "../dictionary/types";
import { openExternalUrl, registerBackHandler } from "../platform";
import {
  getToggledLightDarkTheme,
  isLightShelfTheme,
  isShelfTheme,
  READER_THEME_COLORS,
  type DarkShelfTheme,
  type LightShelfTheme,
  type ShelfTheme,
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

const MOUSE_DBLCLICK_GUARD_MS = 150;
const DOUBLE_PAGE_MIN_WIDTH = 1001;
const PAGINATED_BASE_MAX_WIDTH = 1440;
const PAGINATED_LARGE_MAX_WIDTH = 1760;
const PAGINATED_MIN_SIDE_MARGIN = 48;

const buildTocLookup = (items: TocItem[]): Map<string, TocItem> => {
  const map = new Map<string, TocItem>();
  const walk = (list: TocItem[]) => {
    for (const item of list) {
      const href = item.href || "";
      if (href && !map.has(href)) {
        map.set(href, item);
      }
      const root = href.split("#")[0];
      if (root && !map.has(root)) {
        map.set(root, item);
      }
      if (item.subitems && item.subitems.length > 0) {
        walk(item.subitems);
      }
    }
  };
  walk(items);
  return map;
};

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
  const colorOrder = useMemo(
    () => normalizeHighlightColorOrder(highlightColorOrder),
    [highlightColorOrder],
  );
  // Global book search states
  const lookupCfiRef = useRef<string | null>(null);
  const lookupScrollLeftRef = useRef<number | null>(null);
  const overlayCfiRef = useRef<string | null>(null);
  const overlayScrollLeftRef = useRef<number | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayInputFocusedRef = useRef<boolean>(false);
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [definitionResult, setDefinitionResult] =
    useState<DictionaryLookupResult | null>(null);
  const [dictionaryPromptQuery, setDictionaryPromptQuery] = useState<
    string | null
  >(null);
  const [backwardsOnly, setBackwardsOnly] = useState<boolean>(false);
  const backwardsOnlyRef = useRef<boolean>(backwardsOnly);
  backwardsOnlyRef.current = backwardsOnly;
  const backwardsOnlyUserChangedRef = useRef<boolean>(false);

  // Core reader lifecycle & DOM refs
  const isClosingRef = useRef<boolean>(false);
  const activeRenditionRef = useRef<any>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const readerViewportRef = useRef<HTMLDivElement>(null);
  const locationsPromiseRef = useRef<Promise<any> | null>(null);
  const locationsReadyRef = useRef<boolean>(false);
  const tocLookupRef = useRef<Map<string, TocItem>>(new Map());
  const tocLookupBuiltRef = useRef<boolean>(false);
  const lastWrittenProgressCfiRef = useRef<string | null>(null);
  const activeContentsRef = useRef<any>(null);
  const turnPaginatedPageWithinChapterRef = useRef<
    (dir: "prev" | "next") => Promise<SelectionPageTurnResult>
  >(async () => "unavailable");
  const canTurnPaginatedPageWithinChapterRef = useRef<
    (dir: "prev" | "next") => boolean
  >(() => false);
  const pendingBarToggleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const scrollAnimTargetRef = useRef<ScrollAnimTarget | null>(null);
  const reopenCfiRef = useRef<string | null>(null);
  const prevBookIdRef = useRef<string | null>(null);

  // Live reading anchor refs (preserves exact text position across font size & zoom changes)
  const liveAnchorRef = useRef<ReadingAnchor | null>(null);
  const sessionAnchorRef = useRef<ReadingAnchor | null>(null);
  const pendingRestoreAnchorRef = useRef<ReadingAnchor | null>(null);
  const isRestoringAnchorRef = useRef<boolean>(false);
  const suppressAnchorCaptureUntilRef = useRef<number>(0);
  const anchorCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const anchorRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const anchorRestoreGenRef = useRef<number>(0);
  const explicitNavigationDepthRef = useRef<number>(0);
  const awaitingPostNavRelocateRef = useRef<boolean>(false);
  const postNavRelocateFallbackTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const relocatedCountRef = useRef<number>(0);

  // Shared book-session progress/sync refs
  const hasCompletedInitialDisplayRef = useRef<boolean>(false);
  const hasInitialSavedProgressRef = useRef<boolean>(false);
  const hasUserInputRef = useRef<boolean>(false);
  const lastKnownCfiRef = useRef<string | null>(null);
  const isApplyingSyncProgressRef = useRef<boolean>(false);

  // Image hold, JS scroll momentum, & viewer gesture refs
  const heldImageRef = useRef<HeldImageState | null>(null);
  const imageJsScrollRef = useRef<ImageJsScrollState>(
    createInitialImageJsScrollState(),
  );
  const suppressImageTapUntilRef = useRef<number>(0);
  const suppressNoteDismissClickRef = useRef<boolean>(false);
  const lastImageDblOpenedAtRef = useRef<number>(0);
  const openedImageBlobUrlsRef = useRef<string[]>([]);
  const viewerGestureRef = useRef<ViewerGestureState>(
    createInitialViewerGestureState(),
  );

  // Book & UI states
  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);
  const [pageInfo, setPageInfo] = useState<string>("Calculating");
  const [currentChapter, setCurrentChapter] =
    useState<string>("Unknown Chapter");
  const [currentPercentage, setCurrentPercentage] = useState<number>(0);
  const [currentChapterHref, setCurrentChapterHref] = useState<string>("");
  const [showHeaderFooter, setShowHeaderFooter] = useState<boolean>(false);
  const [returnOriginCfi, setReturnOriginCfi] = useState<string | null>(null);
  const [ttsBarRect, setTtsBarRect] = useState<ViewportRect | null>(null);
  const [ttsPlayerPosition, setTtsPlayerPosition] =
    useState<FloatingBarPosition | null>(null);

  const [photoViewerUrl, setPhotoViewerUrl] = useState<string | null>(null);

  // Sidebar & TOC states
  const [showSidebar, setShowSidebar] = useState<boolean>(false);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "highlights" | "photos">(
    "toc",
  );
  const [toc, setToc] = useState<TocItem[]>([]);

  // Appearance & reading mode states
  const [fontSize, setFontSize] = useState<number>(100);
  const fontSizeRef = useRef<number>(fontSize);
  fontSizeRef.current = fontSize;
  const appliedRenditionFontSizeRef = useRef<number | null>(null);
  const [showFontMenu, setShowFontMenu] = useState<boolean>(false);
  const [showHighlightColorInfo, setShowHighlightColorInfo] =
    useState<boolean>(false);
  const [colorNotice, setColorNotice] = useState<string | null>(null);
  const highlightColorHintSeenRef = useRef<boolean>(false);
  const colorNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [theme, setTheme] = useState<ShelfTheme>(
    initialTheme ?? "dark",
  );
  const themeRef = useRef<ShelfTheme>(theme);
  themeRef.current = theme;
  const isLight = isLightShelfTheme(theme);

  useEffect(() => {
    if (!initialTheme || initialTheme === themeRef.current) return;
    themeRef.current = initialTheme;
    setTheme(initialTheme);
  }, [initialTheme]);

  const [readingMode, setReadingMode] = useState<ReadingMode>("scrolled");
  const [readingModeLoaded, setReadingModeLoaded] = useState<boolean>(false);
  const readingModeRef = useRef<ReadingMode>(readingMode);
  readingModeRef.current = readingMode;
  const readingModeUserChangedRef = useRef<boolean>(false);
  const [isDoublePage, setIsDoublePage] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth > 1000,
  );

  // Refs synced each render for event listeners
  const showSearchRef = useRef<boolean>(showSearch);
  showSearchRef.current = showSearch;
  const showSidebarRef = useRef<boolean>(showSidebar);
  showSidebarRef.current = showSidebar;
  const showFontMenuRef = useRef<boolean>(showFontMenu);
  showFontMenuRef.current = showFontMenu;
  const showKeybindsRef = useRef<boolean>(showKeybinds);
  showKeybindsRef.current = showKeybinds;
  const onOpenKeybindsRef = useRef<() => void>(() => { });
  onOpenKeybindsRef.current = onOpenKeybinds ?? (() => { });
  const onCloseKeybindsRef = useRef<() => void>(() => { });
  onCloseKeybindsRef.current = onCloseKeybinds ?? (() => { });
  const handleCloseRef = useRef<() => Promise<void> | void>(() => { });
  const toggleThemeRef = useRef<() => void>(() => { });
  const openImageElementRef = useRef<(el: Element) => boolean>(() => false);
  const handleSurfaceClickRef = useRef<(params: SurfaceClickParams) => void>(
    () => { },
  );

  const bookLocationsKey = `locations-${bookData.id}`;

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
    noteModalRef,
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

  // Android Back/Escape closes Reader overlays/menus before leaving the reader.
  useEffect(() => {
    if (!showSearch) return;
    return registerBackHandler(() => {
      closeSearchOverlayRef.current();
      return true;
    });
  }, [showSearch]);

  useEffect(() => {
    if (!showSidebar) return;
    return registerBackHandler(() => {
      closeSidebarOverlayRef.current();
      return true;
    });
  }, [showSidebar]);

  useEffect(() => {
    if (!noteModal) return;
    return registerBackHandler(() => {
      closeNoteModalRef.current();
      return true;
    });
  }, [noteModal]);

  const hasContextBackTarget =
    Boolean(contextCardAnchor && (selectionText || deleteMenu)) ||
    showFontMenu;
  useEffect(() => {
    if (!hasContextBackTarget) return;
    return registerBackHandler(() => {
      closeContextUIRef.current();
      setShowFontMenu(false);
      return true;
    });
  }, [hasContextBackTarget]);

  useEffect(() => {
    let cancelled = false;
    void localforage
      .getItem<boolean>(HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY)
      .then((seen) => {
        if (!cancelled) {
          highlightColorHintSeenRef.current = seen === true;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (colorNoticeTimerRef.current) {
        clearTimeout(colorNoticeTimerRef.current);
        colorNoticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!onRegisterClose) return;
    onRegisterClose(() => handleCloseRef.current());
    return () => {
      onRegisterClose(null);
    };
  }, [onRegisterClose]);

  // Prevent browser pull-to-refresh on the outer page without blocking iframe scroll chaining
  useEffect(() => {
    const prevDocOverscroll = document.documentElement.style.overscrollBehaviorY;
    const prevBodyOverscroll = document.body.style.overscrollBehaviorY;
    document.documentElement.style.overscrollBehaviorY = "contain";
    document.body.style.overscrollBehaviorY = "contain";
    return () => {
      document.documentElement.style.overscrollBehaviorY = prevDocOverscroll;
      document.body.style.overscrollBehaviorY = prevBodyOverscroll;
    };
  }, []);

  useEffect(() => {
    return () => {
      clearAnchorTimers();
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
      openedImageBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      openedImageBlobUrlsRef.current = [];
    };
  }, []);

  // Load saved local font size, reading mode, and search settings on initial mount
  useEffect(() => {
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
  }, []);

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
          setShowHeaderFooter((prev) => !prev);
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
          setShowHeaderFooter((prev) => !prev);
        }
      }, MOUSE_DBLCLICK_GUARD_MS);
    }, 0);
  };
  handleSurfaceClickRef.current = handleSurfaceClick;

  // Initialize book & rendition
  useEffect(() => {
    if (!viewerRef.current || !bookData.data || !readingModeLoaded) return;

    let isDestroyed = false;
    const isSameBookModeSwitch = prevBookIdRef.current === bookData.id;
    prevBookIdRef.current = bookData.id;

    if (!isSameBookModeSwitch) {
      setReturnOriginCfi(null);
    }

    resetReadingStats(isSameBookModeSwitch);
    resetSyncForNewBook();
    resetHighlightsForNewBook(() => isDestroyed);
    resetReadingAnchors();
    tocLookupRef.current = new Map();
    tocLookupBuiltRef.current = false;
    locationsReadyRef.current = false;
    lastWrittenProgressCfiRef.current = null;
    explicitNavigationDepthRef.current = 0;
    awaitingPostNavRelocateRef.current = false;
    relocatedCountRef.current = 0;
    isClosingRef.current = false;
    activeContentsRef.current = null;
    scrollAnimTargetRef.current = null;
    ttsBookTitleRef.current = "";
    viewerGestureRef.current = createInitialViewerGestureState();
    suppressImageTapUntilRef.current = 0;
    lastImageDblOpenedAtRef.current = 0;
    clearPendingBarToggleTimer();
    stopImageScrollMomentum(imageJsScrollRef.current);
    imageJsScrollRef.current = createInitialImageJsScrollState();
    clearHeldImageState(heldImageRef);
    resetChapterOverscrollRef.current();

    const viewerEl = viewerRef.current;
    const isPaginated = readingMode === "paginated";
    const getViewerViewportHeight = () => {
      const h = viewerEl.clientHeight;
      return h > 0 ? h : window.innerHeight || 800;
    };

    const gesturesCtx: ReaderGesturesContext = {
      viewerEl,
      getViewerViewportHeight,
      isDestroyed: () => isDestroyed,
      isClosingRef,
      themeRef,
      readingModeRef,
      activeRenditionRef,
      activeContentsRef,
      lastTapDocRef,
      lastTapViewportRef,
      viewerGestureRef,
      highlightGestureRef,
      heldImageRef,
      imageJsScrollRef,
      scrollAnimTargetRef,
      suppressImageTapUntilRef,
      lastImageDblOpenedAtRef,
      hasCompletedInitialDisplayRef,
      hasUserInputRef,
      isMouseDownRef,
      isTouchSelectingRef,
      lastSelectionChangeAtRef,
      pendingHighlight,
      pendingSelectionRef,
      committedSelectionCfiRef,
      dismissedSelectionOnPointerRef,
      deleteMenuRef,
      setSelectionText,
      setDeleteMenu,
      setContextCardAnchor,
      showSearchRef,
      showSidebarRef,
      noteModalRef,
      showKeybindsRef,
      clearPendingBarToggleTimer,
      clearSelectionCommitTimer,
      clearSelectionEmptyTimer,
      clearPointerSelectionDismissTimer,
      scheduleSelectionCommit,
      scheduleSelectionEmptyCleanup,
      schedulePointerSelectionDismissReset,
      clearCustomSelection,
      hasCustomSelection,
      promoteTouchSelection,
      startTouchSelectionDragFromRange,
      moveTouchSelectionDrag,
      endTouchSelectionDrag,
      cancelTouchSelectionDrag,
      isTouchSelectionDragActive,
      isCustomSelectionDragActive,
      updateNativeMouseSelectionDrag,
      finishMouseSelectionDrag,
      abandonHighlightPreview,
      chapterOverscrollRef,
      resetChapterOverscrollRef,
      handleBoundaryWheelRef,
      handleBoundaryTouchStartRef,
      handleBoundaryTouchMoveRef,
      handleBoundaryTouchEndRef,
      handleSurfaceClickRef,
      openImageElementRef,
      onPaginatedTurnRef,
    };

    const cleanupViewerListeners = attachViewerInputListeners(gesturesCtx);

    const newBook = ePub(bookData.data);
    setBook(newBook);

    const initialDoublePage = window.innerWidth > 1000;
    setIsDoublePage(initialDoublePage);

    const renderOptions = isPaginated
      ? {
        width: "100%",
        height: "100%",
        flow: "paginated",
        spread: initialDoublePage ? "auto" : "none",
        minSpreadWidth: DOUBLE_PAGE_MIN_WIDTH,
      }
      : {
        width: "100%",
        height: "100%",
        flow: "scrolled",
      };

    const newRendition = newBook.renderTo(viewerEl, renderOptions as any);
    activeRenditionRef.current = newRendition;
    const cleanupPaginationFix = attachPaginatedNavigationFix(newRendition);

    let lastObservedWidth = viewerEl.clientWidth;
    let lastObservedHeight = viewerEl.clientHeight;
    let lastObservedDouble = window.innerWidth > 1000;
    let lastViewportZoomSignature = `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}@${Math.round((window.visualViewport?.scale ?? 1) * 100)}`;
    let paginatedResizeTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingResizeRender = false;
    let pendingResizeRenderFallbackTimer: ReturnType<typeof setTimeout> | null =
      null;

    const boundDocWindows = new WeakSet<Window>();
    const docScrollCleanups: Array<() => void> = [];

    const handleScrollForLiveAnchor = () => {
      if (
        readingModeRef.current === "paginated" ||
        isRestoringAnchorRef.current ||
        explicitNavigationDepthRef.current > 0 ||
        awaitingPostNavRelocateRef.current ||
        Date.now() < suppressAnchorCaptureUntilRef.current
      ) {
        return;
      }
      sessionAnchorRef.current = null;
      scheduleLiveAnchorCapture(240);
    };

    const bindDocWindowScroll = (doc: Document | null | undefined) => {
      const win = doc?.defaultView;
      if (!win || boundDocWindows.has(win)) return;
      boundDocWindows.add(win);
      win.addEventListener("scroll", handleScrollForLiveAnchor, {
        passive: true,
      });
      docScrollCleanups.push(() => {
        win.removeEventListener("scroll", handleScrollForLiveAnchor);
      });
    };

    viewerEl.addEventListener("scroll", handleScrollForLiveAnchor, {
      capture: true,
      passive: true,
    });

    const scheduleAnchorRestoreForZoom = (delayMs: number) => {
      if (isDestroyed || !pendingRestoreAnchorRef.current) return;
      if (anchorRestoreTimerRef.current) {
        clearTimeout(anchorRestoreTimerRef.current);
      }
      anchorRestoreTimerRef.current = setTimeout(() => {
        anchorRestoreTimerRef.current = null;
        if (
          isDestroyed ||
          isClosingRef.current ||
          !pendingRestoreAnchorRef.current
        ) {
          return;
        }
        if (paginatedResizeTimer !== null || pendingResizeRender) {
          scheduleAnchorRestoreForZoom(80);
          return;
        }

        const anchorToRestore = pendingRestoreAnchorRef.current;
        const restoreGen = ++anchorRestoreGenRef.current;
        skipNextReadingTrackRef.current = true;

        void restoreReadingAnchor(anchorToRestore, {
          viewerEl,
          activeContents: activeContentsRef.current,
          rendition: newRendition,
          readingMode,
          getViewportHeight: getViewerViewportHeight,
          skipNextReadingTrackRef,
          isCancelled: () =>
            isDestroyed ||
            isClosingRef.current ||
            activeRenditionRef.current !== newRendition ||
            anchorRestoreGenRef.current !== restoreGen,
        }).then(() => {
          if (
            isDestroyed ||
            isClosingRef.current ||
            activeRenditionRef.current !== newRendition ||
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
      }, delayMs);
    };

    const beginZoomOrResizeAnchorHold = (delayMs = 240) => {
      if (
        isDestroyed ||
        isClosingRef.current ||
        !hasCompletedInitialDisplayRef.current ||
        explicitNavigationDepthRef.current > 0 ||
        awaitingPostNavRelocateRef.current ||
        isApplyingSyncProgressRef.current ||
        showSearchRef.current ||
        showSidebarRef.current ||
        Boolean(noteModalRef.current)
      ) {
        return;
      }

      if (anchorCaptureTimerRef.current) {
        clearTimeout(anchorCaptureTimerRef.current);
        anchorCaptureTimerRef.current = null;
      }

      if (!pendingRestoreAnchorRef.current) {
        const fallbackCfi = getCurrentCfi() || lastKnownCfiRef.current;
        const baseAnchor =
          sessionAnchorRef.current ||
          liveAnchorRef.current ||
          (fallbackCfi
            ? {
              cfi: fallbackCfi,
              topOffset: 0,
              mode: readingMode,
            }
            : null);
        if (baseAnchor) {
          sessionAnchorRef.current = baseAnchor;
          liveAnchorRef.current = baseAnchor;
          pendingRestoreAnchorRef.current = baseAnchor;
        }
      }

      if (!pendingRestoreAnchorRef.current) return;
      isRestoringAnchorRef.current = true;
      skipNextReadingTrackRef.current = true;
      scheduleAnchorRestoreForZoom(delayMs);
    };

    const syncMediaLayoutAcrossViews = () => {
      if (isDestroyed) return;
      const vh = getViewerViewportHeight();
      try {
        const rawContents = (newRendition as any).getContents?.();
        const allContents: any[] = Array.isArray(rawContents)
          ? rawContents
          : rawContents
            ? [rawContents]
            : [];
        allContents.forEach((contents: any) => {
          const doc = contents?.document;
          if (!doc) return;
          bindDocWindowScroll(doc);
          applyMediaFixToDocument(doc, vh, readingMode);
          if (readingMode === "scrolled") {
            const currHeight = doc.documentElement?.scrollHeight ?? 0;
            const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
            const frameHeight = frameEl?.clientHeight ?? 0;
            if (currHeight > 0 && Math.abs(currHeight - frameHeight) > 2) {
              try {
                contents?.expand?.();
              } catch {
                // Ignore if view was destroyed
              }
            }
          }
        });
      } catch {
        // Ignore if rendition is tearing down
      }
    };

    const handleRenderedMedia = (_section?: unknown, viewOrContents?: any) => {
      const doc =
        viewOrContents?.document ?? viewOrContents?.contents?.document;
      if (doc) {
        bindDocWindowScroll(doc);
        applyMediaFixToDocument(doc, getViewerViewportHeight(), readingMode);
      }
      pendingResizeRender = false;
      if (pendingResizeRenderFallbackTimer) {
        clearTimeout(pendingResizeRenderFallbackTimer);
        pendingResizeRenderFallbackTimer = null;
      }
      syncMediaLayoutAcrossViews();
      requestAnimationFrame(() => {
        syncMediaLayoutAcrossViews();
        if (ttsBarOpenRef.current && !isRestoringAnchorRef.current) {
          refreshTtsHighlightRef.current();
        }
      });
      if (pendingRestoreAnchorRef.current) {
        scheduleAnchorRestoreForZoom(60);
      }
    };

    const handleResizedMedia = () => {
      if (hasCompletedInitialDisplayRef.current) {
        pendingResizeRender = true;
        if (pendingResizeRenderFallbackTimer) {
          clearTimeout(pendingResizeRenderFallbackTimer);
        }
        pendingResizeRenderFallbackTimer = setTimeout(() => {
          pendingResizeRenderFallbackTimer = null;
          pendingResizeRender = false;
          if (pendingRestoreAnchorRef.current) {
            scheduleAnchorRestoreForZoom(40);
          }
        }, 700);
        beginZoomOrResizeAnchorHold(240);
      }
      syncMediaLayoutAcrossViews();
      requestAnimationFrame(() => {
        syncMediaLayoutAcrossViews();
        if (ttsBarOpenRef.current && !isRestoringAnchorRef.current) {
          refreshTtsHighlightRef.current();
        }
      });
    };

    newRendition.on("rendered", handleRenderedMedia);
    newRendition.on("resized", handleResizedMedia);

    const handlePaginatedResizeCheck = () => {
      if (isDestroyed || !isPaginated) return;
      const w = viewerEl.clientWidth;
      const h = viewerEl.clientHeight;
      const nextDouble = window.innerWidth > 1000;
      setIsDoublePage(nextDouble);

      if (w <= 0 || h <= 0) return;
      const sizeChanged =
        Math.abs(w - lastObservedWidth) > 2 ||
        Math.abs(h - lastObservedHeight) > 2;
      const spreadChanged = nextDouble !== lastObservedDouble;

      if (!sizeChanged && !spreadChanged) return;

      beginZoomOrResizeAnchorHold(260);

      if (paginatedResizeTimer) {
        clearTimeout(paginatedResizeTimer);
      }
      paginatedResizeTimer = setTimeout(() => {
        paginatedResizeTimer = null;
        if (isDestroyed || activeRenditionRef.current !== newRendition) return;
        const currW = viewerEl.clientWidth;
        const currH = viewerEl.clientHeight;
        const currDouble = window.innerWidth > 1000;
        if (currW <= 0 || currH <= 0) return;

        lastObservedWidth = currW;
        lastObservedHeight = currH;
        lastObservedDouble = currDouble;
        setIsDoublePage(currDouble);

        skipNextReadingTrackRef.current = true;
        const anchorCfi =
          pendingRestoreAnchorRef.current?.cfi ||
          sessionAnchorRef.current?.cfi ||
          liveAnchorRef.current?.cfi ||
          undefined;
        try {
          newRendition.spread(
            currDouble ? "auto" : "none",
            DOUBLE_PAGE_MIN_WIDTH,
          );
          (newRendition as any).resize(currW, currH, anchorCfi);
        } catch {
          // Ignore if rendition was destroyed
        }
      }, 150);
    };

    const handleViewportOrZoomChange = () => {
      if (isDestroyed) return;
      const nextSig = `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}@${Math.round((window.visualViewport?.scale ?? 1) * 100)}`;
      const w = viewerEl.clientWidth;
      const h = viewerEl.clientHeight;
      const sizeChanged =
        Math.abs(w - lastObservedWidth) > 1 ||
        Math.abs(h - lastObservedHeight) > 1;
      const sigChanged = nextSig !== lastViewportZoomSignature;

      if (sigChanged || sizeChanged) {
        lastViewportZoomSignature = nextSig;
        if (!isPaginated) {
          lastObservedWidth = w;
          lastObservedHeight = h;
        }
        beginZoomOrResizeAnchorHold(240);
      }

      if (isPaginated) {
        handlePaginatedResizeCheck();
      }
    };

    let resizeObserverRafId: number | null = null;
    let viewerResizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      viewerResizeObserver = new ResizeObserver(() => {
        if (resizeObserverRafId !== null) return;
        resizeObserverRafId = requestAnimationFrame(() => {
          resizeObserverRafId = null;
          if (isDestroyed) return;
          syncMediaLayoutAcrossViews();
          handleViewportOrZoomChange();
        });
      });
      viewerResizeObserver.observe(viewerEl);
    }
    window.addEventListener("resize", handleViewportOrZoomChange);
    window.visualViewport?.addEventListener(
      "resize",
      handleViewportOrZoomChange,
    );

    newBook.loaded.metadata
      .then((meta: any) => {
        if (!isDestroyed && meta?.title) {
          ttsBookTitleRef.current = String(meta.title);
        }
      })
      .catch(() => { });

    registerDocContentHooks(newRendition, gesturesCtx);

    const readerBodyColor = READER_THEME_COLORS[themeRef.current].fg;
    newRendition.themes.default({
      body: isPaginated
        ? {
          "-webkit-touch-callout": "none",
          "caret-color": "transparent",
          outline: "none",
          color: readerBodyColor,
          "max-width": "none !important",
        }
        : {
          "-webkit-touch-callout": "none",
          "caret-color": "transparent",
          outline: "none",
          color: readerBodyColor,
          "max-width": "1000px !important",
          margin: "0 auto !important",
          padding: "0 10px !important",
        },
      "img, picture, image": {
        "-webkit-touch-callout": "none",
        "-webkit-user-select": "none",
        "user-select": "none",
        "-webkit-user-drag": "none",
        "touch-action": "none",
      },
      "svg:has(image)": {
        "-webkit-touch-callout": "none",
        "-webkit-user-select": "none",
        "user-select": "none",
        "-webkit-user-drag": "none",
        "touch-action": "none",
      },
    });

    const initialReaderTheme = READER_THEME_COLORS[themeRef.current];
    newRendition.themes.override(
      "background",
      initialReaderTheme.bg,
      true,
    );
    newRendition.themes.override(
      "color",
      initialReaderTheme.fg,
      true,
    );
    newRendition.themes.fontSize(`${fontSizeRef.current}%`);
    appliedRenditionFontSizeRef.current = fontSizeRef.current;

    newBook.loaded.navigation.then((nav: any) => {
      if (!isDestroyed) {
        const tocItems: TocItem[] = Array.isArray(nav.toc) ? nav.toc : [];
        tocLookupRef.current = buildTocLookup(tocItems);
        tocLookupBuiltRef.current = true;
        setToc(tocItems);
      }
    });

    const loadSavedPositions = async () => {
      const modeSwitchCfi = reopenCfiRef.current;
      reopenCfiRef.current = null;

      const savedCfi = await localforage.getItem<string>(
        `progress-${bookData.id}`,
      );
      if (isDestroyed) return;

      hasInitialSavedProgressRef.current = Boolean(savedCfi);

      const prePending =
        pendingSyncUpdateRef.current?.bookId === bookData.id
          ? pendingSyncUpdateRef.current
          : null;
      if (prePending) {
        pendingSyncUpdateRef.current = null;
        if (isShelfTheme(prePending.theme)) {
          syncAppliedThemeRef.current = true;
          setTheme(prePending.theme);
        }
      }

      const initialCfi = modeSwitchCfi || prePending?.progressCfi || savedCfi;
      lastKnownCfiRef.current = initialCfi;

      const waitForRendered = () =>
        new Promise<void>((resolve) => {
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | null = null;
          const done = () => {
            if (settled) return;
            settled = true;
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            newRendition.off("rendered", done);
            resolve();
          };
          newRendition.on("rendered", done);
          timer = setTimeout(done, 600);
        });

      if (initialCfi) {
        const renderedPromise = waitForRendered();
        await newRendition.display(initialCfi);
        if (!isDestroyed) {
          await renderedPromise;
        }
        if (!isDestroyed) {
          await settleReaderLayout(
            viewerEl,
            newRendition,
            readingMode,
            getViewerViewportHeight,
            () => isDestroyed,
          );
        }
        if (!isDestroyed) {
          await newRendition.display(initialCfi);
        }
      } else {
        await newRendition.display();
      }
      if (isDestroyed) return;

      if (prePending) {
        if (prePending.highlightsUpdated) {
          await syncHighlightsOnRendition(newRendition);
          if (isDestroyed) return;
        }
        const preItems: string[] = [];
        if (prePending.progressCfi) preItems.push("book position");
        if (prePending.highlightsUpdated) preItems.push("highlights");
        if (isShelfTheme(prePending.theme)) {
          preItems.push("theme");
        }
        if (preItems.length > 0) {
          showReaderSyncNotice(formatUpdatedItemsMessage(preItems));
        }
      }

      while (
        pendingSyncUpdateRef.current &&
        pendingSyncUpdateRef.current.bookId === bookData.id &&
        !isDestroyed
      ) {
        const nextPending = pendingSyncUpdateRef.current;
        pendingSyncUpdateRef.current = null;
        await applySyncUpdate(nextPending, newRendition, () => isDestroyed);
      }
      if (isDestroyed) return;

      hasCompletedInitialDisplayRef.current = true;

      const currentLoc = newRendition.currentLocation() as any;
      const startCfi = currentLoc?.start?.cfi || lastKnownCfiRef.current;
      if (startCfi) {
        lastKnownCfiRef.current = startCfi;
        initReadingAnchor(startCfi);
      }
      lastObservedWidth = viewerEl.clientWidth;
      lastObservedHeight = viewerEl.clientHeight;
      lastObservedDouble = window.innerWidth > 1000;
      lastViewportZoomSignature = `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}@${Math.round((window.visualViewport?.scale ?? 1) * 100)}`;
      scheduleLiveAnchorCapture(60);
    };

    void loadSavedPositions();

    let trackedLocations: Promise<any>;
    trackedLocations = newBook.ready
      .then(async () => {
        if (isDestroyed) return null;
        const savedLocations =
          await localforage.getItem<string>(bookLocationsKey);
        if (isDestroyed) return null;

        if (savedLocations) {
          newBook.locations.load(savedLocations);
        } else {
          await newBook.locations.generate(100);
          if (!isDestroyed) {
            await localforage.setItem(
              bookLocationsKey,
              newBook.locations.save(),
            );
          }
        }

        return newBook.locations;
      })
      .then((locations: any) => {
        if (isDestroyed || !(newRendition as any)?.manager) return locations;
        const currentLocation = newRendition.currentLocation() as any;
        const formatted = formatPageInfo(currentLocation, readingMode);
        if (formatted) {
          setPageInfo(formatted);
        }
        return locations;
      })
      .catch((err: unknown) => {
        if (!isDestroyed) {
          console.error("Error preparing book locations:", err);
        }
        return null;
      })
      .finally(() => {
        if (locationsPromiseRef.current === trackedLocations) {
          locationsReadyRef.current = true;
        }
      });
    locationsPromiseRef.current = trackedLocations;

    newRendition.on("relocated", async (location: any) => {
      if (isDestroyed) return;
      const newCfi: string = location.start.cfi;

      chapterOverscrollRef.current.wasAtTop = false;
      chapterOverscrollRef.current.wasAtBottom = false;

      if (
        scrollAnimTargetRef.current &&
        Date.now() - scrollAnimTargetRef.current.setAt > 650
      ) {
        scrollAnimTargetRef.current = null;
      }

      const captured = captureRelocationDelta(newCfi, newRendition);

      const canTrackUserMove =
        captured.isCompletedInitial &&
        !captured.isSyncJump &&
        hasUserInputRef.current;

      if (canTrackUserMove) {
        const cfiChanged = newCfi !== lastKnownCfiRef.current;
        if (newCfi !== lastWrittenProgressCfiRef.current) {
          lastWrittenProgressCfiRef.current = newCfi;
          void localforage.setItem(`progress-${bookData.id}`, newCfi);
        }
        if (cfiChanged) {
          lastKnownCfiRef.current = newCfi;
          void touchProgressMeta(bookData.id);
        }
      } else if (!captured.isCompletedInitial) {
        if (
          !hasInitialSavedProgressRef.current &&
          !pendingSyncUpdateRef.current?.progressCfi &&
          newCfi !== lastWrittenProgressCfiRef.current
        ) {
          lastWrittenProgressCfiRef.current = newCfi;
          void localforage.setItem(`progress-${bookData.id}`, newCfi);
        }
        if (!lastKnownCfiRef.current) {
          lastKnownCfiRef.current = newCfi;
        }
      } else if (!captured.isSyncJump && !hasUserInputRef.current) {
        lastKnownCfiRef.current = newCfi;
      }

      if (captured.isCompletedInitial && !captured.isSyncJump) {
        relocatedCountRef.current += 1;
        if (explicitNavigationDepthRef.current === 0) {
          awaitingPostNavRelocateRef.current = false;
          clearPostNavFallbackTimer();
        }
      }

      if (
        captured.isCompletedInitial &&
        !captured.isSyncJump &&
        !isRestoringAnchorRef.current &&
        Date.now() >= suppressAnchorCaptureUntilRef.current
      ) {
        sessionAnchorRef.current = null;
        scheduleLiveAnchorCapture(200);
      }

      const formatted = formatPageInfo(location, readingMode);
      if (formatted) {
        setPageInfo(formatted);
      }

      // 1. Get Current Chapter
      let chapter = "Unknown Chapter";
      let activeHref = "";
      try {
        const spineItem = newBook.spine.get(newCfi);
        if (spineItem) {
          let foundItem = tocLookupRef.current.get(spineItem.href) ?? null;
          if (!foundItem && !tocLookupBuiltRef.current) {
            const nav = await newBook.loaded.navigation;
            if (isDestroyed) return;
            tocLookupRef.current = buildTocLookup(
              Array.isArray(nav.toc) ? nav.toc : [],
            );
            tocLookupBuiltRef.current = true;
            foundItem = tocLookupRef.current.get(spineItem.href) ?? null;
          }
          if (foundItem) {
            chapter = foundItem.label.trim();
            activeHref = foundItem.href;
          }
        }
      } catch (error) {
        console.error("Error fetching current chapter:", error);
      }
      if (isDestroyed) return;
      setCurrentChapter(chapter);
      setCurrentChapterHref(activeHref);

      // 2. Get Current Percentage
      let percent = 0;
      let validPercent: number | null = null;
      try {
        if (locationsPromiseRef.current && !locationsReadyRef.current) {
          await locationsPromiseRef.current;
        }
        if (!isDestroyed) {
          validPercent = getPercentageForCfi(newBook, newCfi);
          if (validPercent !== null) {
            percent = validPercent;
          }
        }
      } catch (err) {
        console.error("Error waiting for locations to generate:", err);
      }
      if (isDestroyed) return;
      setCurrentPercentage(percent);

      // 3. Persist daily percentage, reading time & WPM when user actually reads/navigates
      recordRelocatedStats(captured, validPercent);
    });

    setRendition(newRendition);

    return () => {
      isDestroyed = true;
      appliedRenditionFontSizeRef.current = null;
      resetReadingAnchors();
      explicitNavigationDepthRef.current = 0;
      awaitingPostNavRelocateRef.current = false;
      resetReadAloud();
      if (activeRenditionRef.current === newRendition) {
        activeRenditionRef.current = null;
      }
      if (paginatedResizeTimer) {
        clearTimeout(paginatedResizeTimer);
        paginatedResizeTimer = null;
      }
      if (pendingResizeRenderFallbackTimer) {
        clearTimeout(pendingResizeRenderFallbackTimer);
        pendingResizeRenderFallbackTimer = null;
      }
      if (resizeObserverRafId !== null) {
        cancelAnimationFrame(resizeObserverRafId);
        resizeObserverRafId = null;
      }
      window.removeEventListener("resize", handleViewportOrZoomChange);
      window.visualViewport?.removeEventListener(
        "resize",
        handleViewportOrZoomChange,
      );
      viewerEl.removeEventListener("scroll", handleScrollForLiveAnchor, true);
      docScrollCleanups.forEach((cleanup) => cleanup());
      dismissedSelectionOnPointerRef.current = false;
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
      clearPointerSelectionDismissTimer();
      clearPendingBarToggleTimer();
      stopImageScrollMomentum(imageJsScrollRef.current);
      clearHeldImageState(heldImageRef);
      resetChapterOverscrollRef.current();
      viewerResizeObserver?.disconnect();
      newRendition.off("rendered", handleRenderedMedia);
      newRendition.off("resized", handleResizedMedia);
      cleanupPaginationFix();
      cleanupViewerListeners();
      newBook.destroy();
    };
  }, [bookData, readingMode, readingModeLoaded]);

  // Apply font size whenever it changes and keep the exact reading anchor pinned
  useEffect(() => {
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
  }, [fontSize, rendition]);

  // Apply theme across rendered views
  useEffect(() => {
    if (!rendition) return;

    const readerThemeColors = READER_THEME_COLORS[theme];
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
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe) => {
        applyThemeToDocument(iframe.contentDocument, theme);
      });
    };

    syncRenderedTheme();
    rendition.on("rendered", syncRenderedTheme);
    return () => {
      rendition.off("rendered", syncRenderedTheme);
    };
  }, [theme, rendition]);

  // Apply default justification alignment across rendered views
  useEffect(() => {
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
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe) => {
        applyDefaultAlignmentToDocument(iframe.contentDocument);
      });
    };

    syncRenderedAlignment();
    rendition.on("rendered", syncRenderedAlignment);
    return () => {
      rendition.off("rendered", syncRenderedAlignment);
    };
  }, [rendition]);

  // Restore position when returning from external dictionary/photo tab
  useEffect(() => {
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
  }, [rendition]);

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
      nextOrder.every((color, index) => color === colorOrder[index])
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
      setReturnOriginCfi((prev) => prev ?? originCfi);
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
      setReturnOriginCfi((prev) => prev ?? originCfi);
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
      setReturnOriginCfi((prev) => prev ?? originCfi);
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

  const showTtsBar =
    ttsBarOpen && !showSidebar && !showSearch && !noteModal;
  const approxViewportHeight =
    typeof window !== "undefined" ? Math.max(0, window.innerHeight - 24) : 800;
  const ttsOccupyingBottom = Boolean(
    showTtsBar &&
    (!ttsBarRect ||
      ttsBarRect.bottom >
      Math.max(approxViewportHeight * 0.5, approxViewportHeight - 135)),
  );
  const showReturnPositionBar =
    Boolean(returnOriginCfi) &&
    !showSidebar &&
    !showSearch &&
    !noteModal;

  return (
    <div
      ref={readerContainerRef}
      className={`theme-${theme} neo-reader-paper absolute inset-0 overflow-hidden`}
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "var(--neo-safe-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
    >
      <div className="relative w-full h-full flex flex-col overflow-hidden">
      {/* TOP BAR */}
      {showHeaderFooter && (
        <ReaderTopBar
          isLight={isLight}
          overlay={readingMode === "paginated"}
          onOpenMenu={() => openOverlayWithCfi(setShowSidebar)}
          onClose={() => void handleClose()}
        />
      )}

      {/* HIGHLIGHT NOTE MODAL */}
      {noteModal && (
        <HighlightNoteModal
          noteModal={noteModal}
          isLight={isLight}
          onClose={closeNoteModal}
          onSave={handleSaveHighlightNote}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
        />
      )}

      {/* SEARCH OVERLAY CARD */}
      {showSearch && (
        <BookSearchModal
          book={book}
          rendition={rendition}
          toc={toc}
          locationsPromiseRef={locationsPromiseRef}
          searchQuery={searchQuery}
          backwardsOnly={backwardsOnly}
          isLight={isLight}
          onSearchQueryChange={setSearchQuery}
          onBackwardsOnlyToggle={toggleBackwardsOnly}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
          onSelectResult={handleSelectSearchResult}
          onClose={() => closeOverlayAndRestore(setShowSearch)}
        />
      )}

      {/* FLOATING MINIMALIST SIDEBAR */}
      {showSidebar && (
        <ReaderSidebar
          book={book}
          isLight={isLight}
          sidebarTab={sidebarTab}
          toc={toc}
          currentChapterHref={currentChapterHref}
          highlightsList={highlightsList}
          highlightsSearch={highlightsSearch}
          onTabChange={setSidebarTab}
          onHighlightsSearchChange={setHighlightsSearch}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
          onSelectTocItem={handleSelectTocItem}
          onSelectHighlight={handleSelectHighlight}
          onOpenPhoto={handleOpenPhoto}
          onClose={() => closeOverlayAndRestore(setShowSidebar)}
        />
      )}

      {/* READER VIEWPORT (RESIZES BETWEEN TOP BAR AND FOOTER) */}
      <div
        ref={readerViewportRef}
        className="flex-1 min-h-0 flex flex-col relative z-0 overflow-hidden neo-reader-paper"
      >
        {/* THE VIEWER */}
        <div
          ref={viewerRef}
          style={
            readingMode === "paginated"
              ? {
                maxWidth: `clamp(${PAGINATED_BASE_MAX_WIDTH}px, calc(100% - ${PAGINATED_MIN_SIDE_MARGIN * 2}px), ${PAGINATED_LARGE_MAX_WIDTH}px)`,
              }
              : undefined
          }
          className={`flex-1 min-h-0 overflow-hidden relative z-0 neo-reader-paper ${readingMode === "paginated"
              ? "w-full mx-auto [&_.epub-container]:overflow-y-hidden [&_.epub-container]:overscroll-x-contain [&_.epub-container]:[touch-action:pan-y_pinch-zoom]"
              : ""
            } [&_.epub-container]:overflow-x-hidden [&_.epub-container]:[scrollbar-width:none] [&_.epub-container::-webkit-scrollbar]:hidden [&_g.epubjs-hl]:opacity-30 [&_g.epubjs-hl]:[fill-opacity:1] [&_g.epubjs-hl_rect]:[fill-opacity:1] [&_g.epubjs-hl-preview]:opacity-30 [&_g.epubjs-hl-preview]:[fill-opacity:1] [&_g.epubjs-hl-preview_rect]:[fill-opacity:1]`}
        ></div>

        {/* CENTER BOOK SPINE DIVIDER IN DOUBLE-PAGE PAGED MODE */}
        {readingMode === "paginated" && isDoublePage && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-4 bottom-4 left-1/2 -translate-x-1/2 w-0.5 z-[1] bg-neo-border/30"
          />
        )}

        {/* NOTE INDICATORS & CLICKABLE NOTE POPUP FOR HIGHLIGHTED NOTES */}
        <HighlightNoteIndicators
          book={book}
          rendition={rendition}
          viewerRef={viewerRef}
          viewportRef={readerViewportRef}
          notedHighlights={notedHighlights}
          isLight={isLight}
          readingMode={readingMode}
          fontSize={fontSize}
          theme={theme}
          showHeaderFooter={showHeaderFooter}
          showTtsBar={ttsOccupyingBottom}
          hidden={showSidebar || showSearch || Boolean(noteModal)}
          hasContextCard={Boolean(
            contextCardAnchor && (selectionText || deleteMenu),
          )}
          suppressDismissClickRef={suppressNoteDismissClickRef}
          onOpenNoteModal={openHighlightNoteModal}
        />

        {/* CHAPTER BOUNDARY COMPLETING LINE-CIRCLE INDICATOR */}
        <ChapterOverscrollIndicator
          chapterOverscroll={chapterOverscroll}
          isLight={isLight}
          showTtsBar={ttsOccupyingBottom}
        />

        {/* CUSTOM THEMED SELECTION HIGHLIGHT + DRAG HANDLES */}
        {(selectionGeometry || selectionEdgeTurnIndicator) &&
          !showSidebar &&
          !showSearch &&
          !noteModal && (
            <SelectionOverlay
              geometry={selectionGeometry}
              highlightColor={selectionHighlightColor}
              edgeTurnIndicator={selectionEdgeTurnIndicator}
              hideHandles={selectionHandlesHidden}
              onDragStart={beginSelectionHandleDrag}
              onDragMove={moveSelectionHandleDrag}
              onDragEnd={endSelectionHandleDrag}
              onDragOutOfBounds={pauseSelectionEdgeAutoTurn}
            />
          )}

        {/* FLOATING CONTEXT CARD FOR SELECTED TEXT / CLICKED HIGHLIGHT */}
        {!showSidebar &&
          !showSearch &&
          !noteModal &&
          contextCardAnchor &&
          (selectionText || deleteMenu) && (
            <ReaderContextCard
              containerRef={readerViewportRef}
              anchor={contextCardAnchor}
              selectionGeometry={selectionGeometry}
              showTtsBar={ttsOccupyingBottom}
              showHeaderFooter={showHeaderFooter}
              selectionText={selectionText}
              deleteMenu={deleteMenu}
              isLight={isLight}
              isModifiedHighlight={isHighlightModified}
              onOpenNote={openHighlightNoteModal}
              onToggleColors={() =>
                setDeleteMenu((prev) =>
                  prev ? { ...prev, showColors: !prev.showColors } : prev,
                )
              }
              colorOrder={colorOrder}
              onChangeColor={handleChangeHighlightColorWithHint}
              onReorderColors={handleReorderHighlightColors}
              onDeleteHighlight={(cfi) => void handleRemoveHighlight(cfi)}
              onSaveHighlightChanges={handleFinalizePendingHighlight}
              onCloseDeleteMenu={closeContextUI}
              onDefine={handleDictionaryLookup}
              onCopySelection={handleCopySelection}
              onSearchSelection={handleSearchSelection}
              onHighlightSelection={handleFinalizePendingHighlight}
              onCloseSelection={closeContextUI}
            />
          )}

        {/* RETURN TO ORIGINAL POSITION AFTER JUMPING VIA HIGHLIGHT, CHAPTER, OR SEARCH */}
        {showReturnPositionBar && (
          <ReturnPositionBar
            isLight={isLight}
            showTtsBar={ttsOccupyingBottom}
            ttsBarRect={showTtsBar ? ttsBarRect : null}
            hasSyncNotice={Boolean(syncNotice)}
            hasBottomOverlay={
              readingMode === "paginated" && showHeaderFooter
            }
            onReturn={() => void handleReturnToOriginalPosition()}
            onDismiss={handleDismissReturnPosition}
          />
        )}

        {/* FLOATING READ ALOUD MINI-PLAYER */}
        {showTtsBar && (
          <ReadAloudPlayer
            isLight={isLight}
            ttsStage={ttsStage}
            ttsDownloadPercent={ttsDownloadPercent}
            ttsError={ttsError}
            ttsSpeed={ttsSpeed}
            ttsIsPlaying={ttsIsPlaying}
            containerRef={readerViewportRef}
            readingMode={readingMode}
            isDoublePage={isDoublePage}
            hasTopOverlay={showHeaderFooter}
            hasBottomOverlay={
              readingMode === "paginated" && showHeaderFooter
            }
            ttsHighlightVersion={ttsHighlightVersion}
            savedPosition={ttsPlayerPosition}
            onSavedPositionChange={setTtsPlayerPosition}
            getActiveSentenceRects={getActiveSentenceRects}
            onBarRectChange={setTtsBarRect}
            onDismissError={() => setTtsError(null)}
            onCycleSpeed={cycleTtsSpeed}
            onStepSentence={handleStepTtsSentence}
            onTogglePlayPause={handleToggleTtsPlayPause}
            onClose={closeReadAloud}
          />
        )}

        {/* READER SYNC NOTIFICATION TOAST */}
        {syncNotice && (
          <ReaderSyncToast
            syncNotice={syncNotice}
            isLight={isLight}
            showTtsBar={ttsOccupyingBottom}
            onDismiss={dismissSyncNotice}
          />
        )}
      </div>

      {/* FOOTER (PERSISTENT OR EXPANDED CONTROLS) */}
      <ReaderFooter
        isLight={isLight}
        showHeaderFooter={showHeaderFooter}
        showSidebar={showSidebar}
        pageInfo={pageInfo}
        currentChapter={currentChapter}
        currentPercentage={currentPercentage}
        fontSize={fontSize}
        nextTheme={getToggledLightDarkTheme(
          theme,
          selectedLightTheme,
          selectedDarkTheme,
        )}
        readingMode={readingMode}
        showFontMenu={showFontMenu}
        ttsBarOpen={ttsBarOpen}
        onExpandFooter={() => setShowHeaderFooter(true)}
        onToggleFontMenu={() => setShowFontMenu((prev) => !prev)}
        onChangeFontSize={changeFontSize}
        onToggleTheme={toggleLightDarkTheme}
        onChangeReadingMode={handleChangeReadingMode}
        onOpenReadAloud={handleOpenReadAloud}
        onPrevPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          markSyncExplicitNavigation();
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.prev();
        }}
        onNextPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          markSyncExplicitNavigation();
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.next();
        }}
        onOpenSearch={handleSearchSelection}
      />

      {/* HIGHLIGHT COLOR DEFAULT NOTIFICATION (above reader bars/Read Aloud) */}
      {colorNotice && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-md pointer-events-none"
          style={{
            bottom: ttsOccupyingBottom
              ? 190
              : showHeaderFooter
                ? 88
                : 40,
          }}
        >
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto neo-floating flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-bold"
          >
            <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-success-soft text-neo-success-soft-ink flex items-center justify-center shrink-0">
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </span>
            <span className="flex-1 leading-snug">{colorNotice}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={dismissColorNotice}
              className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      )}
      </div>

      {photoViewerUrl && (
        <ImageViewerModal
          url={photoViewerUrl}
          theme={theme}
          bookTitle={bookData.name.replace(/\.epub$/i, "")}
          onClose={() => setPhotoViewerUrl(null)}
        />
      )}

      {dictionaryPromptQuery !== null && (
        <DictionaryPromptModal
          theme={theme}
          query={dictionaryPromptQuery}
          onCancel={handleDictionaryPromptCancel}
          onDecline={handleDictionaryPromptDeclined}
          onDownloaded={handleDictionaryPromptDownloaded}
        />
      )}

      <HighlightColorInfoModal
        isOpen={showHighlightColorInfo}
        theme={theme}
        colorOrder={colorOrder}
        onClose={() => setShowHighlightColorInfo(false)}
      />

      {definitionResult && (
        <DictionaryDefinitionModal
          theme={theme}
          result={definitionResult}
          onDefine={handleDefinitionModalLookup}
          onClose={() => setDefinitionResult(null)}
        />
      )}
    </div>
  );
}