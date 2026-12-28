import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import type {
  DictionaryLookupResult,
  DictionaryPos,
  DictionaryPronunciation,
} from "../dictionary/types";
import { copyTextToClipboard, getWordRangeAtPoint } from "./reader/readerDomUtils";
import { DefineButton } from "./reader/ReaderContextCard";
import { useBackdropDismiss } from "../utils/backdropDismiss";

const POS_LABEL: Record<DictionaryPos, string> = {
  n: "Noun",
  v: "Verb",
  a: "Adjective",
  r: "Adverb",
};

const POS_ORDER: DictionaryPos[] = ["n", "v", "a", "r"];

const formatPronunciation = (item: DictionaryPronunciation): string =>
  item.variety
    ? `${item.variety} /${item.value}/`
    : `/${item.value}/`;

interface DictionaryDefinitionModalProps {
  theme: ShelfTheme;
  result: DictionaryLookupResult;
  onDefine: (query: string, forceOnline: boolean) => void;
  onClose: () => void;
}

interface CaretPoint {
  node: Node;
  offset: number;
}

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
  const anyDoc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const range = anyDoc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof anyDoc.caretPositionFromPoint === "function") {
    const position = anyDoc.caretPositionFromPoint(x, y);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    }
  }
  if (!node || !root.contains(node)) return null;
  return { node, offset };
};

