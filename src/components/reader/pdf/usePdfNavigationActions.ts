import { useCallback, useEffect, useState } from "react";
import type { PdfLinkArea } from "../../../pdf/pdfSession";
import {
  formatPdfPointAnchor,
  parsePdfPointAnchor,
  parsePdfRangeAnchor,
  type PdfPointAnchor,
  type PdfRangeAnchor,
} from "../../../pdf/pdfText";
import { parsePdfTocPage } from "../../../pdf/pdfOutline";
import type { ShelfTheme } from "../../../theme";
import type { HighlightItem, NoteModalState } from "../readerUtils";
import type { PdfSelectionController } from "./usePdfSelection";
import { copyTextToClipboard } from "../readerRangeUtils";
import { openExternalUrl } from "../../../platform";

interface NavigationTts {
  readonly ttsBarOpenRef: { readonly current: boolean };
  pauseReadAloud: (clearChapterSentences?: boolean) => void;
  handleOpenReadAloud: () => void;
}

interface UsePdfNavigationActionsParams {
  selectionRef: { readonly current: PdfSelectionController };
  ttsRef: { readonly current: NavigationTts };
  themeRef: { readonly current: ShelfTheme };
  currentAnchorRef: { readonly current: PdfPointAnchor };
  hasUserInputRef: { current: boolean };
  openNoteModalRef: { current: (cfi: string) => void };
  goToAnchor: (
    anchor: PdfPointAnchor,
    opts?: { readingJump?: boolean },
  ) => Promise<void>;
  closeContextUI: () => void;
  clearPendingBarToggleTimer: () => void;
  openOverlay: (setOpen: (open: boolean) => void) => void;
  setShowSearch: (open: boolean) => void;
  setSearchQuery: (query: string) => void;
  setShowSidebar: (open: boolean) => void;
  setShowHeaderFooter: (open: boolean) => void;
  setShowFontMenu: (open: boolean) => void;
  getHighlight: (cfi: string) => HighlightItem | null;
  saveHighlightNote: (cfi: string, rawNote: string) => Promise<void>;
  setNoteModal: (state: NoteModalState | null) => void;
}

const parseSavedPdfProgress = (raw: string | null): PdfPointAnchor | null => {
  if (!raw) return null;
  const point = parsePdfPointAnchor(raw);
  if (point) return point;
  const range = parsePdfRangeAnchor(raw);
  return range ? range.start : null;
};

