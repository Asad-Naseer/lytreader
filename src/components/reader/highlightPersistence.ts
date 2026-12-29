import type {
  ContextCardAnchor,
  DeleteMenuState,
  HighlightItem,
  TocItem,
} from "./readerUtils";
import type { HighlightColor } from "../../utils/highlightColors";

export function createHighlightPersistence(deps: Record<string, any>) {
  const {
    HIGHLIGHT_COLOR_CONFIG,
    activateCustomSelection,
    activeContentsRef,
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    book,
    bookHighlightsKey,
    bookId,
    bookRef,
    clearCustomSelection,
    clearHighlightTombstone,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    customSelectionRef,
    defaultHighlightColorRef,
    dismissedSelectionOnPointerRef,
    getCardAnchorFromPoint,
    getCardAnchorFromRect,
    getContentsForDoc,
    getScrollOffsets,
    getVisibleRectForRange,
    hiddenExistingForPreviewRef,
    hideExistingAnnotationForPreview,
    highlightClickClaimedRef,
    highlightGestureRef,
    highlightsByCfiRef,
    highlightsLoadGenRef,
    highlightsLoadedRef,
    lastSelectedAtRef,
    lastTapDocRef,
    lastTapViewportRef,
    localforage,
    locationsPromiseRef,
    normalizeHighlightColor,
    pendingHighlight,
    pendingHighlightSaveRef,
    previewedExistingHighlightRef,
    readerViewportRef,
    recordHighlightTombstone,
    renderedHighlightColorsRef,
    renditionRef,
    resolveRangeInDoc,
    resolveSelectionIframe,
    restoreHiddenExistingAnnotation,
    setContextCardAnchor,
    setDeleteMenu,
    setHighlightsList,
    setIsHighlightModified,
    setSelectionText,
    sortHighlightsDescending,
    syncNotedHighlightsFromMap,
    toc,
    viewerRef,
  } = deps;
  const attachHighlightAnnotation = (
    targetRendition: any,
    cfi: string,
    color?: HighlightColor,
  ) => {
    const resolvedColor = normalizeHighlightColor(color);
    const colorStyle = HIGHLIGHT_COLOR_CONFIG[resolvedColor];

    try {
      targetRendition.annotations.remove(cfi, "highlight");
    } catch {
      // Ignore if annotation wasn't attached yet
    }
    renderedHighlightColorsRef.current.set(cfi, resolvedColor);
    targetRendition.annotations.add(
      "highlight",
      cfi,
      {},
      (e: MouseEvent | TouchEvent) => {
        if (e.type !== "click") {
          return;
        }

        const activeDoc =
          lastTapDocRef.current ||
          viewerRef.current?.querySelector("iframe")?.contentDocument ||
          null;
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        const scrollNow = getScrollOffsets(viewerRef.current, activeDoc);
        const scrollChangedSinceTouch =
          touchJustEnded &&
          (Math.abs(scrollNow.top - g.startScrollTop) > 2 ||
            Math.abs(scrollNow.left - g.startScrollLeft) > 2);

        if (
          (touchJustEnded && (g.movedOrScrolled || scrollChangedSinceTouch)) ||
          g.pointerMoved ||
          Date.now() - lastSelectedAtRef.current < 400
        ) {
          return;
        }

        const activeSelection =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (activeSelection) {
          return;
        }

        clearPendingBarToggleTimer();
        clearPointerSelectionDismissTimer();
        dismissedSelectionOnPointerRef.current = false;
        highlightClickClaimedRef.current = true;
        setTimeout(() => {
          highlightClickClaimedRef.current = false;
          if (!pendingHighlight.current) {
            activeDoc?.defaultView?.getSelection()?.removeAllRanges();
            (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
          }
        }, 0);

        const targetEl = e.target as Element | null;
        const iframeEl = targetEl?.ownerDocument?.defaultView?.frameElement;
        const rect = targetEl?.getBoundingClientRect?.();
        const childRects = Array.from(
          targetEl?.querySelectorAll?.("rect") ?? [],
        )
          .map((r) => r.getBoundingClientRect())
          .filter((r) => r.width > 0 || r.height > 0);

        const tap = lastTapViewportRef.current;
        const matchedRect =
          tap && childRects.length > 0
            ? childRects.find(
                (r) =>
                  tap.x >= r.left - 8 &&
                  tap.x <= r.right + 8 &&
                  tap.y >= r.top - 8 &&
                  tap.y <= r.bottom + 8,
              )
            : null;

        const effectiveRect =
          matchedRect ||
          (rect && (rect.width > 0 || rect.height > 0) ? rect : childRects[0]);

        const rectAnchor = effectiveRect
          ? getCardAnchorFromRect(
              readerViewportRef.current,
              effectiveRect,
              iframeEl,
            )
          : null;
        const tapAnchor = tap
          ? getCardAnchorFromPoint(
              readerViewportRef.current,
              tap.x,
              tap.y,
              null,
            )
          : null;

        const anchor =
          rectAnchor && tapAnchor && matchedRect
            ? { x: tapAnchor.x, top: rectAnchor.top, bottom: rectAnchor.bottom }
            : rectAnchor || tapAnchor;

        pendingHighlight.current?.contents?.window
          ?.getSelection()
          ?.removeAllRanges();
        clearCustomSelection();
        restoreHiddenExistingAnnotation();
        applyPreviewSelectionTint(null);
        activeHighlightEditRef.current = null;
        previewedExistingHighlightRef.current = null;
        pendingHighlight.current = null;
        activeDoc?.defaultView?.getSelection()?.removeAllRanges();
        (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
        setSelectionText("");

        const existingHighlight = highlightsByCfiRef.current.get(cfi) ?? {
          cfi,
          text: "",
          color: resolvedColor,
        };
        const annotationDoc = targetEl?.ownerDocument;
        const targetContents =
          (annotationDoc && annotationDoc !== document
            ? getContentsForDoc(annotationDoc)
            : null) ??
          getContentsForDoc(activeDoc) ??
          activeContentsRef.current;
        const targetDoc = targetContents?.document ?? activeDoc ?? null;
        const previewRange =
          targetDoc && targetContents
            ? resolveRangeInDoc(cfi, targetDoc, targetContents)
            : null;
        let previewAnchor: ContextCardAnchor | null = null;

        if (previewRange && targetDoc && targetContents) {
          const previewIframeEl = resolveSelectionIframe(
            targetContents,
            targetDoc,
          );
          activateCustomSelection(
            previewRange,
            targetDoc,
            targetContents,
            previewIframeEl,
            resolvedColor,
          );
          const previewEntry = customSelectionRef.current;
          previewedExistingHighlightRef.current = existingHighlight;
          setIsHighlightModified(false);
          hideExistingAnnotationForPreview(existingHighlight);
          pendingHighlight.current = { cfi, contents: targetContents };
          applyPreviewSelectionTint(resolvedColor, targetDoc);
          if (previewEntry) {
            activeHighlightEditRef.current = {
              originalCfi: cfi,
              originalRange: previewRange.cloneRange(),
              originalHighlight: existingHighlight,
              entry: previewEntry,
              dirty: false,
            };
          }
          const previewRect = getVisibleRectForRange(
            previewRange,
            readerViewportRef.current,
            previewIframeEl,
          );
          previewAnchor = getCardAnchorFromRect(
            readerViewportRef.current,
            previewRect,
            previewIframeEl,
          );
        }

        setDeleteMenu({
          cfi,
          hasNote: Boolean(existingHighlight.note?.trim()),
          color: normalizeHighlightColor(existingHighlight.color),
          showColors: false,
        });
        setContextCardAnchor(previewAnchor ?? anchor);
      },
      "epubjs-hl",
      {
        fill: colorStyle.fill,
        "fill-opacity": "1",
        opacity: "0.3",
        "mix-blend-mode": "normal",
      },
    );
  };

  const syncHighlightsOnRendition = async (targetRendition: any) => {
    if (!targetRendition) return;
    const loadGen = ++highlightsLoadGenRef.current;
    const savedHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    if (highlightsLoadGenRef.current !== loadGen) return;

    const nextMap = new Map<string, HighlightItem>();
    for (const hl of savedHighlights) {
      nextMap.set(hl.cfi, hl);
    }
    highlightsByCfiRef.current = nextMap;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(nextMap);
    const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

    for (const existingCfi of Array.from(
      renderedHighlightColorsRef.current.keys(),
    ) as string[]) {
      if (!nextCfis.has(existingCfi)) {
        try {
          targetRendition.annotations.remove(existingCfi, "highlight");
        } catch {
          // Ignore if view isn't rendered
        }
        renderedHighlightColorsRef.current.delete(existingCfi);
      }
    }

    savedHighlights.forEach((hl) => {
      if (hiddenExistingForPreviewRef.current?.cfi === hl.cfi) return;
      const nextColor = normalizeHighlightColor(hl.color);
      if (renderedHighlightColorsRef.current.get(hl.cfi) !== nextColor) {
        try {
          attachHighlightAnnotation(targetRendition, hl.cfi, nextColor);
        } catch {
          // Will also be applied on next `rendered` event
        }
      }
    });

    setDeleteMenu((prev: DeleteMenuState | null) => {
      if (!prev) return prev;
      if (!nextCfis.has(prev.cfi)) {
        setContextCardAnchor(null);
        return null;
      }
      const updatedHl = nextMap.get(prev.cfi);
      return {
        ...prev,
        hasNote: Boolean(updatedHl?.note?.trim()),
        color: normalizeHighlightColor(updatedHl?.color),
      };
    });

    const sortedData = sortHighlightsDescending(savedHighlights);
    setHighlightsList(sortedData);
  };

  const resolveHighlightMetadata = async (cfiRange: string) => {
    const activeBook = bookRef.current ?? book;
    const range = await activeBook.getRange(cfiRange);
    const text = range.toString();

    let percentage = 0;
    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      if (activeBook.locations && activeBook.locations.length() > 0) {
        const percentCfi = activeBook.locations.percentageFromCfi(cfiRange);
        if (percentCfi > 0) {
          percentage = Math.round(percentCfi * 100);
        }
      }
    } catch (err) {
      console.error("Error waiting for locations to generate:", err);
    }

    let chapter = "Unknown Chapter";
    try {
      const spineItem = activeBook.spine.get(cfiRange);
      if (spineItem) {
        const searchToc = (items: TocItem[], href: string): string | null => {
          for (const item of items) {
            if (item.href === href || item.href.split("#")[0] === href)
              return item.label;
            if (item.subitems && item.subitems.length > 0) {
              const found = searchToc(item.subitems, href);
              if (found) return found;
            }
          }
          return null;
        };

        const foundTitle = searchToc(toc, spineItem.href);
        if (foundTitle) chapter = foundTitle.trim();
      }
    } catch (error) {
      console.error("Error fetching chapter title for highlight:", error);
    }

    return { text, chapter, percentage };
  };

  const finalizeHighlight = async (
    cfiRange: string,
    color: HighlightColor = defaultHighlightColorRef.current,
  ) => {
    if (!renditionRef.current || !bookRef.current) return;

    const { text, chapter, percentage } =
      await resolveHighlightMetadata(cfiRange);

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    if (!existingHighlights.find((h) => h.cfi === cfiRange)) {
      const newHighlight: HighlightItem = {
        cfi: cfiRange,
        text: text,
        chapter,
        percentage,
        color,
        createdAt: Date.now(),
      };
      existingHighlights.push(newHighlight);
      await localforage.setItem(bookHighlightsKey, existingHighlights);
      await clearHighlightTombstone(bookId, cfiRange);
      highlightsByCfiRef.current.set(cfiRange, newHighlight);
    }
  };

  const updateExtendedHighlight = async (
    oldHighlight: HighlightItem,
    newCfi: string,
  ) => {
    if (!renditionRef.current || !bookRef.current) return;

    const pendingOldSave = pendingHighlightSaveRef.current.get(oldHighlight.cfi);
    if (pendingOldSave) {
      await pendingOldSave;
    }

    const { text, chapter, percentage } =
      await resolveHighlightMetadata(newCfi);

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const latestOld =
      existingHighlights.find((h) => h.cfi === oldHighlight.cfi) ??
      oldHighlight;

    const filtered = existingHighlights.filter(
      (h) => h.cfi !== oldHighlight.cfi && h.cfi !== newCfi,
    );
    const updatedHighlight: HighlightItem = {
      ...latestOld,
      cfi: newCfi,
      text,
      chapter,
      percentage,
      color: normalizeHighlightColor(latestOld.color),
      createdAt: Date.now(),
    };
    filtered.push(updatedHighlight);

    await localforage.setItem(bookHighlightsKey, filtered);
    if (oldHighlight.cfi !== newCfi) {
      await recordHighlightTombstone(bookId, oldHighlight.cfi);
    }
    await clearHighlightTombstone(bookId, newCfi);

    const map = new Map<string, HighlightItem>();
    for (const h of filtered) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);
    setHighlightsList(sortHighlightsDescending(filtered));
  };


  return {
    attachHighlightAnnotation,
    syncHighlightsOnRendition,
    resolveHighlightMetadata,
    finalizeHighlight,
    updateExtendedHighlight,
  };
}
