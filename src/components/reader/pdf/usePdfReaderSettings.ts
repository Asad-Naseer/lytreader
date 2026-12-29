import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import type { ReadingMode } from "../readerUtils";

export const PDF_ZOOM_MIN = 50;
export const PDF_ZOOM_MAX = 300;

export function usePdfReaderSettings() {
  const [readingMode, setReadingMode] = useState<ReadingMode>("scrolled");
  const readingModeRef = useRef<ReadingMode>(readingMode);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const zoomPercentRef = useRef(zoomPercent);
  const [backwardsOnly, setBackwardsOnly] = useState(false);
  const backwardsOnlyRef = useRef(backwardsOnly);

  useEffect(() => {
    readingModeRef.current = readingMode;
    zoomPercentRef.current = zoomPercent;
    backwardsOnlyRef.current = backwardsOnly;
  }, [readingMode, zoomPercent, backwardsOnly]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [savedMode, savedZoom, savedBackwards] = await Promise.all([
        localforage.getItem<ReadingMode>("reader-reading-mode"),
        localforage.getItem<number>("reader-pdf-zoom"),
        localforage.getItem<boolean>("reader-search-backwards-only"),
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
    backwardsOnly,
    setBackwardsOnly,
    backwardsOnlyRef,
  };
}
