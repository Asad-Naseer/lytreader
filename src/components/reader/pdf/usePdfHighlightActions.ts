import { useCallback, useRef, useState } from "react";
import localforage from "localforage";
import {
  HIGHLIGHT_COLOR_CONFIG,
  HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY,
  reorderHighlightColors,
  type HighlightColor,
} from "../../../utils/highlightColors";

interface UsePdfHighlightActionsParams {
  colorOrderRef: { readonly current: HighlightColor[] };
  onHighlightColorOrderChange?: (order: HighlightColor[]) => void;
  changeHighlightColor: (cfi: string, color: HighlightColor) => Promise<void>;
}

export function usePdfHighlightActions({
  colorOrderRef,
  onHighlightColorOrderChange,
  changeHighlightColor,
}: UsePdfHighlightActionsParams) {
  const [showHighlightColorInfo, setShowHighlightColorInfo] = useState(false);
  const [colorNotice, setColorNotice] = useState<string | null>(null);
  const colorNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const highlightColorHintSeenRef = useRef(false);

  const showColorNotice = useCallback((message: string) => {
    if (colorNoticeTimerRef.current) {
      clearTimeout(colorNoticeTimerRef.current);
    }
    setColorNotice(message);
    colorNoticeTimerRef.current = setTimeout(() => {
      colorNoticeTimerRef.current = null;
      setColorNotice(null);
    }, 3600);
  }, []);

  const dismissColorNotice = useCallback(() => {
    if (colorNoticeTimerRef.current) {
      clearTimeout(colorNoticeTimerRef.current);
      colorNoticeTimerRef.current = null;
    }
    setColorNotice(null);
  }, []);

  const handleReorderHighlightColors = useCallback(
    (fromIndex: number, toIndex: number) => {
      const nextOrder = reorderHighlightColors(
        colorOrderRef.current,
        fromIndex,
        toIndex,
      );
      if (
        nextOrder.length === colorOrderRef.current.length &&
        nextOrder.every(
          (color: HighlightColor, index: number) =>
            color === colorOrderRef.current[index],
        )
      ) {
        return;
      }
      onHighlightColorOrderChange?.(nextOrder);
      if (nextOrder[0] !== colorOrderRef.current[0]) {
        showColorNotice(
          `Default color changed to ${HIGHLIGHT_COLOR_CONFIG[nextOrder[0]].label} color`,
        );
      }
    },
    [colorOrderRef, onHighlightColorOrderChange, showColorNotice],
  );

  const handleChangeHighlightColorWithHint = useCallback(
    (cfi: string, color: HighlightColor) => {
      void changeHighlightColor(cfi, color);
      if (!highlightColorHintSeenRef.current) {
        highlightColorHintSeenRef.current = true;
        void localforage
          .setItem(HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY, true)
          .catch(() => {});
        setShowHighlightColorInfo(true);
      }
    },
    [changeHighlightColor],
  );

  return {
    showHighlightColorInfo,
    setShowHighlightColorInfo,
    colorNotice,
    colorNoticeTimerRef,
    highlightColorHintSeenRef,
    dismissColorNotice,
    handleReorderHighlightColors,
    handleChangeHighlightColorWithHint,
  };
}
