import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject, Dispatch, SetStateAction } from "react";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { ReadingMode } from "../readerUtils";
import type { ChapterOverscrollState } from "../ChapterOverscrollIndicator";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import type { PdfSelectionController } from "./usePdfSelection";

const ZOOM_MIN = 10;
const ZOOM_MAX = 300;
const ZOOM_STEP = 10;
const PAGINATED_WHEEL_THRESHOLD = 50;
const PAGINATED_WHEEL_COOLDOWN_MS = 320;
const PAGINATED_SWIPE_MIN_PX = 42;
const PAGINATED_SWIPE_MAX_MS = 600;
const PAGINATED_SWIPE_MAX_HOLD_MS = 220;
const PAGINATED_EDGE_OVERSCROLL_THRESHOLD = 115;
const PAGINATED_EDGE_DRAIN_MS = 1000;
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
  layoutVersion: string;
  zoomPercent: number;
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
    readonly current: (
      raw: number,
      anchorOverride?: PdfPointAnchor,
      options?: { skipAnchorRestore?: boolean },
    ) => void;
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
  layoutVersion,
  zoomPercent,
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
  const [pageOverscroll, setPageOverscroll] =
    useState<ChapterOverscrollState | null>(null);
  const pinchSettleRef = useRef<{
    pageNumber: number;
    fractionX: number;
    fractionY: number;
    clientX: number;
    clientY: number;
    targetZoom: number;
  } | null>(null);

  // Applied before paint after the committed zoom layout: clear the CSS pinch
  // preview and adjust scroll so the point under the fingers stays fixed.
  useLayoutEffect(() => {
    const settle = pinchSettleRef.current;
    if (!settle || zoomPercent !== settle.targetZoom) return;
    pinchSettleRef.current = null;
    const viewer = viewerRef.current;
    if (!viewer) return;
    const stage = viewer.querySelector<HTMLElement>(".neo-pdf-stage");
    if (stage) {
      stage.style.transform = "";
      stage.style.transformOrigin = "";
      stage.style.willChange = "";
      stage.style.transition = "";
    }
    documentHandleRef.current?.settleZoomFocus?.(settle);
  }, [documentHandleRef, zoomPercent, viewerRef]);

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
    let touchOverflowX = false;
    let touchEdgeDir: "prev" | "next" | null = null;
    // Raw overscroll progress: 1 is the turn threshold, up to 1.35 surplus so
    // a slight reverse movement does not immediately un-ready the ring.
    let touchEdgeProgress = 0;
    let touchEdgeReady = false;
    let touchEdgeTurnFired = false;
    let edgeDrainRaf: number | null = null;
    let edgeDrainLastTs = 0;
    let edgeIndicatorClearTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEmittedEdge: ChapterOverscrollState | null = null;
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
      stageEl: HTMLElement;
      stageRectLeft: number;
      stageRectTop: number;
      originLocalX: number;
      originLocalY: number;
      pageNumber: number;
      fractionX: number;
      fractionY: number;
      lastMidX: number;
      lastMidY: number;
      targetZoom: number;
      startScrollLeft: number;
      startScrollTop: number;
    } | null = null;

    const clearPendingToggle = () => {
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
    };

    const clearPageOverscroll = () => {
      if (edgeIndicatorClearTimer) {
        clearTimeout(edgeIndicatorClearTimer);
        edgeIndicatorClearTimer = null;
      }
      lastEmittedEdge = null;
      setPageOverscroll(null);
    };

    const emitPageOverscroll = (
      direction: "prev" | "next",
      progress: number,
    ) => {
      const clamped = Math.max(0, Math.min(1, progress));
      if (
        lastEmittedEdge &&
        lastEmittedEdge.direction === direction &&
        (Math.abs(lastEmittedEdge.progress - clamped) < 0.02 ||
          (lastEmittedEdge.progress >= 1 && clamped >= 1))
      ) {
        return;
      }
      lastEmittedEdge = { direction, progress: clamped };
      setPageOverscroll({ direction, progress: clamped });
    };

    const stopEdgeDrain = () => {
      if (edgeDrainRaf !== null) {
        cancelAnimationFrame(edgeDrainRaf);
        edgeDrainRaf = null;
      }
      edgeDrainLastTs = 0;
    };

    const startEdgeDrain = () => {
      if (
        !touchActive ||
        touchEdgeDir === null ||
        touchEdgeProgress <= 0 ||
        edgeDrainRaf !== null
      ) {
        return;
      }
      edgeDrainLastTs = 0;
      const step = (ts: number) => {
        edgeDrainRaf = null;
        if (!touchActive || touchEdgeDir === null || touchEdgeProgress <= 0) {
          edgeDrainLastTs = 0;
          return;
        }
        if (edgeDrainLastTs === 0) edgeDrainLastTs = ts;
        const dt = Math.min(64, Math.max(0, ts - edgeDrainLastTs));
        edgeDrainLastTs = ts;
        touchEdgeProgress = Math.max(
          0,
          touchEdgeProgress - dt / PAGINATED_EDGE_DRAIN_MS,
        );
        if (touchEdgeProgress <= 0.001) {
          touchEdgeProgress = 0;
          touchEdgeDir = null;
          touchEdgeReady = false;
          edgeDrainLastTs = 0;
          clearPageOverscroll();
          return;
        }
        touchEdgeReady = touchEdgeProgress >= 1;
        emitPageOverscroll(touchEdgeDir, touchEdgeProgress);
        edgeDrainRaf = requestAnimationFrame(step);
      };
      edgeDrainRaf = requestAnimationFrame(step);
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

    const resetEdgeOverscroll = () => {
      stopEdgeDrain();
      if (
        touchEdgeDir !== null ||
        touchEdgeProgress > 0 ||
        touchEdgeReady ||
        lastEmittedEdge !== null
      ) {
        touchEdgeDir = null;
        touchEdgeProgress = 0;
        touchEdgeReady = false;
        clearPageOverscroll();
      }
    };

    const handleTouchStart = (event: TouchEvent) => {
      clearPendingToggle();
      stopEdgeDrain();
      clearPageOverscroll();
      if (event.touches.length !== 1) {
        touchActive = false;
        touchEdgeDir = null;
        touchEdgeProgress = 0;
        touchEdgeReady = false;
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
      touchOverflowX =
        !viewer.classList.contains("neo-pdf-text-view--paginated") &&
        viewer.scrollWidth > viewer.clientWidth + 2;
      touchEdgeDir = null;
      touchEdgeProgress = 0;
      touchEdgeReady = false;
      touchEdgeTurnFired = false;
      hasUserInputRef.current = true;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!touchActive) return;
      const touch = event.touches[0];
      if (!touch) return;
      if (event.touches.length !== 1) {
        stopEdgeDrain();
        touchEdgeDir = null;
        touchEdgeProgress = 0;
        touchEdgeReady = false;
        clearPageOverscroll();
        return;
      }
      const stepX = touch.clientX - touchLastX;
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
      const totalDx = touch.clientX - touchStartX;
      const totalDy = touch.clientY - touchStartY;
      if (Math.hypot(totalDx, totalDy) > 6) {
        touchMoved = true;
      }

      if (
        readingModeRef.current !== "paginated" ||
        !touchOverflowX ||
        touchEdgeTurnFired ||
        overlayBlockingRef.current ||
        isTouchSelecting() ||
        selectionRef.current.suppressClickRef.current ||
        Math.abs(totalDx) <= Math.abs(totalDy) * 1.15
      ) {
        resetEdgeOverscroll();
        return;
      }
      if (stepX === 0) return;

      const maxScrollLeft = Math.max(
        0,
        viewer.scrollWidth - viewer.clientWidth,
      );
      const dir: "prev" | "next" | null =
        stepX < 0 && viewer.scrollLeft >= maxScrollLeft - 1.5
          ? "next"
          : stepX > 0 && viewer.scrollLeft <= 1.5
            ? "prev"
            : null;

      if (dir) {
        if (
          documentHandleRef.current &&
          !documentHandleRef.current.canTurnPage(dir)
        ) {
          resetEdgeOverscroll();
          return;
        }
        stopEdgeDrain();
        if (touchEdgeDir !== dir) {
          touchEdgeDir = dir;
          touchEdgeProgress = 0;
          touchEdgeReady = false;
        }
        touchEdgeProgress = Math.min(
          1.35,
          touchEdgeProgress +
            Math.abs(stepX) / PAGINATED_EDGE_OVERSCROLL_THRESHOLD,
        );
        const wasReady = touchEdgeReady;
        touchEdgeReady = touchEdgeProgress >= 1;
        if (!wasReady && touchEdgeReady) {
          try {
            navigator.vibrate?.(12);
          } catch {
            // Ignore unsupported vibration
          }
        }
        touchMoved = true;
        emitPageOverscroll(dir, touchEdgeProgress);
        return;
      }

      // Reversing direction (or scrolling back off the edge): keep the ring
      // visible and drain it gradually instead of clearing progress instantly.
      if (touchEdgeDir !== null && touchEdgeProgress > 0) {
        startEdgeDrain();
        return;
      }
      resetEdgeOverscroll();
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
      const edgeDir = touchEdgeDir;
      const edgeReady = touchEdgeReady;
      touchActive = false;
      stopEdgeDrain();
      touchEdgeDir = null;
      touchEdgeProgress = 0;
      touchEdgeReady = false;
      lastTouchEndAt = now;
      const blocked =
        overlayBlockingRef.current ||
        selectionRef.current.suppressClickRef.current ||
        isTouchSelecting();
      if (edgeDir) {
        if (!blocked && edgeReady && !touchEdgeTurnFired) {
          touchEdgeTurnFired = true;
          touchMoved = true;
          lastSwipeTurnAt = now;
          suppressClickUntilRef.current = now + 350;
          clearPendingToggle();
          if (edgeIndicatorClearTimer) {
            clearTimeout(edgeIndicatorClearTimer);
          }
          lastEmittedEdge = { direction: edgeDir, progress: 1 };
          setPageOverscroll({ direction: edgeDir, progress: 1 });
          edgeIndicatorClearTimer = setTimeout(() => {
            edgeIndicatorClearTimer = null;
            lastEmittedEdge = null;
            setPageOverscroll(null);
          }, 220);
          turnPageRef.current(edgeDir);
        } else {
          clearPageOverscroll();
        }
        return;
      }
      if (lastEmittedEdge) clearPageOverscroll();
      const isExtractedPaginated = viewer.classList.contains(
        "neo-pdf-text-view--paginated",
      );
      const fits =
        isExtractedPaginated ||
        (viewer.scrollWidth <= viewer.clientWidth + 2 &&
          viewer.scrollHeight <= viewer.clientHeight + 2);
      if (
        readingModeRef.current === "paginated" &&
        !blocked &&
        !touchEdgeTurnFired &&
        fits &&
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
      stopEdgeDrain();
      touchEdgeDir = null;
      touchEdgeProgress = 0;
      touchEdgeReady = false;
      clearPageOverscroll();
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
      const isExtractedPaginated = viewer.classList.contains(
        "neo-pdf-text-view--paginated",
      );
      const fits =
        isExtractedPaginated ||
        (viewer.scrollWidth <= viewer.clientWidth + 2 &&
          viewer.scrollHeight <= viewer.clientHeight + 2);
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

    const findPageAtPoint = (clientX: number, clientY: number) => {
      const pages = Array.from(
        viewer.querySelectorAll<HTMLElement>("[data-pdf-page-number]"),
      );
      let best: {
        pageNumber: number;
        fractionX: number;
        fractionY: number;
        distance: number;
      } | null = null;
      for (const el of pages) {
        const pageNumber = Number(el.dataset.pdfPageNumber);
        if (!Number.isFinite(pageNumber)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const dx =
          clientX < rect.left
            ? rect.left - clientX
            : clientX > rect.right
              ? clientX - rect.right
              : 0;
        const dy =
          clientY < rect.top
            ? rect.top - clientY
            : clientY > rect.bottom
              ? clientY - rect.bottom
              : 0;
        const distance = Math.hypot(dx, dy);
        if (!best || distance < best.distance) {
          best = {
            pageNumber,
            fractionX: Math.max(
              0,
              Math.min(1, (clientX - rect.left) / rect.width),
            ),
            fractionY: Math.max(
              0,
              Math.min(1, (clientY - rect.top) / rect.height),
            ),
            distance,
          };
        }
      }
      return best;
    };

    const clearPinchStageStyle = (stageEl: HTMLElement | null) => {
      if (!stageEl) return;
      stageEl.style.transform = "";
      stageEl.style.transformOrigin = "";
      stageEl.style.willChange = "";
      stageEl.style.transition = "";
    };

    const finishPinch = (cancelled: boolean) => {
      const active = pinch;
      if (!active) return;
      pinch = null;
      const now = Date.now();
      lastTouchEndAt = now;
      suppressClickUntilRef.current = now + 350;
      if (cancelled) {
        clearPinchStageStyle(active.stageEl);
        viewer.scrollLeft = active.startScrollLeft;
        viewer.scrollTop = active.startScrollTop;
        return;
      }
      const targetZoom = Math.min(
        ZOOM_MAX,
        Math.max(ZOOM_MIN, Math.round(active.targetZoom)),
      );
      if (targetZoom === zoomPercentRef.current) {
        clearPinchStageStyle(active.stageEl);
        return;
      }
      pinchSettleRef.current = {
        pageNumber: active.pageNumber,
        fractionX: active.fractionX,
        fractionY: active.fractionY,
        clientX: active.lastMidX,
        clientY: active.lastMidY,
        targetZoom,
      };
      setZoomToRef.current(targetZoom, undefined, {
        skipAnchorRestore: true,
      });
    };

    const handlePinchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const dist = getPinchDist(event.touches);
      if (dist < 10) return;
      clearPendingToggle();
      stopEdgeDrain();
      clearPageOverscroll();
      touchEdgeDir = null;
      touchEdgeProgress = 0;
      touchEdgeReady = false;
      hasUserInputRef.current = true;
      const touchA = event.touches[0];
      const touchB = event.touches[1];
      const midX = (touchA.clientX + touchB.clientX) / 2;
      const midY = (touchA.clientY + touchB.clientY) / 2;
      const stage = viewer.querySelector<HTMLElement>(".neo-pdf-stage");
      const page = findPageAtPoint(midX, midY);
      if (!stage || !page) return;
      if (pinch) clearPinchStageStyle(pinch.stageEl);
      const stageRect = stage.getBoundingClientRect();
      const startZoom = zoomPercentRef.current;
      pinch = {
        startDist: dist,
        startZoom,
        stageEl: stage,
        stageRectLeft: stageRect.left,
        stageRectTop: stageRect.top,
        originLocalX: midX - stageRect.left,
        originLocalY: midY - stageRect.top,
        pageNumber: page.pageNumber,
        fractionX: page.fractionX,
        fractionY: page.fractionY,
        lastMidX: midX,
        lastMidY: midY,
        targetZoom: startZoom,
        startScrollLeft: viewer.scrollLeft,
        startScrollTop: viewer.scrollTop,
      };
      stage.style.transformOrigin = "0 0";
      stage.style.willChange = "transform";
      stage.style.transition = "none";
    };

    const handlePinchMove = (event: TouchEvent) => {
      if (!pinch) return;
      if (event.touches.length !== 2) {
        finishPinch(false);
        return;
      }
      if (event.cancelable) event.preventDefault();
      const dist = getPinchDist(event.touches);
      if (dist <= 0) return;
      const touchA = event.touches[0];
      const touchB = event.touches[1];
      const midX = (touchA.clientX + touchB.clientX) / 2;
      const midY = (touchA.clientY + touchB.clientY) / 2;
      const rawZoom = pinch.startZoom * (dist / pinch.startDist);
      const targetZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, rawZoom));
      const scale = targetZoom / pinch.startZoom;
      const tx =
        midX - pinch.stageRectLeft - scale * pinch.originLocalX;
      const ty =
        midY - pinch.stageRectTop - scale * pinch.originLocalY;
      pinch.stageEl.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      pinch.lastMidX = midX;
      pinch.lastMidY = midY;
      pinch.targetZoom = targetZoom;
    };

    const handlePinchEnd = (event: TouchEvent) => {
      if (!pinch) return;
      if (event.touches.length < 2) {
        finishPinch(event.type === "touchcancel");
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
      if (edgeIndicatorClearTimer) {
        clearTimeout(edgeIndicatorClearTimer);
        edgeIndicatorClearTimer = null;
      }
      stopEdgeDrain();
      lastEmittedEdge = null;
      setPageOverscroll(null);
      if (pinch) {
        clearPinchStageStyle(pinch.stageEl);
        pinch = null;
      }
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
    layoutVersion,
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

  return { pageOverscroll };
}
