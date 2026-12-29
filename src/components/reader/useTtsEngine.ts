import { useRef, type Dispatch, type SetStateAction } from "react";
import { PIPER_VOICE_ID, type ReadAloudSentence } from "../../utils/readAloud";
import type {
  WorkerInMessage,
  WorkerOutMessage,
} from "../../utils/piperTtsWorker";
import { isNative } from "../../platform/target";

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export type TtsStage =
  | "idle"
  | "downloading"
  | "loading"
  | "synthesizing"
  | "playing";

interface UseTtsEngineParams {
  ttsIsPlayingRef: { readonly current: boolean };
  ttsSentencesRef: { readonly current: ReadAloudSentence[] };
  setTtsStage: Dispatch<SetStateAction<TtsStage>>;
  setTtsDownloadPercent: Dispatch<SetStateAction<number | null>>;
  setTtsIsPlaying: Dispatch<SetStateAction<boolean>>;
  setTtsError: Dispatch<SetStateAction<string | null>>;
}

export function useTtsEngine({
  ttsIsPlayingRef,
  ttsSentencesRef,
  setTtsStage,
  setTtsDownloadPercent,
  setTtsIsPlaying,
  setTtsError,
}: UseTtsEngineParams) {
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

  return {
    ttsWorkerRef,
    ttsAudioRef,
    ttsAudioUnlockedRef,
    ttsActiveBlobUrlRef,
    ttsSessionGenRef,
    ttsNextRequestIdRef,
    ttsMinValidReqIdRef,
    ttsPendingPromisesRef,
    ttsPrefetchMapRef,
    revokeTtsActiveBlobUrl,
    ensureTtsAudioElement,
    unlockTtsAudio,
    cancelPendingTtsWork,
    ensureTtsWorker,
    requestSentenceSynthesis,
    getOrPrefetchSentenceAudio,
  };
}
