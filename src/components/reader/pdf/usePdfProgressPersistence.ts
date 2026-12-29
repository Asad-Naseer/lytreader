import { useCallback, useEffect, useRef } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import localforage from "localforage";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { FlatOutlineEntry } from "../../../pdf/pdfOutline";
import {
  formatPdfPointAnchor,
  parsePdfPointAnchor,
  parsePdfRangeAnchor,
  type PdfPointAnchor,
} from "../../../pdf/pdfText";
import { touchProgressMeta } from "../../../utils/sync";
import { findPdfChapterForPage } from "../../../pdf/pdfOutline";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import { getPdfAnchorPercentage } from "./pdfSelectionUtils";

const PROGRESS_DEBOUNCE_MS = 280;

const parseSavedPdfProgress = (raw: string | null): PdfPointAnchor | null => {
  if (!raw) return null;
  const point = parsePdfPointAnchor(raw);
  if (point) return point;
  const range = parsePdfRangeAnchor(raw);
  return range ? range.start : null;
};

interface UsePdfProgressPersistenceParams {
  bookId: string;
  session: PdfSession | null;
  settingsLoaded: boolean;
  sessionReadyFor: unknown;
  sizesLoadedFor: unknown;
  numPagesRef: { current: number };
  outlineFlatRef: { readonly current: FlatOutlineEntry[] };
  documentHandleRef: RefObject<PdfDocumentHandle | null>;
  currentAnchorRef: { current: PdfPointAnchor };
  currentPercentageRef: { current: number };
  currentChapterRef: { current: string };
  initialRestoreStartedRef: { current: boolean };
  initialRestoreDoneRef: { current: boolean };
  hasCompletedInitialDisplayRef: { current: boolean };
  isApplyingSyncProgressRef: { readonly current: boolean };
  lastKnownAnchorRef: { current: string | null };
  lastWrittenAnchorRef: { current: string | null };
  lastPositionStatsKeyRef: { current: string };
  lastStatsAtRef: { current: number };
  lastStatsPageRef: { current: number };
  progressWriteTimerRef: {
    current: ReturnType<typeof setTimeout> | null;
  };
  pendingProgressAnchorRef: { current: PdfPointAnchor | null };
  setCurrentAnchor: Dispatch<SetStateAction<PdfPointAnchor>>;
  setCurrentPercentage: Dispatch<SetStateAction<number>>;
  setCurrentChapter: Dispatch<SetStateAction<string>>;
  setCurrentChapterHref: Dispatch<SetStateAction<string>>;
  setDisplayReady: Dispatch<SetStateAction<boolean>>;
  initReadingAnchor: (anchor: PdfPointAnchor) => void;
  recordPositionStats: (
    anchor: PdfPointAnchor,
    percentage: number,
    options?: { isSyncJump?: boolean },
  ) => void;
}

