import { useEffect } from "react";
import localforage from "localforage";
import {
  TTS_SPEED_OPTIONS,
  TTS_SPEED_STORAGE_KEY,
  type ReadAloudSentence,
  highlightSentenceRange,
} from "../../utils/readAloud";
import type { ShelfTheme } from "../../theme";

interface UseReadAloudEffectsParams {
  ttsUserChangedSpeedRef: { current: boolean };
  setTtsSpeed: (speed: number) => void;
  ttsSpeedRef: { current: number };
  ttsBarOpen: boolean;
  ttsDocRef: { current: Document | null };
  ttsSentencesRef: { current: ReadAloudSentence[] };
  ttsIndexRef: { current: number };
  theme: ShelfTheme;
  fontSize: number;
  setTtsHighlightVersion: (update: number | ((prev: number) => number)) => void;
  ttsBookTitleRef: { current: string };
  currentChapter: string;
  ttsIsPlaying: boolean;
  ttsIsPlayingRef: { current: boolean };
  ttsToggleRef: { current: () => void };
  ttsStepRef: { current: (delta: -1 | 1) => void };
  ttsCloseRef: { current: () => void };
  terminateTtsEngine: () => void;
}

export function useReadAloudEffects({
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
}: UseReadAloudEffectsParams) {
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
        highlightSentenceRange(doc, sentence.range, theme);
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
}
