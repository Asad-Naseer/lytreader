import { useEffect } from "react";
import type { RefObject, Dispatch, SetStateAction } from "react";
import localforage from "localforage";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { ReadingMode } from "../readerUtils";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import type { PdfSelectionController } from "./usePdfSelection";

const ZOOM_MIN = 50;
const ZOOM_MAX = 300;
const ZOOM_STEP = 10;
const PAGINATED_WHEEL_THRESHOLD = 50;
const PAGINATED_WHEEL_COOLDOWN_MS = 320;
const PAGINATED_SWIPE_MIN_PX = 42;
const PAGINATED_SWIPE_MAX_MS = 600;
const PAGINATED_SWIPE_MAX_HOLD_MS = 220;
const MOUSE_DBLCLICK_GUARD_MS = 150;

export interface PdfInteractionTts {
  readonly ttsBarOpenRef: { readonly current: boolean };
  jumpToSentenceAtPoint: (clientX: number, clientY: number) => boolean;
}

interface UsePdfViewerInteractionsParams {
  viewMounted: boolean;
  session: PdfSession | null;
  viewerRef: RefObject<HTMLDivElement | null>;
  readerViewportRef: RefObject<HTMLDivElement | null>;
  documentHandleRef: RefObject<PdfDocumentHandle | null>;
  selectionRef: RefObject<PdfSelectionController>;
  ttsRef: { readonly current: PdfInteractionTts };
  readingModeRef: { readonly current: ReadingMode };
  overlayBlockingRef: { readonly current: boolean };
  showFontMenuRef: { readonly current: boolean };
  zoomPercentRef: { readonly current: number };
  currentAnchorRef: { readonly current: PdfPointAnchor };
  pendingBarToggleTimerRef: {
    current: ReturnType<typeof setTimeout> | null;
  };
  suppressClickUntilRef: { current: number };
  isClosingRef: { readonly current: boolean };
  hasUserInputRef: { current: boolean };
  setShowFontMenu: Dispatch<SetStateAction<boolean>>;
  setShowHeaderFooter: Dispatch<SetStateAction<boolean>>;
  turnPageRef: { readonly current: (dir: "prev" | "next") => void };
  setZoomToRef: {
    readonly current: (raw: number, anchorOverride?: PdfPointAnchor) => void;
  };
  isTouchSelecting: () => boolean;
}

