import localforage from "localforage";
import type { TocItem } from "./readerUtils";
import type { ReaderGesturesContext } from "./readerGestureShared";

import ePub from "epubjs";
import { READER_THEME_COLORS, isShelfTheme } from "../../theme";
import { applyMediaFixToDocument } from "./readerDocLayout";
import { attachPaginatedNavigationFix } from "./readerPaginationFix";
import { attachViewerInputListeners, registerDocContentHooks } from "./readerGestures";
import { clearHeldImageState, createInitialImageJsScrollState, createInitialViewerGestureState, getPercentageForCfi, stopImageScrollMomentum } from "./readerDomUtils";
import { restoreReadingAnchor, settleReaderLayout } from "./readerPositionAnchor";
import {
  DOUBLE_PAGE_MIN_WIDTH,
  SCROLLED_CONTENT_MAX_WIDTH,
  SCROLLED_CONTENT_PADDING_X,
  isDoublePageViewport,
} from "./readerLayoutPolicy";
import { touchProgressMeta } from "../../utils/sync";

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

export function runReaderBookInitialization(deps: Record<string, any>) {
  const {
    abandonHighlightPreview,
    activeContentsRef,
    activeRenditionRef,
    anchorCaptureTimerRef,
    anchorRestoreGenRef,
    anchorRestoreTimerRef,
    appliedRenditionFontSizeRef,
    applySyncUpdate,
    awaitingPostNavRelocateRef,
    bookData,
    bookLocationsKey,
    cancelTouchSelectionDrag,
    captureRelocationDelta,
    chapterOverscrollRef,
    clearCustomSelection,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearPostNavFallbackTimer,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    committedSelectionCfiRef,
    deleteMenuRef,
    dismissedSelectionOnPointerRef,
    endTouchSelectionDrag,
    explicitNavigationDepthRef,
    finishMouseSelectionDrag,
    fontSizeRef,
    formatPageInfo,
    formatUpdatedItemsMessage,
    getCurrentCfi,
    handleBoundaryTouchEndRef,
    handleBoundaryTouchMoveRef,
    handleBoundaryTouchStartRef,
    handleBoundaryWheelRef,
    handleSurfaceClickRef,
    hasCompletedInitialDisplayRef,
    hasCustomSelection,
    hasInitialSavedProgressRef,
    hasUserInputRef,
    heldImageRef,
    highlightGestureRef,
    imageJsScrollRef,
    initReadingAnchor,
    isApplyingSyncProgressRef,
    isClosingRef,
    isCustomSelectionDragActive,
    isMouseDownRef,
    isRestoringAnchorRef,
    isTouchSelectingRef,
    isTouchSelectionDragActive,
    lastImageDblOpenedAtRef,
    lastKnownCfiRef,
    lastSelectionChangeAtRef,
    lastTapDocRef,
    lastTapViewportRef,
    lastWrittenProgressCfiRef,
    liveAnchorRef,
    locationsPromiseRef,
    locationsReadyRef,
    moveTouchSelectionDrag,
    noteModalRef,
    onPaginatedTurnRef,
    openImageElementRef,
    pendingHighlight,
    pendingRestoreAnchorRef,
    pendingSelectionRef,
    pendingSyncUpdateRef,
    prevBookIdRef,
    promoteTouchSelection,
    readingMode,
    readingModeLoaded,
    readingModeRef,
    recordRelocatedStats,
    refreshTtsHighlightRef,
    relocatedCountRef,
    reopenCfiRef,
    resetChapterOverscrollRef,
    resetHighlightsForNewBook,
    resetReadAloud,
    resetReadingAnchors,
    resetReadingStats,
    resetSyncForNewBook,
    scheduleLiveAnchorCapture,
    schedulePointerSelectionDismissReset,
    scheduleSelectionCommit,
    scheduleSelectionEmptyCleanup,
    scrollAnimTargetRef,
    sessionAnchorRef,
    setBook,
    setContextCardAnchor,
    setCurrentChapter,
    setCurrentChapterHref,
    setCurrentPercentage,
    setDeleteMenu,
    setIsDoublePage,
    setPageInfo,
    setRendition,
    setReturnOriginCfi,
    setSelectionText,
    setTheme,
    setToc,
    showKeybindsRef,
    showReaderSyncNotice,
    showSearchRef,
    showSidebarRef,
    skipNextReadingTrackRef,
    startTouchSelectionDragFromRange,
    suppressAnchorCaptureUntilRef,
    suppressImageTapUntilRef,
    syncAppliedThemeRef,
    syncHighlightsOnRendition,
    themeRef,
    tocLookupBuiltRef,
    tocLookupRef,
    ttsBarOpenRef,
    ttsBookTitleRef,
    updateNativeMouseSelectionDrag,
    viewerGestureRef,
    viewerRef,
  } = deps;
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

    const initialDoublePage = isDoublePageViewport();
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
    let lastObservedDouble = isDoublePageViewport();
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
      const nextDouble = isDoublePageViewport();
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
        const currDouble = isDoublePageViewport();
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

    const readerBodyColor = READER_THEME_COLORS[themeRef.current as keyof typeof READER_THEME_COLORS].fg;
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
          "max-width": `${SCROLLED_CONTENT_MAX_WIDTH}px !important`,
          margin: "0 auto !important",
          padding: `0 ${SCROLLED_CONTENT_PADDING_X}px !important`,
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

    const initialReaderTheme = READER_THEME_COLORS[themeRef.current as keyof typeof READER_THEME_COLORS];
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
      lastObservedDouble = isDoublePageViewport();
      lastViewportZoomSignature = `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}@${Math.round((window.visualViewport?.scale ?? 1) * 100)}`;
      scheduleLiveAnchorCapture(60);
    };

    void loadSavedPositions();

    const trackedLocations: Promise<any> = newBook.ready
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
    };}
