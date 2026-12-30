import { useEffect, useMemo, useRef, useState } from "react";
import localforage from "localforage";
import type { RefObject } from "react";
import {
  TTS_SPEED_OPTIONS,
  TTS_SPEED_STORAGE_KEY,
  type ViewportRect,
} from "../../../utils/readAloud";
import {
  READ_ALOUD_HIGHLIGHT_COLORS,
  type ShelfTheme,
} from "../../../theme";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { ReadingMode } from "../readerUtils";
import { useTtsEngine, type TtsStage } from "../useTtsEngine";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import { getPdfPageRectForOffsets } from "./pdfPageRuntime";
import {
  extractPdfPageSentences,
  getPdfAnchorFromPoint,
  pdfTextEndsMidSentence,
  type PdfReadAloudSentence,
} from "./pdfSelectionUtils";
import { normalizeSelectionRects } from "../selectionGeometry";

interface UsePdfReadAloudParams {
  session: PdfSession | null;
  numPages: number;
  registry: PdfPageRegistry;
  viewerRef: RefObject<HTMLDivElement | null>;
  theme: ShelfTheme;
  readingMode: ReadingMode;
  bookTitle: string;
  isClosingRef: RefObject<boolean>;
  hasUserInputRef: RefObject<boolean>;
  extractedText?: boolean;
  getCurrentAnchor: () => PdfPointAnchor;
  getCurrentChapter: () => string;
  goToAnchor: (
    anchor: PdfPointAnchor,
    opts?: { keepVisible?: boolean },
  ) => Promise<void>;
}

export interface PdfTtsHighlight {
  page: number;
  start: number;
  end: number;
  background: string;
  border: string;
}

