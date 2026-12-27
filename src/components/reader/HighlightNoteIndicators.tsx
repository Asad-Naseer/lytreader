import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EpubCFI } from "epubjs";
import { registerBackHandler } from "../../platform";
import type { ShelfTheme } from "../../theme";
import type { HighlightItem, ReadingMode } from "./readerUtils";

interface HighlightNoteIndicatorsProps {
  book: any;
  rendition: any;
  viewerRef: { readonly current: HTMLDivElement | null };
  viewportRef: { readonly current: HTMLDivElement | null };
  notedHighlights: HighlightItem[];
  isLight: boolean;
  readingMode: ReadingMode;
  fontSize: number;
  theme: ShelfTheme;
  showHeaderFooter: boolean;
  showTtsBar: boolean;
  hidden: boolean;
  hasContextCard: boolean;
  suppressDismissClickRef?: { current: boolean };
  onOpenNoteModal: (cfi: string) => void;
}

interface AnchorPoint {
  x: number;
  y: number;
}

interface ButtonPaintState {
  visible: boolean;
  x: number;
  y: number;
}

interface PopupMetrics {
  popupWidth: number;
  popupHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}

interface HighlightCfiMeta {
  cfiBase: string | null;
  spinePos: number | null;
}

const HIT_SIZE_PX = 28;
const HIT_HALF_PX = HIT_SIZE_PX / 2;
const VIEWER_VISIBILITY_MARGIN_PX = 6;

const stripCfiAssertions = (value: string): string => {
  let out = "";
  let inBracket = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "^" && i + 1 < value.length) {
      if (!inBracket) {
        out += ch + value[i + 1];
      }
      i++;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      continue;
    }
    if (ch === "]") {
      inBracket = false;
      continue;
    }
    if (!inBracket) {
      out += ch;
    }
  }
  return out;
};

const normalizeCfiBase = (
  raw: string | null | undefined,
  requireIndirection: boolean,
): string | null => {
  if (!raw || typeof raw !== "string") return null;
  const unwrapped = raw
    .trim()
    .replace(/^epubcfi\(/i, "")
    .replace(/\)$/, "");
  let bangIdx = -1;
  let inBracket = false;
  for (let i = 0; i < unwrapped.length; i++) {
    const ch = unwrapped[i];
    if (ch === "^" && i + 1 < unwrapped.length) {
      i++;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      continue;
    }
    if (ch === "]") {
      inBracket = false;
      continue;
    }
    if (!inBracket && ch === "!") {
      bangIdx = i;
      break;
    }
  }
  if (requireIndirection && bangIdx === -1) return null;
  const beforeBang = bangIdx >= 0 ? unwrapped.slice(0, bangIdx) : unwrapped;
  const cleaned = stripCfiAssertions(beforeBang).trim();
  if (!cleaned) return null;
  const normalized = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  return /^\/\d+(?:\/\d+)+$/.test(normalized) ? normalized : null;
};

const doesHighlightBelongToContents = (
  cfi: string,
  meta: HighlightCfiMeta | undefined,
  contents: any,
  book: any,
): boolean => {
  const contentSpineIndex =
    typeof contents?.sectionIndex === "number" ? contents.sectionIndex : null;

  const contentCfiBase =
    normalizeCfiBase(contents?.cfiBase, false) ??
    (contentSpineIndex !== null
      ? normalizeCfiBase(book?.spine?.get?.(contentSpineIndex)?.cfiBase, false)
      : null);

  if (meta?.cfiBase && contentCfiBase) {
    return meta.cfiBase === contentCfiBase;
  }

  let hlSpineIndex: number | null = meta?.spinePos ?? null;
  if (hlSpineIndex === null && book?.spine) {
    try {
      const item = book.spine.get(cfi);
      if (typeof item?.index === "number") {
        hlSpineIndex = item.index;
      }
    } catch {
      hlSpineIndex = null;
    }
  }

  if (hlSpineIndex !== null && contentSpineIndex !== null) {
    return hlSpineIndex === contentSpineIndex;
  }

  // Fail closed so a CFI is never resolved against another chapter's document
  return false;
};

const getHighlightStartRect = (range: Range): DOMRect | null => {
  const rects = range.getClientRects?.();
  if (rects) {
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.width >= 0.5 && rect.height >= 0.5) return rect;
    }
  }

  const fallback = range.getBoundingClientRect?.();
  return fallback && (fallback.width >= 0.5 || fallback.height >= 0.5)
    ? fallback
    : null;
};

