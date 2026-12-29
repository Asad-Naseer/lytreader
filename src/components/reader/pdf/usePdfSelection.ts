import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { HighlightItem } from "../readerUtils";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  SelectionHandleEdge,
  SelectionOverlayGeometry,
} from "../readerUtils";
import type { HighlightColor } from "../../../utils/highlightColors";
import { normalizeHighlightColor } from "../../../utils/highlightColors";
import type { PdfSession } from "../../../pdf/pdfSession";
import {
  comparePdfAnchors,
  expandWordAtOffset,
  formatPdfRangeAnchor,
  normalizePdfRange,
  parsePdfRangeAnchor,
  type PdfPointAnchor,
  type PdfRangeAnchor,
} from "../../../pdf/pdfText";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import {
  buildPdfSelectionGeometry,
  findPdfHighlightAtPoint,
  getPdfAnchorFromPoint,
  getPdfSelectionCardAnchor,
  getPdfWordRangeAtPoint,
  loadPdfRangeText,
} from "./pdfSelectionUtils";

interface UsePdfSelectionParams {
  session: PdfSession | null;
  enabled: boolean;
  registry: PdfPageRegistry;
  viewerRef: RefObject<HTMLDivElement | null>;
  readerViewportRef: RefObject<HTMLDivElement | null>;
  layoutVersion: string;
  highlightsList: HighlightItem[];
  addHighlight: (
    range: PdfRangeAnchor,
    color: HighlightColor,
  ) => Promise<HighlightItem | null>;
  updateHighlightRange: (
    oldCfi: string,
    newRange: PdfRangeAnchor,
    fallback?: HighlightItem,
  ) => Promise<HighlightItem | null>;
  removeHighlight: (cfi: string) => Promise<void>;
  changeHighlightColor: (cfi: string, color: HighlightColor) => Promise<void>;
  getHighlight: (cfi: string) => HighlightItem | null;
  getDefaultColor: () => HighlightColor;
  onOpenNoteModal: (cfi: string) => void;
  onInteractionStart?: () => void;
}

interface TextDragState {
  mode: "text";
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  origin: PdfPointAnchor;
  active: boolean;
  lastX: number;
  lastY: number;
}

interface HighlightClickState {
  mode: "highlight";
  pointerId: number;
  key: string;
  startX: number;
  startY: number;
  moved: boolean;
}

type MouseDragState = TextDragState | HighlightClickState;

interface HandleDragState {
  edge: SelectionHandleEdge;
  fixed: PdfPointAnchor;
  lastX: number;
  lastY: number;
  wasEditing: boolean;
  originalRange: PdfRangeAnchor;
  originalText: string;
  originalAnchor: ContextCardAnchor | null;
  originalColor: HighlightColor | null;
}

interface TouchDragState {
  touchId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  anchor: PdfPointAnchor | null;
  hitKey: string | null;
  moved: boolean;
  selecting: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  wordPage: number;
  wordStart: number;
  wordEnd: number;
  range: PdfRangeAnchor | null;
}

interface ActiveHighlightEdit {
  originalCfi: string;
  originalRange: PdfRangeAnchor;
  originalHighlight: HighlightItem;
}

