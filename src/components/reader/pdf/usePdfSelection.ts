import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { HighlightItem, ReadingMode } from "../readerUtils";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  SelectionEdgeTurnIndicator,
  SelectionHandleEdge,
  SelectionOverlayGeometry,
  SelectionPageTurnResult,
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
  getPdfRangeBoundaryClientPoint,
  getPdfSelectionCardAnchor,
  getPdfWordRangeAtPoint,
  loadPdfRangeText,
} from "./pdfSelectionUtils";
import {
  findCachedPdfImageHitAtClientPoint,
  resolvePdfImageUrlAtClientPoint,
  resolvePdfImageUrlForHit,
  type PdfImageRegionHit,
} from "./pdfImageHit";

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
  readingModeRef: { readonly current: ReadingMode };
  canTurnPageForSelection: (dir: "prev" | "next") => boolean;
  turnPageForSelection: (dir: "prev" | "next") => Promise<SelectionPageTurnResult>;
  openImageRef?: { readonly current: (url: string) => void };
}

const PAGED_EDGE_ZONE_PX = 32;
const PAGED_EDGE_FIRST_TURN_MS = 3000;
const PAGED_EDGE_REPEAT_TURN_MS = 1500;
const FIXED_IMAGE_HOLD_MS = 320;

interface FixedImageHoldState {
  touchId: number;
  startX: number;
  startY: number;
  startTime: number;
  ready: boolean;
  moved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  hit: PdfImageRegionHit;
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

interface WordDragState {
  mode: "word";
  pointerId: number;
  pointerType: string;
  pointerStartX: number;
  pointerStartY: number;
  lastX: number;
  lastY: number;
  wordPage: number;
  wordStart: number;
  wordEnd: number;
}

interface HighlightClickState {
  mode: "highlight";
  pointerId: number;
  key: string;
  startX: number;
  startY: number;
  moved: boolean;
}

type MouseDragState = TextDragState | WordDragState | HighlightClickState;

interface HandleDragState {
  edge: SelectionHandleEdge;
  fixed: PdfPointAnchor;
  pointerStartX: number;
  pointerStartY: number;
  offsetX: number;
  offsetY: number;
  moveThreshold: number;
  hasMoved: boolean;
  lastX: number;
  lastY: number;
  wasEditing: boolean;
  originalRange: PdfRangeAnchor;
  originalText: string;
  originalAnchor: ContextCardAnchor | null;
  originalColor: HighlightColor | null;
  originalDeleteMenu: DeleteMenuState | null;
  originalHiddenKey: string | null;
  originalModified: boolean;
}

interface TouchDragState {
  touchId: number;
  target: Element | null;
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
  readingModeRef,
  canTurnPageForSelection,
  turnPageForSelection,
  openImageRef,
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
  const [selectionHandlesHidden, setSelectionHandlesHidden] = useState(false);
  const [selectionEdgeTurnIndicator, setSelectionEdgeTurnIndicator] =
    useState<SelectionEdgeTurnIndicator | null>(null);
  const [hiddenHighlightKey, setHiddenHighlightKey] = useState<string | null>(
    null,
  );
  const hiddenHighlightKeyRef = useRef<string | null>(null);
  const activeEditRef = useRef<ActiveHighlightEdit | null>(null);

  const mouseDragRef = useRef<MouseDragState | null>(null);
  const lastPointerDownRef = useRef<{
    time: number;
    x: number;
    y: number;
  } | null>(null);
  const handleDragRef = useRef<HandleDragState | null>(null);
  const touchDragRef = useRef<TouchDragState | null>(null);
  const selectionGenRef = useRef(0);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const suppressTouchClickRef = useRef(false);
  const dismissedHighlightOnGestureRef = useRef(false);
  const imageHoldRef = useRef<FixedImageHoldState | null>(null);
  const lastTouchAtRef = useRef(0);
  const edgeTurnIndicatorTokenRef = useRef(0);
  const edgeTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const edgeTurnDirRef = useRef<"prev" | "next" | null>(null);
  const edgeTurnInFlightRef = useRef(false);
  const edgeTurnPointerRef = useRef<{ x: number; y: number } | null>(null);
  const edgeDragActiveRef = useRef(false);
  const armEdgeTurnRef = useRef<
    ((dir: "prev" | "next", delayMs: number) => void) | null
  >(null);
  const performEdgeTurnRef = useRef<
    ((dir: "prev" | "next") => Promise<void>) | null
  >(null);
  const reapplyActiveDragRef = useRef<
    ((clientX: number, clientY: number) => void) | null
  >(null);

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
  const canTurnPageForSelectionRef = useRef(canTurnPageForSelection);
  const turnPageForSelectionRef = useRef(turnPageForSelection);
  useEffect(() => {
    canTurnPageForSelectionRef.current = canTurnPageForSelection;
    turnPageForSelectionRef.current = turnPageForSelection;
  }, [canTurnPageForSelection, turnPageForSelection]);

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