export function usePdfViewerInteractions({
  viewMounted,
  session,
  viewerRef,
  readerViewportRef,
  documentHandleRef,
  selectionRef,
  ttsRef,
  readingModeRef,
  overlayBlockingRef,
  showFontMenuRef,
  zoomPercentRef,
  currentAnchorRef,
  pendingBarToggleTimerRef,
  suppressClickUntilRef,
  isClosingRef,
  hasUserInputRef,
  setShowFontMenu,
  setShowHeaderFooter,
  turnPageRef,
  setZoomToRef,
  isTouchSelecting,
}: UsePdfViewerInteractionsParams) {
  useEffect(() => {
    if (!viewMounted || !session) return;
    const viewer = viewerRef.current;
    const viewport = readerViewportRef.current;
    if (!viewer || !viewport) return;

    let touchActive = false;
    let touchMoved = false;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let touchFirstMoveAt = 0;
    let touchLastX = 0;
    let touchLastY = 0;
    let lastTouchEndAt = 0;
    let lastSwipeTurnAt = 0;
    let wheelAccum = 0;
    let wheelDir = 0;
    let wheelCooldownUntil = 0;
    let wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;
    let wheelZoomAccum = 0;
    let pinch: {
      startDist: number;
      startZoom: number;
      anchor: PdfPointAnchor;
      lastZoom: number;
    } | null = null;

    const clearPendingToggle = () => {
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
    };

    const getPinchDist = (touches: TouchList) =>
      Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY,
      );

    const handleViewerPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (event.button === 0) {
        hasUserInputRef.current = true;
      }
      clearPendingToggle();
    };

    const handleClick = (event: MouseEvent) => {
      if (isClosingRef.current) return;
      if (selectionRef.current.consumeSuppressClick()) return;
      if (Date.now() < suppressClickUntilRef.current) return;
      const target = event.target as Element | null;
      if (target?.closest?.(".neo-pdf-link")) return;
      if (event.button !== 0) return;
      const isTouch = touchActive || Date.now() - lastTouchEndAt < 1000;
      if (isTouch && touchMoved) return;
      if (!isTouch && event.detail >= 2) {
        clearPendingToggle();
        return;
      }
      if (showFontMenuRef.current) {
        setShowFontMenu(false);
        clearPendingToggle();
        return;
      }

      if (ttsRef.current.ttsBarOpenRef.current) {
        if (
          ttsRef.current.jumpToSentenceAtPoint(
            event.clientX,
            event.clientY,
          )
        ) {
          clearPendingToggle();
          return;
        }
      }

      const runClickAction = () => {
        if (isClosingRef.current || overlayBlockingRef.current) return;
        const rect = viewport.getBoundingClientRect();
        const width = viewport.clientWidth || window.innerWidth;
        const relativeX = event.clientX - rect.left;
        const isPaginated = readingModeRef.current === "paginated";
        const edgeThreshold = isPaginated ? 0.18 : 0.01;
        const isLeftEdge = relativeX < width * edgeThreshold;
        const isRightEdge = relativeX > width * (1 - edgeThreshold);
        if (isLeftEdge || isRightEdge) {
          clearPendingToggle();
          turnPageRef.current(isLeftEdge ? "prev" : "next");
          return;
        }
        hasUserInputRef.current = true;
        setShowHeaderFooter((prev) => !prev);
      };

      if (isTouch) {
        clearPendingToggle();
        runClickAction();
        return;
      }

      clearPendingToggle();
      pendingBarToggleTimerRef.current = setTimeout(() => {
        pendingBarToggleTimerRef.current = null;
        if (selectionRef.current.deleteMenu) return;
        runClickAction();
      }, MOUSE_DBLCLICK_GUARD_MS);
    };

    const handleTouchStart = (event: TouchEvent) => {
      clearPendingToggle();
      if (event.touches.length !== 1) {
        touchActive = false;
        return;
      }
      const touch = event.touches[0];
      touchActive = true;
      touchMoved = false;
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      touchLastX = touch.clientX;
      touchLastY = touch.clientY;
      touchStartTime = Date.now();
      touchFirstMoveAt = 0;
      hasUserInputRef.current = true;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!touchActive) return;
      const touch = event.touches[0];
      if (!touch) return;
      if (touchFirstMoveAt === 0) {
        if (
          Math.hypot(
            touch.clientX - touchStartX,
            touch.clientY - touchStartY,
          ) > 6
        ) {
          touchFirstMoveAt = Date.now();
        }
      }
      touchLastX = touch.clientX;
      touchLastY = touch.clientY;
      if (
        Math.hypot(
          touch.clientX - touchStartX,
          touch.clientY - touchStartY,
        ) > 6
      ) {
        touchMoved = true;
      }
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (!touchActive) return;
      const now = Date.now();
      const touch = event.changedTouches?.[0] ?? null;
      const endX = touch ? touch.clientX : touchLastX;
      const endY = touch ? touch.clientY : touchLastY;
      const dx = endX - touchStartX;
      const dy = endY - touchStartY;
      const dt = now - touchStartTime;
      const holdBeforeMove =
        (touchFirstMoveAt > 0 ? touchFirstMoveAt : now) - touchStartTime;
      touchActive = false;
      lastTouchEndAt = now;
      const blocked =
        overlayBlockingRef.current ||
        selectionRef.current.suppressClickRef.current ||
        isTouchSelecting();
      if (
        readingModeRef.current === "paginated" &&
        !blocked &&
        holdBeforeMove <= PAGINATED_SWIPE_MAX_HOLD_MS &&
        Math.abs(dx) >= PAGINATED_SWIPE_MIN_PX &&
        Math.abs(dx) > Math.abs(dy) * 1.25 &&
        dt <= PAGINATED_SWIPE_MAX_MS &&
        now - lastSwipeTurnAt > 180
      ) {
        lastSwipeTurnAt = now;
        touchMoved = true;
        suppressClickUntilRef.current = now + 350;
        clearPendingToggle();
        turnPageRef.current(dx < 0 ? "next" : "prev");
      }
    };

    const handleTouchCancel = () => {
      touchActive = false;
      touchMoved = true;
    };

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        wheelZoomAccum += -event.deltaY;
        if (Math.abs(wheelZoomAccum) >= 24) {
          const dir = wheelZoomAccum > 0 ? 1 : -1;
          wheelZoomAccum = 0;
          setZoomToRef.current(zoomPercentRef.current + dir * ZOOM_STEP);
        }
        return;
      }
      hasUserInputRef.current = true;
      if (readingModeRef.current !== "paginated") return;
      if (overlayBlockingRef.current) return;
      if (Date.now() < wheelCooldownUntil) return;
      const fits =
        viewer.scrollWidth <= viewer.clientWidth + 2 &&
        viewer.scrollHeight <= viewer.clientHeight + 2;
      if (!fits) return;
      const multiplier =
        event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1;
      const dx = event.deltaX * multiplier;
      const dy = event.deltaY * multiplier;
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (!Number.isFinite(delta) || Math.abs(delta) < 4) return;
      event.preventDefault();
      const dir = delta > 0 ? 1 : -1;
      if (wheelDir !== dir) {
        wheelAccum = 0;
        wheelDir = dir;
      }
      wheelAccum += delta;
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(() => {
        wheelIdleTimer = null;
        wheelAccum = 0;
        wheelDir = 0;
      }, 180);
      if (Math.abs(wheelAccum) >= PAGINATED_WHEEL_THRESHOLD) {
        wheelAccum = 0;
        wheelDir = 0;
        if (wheelIdleTimer) {
          clearTimeout(wheelIdleTimer);
          wheelIdleTimer = null;
        }
        wheelCooldownUntil = Date.now() + PAGINATED_WHEEL_COOLDOWN_MS;
        clearPendingToggle();
        turnPageRef.current(dir > 0 ? "next" : "prev");
      }
    };

    const handlePinchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const dist = getPinchDist(event.touches);
      if (dist < 10) return;
      const anchor =
        documentHandleRef.current?.getCurrentAnchor() ??
        currentAnchorRef.current;
      pinch = {
        startDist: dist,
        startZoom: zoomPercentRef.current,
        anchor,
        lastZoom: zoomPercentRef.current,
      };
      clearPendingToggle();
    };

    const handlePinchMove = (event: TouchEvent) => {
      if (!pinch) return;
      if (event.touches.length !== 2) {
        pinch = null;
        return;
      }
      if (event.cancelable) event.preventDefault();
      const dist = getPinchDist(event.touches);
      const raw = pinch.startZoom * (dist / pinch.startDist);
      const next = Math.min(
        ZOOM_MAX,
        Math.max(ZOOM_MIN, Math.round(raw / 5) * 5),
      );
      if (next !== pinch.lastZoom) {
        pinch.lastZoom = next;
        setZoomToRef.current(next, pinch.anchor);
      }
    };

    const handlePinchEnd = (event: TouchEvent) => {
      if (!pinch) return;
      if (event.touches.length < 2) {
        pinch = null;
        void localforage.setItem("reader-pdf-zoom", zoomPercentRef.current);
      }
    };

    viewer.addEventListener("pointerdown", handleViewerPointerDown);
    viewer.addEventListener("click", handleClick);
    viewer.addEventListener("touchstart", handleTouchStart, { passive: true });
    viewer.addEventListener("touchmove", handleTouchMove, { passive: true });
    viewer.addEventListener("touchend", handleTouchEnd, { passive: true });
    viewer.addEventListener("touchcancel", handleTouchCancel, {
      passive: true,
    });
    viewer.addEventListener("touchstart", handlePinchStart, { passive: true });
    viewer.addEventListener("touchmove", handlePinchMove, {
      passive: false,
    });
    viewer.addEventListener("touchend", handlePinchEnd, { passive: true });
    viewer.addEventListener("touchcancel", handlePinchEnd, { passive: true });
    viewer.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      clearPendingToggle();
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      viewer.removeEventListener("pointerdown", handleViewerPointerDown);
      viewer.removeEventListener("click", handleClick);
      viewer.removeEventListener("touchstart", handleTouchStart);
      viewer.removeEventListener("touchmove", handleTouchMove);
      viewer.removeEventListener("touchend", handleTouchEnd);
      viewer.removeEventListener("touchcancel", handleTouchCancel);
      viewer.removeEventListener("touchstart", handlePinchStart);
      viewer.removeEventListener("touchmove", handlePinchMove);
      viewer.removeEventListener("touchend", handlePinchEnd);
      viewer.removeEventListener("touchcancel", handlePinchEnd);
      viewer.removeEventListener("wheel", handleWheel);
    };
  }, [
    viewMounted,
    session,
    viewerRef,
    readerViewportRef,
    documentHandleRef,
    selectionRef,
    ttsRef,
    readingModeRef,
    overlayBlockingRef,
    showFontMenuRef,
    zoomPercentRef,
    currentAnchorRef,
    pendingBarToggleTimerRef,
    suppressClickUntilRef,
    isClosingRef,
    hasUserInputRef,
    setShowFontMenu,
    setShowHeaderFooter,
    turnPageRef,
    setZoomToRef,
    isTouchSelecting,
  ]);
}