export function usePdfSelection({
  session,
  enabled,
  registry,
  viewerRef,
  readerViewportRef,
  layoutVersion,
  highlightsList,
  addHighlight,
  updateHighlightRange,
  removeHighlight,
  changeHighlightColor,
  getHighlight,
  getDefaultColor,
  onOpenNoteModal,
  onInteractionStart,
}: UsePdfSelectionParams) {
  const [selectionRange, setSelectionRange] = useState<PdfRangeAnchor | null>(
    null,
  );
  const selectionRangeRef = useRef<PdfRangeAnchor | null>(null);
  const [selectionText, setSelectionText] = useState<string>("");
  const selectionTextRef = useRef<string>("");
  const [selectionGeometry, setSelectionGeometry] =
    useState<SelectionOverlayGeometry | null>(null);
  const [selectionHighlightColor, setSelectionHighlightColor] =
    useState<HighlightColor | null>(null);
  const [contextCardAnchor, setContextCardAnchor] =
    useState<ContextCardAnchor | null>(null);
  const contextCardAnchorRef = useRef<ContextCardAnchor | null>(null);
  const [deleteMenu, setDeleteMenu] = useState<DeleteMenuState | null>(null);
  const deleteMenuRef = useRef<DeleteMenuState | null>(null);
  const [isHighlightModified, setIsHighlightModified] = useState(false);
  const [hiddenHighlightKey, setHiddenHighlightKey] = useState<string | null>(
    null,
  );
  const hiddenHighlightKeyRef = useRef<string | null>(null);
  const activeEditRef = useRef<ActiveHighlightEdit | null>(null);

  const mouseDragRef = useRef<MouseDragState | null>(null);
  const handleDragRef = useRef<HandleDragState | null>(null);
  const touchDragRef = useRef<TouchDragState | null>(null);
  const selectionGenRef = useRef(0);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const highlightsListRef = useRef(highlightsList);
  highlightsListRef.current = highlightsList;
  const addHighlightRef = useRef(addHighlight);
  addHighlightRef.current = addHighlight;
  const updateHighlightRangeRef = useRef(updateHighlightRange);
  updateHighlightRangeRef.current = updateHighlightRange;
  const removeHighlightRef = useRef(removeHighlight);
  removeHighlightRef.current = removeHighlight;
  const changeHighlightColorRef = useRef(changeHighlightColor);
  changeHighlightColorRef.current = changeHighlightColor;
  const getHighlightRef = useRef(getHighlight);
  getHighlightRef.current = getHighlight;
  const getDefaultColorRef = useRef(getDefaultColor);
  getDefaultColorRef.current = getDefaultColor;
  const onOpenNoteModalRef = useRef(onOpenNoteModal);
  onOpenNoteModalRef.current = onOpenNoteModal;
  const onInteractionStartRef = useRef(onInteractionStart);
  onInteractionStartRef.current = onInteractionStart;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const updateRangeRef = useCallback((range: PdfRangeAnchor | null) => {
    selectionRangeRef.current = range;
    setSelectionRange(range);
  }, []);

  const updateText = useCallback((text: string) => {
    selectionTextRef.current = text;
    setSelectionText(text);
  }, []);

  const updateCardAnchor = useCallback((anchor: ContextCardAnchor | null) => {
    contextCardAnchorRef.current = anchor;
    setContextCardAnchor(anchor);
  }, []);

  const updateDeleteMenu = useCallback((menu: DeleteMenuState | null) => {
    deleteMenuRef.current = menu;
    setDeleteMenu(menu);
  }, []);

  const updateHiddenKey = useCallback((key: string | null) => {
    hiddenHighlightKeyRef.current = key;
    setHiddenHighlightKey(key);
  }, []);

  const clearSuppressClickTimer = useCallback(() => {
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
  }, []);

  const markSuppressClick = useCallback(
    (durationMs = 450) => {
      suppressClickRef.current = true;
      clearSuppressClickTimer();
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickTimerRef.current = null;
        suppressClickRef.current = false;
      }, durationMs);
    },
    [clearSuppressClickTimer],
  );

  const refreshOverlay = useCallback(() => {
    const range = selectionRangeRef.current;
    if (!range) {
      setSelectionGeometry(null);
      return;
    }
    const geometry = buildPdfSelectionGeometry(
      range,
      registry,
      readerViewportRef.current,
    );
    setSelectionGeometry(geometry);
    const hasCard = Boolean(
      selectionTextRef.current || deleteMenuRef.current,
    );
    if (hasCard) {
      const anchor = geometry
        ? getPdfSelectionCardAnchor(range, registry, readerViewportRef.current)
        : null;
      updateCardAnchor(anchor);
    }
  }, [readerViewportRef, registry, updateCardAnchor]);

  const resetSelectionState = useCallback(() => {
    selectionGenRef.current += 1;
    updateRangeRef(null);
    updateText("");
    setSelectionGeometry(null);
    setSelectionHighlightColor(null);
    updateDeleteMenu(null);
    updateCardAnchor(null);
    updateHiddenKey(null);
    activeEditRef.current = null;
    setIsHighlightModified(false);
  }, [updateCardAnchor, updateDeleteMenu, updateHiddenKey, updateRangeRef, updateText]);

  const closeContextUI = useCallback(() => {
    if (handleDragRef.current) {
      handleDragRef.current = null;
    }
    if (mouseDragRef.current) {
      mouseDragRef.current = null;
    }
    if (touchDragRef.current) {
      if (touchDragRef.current.timer) {
        clearTimeout(touchDragRef.current.timer);
      }
      touchDragRef.current = null;
    }
    resetSelectionState();
  }, [resetSelectionState]);

  const openHighlightForEdit = useCallback(
    (cfi: string) => {
      const highlight = getHighlightRef.current(cfi);
      const range = parsePdfRangeAnchor(cfi);
      if (!highlight || !range) return;
      onInteractionStartRef.current?.();
      const norm = normalizePdfRange(range);
      activeEditRef.current = {
        originalCfi: cfi,
        originalRange: norm,
        originalHighlight: highlight,
      };
      updateHiddenKey(cfi);
      updateRangeRef(norm);
      updateText("");
      const color = normalizeHighlightColor(highlight.color);
      updateDeleteMenu({
        cfi,
        hasNote: Boolean(highlight.note?.trim()),
        color,
        showColors: false,
      });
      setSelectionHighlightColor(color);
      setIsHighlightModified(false);
      const geometry = buildPdfSelectionGeometry(
        norm,
        registry,
        readerViewportRef.current,
      );
      setSelectionGeometry(geometry);
      updateCardAnchor(
        getPdfSelectionCardAnchor(norm, registry, readerViewportRef.current),
      );
      markSuppressClick();
    },
    [
      markSuppressClick,
      readerViewportRef,
      registry,
      updateCardAnchor,
      updateDeleteMenu,
      updateHiddenKey,
      updateRangeRef,
      updateText,
    ],
  );

  const applyLiveRange = useCallback(
    (range: PdfRangeAnchor, editingPreview: boolean) => {
      const norm = normalizePdfRange(range);
      selectionRangeRef.current = norm;
      setSelectionRange(norm);
      const geometry = buildPdfSelectionGeometry(
        norm,
        registry,
        readerViewportRef.current,
      );
      setSelectionGeometry(geometry);
      if (editingPreview) {
        const edit = activeEditRef.current;
        if (edit) {
          const changed =
            formatPdfRangeAnchor(norm) !== edit.originalCfi;
          setIsHighlightModified(changed);
          const anchor = geometry
            ? getPdfSelectionCardAnchor(
                norm,
                registry,
                readerViewportRef.current,
              )
            : null;
          updateCardAnchor(anchor);
        }
      }
    },
    [readerViewportRef, registry, updateCardAnchor],
  );

  const commitSelection = useCallback(
    async (
      range: PdfRangeAnchor,
      point?: { x: number; y: number } | null,
    ) => {
      const norm = normalizePdfRange(range);
      if (
        norm.start.page === norm.end.page &&
        norm.end.offset <= norm.start.offset
      ) {
        resetSelectionState();
        return;
      }
      const activeSession = sessionRef.current;
      const gen = ++selectionGenRef.current;
      updateRangeRef(norm);
      const geometry = buildPdfSelectionGeometry(
        norm,
        registry,
        readerViewportRef.current,
      );
      setSelectionGeometry(geometry);
      if (!activeSession) {
        updateText("");
        updateCardAnchor(null);
        return;
      }
      let text = "";
      try {
        text = (await loadPdfRangeText(activeSession, norm)).text.trim();
      } catch {
        text = "";
      }
      if (gen !== selectionGenRef.current) return;
      if (!text) {
        resetSelectionState();
        return;
      }
      updateText(text);
      updateCardAnchor(
        getPdfSelectionCardAnchor(
          norm,
          registry,
          readerViewportRef.current,
          point ?? null,
        ),
      );
    },
    [
      readerViewportRef,
      registry,
      resetSelectionState,
      updateCardAnchor,
      updateRangeRef,
      updateText,
    ],
  );

  const commitActiveSelection = useCallback(
    (point?: { x: number; y: number } | null) => {
      const range = selectionRangeRef.current;
      if (!range) return;
      void commitSelection(range, point ?? null);
    },
    [commitSelection],
  );

  // Pointer + touch selection listener setup
  useEffect(() => {
    if (!session || !enabled) return;
    const viewer = viewerRef.current;
    if (!viewer) return;

    const clearTouchTimer = (state: TouchDragState | null) => {
      if (state?.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
    };

    const beginNewSelection = () => {
      onInteractionStartRef.current?.();
      selectionGenRef.current += 1;
      activeEditRef.current = null;
      updateHiddenKey(null);
      setIsHighlightModified(false);
      updateDeleteMenu(null);
      updateText("");
      updateCardAnchor(null);
      setSelectionHighlightColor(null);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      onInteractionStartRef.current?.();
      const hit = findPdfHighlightAtPoint(
        event.clientX,
        event.clientY,
        highlightsListRef.current,
        registry,
        hiddenHighlightKeyRef.current,
      );
      if (hit) {
        mouseDragRef.current = {
          mode: "highlight",
          pointerId: event.pointerId,
          key: hit.key,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
        };
        return;
      }
      const anchorHit = getPdfAnchorFromPoint(
        registry,
        event.clientX,
        event.clientY,
      );
      if (!anchorHit) return;
      mouseDragRef.current = {
        mode: "text",
        pointerId: event.pointerId,
        pointerType: event.pointerType || "mouse",
        startX: event.clientX,
        startY: event.clientY,
        origin: anchorHit.anchor,
        active: false,
        lastX: event.clientX,
        lastY: event.clientY,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (drag.mode === "highlight") {
        if (
          Math.hypot(
            event.clientX - drag.startX,
            event.clientY - drag.startY,
          ) > 6
        ) {
          drag.moved = true;
          mouseDragRef.current = null;
        }
        return;
      }
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      if (
        !drag.active &&
        Math.hypot(
          event.clientX - drag.startX,
          event.clientY - drag.startY,
        ) > 4
      ) {
        drag.active = true;
        beginNewSelection();
        markSuppressClick();
      }
      if (!drag.active) return;
      const hit = getPdfAnchorFromPoint(
        registry,
        event.clientX,
        event.clientY,
        { clamp: true },
      );
      if (!hit) return;
      const range = normalizePdfRange({
        start: drag.origin,
        end: hit.anchor,
      });
      applyLiveRange(range, false);
    };

    const onPointerUp = (event: PointerEvent) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      mouseDragRef.current = null;
      if (drag.mode === "highlight") {
        if (!drag.moved) {
          openHighlightForEdit(drag.key);
        }
        return;
      }
      if (!drag.active) return;
      markSuppressClick();
      commitActiveSelection({ x: event.clientX, y: event.clientY });
    };

    const onPointerCancel = (event: PointerEvent) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      mouseDragRef.current = null;
      if (drag.mode === "text" && drag.active) {
        markSuppressClick();
        commitActiveSelection({ x: drag.lastX, y: drag.lastY });
      }
    };

    const onDblClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      event.preventDefault();
      const word = getPdfWordRangeAtPoint(
        registry,
        event.clientX,
        event.clientY,
      );
      if (!word) return;
      onInteractionStartRef.current?.();
      beginNewSelection();
      markSuppressClick();
      applyLiveRange(word.range, false);
      void commitSelection(word.range, {
        x: event.clientX,
        y: event.clientY,
      });
    };

    const findTouch = (
      list: TouchList,
      id: number,
    ): Touch | null => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const beginTouchSelection = (state: TouchDragState) => {
      state.timer = null;
      if (touchDragRef.current !== state) return;
      if (!state.anchor) return;
      const runtime = registry.get(state.anchor.page);
      if (!runtime) return;
      const word = expandWordAtOffset(
        runtime.textModel.flatText,
        state.anchor.offset,
      );
      if (!word) return;
      state.selecting = true;
      state.moved = true;
      state.wordPage = state.anchor.page;
      state.wordStart = word.start;
      state.wordEnd = word.end;
      const range: PdfRangeAnchor = {
        start: { page: state.anchor.page, offset: word.start },
        end: { page: state.anchor.page, offset: word.end },
      };
      state.range = range;
      beginNewSelection();
      markSuppressClick();
      applyLiveRange(range, false);
    };

    const onTouchStart = (event: TouchEvent) => {
      const existing = touchDragRef.current;
      if (existing) {
        clearTouchTimer(existing);
        touchDragRef.current = null;
      }
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      const hit = findPdfHighlightAtPoint(
        touch.clientX,
        touch.clientY,
        highlightsListRef.current,
        registry,
        hiddenHighlightKeyRef.current,
      );
      const anchorHit = getPdfAnchorFromPoint(
        registry,
        touch.clientX,
        touch.clientY,
      );
      if (!hit && !anchorHit) return;
      const state: TouchDragState = {
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        anchor: hit ? null : (anchorHit?.anchor ?? null),
        hitKey: hit?.key ?? null,
        moved: false,
        selecting: false,
        timer: null,
        wordPage: 0,
        wordStart: 0,
        wordEnd: 0,
        range: null,
      };
      if (state.anchor && !hit) {
        state.timer = setTimeout(() => beginTouchSelection(state), 420);
      }
      touchDragRef.current = state;
    };

    const onTouchMove = (event: TouchEvent) => {
      const state = touchDragRef.current;
      if (!state) return;
      const touch = findTouch(event.touches, state.touchId);
      if (!touch) return;
      state.lastX = touch.clientX;
      state.lastY = touch.clientY;
      if (state.selecting) {
        if (event.cancelable) event.preventDefault();
        const hit = getPdfAnchorFromPoint(
          registry,
          touch.clientX,
          touch.clientY,
          { clamp: true },
        );
        if (!hit) return;
        const wordStartAnchor: PdfPointAnchor = {
          page: state.wordPage,
          offset: state.wordStart,
        };
        const wordEndAnchor: PdfPointAnchor = {
          page: state.wordPage,
          offset: state.wordEnd,
        };
        let range: PdfRangeAnchor;
        if (comparePdfAnchors(hit.anchor, wordStartAnchor) < 0) {
          range = { start: hit.anchor, end: wordEndAnchor };
        } else {
          range = { start: wordStartAnchor, end: hit.anchor };
        }
        const norm = normalizePdfRange(range);
        state.range = norm;
        applyLiveRange(norm, false);
        return;
      }
      if (
        Math.hypot(
          touch.clientX - state.startX,
          touch.clientY - state.startY,
        ) > 10
      ) {
        state.moved = true;
        clearTouchTimer(state);
        state.timer = null;
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const state = touchDragRef.current;
      if (!state) return;
      const touch = findTouch(event.changedTouches, state.touchId);
      if (!touch) return;
      clearTouchTimer(state);
      touchDragRef.current = null;
      if (state.selecting) {
        if (event.cancelable) event.preventDefault();
        markSuppressClick();
        if (state.range) {
          commitActiveSelection({ x: touch.clientX, y: touch.clientY });
        }
        return;
      }
      if (state.hitKey && !state.moved) {
        if (event.cancelable) event.preventDefault();
        markSuppressClick();
        openHighlightForEdit(state.hitKey);
      }
    };

    const onTouchCancel = () => {
      const state = touchDragRef.current;
      if (!state) return;
      clearTouchTimer(state);
      touchDragRef.current = null;
      if (state.selecting) {
        markSuppressClick();
        if (state.range) {
          commitActiveSelection({ x: state.lastX, y: state.lastY });
        }
      }
    };

    viewer.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    viewer.addEventListener("dblclick", onDblClick);
    viewer.addEventListener("touchstart", onTouchStart, { passive: true });
    const touchMoveOptions: AddEventListenerOptions = { passive: false };
    viewer.addEventListener("touchmove", onTouchMove, touchMoveOptions);
    viewer.addEventListener("touchend", onTouchEnd, { passive: false });
    viewer.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      viewer.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      viewer.removeEventListener("dblclick", onDblClick);
      viewer.removeEventListener("touchstart", onTouchStart);
      viewer.removeEventListener("touchmove", onTouchMove);
      viewer.removeEventListener("touchend", onTouchEnd);
      viewer.removeEventListener("touchcancel", onTouchCancel);
      const touching = touchDragRef.current;
      if (touching) clearTouchTimer(touching);
      touchDragRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    session,
    enabled,
    registry,
    viewerRef,
    readerViewportRef,
    openHighlightForEdit,
    applyLiveRange,
    commitActiveSelection,
    commitSelection,
    markSuppressClick,
    updateCardAnchor,
    updateDeleteMenu,
    updateHiddenKey,
    updateRangeRef,
    updateText,
  ]);

  // Recompute overlay geometry when page runtimes / layout change or scroll
  useEffect(() => {
    if (!session || !enabled) return;
    const viewer = viewerRef.current;
    let rafId: number | null = null;
    const scheduleRefresh = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (selectionRangeRef.current) refreshOverlay();
        const menu = deleteMenuRef.current;
        if (menu) {
          const cfi = menu.cfi;
          const editRange = activeEditRef.current?.originalRange;
          const range =
            selectionRangeRef.current ??
            parsePdfRangeAnchor(cfi) ??
            editRange ??
            null;
          if (range) {
            const geometry = buildPdfSelectionGeometry(
              range,
              registry,
              readerViewportRef.current,
            );
            if (selectionRangeRef.current) setSelectionGeometry(geometry);
            updateCardAnchor(
              geometry
                ? getPdfSelectionCardAnchor(
                    range,
                    registry,
                    readerViewportRef.current,
                  )
                : null,
            );
          }
        }
      });
    };
    const unsubscribe = registry.subscribe(scheduleRefresh);
    viewer?.addEventListener("scroll", scheduleRefresh, { passive: true });
    window.addEventListener("resize", scheduleRefresh);
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleRefresh)
        : null;
    if (viewer) resizeObserver?.observe(viewer);
    if (readerViewportRef.current) {
      resizeObserver?.observe(readerViewportRef.current);
    }
    return () => {
      unsubscribe();
      viewer?.removeEventListener("scroll", scheduleRefresh);
      window.removeEventListener("resize", scheduleRefresh);
      resizeObserver?.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    session,
    enabled,
    registry,
    viewerRef,
    readerViewportRef,
    layoutVersion,
    refreshOverlay,
    updateCardAnchor,
  ]);

  // Recompute after zoom / mode changes on the next frames
  useEffect(() => {
    if (!selectionRangeRef.current) return;
    const timer = setTimeout(() => refreshOverlay(), 60);
    return () => clearTimeout(timer);
  }, [layoutVersion, refreshOverlay]);

  // Close context UI on outside pointer down
  useEffect(() => {
    if (!selectionRange && !deleteMenu && !contextCardAnchor) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (
        target.closest?.("[data-reader-context-card]") ||
        target.closest?.(".neo-selection-handle") ||
        target.closest?.("[data-note-indicator]") ||
        target.closest?.("[data-note-popup]") ||
        target.closest?.(".neo-pdf-link")
      ) {
        return;
      }
      // Let selection pointerdown handle starting a new selection; still close
      // the existing card first so stale UI never lingers.
      closeContextUI();
      markSuppressClick(250);
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    };
  }, [selectionRange, deleteMenu, contextCardAnchor, closeContextUI, markSuppressClick]);

  useEffect(() => {
    return () => {
      clearSuppressClickTimer();
      const touching = touchDragRef.current;
      if (touching?.timer) clearTimeout(touching.timer);
    };
  }, [clearSuppressClickTimer]);

  const beginSelectionHandleDrag = useCallback(
    (edge: SelectionHandleEdge, clientX: number, clientY: number) => {
      const range = selectionRangeRef.current;
      if (!range) return;
      onInteractionStartRef.current?.();
      const wasEditing = Boolean(activeEditRef.current);
      const originalAnchor = contextCardAnchorRef.current;
      handleDragRef.current = {
        edge,
        fixed: edge === "start" ? range.end : range.start,
        lastX: clientX,
        lastY: clientY,
        wasEditing,
        originalRange: range,
        originalText: selectionTextRef.current,
        originalAnchor,
        originalColor: selectionHighlightColor,
      };
      if (!wasEditing) {
        updateText("");
        updateCardAnchor(null);
      } else {
        const edit = activeEditRef.current;
        if (edit) {
          updateDeleteMenu({
            cfi: edit.originalCfi,
            hasNote: Boolean(edit.originalHighlight.note?.trim()),
            color: normalizeHighlightColor(edit.originalHighlight.color),
            showColors: false,
          });
        }
        updateText("");
      }
    },
    [
      selectionHighlightColor,
      updateCardAnchor,
      updateDeleteMenu,
      updateText,
    ],
  );

  const moveSelectionHandleDrag = useCallback(
    (edge: SelectionHandleEdge, clientX: number, clientY: number) => {
      const drag = handleDragRef.current;
      if (!drag) return;
      drag.lastX = clientX;
      drag.lastY = clientY;
      const hit = getPdfAnchorFromPoint(registry, clientX, clientY, {
        clamp: true,
      });
      if (!hit) return;
      const range = normalizePdfRange(
        edge === "start"
          ? { start: hit.anchor, end: drag.fixed }
          : { start: drag.fixed, end: hit.anchor },
      );
      applyLiveRange(range, drag.wasEditing);
    },
    [applyLiveRange, registry],
  );

  const endSelectionHandleDrag = useCallback(
    (edge: SelectionHandleEdge, clientX: number, clientY: number, cancelled: boolean) => {
      void edge;
      const drag = handleDragRef.current;
      if (!drag) return;
      handleDragRef.current = null;
      if (cancelled) {
        if (drag.wasEditing) {
          updateRangeRef(drag.originalRange);
          updateText(drag.originalText);
          updateCardAnchor(drag.originalAnchor);
          setSelectionHighlightColor(drag.originalColor);
          setSelectionGeometry(
            buildPdfSelectionGeometry(
              drag.originalRange,
              registry,
              readerViewportRef.current,
            ),
          );
          const edit = activeEditRef.current;
          if (edit) {
            updateHiddenKey(edit.originalCfi);
            updateDeleteMenu({
              cfi: edit.originalCfi,
              hasNote: Boolean(edit.originalHighlight.note?.trim()),
              color: normalizeHighlightColor(edit.originalHighlight.color),
              showColors: false,
            });
            setSelectionHighlightColor(
              normalizeHighlightColor(edit.originalHighlight.color),
            );
            setIsHighlightModified(false);
          }
        } else {
          updateRangeRef(drag.originalRange);
          setSelectionGeometry(
            buildPdfSelectionGeometry(
              drag.originalRange,
              registry,
              readerViewportRef.current,
            ),
          );
          void commitSelection(drag.originalRange, {
            x: drag.lastX,
            y: drag.lastY,
          });
        }
        return;
      }
      if (drag.wasEditing) {
        const edit = activeEditRef.current;
        const range = selectionRangeRef.current;
        if (edit && range) {
          const changed = formatPdfRangeAnchor(range) !== edit.originalCfi;
          setIsHighlightModified(changed);
          updateCardAnchor(
            getPdfSelectionCardAnchor(
              range,
              registry,
              readerViewportRef.current,
              { x: clientX, y: clientY },
            ),
          );
        }
        return;
      }
      if (selectionRangeRef.current) {
        void commitSelection(selectionRangeRef.current, {
          x: clientX,
          y: clientY,
        });
      }
    },
    [commitSelection, readerViewportRef, registry, updateCardAnchor, updateDeleteMenu, updateHiddenKey, updateRangeRef, updateText],
  );

  const finalizePendingHighlight = useCallback(async () => {
    const range = selectionRangeRef.current;
    if (!range) return;
    const edit = activeEditRef.current;
    if (edit) {
      const norm = normalizePdfRange(range);
      const newCfi = formatPdfRangeAnchor(norm);
      const changed = newCfi !== edit.originalCfi;
      activeEditRef.current = null;
      updateHiddenKey(null);
      setIsHighlightModified(false);
      updateDeleteMenu(null);
      updateText("");
      updateRangeRef(null);
      selectionGenRef.current += 1;
      setSelectionGeometry(null);
      setSelectionHighlightColor(null);
      updateCardAnchor(null);
      markSuppressClick();
      if (changed) {
        await updateHighlightRangeRef.current(
          edit.originalCfi,
          norm,
          edit.originalHighlight,
        );
      }
      return;
    }
    let text = selectionTextRef.current;
    const activeSession = sessionRef.current;
    if (!text && activeSession) {
      try {
        text = (
          await loadPdfRangeText(activeSession, range)
        ).text.trim();
      } catch {
        text = "";
      }
    }
    if (!text) return;
    const norm = normalizePdfRange(range);
    const color = getDefaultColorRef.current();
    const cardAnchor =
      contextCardAnchorRef.current ??
      getPdfSelectionCardAnchor(
        norm,
        registry,
        readerViewportRef.current,
      );
    selectionGenRef.current += 1;
    updateRangeRef(null);
    setSelectionGeometry(null);
    updateText("");
    setSelectionHighlightColor(null);
    markSuppressClick();
    const item = await addHighlightRef.current(norm, color);
    const cfi = item?.cfi ?? formatPdfRangeAnchor(norm);
    updateDeleteMenu({
      cfi,
      hasNote: Boolean(item?.note?.trim()),
      color,
      showColors: true,
    });
    updateCardAnchor(cardAnchor);
  }, [
    markSuppressClick,
    readerViewportRef,
    registry,
    updateCardAnchor,
    updateDeleteMenu,
    updateHiddenKey,
    updateRangeRef,
    updateText,
  ]);

  const handleChangeHighlightColor = useCallback(
    async (cfi: string, color: HighlightColor) => {
      const edit = activeEditRef.current;
      if (edit?.originalCfi === cfi) {
        resetSelectionState();
      } else {
        updateDeleteMenu(null);
        updateCardAnchor(null);
        updateText("");
        updateRangeRef(null);
        selectionGenRef.current += 1;
        setSelectionGeometry(null);
        setSelectionHighlightColor(null);
        activeEditRef.current = null;
        updateHiddenKey(null);
        setIsHighlightModified(false);
      }
      await changeHighlightColorRef.current(cfi, color);
    },
    [resetSelectionState, updateCardAnchor, updateDeleteMenu, updateHiddenKey, updateRangeRef, updateText],
  );

  const handleRemoveHighlight = useCallback(
    async (cfi: string) => {
      resetSelectionState();
      await removeHighlightRef.current(cfi);
    },
    [resetSelectionState],
  );

  const handleOpenNoteModalForHighlight = useCallback(
    (cfi: string) => {
      const edit = activeEditRef.current;
      const targetCfi = edit?.originalCfi ?? cfi;
      resetSelectionState();
      onOpenNoteModalRef.current(targetCfi);
    },
    [resetSelectionState],
  );

  const toggleDeleteMenuColors = useCallback(() => {
    const menu = deleteMenuRef.current;
    if (!menu) return;
    updateDeleteMenu({ ...menu, showColors: !menu.showColors });
  }, [updateDeleteMenu]);

  const isTouchSelecting = useCallback(
    () => Boolean(touchDragRef.current?.selecting),
    [],
  );

  const consumeSuppressClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    clearSuppressClickTimer();
    return true;
  }, [clearSuppressClickTimer]);

  const visibleDeleteMenu = useMemo(() => deleteMenu, [deleteMenu]);

  return {
    selectionRange,
    selectionText,
    selectionGeometry,
    selectionHighlightColor,
    contextCardAnchor,
    deleteMenu: visibleDeleteMenu,
    isHighlightModified,
    hiddenHighlightKey,
    toggleDeleteMenuColors,
    closeContextUI,
    finalizePendingHighlight,
    handleChangeHighlightColor,
    handleRemoveHighlight,
    handleOpenNoteModalForHighlight,
    beginSelectionHandleDrag,
    moveSelectionHandleDrag,
    endSelectionHandleDrag,
    consumeSuppressClick,
    suppressNextClick: markSuppressClick,
    isTouchSelecting,
    suppressClickRef,
    openHighlightForEdit,
    clearSelectionForOverlay: closeContextUI,
    commitActiveSelection,
    selectionTextRef,
    selectionRangeRef,
  };
}

export type PdfSelectionController = ReturnType<typeof usePdfSelection>;