  // Suppress the synthetic click that follows a touch/selection/highlight
  // gesture so it cannot activate a button that just mounted under the finger.
  // A fresh pointerdown starts a new deliberate gesture and clears the guard.
  useEffect(() => {
    const resetGestureGuards = () => {
      suppressClickRef.current = false;
      clearSuppressClickTimer();
      dismissedHighlightOnGestureRef.current = false;
      suppressTouchClickRef.current = false;
    };
    const handleClickCapture = (event: MouseEvent) => {
      if (event.button !== 0 || !suppressClickRef.current) return;
      suppressClickRef.current = false;
      clearSuppressClickTimer();
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    window.addEventListener("pointerdown", resetGestureGuards, true);
    window.addEventListener("click", handleClickCapture, true);
    return () => {
      window.removeEventListener("pointerdown", resetGestureGuards, true);
      window.removeEventListener("click", handleClickCapture, true);
    };
  }, [clearSuppressClickTimer]);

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


  const getEdgeTurnTarget = useCallback(
    (clientX: number, clientY: number): "prev" | "next" | null => {
      const viewport = readerViewportRef.current;
      if (!viewport) return null;
      const rect = viewport.getBoundingClientRect();
      if (
        clientX < rect.left - 2 ||
        clientX > rect.right + 2 ||
        clientY < rect.top - 12 ||
        clientY > rect.bottom + 12
      ) {
        return null;
      }
      if (clientX >= rect.right - PAGED_EDGE_ZONE_PX) return "next";
      if (clientX <= rect.left + PAGED_EDGE_ZONE_PX) return "prev";
      return null;
    },
    [readerViewportRef],
  );

  const clearEdgeTurnTimer = useCallback(() => {
    if (edgeTurnTimerRef.current) {
      clearTimeout(edgeTurnTimerRef.current);
      edgeTurnTimerRef.current = null;
    }
    edgeTurnDirRef.current = null;
  }, []);

  const clearEdgeTurnHold = useCallback(() => {
    clearEdgeTurnTimer();
    setSelectionEdgeTurnIndicator(null);
  }, [clearEdgeTurnTimer]);

  const clearEdgeTurn = useCallback(() => {
    clearEdgeTurnTimer();
    edgeTurnInFlightRef.current = false;
    edgeTurnPointerRef.current = null;
    setSelectionEdgeTurnIndicator(null);
  }, [clearEdgeTurnTimer]);

  const armEdgeTurn = useCallback(
    (direction: "prev" | "next", delayMs: number) => {
      if (edgeTurnTimerRef.current) {
        clearTimeout(edgeTurnTimerRef.current);
        edgeTurnTimerRef.current = null;
      }
      edgeTurnDirRef.current = direction;
      edgeTurnIndicatorTokenRef.current += 1;
      setSelectionEdgeTurnIndicator({
        direction,
        durationMs: delayMs,
        edgeOffset: 0,
        token: edgeTurnIndicatorTokenRef.current,
      });
      edgeTurnTimerRef.current = setTimeout(() => {
        edgeTurnTimerRef.current = null;
        void performEdgeTurnRef.current?.(direction);
      }, delayMs);
    },
    [],
  );

  const performEdgeTurn = useCallback(
    async (direction: "prev" | "next") => {
      if (edgeTurnInFlightRef.current) return;
      const pointer = edgeTurnPointerRef.current;
      if (!pointer || !edgeDragActiveRef.current) {
        clearEdgeTurnHold();
        return;
      }
      if (
        getEdgeTurnTarget(pointer.x, pointer.y) !== direction ||
        !canTurnPageForSelectionRef.current(direction)
      ) {
        clearEdgeTurnHold();
        return;
      }
      edgeTurnInFlightRef.current = true;
      clearEdgeTurnTimer();
      setSelectionEdgeTurnIndicator(null);
      let turned = false;
      try {
        const result = await turnPageForSelectionRef.current(direction);
        turned = result === "turned";
      } catch {
        turned = false;
      }
      edgeTurnInFlightRef.current = false;
      if (!edgeDragActiveRef.current) return;
      if (!turned) {
        clearEdgeTurnHold();
        return;
      }
      const latestPointer = edgeTurnPointerRef.current ?? pointer;
      reapplyActiveDragRef.current?.(latestPointer.x, latestPointer.y);
      if (!edgeDragActiveRef.current) return;
      const nextTarget = getEdgeTurnTarget(latestPointer.x, latestPointer.y);
      if (
        nextTarget === direction &&
        canTurnPageForSelectionRef.current(direction)
      ) {
        armEdgeTurnRef.current?.(direction, PAGED_EDGE_REPEAT_TURN_MS);
      } else {
        clearEdgeTurnHold();
      }
    },
    [clearEdgeTurnHold, clearEdgeTurnTimer, getEdgeTurnTarget],
  );
  useEffect(() => {
    armEdgeTurnRef.current = armEdgeTurn;
    performEdgeTurnRef.current = performEdgeTurn;
  }, [armEdgeTurn, performEdgeTurn]);

  const updateEdgeAutoTurn = useCallback(
    (clientX: number, clientY: number) => {
      edgeTurnPointerRef.current = { x: clientX, y: clientY };
      if (!edgeDragActiveRef.current) return;
      if (readingModeRef.current !== "paginated") {
        if (edgeTurnDirRef.current || edgeTurnTimerRef.current) {
          clearEdgeTurnHold();
        }
        return;
      }
      if (edgeTurnInFlightRef.current) return;
      const target = getEdgeTurnTarget(clientX, clientY);
      if (!target) {
        clearEdgeTurnHold();
        return;
      }
      if (edgeTurnDirRef.current === target && edgeTurnTimerRef.current) {
        return;
      }
      if (!canTurnPageForSelectionRef.current(target)) {
        clearEdgeTurnHold();
        return;
      }
      clearEdgeTurnTimer();
      armEdgeTurn(target, PAGED_EDGE_FIRST_TURN_MS);
    },
    [
      armEdgeTurn,
      clearEdgeTurnHold,
      clearEdgeTurnTimer,
      getEdgeTurnTarget,
      readingModeRef,
    ],
  );

  const resetSelectionState = useCallback(() => {
    selectionGenRef.current += 1;
    clearEdgeTurn();
    edgeDragActiveRef.current = false;
    updateRangeRef(null);
    updateText("");
    setSelectionGeometry(null);
    setSelectionHighlightColor(null);
    updateDeleteMenu(null);
    updateCardAnchor(null);
    updateHiddenKey(null);
    setSelectionHandlesHidden(false);
    activeEditRef.current = null;
    setIsHighlightModified(false);
  }, [clearEdgeTurn, updateCardAnchor, updateDeleteMenu, updateHiddenKey, updateRangeRef, updateText]);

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
      setSelectionHandlesHidden(false);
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
    (range: PdfRangeAnchor, editingPreview: boolean, swapHandles = false) => {
      const norm = normalizePdfRange(range);
      selectionRangeRef.current = norm;
      setSelectionRange(norm);
      let geometry = buildPdfSelectionGeometry(
        norm,
        registry,
        readerViewportRef.current,
      );
      if (geometry && swapHandles) {
        geometry = {
          ...geometry,
          start: geometry.end,
          end: geometry.start,
        };
      }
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

    const wordRangeForHit = (
      hitAnchor: PdfPointAnchor,
      page: number,
      wordStart: number,
      wordEnd: number,
    ): PdfRangeAnchor => {
      const wordStartAnchor: PdfPointAnchor = { page, offset: wordStart };
      const wordEndAnchor: PdfPointAnchor = { page, offset: wordEnd };
      if (comparePdfAnchors(hitAnchor, wordStartAnchor) < 0) {
        return normalizePdfRange({ start: hitAnchor, end: wordEndAnchor });
      }
      if (comparePdfAnchors(hitAnchor, wordEndAnchor) > 0) {
        return normalizePdfRange({ start: wordStartAnchor, end: hitAnchor });
      }
      return { start: wordStartAnchor, end: wordEndAnchor };
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      if (target?.closest?.(".neo-pdf-text-figure__button")) return;
      if (
        dismissedHighlightOnGestureRef.current ||
        selectionRangeRef.current ||
        contextCardAnchorRef.current ||
        deleteMenuRef.current
      ) {
        dismissedHighlightOnGestureRef.current = true;
        return;
      }
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      onInteractionStartRef.current?.();
      const hit = findPdfHighlightAtPoint(
        event.clientX,
        event.clientY,
        highlightsListRef.current,
        registry,
        hiddenHighlightKeyRef.current,
      );
      if (hit) {
        lastPointerDownRef.current = null;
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

      const now = Date.now();
      const prevDown = lastPointerDownRef.current;
      const isDoubleClick =
        event.detail >= 2 ||
        Boolean(
          prevDown &&
            now - prevDown.time <= 550 &&
            Math.hypot(event.clientX - prevDown.x, event.clientY - prevDown.y) <=
              8,
        );
      lastPointerDownRef.current = {
        time: now,
        x: event.clientX,
        y: event.clientY,
      };
      if (isDoubleClick) {
        if (
          findCachedPdfImageHitAtClientPoint(
            viewer,
            sessionRef.current,
            event.clientX,
            event.clientY,
          )
        ) {
          markSuppressClick(250);
          return;
        }
        const word = getPdfWordRangeAtPoint(
          registry,
          event.clientX,
          event.clientY,
        );
        if (!word) return;
        beginNewSelection();
        markSuppressClick();
        setSelectionHandlesHidden(true);
        applyLiveRange(word.range, false);
        mouseDragRef.current = {
          mode: "word",
          pointerId: event.pointerId,
          pointerType: event.pointerType || "mouse",
          pointerStartX: event.clientX,
          pointerStartY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          wordPage: word.range.start.page,
          wordStart: word.range.start.offset,
          wordEnd: word.range.end.offset,
        };
        edgeDragActiveRef.current = true;
        edgeTurnPointerRef.current = { x: event.clientX, y: event.clientY };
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

    const finishTouchDrag = (
      state: TouchDragState,
      clientX: number,
      clientY: number,
      cancelled: boolean,
      preventDefaultEvent?: Event,
    ) => {
      if (touchDragRef.current !== state) return;
      const openingHighlight =
        !cancelled && Boolean(state.hitKey) && !state.moved;
      if (
        (state.selecting || openingHighlight) &&
        preventDefaultEvent?.cancelable
      ) {
        preventDefaultEvent.preventDefault();
      }
      if (state.selecting || openingHighlight) {
        suppressTouchClickRef.current = true;
      }
      clearTouchTimer(state);
      touchDragRef.current = null;
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      if (state.selecting) {
        markSuppressClick();
        setSelectionHandlesHidden(false);
        if (state.range) {
          commitActiveSelection(
            cancelled
              ? { x: state.lastX, y: state.lastY }
              : { x: clientX, y: clientY },
          );
        }
        return;
      }
      if (openingHighlight) {
        markSuppressClick();
        openHighlightForEdit(state.hitKey!);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        const touchState = touchDragRef.current;
        if (!touchState?.selecting || touchState.target?.isConnected) return;
        touchState.lastX = event.clientX;
        touchState.lastY = event.clientY;
        updateEdgeAutoTurn(event.clientX, event.clientY);
        const hit = getPdfAnchorFromPoint(
          registry,
          event.clientX,
          event.clientY,
          { clamp: true },
        );
        if (!hit) return;
        const norm = wordRangeForHit(
          hit.anchor,
          touchState.wordPage,
          touchState.wordStart,
          touchState.wordEnd,
        );
        touchState.range = norm;
        applyLiveRange(norm, false);
        return;
      }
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
      if (drag.mode === "word") {
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        const hit = getPdfAnchorFromPoint(
          registry,
          event.clientX,
          event.clientY,
          { clamp: true },
        );
        if (!hit) return;
        const hitWord = expandWordAtOffset(
          hit.runtime.textModel.flatText,
          hit.anchor.offset,
        );
        const wordStartAnchor: PdfPointAnchor = {
          page: drag.wordPage,
          offset: drag.wordStart,
        };
        const wordEndAnchor: PdfPointAnchor = {
          page: drag.wordPage,
          offset: drag.wordEnd,
        };
        const hitStart: PdfPointAnchor = {
          page: hit.runtime.pageNumber,
          offset: hitWord ? hitWord.start : hit.anchor.offset,
        };
        const hitEnd: PdfPointAnchor = {
          page: hit.runtime.pageNumber,
          offset: hitWord ? hitWord.end : hit.anchor.offset,
        };
        let range: PdfRangeAnchor;
        if (comparePdfAnchors(hitStart, wordStartAnchor) < 0) {
          range = { start: hitStart, end: wordEndAnchor };
        } else if (comparePdfAnchors(hitEnd, wordEndAnchor) > 0) {
          range = { start: wordStartAnchor, end: hitEnd };
        } else {
          range = { start: wordStartAnchor, end: wordEndAnchor };
        }
        applyLiveRange(normalizePdfRange(range), false);
        updateEdgeAutoTurn(event.clientX, event.clientY);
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
        edgeDragActiveRef.current = true;
        beginNewSelection();
        markSuppressClick();
        setSelectionHandlesHidden(true);
      }
      if (!drag.active) return;
      updateEdgeAutoTurn(event.clientX, event.clientY);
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
      dismissedHighlightOnGestureRef.current = false;
      if (event.pointerType === "touch") {
        const touchState = touchDragRef.current;
        if (touchState) {
          finishTouchDrag(touchState, event.clientX, event.clientY, false);
        }
        return;
      }
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      mouseDragRef.current = null;
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      if (drag.mode === "highlight") {
        if (!drag.moved) {
          openHighlightForEdit(drag.key);
        }
        return;
      }
      if (drag.mode === "word") {
        setSelectionHandlesHidden(false);
        markSuppressClick();
        commitActiveSelection({ x: event.clientX, y: event.clientY });
        return;
      }
      if (!drag.active) return;
      markSuppressClick();
      setSelectionHandlesHidden(false);
      commitActiveSelection({ x: event.clientX, y: event.clientY });
    };

    const onPointerCancel = (event: PointerEvent) => {
      dismissedHighlightOnGestureRef.current = false;
      if (event.pointerType === "touch") {
        const touchState = touchDragRef.current;
        if (touchState) {
          finishTouchDrag(touchState, touchState.lastX, touchState.lastY, true);
        }
        return;
      }
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      mouseDragRef.current = null;
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      if (drag.mode === "word") {
        setSelectionHandlesHidden(false);
        markSuppressClick();
        commitActiveSelection({ x: drag.lastX, y: drag.lastY });
        return;
      }
      if (drag.mode === "text" && drag.active) {
        markSuppressClick();
        setSelectionHandlesHidden(false);
        commitActiveSelection({ x: drag.lastX, y: drag.lastY });
      }
    };

    const onDblClick = (event: MouseEvent) => {
      if (Date.now() - lastTouchAtRef.current < 800) return;
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.(".neo-pdf-text-figure__button")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      const imageHit = findCachedPdfImageHitAtClientPoint(
        viewer,
        sessionRef.current,
        event.clientX,
        event.clientY,
      );
      if (openImageRef?.current && sessionRef.current) {
        event.preventDefault();
        const activeSession = sessionRef.current;
        if (imageHit) {
          void resolvePdfImageUrlForHit(activeSession, imageHit).then((url) => {
            if (url) openImageRef.current?.(url);
          });
        } else {
          void resolvePdfImageUrlAtClientPoint(
            viewer,
            activeSession,
            event.clientX,
            event.clientY,
          ).then((url) => {
            if (url) openImageRef.current?.(url);
          });
        }
        return;
      }
      // Selection is handled on the second pointerdown so clicking and
      // dragging after a double-click extends the word smoothly, just like
      // the EPUB reader.
      event.preventDefault();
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
      setSelectionHandlesHidden(true);
      edgeDragActiveRef.current = true;
      edgeTurnPointerRef.current = { x: state.lastX, y: state.lastY };
      applyLiveRange(range, false);
    };

    const onTouchStart = (event: TouchEvent) => {
      lastTouchAtRef.current = Date.now();
      const existing = touchDragRef.current;
      if (existing) {
        clearTouchTimer(existing);
        touchDragRef.current = null;
      }
      const activeImageHold = imageHoldRef.current;
      if (activeImageHold) {
        if (activeImageHold.timer) clearTimeout(activeImageHold.timer);
        imageHoldRef.current = null;
      }
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (target?.closest?.("[data-reader-context-card]")) return;
      if (target?.closest?.(".neo-pdf-text-figure__button")) return;
      if (
        dismissedHighlightOnGestureRef.current ||
        selectionRangeRef.current ||
        contextCardAnchorRef.current ||
        deleteMenuRef.current
      ) {
        dismissedHighlightOnGestureRef.current = true;
        return;
      }
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      const imageHit = findCachedPdfImageHitAtClientPoint(
        viewer,
        sessionRef.current,
        touch.clientX,
        touch.clientY,
      );
      if (imageHit && openImageRef?.current) {
        const hold: FixedImageHoldState = {
          touchId: touch.identifier,
          startX: touch.clientX,
          startY: touch.clientY,
          startTime: Date.now(),
          ready: false,
          moved: false,
          timer: null,
          hit: imageHit,
        };
        hold.timer = setTimeout(() => {
          if (imageHoldRef.current !== hold || hold.moved) return;
          hold.ready = true;
          hold.timer = null;
          try {
            navigator.vibrate?.(12);
          } catch {
            // Ignore unsupported vibration
          }
          void sessionRef.current
            ?.getPageImages(imageHit.pageNumber)
            .catch(() => []);
        }, FIXED_IMAGE_HOLD_MS);
        imageHoldRef.current = hold;
        return;
      }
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
        target,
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
      const holding = imageHoldRef.current;
      if (holding) {
        const touch = findTouch(event.touches, holding.touchId);
        if (
          touch &&
          Math.hypot(
            touch.clientX - holding.startX,
            touch.clientY - holding.startY,
          ) > 10
        ) {
          holding.moved = true;
          if (holding.timer) {
            clearTimeout(holding.timer);
            holding.timer = null;
          }
        }
        return;
      }
      const state = touchDragRef.current;
      if (!state) return;
      const touch = findTouch(event.touches, state.touchId);
      if (!touch) return;
      state.lastX = touch.clientX;
      state.lastY = touch.clientY;
      if (state.selecting) {
        if (event.cancelable) event.preventDefault();
        updateEdgeAutoTurn(touch.clientX, touch.clientY);
        const hit = getPdfAnchorFromPoint(
          registry,
          touch.clientX,
          touch.clientY,
          { clamp: true },
        );
        if (!hit) return;
        const norm = wordRangeForHit(
          hit.anchor,
          state.wordPage,
          state.wordStart,
          state.wordEnd,
        );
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
      if (suppressTouchClickRef.current) {
        if (event.cancelable) event.preventDefault();
        suppressTouchClickRef.current = false;
      }
      const holding = imageHoldRef.current;
      if (holding) {
        const touch = findTouch(event.changedTouches, holding.touchId);
        if (!touch) return;
        if (holding.timer) {
          clearTimeout(holding.timer);
          holding.timer = null;
        }
        imageHoldRef.current = null;
        const moved =
          holding.moved ||
          Math.hypot(
            touch.clientX - holding.startX,
            touch.clientY - holding.startY,
          ) > 10;
        const held =
          holding.ready || Date.now() - holding.startTime >= FIXED_IMAGE_HOLD_MS;
        if (!moved && held && openImageRef?.current) {
          if (event.cancelable) event.preventDefault();
          suppressTouchClickRef.current = true;
          markSuppressClick(550);
          const activeSession = sessionRef.current;
          if (activeSession) {
            void resolvePdfImageUrlForHit(activeSession, holding.hit).then(
              (url) => {
                if (url) openImageRef.current?.(url);
              },
            );
          }
        }
        return;
      }
      const state = touchDragRef.current;
      if (!state) return;
      const touch = findTouch(event.changedTouches, state.touchId);
      if (!touch) return;
      finishTouchDrag(state, touch.clientX, touch.clientY, false, event);
      dismissedHighlightOnGestureRef.current = false;
    };

    const onTouchCancel = () => {
      const holding = imageHoldRef.current;
      if (holding) {
        if (holding.timer) clearTimeout(holding.timer);
        imageHoldRef.current = null;
      }
      const state = touchDragRef.current;
      if (!state) return;
      finishTouchDrag(state, state.lastX, state.lastY, true);
      dismissedHighlightOnGestureRef.current = false;
    };

    viewer.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    viewer.addEventListener("dblclick", onDblClick);
    viewer.addEventListener("touchstart", onTouchStart, { passive: true });
    const touchMoveOptions: AddEventListenerOptions = { passive: false };
    // Track move/end on window so a drag survives the original touch target
    // being unmounted during a fixed-layout page turn.
    window.addEventListener("touchmove", onTouchMove, touchMoveOptions);
    window.addEventListener("touchend", onTouchEnd, { passive: false });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      viewer.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      viewer.removeEventListener("dblclick", onDblClick);
      viewer.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      const touching = touchDragRef.current;
      if (touching) clearTouchTimer(touching);
      touchDragRef.current = null;
    };
  }, [
    session,
    enabled,
    registry,
    viewerRef,
    readerViewportRef,
    layoutVersion,
    openHighlightForEdit,
    applyLiveRange,
    commitActiveSelection,
    commitSelection,
    markSuppressClick,
    openImageRef,
    updateCardAnchor,
    updateDeleteMenu,
    updateHiddenKey,
    updateRangeRef,
    updateText,
    clearEdgeTurnHold,
    updateEdgeAutoTurn,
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
      // the existing card first so stale UI never lingers. The upcoming
      // pointerup/touchend for this same gesture must not reopen the highlight.
      dismissedHighlightOnGestureRef.current = true;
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
      const holding = imageHoldRef.current;
      if (holding?.timer) clearTimeout(holding.timer);
      imageHoldRef.current = null;
    };
  }, [clearSuppressClickTimer]);

  const beginSelectionHandleDrag = useCallback(
    (
      edge: SelectionHandleEdge,
      clientX: number,
      clientY: number,
      pointerType = "mouse",
    ) => {
      const range = selectionRangeRef.current;
      if (!range) return;
      onInteractionStartRef.current?.();
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      const wasEditing = Boolean(activeEditRef.current);
      const boundary = getPdfRangeBoundaryClientPoint(range, registry, edge);
      handleDragRef.current = {
        edge,
        fixed: edge === "start" ? range.end : range.start,
        pointerStartX: clientX,
        pointerStartY: clientY,
        offsetX: boundary ? clientX - boundary.x : 0,
        offsetY: boundary ? clientY - boundary.y : 0,
        moveThreshold: pointerType === "touch" ? 5 : 3,
        hasMoved: false,
        lastX: clientX,
        lastY: clientY,
        wasEditing,
        originalRange: range,
        originalText: selectionTextRef.current,
        originalAnchor: contextCardAnchorRef.current,
        originalColor: selectionHighlightColor,
        originalDeleteMenu: deleteMenuRef.current,
        originalHiddenKey: hiddenHighlightKeyRef.current,
        originalModified: isHighlightModified,
      };
      setSelectionHandlesHidden(false);
    },
    [
      clearEdgeTurnHold,
      isHighlightModified,
      registry,
      selectionHighlightColor,
    ],
  );

  const moveSelectionHandleDrag = useCallback(
    (edge: SelectionHandleEdge, clientX: number, clientY: number) => {
      const drag = handleDragRef.current;
      if (!drag || drag.edge !== edge) return;
      drag.lastX = clientX;
      drag.lastY = clientY;
      if (!drag.hasMoved) {
        const distance = Math.hypot(
          clientX - drag.pointerStartX,
          clientY - drag.pointerStartY,
        );
        if (distance < drag.moveThreshold) return;
        drag.hasMoved = true;
        edgeDragActiveRef.current = true;
        updateDeleteMenu(null);
        updateCardAnchor(null);
        updateText("");
        setIsHighlightModified(false);
      }
      updateEdgeAutoTurn(clientX, clientY);
      const hit = getPdfAnchorFromPoint(
        registry,
        clientX - drag.offsetX,
        clientY - drag.offsetY,
        { clamp: true },
      );
      if (!hit) return;
      const range = normalizePdfRange(
        edge === "start"
          ? { start: hit.anchor, end: drag.fixed }
          : { start: drag.fixed, end: hit.anchor },
      );
      const comparison = comparePdfAnchors(hit.anchor, drag.fixed);
      const movingBoundary =
        comparison < 0 ? "start" : comparison > 0 ? "end" : drag.edge;
      applyLiveRange(range, false, movingBoundary !== drag.edge);
    },
    [
      applyLiveRange,
      registry,
      updateCardAnchor,
      updateDeleteMenu,
      updateEdgeAutoTurn,
      updateText,
    ],
  );

  const endSelectionHandleDrag = useCallback(
    (
      edge: SelectionHandleEdge,
      clientX: number,
      clientY: number,
      cancelled: boolean,
    ) => {
      const drag = handleDragRef.current;
      if (!drag || drag.edge !== edge) return;
      handleDragRef.current = null;
      edgeDragActiveRef.current = false;
      clearEdgeTurnHold();
      if (!drag.hasMoved) return;
      setSelectionHandlesHidden(false);
      const currentRange = selectionRangeRef.current ?? drag.originalRange;
      const collapsed =
        currentRange.start.page === currentRange.end.page &&
        currentRange.end.offset <= currentRange.start.offset;
      if (cancelled || (drag.wasEditing && collapsed)) {
        updateRangeRef(drag.originalRange);
        updateText(drag.originalText);
        updateCardAnchor(drag.originalAnchor);
        updateDeleteMenu(drag.originalDeleteMenu);
        updateHiddenKey(drag.originalHiddenKey);
        setSelectionHighlightColor(drag.originalColor);
        setIsHighlightModified(drag.originalModified);
        setSelectionGeometry(
          buildPdfSelectionGeometry(
            drag.originalRange,
            registry,
            readerViewportRef.current,
          ),
        );
        return;
      }

      const adjustedX = clientX - drag.offsetX;
      const adjustedY = clientY - drag.offsetY;
      if (drag.wasEditing) {
        const edit = activeEditRef.current;
        if (edit) {
          const changed =
            formatPdfRangeAnchor(currentRange) !== edit.originalCfi;
          setIsHighlightModified(changed);
          updateHiddenKey(drag.originalHiddenKey ?? edit.originalCfi);
          const color = normalizeHighlightColor(edit.originalHighlight.color);
          updateDeleteMenu({
            cfi: edit.originalCfi,
            hasNote: Boolean(edit.originalHighlight.note?.trim()),
            color,
            showColors: false,
          });
          setSelectionHighlightColor(drag.originalColor ?? color);
          setSelectionGeometry(
            buildPdfSelectionGeometry(
              currentRange,
              registry,
              readerViewportRef.current,
            ),
          );
          updateText("");
          updateCardAnchor(
            getPdfSelectionCardAnchor(
              currentRange,
              registry,
              readerViewportRef.current,
              { x: adjustedX, y: adjustedY },
            ),
          );
        }
        return;
      }
      void commitSelection(currentRange, {
        x: clientX,
        y: clientY,
      });
    },
    [
      clearEdgeTurnHold,
      commitSelection,
      readerViewportRef,
      registry,
      updateCardAnchor,
      updateDeleteMenu,
      updateHiddenKey,
      updateRangeRef,
      updateText,
    ],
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

  useEffect(() => {
    reapplyActiveDragRef.current = (clientX: number, clientY: number) => {
      const handleDrag = handleDragRef.current;
      if (handleDrag && handleDrag.hasMoved) {
        const hit = getPdfAnchorFromPoint(
          registry,
          clientX - handleDrag.offsetX,
          clientY - handleDrag.offsetY,
          { clamp: true },
        );
        if (!hit) return;
        const range = normalizePdfRange(
          handleDrag.edge === "start"
            ? { start: hit.anchor, end: handleDrag.fixed }
            : { start: handleDrag.fixed, end: hit.anchor },
        );
        const comparison = comparePdfAnchors(hit.anchor, handleDrag.fixed);
        const movingBoundary =
          comparison < 0
            ? "start"
            : comparison > 0
              ? "end"
              : handleDrag.edge;
        applyLiveRange(range, false, movingBoundary !== handleDrag.edge);
        return;
      }
      const mouseDrag = mouseDragRef.current;
      if (mouseDrag) {
        if (mouseDrag.mode === "text" && mouseDrag.active) {
          const hit = getPdfAnchorFromPoint(registry, clientX, clientY, {
            clamp: true,
          });
          if (!hit) return;
          applyLiveRange(
            normalizePdfRange({ start: mouseDrag.origin, end: hit.anchor }),
            false,
          );
          return;
        }
        if (mouseDrag.mode === "word") {
          const hit = getPdfAnchorFromPoint(registry, clientX, clientY, {
            clamp: true,
          });
          if (!hit) return;
          const hitWord = expandWordAtOffset(
            hit.runtime.textModel.flatText,
            hit.anchor.offset,
          );
          const wordStartAnchor: PdfPointAnchor = {
            page: mouseDrag.wordPage,
            offset: mouseDrag.wordStart,
          };
          const wordEndAnchor: PdfPointAnchor = {
            page: mouseDrag.wordPage,
            offset: mouseDrag.wordEnd,
          };
          const hitStart: PdfPointAnchor = {
            page: hit.runtime.pageNumber,
            offset: hitWord ? hitWord.start : hit.anchor.offset,
          };
          const hitEnd: PdfPointAnchor = {
            page: hit.runtime.pageNumber,
            offset: hitWord ? hitWord.end : hit.anchor.offset,
          };
          let range: PdfRangeAnchor;
          if (comparePdfAnchors(hitStart, wordStartAnchor) < 0) {
            range = { start: hitStart, end: wordEndAnchor };
          } else if (comparePdfAnchors(hitEnd, wordEndAnchor) > 0) {
            range = { start: wordStartAnchor, end: hitEnd };
          } else {
            range = { start: wordStartAnchor, end: wordEndAnchor };
          }
          applyLiveRange(normalizePdfRange(range), false);
          return;
        }
      }
      const touch = touchDragRef.current;
      if (touch?.selecting) {
        const hit = getPdfAnchorFromPoint(registry, clientX, clientY, {
          clamp: true,
        });
        if (!hit) return;
        const hitWord = expandWordAtOffset(
          hit.runtime.textModel.flatText,
          hit.anchor.offset,
        );
        const wordStartAnchor: PdfPointAnchor = {
          page: touch.wordPage,
          offset: touch.wordStart,
        };
        const wordEndAnchor: PdfPointAnchor = {
          page: touch.wordPage,
          offset: touch.wordEnd,
        };
        const hitStart: PdfPointAnchor = {
          page: hit.runtime.pageNumber,
          offset: hitWord ? hitWord.start : hit.anchor.offset,
        };
        const hitEnd: PdfPointAnchor = {
          page: hit.runtime.pageNumber,
          offset: hitWord ? hitWord.end : hit.anchor.offset,
        };
        let range: PdfRangeAnchor;
        if (comparePdfAnchors(hitStart, wordStartAnchor) < 0) {
          range = { start: hitStart, end: wordEndAnchor };
        } else if (comparePdfAnchors(hitEnd, wordEndAnchor) > 0) {
          range = { start: wordStartAnchor, end: hitEnd };
        } else {
          range = { start: wordStartAnchor, end: wordEndAnchor };
        }
        const norm = normalizePdfRange(range);
        touch.range = norm;
        applyLiveRange(norm, false);
      }
    };
  }, [applyLiveRange, registry]);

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
    edgeTurnIndicator: selectionEdgeTurnIndicator,
    selectionHighlightColor,
    contextCardAnchor,
    deleteMenu: visibleDeleteMenu,
    isHighlightModified,
    selectionHandlesHidden,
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

