import { useCallback, useEffect, useRef, useState } from "react";
import localforage from "localforage";
import type { ReaderSyncUpdate } from "../../../App";
import { isShelfTheme, type ShelfTheme } from "../../../theme";
import {
  formatPdfPointAnchor,
  parsePdfPointAnchor,
  parsePdfRangeAnchor,
  type PdfPointAnchor,
} from "../../../pdf/pdfText";

interface UsePdfReaderSyncParams {
  bookId: string;
  syncUpdate?: ReaderSyncUpdate | null;
  ready: boolean;
  isClosingRef: { readonly current: boolean };
  hasUserInputRef: { readonly current: boolean };
  isApplyingSyncProgressRef: { current: boolean };
  ttsBarOpenRef: { readonly current: boolean };
  pauseReadAloudRef: { readonly current: (preserveBar?: boolean) => void };
  setTheme: (theme: ShelfTheme) => void;
  reloadHighlights: () => Promise<void>;
  clearSelectionAndMenusForSync: () => void;
  goToAnchor: (anchor: PdfPointAnchor) => Promise<void>;
  getCurrentAnchor: () => PdfPointAnchor;
  initReadingAnchor: (anchor: PdfPointAnchor) => void;
}

const parseSyncAnchor = (raw: string): PdfPointAnchor | null => {
  const point = parsePdfPointAnchor(raw);
  if (point) return point;
  const range = parsePdfRangeAnchor(raw);
  return range ? range.start : null;
};

export function usePdfReaderSync({
  bookId,
  syncUpdate,
  ready,
  isClosingRef,
  hasUserInputRef,
  isApplyingSyncProgressRef,
  ttsBarOpenRef,
  pauseReadAloudRef,
  setTheme,
  reloadHighlights,
  clearSelectionAndMenusForSync,
  goToAnchor,
  getCurrentAnchor,
  initReadingAnchor,
}: UsePdfReaderSyncParams) {
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const syncNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingSyncUpdateRef = useRef<ReaderSyncUpdate | null>(null);
  const lastProcessedSyncIdRef = useRef(0);
  const syncAppliedThemeRef = useRef(false);
  const isClosingRefCurrent = isClosingRef;
  const hasUserInputRefCurrent = hasUserInputRef;

  const showReaderSyncNotice = useCallback((message: string) => {
    if (!message) return;
    if (syncNoticeTimerRef.current) {
      clearTimeout(syncNoticeTimerRef.current);
    }
    setSyncNotice(message);
    syncNoticeTimerRef.current = setTimeout(() => {
      syncNoticeTimerRef.current = null;
      setSyncNotice(null);
    }, 5000);
  }, []);

  const dismissSyncNotice = useCallback(() => {
    if (syncNoticeTimerRef.current) {
      clearTimeout(syncNoticeTimerRef.current);
      syncNoticeTimerRef.current = null;
    }
    setSyncNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      if (syncNoticeTimerRef.current) {
        clearTimeout(syncNoticeTimerRef.current);
        syncNoticeTimerRef.current = null;
      }
    };
  }, []);

  const formatUpdatedItemsMessage = useCallback((items: string[]): string => {
    if (items.length === 0) return "";
    let joined = "";
    if (items.length === 1) joined = items[0];
    else if (items.length === 2) joined = `${items[0]} and ${items[1]}`;
    else {
      joined = `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
    }
    return `${joined.charAt(0).toUpperCase() + joined.slice(1)} updated from Dropbox sync`;
  }, []);

  const mergePendingSyncUpdate = useCallback(
    (
      existing: ReaderSyncUpdate | null,
      incoming: ReaderSyncUpdate,
    ): ReaderSyncUpdate => {
      if (!existing || existing.bookId !== incoming.bookId) return incoming;
      return {
        ...existing,
        ...incoming,
        ...(existing.highlightsUpdated || incoming.highlightsUpdated
          ? { highlightsUpdated: true }
          : {}),
        ...(incoming.highlightColorOrder
          ? { highlightColorOrder: incoming.highlightColorOrder }
          : {}),
      };
    },
    [],
  );

  const applySyncUpdate = useCallback(
    async (update: ReaderSyncUpdate) => {
      if (update.bookId !== bookId) return;
      const updatedItems: string[] = [];
      if (isShelfTheme(update.theme)) {
        syncAppliedThemeRef.current = true;
        setTheme(update.theme);
        updatedItems.push("theme");
      }
      if (update.highlightColorOrder) {
        updatedItems.push("highlight colors");
      }
      if (update.highlightsUpdated) {
        await reloadHighlights();
        if (isClosingRefCurrent.current) return;
        updatedItems.push("highlights");
      }
      if (update.progressCfi) {
        const anchor = parseSyncAnchor(update.progressCfi);
        if (anchor) {
          if (ttsBarOpenRef.current) {
            pauseReadAloudRef.current(true);
          }
          clearSelectionAndMenusForSync();
          isApplyingSyncProgressRef.current = true;
          try {
            await goToAnchor(anchor);
          } finally {
            isApplyingSyncProgressRef.current = false;
          }
          if (isClosingRefCurrent.current) return;
          const settled = getCurrentAnchor();
          initReadingAnchor(settled);
          if (!hasUserInputRefCurrent.current) {
            await localforage.setItem(
              `progress-${bookId}`,
              formatPdfPointAnchor(settled),
            );
          }
          updatedItems.unshift("book position");
        }
      }
      if (updatedItems.length > 0 && !isClosingRefCurrent.current) {
        showReaderSyncNotice(formatUpdatedItemsMessage(updatedItems));
      }
    },
    [
      bookId,
      clearSelectionAndMenusForSync,
      formatUpdatedItemsMessage,
      getCurrentAnchor,
      goToAnchor,
      hasUserInputRefCurrent,
      initReadingAnchor,
      isApplyingSyncProgressRef,
      isClosingRefCurrent,
      pauseReadAloudRef,
      reloadHighlights,
      setTheme,
      showReaderSyncNotice,
      ttsBarOpenRef,
    ],
  );

  useEffect(() => {
    if (!syncUpdate || syncUpdate.bookId !== bookId) return;
    if (syncUpdate.id <= lastProcessedSyncIdRef.current) return;
    lastProcessedSyncIdRef.current = syncUpdate.id;
    if (!ready) {
      pendingSyncUpdateRef.current = mergePendingSyncUpdate(
        pendingSyncUpdateRef.current,
        syncUpdate,
      );
      return;
    }
    void applySyncUpdate(syncUpdate);
  }, [applySyncUpdate, bookId, mergePendingSyncUpdate, ready, syncUpdate]);

  useEffect(() => {
    if (!ready) return;
    const pending = pendingSyncUpdateRef.current;
    pendingSyncUpdateRef.current = null;
    if (pending && pending.bookId === bookId) {
      void applySyncUpdate(pending);
    }
  }, [applySyncUpdate, bookId, ready]);

  return {
    syncNotice,
    dismissSyncNotice,
    showReaderSyncNotice,
    pendingSyncUpdateRef,
    syncAppliedThemeRef,
  };
}
