import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { recordBookReadingStat } from "../../../utils/sync";
import { onAppActiveChange } from "../../../platform";
import type { PdfSession } from "../../../pdf/pdfSession";
import {
  comparePdfAnchors,
  type PdfPointAnchor,
} from "../../../pdf/pdfText";

interface UsePdfReadingStatsParams {
  bookId: string;
  session: PdfSession | null;
  overlayOpen: boolean;
  isClosingRef: RefObject<boolean>;
  hasCompletedInitialDisplayRef: RefObject<boolean>;
  getCurrentPercentage: () => number;
}

const countWordsInText = (text: string): number => {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      inWord = false;
    } else if (!inWord) {
      count += 1;
      inWord = true;
    }
  }
  return count;
};

const countWordsBetweenAnchors = (
  session: PdfSession | null,
  from: PdfPointAnchor,
  to: PdfPointAnchor,
): number => {
  if (!session) return 0;
  const normFrom: PdfPointAnchor = {
    page: Math.max(1, Math.min(session.numPages, from.page)),
    offset: Math.max(0, from.offset),
  };
  const normTo: PdfPointAnchor = {
    page: Math.max(1, Math.min(session.numPages, to.page)),
    offset: Math.max(0, to.offset),
  };
  if (comparePdfAnchors(normFrom, normTo) >= 0) return 0;
  let total = 0;
  const lastPage = Math.min(session.numPages, normTo.page);
  for (let page = normFrom.page; page <= lastPage; page++) {
    const model = session.getCachedPageText(page);
    if (!model) return 0;
    const start = page === normFrom.page ? normFrom.offset : 0;
    const end = page === normTo.page ? normTo.offset : model.chars;
    if (end <= start) continue;
    total += countWordsInText(
      model.flatText.slice(Math.min(start, model.chars), Math.min(end, model.chars)),
    );
    if (total > 3000) return total;
  }
  return total;
};

