import { useEffect, useRef } from "react";
import {
  getActiveViewerIframe,
  isEpubContainerVerticallyScrollable,
  isIframeDocVerticallyScrollable,
  type HeldImageState,
  type HighlightGestureState,
  type ScrollAnimTarget,
  type SurfaceClickParams,
} from "./readerDomUtils";

interface UseReaderNavigationParams {
  rendition: any;
  viewerRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { readonly current: any };
  scrollAnimTargetRef: { current: ScrollAnimTarget | null };
  suppressImageTapUntilRef: { readonly current: number };
  heldImageRef: { readonly current: HeldImageState | null };
  highlightGestureRef: { readonly current: HighlightGestureState };
  hasUserInputRef: { current: boolean };
  showKeybindsRef: { readonly current: boolean };
  onOpenKeybindsRef: { readonly current: () => void };
  onCloseKeybindsRef: { readonly current: () => void };
  noteModalRef: { readonly current: unknown };
  closeNoteModalRef: { readonly current: () => void };
  showSearchRef: { readonly current: boolean };
  closeSearchOverlayRef: { readonly current: () => void };
  showSidebarRef: { readonly current: boolean };
  closeSidebarOverlayRef: { readonly current: () => void };
  handleCloseRef: { readonly current: () => Promise<void> | void };
  toggleThemeRef: { readonly current: () => void };
  ttsBarOpenRef: { readonly current: boolean };
  ttsToggleRef: { readonly current: () => void };
  ttsStepRef: { readonly current: (dir: -1 | 1) => void };
  pauseReadAloudRef: { readonly current: (preserveBar?: boolean) => void };
  getActiveReaderDocRef: { readonly current: () => Document | null };
  handleSurfaceClickRef: {
    readonly current: (params: SurfaceClickParams) => void;
  };
}

