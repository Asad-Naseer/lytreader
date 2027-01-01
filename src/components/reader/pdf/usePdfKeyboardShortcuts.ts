import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { dispatchBackHandler } from "../../../platform";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { ReadingMode, NoteModalState } from "../readerUtils";
import type { PdfDocumentHandle } from "./PdfDocumentView";

interface PdfKeyboardTts {
  readonly ttsBarOpenRef: { readonly current: boolean };
  handleToggleTtsPlayPause: () => void;
  handleStepTtsSentence: (delta: -1 | 1) => void;
  pauseReadAloud: (clearChapterSentences?: boolean) => void;
}

interface UsePdfKeyboardShortcutsParams {
  turnPage: (dir: "prev" | "next") => void;
  toggleLightDarkTheme: () => void;
  handleClose: () => Promise<void> | void;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
  showKeybinds: boolean;
  tts: PdfKeyboardTts;
  noteModalStateRef: { readonly current: NoteModalState | null };
  showSearchRef: { readonly current: boolean };
  showSidebarRef: { readonly current: boolean };
  readingModeRef: { readonly current: ReadingMode };
  numPagesRef: { readonly current: number };
  documentHandleRef: RefObject<PdfDocumentHandle | null>;
  hasUserInputRef: { current: boolean };
  viewerRef: RefObject<HTMLDivElement | null>;
  markReadingJumpRef?: RefObject<((anchor: PdfPointAnchor) => void) | null>;
  setNoteModal: (value: NoteModalState | null) => void;
  setShowSearch: (value: boolean) => void;
  setShowSidebar: (value: boolean) => void;
}

export function usePdfKeyboardShortcuts({
  turnPage,
  toggleLightDarkTheme,
  handleClose,
  onOpenKeybinds,
  onCloseKeybinds,
  showKeybinds,
  tts,
  noteModalStateRef,
  showSearchRef,
  showSidebarRef,
  readingModeRef,
  numPagesRef,
  documentHandleRef,
  hasUserInputRef,
  viewerRef,
  markReadingJumpRef,
  setNoteModal,
  setShowSearch,
  setShowSidebar,
}: UsePdfKeyboardShortcutsParams) {
  // Keyboard shortcuts
  const keyboardActionsRef = useRef({
    turnPage,
    toggleLightDarkTheme,
    handleClose,
    onOpenKeybinds,
    onCloseKeybinds,
    showKeybinds,
    tts,
  });
  useEffect(() => {
    keyboardActionsRef.current = {
      turnPage,
      toggleLightDarkTheme,
      handleClose,
      onOpenKeybinds,
      onCloseKeybinds,
      showKeybinds,
      tts,
    };
  });

  useEffect(() => {
    let lastPaginatedKeyTurnAt = 0;
    let lastTtsStepAt = 0;
    const handleKeyDown = (e: KeyboardEvent) => {
      const actions = keyboardActionsRef.current;
      const activeTts = actions.tts;
      if (e.key === "Escape") {
        if (e.repeat) return;
        if (dispatchBackHandler()) {
          e.stopPropagation();
          return;
        }
        if (actions.showKeybinds) {
          e.stopPropagation();
          actions.onCloseKeybinds?.();
          return;
        }
        if (noteModalStateRef.current) {
          setNoteModal(null);
          return;
        }
        if (showSearchRef.current) {
          setShowSearch(false);
          return;
        }
        if (showSidebarRef.current) {
          setShowSidebar(false);
          return;
        }
        void actions.handleClose();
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
        actions.onOpenKeybinds?.();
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
        actions.toggleLightDarkTheme();
        return;
      }

      const isAnyModalOpen =
        showSearchRef.current ||
        showSidebarRef.current ||
        Boolean(noteModalStateRef.current) ||
        Boolean(actions.showKeybinds);

      const lowerKey = e.key.toLowerCase();
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (lowerKey === "a" || lowerKey === "s")
      ) {
        if (isAnyModalOpen) return;
        e.preventDefault();
        if (readingModeRef.current === "paginated") {
          const now = Date.now();
          if (e.repeat && now - lastPaginatedKeyTurnAt < 220) return;
          lastPaginatedKeyTurnAt = now;
          actions.turnPage(lowerKey === "a" ? "prev" : "next");
        } else {
          documentHandleRef.current?.scrollByFraction(
            lowerKey === "a" ? -0.3 : 0.3,
            !e.repeat,
          );
          hasUserInputRef.current = true;
        }
        return;
      }

      const isTtsKeyboardActive =
        activeTts.ttsBarOpenRef.current && !isAnyModalOpen;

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
          activeTts.handleToggleTtsPlayPause();
          return;
        }
        if (actions.showKeybinds) {
          e.preventDefault();
          return;
        }
        if (isAnyModalOpen) return;
        e.preventDefault();
        if (e.repeat) return;
        if (activeTts.ttsBarOpenRef.current) {
          activeTts.pauseReadAloud(true);
        }
        hasUserInputRef.current = true;
        actions.turnPage(e.shiftKey ? "prev" : "next");
        return;
      }

      if (
        isTtsKeyboardActive &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight")
      ) {
        e.preventDefault();
        e.stopPropagation();
        const now = Date.now();
        if (e.repeat && now - lastTtsStepAt < 180) return;
        lastTtsStepAt = now;
        activeTts.handleStepTtsSentence(
          e.code === "ArrowLeft" ? -1 : 1,
        );
        return;
      }

      if (e.code === "ArrowDown" || e.code === "ArrowUp") {
        if (
          readingModeRef.current === "scrolled" &&
          !isAnyModalOpen &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          const viewer = viewerRef.current;
          if (viewer) {
            e.preventDefault();
            hasUserInputRef.current = true;
            viewer.scrollBy({
              top: (e.code === "ArrowDown" ? 1 : -1) * 72,
              behavior: "auto",
            });
          }
        } else if (!isAnyModalOpen) {
          hasUserInputRef.current = true;
        }
        return;
      }

      if (
        readingModeRef.current === "paginated" &&
        !isAnyModalOpen &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "ArrowLeft" ||
          e.code === "ArrowRight" ||
          e.code === "PageUp" ||
          e.code === "PageDown")
      ) {
        e.preventDefault();
        const now = Date.now();
        if (e.repeat && now - lastPaginatedKeyTurnAt < 220) return;
        lastPaginatedKeyTurnAt = now;
        actions.turnPage(
          e.code === "ArrowLeft" || e.code === "PageUp" ? "prev" : "next",
        );
        return;
      }

      if (
        readingModeRef.current === "scrolled" &&
        !isAnyModalOpen &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "PageUp" || e.code === "PageDown")
      ) {
        e.preventDefault();
        const now = Date.now();
        if (e.repeat && now - lastPaginatedKeyTurnAt < 220) return;
        lastPaginatedKeyTurnAt = now;
        actions.turnPage(e.code === "PageDown" ? "next" : "prev");
        return;
      }

      if (
        !isAnyModalOpen &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "Home" || e.code === "End")
      ) {
        e.preventDefault();
        hasUserInputRef.current = true;
        const target = {
          page: e.code === "Home" ? 1 : Math.max(1, numPagesRef.current),
          offset: 0,
        };
        markReadingJumpRef?.current?.(target);
        void documentHandleRef.current?.goToAnchor(target);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

}