const resolveRangeInDoc = (
  cfi: string,
  doc: Document,
  contents: any,
): Range | null => {
  try {
    const r = contents?.range?.(cfi);
    if (r && r.startContainer?.ownerDocument === doc) {
      return r;
    }
  } catch {
    // Fallback to direct EpubCFI parsing below
  }
  try {
    const parsed = new EpubCFI(cfi);
    const r = parsed.toRange(doc);
    if (r && r.startContainer?.ownerDocument === doc) {
      return r;
    }
  } catch {
    // Ignore
  }
  return null;
};

const getCachedRange = (
  rangeCache: WeakMap<Document, Map<string, Range>>,
  cfi: string,
  doc: Document,
  contents: any,
): Range | null => {
  let docRanges = rangeCache.get(doc);
  if (!docRanges) {
    docRanges = new Map<string, Range>();
    rangeCache.set(doc, docRanges);
  }
  const cached = docRanges.get(cfi);
  if (
    cached &&
    cached.startContainer?.isConnected &&
    cached.endContainer?.isConnected
  ) {
    return cached;
  }
  const resolved = resolveRangeInDoc(cfi, doc, contents);
  if (resolved) {
    docRanges.set(cfi, resolved);
  } else {
    docRanges.delete(cfi);
  }
  return resolved;
};

const computePopupCoords = (
  anchor: AnchorPoint,
  popupWidth: number,
  popupHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  showTtsBar: boolean,
): { left: number; top: number } => {
  const minTop = 12;
  const maxTop = Math.max(
    minTop,
    viewportHeight - popupHeight - (showTtsBar ? 92 : 16),
  );
  const left = Math.max(
    8,
    Math.min(anchor.x - popupWidth / 2, viewportWidth - popupWidth - 8),
  );
  const aboveTop = anchor.y - popupHeight - 16;
  const belowTop = anchor.y + 16;
  const preferredTop = aboveTop >= minTop ? aboveTop : belowTop;
  const top = Math.max(minTop, Math.min(preferredTop, maxTop));
  return { left, top };
};