const createRangeBetween = (
  anchor: CaretPoint,
  focus: CaretPoint,
): Range | null => {
  try {
    const anchorRange = document.createRange();
    anchorRange.setStart(anchor.node, anchor.offset);
    anchorRange.collapse(true);
    const focusRange = document.createRange();
    focusRange.setStart(focus.node, focus.offset);
    focusRange.collapse(true);
    const range = document.createRange();
    if (
      anchorRange.compareBoundaryPoints(
        Range.START_TO_START,
        focusRange,
      ) <= 0
    ) {
      range.setStart(anchor.node, anchor.offset);
      range.setEnd(focus.node, focus.offset);
    } else {
      range.setStart(focus.node, focus.offset);
      range.setEnd(anchor.node, anchor.offset);
    }
    return range;
  } catch {
    return null;
  }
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

const clearWindowSelection = () => {
  try {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  } catch {
    // Ignore selection API failures
  }
};

const TOUCH_LONG_PRESS_MS = 420;

export default function DictionaryDefinitionModal({
  theme,
  result,
  onDefine,
  onClose,
}: DictionaryDefinitionModalProps) {
  const contentRef = useRef<HTMLDivElement>(null);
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
  const backdropDismissProps = useBackdropDismiss(onClose);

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
      const range = createRangeBetween(anchor, focus);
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
      const range = createRangeBetween(anchorPointRef.current, focus);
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

  const derivedRows = POS_ORDER.flatMap((pos) => {
    const words = result.derived[pos];
    return words && words.length > 0
      ? [{ pos, label: POS_LABEL[pos], words }]
      : [];
  });

  return (
    <div
      {...backdropDismissProps}
      onContextMenu={(event) => event.preventDefault()}
      className={`theme-${theme} neo-dict-selectable fixed inset-0 z-[80] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dictionary-definition-title"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-lg max-h-[84vh] flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2
              id="dictionary-definition-title"
              className="flex items-center gap-2 text-base font-bold tracking-tight"
            >
              <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
              Definition
            </h2>
            <p className="mt-0.5 pl-5 text-[10px] sm:text-[11px] font-semibold leading-snug text-neo-muted">
              Hold Define to always use Google
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="neo-chip">Offline</span>
            <button
              type="button"
              aria-label="Close definition"
              onClick={onClose}
              className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <div
          className="neo-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain bg-neo-surface"
          onScroll={() => {
            if (selectionRef.current) clearSelection();
          }}
        >
          <div
            ref={contentRef}
            data-dict-content
            className="neo-dict-selectable relative p-4 space-y-4"
            style={{
              userSelect: "none",
              WebkitUserSelect: "none",
              WebkitTouchCallout: "none",
            }}
          >
            {result.sections.map((section, sectionIndex) => {
              const pronunciation = section.pronunciation
                .map(formatPronunciation)
                .join(" · ");
              return (
                <section
                  key={`${section.word}-${section.pos}-${sectionIndex}`}
                  className="pb-4 border-b-2 border-neo-border last:border-b-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="neo-chip neo-chip--accent">
                      {POS_LABEL[section.pos]}
                    </span>
                    <h3 className="text-lg font-extrabold leading-tight tracking-tight break-words">
                      : {section.word}
                    </h3>
                  </div>

                  {pronunciation && (
                    <p className="mt-1.5 font-mono text-xs font-semibold leading-relaxed text-neo-muted break-words">
                      | {pronunciation} |
                    </p>
                  )}

                  {section.forms.length > 0 && (
                    <p className="mt-0.5 text-[11px] font-semibold leading-relaxed text-neo-muted break-words">
                      ({section.forms.join(", ")})
                    </p>
                  )}

                  <ol className="mt-3 space-y-3">
                    {section.senses.map((sense, senseIndex) => (
                      <li
                        key={senseIndex}
                        className="flex items-start gap-2.5"
                      >
                        <span className="shrink-0 w-5 pt-0.5 text-right font-mono text-xs font-bold leading-relaxed text-neo-muted">
                          {senseIndex + 1}.
                        </span>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="text-sm font-medium leading-relaxed break-words">
                            {sense.definition}
                          </p>
                          {sense.examples.map((example, exampleIndex) => (
                            <p
                              key={exampleIndex}
                              className="text-xs sm:text-[13px] italic font-medium leading-relaxed text-neo-muted break-words"
                            >
                              <span className="not-italic font-bold">• </span>
                              {example}
                            </p>
                          ))}
                          {sense.synonyms.length > 0 && (
                            <p className="text-xs sm:text-[13px] font-semibold italic leading-relaxed text-neo-muted break-words">
                              = {sense.synonyms.join(", ")}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              );
            })}

            {derivedRows.length > 0 && (
              <section className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3.5 space-y-1.5">
                <h3 className="text-sm font-extrabold tracking-tight">
                  Derived
                </h3>
                {derivedRows.map((row) => (
                  <p
                    key={row.pos}
                    className="text-xs sm:text-[13px] font-medium leading-relaxed break-words"
                  >
                    <span className="font-bold">{row.label}:</span>{" "}
                    {row.words.join(", ")}
                  </p>
                ))}
              </section>
            )}

            <p className="border-t-2 border-neo-border pt-3 text-[10px] font-medium leading-relaxed text-neo-muted">
              Definitions from Open English WordNet 2026 (CC BY 4.0, derived
              from Princeton WordNet) · Pronunciations from Open English WordNet
              and CMUdict.
            </p>

            {selection?.rects.map((rect, index) => (
              <div
                key={`${index}-${rect.left}-${rect.top}-${rect.width}-${rect.height}`}
                aria-hidden="true"
                className="absolute z-10 pointer-events-none rounded-[2px]"
                style={{
                  left: `${rect.left}px`,
                  top: `${rect.top}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                  backgroundColor: "var(--neo-accent)",
                  opacity: 0.32,
                }}
              />
            ))}
          </div>
        </div>
      </div>

      {cardVisible && selection && (
        <div
          ref={cardRef}
          data-dict-selection-card
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
          style={{
            left: cardCoords ? `${cardCoords.left}px` : "0px",
            top: cardCoords ? `${cardCoords.top}px` : "0px",
            visibility: cardCoords ? "visible" : "hidden",
          }}
          className="fixed z-[90] max-w-[calc(100vw-16px)] p-1.5 neo-floating"
        >
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <DefineButton
              onTap={() => handleDefine(false)}
              onHold={() => handleDefine(true)}
            />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void handleCopy()}
              className={`neo-btn neo-btn--sm ${
                copied ? "neo-btn--active" : ""
              }`}
            >
              {copied ? (
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
