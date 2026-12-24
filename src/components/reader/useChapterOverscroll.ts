import { useRef, useState } from "react";
import {
  getActiveScrollInfo,
  type HeldImageState,
  type ScrollAnimTarget,
} from "./readerDomUtils";
import type { DeleteMenuState, ReadingMode } from "./readerUtils";
import type { ChapterOverscrollState } from "./ChapterOverscrollIndicator";

const WHEEL_OVERSCROLL_THRESHOLD = 360;
const TOUCH_OVERSCROLL_THRESHOLD = 115;
const WHEEL_BOUNDARY_SETTLE_MS = 160;
const OVERSCROLL_PROGRESS_STEP = 0.02;

interface UseChapterOverscrollParams {
  book: any;
  readingModeRef: { readonly current: ReadingMode };
  viewerRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { readonly current: any };
  activeRenditionRef: { readonly current: any };
  heldImageRef: { readonly current: HeldImageState | null };
  showSearchRef: { readonly current: boolean };
  showSidebarRef: { readonly current: boolean };
  noteModalRef: { readonly current: unknown };
  showKeybindsRef: { readonly current: boolean };
  pendingHighlight: { readonly current: unknown };
  deleteMenuRef: { readonly current: DeleteMenuState | null };
  scrollAnimTargetRef: { current: ScrollAnimTarget | null };
  ttsBarOpenRef: { readonly current: boolean };
  pauseReadAloudRef: { readonly current: (preserveBar?: boolean) => void };
  hasUserInputRef: { current: boolean };
  clearPendingBarToggleTimer: () => void;
}