export function usePdfReadingStats({
  bookId,
  session,
  overlayOpen,
  isClosingRef,
  hasCompletedInitialDisplayRef,
  getCurrentPercentage,
}: UsePdfReadingStatsParams) {
  const readingAnchorRef = useRef<{ anchor: PdfPointAnchor; timestamp: number } | null>(
    null,
  );
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === "visible" ? Date.now() : null,
  );
  const accumulatedActiveMsRef = useRef(0);
  const appActiveRef = useRef(true);
  const overlayOpenRef = useRef(overlayOpen);
  overlayOpenRef.current = overlayOpen;
  const hasUserMovedRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const getCurrentPercentageRef = useRef(getCurrentPercentage);
  getCurrentPercentageRef.current = getCurrentPercentage;

  const isReaderActive = () =>
    document.visibilityState === "visible" &&
    appActiveRef.current &&
    !overlayOpenRef.current &&
    !isClosingRef.current;

  const consumeActiveElapsedSec = useCallback((now = Date.now()): number => {
    const liveMs =
      visibleSinceRef.current !== null ? now - visibleSinceRef.current : 0;
    const elapsedSec = Math.max(
      0,
      (accumulatedActiveMsRef.current + liveMs) / 1000,
    );
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      isReaderActive() && readingAnchorRef.current ? now : null;
    return elapsedSec;
  }, [isClosingRef]);

  const pauseActiveReadingTimer = useCallback((now = Date.now()) => {
    if (visibleSinceRef.current !== null) {
      accumulatedActiveMsRef.current += Math.max(
        0,
        now - visibleSinceRef.current,
      );
      visibleSinceRef.current = null;
    }
  }, []);

  const resumeActiveReadingTimer = useCallback(
    (now = Date.now()) => {
      if (isReaderActive() && readingAnchorRef.current && visibleSinceRef.current === null) {
        visibleSinceRef.current = now;
      }
    },
    [isClosingRef],
  );

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        pauseActiveReadingTimer();
      } else if (document.visibilityState === "visible") {
        resumeActiveReadingTimer();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [pauseActiveReadingTimer, resumeActiveReadingTimer]);

  useEffect(() => {
    if (overlayOpen) {
      pauseActiveReadingTimer();
    } else {
      resumeActiveReadingTimer();
    }
  }, [overlayOpen, pauseActiveReadingTimer, resumeActiveReadingTimer]);

  const recordDelta = useCallback(
    async (
      percentage: number | null,
      trailingSec: number,
      words?: { count: number; seconds: number },
    ) => {
      const validTrailing = trailingSec > 0 && trailingSec <= 300 ? trailingSec : 0;
      if (percentage === null && validTrailing === 0 && !words) return;
      await recordBookReadingStat(bookId, {
        ...(percentage !== null ? { percentage } : {}),
        ...(validTrailing > 0 ? { addedReadingSeconds: validTrailing } : {}),
        ...(words ? { addedWords: words.count, addedSeconds: words.seconds } : {}),
      });
    },
    [bookId],
  );

  const flushForBackground = useCallback(async () => {
    if (!sessionRef.current || isClosingRef.current || !hasUserMovedRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    const trailingSec = consumeActiveElapsedSec();
    const percentage = getCurrentPercentageRef.current();
    await recordDelta(
      Number.isFinite(percentage) ? percentage : null,
      trailingSec,
    );
  }, [consumeActiveElapsedSec, isClosingRef, pauseActiveReadingTimer, recordDelta]);

  useEffect(() => {
    return onAppActiveChange((isActive) => {
      appActiveRef.current = isActive;
      if (!isActive) {
        pauseActiveReadingTimer();
        if (!isClosingRef.current && hasUserMovedRef.current) {
          void flushForBackground();
        }
      } else if (document.visibilityState === "visible") {
        resumeActiveReadingTimer();
      }
    });
  }, [flushForBackground, isClosingRef, pauseActiveReadingTimer, resumeActiveReadingTimer]);

  useEffect(() => {
    const handleHidden = () => {
      if (document.visibilityState === "hidden" && !isClosingRef.current) {
        void flushForBackground();
      }
    };
    const handlePageHide = () => {
      if (!isClosingRef.current) void flushForBackground();
    };
    document.addEventListener("visibilitychange", handleHidden);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleHidden);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [flushForBackground, isClosingRef]);

  const resetReadingStats = useCallback(() => {
    readingAnchorRef.current = null;
    accumulatedActiveMsRef.current = 0;
    hasUserMovedRef.current = false;
    visibleSinceRef.current =
      isReaderActive() ? Date.now() : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    resetReadingStats();
  }, [bookId, resetReadingStats]);

  const initReadingAnchor = useCallback(
    (anchor: PdfPointAnchor) => {
      readingAnchorRef.current = { anchor, timestamp: Date.now() };
      accumulatedActiveMsRef.current = 0;
      hasUserMovedRef.current = false;
      visibleSinceRef.current = isReaderActive() ? Date.now() : null;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [],
  );

  const onPositionChange = useCallback(
    (
      anchor: PdfPointAnchor,
      percentage: number,
      options?: { isSyncJump?: boolean },
    ) => {
      const now = Date.now();
      if (!hasCompletedInitialDisplayRef.current || options?.isSyncJump) {
        readingAnchorRef.current = { anchor, timestamp: now };
        return;
      }
      if (overlayOpenRef.current) {
        pauseActiveReadingTimer(now);
        readingAnchorRef.current = { anchor, timestamp: now };
        accumulatedActiveMsRef.current = 0;
        return;
      }
      const elapsedSec = consumeActiveElapsedSec(now);
      const prev = readingAnchorRef.current;
      readingAnchorRef.current = { anchor, timestamp: now };
      if (!prev || comparePdfAnchors(prev.anchor, anchor) === 0) return;

      hasUserMovedRef.current = true;
      let words:
        | { count: number; seconds: number }
        | null = null;
      const isForward = comparePdfAnchors(anchor, prev.anchor) > 0;
      if (isForward && elapsedSec >= 1 && elapsedSec <= 180) {
        const count = countWordsBetweenAnchors(
          sessionRef.current,
          prev.anchor,
          anchor,
        );
        if (count >= 3 && count <= 2500) {
          const instantWpm = (count / elapsedSec) * 60;
          if (instantWpm >= 20 && instantWpm <= 1000) {
            words = { count, seconds: elapsedSec };
          }
        }
      }
      const validPercent =
        Number.isFinite(percentage) && percentage >= 0 && percentage <= 100
          ? Math.round(percentage)
          : null;
      const readingSeconds =
        elapsedSec > 0 && elapsedSec <= 300 ? elapsedSec : 0;
      if (validPercent !== null || readingSeconds > 0 || words) {
        void recordBookReadingStat(bookId, {
          ...(validPercent !== null ? { percentage: validPercent } : {}),
          ...(readingSeconds > 0 ? { addedReadingSeconds: readingSeconds } : {}),
          ...(words
            ? { addedWords: words.count, addedSeconds: words.seconds }
            : {}),
        });
      }
    },
    [bookId, consumeActiveElapsedSec, hasCompletedInitialDisplayRef, pauseActiveReadingTimer],
  );

  const flushClosingPercentage = useCallback(async () => {
    if (!sessionRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    if (!hasUserMovedRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    const trailingSec = consumeActiveElapsedSec();
    const percentage = getCurrentPercentageRef.current();
    await recordDelta(
      Number.isFinite(percentage) ? percentage : null,
      trailingSec,
    );
  }, [consumeActiveElapsedSec, pauseActiveReadingTimer, recordDelta]);

  return {
    hasUserMovedRef,
    initReadingAnchor,
    onPositionChange,
    flushClosingPercentage,
    pauseActiveReadingTimer,
    resumeActiveReadingTimer,
    resetReadingStats,
  };
}