export function useReaderNavigation({
  rendition,
  viewerRef,
  activeContentsRef,
  scrollAnimTargetRef,
  suppressImageTapUntilRef,
  heldImageRef,
  highlightGestureRef,
  hasUserInputRef,
  showKeybindsRef,
  onOpenKeybindsRef,
  onCloseKeybindsRef,
  noteModalRef,
  closeNoteModalRef,
  showSearchRef,
  closeSearchOverlayRef,
  showSidebarRef,
  closeSidebarOverlayRef,
  handleCloseRef,
  toggleThemeRef,
  ttsBarOpenRef,
  ttsToggleRef,
  ttsStepRef,
  pauseReadAloudRef,
  getActiveReaderDocRef,
  handleSurfaceClickRef,
}: UseReaderNavigationParams) {
  const lastTtsKeyStepAtRef = useRef<number>(0);

  const scrollReaderByPercent = (fraction: number, isRepeat = false) => {
    if (!rendition) return;
    hasUserInputRef.current = true;

    const now = Date.now();
    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const iframe = getActiveViewerIframe(
      viewerRef.current,
      activeContentsRef.current,
    );
    const doc = iframe?.contentDocument;
    const docWin = iframe?.contentWindow;
    const docEl = doc?.documentElement;

    if (isEpubContainerVerticallyScrollable(epubContainer)) {
      const pageHeight =
        epubContainer.clientHeight ||
        viewerRef.current?.clientHeight ||
        window.innerHeight;
      const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
      const activeAnim =
        scrollAnimTargetRef.current &&
        scrollAnimTargetRef.current.el === epubContainer &&
        now - scrollAnimTargetRef.current.setAt < 650
          ? scrollAnimTargetRef.current
          : null;
      const baseTop = activeAnim ? activeAnim.targetTop : epubContainer.scrollTop;

      if (fraction > 0 && baseTop >= maxTop - 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.prev();
        }
        return;
      }

      const delta = Math.round(pageHeight * fraction);
      const nextTop = Math.max(0, Math.min(maxTop, baseTop + delta));
      scrollAnimTargetRef.current = {
        el: epubContainer,
        targetTop: nextTop,
        setAt: now,
      };
      epubContainer.scrollTo({ top: nextTop, behavior: "smooth" });
      return;
    }

    if (
      docWin &&
      docEl &&
      isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
    ) {
      const pageHeight =
        docEl.clientHeight ||
        viewerRef.current?.clientHeight ||
        window.innerHeight;
      const maxTop = docEl.scrollHeight - docEl.clientHeight;
      const activeAnim =
        scrollAnimTargetRef.current &&
        scrollAnimTargetRef.current.el === docWin &&
        now - scrollAnimTargetRef.current.setAt < 650
          ? scrollAnimTargetRef.current
          : null;
      const baseTop = activeAnim
        ? activeAnim.targetTop
        : (docWin.scrollY ?? docEl.scrollTop ?? 0);

      if (fraction > 0 && baseTop >= maxTop - 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.prev();
        }
        return;
      }

      const delta = Math.round(pageHeight * fraction);
      const nextTop = Math.max(0, Math.min(maxTop, baseTop + delta));
      scrollAnimTargetRef.current = {
        el: docWin,
        targetTop: nextTop,
        setAt: now,
      };
      docWin.scrollTo({ top: nextTop, behavior: "smooth" });
      return;
    }

    if (!isRepeat) {
      scrollAnimTargetRef.current = null;
      if (fraction > 0) {
        rendition.next();
      } else {
        rendition.prev();
      }
    }
  };
  const scrollReaderByPercentRef = useRef(scrollReaderByPercent);
  scrollReaderByPercentRef.current = scrollReaderByPercent;

  // Navigation controls: keyboard, clicks, swipes
  useEffect(() => {
    if (!rendition) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (e.repeat) return;
        e.preventDefault();
        if (showKeybindsRef.current) {
          e.stopPropagation();
          onCloseKeybindsRef.current();
          return;
        }
        if (noteModalRef.current) {
          closeNoteModalRef.current();
          return;
        }
        if (showSearchRef.current) {
          closeSearchOverlayRef.current();
          return;
        }
        if (showSidebarRef.current) {
          closeSidebarOverlayRef.current();
          return;
        }
        void handleCloseRef.current();
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          (target.isContentEditable &&
            !target.closest?.("[data-reader-content]")))
      ) {
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/") {
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();
        onOpenKeybindsRef.current();
        return;
      }

      const isToggleThemeKey =
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === "T" ||
          (e.key.toLowerCase() === "t" &&
            (e.shiftKey || e.getModifierState?.("CapsLock"))));
      if (isToggleThemeKey) {
        if (e.repeat) return;
        e.preventDefault();
        toggleThemeRef.current();
        return;
      }

      const lowerKey = e.key.toLowerCase();
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (lowerKey === "a" || lowerKey === "s")
      ) {
        if (
          showSearchRef.current ||
          showSidebarRef.current ||
          noteModalRef.current ||
          showKeybindsRef.current
        ) {
          return;
        }
        e.preventDefault();
        scrollReaderByPercentRef.current(
          lowerKey === "a" ? -0.3 : 0.3,
          e.repeat,
        );
        return;
      }

      const isTtsKeyboardActive =
        ttsBarOpenRef.current &&
        !showSearchRef.current &&
        !showSidebarRef.current &&
        !noteModalRef.current &&
        !showKeybindsRef.current;

      if (e.code === "Space") {
        if (
          isTtsKeyboardActive &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          ttsToggleRef.current();
          return;
        }
        if (showKeybindsRef.current) {
          e.preventDefault();
          return;
        }
        if (ttsBarOpenRef.current && e.shiftKey) {
          pauseReadAloudRef.current(true);
        }
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        if (e.shiftKey) {
          rendition.prev();
        } else {
          rendition.next();
        }
      } else if (
        isTtsKeyboardActive &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight")
      ) {
        e.preventDefault();
        e.stopPropagation();
        const now = Date.now();
        if (e.repeat && now - lastTtsKeyStepAtRef.current < 180) {
          return;
        }
        lastTtsKeyStepAtRef.current = now;
        ttsStepRef.current(e.code === "ArrowLeft" ? -1 : 1);
      } else if (
        e.code === "ArrowUp" ||
        e.code === "ArrowDown" ||
        e.code === "ArrowLeft" ||
        e.code === "ArrowRight" ||
        e.code === "PageUp" ||
        e.code === "PageDown" ||
        e.code === "Home" ||
        e.code === "End"
      ) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
      }
    };

    const handleClick = (e: any) => {
      const clickDoc =
        (e.target as Node | null)?.ownerDocument ||
        e.view?.document ||
        getActiveReaderDocRef.current();
      const iframeEl = clickDoc?.defaultView?.frameElement;
      const iframeRect = iframeEl?.getBoundingClientRect();
      const viewerRect = viewerRef.current?.getBoundingClientRect();
      const viewportClientX = (iframeRect?.left ?? 0) + (e.clientX ?? 0);
      const viewerRelativeX = viewerRect
        ? viewportClientX - viewerRect.left
        : (e.clientX ?? 0);
      const g = highlightGestureRef.current;
      const isTouch = g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;

      handleSurfaceClickRef.current({
        clientX: e.clientX,
        clientY: e.clientY,
        viewerRelativeX,
        detail: typeof e.detail === "number" ? e.detail : 1,
        button: typeof e.button === "number" ? e.button : 0,
        target: e.target,
        clickDoc,
        isTouch,
      });
    };

    let touchStartX = 0;
    let touchEndX = 0;

    const handleTouchStart = (e: any) => {
      touchStartX = e.changedTouches[0].screenX;
    };

    const handleTouchEnd = (e: any) => {
      if (
        heldImageRef.current?.ready ||
        Date.now() < suppressImageTapUntilRef.current
      ) {
        return;
      }
      touchEndX = e.changedTouches[0].screenX;

      const swipeDistance = touchStartX - touchEndX;
      if (swipeDistance > 200) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        rendition.next();
      } else if (swipeDistance < -200) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        rendition.prev();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    rendition.on("keydown", handleKeyDown);
    rendition.on("click", handleClick);
    rendition.on("touchstart", handleTouchStart);
    rendition.on("touchend", handleTouchEnd);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      rendition.off("keydown", handleKeyDown);
      rendition.off("click", handleClick);
      rendition.off("touchstart", handleTouchStart);
      rendition.off("touchend", handleTouchEnd);
    };
  }, [rendition]);
}