export function useChapterOverscroll({
  book,
  readingModeRef,
  viewerRef,
  activeContentsRef,
  activeRenditionRef,
  heldImageRef,
  showSearchRef,
  showSidebarRef,
  noteModalRef,
  showKeybindsRef,
  pendingHighlight,
  deleteMenuRef,
  scrollAnimTargetRef,
  ttsBarOpenRef,
  pauseReadAloudRef,
  hasUserInputRef,
  clearPendingBarToggleTimer,
}: UseChapterOverscrollParams) {
  const [chapterOverscroll, setChapterOverscroll] =
    useState<ChapterOverscrollState | null>(null);
  const lastEmittedRef = useRef<ChapterOverscrollState | null>(null);

  const chapterOverscrollRef = useRef<{
    direction: "prev" | "next" | null;
    amount: number;
    cooldownUntil: number;
    wheelIdleTimer: ReturnType<typeof setTimeout> | null;
    clearAnimTimer: ReturnType<typeof setTimeout> | null;
    wasAtTop: boolean;
    wasAtBottom: boolean;
    reachedTopAt: number;
    reachedBottomAt: number;
    touchActive: boolean;
    touchLastY: number;
    touchPrevAtTop: boolean;
    touchPrevAtBottom: boolean;
    touchReadyToTrigger: boolean;
  }>({
    direction: null,
    amount: 0,
    cooldownUntil: 0,
    wheelIdleTimer: null,
    clearAnimTimer: null,
    wasAtTop: false,
    wasAtBottom: false,
    reachedTopAt: 0,
    reachedBottomAt: 0,
    touchActive: false,
    touchLastY: 0,
    touchPrevAtTop: false,
    touchPrevAtBottom: false,
    touchReadyToTrigger: false,
  });

  const emitChapterOverscroll = (
    direction: "prev" | "next",
    progress: number,
  ) => {
    const prev = lastEmittedRef.current;
    if (prev && prev.direction === direction) {
      if (prev.progress >= 1 && progress >= 1) return;
      if (
        progress > 0 &&
        progress < 1 &&
        Math.abs(progress - prev.progress) < OVERSCROLL_PROGRESS_STEP
      ) {
        return;
      }
    }
    lastEmittedRef.current = { direction, progress };
    setChapterOverscroll({ direction, progress });
  };

  const resetChapterOverscroll = () => {
    const s = chapterOverscrollRef.current;
    if (s.wheelIdleTimer) {
      clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = null;
    }
    if (s.clearAnimTimer) {
      clearTimeout(s.clearAnimTimer);
      s.clearAnimTimer = null;
    }
    s.direction = null;
    s.amount = 0;
    s.touchReadyToTrigger = false;
    lastEmittedRef.current = null;
    setChapterOverscroll(null);
  };
  const resetChapterOverscrollRef = useRef(resetChapterOverscroll);
  resetChapterOverscrollRef.current = resetChapterOverscroll;

  const getChapterNavAvailability = () => {
    const activeRendition = activeRenditionRef.current;
    if (!activeRendition || !book?.spine) {
      return { hasPrev: false, hasNext: false };
    }
    try {
      const loc = activeRendition.currentLocation?.() as any;
      const cfi = loc?.start?.cfi;
      const href = loc?.start?.href;
      const section =
        (cfi ? book.spine.get(cfi) : null) ||
        (href ? book.spine.get(href) : null) ||
        (typeof loc?.start?.index === "number"
          ? book.spine.get(loc.start.index)
          : null);
      if (!section) return { hasPrev: false, hasNext: false };
      const hasPrev =
        typeof section.prev === "function"
          ? Boolean(section.prev())
          : (section.index ?? 0) > 0;
      const hasNext =
        typeof section.next === "function"
          ? Boolean(section.next())
          : (section.index ?? 0) < (book.spine.spineItems?.length ?? 1) - 1;
      return { hasPrev, hasNext };
    } catch {
      return { hasPrev: false, hasNext: false };
    }
  };

  const triggerChapterFromOverscroll = (dir: "prev" | "next") => {
    const s = chapterOverscrollRef.current;
    if (s.wheelIdleTimer) {
      clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = null;
    }
    if (s.clearAnimTimer) {
      clearTimeout(s.clearAnimTimer);
      s.clearAnimTimer = null;
    }
    s.cooldownUntil = Date.now() + 900;
    s.direction = null;
    s.amount = 0;
    s.touchReadyToTrigger = false;
    s.wasAtTop = false;
    s.wasAtBottom = false;

    lastEmittedRef.current = { direction: dir, progress: 1 };
    setChapterOverscroll({ direction: dir, progress: 1 });
    s.clearAnimTimer = setTimeout(() => {
      s.clearAnimTimer = null;
      lastEmittedRef.current = null;
      setChapterOverscroll(null);
    }, 220);

    clearPendingBarToggleTimer();
    scrollAnimTargetRef.current = null;
    if (ttsBarOpenRef.current) {
      pauseReadAloudRef.current(true);
    }
    hasUserInputRef.current = true;
    const activeRendition = activeRenditionRef.current;
    if (dir === "next") {
      activeRendition?.next?.();
    } else {
      activeRendition?.prev?.();
    }
  };

  const handleBoundaryWheel = (e: WheelEvent) => {
    if (readingModeRef.current !== "scrolled") {
      return;
    }
    if (
      showSearchRef.current ||
      showSidebarRef.current ||
      noteModalRef.current ||
      showKeybindsRef.current ||
      pendingHighlight.current ||
      deleteMenuRef.current
    ) {
      return;
    }

    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 32;
    else if (e.deltaMode === 2) dy *= 400;

    if (
      !Number.isFinite(dy) ||
      Math.abs(dy) < 0.5 ||
      Math.abs(e.deltaX) > Math.abs(dy) * 1.5
    ) {
      return;
    }

    const s = chapterOverscrollRef.current;
    const now = Date.now();
    if (now < s.cooldownUntil) {
      return;
    }

    const scrollInfo = getActiveScrollInfo(
      viewerRef.current,
      activeContentsRef.current,
    );
    if (scrollInfo.isAtTop) {
      if (!s.wasAtTop) {
        s.wasAtTop = true;
        s.reachedTopAt = now;
      }
    } else {
      s.wasAtTop = false;
    }

    if (scrollInfo.isAtBottom) {
      if (!s.wasAtBottom) {
        s.wasAtBottom = true;
        s.reachedBottomAt = now;
      }
    } else {
      s.wasAtBottom = false;
    }

    if (dy > 0) {
      if (s.direction === "prev") {
        s.amount = Math.max(0, s.amount - dy);
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          emitChapterOverscroll(
            "prev",
            Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD),
          );
        }
        return;
      }

      if (!scrollInfo.isAtBottom) {
        if (s.direction === "next") resetChapterOverscroll();
        return;
      }
      if (
        scrollInfo.maxTop > 2 &&
        now - s.reachedBottomAt < WHEEL_BOUNDARY_SETTLE_MS
      ) {
        return;
      }
      if (!getChapterNavAvailability().hasNext) {
        return;
      }

      s.direction = "next";
      s.amount += Math.min(dy, 140);
      const progress = Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD);

      if (s.wheelIdleTimer) clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = setTimeout(() => {
        s.wheelIdleTimer = null;
        resetChapterOverscroll();
      }, 420);

      if (progress >= 1) {
        triggerChapterFromOverscroll("next");
      } else {
        emitChapterOverscroll("next", progress);
      }
      return;
    }

    // dy < 0 (scrolling up)
    const pullUp = -dy;
    if (s.direction === "next") {
      s.amount = Math.max(0, s.amount - pullUp);
      if (s.amount <= 0) {
        resetChapterOverscroll();
      } else {
        emitChapterOverscroll(
          "next",
          Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD),
        );
      }
      return;
    }

    if (!scrollInfo.isAtTop) {
      if (s.direction === "prev") resetChapterOverscroll();
      return;
    }
    if (
      scrollInfo.maxTop > 2 &&
      now - s.reachedTopAt < WHEEL_BOUNDARY_SETTLE_MS
    ) {
      return;
    }
    if (!getChapterNavAvailability().hasPrev) {
      return;
    }

    s.direction = "prev";
    s.amount += Math.min(pullUp, 140);
    const progress = Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD);

    if (s.wheelIdleTimer) clearTimeout(s.wheelIdleTimer);
    s.wheelIdleTimer = setTimeout(() => {
      s.wheelIdleTimer = null;
      resetChapterOverscroll();
    }, 420);

    if (progress >= 1) {
      triggerChapterFromOverscroll("prev");
    } else {
      emitChapterOverscroll("prev", progress);
    }
  };
  const handleBoundaryWheelRef = useRef(handleBoundaryWheel);
  handleBoundaryWheelRef.current = handleBoundaryWheel;

  const handleBoundaryTouchStart = (e: TouchEvent) => {
    const s = chapterOverscrollRef.current;
    if (
      readingModeRef.current !== "scrolled" ||
      heldImageRef.current?.ready ||
      e.touches.length !== 1 ||
      showSearchRef.current ||
      showSidebarRef.current ||
      noteModalRef.current ||
      showKeybindsRef.current ||
      pendingHighlight.current ||
      deleteMenuRef.current ||
      Date.now() < s.cooldownUntil
    ) {
      s.touchActive = false;
      return;
    }

    const scrollInfo = getActiveScrollInfo(
      viewerRef.current,
      activeContentsRef.current,
    );
    s.touchActive = true;
    s.touchReadyToTrigger = false;
    s.touchLastY = e.touches[0].screenY;
    s.touchPrevAtTop = scrollInfo.isAtTop;
    s.touchPrevAtBottom = scrollInfo.isAtBottom;
  };
  const handleBoundaryTouchStartRef = useRef(handleBoundaryTouchStart);
  handleBoundaryTouchStartRef.current = handleBoundaryTouchStart;

  const handleBoundaryTouchMove = (e: TouchEvent, doc?: Document | null) => {
    if (readingModeRef.current !== "scrolled") return;
    const s = chapterOverscrollRef.current;
    if (heldImageRef.current?.ready) {
      s.touchActive = false;
      resetChapterOverscroll();
      return;
    }
    if (!s.touchActive || e.touches.length !== 1) return;
    if (Date.now() < s.cooldownUntil) return;

    if (doc && !doc.defaultView?.getSelection()?.isCollapsed) {
      s.touchActive = false;
      resetChapterOverscroll();
      return;
    }

    const currY = e.touches[0].screenY;
    const dy = s.touchLastY - currY; // > 0 means scrolling down
    s.touchLastY = currY;
    if (Math.abs(dy) < 0.5) return;

    const scrollInfo = getActiveScrollInfo(
      viewerRef.current,
      activeContentsRef.current,
    );

    if (dy > 0) {
      if (s.direction === "prev") {
        s.amount = Math.max(0, s.amount - dy);
        const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
        s.touchReadyToTrigger = progress >= 1;
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          emitChapterOverscroll("prev", progress);
        }
      } else if (scrollInfo.isAtBottom && s.touchPrevAtBottom) {
        if (getChapterNavAvailability().hasNext) {
          s.direction = "next";
          s.amount = Math.min(TOUCH_OVERSCROLL_THRESHOLD * 1.35, s.amount + dy);
          const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
          const wasReady = s.touchReadyToTrigger;
          s.touchReadyToTrigger = progress >= 1;
          if (!wasReady && s.touchReadyToTrigger) {
            try {
              navigator.vibrate?.(12);
            } catch {
              // Ignore if vibrate not supported
            }
          }
          emitChapterOverscroll("next", progress);
        }
      } else if (s.direction === "next" && !scrollInfo.isAtBottom) {
        resetChapterOverscroll();
      }
    } else {
      const pullDown = -dy;
      if (s.direction === "next") {
        s.amount = Math.max(0, s.amount - pullDown);
        const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
        s.touchReadyToTrigger = progress >= 1;
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          emitChapterOverscroll("next", progress);
        }
      } else if (scrollInfo.isAtTop && s.touchPrevAtTop) {
        if (getChapterNavAvailability().hasPrev) {
          s.direction = "prev";
          s.amount = Math.min(
            TOUCH_OVERSCROLL_THRESHOLD * 1.35,
            s.amount + pullDown,
          );
          const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
          const wasReady = s.touchReadyToTrigger;
          s.touchReadyToTrigger = progress >= 1;
          if (!wasReady && s.touchReadyToTrigger) {
            try {
              navigator.vibrate?.(12);
            } catch {
              // Ignore if vibrate not supported
            }
          }
          emitChapterOverscroll("prev", progress);
        }
      } else if (s.direction === "prev" && !scrollInfo.isAtTop) {
        resetChapterOverscroll();
      }
    }

    s.touchPrevAtTop = scrollInfo.isAtTop;
    s.touchPrevAtBottom = scrollInfo.isAtBottom;
  };
  const handleBoundaryTouchMoveRef = useRef(handleBoundaryTouchMove);
  handleBoundaryTouchMoveRef.current = handleBoundaryTouchMove;

  const handleBoundaryTouchEnd = (cancelled = false) => {
    if (readingModeRef.current !== "scrolled") return;
    const s = chapterOverscrollRef.current;
    s.touchActive = false;
    if (!cancelled && s.touchReadyToTrigger && s.direction) {
      triggerChapterFromOverscroll(s.direction);
    } else {
      resetChapterOverscroll();
    }
  };
  const handleBoundaryTouchEndRef = useRef(handleBoundaryTouchEnd);
  handleBoundaryTouchEndRef.current = handleBoundaryTouchEnd;

  return {
    chapterOverscroll,
    chapterOverscrollRef,
    resetChapterOverscroll,
    resetChapterOverscrollRef,
    handleBoundaryWheelRef,
    handleBoundaryTouchStartRef,
    handleBoundaryTouchMoveRef,
    handleBoundaryTouchEndRef,
  };
}