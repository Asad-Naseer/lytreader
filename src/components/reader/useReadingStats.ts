import { useEffect, useRef } from "react";
import { EpubCFI } from "epubjs";
import { recordBookReadingStat } from "../../utils/sync";
import { onAppActiveChange } from "../../platform";
import { getPercentageForCfi } from "./readerDomUtils";
import {
  MAX_READING_TIME_INTERVAL_SECONDS,
  MAX_SPEED_INTERVAL_SECONDS,
  countWordsInText,
  createReadingSpeedAccumulator,
  isPlausibleReadingSpeed,
  mergeSpeedCommits,
  type ReadingSpeedCommit,
} from "./readingSpeed";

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
  explicitNavigationDepthRef: { readonly current: number };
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
  speedCommit: ReadingSpeedCommit | null;
}

const getSafeRange = (rendition: any, cfi: string): Range | null => {
  try {
    const range = rendition?.getRange?.(cfi);
    if (
      range &&
      range.startContainer &&
      range.startContainer.ownerDocument
    ) {
      return range as Range;
    }
  } catch {
    // Ignore transient CFI/range mismatches
  }
  return null;
};

const countWordsToDocEnd = (range: Range): number | null => {
  const doc = range.startContainer.ownerDocument;
  const root = doc?.body ?? doc?.documentElement;
  if (!doc || !root) return null;
  try {
    const span = doc.createRange();
    span.setStart(range.startContainer, range.startOffset);
    span.setEnd(root, root.childNodes.length);
    if (span.collapsed) return 0;
    return countWordsInText(span.toString());
  } catch {
    return null;
  }
};

const countWordsFromDocStart = (range: Range): number | null => {
  const doc = range.startContainer.ownerDocument;
  const root = doc?.body ?? doc?.documentElement;
  if (!doc || !root) return null;
  try {
    const span = doc.createRange();
    span.setStart(root, 0);
    span.setEnd(range.startContainer, range.startOffset);
    if (span.collapsed) return 0;
    return countWordsInText(span.toString());
  } catch {
    return null;
  }
};

const measureWordsBetweenCfi = (
  rendition: any,
  cfiHelper: any,
  fromCfi: string,
  toCfi: string,
  storedFromTail: number | null,
): { words: number; tailWordsForTo: number | null } => {
  const r1 = getSafeRange(rendition, fromCfi);
  const r2 = getSafeRange(rendition, toCfi);
  const tailWordsForTo = r2 ? countWordsToDocEnd(r2) : null;
  if (!r2) {
    return { words: 0, tailWordsForTo };
  }
  const sameDoc =
    r1 &&
    r1.startContainer.ownerDocument === r2.startContainer.ownerDocument;
  if (sameDoc && r1) {
    try {
      const doc = r1.startContainer.ownerDocument as Document;
      const span = doc.createRange();
      span.setStart(r1.startContainer, r1.startOffset);
      span.setEnd(r2.startContainer, r2.startOffset);
      if (span.collapsed) {
        return { words: 0, tailWordsForTo };
      }
      return {
        words: countWordsInText(span.toString()),
        tailWordsForTo,
      };
    } catch {
      return { words: 0, tailWordsForTo };
    }
  }
  // Cross-chapter relocation: the previous chapter's iframe may already be
  // gone, so count the previous anchor's stored tail to chapter end plus the
  // new chapter's head up to the new anchor.
  let fromTail: number | null = storedFromTail;
  if (fromTail === null) {
    if (r1) {
      fromTail = countWordsToDocEnd(r1);
    } else {
      try {
        const fromRange = rendition?.getRange?.(fromCfi) as Range | undefined;
        if (fromRange?.startContainer?.ownerDocument) {
          fromTail = countWordsToDocEnd(fromRange);
        }
      } catch {
        fromTail = null;
      }
    }
  }
  if (fromTail === null) {
    return { words: 0, tailWordsForTo };
  }
  const headTo = countWordsFromDocStart(r2);
  if (headTo === null) {
    return { words: 0, tailWordsForTo };
  }
  // cfiHelper is accepted for API symmetry with future ordering checks.
  void cfiHelper;
  return { words: fromTail + headTo, tailWordsForTo };
};

const computeTailWordsForCfi = (rendition: any, cfi: string): number | null => {
  const range = getSafeRange(rendition, cfi);
  if (!range) return null;
  return countWordsToDocEnd(range);
};

