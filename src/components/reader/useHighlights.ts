import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import {
  clearHighlightTombstone,
  recordHighlightTombstone,
  type HighlightColor,
} from "../../utils/sync";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
  sortHighlightsDescending,
  type ContextCardAnchor,
  type DeleteMenuState,
  type HighlightItem,
  type NoteModalState,
  type TocItem,
} from "./readerUtils";
import {
  createInitialHighlightGestureState,
  getCardAnchorFromPoint,
  getCardAnchorFromRect,
  getScrollOffsets,
  type HighlightGestureState,
} from "./readerDomUtils";

interface UseHighlightsParams {
  bookId: string;
  book: any;
  rendition: any;
  toc: TocItem[];
  locationsPromiseRef: { readonly current: Promise<any> | null };
  viewerRef: { readonly current: HTMLDivElement | null };
  readerViewportRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { current: any };
  showSidebar: boolean;
  sidebarTab: "toc" | "highlights" | "photos";
  clearPendingBarToggleTimer: () => void;
  onPrepareNoteOverlay: () => void;
  onCloseNoteOverlay: (closeFn: () => void) => void;
}

export function useHighlights({
  bookId,
  book,
  rendition,
  toc,
  locationsPromiseRef,
  viewerRef,
  readerViewportRef,
  activeContentsRef,
  showSidebar,
  sidebarTab,
  clearPendingBarToggleTimer,
  onPrepareNoteOverlay,
  onCloseNoteOverlay,
}: UseHighlightsParams) {
  const bookHighlightsKey = `highlights-${bookId}`;

  const [selectionText, setSelectionText] = useState<string>("");
  const [highlightsList, setHighlightsList] = useState<HighlightItem[]>([]);
  const [highlightsSearch, setHighlightsSearch] = useState<string>("");
  const [deleteMenu, setDeleteMenu] = useState<DeleteMenuState | null>(null);
  const deleteMenuRef = useRef(deleteMenu);
  deleteMenuRef.current = deleteMenu;

  const [noteModal, setNoteModal] = useState<NoteModalState | null>(null);
  const noteModalRef = useRef(noteModal);
  noteModalRef.current = noteModal;

  const [contextCardAnchor, setContextCardAnchor] =
    useState<ContextCardAnchor | null>(null);

  const pendingHighlight = useRef<{ cfi: string; contents: any } | null>(null);
  const pendingHighlightSaveRef = useRef<Map<string, Promise<void>>>(new Map());
  const renderedHighlightColorsRef = useRef<Map<string, HighlightColor>>(
    new Map(),
  );
  const highlightsByCfiRef = useRef<Map<string, HighlightItem>>(new Map());
  const lastTapViewportRef = useRef<{ x: number; y: number } | null>(null);
  const highlightGestureRef = useRef<HighlightGestureState>(
    createInitialHighlightGestureState(),
  );
  const highlightClickClaimedRef = useRef<boolean>(false);
  const lastTapDocRef = useRef<Document | null>(null);
  const lastSelectedAtRef = useRef<number>(0);
  const isMouseDownRef = useRef<boolean>(false);
  const isTouchSelectingRef = useRef<boolean>(false);
  const pendingSelectionRef = useRef<{ cfi: string; contents: any } | null>(
    null,
  );
  const committedSelectionCfiRef = useRef<string | null>(null);
  const lastSelectionChangeAtRef = useRef<number>(0);
  const selectionCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const selectionEmptyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pointerSelectionDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const dismissedSelectionOnPointerRef = useRef<boolean>(false);

  const clearSelectionCommitTimer = () => {
    if (selectionCommitTimerRef.current) {
      clearTimeout(selectionCommitTimerRef.current);
      selectionCommitTimerRef.current = null;
    }
  };

  const clearSelectionEmptyTimer = () => {
    if (selectionEmptyTimerRef.current) {
      clearTimeout(selectionEmptyTimerRef.current);
      selectionEmptyTimerRef.current = null;
    }
  };

  const clearPointerSelectionDismissTimer = () => {
    if (pointerSelectionDismissTimerRef.current) {
      clearTimeout(pointerSelectionDismissTimerRef.current);
      pointerSelectionDismissTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (pointerSelectionDismissTimerRef.current) {
        clearTimeout(pointerSelectionDismissTimerRef.current);
        pointerSelectionDismissTimerRef.current = null;
      }
    };
  }, []);

  const scheduleSelectionEmptyCleanup = (targetDoc: Document | null) => {
    if (pendingHighlight.current && !selectionEmptyTimerRef.current) {
      selectionEmptyTimerRef.current = setTimeout(() => {
        selectionEmptyTimerRef.current = null;
        const currentSel = targetDoc?.defaultView?.getSelection();
        const currentText =
          currentSel && !currentSel.isCollapsed
            ? currentSel.toString().trim()
            : "";
        if (!currentText && pendingHighlight.current) {
          pendingHighlight.current = null;
          setSelectionText("");
          setContextCardAnchor(null);
        }
      }, 50);
    }
  };

  const schedulePointerSelectionDismissReset = () => {
    if (dismissedSelectionOnPointerRef.current) {
      clearPointerSelectionDismissTimer();
      pointerSelectionDismissTimerRef.current = setTimeout(() => {
        pointerSelectionDismissTimerRef.current = null;
        dismissedSelectionOnPointerRef.current = false;
      }, 120);
    }
  };

  const openContextMenuForSelection = (
    cfiRange: string,
    contents: any,
    range: Range,
    text: string,
  ) => {
    clearPendingBarToggleTimer();
    lastSelectedAtRef.current = Date.now();
    committedSelectionCfiRef.current = cfiRange;
    const rect =
      range?.getBoundingClientRect?.() || range?.getClientRects?.()?.[0];
    const iframeEl =
      contents?.window?.frameElement ||
      viewerRef.current?.querySelector("iframe");

    setDeleteMenu(null);
    pendingHighlight.current = { cfi: cfiRange, contents };
    setSelectionText(text);
    setContextCardAnchor(
      getCardAnchorFromRect(readerViewportRef.current, rect, iframeEl),
    );
  };

  const scheduleSelectionCommit = (
    doc: Document | null | undefined,
    contents: any,
  ) => {
    clearSelectionCommitTimer();
    if (!doc || !contents) return;

    const settleMs = isTouchSelectingRef.current ? 350 : 120;
    const elapsedSinceChange = Date.now() - lastSelectionChangeAtRef.current;
    const delay = Math.max(
      isTouchSelectingRef.current ? 150 : 50,
      settleMs - elapsedSinceChange,
    );

    selectionCommitTimerRef.current = setTimeout(() => {
      selectionCommitTimerRef.current = null;

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!doc.defaultView) {
        return;
      }

      const sel = doc.defaultView.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      const text = range.toString().trim();
      if (!text) {
        return;
      }

      const quietTime = Date.now() - lastSelectionChangeAtRef.current;
      const requiredQuiet = isTouchSelectingRef.current ? 350 : 120;
      if (quietTime < requiredQuiet) {
        scheduleSelectionCommit(doc, contents);
        return;
      }

      let cfiRange: string | null = null;
      try {
        const rawCfi = contents.cfiFromRange?.(range);
        if (rawCfi) {
          cfiRange = typeof rawCfi === "string" ? rawCfi : rawCfi.toString();
        }
      } catch {
        // Fallback to pendingSelectionRef below
      }

      if (!cfiRange) {
        cfiRange = pendingSelectionRef.current?.cfi || null;
      }
      if (!cfiRange) {
        return;
      }

      pendingSelectionRef.current = null;
      openContextMenuForSelection(cfiRange, contents, range, text);
    }, delay);
  };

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
        pendingHighlight.current = null;
        activeDoc?.defaultView?.getSelection()?.removeAllRanges();
        (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
        setSelectionText("");
        const existingHighlight = highlightsByCfiRef.current.get(cfi);
        setDeleteMenu({
          cfi,
          hasNote: Boolean(existingHighlight?.note?.trim()),
          color: normalizeHighlightColor(existingHighlight?.color),
          showColors: false,
        });
        setContextCardAnchor(anchor);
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
    const savedHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const nextMap = new Map<string, HighlightItem>();
    for (const hl of savedHighlights) {
      nextMap.set(hl.cfi, hl);
    }
    highlightsByCfiRef.current = nextMap;
    const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

    for (const existingCfi of Array.from(
      renderedHighlightColorsRef.current.keys(),
    )) {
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
      const nextColor = normalizeHighlightColor(hl.color);
      if (renderedHighlightColorsRef.current.get(hl.cfi) !== nextColor) {
        try {
          attachHighlightAnnotation(targetRendition, hl.cfi, nextColor);
        } catch {
          // Will also be applied on next `rendered` event
        }
      }
    });

    setDeleteMenu((prev) => {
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

  const finalizeHighlight = async (cfiRange: string) => {
    if (!rendition || !book) return;

    const range = await book.getRange(cfiRange);
    const text = range.toString();

    let percentage = 0;
    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      if (book.locations && book.locations.length() > 0) {
        const percentCfi = book.locations.percentageFromCfi(cfiRange);
        if (percentCfi > 0) {
          percentage = Math.round(percentCfi * 100);
        }
      }
    } catch (err) {
      console.error("Error waiting for locations to generate:", err);
    }

    let chapter = "Unknown Chapter";
    try {
      const spineItem = book.spine.get(cfiRange);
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

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    if (!existingHighlights.find((h) => h.cfi === cfiRange)) {
      const newHighlight: HighlightItem = {
        cfi: cfiRange,
        text: text,
        chapter,
        percentage,
        color: "blue",
        createdAt: Date.now(),
      };
      existingHighlights.push(newHighlight);
      await localforage.setItem(bookHighlightsKey, existingHighlights);
      await clearHighlightTombstone(bookId, cfiRange);
      highlightsByCfiRef.current.set(cfiRange, newHighlight);
    }
  };

  useEffect(() => {
    if (!rendition || !book) return;
    const handleSelected = (cfiRange: string, contents: any) => {
      lastSelectedAtRef.current = Date.now();
      if (committedSelectionCfiRef.current === cfiRange) {
        return;
      }
      const doc = contents?.document || lastTapDocRef.current;
      if (doc) {
        lastTapDocRef.current = doc;
      }
      if (contents) {
        activeContentsRef.current = contents;
      }
      pendingSelectionRef.current = { cfi: cfiRange, contents };

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!selectionCommitTimerRef.current) {
        scheduleSelectionCommit(doc, contents);
      }
    };

    rendition.on("selected", handleSelected);

    return () => {
      rendition.off("selected", handleSelected);
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
    };
  }, [rendition, book]);

  useEffect(() => {
    if (!rendition) return;

    const applySavedHighlights = async () => {
      const savedHighlights: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) || [];
      const nextMap = new Map<string, HighlightItem>();
      for (const hl of savedHighlights) {
        nextMap.set(hl.cfi, hl);
      }
      highlightsByCfiRef.current = nextMap;
      const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

      for (const existingCfi of Array.from(
        renderedHighlightColorsRef.current.keys(),
      )) {
        if (!nextCfis.has(existingCfi)) {
          try {
            rendition.annotations.remove(existingCfi, "highlight");
          } catch {
            // Ignore
          }
          renderedHighlightColorsRef.current.delete(existingCfi);
        }
      }

      savedHighlights.forEach((hl) => {
        attachHighlightAnnotation(
          rendition,
          hl.cfi,
          normalizeHighlightColor(hl.color),
        );
      });

      console.log(`Applied ${savedHighlights.length} highlights`);
    };

    rendition.on("rendered", applySavedHighlights);

    return () => {
      rendition.off("rendered", applySavedHighlights);
    };
  }, [rendition, bookId]);

  useEffect(() => {
    if (showSidebar && sidebarTab === "highlights") {
      const load = async () => {
        const data =
          await localforage.getItem<HighlightItem[]>(bookHighlightsKey);

        if (data) {
          const nextMap = new Map<string, HighlightItem>();
          for (const hl of data) {
            nextMap.set(hl.cfi, hl);
          }
          highlightsByCfiRef.current = nextMap;

          const sortedData = sortHighlightsDescending(data);
          setHighlightsList(sortedData);
        } else {
          highlightsByCfiRef.current = new Map();
          setHighlightsList([]);
        }
      };
      void load();
    }
  }, [showSidebar, sidebarTab, bookHighlightsKey]);

  const handleRemoveHighlight = async (cfi: string) => {
    if (!rendition) return;

    rendition.annotations.remove(cfi, "highlight");
    renderedHighlightColorsRef.current.delete(cfi);
    highlightsByCfiRef.current.delete(cfi);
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
    if (!rendition) return;

    attachHighlightAnnotation(rendition, cfi, color);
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
    setHighlightsList(sortHighlightsDescending(updatedHighlights));
  };

  const closeNoteModal = () => {
    onCloseNoteOverlay(() => setNoteModal(null));
  };
  const closeNoteModalRef = useRef(closeNoteModal);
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
      existing = map.get(cfi);
    }

    setDeleteMenu(null);
    setContextCardAnchor(null);
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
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

    const sortedData = sortHighlightsDescending(updatedHighlights);
    setHighlightsList(sortedData);
    closeNoteModal();
  };

  const closeContextUI = () => {
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setContextCardAnchor(null);
  };
  const closeContextUIRef = useRef(closeContextUI);
  closeContextUIRef.current = closeContextUI;

  const handleFinalizePendingHighlight = () => {
    if (!pendingHighlight.current || !rendition || !book) return;
    const { cfi, contents } = pendingHighlight.current;

    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");

    attachHighlightAnnotation(rendition, cfi, "blue");

    const savePromise = finalizeHighlight(cfi).finally(() => {
      if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
        pendingHighlightSaveRef.current.delete(cfi);
      }
    });
    pendingHighlightSaveRef.current.set(cfi, savePromise);

    // Immediately show highlight color options after creating the highlight
    setDeleteMenu({
      cfi,
      hasNote: false,
      color: "blue",
      showColors: true,
    });
  };

  const clearSelectionAndMenusForSync = () => {
    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");
    setDeleteMenu(null);
    setContextCardAnchor(null);
  };

  const resetHighlightsForNewBook = (isCancelled: () => boolean) => {
    renderedHighlightColorsRef.current = new Map();
    highlightsByCfiRef.current = new Map();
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
        if (isCancelled() || !Array.isArray(saved)) return;
        const map = new Map<string, HighlightItem>();
        for (const h of saved) {
          map.set(h.cfi, h);
        }
        highlightsByCfiRef.current = map;
      })
      .catch(() => {});
  };

  return {
    selectionText,
    setSelectionText,
    highlightsList,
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
  };
}