import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import localforage from "localforage";
import type { ReaderProps } from "./readerProps";
import type { NoteModalState, ReadingMode } from "./readerUtils";
import { usePdfDocument } from "./pdf/usePdfDocument";
import PdfPasswordModal from "./pdf/PdfPasswordModal";
import PdfExtractedModeModal from "./pdf/PdfExtractedModeModal";
import type { PdfDocumentHandle } from "./pdf/PdfDocumentView";
import { PdfPageRegistry } from "./pdf/pdfPageRuntime";
import { usePdfHighlights } from "./pdf/usePdfHighlights";
import { usePdfSelection } from "./pdf/usePdfSelection";
import { usePdfReadAloud } from "./pdf/usePdfReadAloud";
import { usePdfReadingStats } from "./pdf/usePdfReadingStats";
import { usePdfReaderSync } from "./pdf/usePdfReaderSync";
import PdfReaderView from "./pdf/PdfReaderView";
import {
  getToggledLightDarkTheme,
  isLightShelfTheme,
  type ShelfTheme,
} from "../../theme";
import {
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "../../utils/highlightColors";
import type { PdfPointAnchor } from "../../pdf/pdfText";
import type { PdfSession } from "../../pdf/pdfSession";
import {
  findPdfChapterForPage,
  type FlatOutlineEntry,
} from "../../pdf/pdfOutline";
import { stripBookExtension } from "../../utils/bookFormat";
import { touchSettingsMeta } from "../../utils/sync";
import type { FloatingBarPosition } from "./useDraggableFloatingBar";
import type { ViewportRect } from "../../utils/readAloud";
import { useReaderChromeEffects } from "./useReaderChromeEffects";
import { usePdfViewerInteractions } from "./pdf/usePdfViewerInteractions";
import { usePdfKeyboardShortcuts } from "./pdf/usePdfKeyboardShortcuts";
import { usePdfDictionary } from "./pdf/usePdfDictionary";
import { usePdfSessionMetadata } from "./pdf/usePdfSessionMetadata";
import { usePdfNavigationActions } from "./pdf/usePdfNavigationActions";
import {
  PDF_TEXT_SIZE_MAX,
  PDF_TEXT_SIZE_MIN,
  PDF_ZOOM_MAX,
  PDF_EXTRACTED_TEXT_SETTING_KEY,
  PDF_ZOOM_MIN,
  usePdfReaderSettings,
} from "./pdf/usePdfReaderSettings";
import { usePdfHighlightActions } from "./pdf/usePdfHighlightActions";
import { usePdfProgressPersistence } from "./pdf/usePdfProgressPersistence";

export default function PdfReader({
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
}: ReaderProps) {
  const bookTitle = useMemo(
    () => stripBookExtension(bookData.name),
    [bookData.name],
  );
  const {
    status,
    session,
    errorMessage,
    passwordError,
    submitPassword,
  } = usePdfDocument(bookData);

  const [theme, setTheme] = useState<ShelfTheme>(initialTheme ?? "dark");
  const themeRef = useRef(theme);
  themeRef.current = theme;
  useEffect(() => {
    if (!initialTheme || initialTheme === themeRef.current) return;
    themeRef.current = initialTheme;
    setTheme(initialTheme);
  }, [initialTheme]);
  const isLight = isLightShelfTheme(theme);
  const nextTheme = getToggledLightDarkTheme(
    theme,
    selectedLightTheme,
    selectedDarkTheme,
  );
  const colorOrder = useMemo(
    () => normalizeHighlightColorOrder(highlightColorOrder),
    [highlightColorOrder],
  );
  const colorOrderRef = useRef(colorOrder);
  colorOrderRef.current = colorOrder;

  // Refs
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const readerViewportRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const documentHandleRef = useRef<PdfDocumentHandle | null>(null);
  const [registry] = useState(() => new PdfPageRegistry());
  const isClosingRef = useRef(false);
  const handleCloseRef = useRef<() => Promise<void> | void>(() => {});
  const hasUserInputRef = useRef(false);
  const hasCompletedInitialDisplayRef = useRef(false);
  const isApplyingSyncProgressRef = useRef(false);
  const initialRestoreStartedRef = useRef(false);
  const initialRestoreDoneRef = useRef(false);
  const lastKnownAnchorRef = useRef<string | null>(null);
  const lastWrittenAnchorRef = useRef<string | null>(null);
  const lastPositionStatsKeyRef = useRef<string>("");
  const lastStatsAtRef = useRef(0);
  const lastStatsPageRef = useRef(1);
  const currentAnchorRef = useRef<PdfPointAnchor>({ page: 1, offset: 0 });
  const numPagesRef = useRef(0);
  const outlineFlatRef = useRef<FlatOutlineEntry[]>([]);
  const currentChapterRef = useRef("Page 1");
  const currentPercentageRef = useRef(0);
  const progressWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingProgressAnchorRef = useRef<PdfPointAnchor | null>(null);
  const pendingRelayoutAnchorRef = useRef<PdfPointAnchor | null>(null);
  const pendingBarToggleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const openedImageBlobUrlsRef = useRef<string[]>([]);
  const closeContextUIRef = useRef<() => void>(() => {});
  const closeNoteModalRef = useRef<() => void>(() => {});
  const closeSearchOverlayRef = useRef<() => void>(() => {});
  const closeSidebarOverlayRef = useRef<() => void>(() => {});
  const openNoteModalRef = useRef<(cfi: string) => void>(() => {});
  const openImageRef = useRef<(url: string) => void>(() => {});
  const suppressClickUntilRef = useRef(0);
  const readingJumpMarkerRef = useRef<
    ((anchor: PdfPointAnchor) => void) | null
  >(null);

  // State
  const [currentAnchor, setCurrentAnchor] = useState<PdfPointAnchor>({
    page: 1,
    offset: 0,
  });
  const [currentPercentage, setCurrentPercentage] = useState(0);
  const [currentChapter, setCurrentChapter] = useState("Page 1");
  const [currentChapterHref, setCurrentChapterHref] = useState("");
  const [showHeaderFooter, setShowHeaderFooter] = useState(false);
  const [showFontMenu, setShowFontMenu] = useState(false);
  const showFontMenuRef = useRef(showFontMenu);
  showFontMenuRef.current = showFontMenu;
  const [showSidebar, setShowSidebar] = useState(false);
  const showSidebarRef = useRef(showSidebar);
  showSidebarRef.current = showSidebar;
  const [sidebarTab, setSidebarTab] = useState<
    "toc" | "highlights" | "photos"
  >("toc");
  const [highlightsSearch, setHighlightsSearch] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const showSearchRef = useRef(showSearch);
  showSearchRef.current = showSearch;
  const [noteModal, setNoteModal] = useState<NoteModalState | null>(null);
  const noteModalStateRef = useRef(noteModal);
  noteModalStateRef.current = noteModal;
  const [searchQuery, setSearchQuery] = useState("");
  const [ttsPlayerPosition, setTtsPlayerPosition] =
    useState<FloatingBarPosition | null>(null);
  const [ttsBarRect, setTtsBarRect] = useState<ViewportRect | null>(null);
  const [displayReady, setDisplayReady] = useState(false);
  const [showExtractedModeInfo, setShowExtractedModeInfo] = useState(false);

  const clearPendingBarToggleTimer = useCallback(() => {
    if (pendingBarToggleTimerRef.current) {
      clearTimeout(pendingBarToggleTimerRef.current);
      pendingBarToggleTimerRef.current = null;
    }
  }, []);

  const {
    readingMode,
    setReadingMode,
    readingModeRef,
    settingsLoaded,
    zoomPercent,
    setZoomPercent,
    zoomPercentRef,
    extractedText,
    setExtractedText,
    extractedTextRef,
    textSizePercent,
    setTextSizePercent,
    textSizePercentRef,
    backwardsOnly,
    setBackwardsOnly,
    backwardsOnlyRef,
  } = usePdfReaderSettings();
  const effectiveReadingMode: ReadingMode = readingMode;
  const effectiveReadingModeRef = useRef<ReadingMode>(readingMode);
  effectiveReadingModeRef.current = readingMode;

  const handleChapterUpdate = useCallback((label: string, href: string) => {
    currentChapterRef.current = label;
    setCurrentChapter(label);
    setCurrentChapterHref(href);
  }, []);

  const handleSessionChange = useCallback(
    (nextSession: PdfSession | null) => {
      setDisplayReady(false);
      initialRestoreStartedRef.current = false;
      initialRestoreDoneRef.current = false;
      hasCompletedInitialDisplayRef.current = false;
      lastKnownAnchorRef.current = null;
      lastWrittenAnchorRef.current = null;
      lastPositionStatsKeyRef.current = "";
      lastStatsAtRef.current = 0;
      lastStatsPageRef.current = 1;
      pendingProgressAnchorRef.current = null;
      pendingRelayoutAnchorRef.current = null;
      currentAnchorRef.current = { page: 1, offset: 0 };
      currentPercentageRef.current = 0;
      currentChapterRef.current = "Page 1";
      setCurrentAnchor({ page: 1, offset: 0 });
      setCurrentPercentage(0);
      setCurrentChapter("Page 1");
      setCurrentChapterHref("");
      if (!nextSession) {
        outlineFlatRef.current = [];
      }
    },
    [],
  );

  const {
    sessionReadyFor,
    sizesLoadedFor,
    numPages,
    pageSizes,
    toc,
  } = usePdfSessionMetadata({
    session,
    registry,
    numPagesRef,
    outlineFlatRef,
    getCurrentPage: () => currentAnchorRef.current.page,
    onSessionChange: handleSessionChange,
    onChapterUpdate: handleChapterUpdate,
  });

  const viewMounted =
    status === "ready" &&
    Boolean(session) &&
    sessionReadyFor === session &&
    settingsLoaded;

  useEffect(() => {
    if (!viewMounted) return;
    let cancelled = false;
    void (async () => {
      try {
        const seen = await localforage.getItem<boolean>(
          "reader-pdf-extracted-info-seen",
        );
        if (cancelled || seen === true) return;
        await localforage.setItem("reader-pdf-extracted-info-seen", true);
        if (!cancelled) setShowExtractedModeInfo(true);
      } catch {
        // Ignore storage failures; informational modal is non-critical.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewMounted]);
  const layoutVersion = extractedText
    ? `text:${textSizePercent}:${readingMode}`
    : `${readingMode}:${zoomPercent}`;

  const getChapterLabel = useCallback((pageNumber: number): string => {
    const flat = outlineFlatRef.current;
    if (flat.length === 0) return `Page ${pageNumber}`;
    const helpful = findPdfChapterForPage(flat, pageNumber);
    return helpful.href ? helpful.label : `Page ${pageNumber}`;
  }, []);

  const highlights = usePdfHighlights({
    bookId: bookData.id,
    session,
    numPages,
    getChapterLabel,
  });

  const canTurnPageForSelection = useCallback(
    (dir: "prev" | "next") =>
      documentHandleRef.current?.canTurnPage(dir) ?? false,
    [],
  );
  const turnPageForSelection = useCallback(
    async (dir: "prev" | "next") => {
      const handle = documentHandleRef.current;
      if (!handle || !handle.canTurnPage(dir)) return "boundary" as const;
      const turned = await handle.turnPage(dir);
      return turned ? ("turned" as const) : ("unavailable" as const);
    },
    [],
  );

  const selection = usePdfSelection({
    session,
    enabled: viewMounted,
    registry,
    viewerRef,
    readerViewportRef,
    layoutVersion,
    highlightsList: highlights.highlightsList,
    addHighlight: highlights.addHighlight,
    updateHighlightRange: highlights.updateHighlightRange,
    removeHighlight: highlights.removeHighlight,
    changeHighlightColor: highlights.changeHighlightColor,
    getHighlight: highlights.getHighlight,
    getDefaultColor: () => colorOrderRef.current[0] ?? "yellow",
    onOpenNoteModal: (cfi) => openNoteModalRef.current(cfi),
    onInteractionStart: clearPendingBarToggleTimer,
    readingModeRef: effectiveReadingModeRef,
    canTurnPageForSelection,
    turnPageForSelection,
    openImageRef,
  });
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const {
    closeContextUI,
    clearSelectionForOverlay,
    handleChangeHighlightColor,
    handleRemoveHighlight,
    finalizePendingHighlight,
  } = selection;

  const {
    showHighlightColorInfo,
    setShowHighlightColorInfo,
    colorNotice,
    colorNoticeTimerRef,
    highlightColorHintSeenRef,
    dismissColorNotice,
    handleReorderHighlightColors,
    handleChangeHighlightColorWithHint,
  } = usePdfHighlightActions({
    colorOrderRef,
    onHighlightColorOrderChange,
    changeHighlightColor: handleChangeHighlightColor,
  });

  const {
    dictionaryPromptQuery,
    definitionResult,
    handleDictionaryLookup,
    handleDefinitionModalLookup,
    handleDictionaryPromptDownloaded,
    handleDictionaryPromptDeclined,
    handleDictionaryPromptCancel,
    closeDefinition,
  } = usePdfDictionary({
    themeRef,
    closeContextUI,
    getSelectionText: () => selectionRef.current.selectionText,
  });
  const overlayBlocking = Boolean(
    showSidebar ||
      showSearch ||
      noteModal ||
      dictionaryPromptQuery !== null ||
      definitionResult ||
      showHighlightColorInfo ||
      showKeybinds ||
      showExtractedModeInfo,
  );
  const overlayBlockingRef = useRef(overlayBlocking);
  overlayBlockingRef.current = overlayBlocking;

  const visibleHighlightSegments = useMemo(() => {
    if (!selection.hiddenHighlightKey) return highlights.highlightSegmentsByPage;
    const hiddenKey = selection.hiddenHighlightKey;
    const filtered = new Map<number, typeof highlights.highlightSegmentsByPage extends Map<number, infer V> ? V : never>();
    for (const [page, segments] of highlights.highlightSegmentsByPage) {
      const remaining = segments.filter((segment) => segment.key !== hiddenKey);
      if (remaining.length > 0) filtered.set(page, remaining);
    }
    return filtered;
  }, [highlights.highlightSegmentsByPage, selection.hiddenHighlightKey]);

  const getCurrentAnchor = useCallback((): PdfPointAnchor => {
    return documentHandleRef.current?.getCurrentAnchor() ?? currentAnchorRef.current;
  }, []);

  const goToAnchor = useCallback(
    async (
      anchor: PdfPointAnchor,
      opts?: { keepVisible?: boolean; readingJump?: boolean },
    ) => {
      if (opts?.readingJump) {
        readingJumpMarkerRef.current?.(anchor);
      }
      const handle = documentHandleRef.current;
      if (!handle) return;
      await handle.goToAnchor(
        anchor,
        opts?.keepVisible ? { keepVisible: true } : undefined,
      );
    },
    [],
  );

  const tts = usePdfReadAloud({
    session,
    numPages,
    registry,
    viewerRef,
    theme,
    readingMode: effectiveReadingMode,
    bookTitle,
    isClosingRef,
    hasUserInputRef,
    extractedText,
    getCurrentAnchor,
    getCurrentChapter: () => currentChapterRef.current,
    goToAnchor,
  });
  const ttsHookRef = useRef(tts);
  ttsHookRef.current = tts;
  const pauseReadAloudRef = useRef(tts.pauseReadAloud);
  pauseReadAloudRef.current = tts.pauseReadAloud;
  const closeReadAloudRef = useRef(tts.closeReadAloud);
  closeReadAloudRef.current = tts.closeReadAloud;

  const stats = usePdfReadingStats({
    bookId: bookData.id,
    session,
    overlayOpen: overlayBlocking,
    isClosingRef,
    hasCompletedInitialDisplayRef,
    getCurrentPercentage: () => currentPercentageRef.current,
    getCurrentAnchor,
  });
  const {
    initReadingAnchor,
    markReadingJump,
    onPositionChange: recordPositionStats,
    flushClosingPercentage,
  } = stats;
  readingJumpMarkerRef.current = markReadingJump;

  const {
    handlePositionChange,
    flushProgressWrite,
    clearPendingProgressTimer,
  } = usePdfProgressPersistence({
    bookId: bookData.id,
    session,
    settingsLoaded,
    sessionReadyFor,
    sizesLoadedFor,
    numPagesRef,
    outlineFlatRef,
    documentHandleRef,
    currentAnchorRef,
    currentPercentageRef,
    currentChapterRef,
    initialRestoreStartedRef,
    initialRestoreDoneRef,
    hasCompletedInitialDisplayRef,
    isApplyingSyncProgressRef,
    lastKnownAnchorRef,
    lastWrittenAnchorRef,
    lastPositionStatsKeyRef,
    lastStatsAtRef,
    lastStatsPageRef,
    progressWriteTimerRef,
    pendingProgressAnchorRef,
    setCurrentAnchor,
    setCurrentPercentage,
    setCurrentChapter,
    setCurrentChapterHref,
    setDisplayReady,
    initReadingAnchor,
    recordPositionStats,
  });

  const setZoomTo = useCallback(
    (
      raw: number,
      anchorOverride?: PdfPointAnchor,
      options?: { skipAnchorRestore?: boolean },
    ) => {
      const next = Math.min(
        PDF_ZOOM_MAX,
        Math.max(PDF_ZOOM_MIN, Math.round(raw)),
      );
      const prev = zoomPercentRef.current;
      if (next === prev) return;
      const anchor =
        anchorOverride ??
        documentHandleRef.current?.getCurrentAnchor() ??
        currentAnchorRef.current;
      if (!options?.skipAnchorRestore) {
        pendingRelayoutAnchorRef.current = anchor;
      }
      zoomPercentRef.current = next;
      setZoomPercent(next);
      void localforage.setItem("reader-pdf-zoom", next);
    },
    [zoomPercentRef],
  );
  const setZoomToRef = useRef(setZoomTo);
  setZoomToRef.current = setZoomTo;

  const changeZoom = useCallback((delta: number) => {
    if (extractedTextRef.current) {
      const next = Math.min(
        PDF_TEXT_SIZE_MAX,
        Math.max(PDF_TEXT_SIZE_MIN, textSizePercentRef.current + delta),
      );
      if (next === textSizePercentRef.current) return;
      pendingRelayoutAnchorRef.current =
        documentHandleRef.current?.getCurrentAnchor() ??
        currentAnchorRef.current;
      textSizePercentRef.current = next;
      setTextSizePercent(next);
      void localforage.setItem("reader-pdf-text-size", next);
      return;
    }
    setZoomToRef.current(zoomPercentRef.current + delta);
  }, [
    extractedTextRef,
    setTextSizePercent,
    textSizePercentRef,
    zoomPercentRef,
  ]);

  // Restore anchor after zoom / reading mode changes. Apply synchronously in
  // the layout phase so mode-switch effects (virtualized range sync / snapshot
  // persistence) cannot observe a transient scroll position at page 1.
  useLayoutEffect(() => {
    const anchor = pendingRelayoutAnchorRef.current;
    if (!anchor) return;
    pendingRelayoutAnchorRef.current = null;
    void goToAnchor(anchor, { readingJump: true });
  }, [extractedText, goToAnchor, readingMode, textSizePercent, zoomPercent]);

  // Preserve reading position across window / orientation resizes
  useEffect(() => {
    if (!viewMounted) return;
    let resizeAnchor: PdfPointAnchor | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleResize = () => {
      if (!resizeAnchor) {
        resizeAnchor =
          documentHandleRef.current?.getCurrentAnchor() ??
          currentAnchorRef.current;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const anchor = resizeAnchor;
        resizeAnchor = null;
        if (!anchor || isClosingRef.current) return;
        void goToAnchor(anchor, { readingJump: true });
      }, 180);
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
      if (timer) clearTimeout(timer);
    };
  }, [goToAnchor, viewMounted]);

  const toggleLightDarkTheme = useCallback(() => {
    const next = getToggledLightDarkTheme(
      themeRef.current,
      selectedLightTheme,
      selectedDarkTheme,
    );
    themeRef.current = next;
    setTheme(next);
    onThemeChange?.(next);
    void localforage.setItem("reader-theme", next);
    void touchSettingsMeta("theme");
  }, [onThemeChange, selectedDarkTheme, selectedLightTheme]);

  const handleChangeReadingMode = useCallback(
    (nextMode: ReadingMode) => {
      if (nextMode === readingModeRef.current) return;
      const anchor =
        documentHandleRef.current?.getCurrentAnchor() ??
        currentAnchorRef.current;
      pendingRelayoutAnchorRef.current = anchor;
      if (ttsHookRef.current.ttsBarOpenRef.current) {
        ttsHookRef.current.resetReadAloud();
      }
      closeContextUI();
      setShowFontMenu(false);
      setShowHeaderFooter(false);
      readingModeRef.current = nextMode;
      setReadingMode(nextMode);
      void localforage.setItem("reader-reading-mode", nextMode);
    },
    [closeContextUI],
  );

  const handleToggleExtractedTextMode = useCallback(() => {
    const next = !extractedTextRef.current;
    const anchor =
      documentHandleRef.current?.getCurrentAnchor() ??
      currentAnchorRef.current;
    pendingRelayoutAnchorRef.current = anchor;
    if (ttsHookRef.current.ttsBarOpenRef.current) {
      ttsHookRef.current.resetReadAloud();
    }
    closeContextUI();
    setShowFontMenu(false);
    setShowHeaderFooter(false);
    extractedTextRef.current = next;
    setExtractedText(next);
    void localforage.setItem(PDF_EXTRACTED_TEXT_SETTING_KEY, next);
  }, [closeContextUI]);

  const turnPage = useCallback((dir: "prev" | "next") => {
    if (isClosingRef.current) return;
    const activeTts = ttsHookRef.current;
    if (activeTts.ttsBarOpenRef.current) {
      activeTts.pauseReadAloud(true);
    }
    hasUserInputRef.current = true;
    clearPendingBarToggleTimer();
    void documentHandleRef.current?.turnPage(dir);
  }, [clearPendingBarToggleTimer]);
  const turnPageRef = useRef(turnPage);
  turnPageRef.current = turnPage;

  const openOverlay = useCallback(
    (setOpen: (open: boolean) => void) => {
      closeContextUI();
      clearPendingBarToggleTimer();
      setShowHeaderFooter(false);
      setShowFontMenu(false);
      setOpen(true);
    },
    [clearPendingBarToggleTimer, closeContextUI],
  );

  const {
    returnOriginCfi,
    photoViewerUrl,
    handleCopySelection,
    handleSearchSelection,
    handleSelectSearchResult,
    handleSelectTocItem,
    handleSelectHighlight,
    handleReturnToOriginalPosition,
    handleDismissReturnPosition,
    handleOpenNoteModal,
    handleCloseNoteModal,
    handleSaveHighlightNote,
    handleLinkClick,
    handleOpenPhoto,
    handleClosePhotoViewer,
    handleOpenReadAloud,
  } = usePdfNavigationActions({
    selectionRef,
    ttsRef: ttsHookRef,
    themeRef,
    currentAnchorRef,
    hasUserInputRef,
    openNoteModalRef,
    goToAnchor,
    closeContextUI,
    clearPendingBarToggleTimer,
    openOverlay,
    setShowSearch,
    setSearchQuery,
    setShowSidebar,
    setShowHeaderFooter,
    setShowFontMenu,
    getHighlight: highlights.getHighlight,
    saveHighlightNote: highlights.saveHighlightNote,
    setNoteModal,
  });
  const handleOpenPhotoWithFocus = useCallback(
    (url: string) => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      handleOpenPhoto(url);
    },
    [handleOpenPhoto],
  );
  const handleClosePhotoViewerWithFocus = useCallback(() => {
    handleClosePhotoViewer();
    requestAnimationFrame(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      readerViewportRef.current?.focus?.({ preventScroll: true });
    });
  }, [handleClosePhotoViewer]);
  openImageRef.current = handleOpenPhotoWithFocus;

  const handleToggleBackwardsOnly = useCallback(() => {
    const next = !backwardsOnlyRef.current;
    backwardsOnlyRef.current = next;
    setBackwardsOnly(next);
    void localforage.setItem("reader-search-backwards-only", next);
  }, []);

  const pdfThumbnailSource = useMemo(() => {
    if (!session) return null;
    return {
      numPages: session.numPages,
      renderThumbnail: async (pageNumber: number) => {
        const { renderPdfPageThumbnail } = await import("../../pdf/pdfSession");
        return renderPdfPageThumbnail(session, pageNumber, 360);
      },
    };
  }, [session]);

  const flushClosingRef = useRef(flushClosingPercentage);
  flushClosingRef.current = flushClosingPercentage;

  const handleClose = useCallback(async () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    clearPendingBarToggleTimer();
    closeContextUI();
    ttsHookRef.current.resetReadAloud();
    try {
      if (documentHandleRef.current && initialRestoreDoneRef.current) {
        pendingProgressAnchorRef.current =
          documentHandleRef.current.getCurrentAnchor();
      }
      await flushProgressWrite();
      await flushClosingRef.current();
    } catch (err) {
      console.error("Failed to close PDF reader:", err);
    } finally {
      onClose();
    }
  }, [
    clearPendingBarToggleTimer,
    closeContextUI,
    flushProgressWrite,
    onClose,
  ]);
  handleCloseRef.current = handleClose;

  usePdfKeyboardShortcuts({
    turnPage,
    toggleLightDarkTheme,
    handleClose,
    onOpenKeybinds,
    onCloseKeybinds,
    showKeybinds,
    tts,
    noteModalStateRef,
    showSearchRef,
    showSidebarRef,
    readingModeRef: effectiveReadingModeRef,
    numPagesRef,
    documentHandleRef,
    hasUserInputRef,
    viewerRef,
    setNoteModal,
    setShowSearch,
    setShowSidebar,
    markReadingJumpRef: readingJumpMarkerRef,
  });

  const { pageOverscroll } = usePdfViewerInteractions({
    viewMounted,
    session,
    viewerRef,
    readerViewportRef,
    documentHandleRef,
    selectionRef,
    ttsRef: ttsHookRef,
    readingModeRef: effectiveReadingModeRef,
    overlayBlockingRef,
    showFontMenuRef,
    zoomPercent,
    zoomPercentRef,
    layoutVersion,
    currentAnchorRef,
    pendingBarToggleTimerRef,
    suppressClickUntilRef,
    isClosingRef,
    hasUserInputRef,
    setShowFontMenu,
    setShowHeaderFooter,
    turnPageRef,
    setZoomToRef,
    isTouchSelecting: selection.isTouchSelecting,
  });

  const clearAnchorTimers = useCallback(() => {
    clearPendingProgressTimer();
  }, [clearPendingProgressTimer]);

  const sync = usePdfReaderSync({
    bookId: bookData.id,
    syncUpdate,
    ready: displayReady,
    isClosingRef,
    hasUserInputRef,
    isApplyingSyncProgressRef,
    ttsBarOpenRef: tts.ttsBarOpenRef,
    pauseReadAloudRef,
    setTheme: (nextThemeValue: ShelfTheme) => {
      themeRef.current = nextThemeValue;
      setTheme(nextThemeValue);
    },
    reloadHighlights: highlights.reloadFromStorage,
    clearSelectionAndMenusForSync: clearSelectionForOverlay,
    goToAnchor,
    getCurrentAnchor,
    initReadingAnchor,
  });

  // Back handlers / close registration / pull-to-refresh
  useReaderChromeEffects({
    showSearch,
    closeSearchOverlayRef,
    showSidebar,
    closeSidebarOverlayRef,
    noteModal,
    closeNoteModalRef,
    contextCardAnchor: selection.contextCardAnchor,
    selectionText: selection.selectionText,
    deleteMenu: selection.deleteMenu,
    showFontMenu,
    closeContextUIRef,
    setShowFontMenu,
    highlightColorHintSeenRef,
    colorNoticeTimerRef,
    ttsBarOpen: tts.ttsBarOpen,
    closeReadAloudRef,
    onRegisterClose,
    handleCloseRef,
    clearAnchorTimers,
    pendingBarToggleTimerRef,
    openedImageBlobUrlsRef,
  });
  closeSearchOverlayRef.current = () => setShowSearch(false);
  closeSidebarOverlayRef.current = () => setShowSidebar(false);
  closeNoteModalRef.current = handleCloseNoteModal;
  closeContextUIRef.current = closeContextUI;

  // Close font menu when clicking outside the footer
  useEffect(() => {
    if (!showFontMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-reader-footer")) return;
      setShowFontMenu(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [showFontMenu]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (progressWriteTimerRef.current) {
        clearTimeout(progressWriteTimerRef.current);
        progressWriteTimerRef.current = null;
      }
      if (colorNoticeTimerRef.current) {
        clearTimeout(colorNoticeTimerRef.current);
        colorNoticeTimerRef.current = null;
      }
      registry.clear();
    };
  }, [registry]);

  const handleOpenSidebar = useCallback(() => {
    openOverlay(setShowSidebar);
  }, [openOverlay]);

  const handleOpenSearch = useCallback(() => {
    openOverlay(setShowSearch);
  }, [openOverlay]);

  const handleCloseSidebar = useCallback(() => {
    setShowSidebar(false);
  }, []);

  const handleCloseSearch = useCallback(() => {
    setShowSearch(false);
  }, []);

  const handlePrevPage = useCallback(() => {
    turnPage("prev");
  }, [turnPage]);

  const handleNextPage = useCallback(() => {
    turnPage("next");
  }, [turnPage]);

  const handleFinalizeHighlightRequest = useCallback(() => {
    void finalizePendingHighlight();
  }, [finalizePendingHighlight]);

  const handleRemoveHighlightRequest = useCallback(
    (cfi: string) => {
      void handleRemoveHighlight(cfi);
    },
    [handleRemoveHighlight],
  );

  const handleRequestColorChange = useCallback(
    (cfi: string, color: HighlightColor) => {
      handleChangeHighlightColorWithHint(cfi, color);
    },
    [handleChangeHighlightColorWithHint],
  );

  const thumbnailSource = useMemo(
    () =>
      pdfThumbnailSource ?? {
        numPages: 0,
        renderThumbnail: async () => "",
      },
    [pdfThumbnailSource],
  );

  if (status === "error") {
    return (
      <div
        className={`theme-${theme} neo-reader-paper absolute inset-0 flex items-center justify-center p-4`}
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "var(--neo-safe-bottom)",
        }}
      >
        <div className="neo-panel p-6 max-w-md w-full text-center flex flex-col gap-4">
          <p className="text-base font-bold">Could not open PDF</p>
          <p className="text-xs sm:text-sm font-medium text-neo-muted">
            {errorMessage ?? "This PDF could not be opened."}
          </p>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleClose()}
              className="neo-btn neo-btn--sm"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (
    status !== "ready" ||
    !session ||
    sessionReadyFor !== session ||
    !settingsLoaded
  ) {
    return (
      <div
        className={`theme-${theme} neo-reader-paper absolute inset-0 flex items-center justify-center`}
        role="status"
        aria-live="polite"
      >
        <span className="text-sm font-bold">Opening book…</span>
        {status === "password" && (
          <PdfPasswordModal
            fileName={bookTitle}
            errorMessage={passwordError}
            onSubmit={submitPassword}
            onCancel={() => void handleClose()}
          />
        )}
      </div>
    );
  }

  return (
    <>
      <PdfReaderView
        bookData={bookData}
        theme={theme}
        isLight={isLight}
        nextTheme={nextTheme}
        onCloseBook={() => void handleClose()}
        readerContainerRef={readerContainerRef}
        readerViewportRef={readerViewportRef}
        viewerRef={viewerRef}
        session={session}
        numPages={numPages}
        pageSizes={pageSizes}
        registry={registry}
        readingMode={effectiveReadingMode}
        zoomPercent={zoomPercent}
        pageOverscroll={pageOverscroll}
        extractedTextMode={extractedText}
        textSizePercent={textSizePercent}
        documentHandleRef={documentHandleRef}
        highlightSegmentsByPage={visibleHighlightSegments}
        ttsHighlight={tts.ttsHighlight}
        onPositionChange={handlePositionChange}
        onLinkClick={handleLinkClick}
        pdfThumbnailSource={thumbnailSource}
        selection={selection}
        layoutVersion={layoutVersion}
        onDictionaryLookup={handleDictionaryLookup}
        onDefinitionModalLookup={handleDefinitionModalLookup}
        onCopySelection={handleCopySelection}
        onSearchSelection={handleSearchSelection}
        onRequestColorChange={handleRequestColorChange}
        onRequestColorReorder={handleReorderHighlightColors}
        onRequestRemoveHighlight={handleRemoveHighlightRequest}
        onRequestFinalizeHighlight={handleFinalizeHighlightRequest}
        noteModal={noteModal}
        onCloseNoteModal={handleCloseNoteModal}
        onSaveHighlightNote={handleSaveHighlightNote}
        onOpenNoteModal={handleOpenNoteModal}
        onInputFocus={() => {}}
        showSearch={showSearch}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        backwardsOnly={backwardsOnly}
        onToggleBackwardsOnly={handleToggleBackwardsOnly}
        onCloseSearch={handleCloseSearch}
        onSelectSearchResult={handleSelectSearchResult}
        showSidebar={showSidebar}
        sidebarTab={sidebarTab}
        setSidebarTab={setSidebarTab}
        toc={toc}
        outlineFlat={outlineFlatRef.current}
        currentAnchor={currentAnchor}
        currentPercentage={currentPercentage}
        currentChapter={currentChapter}
        currentChapterHref={currentChapterHref}
        highlightsList={highlights.highlightsList}
        highlightsSearch={highlightsSearch}
        setHighlightsSearch={setHighlightsSearch}
        onSelectTocItem={handleSelectTocItem}
        onSelectHighlight={handleSelectHighlight}
        onOpenPhoto={handleOpenPhotoWithFocus}
        onCloseSidebar={handleCloseSidebar}
        showHeaderFooter={showHeaderFooter}
        setShowHeaderFooter={setShowHeaderFooter}
        showFontMenu={showFontMenu}
        setShowFontMenu={setShowFontMenu}
        onOpenSidebar={handleOpenSidebar}
        onChangeZoom={changeZoom}
        onToggleTheme={toggleLightDarkTheme}
        onChangeReadingMode={handleChangeReadingMode}
        onToggleExtractedTextMode={handleToggleExtractedTextMode}
        onOpenReadAloud={handleOpenReadAloud}
        onPrevPage={handlePrevPage}
        onNextPage={handleNextPage}
        onOpenSearch={handleOpenSearch}
        ttsBarOpen={tts.ttsBarOpen}
        ttsIsPlaying={tts.ttsIsPlaying}
        ttsStage={tts.ttsStage}
        ttsDownloadPercent={tts.ttsDownloadPercent}
        ttsSpeed={tts.ttsSpeed}
        ttsError={tts.ttsError}
        ttsHighlightVersion={tts.ttsHighlightVersion}
        ttsPlayerPosition={ttsPlayerPosition}
        setTtsPlayerPosition={setTtsPlayerPosition}
        ttsBarRect={ttsBarRect}
        setTtsBarRect={setTtsBarRect}
        onDismissTtsError={() => tts.setTtsError(null)}
        onCycleTtsSpeed={tts.cycleTtsSpeed}
        onToggleTtsPlayPause={tts.handleToggleTtsPlayPause}
        onStepTtsSentence={tts.handleStepTtsSentence}
        onCloseReadAloud={tts.closeReadAloud}
        getActiveSentenceRects={tts.getActiveSentenceRects}
        returnOriginCfi={returnOriginCfi}
        onReturnToOriginalPosition={handleReturnToOriginalPosition}
        onDismissReturnPosition={handleDismissReturnPosition}
        colorNotice={colorNotice}
        onDismissColorNotice={dismissColorNotice}
        colorOrder={colorOrder}
        showHighlightColorInfo={showHighlightColorInfo}
        onCloseHighlightColorInfo={() => setShowHighlightColorInfo(false)}
        syncNotice={sync.syncNotice}
        onDismissSyncNotice={sync.dismissSyncNotice}
        photoViewerUrl={photoViewerUrl}
        onClosePhotoViewer={handleClosePhotoViewerWithFocus}
        dictionaryPromptQuery={dictionaryPromptQuery}
        onDictionaryPromptCancel={handleDictionaryPromptCancel}
        onDictionaryPromptDeclined={handleDictionaryPromptDeclined}
        onDictionaryPromptDownloaded={handleDictionaryPromptDownloaded}
        definitionResult={definitionResult}
        onCloseDefinition={closeDefinition}
      />
      {showExtractedModeInfo && (
        <PdfExtractedModeModal
          theme={theme}
          onClose={() => setShowExtractedModeInfo(false)}
        />
      )}
      {!displayReady && (
        <div
          className={`theme-${theme} neo-reader-paper absolute inset-0 z-50 flex items-center justify-center`}
          role="status"
          aria-live="polite"
        >
          <span className="text-sm font-bold">Opening book…</span>
        </div>
      )}
    </>
  );
}
