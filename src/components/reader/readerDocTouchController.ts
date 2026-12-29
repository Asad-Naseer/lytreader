import {
  applyVerticalScrollDelta,
  clearHeldImageState,
  getImageTarget,
  getScrollOffsets,
  getWordRangeAtPoint,
  lockScrollForHeldImage,
  stopImageScrollMomentum,
} from "./readerDomUtils";
import {
  IMAGE_HOLD_MS,
  PAGINATED_SWIPE_MAX_HOLD_MS,
  PAGINATED_SWIPE_MAX_MS,
  PAGINATED_SWIPE_MIN_PX,
  TOUCH_EDITABLE_DELAY_MS,
  TOUCH_LONG_PRESS_SELECT_MS,
  enforcePin,
  findTouchById,
  isOverlayOrCardBlockingTurn,
  kickPinGuard,
  type PaginatedDragState,
  type ReaderGesturesContext,
} from "./readerGestureShared";

export function createDocTouchController(
  ctx: ReaderGesturesContext,
  doc: Document,
  contents: any,
  pState: PaginatedDragState,
) {
    let touchEditableTimer: ReturnType<typeof setTimeout> | null = null;
    let touchLongPressTimer: ReturnType<typeof setTimeout> | null = null;
    const clearTouchEditableTimer = () => {
      if (touchEditableTimer !== null) {
        clearTimeout(touchEditableTimer);
        touchEditableTimer = null;
      }
    };
    const clearTouchLongPressTimer = () => {
      if (touchLongPressTimer !== null) {
        clearTimeout(touchLongPressTimer);
        touchLongPressTimer = null;
      }
    };
    const hasActiveDocSelection = (): boolean => {
      const sel = doc.defaultView?.getSelection();
      return Boolean(sel && !sel.isCollapsed && sel.toString().trim());
    };
    const setBodyEditable = (editable: boolean) => {
      if (!doc.body) return;
      const next = editable ? "true" : "false";
      if (doc.body.getAttribute("contenteditable") !== next) {
        doc.body.setAttribute("contenteditable", next);
      }
    };

    const preventDefault = (e: Event) => {
      e.preventDefault();
    };
    doc.addEventListener("beforeinput", preventDefault);
    doc.addEventListener("paste", preventDefault);
    doc.addEventListener("cut", preventDefault);
    doc.addEventListener("drop", preventDefault);
    doc.addEventListener("dragstart", preventDefault);
    doc.addEventListener("contextmenu", preventDefault);

    let docSwipe: {
      active: boolean;
      touchId: number | null;
      startX: number;
      startY: number;
      startTime: number;
      firstMoveAt: number;
      hadSelectionAtStart: boolean;
      selectionSeenDuringTouch: boolean;
    } = {
      active: false,
      touchId: null,
      startX: 0,
      startY: 0,
      startTime: 0,
      firstMoveAt: 0,
      hadSelectionAtStart: false,
      selectionSeenDuringTouch: false,
    };

    const recordTapCoords = (e: MouseEvent | TouchEvent) => {
      const touch =
        "touches" in e && e.touches?.length
          ? e.touches[0]
          : "changedTouches" in e && e.changedTouches?.length
            ? e.changedTouches[0]
            : null;
      const cx = touch ? touch.clientX : (e as MouseEvent).clientX;
      const cy = touch ? touch.clientY : (e as MouseEvent).clientY;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
      const iframeRect = doc.defaultView?.frameElement?.getBoundingClientRect();
      ctx.lastTapViewportRef.current = {
        x: (iframeRect?.left ?? 0) + cx,
        y: (iframeRect?.top ?? 0) + cy,
      };
    };

    const handleTouchStart = (e: TouchEvent) => {
      clearTouchEditableTimer();
      clearTouchLongPressTimer();
      if (ctx.isTouchSelectionDragActive()) {
        ctx.cancelTouchSelectionDrag();
        setBodyEditable(false);
      }
      stopImageScrollMomentum(ctx.imageJsScrollRef.current);
      ctx.scrollAnimTargetRef.current = null;
      ctx.clearPendingBarToggleTimer();
      kickPinGuard(ctx, doc, 600);

      if (ctx.heldImageRef.current?.ready && e.touches.length > 1) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      clearHeldImageState(ctx.heldImageRef);
      ctx.imageJsScrollRef.current.active = false;
      ctx.imageJsScrollRef.current.touchId = null;
      ctx.imageJsScrollRef.current.boundaryStarted = false;
      ctx.imageJsScrollRef.current.samples = [];

      recordTapCoords(e);
      ctx.lastTapDocRef.current = doc;
      ctx.activeContentsRef.current = contents;
      ctx.isMouseDownRef.current = false;
      ctx.isTouchSelectingRef.current = true;
      ctx.clearSelectionCommitTimer();
      const g = ctx.highlightGestureRef.current;
      if (e.touches.length > 1) {
        g.movedOrScrolled = true;
        docSwipe.active = false;
        if (!hasActiveDocSelection()) {
          setBodyEditable(false);
        }
        ctx.handleBoundaryTouchStartRef.current(e);
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      const scroll = getScrollOffsets(ctx.viewerEl, doc);
      g.activeTouch = true;
      g.startX = t.screenX;
      g.startY = t.screenY;
      g.startScrollTop = scroll.top;
      g.startScrollLeft = scroll.left;
      g.movedOrScrolled = false;
      g.touchStartAt = Date.now();
      g.lastTouchHoldMs = 0;

      if (ctx.readingModeRef.current === "paginated") {
        const currentSel = doc.defaultView?.getSelection();
        docSwipe = {
          active: true,
          touchId: t.identifier,
          startX: t.screenX,
          startY: t.screenY,
          startTime: Date.now(),
          firstMoveAt: 0,
          hadSelectionAtStart: Boolean(
            currentSel && !currentSel.isCollapsed && currentSel.toString().trim(),
          ),
          selectionSeenDuringTouch: false,
        };
      } else {
        docSwipe.active = false;
      }

      ctx.handleBoundaryTouchStartRef.current(e);

      const imgTarget = getImageTarget(e.target);
      const isOverlayOpen = Boolean(
        ctx.showSearchRef.current ||
          ctx.showSidebarRef.current ||
          ctx.noteModalRef.current ||
          ctx.showKeybindsRef.current,
      );
      const rawTarget = e.target as Node | null;
      const targetEl =
        rawTarget?.nodeType === 1
          ? (rawTarget as Element)
          : rawTarget?.parentElement;
      const isLinkTarget = Boolean(targetEl?.closest?.("a[href]"));

      if (imgTarget && !isOverlayOpen) {
        clearTouchEditableTimer();
        setBodyEditable(false);
        const touchId = t.identifier;
        let bodyEl: HTMLElement | null = null;
        let prevBodyContentEditable: string | null = null;
        if (doc.body && doc.body.hasAttribute("contenteditable")) {
          bodyEl = doc.body;
          prevBodyContentEditable = doc.body.getAttribute("contenteditable");
          doc.body.setAttribute("contenteditable", "false");
        }

        const prevTransition = imgTarget.style.transition;
        const prevTransform = imgTarget.style.transform;
        const prevOpacity = imgTarget.style.opacity;
        const timer = setTimeout(() => {
          const held = ctx.heldImageRef.current;
          if (
            !held ||
            held.el !== imgTarget ||
            !ctx.highlightGestureRef.current.activeTouch ||
            ctx.highlightGestureRef.current.movedOrScrolled ||
            ctx.imageJsScrollRef.current.active
          ) {
            return;
          }
          held.ready = true;
          docSwipe.active = false;
          held.scrollLock = lockScrollForHeldImage(
            ctx.viewerEl,
            ctx.activeContentsRef.current,
            doc,
            imgTarget,
          );
          imgTarget.style.transition =
            "transform 140ms ease, opacity 140ms ease";
          imgTarget.style.transform = "scale(0.97)";
          imgTarget.style.opacity = "0.8";
          try {
            navigator.vibrate?.(12);
          } catch {
            // Ignore if vibrate not supported
          }
          doc.defaultView?.getSelection()?.removeAllRanges();
        }, IMAGE_HOLD_MS);

        ctx.heldImageRef.current = {
          el: imgTarget,
          touchId,
          prevTransition,
          prevTransform,
          prevOpacity,
          bodyEl,
          prevBodyContentEditable,
          ready: false,
          timer,
          scrollLock: null,
        };
      } else if (!imgTarget && !isLinkTarget && !isOverlayOpen) {
        const startClientX = t.clientX;
        const startClientY = t.clientY;
        touchEditableTimer = setTimeout(() => {
          touchEditableTimer = null;
          if (
            ctx.isDestroyed() ||
            !ctx.highlightGestureRef.current.activeTouch ||
            ctx.highlightGestureRef.current.movedOrScrolled ||
            ctx.heldImageRef.current ||
            ctx.imageJsScrollRef.current.active
          ) {
            return;
          }
          setBodyEditable(true);
        }, TOUCH_EDITABLE_DELAY_MS);
        touchLongPressTimer = setTimeout(() => {
          touchLongPressTimer = null;
          const gest = ctx.highlightGestureRef.current;
          if (
            ctx.isDestroyed() ||
            !gest.activeTouch ||
            gest.movedOrScrolled ||
            ctx.heldImageRef.current ||
            ctx.imageJsScrollRef.current.active ||
            ctx.isTouchSelectionDragActive()
          ) {
            return;
          }
          const wordRange = getWordRangeAtPoint(
            doc,
            startClientX,
            startClientY,
          );
          if (!wordRange) return;
          if (ctx.startTouchSelectionDragFromRange(doc, contents, wordRange)) {
            clearTouchEditableTimer();
            setBodyEditable(false);
            doc.defaultView?.getSelection()?.removeAllRanges();
          }
        }, TOUCH_LONG_PRESS_SELECT_MS);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      enforcePin(ctx, doc);
      const held = ctx.heldImageRef.current;
      if (held?.ready) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      if (ctx.isTouchSelectionDragActive()) {
        const t = e.touches[0] ?? e.changedTouches?.[0];
        if (t) {
          const iframeRect =
            doc.defaultView?.frameElement?.getBoundingClientRect();
          ctx.moveTouchSelectionDrag(
            (iframeRect?.left ?? 0) + t.clientX,
            (iframeRect?.top ?? 0) + t.clientY,
          );
        }
        if (e.cancelable) {
          e.preventDefault();
        }
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        const dragG = ctx.highlightGestureRef.current;
        dragG.movedOrScrolled = true;
        if (ctx.hasCompletedInitialDisplayRef.current) {
          ctx.hasUserInputRef.current = true;
        }
        return;
      }

      if (ctx.readingModeRef.current === "paginated") {
        if (e.touches.length > 1) {
          docSwipe.active = false;
        } else {
          const currentSel = doc.defaultView?.getSelection();
          if (
            (currentSel && !currentSel.isCollapsed && currentSel.toString().trim()) ||
            ctx.lastSelectionChangeAtRef.current >= docSwipe.startTime
          ) {
            docSwipe.selectionSeenDuringTouch = true;
            docSwipe.active = false;
          } else if (docSwipe.active) {
            const swTouch =
              (docSwipe.touchId !== null
                ? findTouchById(e.touches, docSwipe.touchId)
                : null) || e.touches[0];
            if (
              swTouch &&
              Math.hypot(
                swTouch.screenX - docSwipe.startX,
                swTouch.screenY - docSwipe.startY,
              ) > 10
            ) {
              const now = Date.now();
              if (docSwipe.firstMoveAt === 0) {
                docSwipe.firstMoveAt = now;
              }
              if (docSwipe.firstMoveAt - docSwipe.startTime > PAGINATED_SWIPE_MAX_HOLD_MS) {
                docSwipe.active = false;
              }
            }
          }
        }
      }

      const jsScroll = ctx.imageJsScrollRef.current;
      if (jsScroll.active && jsScroll.touchId !== null) {
        const touch = findTouchById(e.touches, jsScroll.touchId);
        if (!touch) return;
        if (e.cancelable) {
          e.preventDefault();
        }
        const currY = touch.screenY;
        const dy = jsScroll.lastScreenY - currY;
        jsScroll.lastScreenY = currY;
        const now = Date.now();
        jsScroll.samples.push({ y: currY, t: now });
        if (jsScroll.samples.length > 8) {
          jsScroll.samples.shift();
        }

        if (Math.abs(dy) >= 0.5) {
          const res = applyVerticalScrollDelta(
            ctx.viewerEl,
            ctx.activeContentsRef.current,
            doc,
            dy,
          );
          if (
            Math.abs(res.remaining) > 0.5 &&
            (res.isAtTop || res.isAtBottom)
          ) {
            if (!jsScroll.boundaryStarted) {
              jsScroll.boundaryStarted = true;
              ctx.chapterOverscrollRef.current.touchActive = true;
              ctx.chapterOverscrollRef.current.touchReadyToTrigger = false;
              ctx.chapterOverscrollRef.current.touchLastY = currY + dy;
              ctx.chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
              ctx.chapterOverscrollRef.current.touchPrevAtBottom =
                res.isAtBottom;
            }
            ctx.handleBoundaryTouchMoveRef.current(e, doc);
          } else if (jsScroll.boundaryStarted) {
            jsScroll.boundaryStarted = false;
            ctx.chapterOverscrollRef.current.touchActive = false;
            ctx.resetChapterOverscrollRef.current();
          }
        }
        return;
      }

      const g = ctx.highlightGestureRef.current;
      if (g.activeTouch) {
        if (e.touches.length > 1) {
          g.movedOrScrolled = true;
          clearTouchEditableTimer();
          clearTouchLongPressTimer();
          if (!hasActiveDocSelection()) {
            setBodyEditable(false);
          }
          clearHeldImageState(ctx.heldImageRef);
        } else {
          const t =
            (held
              ? findTouchById(e.touches, held.touchId)
              : null) ||
            e.touches[0] ||
            e.changedTouches?.[0];
          const moveSlop = held ? 16 : 10;
          const dist =
            t && Number.isFinite(t.screenX) && Number.isFinite(t.screenY)
              ? Math.hypot(t.screenX - g.startX, t.screenY - g.startY)
              : 0;
          if (dist > moveSlop) {
            g.movedOrScrolled = true;
            clearTouchEditableTimer();
            clearTouchLongPressTimer();
            if (!hasActiveDocSelection()) {
              setBodyEditable(false);
            }
            if (ctx.hasCompletedInitialDisplayRef.current) {
              ctx.hasUserInputRef.current = true;
            }
            if (held && t) {
              const absDx = Math.abs(t.screenX - g.startX);
              const absDy = Math.abs(t.screenY - g.startY);
              clearHeldImageState(ctx.heldImageRef);
              if (
                ctx.readingModeRef.current === "scrolled" &&
                absDy >= absDx * 0.75
              ) {
                jsScroll.active = true;
                jsScroll.touchId = t.identifier;
                jsScroll.lastScreenY = t.screenY;
                jsScroll.samples = [{ y: t.screenY, t: Date.now() }];
                jsScroll.boundaryStarted = false;
                const initialDy = g.startY - t.screenY;
                if (e.cancelable) {
                  e.preventDefault();
                }
                const res = applyVerticalScrollDelta(
                  ctx.viewerEl,
                  ctx.activeContentsRef.current,
                  doc,
                  initialDy,
                );
                if (
                  Math.abs(res.remaining) > 0.5 &&
                  (res.isAtTop || res.isAtBottom)
                ) {
                  jsScroll.boundaryStarted = true;
                  ctx.chapterOverscrollRef.current.touchActive = true;
                  ctx.chapterOverscrollRef.current.touchReadyToTrigger = false;
                  ctx.chapterOverscrollRef.current.touchLastY = t.screenY;
                  ctx.chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
                  ctx.chapterOverscrollRef.current.touchPrevAtBottom =
                    res.isAtBottom;
                }
                return;
              }
            } else {
              clearHeldImageState(ctx.heldImageRef);
            }
          } else if (!held) {
            const scroll = getScrollOffsets(ctx.viewerEl, doc);
            if (
              Math.abs(scroll.top - g.startScrollTop) > 2 ||
              Math.abs(scroll.left - g.startScrollLeft) > 2
            ) {
              g.movedOrScrolled = true;
              clearTouchEditableTimer();
              clearTouchLongPressTimer();
              if (!hasActiveDocSelection()) {
                setBodyEditable(false);
              }
              if (ctx.hasCompletedInitialDisplayRef.current) {
                ctx.hasUserInputRef.current = true;
              }
            }
          }
        }
      }
      ctx.handleBoundaryTouchMoveRef.current(e, doc);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      enforcePin(ctx, doc);
      const g = ctx.highlightGestureRef.current;
      const heldAtEnd = ctx.heldImageRef.current;
      const isHeldImageReady = Boolean(heldAtEnd?.ready);
      const heldTouchEnded =
        !heldAtEnd ||
        e.touches.length === 0 ||
        findTouchById(e.changedTouches, heldAtEnd.touchId) !== null;

      if (isHeldImageReady && !heldTouchEnded) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }

      if (ctx.isTouchSelectionDragActive()) {
        if (e.touches.length > 0) return;
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        const now = Date.now();
        g.activeTouch = false;
        g.lastTouchEndAt = now;
        g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
        g.touchStartAt = 0;
        g.movedOrScrolled = true;
        docSwipe.active = false;
        docSwipe.selectionSeenDuringTouch = true;
        setBodyEditable(false);
        const finalized = ctx.endTouchSelectionDrag();
        kickPinGuard(ctx, doc, 500);
        if (e.cancelable) {
          e.preventDefault();
        }
        if (finalized) {
          ctx.suppressImageTapUntilRef.current = now + 450;
        }
        ctx.handleBoundaryTouchEndRef.current(false);
        return;
      }

      const jsScroll = ctx.imageJsScrollRef.current;
      if (jsScroll.active) {
        const jsScrollEnded =
          e.touches.length === 0 ||
          findTouchById(e.changedTouches, jsScroll.touchId) !== null;
        if (jsScrollEnded) {
          const now = Date.now();
          const recent = jsScroll.samples.filter((s) => now - s.t <= 110);
          if (recent.length >= 2 && !jsScroll.boundaryStarted) {
            const first = recent[0];
            const last = recent[recent.length - 1];
            const dt = last.t - first.t;
            if (dt >= 12) {
              let velocity = ((first.y - last.y) / dt) * 16;
              if (Math.abs(velocity) > 1.5) {
                velocity = Math.max(-45, Math.min(45, velocity));
                const step = () => {
                  if (
                    ctx.isDestroyed() ||
                    ctx.isClosingRef.current ||
                    Math.abs(velocity) < 0.4
                  ) {
                    jsScroll.momentumRafId = null;
                    return;
                  }
                  const res = applyVerticalScrollDelta(
                    ctx.viewerEl,
                    ctx.activeContentsRef.current,
                    doc,
                    velocity,
                  );
                  if (Math.abs(res.scrolled) < 0.3) {
                    jsScroll.momentumRafId = null;
                    return;
                  }
                  velocity *= 0.94;
                  jsScroll.momentumRafId = requestAnimationFrame(step);
                };
                jsScroll.momentumRafId = requestAnimationFrame(step);
              }
            }
          }
          const hadBoundary = jsScroll.boundaryStarted;
          jsScroll.active = false;
          jsScroll.touchId = null;
          jsScroll.samples = [];
          jsScroll.boundaryStarted = false;
          g.activeTouch = false;
          g.lastTouchEndAt = now;
          g.touchStartAt = 0;
          clearTouchEditableTimer();
          clearTouchLongPressTimer();
          if (!hasActiveDocSelection()) {
            setBodyEditable(false);
          }
          ctx.suppressImageTapUntilRef.current = now + 400;
          if (e.cancelable) {
            e.preventDefault();
          }
          ctx.handleBoundaryTouchEndRef.current(!hadBoundary);
        }
        return;
      }

      if (!isHeldImageReady) {
        const t =
          (heldAtEnd
            ? findTouchById(e.changedTouches, heldAtEnd.touchId)
            : null) || e.changedTouches?.[0];
        const moveSlop = heldAtEnd ? 16 : 10;
        if (
          g.activeTouch &&
          t &&
          Number.isFinite(t.screenX) &&
          Number.isFinite(t.screenY) &&
          Math.hypot(t.screenX - g.startX, t.screenY - g.startY) > moveSlop
        ) {
          g.movedOrScrolled = true;
        }
        if (!heldAtEnd) {
          const scroll = getScrollOffsets(ctx.viewerEl, doc);
          if (
            g.activeTouch &&
            (Math.abs(scroll.top - g.startScrollTop) > 2 ||
              Math.abs(scroll.left - g.startScrollLeft) > 2)
          ) {
            g.movedOrScrolled = true;
          }
        }
      }

      if (e.touches.length === 0 || (isHeldImageReady && heldTouchEnded)) {
        clearTouchEditableTimer();
        clearTouchLongPressTimer();
        g.activeTouch = false;
        const now = Date.now();
        g.lastTouchEndAt = now;
        g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
        g.touchStartAt = 0;
        kickPinGuard(ctx, doc, 500);

        const held = ctx.heldImageRef.current;
        const shouldOpenHeldImage = Boolean(
          held &&
            (held.ready ||
              (!g.movedOrScrolled && g.lastTouchHoldMs >= IMAGE_HOLD_MS)),
        );
        const targetImgEl = held?.el ?? null;
        clearHeldImageState(ctx.heldImageRef);

        if (shouldOpenHeldImage && targetImgEl) {
          setBodyEditable(false);
          docSwipe.active = false;
          if (e.cancelable) {
            e.preventDefault();
          }
          ctx.suppressImageTapUntilRef.current = now + 600;
          ctx.clearPendingBarToggleTimer();
          ctx.clearSelectionCommitTimer();
          doc.defaultView?.getSelection()?.removeAllRanges();
          ctx.openImageElementRef.current(targetImgEl);
        } else {
          const sel = doc.defaultView?.getSelection();
          const hasSelectionNow = Boolean(
            sel && !sel.isCollapsed && sel.toString().trim(),
          );
          const isQuickTap =
            !g.movedOrScrolled && g.lastTouchHoldMs < TOUCH_EDITABLE_DELAY_MS;
          if (!hasSelectionNow || isQuickTap) {
            setBodyEditable(false);
          }

          const swipeTouch =
            (docSwipe.touchId !== null
              ? findTouchById(e.changedTouches, docSwipe.touchId)
              : null) || e.changedTouches?.[0];

          const holdBeforeMove =
            (docSwipe.firstMoveAt > 0 ? docSwipe.firstMoveAt : now) -
            docSwipe.startTime;

          if (
            ctx.readingModeRef.current === "paginated" &&
            docSwipe.active &&
            !docSwipe.hadSelectionAtStart &&
            !docSwipe.selectionSeenDuringTouch &&
            ctx.lastSelectionChangeAtRef.current < docSwipe.startTime &&
            !hasSelectionNow &&
            !isOverlayOrCardBlockingTurn(ctx) &&
            swipeTouch
          ) {
            const dx = swipeTouch.screenX - docSwipe.startX;
            const dy = swipeTouch.screenY - docSwipe.startY;
            const dt = now - docSwipe.startTime;
            if (
              holdBeforeMove <= PAGINATED_SWIPE_MAX_HOLD_MS &&
              Math.abs(dx) >= PAGINATED_SWIPE_MIN_PX &&
              Math.abs(dx) > Math.abs(dy) * 1.25 &&
              dt <= PAGINATED_SWIPE_MAX_MS &&
              now - pState.lastSwipeTurnAt > 180
            ) {
              pState.lastSwipeTurnAt = now;
              g.movedOrScrolled = true;
              ctx.suppressImageTapUntilRef.current = now + 350;
              ctx.clearPendingBarToggleTimer();
              ctx.clearSelectionCommitTimer();
              ctx.onPaginatedTurnRef.current(dx < 0 ? "next" : "prev");
            }
          }
          docSwipe.active = false;

          if (hasSelectionNow) {
            ctx.scheduleSelectionCommit(doc, contents);
          }
        }
        ctx.handleBoundaryTouchEndRef.current(isHeldImageReady);
      }
    };

    const handleTouchCancel = (e: TouchEvent) => {
      const held = ctx.heldImageRef.current;
      if (held?.ready) {
        const canceledHeldTouch =
          findTouchById(e.changedTouches, held.touchId) !== null;
        if (!canceledHeldTouch && e.touches.length > 0) {
          return;
        }
      }
      clearTouchEditableTimer();
      clearTouchLongPressTimer();
      if (ctx.isTouchSelectionDragActive()) {
        ctx.cancelTouchSelectionDrag();
      }
      docSwipe.active = false;
      kickPinGuard(ctx, doc, 1500);
      const jsScroll = ctx.imageJsScrollRef.current;
      jsScroll.active = false;
      jsScroll.touchId = null;
      jsScroll.samples = [];
      jsScroll.boundaryStarted = false;
      const g = ctx.highlightGestureRef.current;
      g.activeTouch = false;
      g.movedOrScrolled = true;
      g.lastTouchEndAt = Date.now();
      g.touchStartAt = 0;
      g.lastTouchHoldMs = 9999;
      ctx.isMouseDownRef.current = false;
      ctx.clearSelectionCommitTimer();
      clearHeldImageState(ctx.heldImageRef);
      if (!hasActiveDocSelection()) {
        setBodyEditable(false);
      }
      ctx.handleBoundaryTouchEndRef.current(true);
    };


  return {
    docSwipe,
    clearTouchEditableTimer,
    clearTouchLongPressTimer,
    hasTouchEditableTimer: () => touchEditableTimer !== null,
    hasActiveDocSelection,
    setBodyEditable,
    recordTapCoords,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    dispose: () => {
      clearTouchEditableTimer();
      clearTouchLongPressTimer();
      if (ctx.isTouchSelectionDragActive()) {
        ctx.cancelTouchSelectionDrag();
      }
    },
  };
}
