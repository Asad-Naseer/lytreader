import { useEffect } from "react";
import localforage from "localforage";
import { HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY } from "../../utils/highlightColors";
import { registerBackHandler } from "../../platform";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  NoteModalState,
} from "./readerUtils";

type MutableRef<T> = { current: T };

interface UseReaderChromeEffectsParams {
  showSearch: boolean;
  closeSearchOverlayRef: MutableRef<() => void>;
  showSidebar: boolean;
  closeSidebarOverlayRef: MutableRef<() => void>;
  noteModal: NoteModalState | null;
  closeNoteModalRef: MutableRef<() => void>;
  contextCardAnchor: ContextCardAnchor | null;
  selectionText: string;
  deleteMenu: DeleteMenuState | null;
  showFontMenu: boolean;
  closeContextUIRef: MutableRef<() => void>;
  setShowFontMenu: (update: boolean | ((prev: boolean) => boolean)) => void;
  highlightColorHintSeenRef: MutableRef<boolean>;
  colorNoticeTimerRef: MutableRef<ReturnType<typeof setTimeout> | null>;
  ttsBarOpen?: boolean;
  closeReadAloudRef?: MutableRef<() => void>;
  onRegisterClose?: (closeFn: (() => Promise<void> | void) | null) => void;
  handleCloseRef: MutableRef<() => Promise<void> | void>;
  clearAnchorTimers: () => void;
  pendingBarToggleTimerRef: MutableRef<ReturnType<typeof setTimeout> | null>;
  openedImageBlobUrlsRef: MutableRef<string[]>;
}

export function useReaderChromeEffects({
  showSearch,
  closeSearchOverlayRef,
  showSidebar,
  closeSidebarOverlayRef,
  noteModal,
  closeNoteModalRef,
  contextCardAnchor,
  selectionText,
  deleteMenu,
  showFontMenu,
  closeContextUIRef,
  setShowFontMenu,
  highlightColorHintSeenRef,
  colorNoticeTimerRef,
  ttsBarOpen = false,
  closeReadAloudRef,
  onRegisterClose,
  handleCloseRef,
  clearAnchorTimers,
  pendingBarToggleTimerRef,
  openedImageBlobUrlsRef,
}: UseReaderChromeEffectsParams) {
  // Android Back/Escape closes Reader overlays/menus before leaving the reader.
  useEffect(() => {
    if (!showSearch) return;
    return registerBackHandler(() => {
      closeSearchOverlayRef.current();
      return true;
    });
  }, [showSearch]);

  useEffect(() => {
    if (!showSidebar) return;
    return registerBackHandler(() => {
      closeSidebarOverlayRef.current();
      return true;
    });
  }, [showSidebar]);

  useEffect(() => {
    if (!noteModal) return;
    return registerBackHandler(() => {
      closeNoteModalRef.current();
      return true;
    });
  }, [noteModal]);

  const hasContextBackTarget =
    Boolean(contextCardAnchor && (selectionText || deleteMenu)) ||
    showFontMenu;
  useEffect(() => {
    if (!hasContextBackTarget) return;
    return registerBackHandler(() => {
      closeContextUIRef.current();
      setShowFontMenu(false);
      return true;
    });
  }, [hasContextBackTarget]);

  // Escape/Back closes an open Read Aloud player before the book itself.
  useEffect(() => {
    if (!ttsBarOpen || !closeReadAloudRef) return;
    return registerBackHandler(() => {
      closeReadAloudRef.current();
      return true;
    });
  }, [ttsBarOpen, closeReadAloudRef]);

  useEffect(() => {
    let cancelled = false;
    void localforage
      .getItem<boolean>(HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY)
      .then((seen) => {
        if (!cancelled) {
          highlightColorHintSeenRef.current = seen === true;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (colorNoticeTimerRef.current) {
        clearTimeout(colorNoticeTimerRef.current);
        colorNoticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!onRegisterClose) return;
    onRegisterClose(() => handleCloseRef.current());
    return () => {
      onRegisterClose(null);
    };
  }, [onRegisterClose]);

  // Prevent browser pull-to-refresh on the outer page without blocking iframe scroll chaining
  useEffect(() => {
    const prevDocOverscroll = document.documentElement.style.overscrollBehaviorY;
    const prevBodyOverscroll = document.body.style.overscrollBehaviorY;
    document.documentElement.style.overscrollBehaviorY = "contain";
    document.body.style.overscrollBehaviorY = "contain";
    return () => {
      document.documentElement.style.overscrollBehaviorY = prevDocOverscroll;
      document.body.style.overscrollBehaviorY = prevBodyOverscroll;
    };
  }, []);

  useEffect(() => {
    return () => {
      clearAnchorTimers();
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
      openedImageBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      openedImageBlobUrlsRef.current = [];
    };
  }, []);
}
