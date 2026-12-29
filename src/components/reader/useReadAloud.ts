import { useRef, useState } from "react";
import localforage from "localforage";
import {
  TTS_SPEED_OPTIONS,
  TTS_SPEED_STORAGE_KEY,
  clearSentenceHighlight,
  extractChapterSentences,
  findSentenceIndexAtPoint,
  findStartingSentenceIndex,
  getSentenceViewportRects,
  highlightSentenceRange,
  scrollSentenceIntoView,
  type ReadAloudSentence,
  type ViewportRect,
} from "../../utils/readAloud";
import type { ReadingMode } from "./readerUtils";
import type { ShelfTheme } from "../../theme";
import { useTtsEngine, type TtsStage } from "./useTtsEngine";
import { useReadAloudEffects } from "./useReadAloudEffects";
import {
  ensureSentenceVisibleInPaginated as ensureSentenceVisibleInPaginatedImpl,
  getActiveReaderDoc as getActiveReaderDocImpl,
  isRangeNearViewport as isRangeNearViewportImpl,
} from "./readAloudDom";

export type { TtsStage } from "./useTtsEngine";

interface UseReadAloudParams {
  book: any;
  rendition: any;
  viewerRef: { readonly current: HTMLDivElement | null };
  activeContentsRef: { current: any };
  theme: ShelfTheme;
  fontSize: number;
  readingMode: ReadingMode;
  currentChapter: string;
  isClosingRef: { current: boolean };
  hasUserInputRef: { current: boolean };
  scrollAnimTargetRef: {
    current: {
      el: Element | Window;
      targetTop: number;
      setAt: number;
    } | null;
  };
  onOpenPlayer?: () => void;
}

