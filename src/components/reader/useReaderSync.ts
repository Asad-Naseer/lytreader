import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import type { ReaderSyncUpdate } from "../../App";
import { isShelfTheme, type ShelfTheme } from "../../theme";
import type { ScrollAnimTarget } from "./readerDomUtils";

interface UseReaderSyncParams {
  bookId: string;
  rendition: any;
  syncUpdate?: ReaderSyncUpdate | null;
  activeRenditionRef: { readonly current: any };
  isClosingRef: { readonly current: boolean };
  setTheme: (theme: ShelfTheme) => void;
  syncHighlightsOnRendition: (targetRendition: any) => Promise<void>;
  clearSelectionAndMenusForSync: () => void;
  ttsBarOpenRef: { readonly current: boolean };
  pauseReadAloudRef: { readonly current: (preserveBar?: boolean) => void };
  restoreTimerRef: { current: ReturnType<typeof setTimeout> | null };
  restoreIgnoreCfiRef: { current: string | null };
  scrollAnimTargetRef: { current: ScrollAnimTarget | null };
  skipNextReadingTrackRef: { current: boolean };
  overlayCfiRef: { current: string | null };
  lookupCfiRef: { current: string | null };
  hasCompletedInitialDisplayRef: { current: boolean };
  hasInitialSavedProgressRef: { current: boolean };
  hasUserInputRef: { current: boolean };
  lastKnownCfiRef: { current: string | null };
  isApplyingSyncProgressRef: { current: boolean };
  initReadingAnchor: (startCfi: string) => void;
}

export function useReaderSync({
  bookId,
  rendition,
  syncUpdate,
  activeRenditionRef,
  isClosingRef,
  setTheme,
  syncHighlightsOnRendition,
  clearSelectionAndMenusForSync,
  ttsBarOpenRef,
  pauseReadAloudRef,
  restoreTimerRef,
  restoreIgnoreCfiRef,
  scrollAnimTargetRef,
  skipNextReadingTrackRef,
  overlayCfiRef,
  lookupCfiRef,
  hasCompletedInitialDisplayRef,
  hasInitialSavedProgressRef,
  hasUserInputRef,
  lastKnownCfiRef,
  isApplyingSyncProgressRef,
  initReadingAnchor,
}: UseReaderSyncParams) {
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const syncNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingSyncUpdateRef = useRef<ReaderSyncUpdate | null>(null);
  const lastProcessedSyncIdRef = useRef<number>(0);
  const syncAppliedThemeRef = useRef<boolean>(false);

  const showReaderSyncNotice = (message: string) => {
    if (!message) return;
    if (syncNoticeTimerRef.current) {
      clearTimeout(syncNoticeTimerRef.current);
    }
    setSyncNotice(message);
    syncNoticeTimerRef.current = setTimeout(() => {
      syncNoticeTimerRef.current = null;
      setSyncNotice(null);
    }, 5000);
  };

  const dismissSyncNotice = () => {
    if (syncNoticeTimerRef.current) {
      clearTimeout(syncNoticeTimerRef.current);
      syncNoticeTimerRef.current = null;
    }
    setSyncNotice(null);
  };

  useEffect(() => {
    return () => {
      if (syncNoticeTimerRef.current) {
        clearTimeout(syncNoticeTimerRef.current);
        syncNoticeTimerRef.current = null;
      }
    };
  }, []);

  const formatUpdatedItemsMessage = (items: string[]): string => {
    if (items.length === 0) return "";
    let joined = "";
    if (items.length === 1) {
      joined = items[0];
    } else if (items.length === 2) {
      joined = `${items[0]} and ${items[1]}`;
    } else {
      joined = `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
    }
    const capitalized = joined.charAt(0).toUpperCase() + joined.slice(1);
    return `${capitalized} updated from Dropbox sync`;
  };

  const mergePendingSyncUpdate = (
    existing: ReaderSyncUpdate | null,
    incoming: ReaderSyncUpdate,
  ): ReaderSyncUpdate => {
    if (!existing || existing.bookId !== incoming.bookId) {
      return incoming;
    }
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
  };

  const applySyncUpdate = async (
    update: ReaderSyncUpdate,
    targetRendition: any,
    isCancelled: () => boolean,
  ) => {
    if (!targetRendition || isCancelled()) return;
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
      await syncHighlightsOnRendition(targetRendition);
      if (isCancelled()) return;
      updatedItems.push("highlights");
    }

    if (update.progressCfi) {
      if (ttsBarOpenRef.current) {
        pauseReadAloudRef.current(true);
      }
      if (restoreTimerRef.current) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoreIgnoreCfiRef.current = null;
      scrollAnimTargetRef.current = null;

      isApplyingSyncProgressRef.current = true;
      skipNextReadingTrackRef.current = true;
      lastKnownCfiRef.current = update.progressCfi;

      if (overlayCfiRef.current !== null) {
        overlayCfiRef.current = update.progressCfi;
      }
      if (lookupCfiRef.current !== null) {
        lookupCfiRef.current = update.progressCfi;
      }

      clearSelectionAndMenusForSync();

      try {
        await targetRendition.display(update.progressCfi);
        if (!isCancelled()) {
          await targetRendition.display(update.progressCfi);
        }
      } finally {
        isApplyingSyncProgressRef.current = false;
      }

      if (isCancelled()) return;

      const currentLoc = targetRendition.currentLocation?.() as any;
      const settledCfi =
        currentLoc?.start?.cfi ||
        targetRendition?.location?.start?.cfi ||
        update.progressCfi;
      lastKnownCfiRef.current = settledCfi;
      initReadingAnchor(settledCfi);

      if (!hasUserInputRef.current) {
        await localforage.setItem(`progress-${bookId}`, update.progressCfi);
      }

      updatedItems.unshift("book position");
    }

    if (updatedItems.length > 0 && !isCancelled()) {
      showReaderSyncNotice(formatUpdatedItemsMessage(updatedItems));
    }
  };

  const resetSyncForNewBook = () => {
    hasCompletedInitialDisplayRef.current = false;
    hasInitialSavedProgressRef.current = false;
    hasUserInputRef.current = false;
    lastKnownCfiRef.current = null;
    isApplyingSyncProgressRef.current = false;
    if (
      pendingSyncUpdateRef.current &&
      pendingSyncUpdateRef.current.bookId !== bookId
    ) {
      pendingSyncUpdateRef.current = null;
    }
  };

  // Handle live Dropbox sync updates arriving while already inside the book
  useEffect(() => {
    if (!syncUpdate || syncUpdate.bookId !== bookId) return;
    if (syncUpdate.id <= lastProcessedSyncIdRef.current) return;
    lastProcessedSyncIdRef.current = syncUpdate.id;

    if (
      !rendition ||
      activeRenditionRef.current !== rendition ||
      !hasCompletedInitialDisplayRef.current
    ) {
      pendingSyncUpdateRef.current = mergePendingSyncUpdate(
        pendingSyncUpdateRef.current,
        syncUpdate,
      );
      return;
    }

    const expectedRendition = rendition;
    void applySyncUpdate(
      syncUpdate,
      expectedRendition,
      () =>
        isClosingRef.current ||
        activeRenditionRef.current !== expectedRendition,
    );
  }, [syncUpdate, rendition, bookId]);

  return {
    syncNotice,
    dismissSyncNotice,
    showReaderSyncNotice,
    formatUpdatedItemsMessage,
    pendingSyncUpdateRef,
    syncAppliedThemeRef,
    applySyncUpdate,
    resetSyncForNewBook,
  };
}