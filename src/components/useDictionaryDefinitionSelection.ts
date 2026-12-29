import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { registerBackHandler } from "../platform";
import { copyTextToClipboard, getWordRangeAtPoint } from "./reader/readerDomUtils";
import {
  clearWindowSelection,
  createRangeBetweenPoints,
  findCaretPointAt,
  type CaretPoint,
} from "./reader/selectionDomUtils";

interface SelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface SelectionVisual {
  text: string;
  rects: SelectionRect[];
  anchor: { x: number; top: number; bottom: number };
}

const getCaretPointAt = (
  clientX: number,
  clientY: number,
  root: HTMLElement,
): CaretPoint | null => {
  const bounds = root.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const x = Math.max(
    bounds.left + 1,
    Math.min(bounds.right - 1, clientX),
  );
  const y = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, clientY));
  return findCaretPointAt(document, x, y, root);
};

const measureSelection = (
  range: Range,
  contentEl: HTMLElement,
): SelectionVisual | null => {
  const text = range.toString().trim();
  if (!text) return null;
  let rawRects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0.5 && rect.height > 0.5,
  );
  if (rawRects.length === 0) {
    const bounding = range.getBoundingClientRect();
    if (bounding.width > 0 && bounding.height > 0) {
      rawRects = [bounding];
    }
  }
  if (rawRects.length === 0) return null;
  const contentRect = contentEl.getBoundingClientRect();
  const rects = rawRects.map((rect) => ({
    left: rect.left - contentRect.left,
    top: rect.top - contentRect.top,
    width: rect.width,
    height: rect.height,
  }));
  const minLeft = Math.min(...rawRects.map((rect) => rect.left));
  const maxRight = Math.max(...rawRects.map((rect) => rect.right));
  const minTop = Math.min(...rawRects.map((rect) => rect.top));
  const maxBottom = Math.max(...rawRects.map((rect) => rect.bottom));
  return {
    text,
    rects,
    anchor: {
      x: (minLeft + maxRight) / 2,
      top: minTop,
      bottom: maxBottom,
    },
  };
};

const TOUCH_LONG_PRESS_MS = 420;

interface UseDictionaryDefinitionSelectionOptions {
  contentRef: RefObject<HTMLDivElement | null>;
  onDefine: (query: string, forceOnline: boolean) => void;
  onClose: () => void;
}