export function useReadAloud({
  book,
  rendition,
  viewerRef,
  activeContentsRef,
  theme,
  fontSize,
  readingMode,
  currentChapter,
  isClosingRef,
  hasUserInputRef,
  scrollAnimTargetRef,
  onOpenPlayer,
}: UseReadAloudParams) {
  const [ttsBarOpen, setTtsBarOpen] = useState<boolean>(false);
  const [ttsIsPlaying, setTtsIsPlaying] = useState<boolean>(false);
  const [ttsStage, setTtsStage] = useState<TtsStage>("idle");
  const [ttsDownloadPercent, setTtsDownloadPercent] = useState<number | null>(
    null,
  );
  const [ttsSpeed, setTtsSpeed] = useState<number>(1);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [ttsHighlightVersion, setTtsHighlightVersion] = useState<number>(0);

  const bookRef = useRef<any>(book);
  const renditionRef = useRef<any>(rendition);
  const themeRef = useRef<ShelfTheme>(theme);
  const readingModeRef = useRef<ReadingMode>(readingMode);
  const onOpenPlayerRef = useRef<(() => void) | undefined>(onOpenPlayer);
  bookRef.current = book;
  renditionRef.current = rendition;
  themeRef.current = theme;
  readingModeRef.current = readingMode;
  onOpenPlayerRef.current = onOpenPlayer;

  const ttsSentencesRef = useRef<ReadAloudSentence[]>([]);
  const ttsDocRef = useRef<Document | null>(null);
  const ttsIndexRef = useRef<number>(0);
  const ttsChapterRunIdRef = useRef<number>(0);
  const ttsSpeedRef = useRef<number>(1);
  const ttsIsPlayingRef = useRef<boolean>(false);
  const ttsBarOpenRef = useRef<boolean>(false);
  const ttsUserChangedSpeedRef = useRef<boolean>(false);
  const ttsBookTitleRef = useRef<string>("");

  ttsSpeedRef.current = ttsSpeed;
  ttsIsPlayingRef.current = ttsIsPlaying;
  ttsBarOpenRef.current = ttsBarOpen;

  const {
    ttsWorkerRef,
    ttsAudioRef,
    ttsAudioUnlockedRef,
    ttsActiveBlobUrlRef,
    ttsSessionGenRef,
    ttsPrefetchMapRef,
    revokeTtsActiveBlobUrl,
    ensureTtsAudioElement,
    unlockTtsAudio,
    cancelPendingTtsWork,
    getOrPrefetchSentenceAudio,
  } = useTtsEngine({
    ttsIsPlayingRef,
    ttsSentencesRef,
    setTtsStage,
    setTtsDownloadPercent,
    setTtsIsPlaying,
    setTtsError,
  });

  const getActiveReaderDoc = (): Document | null =>
    getActiveReaderDocImpl(viewerRef.current, activeContentsRef.current);

  const ensureSentenceVisibleInPaginated = async (
    sentence: ReadAloudSentence | undefined,
    doc: Document | null,
  ) =>
    ensureSentenceVisibleInPaginatedImpl(sentence, doc, {
      readingMode: readingModeRef.current,
      viewerEl: viewerRef.current,
      rendition: renditionRef.current,
      activeContents: activeContentsRef.current,
      markUserInput: () => {
        hasUserInputRef.current = true;
      },
    });

  const isRangeNearViewport = (
    range: Range | null | undefined,
    doc: Document | null | undefined,
  ): boolean =>
    isRangeNearViewportImpl(
      range,
      doc,
      viewerRef.current,
      readingModeRef.current,
    );

  const prepareChapterSentences = (
    doc: Document,
    pickFromViewport: boolean,
  ): number => {
    const sentences = extractChapterSentences(doc);
    ttsDocRef.current = doc;
    ttsSentencesRef.current = sentences;
    ttsChapterRunIdRef.current += 1;
    ttsPrefetchMapRef.current.clear();

    const startIdx = pickFromViewport
      ? findStartingSentenceIndex(
          sentences,
          viewerRef.current,
          doc,
          readingModeRef.current,
        )
      : 0;
    ttsIndexRef.current = startIdx;
    return startIdx;
  };

  const pauseReadAloud = (clearChapterSentences = false) => {
    cancelPendingTtsWork();
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);

    if (clearChapterSentences) {
      clearSentenceHighlight(ttsDocRef.current);
      ttsSentencesRef.current = [];
      ttsDocRef.current = null;
      ttsIndexRef.current = 0;
      setTtsHighlightVersion((v) => v + 1);
    }
  };

  const closeReadAloud = () => {
    cancelPendingTtsWork();
    clearSentenceHighlight(ttsDocRef.current);
    ttsSentencesRef.current = [];
    ttsDocRef.current = null;
    ttsIndexRef.current = 0;
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);
    setTtsError(null);
    setTtsBarOpen(false);
    setTtsHighlightVersion((v) => v + 1);
  };

  const terminateTtsEngine = () => {
    cancelPendingTtsWork();
    clearSentenceHighlight(ttsDocRef.current);
    ttsSentencesRef.current = [];
    ttsDocRef.current = null;
    ttsIndexRef.current = 0;

    if (ttsWorkerRef.current) {
      ttsWorkerRef.current.terminate();
      ttsWorkerRef.current = null;
    }

    if (ttsAudioRef.current) {
      ttsAudioRef.current.onended = null;
      ttsAudioRef.current.onerror = null;
      ttsAudioRef.current.pause();
      ttsAudioRef.current.removeAttribute("src");
      ttsAudioRef.current = null;
    }
    ttsAudioUnlockedRef.current = false;
  };

  const resetReadAloud = () => {
    terminateTtsEngine();
    setTtsBarOpen(false);
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);
    setTtsError(null);
    setTtsHighlightVersion((v) => v + 1);
  };

  const refreshTtsHighlight = () => {
    if (!ttsBarOpenRef.current) return;
    const liveDoc = getActiveReaderDoc();
    if (!liveDoc) return;

    let doc = ttsDocRef.current;
    let sentence = ttsSentencesRef.current[ttsIndexRef.current];

    if (doc !== liveDoc || !doc?.defaultView || !doc.body?.isConnected) {
      const prevIdx = ttsIndexRef.current;
      const sentences = extractChapterSentences(liveDoc);
      if (sentences.length > 0) {
        ttsDocRef.current = liveDoc;
        ttsSentencesRef.current = sentences;
        ttsChapterRunIdRef.current += 1;
        ttsPrefetchMapRef.current.clear();
        const clampedIdx = Math.min(Math.max(0, prevIdx), sentences.length - 1);
        ttsIndexRef.current = clampedIdx;
        doc = liveDoc;
        sentence = sentences[clampedIdx];
      } else {
        return;
      }
    }

    if (!doc || !sentence) return;
    highlightSentenceRange(doc, sentence.range, themeRef.current);
    setTtsHighlightVersion((v) => v + 1);
  };

  const getActiveSentenceRects = (
    containerEl: HTMLElement | null,
  ): ViewportRect[] => {
    if (!ttsBarOpenRef.current || !containerEl) return [];
    const doc = ttsDocRef.current;
    const sentence = ttsSentencesRef.current[ttsIndexRef.current];
    if (!doc || !sentence || !doc.defaultView || !doc.body?.isConnected) {
      return [];
    }
    return getSentenceViewportRects(sentence.range, containerEl, doc);
  };

  const advanceToNextChapterForTts = async (
    prevDoc: Document | null,
    expectedGen: number,
  ): Promise<Document | null> => {
    const activeRendition = renditionRef.current;
    const activeBook = bookRef.current;
    if (!activeRendition || !activeBook) return null;

    const currentLoc = activeRendition.currentLocation?.() as any;
    const totalSpineItems = activeBook.spine?.spineItems?.length ?? 0;
    const currentSpineIndex = currentLoc?.start?.index;
    if (
      totalSpineItems > 0 &&
      typeof currentSpineIndex === "number" &&
      currentSpineIndex >= totalSpineItems - 1
    ) {
      return null;
    }

    hasUserInputRef.current = true;
    scrollAnimTargetRef.current = null;

    let settled = false;
    let cleanupWait: () => void = () => {};

    const renderedPromise = new Promise<Document | null>((resolve) => {
      const onRendered = (_section: unknown, contents: any) => {
        const doc =
          contents?.document ||
          viewerRef.current?.querySelector("iframe")?.contentDocument ||
          null;
        if (doc && doc !== prevDoc) {
          settled = true;
          cleanupWait?.();
          resolve(doc);
        }
      };

      const timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupWait?.();
          const fallbackDoc =
            viewerRef.current?.querySelector("iframe")?.contentDocument || null;
          resolve(fallbackDoc && fallbackDoc !== prevDoc ? fallbackDoc : null);
        }
      }, 2500);

      cleanupWait = () => {
        clearTimeout(timeoutId);
        activeRendition.off("rendered", onRendered);
      };

      activeRendition.on("rendered", onRendered);
    });

    try {
      await activeRendition.next();
      if (
        readingModeRef.current === "paginated" &&
        expectedGen === ttsSessionGenRef.current &&
        !isClosingRef.current
      ) {
        const afterLoc = activeRendition.currentLocation?.() as any;
        const afterDoc =
          viewerRef.current?.querySelector("iframe")?.contentDocument || null;
        if (
          afterDoc === prevDoc &&
          typeof currentSpineIndex === "number" &&
          afterLoc?.start?.index === currentSpineIndex
        ) {
          const nextSection = activeBook.spine?.get(currentSpineIndex + 1);
          if (nextSection?.href) {
            await activeRendition.display(nextSection.href);
          }
        }
      }
    } catch {
      cleanupWait?.();
      return null;
    }

    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      cleanupWait?.();
      return null;
    }

    const immediateDoc =
      viewerRef.current?.querySelector("iframe")?.contentDocument || null;
    if (immediateDoc && immediateDoc !== prevDoc && immediateDoc.body) {
      cleanupWait?.();
      return immediateDoc;
    }

    return renderedPromise;
  };

  const playSentenceAt = async (index: number, expectedGen: number) => {
    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      return;
    }

    if (index >= ttsSentencesRef.current.length) {
      clearSentenceHighlight(ttsDocRef.current);
      setTtsHighlightVersion((v) => v + 1);

      let nextDoc = await advanceToNextChapterForTts(
        ttsDocRef.current,
        expectedGen,
      );
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }

      let hops = 0;
      while (nextDoc && hops < 5) {
        await new Promise((r) => setTimeout(r, 80));
        if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
          return;
        }
        prepareChapterSentences(nextDoc, false);
        if (ttsSentencesRef.current.length > 0) {
          break;
        }
        hops += 1;
        nextDoc = await advanceToNextChapterForTts(nextDoc, expectedGen);
        if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
          return;
        }
      }

      if (!nextDoc || ttsSentencesRef.current.length === 0) {
        setTtsIsPlaying(false);
        setTtsStage("idle");
        setTtsDownloadPercent(null);
        return;
      }

      index = 0;
    }

    const sentence = ttsSentencesRef.current[index];
    if (!sentence) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    ttsIndexRef.current = index;
    const doc = ttsDocRef.current;
    const chapterRunId = ttsChapterRunIdRef.current;

    setTtsError(null);
    setTtsStage((prev) =>
      prev === "downloading" || prev === "loading" ? prev : "synthesizing",
    );

    const synthPromise = getOrPrefetchSentenceAudio(chapterRunId, index);
    if (!synthPromise) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    if (index + 1 < ttsSentencesRef.current.length) {
      void getOrPrefetchSentenceAudio(chapterRunId, index + 1)?.catch(() => {});
    }

    if (readingModeRef.current === "paginated") {
      await ensureSentenceVisibleInPaginated(sentence, doc);
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      highlightSentenceRange(doc, sentence.range, themeRef.current);
      setTtsHighlightVersion((v) => v + 1);
    } else {
      highlightSentenceRange(doc, sentence.range, themeRef.current);
      setTtsHighlightVersion((v) => v + 1);
      scrollSentenceIntoView(
        sentence.range,
        viewerRef.current,
        doc,
        readingModeRef.current,
      );
    }

    let wavBuffer: ArrayBuffer;
    try {
      wavBuffer = await synthPromise;
    } catch (err: unknown) {
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current ||
        (err instanceof Error && err.message === "CANCELLED")
      ) {
        return;
      }

      const message =
        err instanceof Error ? err.message : "Failed to generate voice audio.";
      const lower = message.toLowerCase();
      if (
        lower.includes("fetch") ||
        lower.includes("network") ||
        lower.includes("download") ||
        lower.includes("failed to load")
      ) {
        setTtsError("Could not download voice. Check your internet connection.");
      } else {
        setTtsError(`Read Aloud failed: ${message}`);
      }
      setTtsIsPlaying(false);
      setTtsStage("idle");
      setTtsDownloadPercent(null);
      return;
    }

    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      return;
    }

    const audio = ensureTtsAudioElement();
    revokeTtsActiveBlobUrl();
    const blobUrl = URL.createObjectURL(
      new Blob([wavBuffer], { type: "audio/wav" }),
    );
    ttsActiveBlobUrlRef.current = blobUrl;

    audio.onended = () => {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      revokeTtsActiveBlobUrl();
      void playSentenceAt(index + 1, expectedGen);
    };

    audio.onerror = () => {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      revokeTtsActiveBlobUrl();
      void playSentenceAt(index + 1, expectedGen);
    };

    audio.src = blobUrl;
    audio.defaultPlaybackRate = ttsSpeedRef.current;
    audio.playbackRate = ttsSpeedRef.current;

    try {
      setTtsStage("playing");
      setTtsDownloadPercent(null);
      await audio.play();
    } catch (err: unknown) {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Tap Play to resume audio."
          : "Audio playback was interrupted.";
      setTtsError(msg);
      setTtsIsPlaying(false);
      setTtsStage("idle");
    }
  };

  const jumpTtsToSentence = (targetIdx: number) => {
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsError(null);
    if (targetIdx < 0 || targetIdx >= ttsSentencesRef.current.length) {
      return;
    }
    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    setTtsIsPlaying(true);
    void playSentenceAt(targetIdx, gen);
  };

  const startOrResumeReadAloud = () => {
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsBarOpen(true);
    setTtsError(null);

    const activeDoc = getActiveReaderDoc();
    if (!activeDoc) {
      setTtsError("Chapter is still loading. Try again in a moment.");
      return;
    }

    let targetIndex = ttsIndexRef.current;
    const sameDoc = ttsDocRef.current === activeDoc;
    const hasSentences = ttsSentencesRef.current.length > 0;
    const currentSentence = hasSentences
      ? ttsSentencesRef.current[targetIndex]
      : undefined;

    if (
      !sameDoc ||
      !hasSentences ||
      !currentSentence ||
      !isRangeNearViewport(currentSentence.range, activeDoc)
    ) {
      targetIndex = prepareChapterSentences(activeDoc, true);
    }

    if (ttsSentencesRef.current.length === 0) {
      setTtsError("No readable text found in this section.");
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    setTtsIsPlaying(true);
    void playSentenceAt(targetIndex, gen);
  };

  const handleOpenReadAloud = () => {
    onOpenPlayerRef.current?.();
    if (ttsBarOpenRef.current && ttsIsPlayingRef.current) {
      return;
    }
    startOrResumeReadAloud();
  };

  const handleToggleTtsPlayPause = () => {
    if (ttsIsPlayingRef.current) {
      pauseReadAloud(false);
      return;
    }
    startOrResumeReadAloud();
  };

  const handleStepTtsSentence = (delta: -1 | 1) => {
    hasUserInputRef.current = true;
    const activeDoc = getActiveReaderDoc();
    if (!activeDoc) return;

    if (ttsDocRef.current !== activeDoc || ttsSentencesRef.current.length === 0) {
      prepareChapterSentences(activeDoc, true);
    }

    if (ttsSentencesRef.current.length === 0) return;

    const currentIdx = ttsIndexRef.current;
    const nextIdx = delta < 0 ? Math.max(0, currentIdx - 1) : currentIdx + 1;

    if (ttsIsPlayingRef.current) {
      unlockTtsAudio();
      cancelPendingTtsWork();
      void playSentenceAt(nextIdx, ttsSessionGenRef.current);
      return;
    }

    const clampedIdx = Math.min(
      Math.max(0, nextIdx),
      ttsSentencesRef.current.length - 1,
    );
    ttsIndexRef.current = clampedIdx;
    const sentence = ttsSentencesRef.current[clampedIdx];
    if (sentence) {
      void (async () => {
        if (readingModeRef.current === "paginated") {
          await ensureSentenceVisibleInPaginated(sentence, ttsDocRef.current);
          highlightSentenceRange(
            ttsDocRef.current,
            sentence.range,
            themeRef.current,
          );
          setTtsHighlightVersion((v) => v + 1);
        } else {
          highlightSentenceRange(
            ttsDocRef.current,
            sentence.range,
            themeRef.current,
          );
          setTtsHighlightVersion((v) => v + 1);
          scrollSentenceIntoView(
            sentence.range,
            viewerRef.current,
            ttsDocRef.current,
            readingModeRef.current,
          );
        }
      })();
    }
  };

  const cycleTtsSpeed = () => {
    ttsUserChangedSpeedRef.current = true;
    const idx = TTS_SPEED_OPTIONS.indexOf(
      ttsSpeed as (typeof TTS_SPEED_OPTIONS)[number],
    );
    const nextSpeed = TTS_SPEED_OPTIONS[(idx + 1) % TTS_SPEED_OPTIONS.length];
    setTtsSpeed(nextSpeed);
    ttsSpeedRef.current = nextSpeed;
    if (ttsAudioRef.current) {
      ttsAudioRef.current.defaultPlaybackRate = nextSpeed;
      ttsAudioRef.current.playbackRate = nextSpeed;
    }
    void localforage.setItem(TTS_SPEED_STORAGE_KEY, nextSpeed);
  };

  const jumpToSentenceAtPoint = (
    clickDoc: Document,
    clientX: number,
    clientY: number,
  ): boolean => {
    if (
      ttsDocRef.current !== clickDoc ||
      ttsSentencesRef.current.length === 0
    ) {
      prepareChapterSentences(clickDoc, false);
    }
    const clickedIdx = findSentenceIndexAtPoint(
      ttsSentencesRef.current,
      clickDoc,
      clientX,
      clientY,
    );
    if (clickedIdx !== -1) {
      jumpTtsToSentence(clickedIdx);
      return true;
    }
    return false;
  };

  const ttsToggleRef = useRef<() => void>(() => {});
  const ttsStepRef = useRef<(delta: -1 | 1) => void>(() => {});
  const ttsCloseRef = useRef<() => void>(() => {});
  const jumpToSentenceAtPointRef = useRef(jumpToSentenceAtPoint);

  ttsToggleRef.current = handleToggleTtsPlayPause;
  ttsStepRef.current = handleStepTtsSentence;
  ttsCloseRef.current = closeReadAloud;
  jumpToSentenceAtPointRef.current = jumpToSentenceAtPoint;

  useReadAloudEffects({
    ttsUserChangedSpeedRef,
    setTtsSpeed,
    ttsSpeedRef,
    ttsBarOpen,
    ttsDocRef,
    ttsSentencesRef,
    ttsIndexRef,
    theme,
    fontSize,
    setTtsHighlightVersion,
    ttsBookTitleRef,
    currentChapter,
    ttsIsPlaying,
    ttsIsPlayingRef,
    ttsToggleRef,
    ttsStepRef,
    ttsCloseRef,
    terminateTtsEngine,
  });

  return {
    ttsBarOpen,
    ttsIsPlaying,
    ttsStage,
    ttsDownloadPercent,
    ttsSpeed,
    ttsError,
    ttsHighlightVersion,
    setTtsError,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    ttsAudioUnlockedRef,
    ttsBookTitleRef,
    ttsToggleRef,
    ttsStepRef,
    jumpToSentenceAtPointRef,
    getActiveReaderDoc,
    getActiveSentenceRects,
    unlockTtsAudio,
    pauseReadAloud,
    closeReadAloud,
    resetReadAloud,
    refreshTtsHighlight,
    handleOpenReadAloud,
    handleToggleTtsPlayPause,
    handleStepTtsSentence,
    cycleTtsSpeed,
  };
}