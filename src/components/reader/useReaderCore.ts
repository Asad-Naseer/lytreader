import { useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../../App";
import {
  isLightShelfTheme,
  type ShelfTheme,
} from "../../theme";
import type { HighlightColor } from "../../utils/highlightColors";
import {
  normalizeHighlightColorOrder,
} from "../../utils/highlightColors";
import type {
  HeldImageState,
  ImageJsScrollState,
  ScrollAnimTarget,
  SurfaceClickParams,
  ViewerGestureState,
} from "./readerDomUtils";
import {
  createInitialImageJsScrollState,
  createInitialViewerGestureState,
} from "./readerDomUtils";
import type { ReadingAnchor } from "./readerPositionAnchor";
import type { FloatingBarPosition } from "./useDraggableFloatingBar";
import type {
  NoteModalState,
  ReadingMode,
  SelectionPageTurnResult,
  TocItem,
} from "./readerUtils";
import type { DictionaryLookupResult } from "../../dictionary/types";
import type { ViewportRect } from "../../utils/readAloud";
import { createReaderHelpers } from "./readerHelpers";
import { isDoublePageViewport } from "./readerLayoutPolicy";

interface UseReaderCoreParams {
  bookData: Book;
  initialTheme?: ShelfTheme;
  highlightColorOrder?: HighlightColor[];
  showKeybinds: boolean;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
}

export function useReaderCore({
  bookData,
  initialTheme,
  highlightColorOrder,
  showKeybinds,
  onOpenKeybinds,
  onCloseKeybinds,
}: UseReaderCoreParams) {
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
  const noteModalRef = useRef<NoteModalState | null>(null);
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
    () => typeof window !== "undefined" && isDoublePageViewport(),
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

  const {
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
  } = createReaderHelpers({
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
  });
  return {
    activeContentsRef,
    activeRenditionRef,
    anchorCaptureTimerRef,
    anchorRestoreGenRef,
    anchorRestoreTimerRef,
    appliedRenditionFontSizeRef,
    awaitingPostNavRelocateRef,
    backwardsOnly,
    backwardsOnlyRef,
    backwardsOnlyUserChangedRef,
    beginExplicitNavigation,
    book,
    bookLocationsKey,
    canTurnPaginatedPageWithinChapterRef,
    clearAnchorTimers,
    clearPendingBarToggleTimer,
    clearPostNavFallbackTimer,
    colorNotice,
    colorNoticeTimerRef,
    colorOrder,
    currentChapter,
    currentChapterHref,
    currentPercentage,
    definitionResult,
    dictionaryPromptQuery,
    endExplicitNavigation,
    explicitNavigationDepthRef,
    fontSize,
    fontSizeRef,
    formatPageInfo,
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
    isRestoringAnchorRef,
    lastImageDblOpenedAtRef,
    lastKnownCfiRef,
    lastWrittenProgressCfiRef,
    liveAnchorRef,
    locationsPromiseRef,
    locationsReadyRef,
    lookupCfiRef,
    lookupScrollLeftRef,
    markSyncExplicitNavigation,
    noteModalRef,
    onCloseKeybindsRef,
    onOpenKeybindsRef,
    openImageElementRef,
    openedImageBlobUrlsRef,
    overlayCfiRef,
    overlayInputFocusedRef,
    overlayScrollLeftRef,
    pageInfo,
    pendingBarToggleTimerRef,
    pendingRestoreAnchorRef,
    photoViewerUrl,
    postNavRelocateFallbackTimerRef,
    prevBookIdRef,
    readerContainerRef,
    readerViewportRef,
    readingMode,
    readingModeLoaded,
    readingModeRef,
    readingModeUserChangedRef,
    relocatedCountRef,
    rendition,
    reopenCfiRef,
    resetReadingAnchors,
    restoreTimerRef,
    returnOriginCfi,
    scheduleLiveAnchorCapture,
    scrollAnimTargetRef,
    searchQuery,
    sessionAnchorRef,
    setBackwardsOnly,
    setBook,
    setColorNotice,
    setCurrentChapter,
    setCurrentChapterHref,
    setCurrentPercentage,
    setDefinitionResult,
    setDictionaryPromptQuery,
    setFontSize,
    setIsDoublePage,
    setPageInfo,
    setPhotoViewerUrl,
    setReadingMode,
    setReadingModeLoaded,
    setRendition,
    setReturnOriginCfi,
    setSearchQuery,
    setShowFontMenu,
    setShowHeaderFooter,
    setShowHighlightColorInfo,
    setShowSearch,
    setShowSidebar,
    setSidebarTab,
    setTheme,
    setToc,
    setTtsBarRect,
    setTtsPlayerPosition,
    showFontMenu,
    showFontMenuRef,
    showHeaderFooter,
    showHighlightColorInfo,
    showKeybindsRef,
    showSearch,
    showSearchRef,
    showSidebar,
    showSidebarRef,
    sidebarTab,
    suppressAnchorCaptureUntilRef,
    suppressImageTapUntilRef,
    suppressNoteDismissClickRef,
    theme,
    themeRef,
    toc,
    tocLookupBuiltRef,
    tocLookupRef,
    toggleThemeRef,
    ttsBarRect,
    ttsPlayerPosition,
    turnPaginatedPageWithinChapterRef,
    viewerGestureRef,
    viewerRef,
  };
}
