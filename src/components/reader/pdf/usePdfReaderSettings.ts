import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import type { ReadingMode } from "../readerUtils";

export const PDF_ZOOM_MIN = 10;
export const PDF_ZOOM_MAX = 300;
export const PDF_TEXT_SIZE_MIN = 60;
export const PDF_TEXT_SIZE_MAX = 240;

// v2 key: extracted text is now enabled by default. Reading a fresh key keeps
// old saved defaults (which stored false) from silently keeping it disabled;
// an explicit later toggle still persists under this key.
export const PDF_EXTRACTED_TEXT_SETTING_KEY = "reader-pdf-extracted-text-v2";

export function usePdfReaderSettings() {
  const [readingMode, setReadingMode] = useState<ReadingMode>("scrolled");
  const readingModeRef = useRef<ReadingMode>(readingMode);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const zoomPercentRef = useRef(zoomPercent);
  const [extractedText, setExtractedText] = useState(true);
  const extractedTextRef = useRef(extractedText);
  const [textSizePercent, setTextSizePercent] = useState(100);
  const textSizePercentRef = useRef(textSizePercent);
  const [backwardsOnly, setBackwardsOnly] = useState(false);
  const backwardsOnlyRef = useRef(backwardsOnly);

  useEffect(() => {
    readingModeRef.current = readingMode;
    zoomPercentRef.current = zoomPercent;
    extractedTextRef.current = extractedText;
    textSizePercentRef.current = textSizePercent;
    backwardsOnlyRef.current = backwardsOnly;
  }, [
    readingMode,
    zoomPercent,
    extractedText,
    textSizePercent,
    backwardsOnly,
  ]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [
        savedMode,
        savedZoom,
        savedBackwards,
        savedExtractedText,
        savedTextSize,
      ] = await Promise.all([
        localforage.getItem<ReadingMode>("reader-reading-mode"),
        localforage.getItem<number>("reader-pdf-zoom"),
        localforage.getItem<boolean>("reader-search-backwards-only"),
        localforage.getItem<boolean>(PDF_EXTRACTED_TEXT_SETTING_KEY),
        localforage.getItem<number>("reader-pdf-text-size"),
      ]);
      if (cancelled) return;
      if (savedMode === "paginated" || savedMode === "scrolled") {
        readingModeRef.current = savedMode;
        setReadingMode(savedMode);
      }
      if (typeof savedZoom === "number" && Number.isFinite(savedZoom)) {
        const clamped = Math.min(
          PDF_ZOOM_MAX,
          Math.max(PDF_ZOOM_MIN, Math.round(savedZoom)),
        );
        zoomPercentRef.current = clamped;
        setZoomPercent(clamped);
      }
      if (typeof savedBackwards === "boolean") {
        backwardsOnlyRef.current = savedBackwards;
        setBackwardsOnly(savedBackwards);
      }
      if (typeof savedExtractedText === "boolean") {
        extractedTextRef.current = savedExtractedText;
        setExtractedText(savedExtractedText);
      }
      if (typeof savedTextSize === "number" && Number.isFinite(savedTextSize)) {
        const clamped = Math.min(
          PDF_TEXT_SIZE_MAX,
          Math.max(PDF_TEXT_SIZE_MIN, Math.round(savedTextSize)),
        );
        textSizePercentRef.current = clamped;
        setTextSizePercent(clamped);
      }
      setSettingsLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return {
    readingMode,
    setReadingMode,
    readingModeRef,
    settingsLoaded,
    zoomPercent,
    setZoomPercent,
    zoomPercentRef,
    extractedText,
    setExtractedText,
    extractedTextRef,
    textSizePercent,
    setTextSizePercent,
    textSizePercentRef,
    backwardsOnly,
    setBackwardsOnly,
    backwardsOnlyRef,
  };
}
