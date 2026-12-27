import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import {
  PIPER_VOICE_ID,
  TTS_SPEED_OPTIONS,
  TTS_SPEED_STORAGE_KEY,
  clearSentenceHighlight,
  extractChapterSentences,
  findSentenceIndexAtPoint,
  findStartingSentenceIndex,
  getSentenceViewportRects,
  highlightSentenceRange,
  isRangeInPaginatedViewport,
  scrollSentenceIntoView,
  type ReadAloudSentence,
  type ViewportRect,
} from "../../utils/readAloud";
import type {
  WorkerInMessage,
  WorkerOutMessage,
} from "../../utils/piperTtsWorker";
import { isNative } from "../../platform/target";
import type { ReadingMode } from "./readerUtils";
import { isLightShelfTheme, type ShelfTheme } from "../../theme";

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export type TtsStage =
  | "idle"
  | "downloading"
  | "loading"
  | "synthesizing"
  | "playing";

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

  const ttsWorkerRef = useRef<Worker | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAudioUnlockedRef = useRef<boolean>(false);
  const ttsActiveBlobUrlRef = useRef<string | null>(null);
  const ttsSessionGenRef = useRef<number>(0);
  const ttsNextRequestIdRef = useRef<number>(0);
  const ttsMinValidReqIdRef = useRef<number>(0);
  const ttsPendingPromisesRef = useRef<
    Map<
      number,
      {
        resolve: (buf: ArrayBuffer) => void;
        reject: (err: Error) => void;
      }
    >
  >(new Map());
  const ttsPrefetchMapRef = useRef<Map<string, Promise<ArrayBuffer>>>(
    new Map(),
  );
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

  const getActiveReaderDoc = (): Document | null => {
    const iframeDoc =
      viewerRef.current?.querySelector("iframe")?.contentDocument ?? null;
    if (iframeDoc?.body) return iframeDoc;
    return activeContentsRef.current?.document ?? null;
  };

  const getContentsForDoc = (targetDoc: Document | null) => {
    if (!targetDoc) return activeContentsRef.current;
    if (activeContentsRef.current?.document === targetDoc) {
      return activeContentsRef.current;
    }
    try {
      const raw = renditionRef.current?.getContents?.();
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return (
        list.find((c: any) => c?.document === targetDoc) ??
        activeContentsRef.current
      );
    } catch {
      return activeContentsRef.current;
    }
  };

  const ensureSentenceVisibleInPaginated = async (
    sentence: ReadAloudSentence | undefined,
    doc: Document | null,
  ) => {
    if (readingModeRef.current !== "paginated" || !sentence || !doc) return;
    if (isRangeInPaginatedViewport(sentence.range, viewerRef.current, doc)) {
      return;
    }
    const activeRendition = renditionRef.current;
    const contents = getContentsForDoc(doc);
    if (
      !activeRendition ||
      !contents ||
      typeof contents.cfiFromRange !== "function"
    ) {
      return;
    }
    try {
      const collapsed = doc.createRange();
      collapsed.setStart(
        sentence.range.startContainer,
        sentence.range.startOffset,
      );
      collapsed.collapse(true);
      const rawCfi = contents.cfiFromRange(collapsed);
      const cfi =
        typeof rawCfi === "string" ? rawCfi : rawCfi?.toString?.() ?? "";
      if (cfi) {
        hasUserInputRef.current = true;
        await activeRendition.display(cfi);
      }
    } catch {
      // Ignore transient range/CFI errors during chapter changes
    }
  };

  const revokeTtsActiveBlobUrl = () => {
    if (ttsActiveBlobUrlRef.current) {
      URL.revokeObjectURL(ttsActiveBlobUrlRef.current);
      ttsActiveBlobUrlRef.current = null;
    }
  };

  const ensureTtsAudioElement = (): HTMLAudioElement => {
    if (!ttsAudioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      ttsAudioRef.current = audio;
    }
    return ttsAudioRef.current;
  };

  const unlockTtsAudio = () => {
    const audio = ensureTtsAudioElement();
    if (ttsAudioUnlockedRef.current) return;
    if (!audio.paused && audio.src) return;
    try {
      audio.src = SILENT_WAV_DATA_URI;
      const playPromise = audio.play();
      if (playPromise) {
        playPromise
          .then(() => {
            ttsAudioUnlockedRef.current = true;
          })
          .catch(() => {});
      }
    } catch {
      // Ignore audio unlock errors
    }
  };

  const cancelPendingTtsWork = () => {
    ttsSessionGenRef.current += 1;
    ttsMinValidReqIdRef.current = ttsNextRequestIdRef.current + 1;

    if (ttsWorkerRef.current) {
      const cancelMsg: WorkerInMessage = {
        type: "cancel",
        minRequestId: ttsMinValidReqIdRef.current,
      };
      ttsWorkerRef.current.postMessage(cancelMsg);
    }

    ttsPendingPromisesRef.current.forEach(({ reject }) => {
      reject(new Error("CANCELLED"));
    });
    ttsPendingPromisesRef.current.clear();
    ttsPrefetchMapRef.current.clear();

    const audio = ttsAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      if (audio.hasAttribute("src")) {
        audio.removeAttribute("src");
        audio.load();
      }
    }
    revokeTtsActiveBlobUrl();
  };

  const ensureTtsWorker = (): Worker => {
    if (ttsWorkerRef.current) return ttsWorkerRef.current;

    const worker = new Worker(
      new URL("../../utils/piperTtsWorker.ts", import.meta.url),
      { type: "module" },
    );

    worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      const msg = event.data;
      if (msg.requestId < ttsMinValidReqIdRef.current) {
        return;
      }

      if (msg.type === "status") {
        if (msg.stage === "downloading") {
          setTtsStage("downloading");
          setTtsDownloadPercent(0);
        } else if (msg.stage === "loading") {
          setTtsStage("loading");
          setTtsDownloadPercent(null);
        } else if (msg.stage === "ready") {
          setTtsDownloadPercent(null);
          if (ttsIsPlayingRef.current) {
            setTtsStage("synthesizing");
          }
        }
        return;
      }

      if (msg.type === "progress") {
        setTtsStage("downloading");
        setTtsDownloadPercent(msg.percent);
        return;
      }

      if (msg.type === "result") {
        const pending = ttsPendingPromisesRef.current.get(msg.requestId);
        if (pending) {
          ttsPendingPromisesRef.current.delete(msg.requestId);
          pending.resolve(msg.buffer);
        }
        return;
      }

      if (msg.type === "error") {
        const pending = ttsPendingPromisesRef.current.get(msg.requestId);
        if (pending) {
          ttsPendingPromisesRef.current.delete(msg.requestId);
          pending.reject(new Error(msg.message));
        }
      }
    };

    worker.onerror = () => {
      const err = new Error("Read Aloud speech engine encountered an error.");
      ttsPendingPromisesRef.current.forEach(({ reject }) => reject(err));
      ttsPendingPromisesRef.current.clear();
      ttsPrefetchMapRef.current.clear();
      setTtsIsPlaying(false);
      setTtsStage("idle");
      setTtsDownloadPercent(null);
      setTtsError(err.message);
    };

    ttsWorkerRef.current = worker;
    return worker;
  };

  const requestSentenceSynthesis = (text: string): Promise<ArrayBuffer> => {
    const worker = ensureTtsWorker();
    const requestId = ++ttsNextRequestIdRef.current;

    return new Promise<ArrayBuffer>((resolve, reject) => {
      ttsPendingPromisesRef.current.set(requestId, { resolve, reject });
      const msg: WorkerInMessage = {
        type: "synthesize",
        requestId,
        voiceId: PIPER_VOICE_ID,
        text,
        ...(isNative
          ? { ttsBaseUrl: new URL("tts/", document.baseURI).href }
          : {}),
      };
      worker.postMessage(msg);
    });
  };

  const getOrPrefetchSentenceAudio = (
    chapterRunId: number,
    index: number,
  ): Promise<ArrayBuffer> | null => {
    const sentence = ttsSentencesRef.current[index];
    if (!sentence) return null;

    const key = `${chapterRunId}::${index}`;
    const cached = ttsPrefetchMapRef.current.get(key);
    if (cached) return cached;

    for (const existingKey of Array.from(ttsPrefetchMapRef.current.keys())) {
      const parts = existingKey.split("::");
      const existingRun = Number(parts[0]);
      const existingIdx = Number(parts[1]);
      if (existingRun !== chapterRunId || existingIdx < index - 1) {
        ttsPrefetchMapRef.current.delete(existingKey);
      }
    }

    const promise = requestSentenceSynthesis(sentence.speechText).catch(
      (err) => {
        ttsPrefetchMapRef.current.delete(key);
        throw err;
      },
    );
    ttsPrefetchMapRef.current.set(key, promise);
    return promise;
  };

  const isRangeNearViewport = (
    range: Range | null | undefined,
    doc: Document | null | undefined,
  ): boolean => {
    if (!range || !viewerRef.current || !doc?.defaultView) return false;

    if (readingModeRef.current === "paginated") {
      return isRangeInPaginatedViewport(range, viewerRef.current, doc);
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;

    const epubContainer = viewerRef.current.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const viewportEl = epubContainer || viewerRef.current;
    const viewportRect = viewportEl.getBoundingClientRect();
    const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
    const offsetTop = iframeEl ? iframeEl.getBoundingClientRect().top : 0;

    const topInView = offsetTop + rect.top - viewportRect.top;
    const bottomInView = offsetTop + rect.bottom - viewportRect.top;
    return bottomInView > -120 && topInView < viewportRect.height + 120;
  };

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
    highlightSentenceRange(doc, sentence.range, themeRef.current === "light");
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
      highlightSentenceRange(doc, sentence.range, themeRef.current === "light");
      setTtsHighlightVersion((v) => v + 1);
    } else {
      highlightSentenceRange(doc, sentence.range, themeRef.current === "light");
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
            themeRef.current === "light",
          );
          setTtsHighlightVersion((v) => v + 1);
        } else {
          highlightSentenceRange(
            ttsDocRef.current,
            sentence.range,
            themeRef.current === "light",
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

  // Load saved local Read Aloud speed on mount
  useEffect(() => {
    let cancelled = false;
    const loadSavedSpeed = async () => {
      const savedSpeed = await localforage.getItem<number>(
        TTS_SPEED_STORAGE_KEY,
      );
      if (
        !cancelled &&
        !ttsUserChangedSpeedRef.current &&
        typeof savedSpeed === "number" &&
        TTS_SPEED_OPTIONS.includes(
          savedSpeed as (typeof TTS_SPEED_OPTIONS)[number],
        )
      ) {
        setTtsSpeed(savedSpeed);
        ttsSpeedRef.current = savedSpeed;
      }
    };
    void loadSavedSpeed();
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep active sentence highlight aligned after font size or theme changes
  useEffect(() => {
    if (!ttsBarOpen) return;
    const doc = ttsDocRef.current;
    const sentence = ttsSentencesRef.current[ttsIndexRef.current];
    if (!doc || !sentence) return;

    const timer = setTimeout(() => {
      if (ttsDocRef.current === doc && doc.defaultView && doc.body?.isConnected) {
        highlightSentenceRange(doc, sentence.range, isLightShelfTheme(theme));
        setTtsHighlightVersion((v) => v + 1);
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [fontSize, theme, ttsBarOpen]);

  // Sync MediaSession metadata & lock-screen / headset playback controls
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
          title: ttsBookTitleRef.current || "LytReader",
          artist: currentChapter || "Read Aloud",
          album: "LytReader",
        });
      }
      navigator.mediaSession.playbackState = ttsIsPlaying
        ? "playing"
        : "paused";
      navigator.mediaSession.setActionHandler("play", () => {
        if (!ttsIsPlayingRef.current) ttsToggleRef.current();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        if (ttsIsPlayingRef.current) ttsToggleRef.current();
      });
      navigator.mediaSession.setActionHandler("previoustrack", () => {
        ttsStepRef.current(-1);
      });
      navigator.mediaSession.setActionHandler("nexttrack", () => {
        ttsStepRef.current(1);
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        ttsCloseRef.current();
      });
    } catch {
      // Ignore MediaSession errors on restricted browsers
    }
  }, [ttsBarOpen, ttsIsPlaying, currentChapter]);

  // Clean up MediaSession handlers & worker on unmount
  useEffect(() => {
    return () => {
      terminateTtsEngine();
    };
  }, []);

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