function HighlightNoteIndicators({
  book,
  rendition,
  viewerRef,
  viewportRef,
  notedHighlights,
  readingMode,
  fontSize,
  theme,
  showHeaderFooter,
  showTtsBar,
  hidden,
  hasContextCard,
  suppressDismissClickRef,
  onOpenNoteModal,
}: HighlightNoteIndicatorsProps) {
  const [activePopupCfi, setActivePopupCfi] = useState<string | null>(null);
  const hasNotedHighlights = notedHighlights.length > 0;

  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const lastBtnStateRef = useRef<Map<string, ButtonPaintState>>(new Map());
  const popupRef = useRef<HTMLDivElement | null>(null);
  const dotAnchorsRef = useRef<Map<string, AnchorPoint>>(new Map());
  const rangeCacheRef = useRef<WeakMap<Document, Map<string, Range>>>(
    new WeakMap(),
  );
  const rafIdRef = useRef<number | null>(null);
  const settleTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const suppressResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const notedHighlightsRef = useRef<HighlightItem[]>(notedHighlights);
  notedHighlightsRef.current = notedHighlights;
  const activePopupCfiRef = useRef<string | null>(activePopupCfi);
  activePopupCfiRef.current = activePopupCfi;
  const hiddenRef = useRef<boolean>(hidden);
  hiddenRef.current = hidden;
  const showTtsBarRef = useRef<boolean>(showTtsBar);
  showTtsBarRef.current = showTtsBar;
  const readingModeRef = useRef<ReadingMode>(readingMode);
  readingModeRef.current = readingMode;
  const bookRef = useRef<any>(book);
  bookRef.current = book;

  const clearSuppressResetTimer = useCallback(() => {
    if (suppressResetTimerRef.current) {
      clearTimeout(suppressResetTimerRef.current);
      suppressResetTimerRef.current = null;
    }
  }, []);

  const markDismissClick = useCallback(() => {
    if (!suppressDismissClickRef) return;
    clearSuppressResetTimer();
    suppressDismissClickRef.current = true;
  }, [suppressDismissClickRef, clearSuppressResetTimer]);

  const scheduleDismissClickReset = useCallback(() => {
    if (!suppressDismissClickRef?.current) return;
    clearSuppressResetTimer();
    suppressResetTimerRef.current = setTimeout(() => {
      suppressResetTimerRef.current = null;
      if (suppressDismissClickRef) {
        suppressDismissClickRef.current = false;
      }
    }, 400);
  }, [suppressDismissClickRef, clearSuppressResetTimer]);

  useEffect(() => {
    return () => {
      clearSuppressResetTimer();
      if (suppressDismissClickRef) {
        suppressDismissClickRef.current = false;
      }
    };
  }, [clearSuppressResetTimer, suppressDismissClickRef]);

  const cfiMetaByCfi = useMemo(() => {
    const map = new Map<string, HighlightCfiMeta>();
    for (const hl of notedHighlights) {
      const cfiBase = normalizeCfiBase(hl.cfi, true);
      let spinePos: number | null = null;
      try {
        const parsed = new EpubCFI(hl.cfi) as any;
        if (
          typeof parsed?.spinePos === "number" &&
          Number.isFinite(parsed.spinePos) &&
          parsed.spinePos >= 0
        ) {
          spinePos = parsed.spinePos;
        }
      } catch {
        spinePos = null;
      }
      map.set(hl.cfi, { cfiBase, spinePos });
    }
    return map;
  }, [notedHighlights]);

  const cfiMetaByCfiRef = useRef(cfiMetaByCfi);
  cfiMetaByCfiRef.current = cfiMetaByCfi;

  const activePopupHighlight = useMemo(
    () =>
      activePopupCfi
        ? notedHighlights.find((hl) => hl.cfi === activePopupCfi) ?? null
        : null,
    [activePopupCfi, notedHighlights],
  );

  // Close popup if overlay/context card opens or if the note was removed/deleted
  useEffect(() => {
    if (hidden || hasContextCard) {
      setActivePopupCfi(null);
      return;
    }
    if (
      activePopupCfi &&
      !notedHighlights.some(
        (hl) => hl.cfi === activePopupCfi && Boolean(hl.note?.trim()),
      )
    ) {
      setActivePopupCfi(null);
    }
  }, [hidden, hasContextCard, activePopupCfi, notedHighlights]);

  const clearSettleTimers = useCallback(() => {
    for (const timer of settleTimersRef.current) {
      clearTimeout(timer);
    }
    settleTimersRef.current = [];
  }, []);

  const updatePopupElementPosition = useCallback(
    (anchor: AnchorPoint, metrics?: PopupMetrics | null) => {
      const popupEl = popupRef.current;
      const viewportEl = viewportRef.current;
      if (!popupEl || !viewportEl) return;

      const popupWidth = metrics ? metrics.popupWidth : popupEl.offsetWidth;
      const popupHeight = metrics ? metrics.popupHeight : popupEl.offsetHeight;
      const viewportWidth = metrics
        ? metrics.viewportWidth
        : viewportEl.clientWidth;
      const viewportHeight = metrics
        ? metrics.viewportHeight
        : viewportEl.clientHeight;

      const coords = computePopupCoords(
        anchor,
        popupWidth,
        popupHeight,
        viewportWidth,
        viewportHeight,
        showTtsBarRef.current,
      );
      popupEl.style.left = `${coords.left}px`;
      popupEl.style.top = `${coords.top}px`;
      popupEl.style.visibility = "visible";
    },
    [viewportRef],
  );

  const updatePositions = useCallback(() => {
    const viewportEl = viewportRef.current;
    const viewerEl = viewerRef.current;
    const highlights = notedHighlightsRef.current;

    if (
      hiddenRef.current ||
      !viewportEl ||
      !viewerEl ||
      !rendition ||
      highlights.length === 0
    ) {
      dotAnchorsRef.current.clear();
      buttonRefs.current.forEach((btn, cfi) => {
        const prev = lastBtnStateRef.current.get(cfi);
        if (!prev || prev.visible) {
          btn.style.display = "none";
          lastBtnStateRef.current.set(cfi, { visible: false, x: 0, y: 0 });
        }
      });
      return;
    }

    const viewportRect = viewportEl.getBoundingClientRect();
    const viewerRect = viewerEl.getBoundingClientRect();
    const nextAnchors = new Map<string, AnchorPoint>();

    // Read popup metrics before writing any button styles to avoid forced sync layout
    const popupCfi = activePopupCfiRef.current;
    const popupEl = popupCfi ? popupRef.current : null;
    const popupMetrics: PopupMetrics | null =
      popupEl && popupCfi
        ? {
            popupWidth: popupEl.offsetWidth,
            popupHeight: popupEl.offsetHeight,
            viewportWidth: viewportEl.clientWidth,
            viewportHeight: viewportEl.clientHeight,
          }
        : null;

    let rawContents: any = null;
    try {
      rawContents = rendition.getContents?.();
    } catch {
      rawContents = null;
    }
    const allContents: any[] = Array.isArray(rawContents)
      ? rawContents
      : rawContents
        ? [rawContents]
        : [];
    const contentEntries: Array<{
      contents: any;
      doc: Document;
      iframeRect: DOMRect;
    }> = [];
    for (const contents of allContents) {
      const doc = contents?.document as Document | undefined;
      const iframeEl =
        (contents?.window?.frameElement as Element | null) ?? null;
      if (!doc || !iframeEl) continue;
      contentEntries.push({
        contents,
        doc,
        iframeRect: iframeEl.getBoundingClientRect(),
      });
    }

    for (const hl of highlights) {
      const meta = cfiMetaByCfiRef.current.get(hl.cfi);

      for (const entry of contentEntries) {
        if (
          !doesHighlightBelongToContents(
            hl.cfi,
            meta,
            entry.contents,
            bookRef.current,
          )
        ) {
          continue;
        }

        const range = getCachedRange(
          rangeCacheRef.current,
          hl.cfi,
          entry.doc,
          entry.contents,
        );
        if (!range) continue;

        const startRect = getHighlightStartRect(range);
        if (!startRect) continue;

        const absLeft = entry.iframeRect.left + startRect.left;
        const absRight = entry.iframeRect.left + startRect.right;
        const absTop = entry.iframeRect.top + startRect.top;
        const absBottom = entry.iframeRect.top + startRect.bottom;

        const isVisible =
          absRight >= viewerRect.left - VIEWER_VISIBILITY_MARGIN_PX &&
          absLeft <= viewerRect.right + VIEWER_VISIBILITY_MARGIN_PX &&
          absBottom >= viewerRect.top - VIEWER_VISIBILITY_MARGIN_PX &&
          absTop <= viewerRect.bottom + VIEWER_VISIBILITY_MARGIN_PX;

        if (isVisible) {
          nextAnchors.set(hl.cfi, {
            x: absLeft - 1 - viewportRect.left,
            y: absTop + 1 - viewportRect.top,
          });
        }
        break;
      }
    }

    dotAnchorsRef.current = nextAnchors;

    for (const hl of highlights) {
      const btn = buttonRefs.current.get(hl.cfi);
      if (!btn) continue;
      const anchor = nextAnchors.get(hl.cfi);
      const prev = lastBtnStateRef.current.get(hl.cfi);
      if (anchor) {
        if (!prev || !prev.visible) {
          btn.style.display = "flex";
        }
        if (!prev || !prev.visible || prev.x !== anchor.x || prev.y !== anchor.y) {
          btn.style.transform = `translate3d(${anchor.x - HIT_HALF_PX}px, ${anchor.y - HIT_HALF_PX}px, 0)`;
          lastBtnStateRef.current.set(hl.cfi, {
            visible: true,
            x: anchor.x,
            y: anchor.y,
          });
        }
      } else if (!prev || prev.visible) {
        btn.style.display = "none";
        lastBtnStateRef.current.set(hl.cfi, { visible: false, x: 0, y: 0 });
      }
    }

    if (popupCfi) {
      const anchor = nextAnchors.get(popupCfi);
      if (!anchor) {
        setActivePopupCfi(null);
      } else {
        updatePopupElementPosition(anchor, popupMetrics);
      }
    }
  }, [rendition, viewerRef, viewportRef, updatePopupElementPosition]);

  const scheduleUpdate = useCallback(() => {
    if (hiddenRef.current || notedHighlightsRef.current.length === 0) return;
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      updatePositions();
    });
  }, [updatePositions]);

  const scheduleSettledUpdates = useCallback(() => {
    clearSettleTimers();
    scheduleUpdate();
    settleTimersRef.current.push(setTimeout(scheduleUpdate, 120));
    settleTimersRef.current.push(setTimeout(scheduleUpdate, 380));
  }, [clearSettleTimers, scheduleUpdate]);

  // Position popup before paint on initial open / content change
  useLayoutEffect(() => {
    if (!activePopupCfi || !activePopupHighlight || hidden) return;
    const anchor = dotAnchorsRef.current.get(activePopupCfi);
    if (!anchor) {
      setActivePopupCfi(null);
      return;
    }
    updatePopupElementPosition(anchor);
  }, [
    activePopupCfi,
    activePopupHighlight,
    hidden,
    showTtsBar,
    updatePopupElementPosition,
  ]);

  // Track layout, scroll, resize, and iframe outside-click dismissal (only when notes exist)
  useEffect(() => {
    const viewerEl = viewerRef.current;
    if (!rendition || !viewerEl || !hasNotedHighlights) return;

    const boundWindows = new WeakSet<Window>();
    const boundDocs = new WeakSet<Document>();
    const docCleanups: Array<() => void> = [];

    const handleDocOutsidePointerDown = () => {
      if (activePopupCfiRef.current) {
        markDismissClick();
        setActivePopupCfi(null);
      }
    };

    const bindIframeListeners = (doc: Document | null | undefined) => {
      if (!doc) return;
      const win = doc.defaultView;
      if (win && !boundWindows.has(win)) {
        boundWindows.add(win);
        win.addEventListener("scroll", scheduleUpdate, { passive: true });
        docCleanups.push(() => {
          win.removeEventListener("scroll", scheduleUpdate);
        });
      }
      if (!boundDocs.has(doc)) {
        boundDocs.add(doc);
        doc.addEventListener("mousedown", handleDocOutsidePointerDown, {
          capture: true,
          passive: true,
        });
        doc.addEventListener("touchstart", handleDocOutsidePointerDown, {
          capture: true,
          passive: true,
        });
        doc.addEventListener("mouseup", scheduleDismissClickReset, {
          capture: true,
          passive: true,
        });
        doc.addEventListener("touchend", scheduleDismissClickReset, {
          capture: true,
          passive: true,
        });
        doc.addEventListener("touchcancel", scheduleDismissClickReset, {
          capture: true,
          passive: true,
        });
        docCleanups.push(() => {
          doc.removeEventListener("mousedown", handleDocOutsidePointerDown, true);
          doc.removeEventListener(
            "touchstart",
            handleDocOutsidePointerDown,
            true,
          );
          doc.removeEventListener("mouseup", scheduleDismissClickReset, true);
          doc.removeEventListener("touchend", scheduleDismissClickReset, true);
          doc.removeEventListener(
            "touchcancel",
            scheduleDismissClickReset,
            true,
          );
        });
      }
    };

    const bindAllRenderedViews = () => {
      try {
        const raw = rendition.getContents?.();
        const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
        list.forEach((contents: any) => bindIframeListeners(contents?.document));
      } catch {
        // Ignore if rendition is tearing down
      }
    };

    const handleRendered = (_section?: unknown, viewOrContents?: any) => {
      bindIframeListeners(
        viewOrContents?.document ?? viewOrContents?.contents?.document,
      );
      bindAllRenderedViews();
      scheduleSettledUpdates();
    };

    const handleRelocated = () => {
      if (readingModeRef.current === "paginated" && activePopupCfiRef.current) {
        setActivePopupCfi(null);
      }
      bindAllRenderedViews();
      scheduleSettledUpdates();
    };

    const handleResized = () => {
      scheduleSettledUpdates();
    };

    bindAllRenderedViews();
    rendition.on("rendered", handleRendered);
    rendition.on("relocated", handleRelocated);
    rendition.on("resized", handleResized);

    viewerEl.addEventListener("scroll", scheduleUpdate, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointerup", scheduleDismissClickReset, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointercancel", scheduleDismissClickReset, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", scheduleSettledUpdates);
    window.visualViewport?.addEventListener("resize", scheduleSettledUpdates);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleSettledUpdates);
      resizeObserver.observe(viewerEl);
      if (viewportRef.current) {
        resizeObserver.observe(viewportRef.current);
      }
    }

    scheduleSettledUpdates();

    return () => {
      clearSettleTimers();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      rendition.off("rendered", handleRendered);
      rendition.off("relocated", handleRelocated);
      rendition.off("resized", handleResized);
      viewerEl.removeEventListener("scroll", scheduleUpdate, true);
      document.removeEventListener(
        "pointerup",
        scheduleDismissClickReset,
        true,
      );
      document.removeEventListener(
        "pointercancel",
        scheduleDismissClickReset,
        true,
      );
      window.removeEventListener("resize", scheduleSettledUpdates);
      window.visualViewport?.removeEventListener(
        "resize",
        scheduleSettledUpdates,
      );
      resizeObserver?.disconnect();
      docCleanups.forEach((cleanup) => cleanup());
    };
  }, [
    rendition,
    viewerRef,
    viewportRef,
    hasNotedHighlights,
    scheduleUpdate,
    scheduleSettledUpdates,
    clearSettleTimers,
    markDismissClick,
    scheduleDismissClickReset,
  ]);

  // Reposition when highlights, typography, theme, chrome visibility, or mode change
  useEffect(() => {
    scheduleSettledUpdates();
  }, [
    notedHighlights,
    fontSize,
    theme,
    readingMode,
    showHeaderFooter,
    hidden,
    scheduleSettledUpdates,
  ]);

  // Back/Escape closes the note popup.
  useEffect(() => {
    if (!activePopupCfi) return;
    return registerBackHandler(() => {
      setActivePopupCfi(null);
      return true;
    });
  }, [activePopupCfi]);

  // Close popup when clicking outside in the outer document
  useEffect(() => {
    if (!activePopupCfi) return;

    const handleOuterPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (
        target?.closest?.("[data-note-popup]") ||
        target?.closest?.("[data-note-indicator]")
      ) {
        return;
      }
      if (target && viewerRef.current?.contains(target)) {
        markDismissClick();
      }
      setActivePopupCfi(null);
    };

    document.addEventListener("pointerdown", handleOuterPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleOuterPointerDown, true);
    };
  }, [activePopupCfi, viewerRef, markDismissClick]);

  if (hidden || !hasNotedHighlights) {
    return null;
  }

  return (
    <>
      {/* Semi-transparent circular yellow-ish indicators at each noted highlight's start */}
      <div className="pointer-events-none absolute inset-0 z-[6] overflow-hidden">
        {notedHighlights.map((hl) => {
          const isOpen = activePopupCfi === hl.cfi;
          return (
            <button
              key={hl.cfi}
              ref={(el) => {
                if (el) {
                  buttonRefs.current.set(hl.cfi, el);
                } else {
                  buttonRefs.current.delete(hl.cfi);
                  lastBtnStateRef.current.delete(hl.cfi);
                }
              }}
              type="button"
              data-note-indicator="true"
              aria-label="View highlight note"
              aria-expanded={isOpen}
              title="View note"
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setActivePopupCfi((prev) => (prev === hl.cfi ? null : hl.cfi));
              }}
              style={{
                width: `${HIT_SIZE_PX}px`,
                height: `${HIT_SIZE_PX}px`,
                display: "none",
                left: 0,
                top: 0,
              }}
              className="pointer-events-auto group absolute items-center justify-center rounded-full cursor-pointer focus:outline-none"
            >
              <span
                className={`block w-4 h-4 rounded-full border-2 border-neo-border bg-neo-accent transition-[transform,opacity] duration-150 ${
                  isOpen
                    ? "opacity-100 scale-110"
                    : "opacity-70 group-hover:opacity-100 group-hover:scale-110"
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Note popup shown when an indicator is clicked; clicking it opens HighlightNoteModal */}
      {activePopupHighlight && activePopupHighlight.note?.trim() && (
        <div
          ref={popupRef}
          data-note-popup="true"
          role="button"
          tabIndex={0}
          aria-label="Edit highlight note"
          title="Click to edit note"
          style={{ left: "0px", top: "0px", visibility: "hidden" }}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const targetCfi = activePopupHighlight.cfi;
            setActivePopupCfi(null);
            onOpenNoteModal(targetCfi);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              const targetCfi = activePopupHighlight.cfi;
              setActivePopupCfi(null);
              onOpenNoteModal(targetCfi);
            }
          }}
          className="neo-scroll group absolute z-[14] w-fit max-w-[min(260px,calc(100%-16px))] max-h-48 overflow-y-auto rounded-neo px-3 py-2.5 neo-floating cursor-pointer text-left"
        >
          <div className="flex items-start gap-2">
            <span className="mt-1 inline-block w-2 h-2 shrink-0 bg-neo-accent border border-neo-border" aria-hidden="true" />
            <p className="text-xs leading-relaxed whitespace-pre-wrap break-words min-w-0 flex-1 font-medium">
              {activePopupHighlight.note.trim()}
            </p>
            <svg
              className="w-3.5 h-3.5 shrink-0 mt-0.5 transition-opacity opacity-60 group-hover:opacity-100 text-neo-muted group-hover:text-neo-ink"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </div>
        </div>
      )}
    </>
  );
}

export default memo(HighlightNoteIndicators);