export function usePdfProgressPersistence({
  bookId,
  session,
  settingsLoaded,
  sessionReadyFor,
  sizesLoadedFor,
  numPagesRef,
  outlineFlatRef,
  documentHandleRef,
  currentAnchorRef,
  currentPercentageRef,
  currentChapterRef,
  initialRestoreStartedRef,
  initialRestoreDoneRef,
  hasCompletedInitialDisplayRef,
  isApplyingSyncProgressRef,
  lastKnownAnchorRef,
  lastWrittenAnchorRef,
  lastPositionStatsKeyRef,
  lastStatsAtRef,
  lastStatsPageRef,
  progressWriteTimerRef,
  pendingProgressAnchorRef,
  setCurrentAnchor,
  setCurrentPercentage,
  setCurrentChapter,
  setCurrentChapterHref,
  setDisplayReady,
  initReadingAnchor,
  recordPositionStats,
}: UsePdfProgressPersistenceParams) {
  const clearPendingProgressTimer = useCallback(() => {
    if (progressWriteTimerRef.current) {
      clearTimeout(progressWriteTimerRef.current);
      progressWriteTimerRef.current = null;
    }
  }, [progressWriteTimerRef]);

  const flushProgressWrite = useCallback(async () => {
    clearPendingProgressTimer();
    const anchor = pendingProgressAnchorRef.current;
    pendingProgressAnchorRef.current = null;
    if (!anchor) return;
    const value = formatPdfPointAnchor(anchor);
    if (value === lastWrittenAnchorRef.current) return;
    lastWrittenAnchorRef.current = value;
    try {
      await localforage.setItem(`progress-${bookId}`, value);
      await touchProgressMeta(bookId);
    } catch {
      // Ignore storage failures
    }
  }, [
    bookId,
    clearPendingProgressTimer,
    lastWrittenAnchorRef,
    pendingProgressAnchorRef,
    progressWriteTimerRef,
  ]);

  const scheduleProgressWrite = useCallback(
    (anchor: PdfPointAnchor) => {
      pendingProgressAnchorRef.current = anchor;
      if (progressWriteTimerRef.current) {
        clearTimeout(progressWriteTimerRef.current);
      }
      progressWriteTimerRef.current = setTimeout(() => {
        progressWriteTimerRef.current = null;
        void flushProgressWrite();
      }, PROGRESS_DEBOUNCE_MS);
    },
    [flushProgressWrite, pendingProgressAnchorRef, progressWriteTimerRef],
  );
  const scheduleProgressWriteRef = useRef(scheduleProgressWrite);
  scheduleProgressWriteRef.current = scheduleProgressWrite;

  const handlePositionChange = useCallback(
    (anchor: PdfPointAnchor, percentage: number) => {
      currentAnchorRef.current = anchor;
      currentPercentageRef.current = percentage;
      setCurrentAnchor(anchor);
      setCurrentPercentage(percentage);
      const total = Math.max(1, numPagesRef.current);
      const page = Math.max(1, Math.min(total, anchor.page));
      let chapterLabel = `Page ${page}`;
      let href = "";
      if (outlineFlatRef.current.length > 0) {
        const chapter = findPdfChapterForPage(outlineFlatRef.current, page);
        if (chapter.href) {
          chapterLabel = chapter.label;
          href = chapter.href;
        }
      }
      currentChapterRef.current = chapterLabel;
      setCurrentChapter(chapterLabel);
      setCurrentChapterHref(href);
      if (!initialRestoreDoneRef.current) return;
      const key = formatPdfPointAnchor(anchor);
      if (key !== lastKnownAnchorRef.current) {
        lastKnownAnchorRef.current = key;
        scheduleProgressWrite(anchor);
      }
      if (key !== lastPositionStatsKeyRef.current) {
        const now = Date.now();
        const isSyncJump = isApplyingSyncProgressRef.current;
        const pageChanged = anchor.page !== lastStatsPageRef.current;
        if (
          pageChanged ||
          isSyncJump ||
          now - lastStatsAtRef.current >= 450
        ) {
          lastPositionStatsKeyRef.current = key;
          lastStatsPageRef.current = anchor.page;
          lastStatsAtRef.current = now;
          recordPositionStats(anchor, percentage, { isSyncJump });
        }
      }
    },
    [
      currentAnchorRef,
      currentChapterRef,
      currentPercentageRef,
      initialRestoreDoneRef,
      isApplyingSyncProgressRef,
      lastKnownAnchorRef,
      lastPositionStatsKeyRef,
      lastStatsAtRef,
      lastStatsPageRef,
      numPagesRef,
      outlineFlatRef,
      recordPositionStats,
      scheduleProgressWrite,
      setCurrentAnchor,
      setCurrentChapter,
      setCurrentChapterHref,
      setCurrentPercentage,
    ],
  );
  const handlePositionChangeRef = useRef(handlePositionChange);
  handlePositionChangeRef.current = handlePositionChange;
  const initReadingAnchorRef = useRef(initReadingAnchor);
  initReadingAnchorRef.current = initReadingAnchor;

  useEffect(() => {
    if (
      !session ||
      !settingsLoaded ||
      sessionReadyFor !== session ||
      sizesLoadedFor !== session
    ) {
      return;
    }
    if (initialRestoreStartedRef.current) return;
    initialRestoreStartedRef.current = true;
    let cancelled = false;

    void (async () => {
      let savedRaw: string | null = null;
      try {
        savedRaw = await localforage.getItem<string>(`progress-${bookId}`);
      } catch {
        savedRaw = null;
      }
      if (cancelled) return;
      const savedAnchor = parseSavedPdfProgress(savedRaw);
      const initialAnchor: PdfPointAnchor = savedAnchor ?? {
        page: 1,
        offset: 0,
      };
      lastWrittenAnchorRef.current = savedAnchor
        ? formatPdfPointAnchor(savedAnchor)
        : null;
      let attempts = 0;
      while (
        !cancelled &&
        !documentHandleRef.current &&
        attempts < 240
      ) {
        attempts += 1;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      }
      if (cancelled || !documentHandleRef.current) return;
      await documentHandleRef.current.goToAnchor(initialAnchor);
      if (cancelled || !documentHandleRef.current) return;
      const settled = documentHandleRef.current.getCurrentAnchor();
      currentAnchorRef.current = settled;
      const settledKey = formatPdfPointAnchor(settled);
      lastKnownAnchorRef.current = settledKey;
      lastPositionStatsKeyRef.current = settledKey;
      lastStatsAtRef.current = Date.now();
      lastStatsPageRef.current = settled.page;
      initialRestoreDoneRef.current = true;
      hasCompletedInitialDisplayRef.current = true;
      initReadingAnchorRef.current(settled);
      const pct = getPdfAnchorPercentage(settled, numPagesRef.current, session);
      handlePositionChangeRef.current(settled, pct);
      setDisplayReady(true);
      if (!lastWrittenAnchorRef.current) {
        scheduleProgressWriteRef.current(settled);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, session, sessionReadyFor, sizesLoadedFor, settingsLoaded]);

  return {
    handlePositionChange,
    flushProgressWrite,
    clearPendingProgressTimer,
  };
}