export function useReadingStats({
  bookId,
  book,
  rendition,
  overlayCfiRef,
  isClosingRef,
  hasCompletedInitialDisplayRef,
  isApplyingSyncProgressRef,
  hasUserInputRef,
  getCurrentCfi,
  explicitNavigationDepthRef,
}: UseReadingStatsParams) {
  const readingAnchorRef = useRef<{ cfi: string; timestamp: number } | null>(
    null,
  );
  const furthestCfiRef = useRef<string | null>(null);
  const prevTailWordsRef = useRef<number | null>(null);
  const speedAccumulatorRef = useRef(createReadingSpeedAccumulator());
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

  const persistStat = (params: {
    percentage?: number | null;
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
        ? params.percentage
        : undefined;
    const readingSeconds =
      typeof params.readingSeconds === "number" && params.readingSeconds > 0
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

  const accumulateTrailingProgress = (
    now: number,
    currentCfi: string | null,
  ): { readingSeconds: number; commit: ReadingSpeedCommit | null } => {
    const prev = readingAnchorRef.current;
    const elapsedRaw = consumeActiveElapsedSec(now);
    const readingSeconds =
      elapsedRaw > 0 && elapsedRaw <= MAX_READING_TIME_INTERVAL_SECONDS
        ? elapsedRaw
        : 0;
    let commit: ReadingSpeedCommit | null = null;
    if (!prev) {
      return { readingSeconds, commit };
    }
    let cfiHelper: any = null;
    try {
      cfiHelper = (rendition as any)?.epubcfi || new EpubCFI();
    } catch {
      cfiHelper = null;
    }
    const compareCfi = (a: string, b: string): number => {
      if (!cfiHelper) return 0;
      try {
        return cfiHelper.compare(a, b);
      } catch {
        return 0;
      }
    };
    const isBehindFurthest = (cfi: string) => {
      const furthest = furthestCfiRef.current;
      return Boolean(furthest && compareCfi(furthest, cfi) > 0);
    };

    if (!currentCfi || currentCfi === prev.cfi) {
      if (
        elapsedRaw > 0 &&
        elapsedRaw <= MAX_SPEED_INTERVAL_SECONDS &&
        !isBehindFurthest(prev.cfi)
      ) {
        const immediate = speedAccumulatorRef.current.add(0, elapsedRaw);
        if (immediate) commit = immediate;
      }
      readingAnchorRef.current = { cfi: prev.cfi, timestamp: now };
      return { readingSeconds, commit };
    }

    const isForward = compareCfi(currentCfi, prev.cfi) > 0;
    if (isForward) {
      let fromCfi = prev.cfi;
      let fromTail: number | null = prevTailWordsRef.current;
      const furthest = furthestCfiRef.current;
      if (furthest && compareCfi(furthest, prev.cfi) > 0) {
        // Advancing past previously counted content: only count words beyond
        // the furthest point already reached.
        fromCfi = furthest;
        fromTail = null;
      }
      const advancesPast = compareCfi(currentCfi, fromCfi) > 0;
      if (advancesPast) {
        if (elapsedRaw > 0 && elapsedRaw <= MAX_SPEED_INTERVAL_SECONDS) {
          const measured = measureWordsBetweenCfi(
            rendition,
            cfiHelper,
            fromCfi,
            currentCfi,
            fromTail,
          );
          prevTailWordsRef.current =
            measured.tailWordsForTo ??
            computeTailWordsForCfi(rendition, currentCfi);
          if (measured.words > 0) {
            if (isPlausibleReadingSpeed(measured.words, elapsedRaw)) {
              const immediate = speedAccumulatorRef.current.add(
                measured.words,
                elapsedRaw,
              );
              if (immediate) commit = immediate;
            } else {
              commit = speedAccumulatorRef.current.flush();
              speedAccumulatorRef.current.reset();
            }
          } else {
            const immediate = speedAccumulatorRef.current.add(0, elapsedRaw);
            if (immediate) commit = immediate;
          }
        } else if (elapsedRaw > MAX_SPEED_INTERVAL_SECONDS) {
          commit = speedAccumulatorRef.current.flush();
          speedAccumulatorRef.current.reset();
          prevTailWordsRef.current = computeTailWordsForCfi(
            rendition,
            currentCfi,
          );
        } else {
          prevTailWordsRef.current = computeTailWordsForCfi(
            rendition,
            currentCfi,
          );
        }
        if (
          !furthestCfiRef.current ||
          compareCfi(currentCfi, furthestCfiRef.current) > 0
        ) {
          furthestCfiRef.current = currentCfi;
        }
      } else {
        prevTailWordsRef.current = computeTailWordsForCfi(
          rendition,
          currentCfi,
        );
      }
    } else {
      prevTailWordsRef.current = computeTailWordsForCfi(rendition, currentCfi);
    }
    readingAnchorRef.current = { cfi: currentCfi, timestamp: now };
    return { readingSeconds, commit };
  };

  const flushTrailingReadingTimeBeforeOverlay = () => {
    const now = Date.now();
    if (hasCompletedInitialDisplayRef.current && hasUserMovedRef.current) {
      const prev = readingAnchorRef.current;
      const cfi = prev ? getCurrentCfi() || prev.cfi : null;
      const trailing = accumulateTrailingProgress(now, cfi);
      const pending = speedAccumulatorRef.current.flush();
      const commit = mergeSpeedCommits(trailing.commit, pending);
      void persistStat({
        speedCommit: commit,
        readingSeconds: trailing.readingSeconds,
      });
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
    const now = Date.now();
    const cfi =
      overlayCfiRef.current ||
      getCurrentCfi() ||
      readingAnchorRef.current?.cfi ||
      null;
    const trailing = accumulateTrailingProgress(now, cfi);
    const pending = speedAccumulatorRef.current.flush();
    const commit = mergeSpeedCommits(trailing.commit, pending);
    const finalPercent = getPercentageForCfi(book, cfi);
    await persistStat({
      percentage: finalPercent,
      speedCommit: commit,
      readingSeconds: trailing.readingSeconds,
    });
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
    furthestCfiRef.current = null;
    prevTailWordsRef.current = null;
    speedAccumulatorRef.current.reset();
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
    const pending = speedAccumulatorRef.current.flush();
    if (pending) {
      void persistStat({ speedCommit: pending, readingSeconds: 0 });
    }
    speedAccumulatorRef.current.reset();
    const now = Date.now();
    readingAnchorRef.current = { cfi: startCfi, timestamp: now };
    furthestCfiRef.current = startCfi;
    prevTailWordsRef.current = computeTailWordsForCfi(rendition, startCfi);
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      isReaderVisible() && overlayCfiRef.current === null ? now : null;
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
    let speedCommit: ReadingSpeedCommit | null = null;

    const prevAnchor = readingAnchorRef.current;
    const isRestoringInitial =
      restoreIgnoreCfiRef.current !== null &&
      newCfi === restoreIgnoreCfiRef.current;

    if (isCompletedInitial && !isOverlayOpen && !isSyncJump) {
      if (!hasUserInputRef.current || !prevAnchor) {
        readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        furthestCfiRef.current = newCfi;
        prevTailWordsRef.current = computeTailWordsForCfi(
          newRendition,
          newCfi,
        );
      } else if (newCfi === prevAnchor.cfi) {
        if (skipNextReadingTrackRef.current) {
          skipNextReadingTrackRef.current = false;
        }
        if (isRestoringInitial) {
          restoreIgnoreCfiRef.current = null;
        }
        readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        if (!furthestCfiRef.current) furthestCfiRef.current = newCfi;
      } else {
        const explicitNav = explicitNavigationDepthRef.current > 0;
        const isJump =
          skipNextReadingTrackRef.current ||
          explicitNav ||
          isRestoringInitial;
        if (isJump) {
          const elapsedRaw = consumeActiveElapsedSec(now);
          readingSecondsDelta =
            elapsedRaw > 0 && elapsedRaw <= MAX_READING_TIME_INTERVAL_SECONDS
              ? elapsedRaw
              : 0;
          if (skipNextReadingTrackRef.current) {
            skipNextReadingTrackRef.current = false;
          }
          if (isRestoringInitial) {
            restoreIgnoreCfiRef.current = null;
          }
          speedCommit = speedAccumulatorRef.current.flush();
          speedAccumulatorRef.current.reset();
          didUserReadMove = false;
          didUserNavigate =
            !isRestoringInitial &&
            newCfi !== prevAnchor.cfi &&
            !isSyncJump;
          if (didUserNavigate) {
            hasUserMovedRef.current = true;
            restoreIgnoreCfiRef.current = null;
          }
          readingAnchorRef.current = { cfi: newCfi, timestamp: now };
          furthestCfiRef.current = newCfi;
          prevTailWordsRef.current = computeTailWordsForCfi(
            newRendition,
            newCfi,
          );
        } else {
          didUserReadMove = newCfi !== prevAnchor.cfi;
          didUserNavigate = !isRestoringInitial && didUserReadMove;
          if (isRestoringInitial) {
            restoreIgnoreCfiRef.current = null;
          }
          let cfiHelper: any = null;
          let isForward = false;
          try {
            cfiHelper = (newRendition as any).epubcfi || new EpubCFI();
            isForward = cfiHelper.compare(newCfi, prevAnchor.cfi) > 0;
          } catch {
            isForward = false;
          }
          const elapsedRaw = consumeActiveElapsedSec(now);
          let advancesPast = isForward;
          let fromCfi = prevAnchor.cfi;
          let fromTail = prevTailWordsRef.current;
          if (isForward) {
            const furthest = furthestCfiRef.current;
            if (furthest && cfiHelper) {
              try {
                if (cfiHelper.compare(furthest, prevAnchor.cfi) > 0) {
                  fromCfi = furthest;
                  fromTail = null;
                }
                advancesPast = cfiHelper.compare(newCfi, fromCfi) > 0;
              } catch {
                advancesPast = fromCfi === prevAnchor.cfi;
              }
            }
          }

          if (isForward && advancesPast) {
            if (
              elapsedRaw > 0 &&
              elapsedRaw <= MAX_SPEED_INTERVAL_SECONDS
            ) {
              const measured = measureWordsBetweenCfi(
                newRendition,
                cfiHelper,
                fromCfi,
                newCfi,
                fromTail,
              );
              prevTailWordsRef.current =
                measured.tailWordsForTo ??
                computeTailWordsForCfi(newRendition, newCfi);
              if (measured.words > 0) {
                wordsDelta = measured.words;
                if (!isPlausibleReadingSpeed(measured.words, elapsedRaw)) {
                  speedCommit = speedAccumulatorRef.current.flush();
                  speedAccumulatorRef.current.reset();
                  wordsDelta = 0;
                } else {
                  activeSecondsDelta = elapsedRaw;
                  const immediate = speedAccumulatorRef.current.add(
                    measured.words,
                    elapsedRaw,
                  );
                  if (immediate) {
                    speedCommit = immediate;
                    wordsDelta = immediate.words;
                    activeSecondsDelta = immediate.seconds;
                  }
                }
              } else {
                speedAccumulatorRef.current.add(0, elapsedRaw);
              }
            } else if (elapsedRaw > MAX_SPEED_INTERVAL_SECONDS) {
              speedCommit = speedAccumulatorRef.current.flush();
              speedAccumulatorRef.current.reset();
              prevTailWordsRef.current = computeTailWordsForCfi(
                newRendition,
                newCfi,
              );
            } else {
              prevTailWordsRef.current = computeTailWordsForCfi(
                newRendition,
                newCfi,
              );
            }
            if (
              !furthestCfiRef.current ||
              cfiHelper?.compare(newCfi, furthestCfiRef.current) > 0
            ) {
              furthestCfiRef.current = newCfi;
            }
          } else {
            prevTailWordsRef.current = computeTailWordsForCfi(
              newRendition,
              newCfi,
            );
          }

          readingSecondsDelta =
            elapsedRaw > 0 &&
            elapsedRaw <= MAX_READING_TIME_INTERVAL_SECONDS &&
            (didUserReadMove || didUserNavigate)
              ? elapsedRaw
              : 0;
          if (didUserNavigate || wordsDelta > 0) {
            restoreIgnoreCfiRef.current = null;
            hasUserMovedRef.current = true;
          }
          readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        }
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
      speedCommit,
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
      readingSecondsDelta,
      didUserReadMove,
      didUserNavigate,
      speedCommit,
    } = captured;

    const shouldRecordPercentage =
      !isClosingRef.current &&
      !isSyncJump &&
      relocationId === latestRelocationIdRef.current &&
      validPercent !== null &&
      !isOverlayOpen &&
      (didUserReadMove || didUserNavigate);
    const shouldRecordSpeed =
      !isSyncJump &&
      Boolean(speedCommit && speedCommit.words > 0 && speedCommit.seconds > 0);
    const shouldRecordReadingTime =
      !isSyncJump && readingSecondsDelta > 0 && !isOverlayOpen;

    if (
      isCompletedInitial &&
      (shouldRecordPercentage || shouldRecordSpeed || shouldRecordReadingTime)
    ) {
      void recordBookReadingStat(bookId, {
        ...(shouldRecordPercentage && validPercent !== null
          ? { percentage: validPercent }
          : {}),
        ...(shouldRecordSpeed && speedCommit
          ? { addedWords: speedCommit.words, addedSeconds: speedCommit.seconds }
          : {}),
        ...(shouldRecordSpeed || shouldRecordReadingTime
          ? {
              addedReadingSeconds: shouldRecordReadingTime
                ? readingSecondsDelta
                : 0,
            }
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