export function useDictionaryDefinitionSelection({
  contentRef,
  onDefine,
  onClose,
}: UseDictionaryDefinitionSelectionOptions) {
  const cardRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<Range | null>(null);
  const anchorPointRef = useRef<CaretPoint | null>(null);
  const focusPointRef = useRef<CaretPoint | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selection, setSelection] = useState<SelectionVisual | null>(null);
  const [cardVisible, setCardVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cardCoords, setCardCoords] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const clearSelection = useCallback(() => {
    selectionRef.current = null;
    anchorPointRef.current = null;
    focusPointRef.current = null;
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopied(false);
    setSelection(null);
    setCardVisible(false);
    setCardCoords(null);
    clearWindowSelection();
  }, []);

  const applyRange = useCallback(
    (range: Range, showCard: boolean) => {
      const content = contentRef.current;
      if (!content) return;
      const visual = measureSelection(range, content);
      if (!visual) {
        if (!showCard) {
          selectionRef.current = range.cloneRange();
          setSelection(null);
          setCardVisible(false);
        } else {
          clearSelection();
        }
        return;
      }
      selectionRef.current = range.cloneRange();
      setSelection(visual);
      setCardVisible(showCard);
    },
    [clearSelection],
  );

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      clearWindowSelection();
    };
  }, []);

  // Custom selection for both mouse and touch. Native text selection and
  // Android's default action popup are suppressed via CSS + preventDefault.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    let mode:
      | "idle"
      | "touch-pending"
      | "touch-selecting"
      | "mouse-down"
      | "mouse-drag"
      | "mouse-word-drag" = "idle";
    let touchTimer: ReturnType<typeof setTimeout> | null = null;
    let touchStart: { x: number; y: number } | null = null;
    let mouseStart: { x: number; y: number } | null = null;
    let lastMouseDownTime = 0;
    let lastMouseDownPos = { x: 0, y: 0 };

    const clearTouchTimer = () => {
      if (touchTimer) {
        clearTimeout(touchTimer);
        touchTimer = null;
      }
    };

    const pointInsideContent = (range: Range | null): boolean =>
      Boolean(
        range &&
          content.contains(range.startContainer) &&
          content.contains(range.endContainer),
      );

    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        clearTouchTimer();
        mode = "idle";
        touchStart = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      clearTouchTimer();
      clearSelection();
      mode = "touch-pending";
      touchStart = { x: touch.clientX, y: touch.clientY };
      const startX = touch.clientX;
      const startY = touch.clientY;
      touchTimer = setTimeout(() => {
        touchTimer = null;
        if (mode !== "touch-pending" || !touchStart) return;
        const wordRange = getWordRangeAtPoint(document, startX, startY);
        if (!pointInsideContent(wordRange) || !wordRange) return;
        anchorPointRef.current = {
          node: wordRange.startContainer,
          offset: wordRange.startOffset,
        };
        focusPointRef.current = {
          node: wordRange.endContainer,
          offset: wordRange.endOffset,
        };
        mode = "touch-selecting";
        applyRange(wordRange, false);
        clearWindowSelection();
        try {
          navigator.vibrate?.(10);
        } catch {
          // Ignore if vibration is unsupported
        }
      }, TOUCH_LONG_PRESS_MS);
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (mode === "touch-pending" && touchStart) {
        const touch = event.touches[0];
        if (
          touch &&
          Math.hypot(
            touch.clientX - touchStart.x,
            touch.clientY - touchStart.y,
          ) > 10
        ) {
          clearTouchTimer();
          mode = "idle";
          touchStart = null;
        }
        return;
      }
      if (mode !== "touch-selecting") return;
      if (event.cancelable) event.preventDefault();
      const touch = event.touches[0] ?? event.changedTouches[0];
      const anchor = anchorPointRef.current;
      if (!touch || !anchor) return;
      const focus = getCaretPointAt(touch.clientX, touch.clientY, content);
      if (!focus) return;
      focusPointRef.current = focus;
      const range = createRangeBetweenPoints(document, anchor, focus);
      if (range) applyRange(range, false);
      clearWindowSelection();
    };

    const handleTouchEnd = (event: TouchEvent) => {
      clearTouchTimer();
      const wasSelecting = mode === "touch-selecting";
      mode = "idle";
      touchStart = null;
      if (wasSelecting && selectionRef.current) {
        applyRange(selectionRef.current, true);
        clearWindowSelection();
        if (event.cancelable) event.preventDefault();
      } else if (!wasSelecting) {
        clearSelection();
      }
    };

    const handleTouchCancel = () => {
      clearTouchTimer();
      const wasSelecting = mode === "touch-selecting";
      mode = "idle";
      touchStart = null;
      if (wasSelecting) clearSelection();
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      clearTouchTimer();
      event.preventDefault();
      clearSelection();
      const now = performance.now();
      const isDouble =
        now - lastMouseDownTime < 380 &&
        Math.hypot(
          event.clientX - lastMouseDownPos.x,
          event.clientY - lastMouseDownPos.y,
        ) < 8;
      lastMouseDownTime = now;
      lastMouseDownPos = { x: event.clientX, y: event.clientY };
      mouseStart = { x: event.clientX, y: event.clientY };

      if (isDouble) {
        const wordRange = getWordRangeAtPoint(
          document,
          event.clientX,
          event.clientY,
        );
        if (wordRange && pointInsideContent(wordRange)) {
          anchorPointRef.current = {
            node: wordRange.startContainer,
            offset: wordRange.startOffset,
          };
          focusPointRef.current = {
            node: wordRange.endContainer,
            offset: wordRange.endOffset,
          };
          mode = "mouse-word-drag";
          applyRange(wordRange, false);
          clearWindowSelection();
          return;
        }
      }

      const point = getCaretPointAt(event.clientX, event.clientY, content);
      if (!point) {
        mode = "idle";
        return;
      }
      anchorPointRef.current = point;
      focusPointRef.current = point;
      mode = "mouse-down";
      clearWindowSelection();
    };

    const handleWindowMouseMove = (event: MouseEvent) => {
      if (mode === "mouse-down" && mouseStart) {
        if (
          Math.hypot(
            event.clientX - mouseStart.x,
            event.clientY - mouseStart.y,
          ) < 4
        ) {
          return;
        }
        mode = "mouse-drag";
      }
      if (
        (mode !== "mouse-drag" && mode !== "mouse-word-drag") ||
        !anchorPointRef.current
      ) {
        return;
      }
      const focus = getCaretPointAt(event.clientX, event.clientY, content);
      if (!focus) return;
      focusPointRef.current = focus;
      const range = createRangeBetweenPoints(document, anchorPointRef.current, focus);
      if (range) applyRange(range, false);
      clearWindowSelection();
    };

    const handleWindowMouseUp = (event: MouseEvent) => {
      if (event.button !== 0 || mode === "idle") return;
      const wasDragging =
        mode === "mouse-drag" || mode === "mouse-word-drag";
      mode = "idle";
      mouseStart = null;
      if (wasDragging && selectionRef.current) {
        const visual = measureSelection(selectionRef.current, content);
        if (visual && visual.text) {
          setSelection(visual);
          setCardVisible(true);
          return;
        }
      }
      clearSelection();
    };

    const preventDefault = (event: Event) => {
      event.preventDefault();
    };

    content.addEventListener("touchstart", handleTouchStart, {
      passive: false,
    });
    content.addEventListener("touchmove", handleTouchMove, {
      passive: false,
    });
    content.addEventListener("touchend", handleTouchEnd, {
      passive: false,
    });
    content.addEventListener("touchcancel", handleTouchCancel);
    content.addEventListener("mousedown", handleMouseDown);
    content.addEventListener("contextmenu", preventDefault);
    content.addEventListener("selectstart", preventDefault);
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);

    return () => {
      clearTouchTimer();
      content.removeEventListener("touchstart", handleTouchStart);
      content.removeEventListener("touchmove", handleTouchMove);
      content.removeEventListener("touchend", handleTouchEnd);
      content.removeEventListener("touchcancel", handleTouchCancel);
      content.removeEventListener("mousedown", handleMouseDown);
      content.removeEventListener("contextmenu", preventDefault);
      content.removeEventListener("selectstart", preventDefault);
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", handleWindowMouseUp);
    };
  }, [applyRange, clearSelection]);

  useLayoutEffect(() => {
    if (!cardVisible || !selection) {
      return;
    }
    const card = cardRef.current;
    if (!card) return;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const left = Math.max(
      margin,
      Math.min(maxLeft, selection.anchor.x - width / 2),
    );
    let top = selection.anchor.top - height - 10;
    if (top < margin) top = selection.anchor.bottom + 10;
    const maxTop = Math.max(
      margin,
      window.innerHeight - height - margin,
    );
    top = Math.max(margin, Math.min(maxTop, top));
    setCardCoords({ left, top });
  }, [cardVisible, selection]);

  useEffect(() => {
    return registerBackHandler(() => {
      if (selectionRef.current || selection) {
        clearSelection();
        return true;
      }
      onClose();
      return true;
    });
  }, [onClose, clearSelection, selection]);

  const handleCopy = async () => {
    const text =
      selectionRef.current?.toString().trim() || selection?.text || "";
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      clearSelection();
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
      clearSelection();
    }, 650);
  };

  const handleDefine = (forceOnline: boolean) => {
    const text =
      selectionRef.current?.toString().trim() || selection?.text || "";
    if (!text) return;
    clearSelection();
    onDefine(text, forceOnline);
  };

  const clearSelectionIfActive = () => {
    if (selectionRef.current) clearSelection();
  };

  return {
    cardRef,
    selection,
    cardVisible,
    copied,
    cardCoords,
    clearSelectionIfActive,
    handleCopy,
    handleDefine,
  };
}
