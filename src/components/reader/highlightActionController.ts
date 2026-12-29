import type { HighlightColor } from "../../utils/sync";
import type { HighlightItem } from "./readerUtils";

import localforage from "localforage";

export function createHighlightActionController(deps: Record<string, any>) {
  const {
    activeHighlightEditRef,
    applyPreviewSelectionTint,
    attachHighlightAnnotation,
    bookHighlightsKey,
    bookId,
    bookRef,
    clearCustomSelection,
    clearPendingBarToggleTimer,
    clearPointerSelectionDismissTimer,
    clearSelectionCommitTimer,
    clearSelectionEmptyTimer,
    closeContextUIRef,
    closeNoteModalRef,
    committedSelectionCfiRef,
    createInitialHighlightGestureState,
    defaultHighlightColorRef,
    discardActiveHighlightPreview,
    dismissedSelectionOnPointerRef,
    finalizeHighlight,
    hiddenExistingForPreviewRef,
    highlightClickClaimedRef,
    highlightGestureRef,
    highlightsByCfiRef,
    highlightsLoadGenRef,
    highlightsLoadedRef,
    isMouseDownRef,
    isTouchSelectingRef,
    lastSelectedAtRef,
    lastSelectionChangeAtRef,
    lastTapDocRef,
    normalizeHighlightColor,
    onCloseNoteOverlay,
    onPrepareNoteOverlay,
    pendingHighlight,
    pendingHighlightSaveRef,
    pendingSelectionRef,
    previewedExistingHighlightRef,
    recordHighlightTombstone,
    renderedHighlightColorsRef,
    renditionRef,
    restoreHiddenExistingAnnotation,
    setContextCardAnchor,
    setDeleteMenu,
    setHighlightsList,
    setIsHighlightModified,
    setNoteModal,
    setNotedHighlights,
    setSelectionText,
    sortHighlightsDescending,
    syncNotedHighlightsFromMap,
    updateExtendedHighlight,
  } = deps;
  const handleRemoveHighlight = async (cfi: string) => {
    const activeRendition = renditionRef.current;
    if (!activeRendition) return;

    discardActiveHighlightPreview(false);
    activeRendition.annotations.remove(cfi, "highlight");
    renderedHighlightColorsRef.current.delete(cfi);
    highlightsByCfiRef.current.delete(cfi);
    syncNotedHighlightsFromMap(highlightsByCfiRef.current);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const updatedHighlights = existingHighlights.filter((h) => h.cfi !== cfi);
    await localforage.setItem(bookHighlightsKey, updatedHighlights);
    await recordHighlightTombstone(bookId, cfi);
  };

  const handleChangeHighlightColor = async (
    cfi: string,
    color: HighlightColor,
  ) => {
    const activeRendition = renditionRef.current;
    if (!activeRendition) return;

    discardActiveHighlightPreview(false);
    attachHighlightAnnotation(activeRendition, cfi, color);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const now = Date.now();
    const updatedHighlights = existingHighlights.map((item) =>
      item.cfi === cfi
        ? {
            ...item,
            color,
            colorUpdatedAt: now,
          }
        : item,
    );

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);
    setHighlightsList(sortHighlightsDescending(updatedHighlights));
  };

  const closeNoteModal = () => {
    onCloseNoteOverlay(() => setNoteModal(null));
  };
  closeNoteModalRef.current = closeNoteModal;

  const handleOpenNoteModal = async (cfi: string) => {
    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    let existing = highlightsByCfiRef.current.get(cfi);
    if (!existing) {
      const saved =
        (await localforage.getItem<HighlightItem[]>(bookHighlightsKey)) || [];
      const map = new Map<string, HighlightItem>();
      for (const h of saved) {
        map.set(h.cfi, h);
      }
      highlightsByCfiRef.current = map;
      highlightsLoadedRef.current = true;
      syncNotedHighlightsFromMap(map);
      existing = map.get(cfi);
    }

    closeContextUI();
    clearPendingBarToggleTimer();
    onPrepareNoteOverlay();

    const initialNote = existing?.note ?? "";
    setNoteModal({
      cfi,
      highlightText: existing?.text ?? "",
      initialNote,
    });
  };

  const handleSaveHighlightNote = async (cfi: string, rawNote: string) => {
    const trimmed = rawNote.trim();
    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    const updatedHighlights = existingHighlights.map((item) => {
      if (item.cfi !== cfi) return item;
      const nextItem: HighlightItem = {
        ...item,
        noteUpdatedAt: Date.now(),
      };
      if (trimmed) {
        nextItem.note = trimmed;
      } else {
        delete nextItem.note;
      }
      return nextItem;
    });

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    highlightsLoadedRef.current = true;
    syncNotedHighlightsFromMap(map);

    const sortedData = sortHighlightsDescending(updatedHighlights);
    setHighlightsList(sortedData);
    closeNoteModal();
  };

  const closeContextUI = () => {
    clearCustomSelection();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    restoreHiddenExistingAnnotation();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };
  closeContextUIRef.current = closeContextUI;

  const handleFinalizePendingHighlight = () => {
    const activeRendition = renditionRef.current;
    if (!pendingHighlight.current || !activeRendition || !bookRef.current)
      return;
    const { cfi, contents } = pendingHighlight.current;

    clearCustomSelection();
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");

    applyPreviewSelectionTint(null);

    const hiddenOld = hiddenExistingForPreviewRef.current;
    hiddenExistingForPreviewRef.current = null;
    const oldHighlight = previewedExistingHighlightRef.current || hiddenOld;
    activeHighlightEditRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);

    if (oldHighlight) {
      const existingColor = normalizeHighlightColor(oldHighlight.color);
      if (oldHighlight.cfi !== cfi) {
        try {
          activeRendition.annotations.remove(oldHighlight.cfi, "highlight");
        } catch {
          // Ignore
        }
        renderedHighlightColorsRef.current.delete(oldHighlight.cfi);
        highlightsByCfiRef.current.delete(oldHighlight.cfi);
        syncNotedHighlightsFromMap(highlightsByCfiRef.current);

        attachHighlightAnnotation(activeRendition, cfi, existingColor);

        const savePromise = updateExtendedHighlight(oldHighlight, cfi).finally(
          () => {
            if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
              pendingHighlightSaveRef.current.delete(cfi);
            }
          },
        );
        pendingHighlightSaveRef.current.set(cfi, savePromise);
      } else {
        attachHighlightAnnotation(activeRendition, cfi, existingColor);
      }

      // Saving changes to an existing highlight dismisses the card and handles.
      setDeleteMenu(null);
      setContextCardAnchor(null);
      return;
    }

    const defaultColor = defaultHighlightColorRef.current;
    attachHighlightAnnotation(activeRendition, cfi, defaultColor);

    const savePromise = finalizeHighlight(cfi, defaultColor).finally(() => {
      if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
        pendingHighlightSaveRef.current.delete(cfi);
      }
    });
    pendingHighlightSaveRef.current.set(cfi, savePromise);

    // Immediately show highlight color options after creating the highlight
    setDeleteMenu({
      cfi,
      hasNote: false,
      color: defaultColor,
      showColors: true,
    });
  };

  const clearSelectionAndMenusForSync = () => {
    clearCustomSelection();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    hiddenExistingForPreviewRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };

  const resetHighlightsForNewBook = (isCancelled: () => boolean) => {
    clearCustomSelection();
    applyPreviewSelectionTint(null);
    activeHighlightEditRef.current = null;
    hiddenExistingForPreviewRef.current = null;
    previewedExistingHighlightRef.current = null;
    setIsHighlightModified(false);
    renderedHighlightColorsRef.current = new Map();
    highlightsByCfiRef.current = new Map();
    highlightsLoadedRef.current = false;
    const loadGen = ++highlightsLoadGenRef.current;
    setNotedHighlights([]);
    pendingHighlightSaveRef.current = new Map();
    highlightGestureRef.current = createInitialHighlightGestureState();
    highlightClickClaimedRef.current = false;
    lastTapDocRef.current = null;
    lastSelectedAtRef.current = 0;
    isMouseDownRef.current = false;
    isTouchSelectingRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    lastSelectionChangeAtRef.current = 0;
    dismissedSelectionOnPointerRef.current = false;
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();

    localforage
      .getItem<HighlightItem[]>(bookHighlightsKey)
      .then((saved) => {
        if (
          isCancelled() ||
          highlightsLoadGenRef.current !== loadGen ||
          highlightsLoadedRef.current
        ) {
          return;
        }
        const map = new Map<string, HighlightItem>();
        if (Array.isArray(saved)) {
          for (const h of saved) {
            map.set(h.cfi, h);
          }
        }
        highlightsByCfiRef.current = map;
        highlightsLoadedRef.current = true;
        syncNotedHighlightsFromMap(map);
      })
      .catch(() => {});
  };

  return {
    handleRemoveHighlight,
    handleChangeHighlightColor,
    closeNoteModal,
    closeNoteModalRef,
    handleOpenNoteModal,
    handleSaveHighlightNote,
    closeContextUI,
    closeContextUIRef,
    handleFinalizePendingHighlight,
    clearSelectionAndMenusForSync,
    resetHighlightsForNewBook,
  };
}