export function usePdfReadAloud({
  session,
  numPages,
  registry,
  viewerRef,
  theme,
  readingMode,
  bookTitle,
  isClosingRef,
  hasUserInputRef,
  extractedText = false,
  getCurrentAnchor,
  getCurrentChapter,
  goToAnchor,
}: UsePdfReadAloudParams) {
  const [ttsBarOpen, setTtsBarOpen] = useState(false);
  const [ttsIsPlaying, setTtsIsPlaying] = useState(false);
  const [ttsStage, setTtsStage] = useState<TtsStage>("idle");
  const [ttsDownloadPercent, setTtsDownloadPercent] = useState<number | null>(
    null,
  );
  const [ttsSpeed, setTtsSpeed] = useState<number>(1);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [ttsHighlightVersion, setTtsHighlightVersion] = useState(0);
  const [activeSentence, setActiveSentence] = useState<{
    page: number;
    start: number;
    end: number;
  } | null>(null);

  const themeRef = useRef(theme);
  themeRef.current = theme;
  const readingModeRef = useRef(readingMode);
  readingModeRef.current = readingMode;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const numPagesRef = useRef(numPages);
  numPagesRef.current = numPages;
  const extractedTextRef = useRef(extractedText);
  extractedTextRef.current = extractedText;
  const getCurrentAnchorRef = useRef(getCurrentAnchor);
  getCurrentAnchorRef.current = getCurrentAnchor;
  const goToAnchorRef = useRef(goToAnchor);
  goToAnchorRef.current = goToAnchor;
  const bookTitleRef = useRef(bookTitle);
  bookTitleRef.current = bookTitle;
  const getCurrentChapterRef = useRef(getCurrentChapter);
  getCurrentChapterRef.current = getCurrentChapter;

  const ttsBarOpenRef = useRef(false);
  ttsBarOpenRef.current = ttsBarOpen;
  const ttsIsPlayingRef = useRef(false);
  ttsIsPlayingRef.current = ttsIsPlaying;
  const ttsSpeedRef = useRef(1);
  ttsSpeedRef.current = ttsSpeed;
  const ttsUserChangedSpeedRef = useRef(false);

  const sentencesRef = useRef<PdfReadAloudSentence[]>([]);
  const indexRef = useRef(0);
  const pageRef = useRef(1);
  const runIdRef = useRef(0);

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
    ttsSentencesRef: sentencesRef,
    setTtsStage,
    setTtsDownloadPercent,
    setTtsIsPlaying,
    setTtsError,
  });

  // Load saved speed
  useEffect(() => {
    let cancelled = false;
    void localforage
      .getItem<number>(TTS_SPEED_STORAGE_KEY)
      .then((saved) => {
        if (
          !cancelled &&
          !ttsUserChangedSpeedRef.current &&
          typeof saved === "number" &&
          (TTS_SPEED_OPTIONS as readonly number[]).includes(saved)
        ) {
          ttsSpeedRef.current = saved;
          setTtsSpeed(saved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset when the document changes
  useEffect(() => {
    return () => {
      cancelPendingTtsWork();
      sentencesRef.current = [];
      indexRef.current = 0;
      setActiveSentence(null);
      setTtsIsPlaying(false);
      setTtsStage("idle");
      setTtsDownloadPercent(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // Clear highlight when bar closes
  useEffect(() => {
    if (!ttsBarOpen) {
      setActiveSentence(null);
    }
  }, [ttsBarOpen]);

  // Bump highlight version when theme changes / sentence changes
  useEffect(() => {
    setTtsHighlightVersion((v) => v + 1);
  }, [theme, activeSentence, readingMode]);

  const ttsHighlight = useMemo<PdfTtsHighlight | null>(() => {
    if (!activeSentence) return null;
    const colors =
      READ_ALOUD_HIGHLIGHT_COLORS[theme] ??
      READ_ALOUD_HIGHLIGHT_COLORS.light;
    return {
      page: activeSentence.page,
      start: activeSentence.start,
      end: activeSentence.end,
      background: colors.background,
      border: colors.border,
    };
  }, [activeSentence, theme]);

  const waitForRuntime = async (page: number, timeoutMs = 900) => {
    const existing = registry.get(page);
    if (existing) return existing;
    return new Promise<ReturnType<PdfPageRegistry["get"]>>((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        unsubscribe?.();
        clearTimeout(timer);
        resolve(registry.get(page));
      };
      unsubscribe = registry.subscribe(() => {
        if (registry.get(page)) finish();
      });
      const timer = setTimeout(finish, timeoutMs);
    });
  };

  const ensureSentenceVisible = async (sentence: PdfReadAloudSentence) => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    if (readingModeRef.current === "paginated") {
      await goToAnchorRef.current(
        {
          page: sentence.page,
          offset: sentence.start,
        },
        { keepVisible: true },
      );
      return;
    }
    const runtime = await waitForRuntime(sentence.page, 700);
    const viewer = viewerRef.current;
    if (!runtime || !viewer) return;
    const rect = getPdfPageRelativeRectsForSentence(runtime, sentence);
    if (rect.length === 0) return;
    const viewerRect = viewer.getBoundingClientRect();
    const first = rect[rect.length - 1];
    const topInView = first.top - viewerRect.top;
    const bottomInView = first.bottom - viewerRect.top;
    if (topInView < 48 || bottomInView > viewer.clientHeight * 0.78) {
      const delta = topInView - viewer.clientHeight * 0.28;
      const maxTop = Math.max(0, viewer.scrollHeight - viewer.clientHeight);
      viewer.scrollTo({
        top: Math.max(0, Math.min(maxTop, viewer.scrollTop + delta)),
        behavior: "smooth",
      });
    }
  };

  const clearPageSentences = () => {
    sentencesRef.current = [];
    indexRef.current = 0;
    runIdRef.current += 1;
    ttsPrefetchMapRef.current.clear();
  };

  const pauseReadAloud = (clearChapterSentences = false) => {
    cancelPendingTtsWork();
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);
    if (clearChapterSentences) {
      clearPageSentences();
      setActiveSentence(null);
      setTtsHighlightVersion((v) => v + 1);
    }
  };

  const closeReadAloud = () => {
    cancelPendingTtsWork();
    clearPageSentences();
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);
    setTtsError(null);
    setTtsBarOpen(false);
    setActiveSentence(null);
    setTtsHighlightVersion((v) => v + 1);
  };

  const terminateTtsEngine = () => {
    cancelPendingTtsWork();
    clearPageSentences();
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
    setActiveSentence(null);
    setTtsHighlightVersion((v) => v + 1);
  };

  const loadSentencesForPage = async (
    page: number,
    expectedGen: number,
  ): Promise<PdfReadAloudSentence[] | null> => {
    const activeSession = sessionRef.current;
    if (!activeSession) return null;
    try {
      const model = await activeSession.getPageText(page);
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return null;
      }
      const sentences = extractPdfPageSentences(model);
      sentencesRef.current = sentences;
      pageRef.current = page;
      runIdRef.current += 1;
      ttsPrefetchMapRef.current.clear();
      return sentences;
    } catch {
      return null;
    }
  };

  const advanceToNextPage = async (
    expectedGen: number,
  ): Promise<boolean> => {
    const activeSession = sessionRef.current;
    if (!activeSession) return false;
    let page = pageRef.current + 1;
    let hops = 0;
    while (page <= (numPagesRef.current || activeSession.numPages) && hops < 8) {
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
        return false;
      }
      const sentences = await loadSentencesForPage(page, expectedGen);
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return false;
      }
      if (sentences && sentences.length > 0) {
        indexRef.current = 0;
        hasUserInputRef.current = true;
        await goToAnchorRef.current({
          page,
          offset: sentences[0].start,
        });
        return true;
      }
      page += 1;
      hops += 1;
    }
    return false;
  };

  const playSentenceAt = async (index: number, expectedGen: number) => {
    if (
      expectedGen !== ttsSessionGenRef.current ||
      isClosingRef.current ||
      !ttsBarOpenRef.current
    ) {
      return;
    }
    if (index >= sentencesRef.current.length) {
      setActiveSentence(null);
      setTtsHighlightVersion((v) => v + 1);
      const advanced = await advanceToNextPage(expectedGen);
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
        return;
      }
      if (!advanced || sentencesRef.current.length === 0) {
        setTtsIsPlaying(false);
        setTtsStage("idle");
        setTtsDownloadPercent(null);
        return;
      }
      index = 0;
    }
    if (index < 0) index = 0;
    const sentence = sentencesRef.current[index];
    if (!sentence) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }
    indexRef.current = index;
    const page = pageRef.current;
    const runId = runIdRef.current;

    setTtsError(null);
    setTtsStage((prev) =>
      prev === "downloading" || prev === "loading" ? prev : "synthesizing",
    );
    const synthPromise = getOrPrefetchSentenceAudio(runId, index);
    if (!synthPromise) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }
    if (index + 1 < sentencesRef.current.length) {
      void getOrPrefetchSentenceAudio(runId, index + 1)?.catch(() => {});
    }

    setActiveSentence({ page, start: sentence.start, end: sentence.end });
    if (readingModeRef.current === "paginated") {
      await goToAnchorRef.current(
        { page, offset: sentence.start },
        { keepVisible: true },
      );
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
        return;
      }
    } else {
      await ensureSentenceVisible(sentence);
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
        return;
      }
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

    if (
      expectedGen !== ttsSessionGenRef.current ||
      isClosingRef.current ||
      !ttsBarOpenRef.current
    ) {
      return;
    }

    const audio = ensureTtsAudioElement();
    revokeTtsActiveBlobUrl();
    const blobUrl = URL.createObjectURL(
      new Blob([wavBuffer], { type: "audio/wav" }),
    );
    ttsActiveBlobUrlRef.current = blobUrl;
    audio.onended = () => {
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
        return;
      }
      revokeTtsActiveBlobUrl();
      void playSentenceAt(index + 1, expectedGen);
    };
    audio.onerror = () => {
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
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
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current
      ) {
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

  const findExtractedPageSentenceStart = async (): Promise<{
    page: number;
    sentences: PdfReadAloudSentence[];
    targetIndex: number;
  } | null> => {
    const viewer = viewerRef.current;
    if (!viewer) return null;
    const viewerRect = viewer.getBoundingClientRect();
    if (viewerRect.width <= 2 || viewerRect.height <= 2) return null;
    const continuationCache = new Map<number, boolean>();
    const pageContinuesFromPrevious = async (
      page: number,
    ): Promise<boolean> => {
      if (page <= 1) return false;
      const cached = continuationCache.get(page);
      if (cached !== undefined) return cached;
      const previousModel = await sessionRef.current
        ?.getPageText(page - 1)
        .catch(() => null);
      const continues = previousModel
        ? pdfTextEndsMidSentence(previousModel.flatText)
        : false;
      continuationCache.set(page, continues);
      return continues;
    };
    const runtimes = registry
      .values()
      .filter((runtime) => {
        if (!runtime.pageEl?.isConnected) return false;
        const rect = runtime.pageEl.getBoundingClientRect();
        return (
          rect.right > viewerRect.left - 1 &&
          rect.left < viewerRect.right + 1 &&
          rect.bottom > viewerRect.top - 1 &&
          rect.top < viewerRect.bottom + 1
        );
      })
      .sort((a, b) => a.pageNumber - b.pageNumber);
    for (const runtime of runtimes) {
      const chars = runtime.textModel.chars;
      if (chars <= 0) continue;
      const sentences = extractPdfPageSentences(runtime.textModel);
      if (sentences.length === 0) continue;
      const skipLeadingContinuation = await pageContinuesFromPrevious(
        runtime.pageNumber,
      );
      if (!ttsBarOpenRef.current || isClosingRef.current) return null;
      for (
        let index = skipLeadingContinuation ? 1 : 0;
        index < sentences.length;
        index++
      ) {
        const start = Math.max(
          0,
          Math.min(chars - 1, Math.floor(sentences[index].start)),
        );
        const rect = getPdfPageRectForOffsets(
          runtime,
          start,
          Math.min(chars, start + 1),
        )[0];
        if (!rect || rect.width <= 0.5 || rect.height <= 0.5) continue;
        const startsOnExtractedPage =
          rect.right > viewerRect.left + 1 &&
          rect.left < viewerRect.right - 1 &&
          rect.bottom > viewerRect.top + 1 &&
          rect.top < viewerRect.bottom - 1;
        if (startsOnExtractedPage) {
          return {
            page: runtime.pageNumber,
            sentences,
            targetIndex: index,
          };
        }
      }
    }
    return null;
  };

  const startOrResumeReadAloud = async () => {
    if (!sessionRef.current) return;
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsBarOpen(true);
    ttsBarOpenRef.current = true;
    setTtsError(null);
    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    const runId = runIdRef.current;
    void runId;

    // Resume existing page sentences if still on the same page
    const anchor = getCurrentAnchorRef.current();
    const existingPage = pageRef.current;
    if (
      sentencesRef.current.length > 0 &&
      existingPage === anchor.page &&
      indexRef.current >= 0 &&
      indexRef.current < sentencesRef.current.length
    ) {
      const sentence = sentencesRef.current[indexRef.current];
      if (sentence && anchor.offset < sentence.end) {
        setTtsIsPlaying(true);
        void playSentenceAt(indexRef.current, gen);
        return;
      }
    }

    let page = Math.max(1, Math.min(numPagesRef.current || 1, anchor.page));
    let sentences: PdfReadAloudSentence[] | null = null;
    let targetIndex = 0;
    const extractedPaginated =
      extractedTextRef.current && readingModeRef.current === "paginated";
    if (extractedPaginated) {
      const located = await findExtractedPageSentenceStart();
      if (!ttsBarOpenRef.current || isClosingRef.current) return;
      if (located) {
        page = located.page;
        sentences = located.sentences;
        targetIndex = located.targetIndex;
        sentencesRef.current = sentences;
        pageRef.current = page;
        runIdRef.current += 1;
        ttsPrefetchMapRef.current.clear();
      }
    }
    if (!sentences) {
      sentences = await loadSentencesForPage(page, gen);
      if (gen !== ttsSessionGenRef.current || isClosingRef.current) return;
      // Skip forward over image-only pages
      let hops = 0;
      while ((!sentences || sentences.length === 0) && page < numPagesRef.current && hops < 8) {
        page += 1;
        hops += 1;
        sentences = await loadSentencesForPage(page, gen);
        if (gen !== ttsSessionGenRef.current || isClosingRef.current) return;
      }
      if (!sentences || sentences.length === 0) {
        setTtsError("No readable text found in this PDF.");
        setTtsIsPlaying(false);
        setTtsStage("idle");
        return;
      }
      if (
        !extractedTextRef.current &&
        readingModeRef.current === "paginated"
      ) {
        // Pure PDF pages: start from the first sentence that starts on the
        // current PDF page. Skip a leading continuation fragment whose
        // sentence began on the previous page.
        targetIndex = 0;
        if (sentences.length > 1 && page > 1) {
          const previousModel = await sessionRef.current
            ?.getPageText(page - 1)
            .catch(() => null);
          if (gen !== ttsSessionGenRef.current || isClosingRef.current) return;
          if (previousModel && pdfTextEndsMidSentence(previousModel.flatText)) {
            targetIndex = 1;
          }
        }
      } else if (page === anchor.page && anchor.offset > 0) {
        const found = sentences.findIndex((s) => s.end > anchor.offset);
        targetIndex = found >= 0 ? found : sentences.length - 1;
      }
    }
    if (!sentences || sentences.length === 0) {
      setTtsError("No readable text found in this PDF.");
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }
    if (page !== anchor.page) {
      hasUserInputRef.current = true;
      await goToAnchorRef.current(
        { page, offset: sentences[targetIndex].start },
        { keepVisible: true },
      );
      if (gen !== ttsSessionGenRef.current || isClosingRef.current) return;
    }
    setTtsIsPlaying(true);
    void playSentenceAt(targetIndex, gen);
  };

  const handleOpenReadAloud = () => {
    if (ttsBarOpenRef.current && ttsIsPlayingRef.current) return;
    void startOrResumeReadAloud();
  };

  const handleToggleTtsPlayPause = () => {
    if (ttsIsPlayingRef.current) {
      pauseReadAloud(false);
      return;
    }
    void startOrResumeReadAloud();
  };

  const jumpToSentence = (targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= sentencesRef.current.length) return;
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsError(null);
    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    setTtsIsPlaying(true);
    void playSentenceAt(targetIdx, gen);
  };

  const handleStepTtsSentence = (delta: -1 | 1) => {
    hasUserInputRef.current = true;
    if (sentencesRef.current.length === 0) return;
    const currentIdx = indexRef.current;
    const nextIdx = Math.min(
      Math.max(0, currentIdx + delta),
      sentencesRef.current.length - 1,
    );
    if (ttsIsPlayingRef.current) {
      if (delta > 0 && currentIdx + 1 >= sentencesRef.current.length) {
        cancelPendingTtsWork();
        const gen = ttsSessionGenRef.current;
        void playSentenceAt(sentencesRef.current.length, gen);
        return;
      }
      unlockTtsAudio();
      cancelPendingTtsWork();
      const gen = ttsSessionGenRef.current;
      void playSentenceAt(nextIdx, gen);
      return;
    }
    indexRef.current = nextIdx;
    const sentence = sentencesRef.current[nextIdx];
    if (!sentence) return;
    setActiveSentence({
      page: pageRef.current,
      start: sentence.start,
      end: sentence.end,
    });
    setTtsHighlightVersion((v) => v + 1);
    if (readingModeRef.current === "paginated") {
      void goToAnchorRef.current(
        {
          page: pageRef.current,
          offset: sentence.start,
        },
        { keepVisible: true },
      );
    } else {
      void ensureSentenceVisible(sentence);
    }
  };

  const cycleTtsSpeed = () => {
    ttsUserChangedSpeedRef.current = true;
    const idx = TTS_SPEED_OPTIONS.indexOf(
      ttsSpeed as (typeof TTS_SPEED_OPTIONS)[number],
    );
    const nextSpeed = TTS_SPEED_OPTIONS[(idx + 1) % TTS_SPEED_OPTIONS.length];
    ttsSpeedRef.current = nextSpeed;
    setTtsSpeed(nextSpeed);
    if (ttsAudioRef.current) {
      ttsAudioRef.current.defaultPlaybackRate = nextSpeed;
      ttsAudioRef.current.playbackRate = nextSpeed;
    }
    void localforage.setItem(TTS_SPEED_STORAGE_KEY, nextSpeed);
  };

  const jumpToSentenceAtPoint = (clientX: number, clientY: number): boolean => {
    if (!ttsBarOpenRef.current) return false;
    const hit = getPdfAnchorFromPoint(registry, clientX, clientY);
    if (!hit) return false;
    if (hit.anchor.page !== pageRef.current) return false;
    if (sentencesRef.current.length === 0) return false;
    let targetIdx = sentencesRef.current.findIndex(
      (s) => hit.anchor.offset >= s.start && hit.anchor.offset < s.end,
    );
    if (targetIdx < 0) {
      let bestDist = Infinity;
      sentencesRef.current.forEach((s, index) => {
        const dist =
          hit.anchor.offset < s.start
            ? s.start - hit.anchor.offset
            : hit.anchor.offset - s.end;
        if (dist < bestDist) {
          bestDist = dist;
          targetIdx = index;
        }
      });
    }
    if (targetIdx < 0) return false;
    jumpToSentence(targetIdx);
    return true;
  };

  const getActiveSentenceRects = (
    containerEl: HTMLElement | null,
  ): ViewportRect[] => {
    if (!activeSentence || !containerEl) return [];
    const runtime = registry.get(activeSentence.page);
    if (!runtime) return [];
    const containerRect = containerEl.getBoundingClientRect();
    const raw = getPdfPageRectForOffsets(
      runtime,
      activeSentence.start,
      activeSentence.end,
    );
    const relRects = raw.map((rect) => ({
      left: rect.left - containerRect.left,
      top: rect.top - containerRect.top,
      width: rect.width,
      height: rect.height,
    }));
    const merged = normalizeSelectionRects(relRects);
    const out: ViewportRect[] = [];
    for (const r of merged) {
      const right = r.left + r.width;
      const bottom = r.top + r.height;
      if (
        right > 0 &&
        r.left < containerRect.width &&
        bottom > 0 &&
        r.top < containerRect.height
      ) {
        out.push({ left: r.left, top: r.top, right, bottom });
      }
    }
    return out;
  };

  // Keep MediaSession metadata synced
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    if (!ttsBarOpen) {
      try {
        navigator.mediaSession.playbackState = "none";
        navigator.mediaSession.setActionHandler("play", null);
        navigator.mediaSession.setActionHandler("pause", null);
        navigator.mediaSession.setActionHandler("previoustrack", null);
        navigator.mediaSession.setActionHandler("nexttrack", null);
        navigator.mediaSession.setActionHandler("stop", null);
      } catch {
        // Ignore unsupported actions
      }
      return;
    }
    try {
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: bookTitleRef.current || "LytReader",
          artist: getCurrentChapterRef.current() || "Read Aloud",
          album: "LytReader",
        });
      }
      navigator.mediaSession.playbackState = ttsIsPlaying
        ? "playing"
        : "paused";
      navigator.mediaSession.setActionHandler("play", () => {
        if (!ttsIsPlayingRef.current) handleToggleTtsPlayPause();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        if (ttsIsPlayingRef.current) handleToggleTtsPlayPause();
      });
      navigator.mediaSession.setActionHandler("previoustrack", () => {
        handleStepTtsSentence(-1);
      });
      navigator.mediaSession.setActionHandler("nexttrack", () => {
        handleStepTtsSentence(1);
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        closeReadAloud();
      });
    } catch {
      // Ignore MediaSession errors
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsBarOpen, ttsIsPlaying, activeSentence]);

  // Terminate worker on unmount
  useEffect(() => {
    return () => {
      terminateTtsEngine();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    ttsBarOpen,
    ttsIsPlaying,
    ttsStage,
    ttsDownloadPercent,
    ttsSpeed,
    ttsError,
    ttsHighlightVersion,
    ttsHighlight,
    setTtsError,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    ttsAudioUnlockedRef,
    ttsBookTitleRef: bookTitleRef,
    pauseReadAloud,
    closeReadAloud,
    resetReadAloud,
    handleOpenReadAloud,
    handleToggleTtsPlayPause,
    handleStepTtsSentence,
    cycleTtsSpeed,
    getActiveSentenceRects,
    jumpToSentenceAtPoint,
  };
}

function getPdfPageRelativeRectsForSentence(
  runtime: ReturnType<PdfPageRegistry["get"]> & object,
  sentence: PdfReadAloudSentence,
): DOMRect[] {
  return getPdfPageRectForOffsets(runtime, sentence.start, sentence.end);
}
