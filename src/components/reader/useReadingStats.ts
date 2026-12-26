import { useEffect, useRef } from "react";
import { EpubCFI } from "epubjs";
import { recordBookReadingStat } from "../../utils/sync";
import { onAppActiveChange } from "../../platform";
import { getPercentageForCfi } from "./readerDomUtils";

interface UseReadingStatsParams {
  bookId: string;
  book: any;
  rendition: any;
  overlayCfiRef: { readonly current: string | null };
  isClosingRef: { readonly current: boolean };
  hasCompletedInitialDisplayRef: { readonly current: boolean };
  isApplyingSyncProgressRef: { readonly current: boolean };
  hasUserInputRef: { readonly current: boolean };
  lastKnownCfiRef: { readonly current: string | null };
  getCurrentCfi: () => string | null;
}

export interface RelocatedCaptureResult {
  relocationId: number;
  now: number;
  isCompletedInitial: boolean;
  isSyncJump: boolean;
  isOverlayOpen: boolean;
  wordsDelta: number;
  activeSecondsDelta: number;
  readingSecondsDelta: number;
  didUserReadMove: boolean;
  didUserNavigate: boolean;
}

export function useReadingStats({
  bookId,
  book,
  rendition,
  overlayCfiRef,
  isClosingRef,
  hasCompletedInitialDisplayRef,
  isApplyingSyncProgressRef,
  hasUserInputRef,
  lastKnownCfiRef,
  getCurrentCfi,
}: UseReadingStatsParams) {
  const readingAnchorRef = useRef<{ cfi: string; timestamp: number } | null>(
    null,
  );
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === "visible" ? Date.now() : null,
  );
  const accumulatedActiveMsRef = useRef<number>(0);
  const skipNextReadingTrackRef = useRef<boolean>(false);
  const hasUserMovedRef = useRef<boolean>(false);
  const restoreIgnoreCfiRef = useRef<string | null>(null);
  const latestRelocationIdRef = useRef<number>(0);
  const appActiveRef = useRef<boolean>(true);

  const isReaderVisible = () =>
    document.visibilityState === "visible" && appActiveRef.current;

  const consumeActiveElapsedSec = (now = Date.now()): number => {
    const liveMs =
      visibleSinceRef.current !== null ? now - visibleSinceRef.current : 0;
    const elapsedSec = Math.max(
      0,
      (accumulatedActiveMsRef.current + liveMs) / 1000,
    );
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      isReaderVisible() &&
      overlayCfiRef.current === null &&
      !isClosingRef.current
        ? now
        : null;
    return elapsedSec;
  };

  const pauseActiveReadingTimer = (now = Date.now()) => {
    if (visibleSinceRef.current !== null) {
      accumulatedActiveMsRef.current += Math.max(
        0,
        now - visibleSinceRef.current,
      );
      visibleSinceRef.current = null;
    }
  };

  const resumeActiveReadingTimer = (now = Date.now()) => {
    if (
      isReaderVisible() &&
      visibleSinceRef.current === null &&
      overlayCfiRef.current === null &&
      !isClosingRef.current
    ) {
      visibleSinceRef.current = now;
    }
  };

  // Track tab/WebView visibility so backgrounded time never inflates/deflates WPM
  useEffect(() => {
    const handleVisibilityTrack = () => {
      if (document.visibilityState === "hidden") {
        pauseActiveReadingTimer();
      } else if (document.visibilityState === "visible") {
        resumeActiveReadingTimer();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityTrack);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityTrack);
    };
  }, []);

  const flushTrailingReadingTimeBeforeOverlay = () => {
    if (hasCompletedInitialDisplayRef.current && hasUserMovedRef.current) {
      const trailingSec = consumeActiveElapsedSec();
      if (trailingSec > 0 && trailingSec <= 300) {
        void recordBookReadingStat(bookId, {
          addedReadingSeconds: trailingSec,
        });
      }
    } else {
      accumulatedActiveMsRef.current = 0;
    }
    visibleSinceRef.current = null;
  };

  const flushClosingPercentage = async () => {
    if (!rendition || !book) return;
    if (!hasUserMovedRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    const trailingSec = consumeActiveElapsedSec();
    const cfi =
      overlayCfiRef.current ||
      getCurrentCfi() ||
      readingAnchorRef.current?.cfi;
    const finalPercent = getPercentageForCfi(book, cfi);
    const validTrailingSec =
      trailingSec > 0 && trailingSec <= 300 ? trailingSec : 0;

    if (finalPercent !== null || validTrailingSec > 0) {
      await recordBookReadingStat(bookId, {
        ...(finalPercent !== null ? { percentage: finalPercent } : {}),
        ...(validTrailingSec > 0
          ? { addedReadingSeconds: validTrailingSec }
          : {}),
      });
    }
  };

  // Flush reading progress when the Android app is backgrounded, and resume on return.
  useEffect(() => {
    return onAppActiveChange((isActive) => {
      appActiveRef.current = isActive;
      if (!isActive) {
        pauseActiveReadingTimer();
        if (!isClosingRef.current && hasUserMovedRef.current) {
          void flushClosingPercentage();
        }
      } else if (document.visibilityState === "visible") {
        resumeActiveReadingTimer();
      }
    });
  }, [book, rendition, bookId]);

  useEffect(() => {
    const flushIfNeeded = () => {
      if (isClosingRef.current || !hasUserMovedRef.current) return;
      void flushClosingPercentage();
    };

    const handleVisibilityFlush = () => {
      if (document.visibilityState === "hidden") {
        flushIfNeeded();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityFlush);
    window.addEventListener("pagehide", flushIfNeeded);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityFlush);
      window.removeEventListener("pagehide", flushIfNeeded);
    };
  }, [book, rendition, bookId]);

  const resetReadingStats = (preserveUserMoved = false) => {
    readingAnchorRef.current = null;
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current = isReaderVisible() ? Date.now() : null;
    skipNextReadingTrackRef.current = false;
    if (!preserveUserMoved) {
      hasUserMovedRef.current = false;
    }
    restoreIgnoreCfiRef.current = null;
    latestRelocationIdRef.current = 0;
  };

  const initReadingAnchor = (startCfi: string) => {
    readingAnchorRef.current = { cfi: startCfi, timestamp: Date.now() };
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      isReaderVisible() && overlayCfiRef.current === null
        ? Date.now()
        : null;
  };

  const captureRelocationDelta = (
    newCfi: string,
    newRendition: any,
  ): RelocatedCaptureResult => {
    const relocationId = ++latestRelocationIdRef.current;
    const now = Date.now();
    const isCompletedInitial = hasCompletedInitialDisplayRef.current;
    const isSyncJump = isApplyingSyncProgressRef.current;
    const isOverlayOpen = overlayCfiRef.current !== null;

    let wordsDelta = 0;
    let activeSecondsDelta = 0;
    let readingSecondsDelta = 0;
    let didUserReadMove = false;
    let didUserNavigate = false;

    if (isCompletedInitial && !isOverlayOpen && !isSyncJump) {
      const elapsedSec = consumeActiveElapsedSec(now);
      const prevAnchor = readingAnchorRef.current;
      const isRestoringInitial =
        restoreIgnoreCfiRef.current !== null &&
        newCfi === restoreIgnoreCfiRef.current;

      if (!hasUserInputRef.current) {
        readingAnchorRef.current = { cfi: newCfi, timestamp: now };
      } else if (skipNextReadingTrackRef.current || !prevAnchor) {
        skipNextReadingTrackRef.current = false;
        if (!isRestoringInitial) {
          if (
            (prevAnchor && newCfi !== prevAnchor.cfi) ||
            (lastKnownCfiRef.current && newCfi !== lastKnownCfiRef.current)
          ) {
            didUserNavigate = true;
          }
        }
        if (isRestoringInitial) {
          restoreIgnoreCfiRef.current = null;
        }
        readingAnchorRef.current = { cfi: newCfi, timestamp: now };
      } else {
        didUserReadMove = newCfi !== prevAnchor.cfi;
        if (!isRestoringInitial && didUserReadMove) {
          didUserNavigate = true;
        }
        if (isRestoringInitial) {
          restoreIgnoreCfiRef.current = null;
        }
        try {
          const cfiHelper = (newRendition as any).epubcfi || new EpubCFI();
          const isForward = cfiHelper.compare(newCfi, prevAnchor.cfi) > 0;

          if (isForward && elapsedSec >= 1 && elapsedSec <= 180) {
            const r1 = newRendition.getRange(prevAnchor.cfi);
            const r2 = newRendition.getRange(newCfi);
            if (
              r1 &&
              r2 &&
              r1.startContainer?.ownerDocument &&
              r1.startContainer.ownerDocument ===
                r2.startContainer?.ownerDocument
            ) {
              const doc = r1.startContainer.ownerDocument;
              const span = doc.createRange();
              span.setStart(r1.startContainer, r1.startOffset);
              span.setEnd(r2.startContainer, r2.startOffset);
              const segmentText = span.toString().trim();
              let count = 0;
              if (segmentText) {
                let inWord = false;
                for (let i = 0; i < segmentText.length; i++) {
                  if (/\s/.test(segmentText[i])) {
                    inWord = false;
                  } else if (!inWord) {
                    count += 1;
                    inWord = true;
                  }
                }
              }
              const instantWpm = count > 0 ? (count / elapsedSec) * 60 : 0;
              if (
                count >= 3 &&
                count <= 2500 &&
                instantWpm >= 20 &&
                instantWpm <= 1000
              ) {
                wordsDelta = count;
                activeSecondsDelta = elapsedSec;
              }
            }
          }
        } catch {
          // Ignore transient range mismatch on chapter boundary
        }
        if (
          (didUserReadMove || didUserNavigate) &&
          elapsedSec > 0 &&
          elapsedSec <= 300
        ) {
          readingSecondsDelta = elapsedSec;
        }
        readingAnchorRef.current = { cfi: newCfi, timestamp: now };
      }

      if (didUserNavigate || wordsDelta > 0) {
        restoreIgnoreCfiRef.current = null;
        hasUserMovedRef.current = true;
      }
    }

    return {
      relocationId,
      now,
      isCompletedInitial,
      isSyncJump,
      isOverlayOpen,
      wordsDelta,
      activeSecondsDelta,
      readingSecondsDelta,
      didUserReadMove,
      didUserNavigate,
    };
  };

  const recordRelocatedStats = (
    captured: RelocatedCaptureResult,
    validPercent: number | null,
  ) => {
    const {
      relocationId,
      isCompletedInitial,
      isSyncJump,
      isOverlayOpen,
      wordsDelta,
      activeSecondsDelta,
      readingSecondsDelta,
      didUserReadMove,
      didUserNavigate,
    } = captured;

    const shouldRecordPercentage =
      !isClosingRef.current &&
      !isSyncJump &&
      relocationId === latestRelocationIdRef.current &&
      validPercent !== null &&
      !isOverlayOpen &&
      (didUserReadMove || didUserNavigate);
    const shouldRecordWords =
      !isSyncJump && wordsDelta > 0 && activeSecondsDelta > 0;
    const shouldRecordReadingTime =
      !isSyncJump && readingSecondsDelta > 0 && !isOverlayOpen;

    if (
      isCompletedInitial &&
      (shouldRecordPercentage || shouldRecordWords || shouldRecordReadingTime)
    ) {
      void recordBookReadingStat(bookId, {
        ...(shouldRecordPercentage && validPercent !== null
          ? { percentage: validPercent }
          : {}),
        ...(shouldRecordWords
          ? { addedWords: wordsDelta, addedSeconds: activeSecondsDelta }
          : {}),
        ...(shouldRecordReadingTime
          ? { addedReadingSeconds: readingSecondsDelta }
          : {}),
      });
    }
  };

  return {
    skipNextReadingTrackRef,
    hasUserMovedRef,
    restoreIgnoreCfiRef,
    resumeActiveReadingTimer,
    flushTrailingReadingTimeBeforeOverlay,
    flushClosingPercentage,
    resetReadingStats,
    initReadingAnchor,
    captureRelocationDelta,
    recordRelocatedStats,
  };
}