export function usePdfNavigationActions({
  selectionRef,
  ttsRef,
  themeRef,
  currentAnchorRef,
  hasUserInputRef,
  openNoteModalRef,
  goToAnchor,
  closeContextUI,
  clearPendingBarToggleTimer,
  openOverlay,
  setShowSearch,
  setSearchQuery,
  setShowSidebar,
  setShowHeaderFooter,
  setShowFontMenu,
  getHighlight,
  saveHighlightNote,
  setNoteModal,
}: UsePdfNavigationActionsParams) {
  const [returnOriginCfi, setReturnOriginCfi] = useState<string | null>(null);
  const [photoViewerUrl, setPhotoViewerUrl] = useState<string | null>(null);

  const pauseTtsForNavigation = useCallback(() => {
    if (ttsRef.current.ttsBarOpenRef.current) {
      ttsRef.current.pauseReadAloud(true);
    }
  }, [ttsRef]);

  const handleCopySelection = useCallback(async (): Promise<boolean> => {
    const text = selectionRef.current.selectionText;
    if (!text) return false;
    return copyTextToClipboard(text);
  }, [selectionRef]);

  const handleSearchSelection = useCallback(() => {
    const selected = selectionRef.current.selectionText
      .replace(/\s+/g, " ")
      .trim();
    openOverlay(setShowSearch);
    if (selected) {
      setSearchQuery(selected);
      closeContextUI();
    }
  }, [
    closeContextUI,
    openOverlay,
    selectionRef,
    setSearchQuery,
    setShowSearch,
  ]);

  const handleSelectSearchResult = useCallback(
    async (cfi: string) => {
      const anchor = parsePdfPointAnchor(cfi);
      if (!anchor) return;
      pauseTtsForNavigation();
      const origin = currentAnchorRef.current;
      setReturnOriginCfi((prev) => prev ?? formatPdfPointAnchor(origin));
      setShowSearch(false);
      closeContextUI();
      hasUserInputRef.current = true;
      await goToAnchor(anchor, { readingJump: true });
    },
    [
      closeContextUI,
      currentAnchorRef,
      goToAnchor,
      hasUserInputRef,
      pauseTtsForNavigation,
      setShowSearch,
    ],
  );

  const handleSelectTocItem = useCallback(
    async (href: string) => {
      const page = parsePdfTocPage(href);
      if (!page) return;
      pauseTtsForNavigation();
      const origin = currentAnchorRef.current;
      setReturnOriginCfi((prev) => prev ?? formatPdfPointAnchor(origin));
      setShowSidebar(false);
      setShowHeaderFooter(false);
      closeContextUI();
      hasUserInputRef.current = true;
      await goToAnchor({ page, offset: 0 }, { readingJump: true });
    },
    [
      closeContextUI,
      currentAnchorRef,
      goToAnchor,
      hasUserInputRef,
      pauseTtsForNavigation,
      setShowHeaderFooter,
      setShowSidebar,
    ],
  );

  const handleSelectHighlight = useCallback(
    async (cfi: string) => {
      const range: PdfRangeAnchor | null = parsePdfRangeAnchor(cfi);
      if (!range) return;
      pauseTtsForNavigation();
      const origin = currentAnchorRef.current;
      setReturnOriginCfi((prev) => prev ?? formatPdfPointAnchor(origin));
      setShowSidebar(false);
      setShowHeaderFooter(false);
      closeContextUI();
      hasUserInputRef.current = true;
      await goToAnchor(range.start, { readingJump: true });
    },
    [
      closeContextUI,
      currentAnchorRef,
      goToAnchor,
      hasUserInputRef,
      pauseTtsForNavigation,
      setShowHeaderFooter,
      setShowSidebar,
    ],
  );

  const handleReturnToOriginalPosition = useCallback(async () => {
    if (!returnOriginCfi) return;
    const target = parseSavedPdfProgress(returnOriginCfi);
    setReturnOriginCfi(null);
    if (!target) return;
    pauseTtsForNavigation();
    closeContextUI();
    setShowFontMenu(false);
    hasUserInputRef.current = true;
    await goToAnchor(target, { readingJump: true });
  }, [
    closeContextUI,
    goToAnchor,
    hasUserInputRef,
    pauseTtsForNavigation,
    returnOriginCfi,
    setShowFontMenu,
  ]);

  const handleDismissReturnPosition = useCallback(() => {
    setReturnOriginCfi(null);
  }, []);

  const handleOpenNoteModal = useCallback(
    (cfi: string) => {
      const existing = getHighlight(cfi);
      closeContextUI();
      clearPendingBarToggleTimer();
      setShowFontMenu(false);
      setNoteModal({
        cfi,
        highlightText: existing?.text ?? "",
        initialNote: existing?.note ?? "",
      });
    },
    [
      clearPendingBarToggleTimer,
      closeContextUI,
      getHighlight,
      setNoteModal,
      setShowFontMenu,
    ],
  );
  useEffect(() => {
    openNoteModalRef.current = handleOpenNoteModal;
  }, [handleOpenNoteModal, openNoteModalRef]);

  const handleCloseNoteModal = useCallback(() => {
    setNoteModal(null);
  }, [setNoteModal]);

  const handleSaveHighlightNote = useCallback(
    async (cfi: string, rawNote: string) => {
      await saveHighlightNote(cfi, rawNote);
      setNoteModal(null);
    },
    [saveHighlightNote, setNoteModal],
  );

  const handleLinkClick = useCallback(
    (link: PdfLinkArea) => {
      if (link.url) {
        void openExternalUrl(link.url, themeRef.current);
        return;
      }
      if (link.pageNumber) {
        pauseTtsForNavigation();
        const origin = currentAnchorRef.current;
        setReturnOriginCfi((prev) => prev ?? formatPdfPointAnchor(origin));
        closeContextUI();
        hasUserInputRef.current = true;
        void goToAnchor({ page: link.pageNumber, offset: 0 }, { readingJump: true });
      }
    },
    [
      closeContextUI,
      currentAnchorRef,
      goToAnchor,
      hasUserInputRef,
      pauseTtsForNavigation,
      themeRef,
    ],
  );

  const handleOpenPhoto = useCallback((url: string) => {
    setPhotoViewerUrl(url);
  }, []);

  const handleClosePhotoViewer = useCallback(() => {
    setPhotoViewerUrl(null);
  }, []);

  const handleOpenReadAloud = useCallback(() => {
    setShowFontMenu(false);
    setShowHeaderFooter(false);
    ttsRef.current.handleOpenReadAloud();
  }, [setShowFontMenu, setShowHeaderFooter, ttsRef]);

  return {
    returnOriginCfi,
    photoViewerUrl,
    handleCopySelection,
    handleSearchSelection,
    handleSelectSearchResult,
    handleSelectTocItem,
    handleSelectHighlight,
    handleReturnToOriginalPosition,
    handleDismissReturnPosition,
    handleOpenNoteModal,
    handleCloseNoteModal,
    handleSaveHighlightNote,
    handleLinkClick,
    handleOpenPhoto,
    handleClosePhotoViewer,
    handleOpenReadAloud,
  };
}
