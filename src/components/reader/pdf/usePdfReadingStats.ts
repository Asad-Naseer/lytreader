import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { recordBookReadingStat } from "../../../utils/sync";
import { onAppActiveChange } from "../../../platform";
import type { PdfSession } from "../../../pdf/pdfSession";
import {
  comparePdfAnchors,
  type PdfPointAnchor,
} from "../../../pdf/pdfText";
import {
  MAX_READING_TIME_INTERVAL_SECONDS,
  MAX_SPEED_INTERVAL_SECONDS,
  countWordsInRange,
  createReadingSpeedAccumulator,
  isPlausibleReadingSpeed,
  mergeSpeedCommits,
  type ReadingSpeedCommit,
} from "../readingSpeed";

interface UsePdfReadingStatsParams {
  bookId: string;
  session: PdfSession | null;
  overlayOpen: boolean;
  isClosingRef: RefObject<boolean>;
  hasCompletedInitialDisplayRef: RefObject<boolean>;
  getCurrentPercentage: () => number;
  getCurrentAnchor?: () => PdfPointAnchor;
}

const JUMP_IGNORE_WINDOW_MS = 1500;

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
    const start =
      page === normFrom.page
        ? Math.min(normFrom.offset, model.chars)
        : 0;
    const end =
      page === normTo.page ? Math.min(normTo.offset, model.chars) : model.chars;
    if (end <= start) continue;
    total += countWordsInRange(model.flatText, start, end);
    if (total > 5000) return total;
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
  getCurrentAnchor,
}: UsePdfReadingStatsParams) {
  const readingAnchorRef = useRef<{ anchor: PdfPointAnchor; timestamp: number } | null>(
    null,
  );
  const furthestAnchorRef = useRef<PdfPointAnchor | null>(null);
  const speedAccumulatorRef = useRef(createReadingSpeedAccumulator());
  const pendingJumpRef = useRef<{ anchor: PdfPointAnchor; at: number } | null>(
    null,
  );
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === "visible" ? Date.now() : null,
  );
  const accumulatedActiveMsRef = useRef(0);
  const appActiveRef = useRef(true);
  const overlayOpenRef = useRef(overlayOpen);
  overlayOpenRef.current = overlayOpen;
  const overlayWasOpenRef = useRef(overlayOpen);
  const hasUserMovedRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const getCurrentPercentageRef = useRef(getCurrentPercentage);
  getCurrentPercentageRef.current = getCurrentPercentage;
  const getCurrentAnchorRef = useRef(getCurrentAnchor);
  getCurrentAnchorRef.current = getCurrentAnchor;

  const isReaderActive = () =>
    document.visibilityState === "visible" &&
    appActiveRef.current &&
    !overlayOpenRef.current &&
    !isClosingRef.current;

  const consumeActiveElapsedSec = useCallback(
    (now = Date.now()): number => {
      const liveMs =
        visibleSinceRef.current !== null ? now - visibleSinceRef.current : 0;
      const elapsedSec = Math.max(
        0,
        (accumulatedActiveMsRef.current + liveMs) / 1000,
      );
      accumulatedActiveMsRef.current = 0;
      visibleSinceRef.current =
        isReaderActive() && readingAnchorRef.current && !pendingJumpRef.current
          ? now
          : null;
      return elapsedSec;
    },
    [isClosingRef],
  );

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
      if (
        isReaderActive() &&
        readingAnchorRef.current &&
        !pendingJumpRef.current &&
        visibleSinceRef.current === null
      ) {
        visibleSinceRef.current = now;
      }
    },
    [isClosingRef],
  );

  const persistStat = useCallback(
    (params: {
      percentage?: number;
      speedCommit?: ReadingSpeedCommit | null;
      readingSeconds?: number;
    }): Promise<void> => {
      const commit = params.speedCommit;
      const hasWords = Boolean(commit && commit.words > 0 && commit.seconds > 0);
      const validPercent =
        typeof params.percentage === "number" &&
        Number.isFinite(params.percentage) &&
        params.percentage >= 0 &&
        params.percentage <= 100
          ? Math.round(params.percentage)
          : undefined;
      const readingSeconds =
        typeof params.readingSeconds === "number" &&
        Number.isFinite(params.readingSeconds) &&
        params.readingSeconds > 0
          ? params.readingSeconds
          : 0;
      if (validPercent === undefined && !hasWords && readingSeconds <= 0) {
        return Promise.resolve();
      }
      return recordBookReadingStat(bookId, {
        ...(validPercent !== undefined ? { percentage: validPercent } : {}),
        ...(hasWords
          ? { addedWords: commit!.words, addedSeconds: commit!.seconds }
          : {}),
        ...(hasWords || readingSeconds > 0
          ? { addedReadingSeconds: readingSeconds }
          : {}),
      }).then(() => undefined);
    },
    [bookId],
  );

  const clearJumpTimer = useCallback(() => {
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
  }, []);

  const accumulateInterval = useCallback(
    (
      prevAnchor: PdfPointAnchor,
      nextAnchor: PdfPointAnchor,
      elapsedSec: number,
    ): ReadingSpeedCommit | null => {
      if (
        !Number.isFinite(elapsedSec) ||
        elapsedSec <= 0 ||
        comparePdfAnchors(nextAnchor, prevAnchor) <= 0
      ) {
        return null;
      }
      const accumulator = speedAccumulatorRef.current;
      const furthest = furthestAnchorRef.current;
      const effectiveFrom =
        furthest && comparePdfAnchors(furthest, prevAnchor) > 0
          ? furthest
          : prevAnchor;
      if (comparePdfAnchors(effectiveFrom, nextAnchor) >= 0) {
        return null;
      }
      if (furthestAnchorRef.current === null || comparePdfAnchors(nextAnchor, furthestAnchorRef.current) > 0) {
        furthestAnchorRef.current = { ...nextAnchor };
      }
      if (elapsedSec > MAX_SPEED_INTERVAL_SECONDS) {
        const commit = accumulator.flush();
        accumulator.reset();
        return commit;
      }
      const count = countWordsBetweenAnchors(
        sessionRef.current,
        effectiveFrom,
        nextAnchor,
      );
      if (count <= 0) {
        return accumulator.add(0, elapsedSec);
      }
      if (!isPlausibleReadingSpeed(count, elapsedSec)) {
        const commit = accumulator.flush();
        accumulator.reset();
        return commit;
      }
      return accumulator.add(count, elapsedSec);
    },
    [],
  );

  const flushBeforeOverlay = useCallback(
    (now: number, currentAnchor: PdfPointAnchor | null) => {
      if (
        !hasCompletedInitialDisplayRef.current ||
        !hasUserMovedRef.current
      ) {
        accumulatedActiveMsRef.current = 0;
        return;
      }
      const prev = readingAnchorRef.current;
      const elapsedSec = consumeActiveElapsedSec(now);
      const validReading =
        elapsedSec > 0 && elapsedSec <= MAX_READING_TIME_INTERVAL_SECONDS
          ? elapsedSec
          : 0;
      let commit: ReadingSpeedCommit | null = null;
      if (prev && currentAnchor) {
        const cmp = comparePdfAnchors(prev.anchor, currentAnchor);
        if (cmp !== 0) {
          commit = accumulateInterval(prev.anchor, currentAnchor, elapsedSec);
        } else if (
          elapsedSec > 0 &&
          elapsedSec <= MAX_SPEED_INTERVAL_SECONDS
        ) {
          const immediate = speedAccumulatorRef.current.add(0, elapsedSec);
          if (immediate) commit = immediate;
        }
        readingAnchorRef.current = {
          anchor: { ...currentAnchor },
          timestamp: now,
        };
      }
      const pending = speedAccumulatorRef.current.flush();
      commit = mergeSpeedCommits(commit, pending);
      void persistStat({
        speedCommit: commit,
        readingSeconds: validReading,
      });
    },
    [accumulateInterval, consumeActiveElapsedSec, hasCompletedInitialDisplayRef, persistStat],
  );

  const sampleTrailing = useCallback(
    (
      now: number,
      currentAnchor: PdfPointAnchor | null,
    ): { readingSeconds: number; commit: ReadingSpeedCommit | null } => {
      const prev = readingAnchorRef.current;
      const elapsedSec = consumeActiveElapsedSec(now);
      const readingSeconds =
        elapsedSec > 0 && elapsedSec <= MAX_READING_TIME_INTERVAL_SECONDS
          ? elapsedSec
          : 0;
      let commit: ReadingSpeedCommit | null = null;
      if (
        prev &&
        currentAnchor &&
        comparePdfAnchors(prev.anchor, currentAnchor) !== 0
      ) {
        commit = accumulateInterval(prev.anchor, currentAnchor, elapsedSec);
      } else if (
        prev &&
        currentAnchor &&
        elapsedSec > 0 &&
        elapsedSec <= MAX_SPEED_INTERVAL_SECONDS
      ) {
        const immediate = speedAccumulatorRef.current.add(0, elapsedSec);
        if (immediate) commit = immediate;
      }
      if (currentAnchor) {
        readingAnchorRef.current = {
          anchor: { ...currentAnchor },
          timestamp: now,
        };
      }
      return { readingSeconds, commit };
    },
    [accumulateInterval, consumeActiveElapsedSec],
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
      if (!overlayWasOpenRef.current) {
        const now = Date.now();
        const current =
          getCurrentAnchorRef.current?.() ??
          readingAnchorRef.current?.anchor ??
          null;
        flushBeforeOverlay(now, current);
      }
      pauseActiveReadingTimer();
    } else {
      resumeActiveReadingTimer();
    }
    overlayWasOpenRef.current = overlayOpen;
  }, [
    flushBeforeOverlay,
    overlayOpen,
    pauseActiveReadingTimer,
    resumeActiveReadingTimer,
  ]);

  useEffect(() => {
    return () => {
      clearJumpTimer();
    };
  }, [clearJumpTimer]);

  const flushForBackground = useCallback(async () => {
    if (!sessionRef.current || isClosingRef.current || !hasUserMovedRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    const now = Date.now();
    const current =
      getCurrentAnchorRef.current?.() ?? readingAnchorRef.current?.anchor ?? null;
    const trailing = sampleTrailing(now, current);
    const pending = speedAccumulatorRef.current.flush();
    const commit = mergeSpeedCommits(trailing.commit, pending);
    await persistStat({
      percentage: getCurrentPercentageRef.current(),
      speedCommit: commit,
      readingSeconds: trailing.readingSeconds,
    });
  }, [
    isClosingRef,
    pauseActiveReadingTimer,
    persistStat,
    sampleTrailing,
  ]);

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
  }, [
    flushForBackground,
    isClosingRef,
    pauseActiveReadingTimer,
    resumeActiveReadingTimer,
  ]);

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
    clearJumpTimer();
    pendingJumpRef.current = null;
    readingAnchorRef.current = null;
    furthestAnchorRef.current = null;
    speedAccumulatorRef.current.reset();
    accumulatedActiveMsRef.current = 0;
    hasUserMovedRef.current = false;
    visibleSinceRef.current = isReaderActive() ? Date.now() : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearJumpTimer]);

  useEffect(() => {
    resetReadingStats();
  }, [bookId, resetReadingStats]);

  const initReadingAnchor = useCallback(
    (anchor: PdfPointAnchor) => {
      const pending = speedAccumulatorRef.current.flush();
      if (pending) {
        void persistStat({ speedCommit: pending, readingSeconds: 0 });
      }
      speedAccumulatorRef.current.reset();
      clearJumpTimer();
      pendingJumpRef.current = null;
      const now = Date.now();
      readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
      furthestAnchorRef.current = { ...anchor };
      accumulatedActiveMsRef.current = 0;
      hasUserMovedRef.current = false;
      visibleSinceRef.current = isReaderActive() ? now : null;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [clearJumpTimer, persistStat],
  );

  const markReadingJump = useCallback(
    (targetAnchor: PdfPointAnchor) => {
      const now = Date.now();
      if (hasCompletedInitialDisplayRef.current && hasUserMovedRef.current) {
        const current =
          getCurrentAnchorRef.current?.() ??
          readingAnchorRef.current?.anchor ??
          null;
        const trailing = sampleTrailing(now, current);
        const pending = speedAccumulatorRef.current.flush();
        speedAccumulatorRef.current.reset();
        const commit = mergeSpeedCommits(trailing.commit, pending);
        void persistStat({
          speedCommit: commit,
          readingSeconds: trailing.readingSeconds,
        });
      } else {
        speedAccumulatorRef.current.reset();
      }
      clearJumpTimer();
      pendingJumpRef.current = {
        anchor: { ...targetAnchor },
        at: now,
      };
      readingAnchorRef.current = {
        anchor: { ...targetAnchor },
        timestamp: now,
      };
      furthestAnchorRef.current = { ...targetAnchor };
      accumulatedActiveMsRef.current = 0;
      visibleSinceRef.current = null;
      jumpTimerRef.current = setTimeout(() => {
        jumpTimerRef.current = null;
        if (!pendingJumpRef.current) return;
        pendingJumpRef.current = null;
        if (
          readingAnchorRef.current &&
          visibleSinceRef.current === null &&
          document.visibilityState === "visible" &&
          appActiveRef.current &&
          !overlayOpenRef.current &&
          !isClosingRef.current
        ) {
          visibleSinceRef.current = Date.now();
        }
      }, JUMP_IGNORE_WINDOW_MS);
    },
    [clearJumpTimer, hasCompletedInitialDisplayRef, persistStat, sampleTrailing],
  );

  const onPositionChange = useCallback(
    (
      anchor: PdfPointAnchor,
      percentage: number,
      options?: { isSyncJump?: boolean },
    ) => {
      const now = Date.now();
      if (!hasCompletedInitialDisplayRef.current) {
        readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
        furthestAnchorRef.current = { ...anchor };
        return;
      }
      if (options?.isSyncJump) {
        clearJumpTimer();
        pendingJumpRef.current = null;
        readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
        furthestAnchorRef.current = { ...anchor };
        accumulatedActiveMsRef.current = 0;
        visibleSinceRef.current = isReaderActive() ? now : null;
        return;
      }
      const pendingJump = pendingJumpRef.current;
      if (pendingJump) {
        const age = now - pendingJump.at;
        if (
          age <= JUMP_IGNORE_WINDOW_MS &&
          anchor.page !== pendingJump.anchor.page
        ) {
          readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
          accumulatedActiveMsRef.current = 0;
          return;
        }
        clearJumpTimer();
        pendingJumpRef.current = null;
        readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
        furthestAnchorRef.current = { ...anchor };
        accumulatedActiveMsRef.current = 0;
        hasUserMovedRef.current = true;
        if (
          age <= JUMP_IGNORE_WINDOW_MS &&
          visibleSinceRef.current === null &&
          isReaderActive()
        ) {
          visibleSinceRef.current = now;
        }
        void persistStat({ percentage });
        return;
      }
      if (overlayOpenRef.current) {
        readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
        accumulatedActiveMsRef.current = 0;
        return;
      }
      const prev = readingAnchorRef.current;
      if (!prev) {
        readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
        if (!furthestAnchorRef.current) {
          furthestAnchorRef.current = { ...anchor };
        }
        return;
      }
      const cmp = comparePdfAnchors(prev.anchor, anchor);
      if (cmp === 0) return;
      const elapsedSec = consumeActiveElapsedSec(now);
      readingAnchorRef.current = { anchor: { ...anchor }, timestamp: now };
      hasUserMovedRef.current = true;
      const readingSeconds =
        elapsedSec > 0 && elapsedSec <= MAX_READING_TIME_INTERVAL_SECONDS
          ? elapsedSec
          : 0;
      const speedCommit =
        cmp < 0 && elapsedSec > 0
          ? accumulateInterval(prev.anchor, anchor, elapsedSec)
          : null;
      void persistStat({
        percentage,
        speedCommit,
        readingSeconds,
      });
    },
    [
      accumulateInterval,
      clearJumpTimer,
      consumeActiveElapsedSec,
      hasCompletedInitialDisplayRef,
      persistStat,
    ],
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
    const now = Date.now();
    const current =
      getCurrentAnchorRef.current?.() ?? readingAnchorRef.current?.anchor ?? null;
    const trailing = sampleTrailing(now, current);
    const pending = speedAccumulatorRef.current.flush();
    const commit = mergeSpeedCommits(trailing.commit, pending);
    await persistStat({
      percentage: getCurrentPercentageRef.current(),
      speedCommit: commit,
      readingSeconds: trailing.readingSeconds,
    });
  }, [pauseActiveReadingTimer, persistStat, sampleTrailing]);

  return {
    hasUserMovedRef,
    initReadingAnchor,
    markReadingJump,
    onPositionChange,
    flushClosingPercentage,
    pauseActiveReadingTimer,
    resumeActiveReadingTimer,
    resetReadingStats,
  };
}
