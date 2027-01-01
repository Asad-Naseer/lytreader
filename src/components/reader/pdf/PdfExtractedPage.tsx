import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PdfPageImage, PdfSession } from "../../../pdf/pdfSession";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import {
  getPdfPagePassages,
  type PdfPagePassage,
} from "../../../pdf/pdfPassages";
import {
  createPdfPageRuntime,
  type PdfPageRegistry,
} from "./pdfPageRuntime";

const IMAGE_HOLD_MS = 320;

interface PdfExtractedPageProps {
  session: PdfSession;
  pageNumber: number;
  registry: PdfPageRegistry;
  onOpenImage?: (url: string) => void;
  onPageReady?: (pageNumber: number) => void;
  topPadding?: number;
  topMargin?: number;
  columnBreakBefore?: boolean;
}

type ExtractedBlock =
  | { kind: "text"; key: string; top: number; passage: PdfPagePassage }
  | { kind: "image"; key: string; top: number; image: PdfPageImage };

interface ImageHoldState {
  touchId: number;
  imageUrl: string;
  startX: number;
  startY: number;
  startTime: number;
  ready: boolean;
  moved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const findTouchById = (list: TouchList, id: number): Touch | null => {
  for (let i = 0; i < list.length; i++) {
    if (list[i].identifier === id) return list[i];
  }
  return null;
};

function PdfExtractedPage({
  session,
  pageNumber,
  registry,
  onOpenImage,
  onPageReady,
  topPadding,
  topMargin,
  columnBreakBefore,
}: PdfExtractedPageProps) {
  const pageElRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const spanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const imageHoldRef = useRef<ImageHoldState | null>(null);
  const lastTouchAtRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const onPageReadyRef = useRef(onPageReady);
  const onOpenImageRef = useRef(onOpenImage);
  const [model, setModel] = useState<PdfPageTextModel | null>(() =>
    session.getCachedPageText(pageNumber),
  );
  const [images, setImages] = useState<PdfPageImage[] | null>(() =>
    session.getCachedPageImages(pageNumber),
  );
  const [heldImageId, setHeldImageId] = useState<string | null>(null);

  useEffect(() => {
    onPageReadyRef.current = onPageReady;
  }, [onPageReady]);

  useEffect(() => {
    onOpenImageRef.current = onOpenImage;
  }, [onOpenImage]);

  const clearHoldTimer = useCallback(() => {
    const hold = imageHoldRef.current;
    if (hold?.timer) {
      clearTimeout(hold.timer);
      hold.timer = null;
    }
  }, []);

  // Window listeners for an active image long-press are attached only while
  // a hold is actually in progress. Attaching them per mounted page for its
  // whole lifetime left several non-passive touchmove/wheel listeners on
  // window, which delayed touch scrolling in the reader.
  const attachedHoldListenersRef = useRef<{
    start: (event: TouchEvent) => void;
    move: (event: TouchEvent) => void;
    end: (event: TouchEvent) => void;
    cancel: (event: TouchEvent) => void;
    wheel: (event: WheelEvent) => void;
  } | null>(null);

  const detachHoldListeners = useCallback(() => {
    const attached = attachedHoldListenersRef.current;
    if (!attached) return;
    attachedHoldListenersRef.current = null;
    window.removeEventListener("touchstart", attached.start);
    window.removeEventListener("touchmove", attached.move);
    window.removeEventListener("touchend", attached.end);
    window.removeEventListener("touchcancel", attached.cancel);
    window.removeEventListener("wheel", attached.wheel);
  }, []);

  const cancelHold = () => {
    if (!imageHoldRef.current) return;
    clearHoldTimer();
    imageHoldRef.current = null;
    setHeldImageId(null);
    detachHoldListeners();
  };

  const handleHoldTouchStart = (event: TouchEvent) => {
    if (event.touches.length > 1) cancelHold();
  };

  const handleHoldTouchMove = (event: TouchEvent) => {
    const hold = imageHoldRef.current;
    if (!hold) return;
    if (event.touches.length > 1) {
      cancelHold();
      return;
    }
    // Once the hold indication is active, lock scrolling while keeping the
    // single-finger hold alive.
    if (hold.ready) {
      if (event.cancelable) event.preventDefault();
      return;
    }
    const touch = findTouchById(event.touches, hold.touchId);
    if (!touch) return;
    if (
      Math.hypot(touch.clientX - hold.startX, touch.clientY - hold.startY) >
      10
    ) {
      hold.moved = true;
      cancelHold();
    }
  };

  const handleHoldTouchEnd = (event: TouchEvent) => {
    const hold = imageHoldRef.current;
    if (!hold) return;
    const touch = findTouchById(event.changedTouches, hold.touchId);
    if (!touch) return;
    if (event.touches.length > 0) {
      // Another finger is still down: never open from a multi-touch gesture.
      cancelHold();
      return;
    }
    clearHoldTimer();
    imageHoldRef.current = null;
    setHeldImageId(null);
    detachHoldListeners();
    const moved =
      hold.moved ||
      (!hold.ready &&
        Math.hypot(
          touch.clientX - hold.startX,
          touch.clientY - hold.startY,
        ) > 10);
    const heldLongEnough =
      hold.ready || Date.now() - hold.startTime >= IMAGE_HOLD_MS;
    if (moved || !heldLongEnough) return;
    if (event.cancelable) event.preventDefault();
    lastTouchAtRef.current = Date.now();
    suppressClickUntilRef.current = Date.now() + 650;
    onOpenImageRef.current?.(hold.imageUrl);
  };

  const handleHoldTouchCancel = (event: TouchEvent) => {
    const hold = imageHoldRef.current;
    if (!hold) return;
    if (!findTouchById(event.changedTouches, hold.touchId)) return;
    clearHoldTimer();
    imageHoldRef.current = null;
    setHeldImageId(null);
    detachHoldListeners();
  };

  const handleHoldWheel = (event: WheelEvent) => {
    if (imageHoldRef.current?.ready && event.cancelable) {
      event.preventDefault();
    }
  };

  const attachHoldListeners = () => {
    if (attachedHoldListenersRef.current) return;
    const handlers = {
      start: handleHoldTouchStart,
      move: handleHoldTouchMove,
      end: handleHoldTouchEnd,
      cancel: handleHoldTouchCancel,
      wheel: handleHoldWheel,
    };
    attachedHoldListenersRef.current = handlers;
    window.addEventListener("touchstart", handlers.start, { passive: true });
    window.addEventListener("touchmove", handlers.move, { passive: false });
    window.addEventListener("touchend", handlers.end, { passive: false });
    window.addEventListener("touchcancel", handlers.cancel, { passive: true });
    window.addEventListener("wheel", handlers.wheel, { passive: false });
  };

  useEffect(() => {
    return () => {
      detachHoldListeners();
    };
  }, [detachHoldListeners]);

  useEffect(() => {
    let cancelled = false;
    const cachedModel = session.getCachedPageText(pageNumber);
    const cachedImages = session.getCachedPageImages(pageNumber);
    setModel(cachedModel);
    setImages(cachedImages);
    if (!cachedModel) {
      void session
        .getPageText(pageNumber)
        .catch(() => ({
          pageNumber,
          flatText: "",
          items: [],
          chars: 0,
        }))
        .then((loadedModel) => {
          if (!cancelled) setModel(loadedModel);
        });
    }
    if (!cachedImages) {
      void session
        .getPageImages(pageNumber)
        .catch(() => [])
        .then((loadedImages) => {
          if (!cancelled) setImages(loadedImages);
        });
    }
    return () => {
      cancelled = true;
      clearHoldTimer();
      imageHoldRef.current = null;
      detachHoldListeners();
    };
  }, [clearHoldTimer, detachHoldListeners, session, pageNumber]);

  useLayoutEffect(() => {
    // Wait for both text and image metadata before registering the runtime:
    // the page renders its text spans only once loading finishes, and refs are
    // populated during that commit. Rebuilding when images arrive also keeps
    // the runtime's text-node map in sync with the rendered spans.
    if (!model || images === null) return;
    const pageEl = pageElRef.current;
    const contentEl = contentRef.current;
    if (!pageEl || !contentEl) return;
    const textDivs: HTMLElement[] = [];
    const spanSnapshot = spanRefs.current;
    for (let i = 0; i < spanSnapshot.length; i++) {
      const span = spanSnapshot[i];
      if (span) textDivs[i] = span;
    }
    const runtime = createPdfPageRuntime({
      pageNumber,
      pageEl,
      textLayerEl: contentEl,
      textModel: model,
      textDivs,
      scale: 1,
    });
    registry.set(runtime);
    onPageReadyRef.current?.(pageNumber);
    return () => {
      registry.delete(pageNumber);
    };
  }, [images, model, pageNumber, registry]);

  const handleImageTouchStart = (
    image: PdfPageImage,
    event: React.TouchEvent<HTMLButtonElement>,
  ) => {
    if (event.touches.length > 1) {
      cancelHold();
      return;
    }
    if (imageHoldRef.current) return;
    if (event.touches.length !== 1) return;
    // A tap that dismisses an open highlight/selection card must not leak into
    // an image long-press on the same gesture.
    if (document.querySelector("[data-reader-context-card]")) return;
    const touch = event.changedTouches[0] ?? event.touches[0];
    if (!touch) return;
    lastTouchAtRef.current = Date.now();
    clearHoldTimer();
    setHeldImageId(null);
    const hold: ImageHoldState = {
      touchId: touch.identifier,
      imageUrl: image.url,
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      ready: false,
      moved: false,
      timer: null,
    };
    hold.timer = setTimeout(() => {
      const active = imageHoldRef.current;
      if (!active || active !== hold || active.moved) return;
      active.timer = null;
      active.ready = true;
      setHeldImageId(image.id);
      try {
        navigator.vibrate?.(12);
      } catch {
        // Ignore unsupported vibration
      }
    }, IMAGE_HOLD_MS);
    imageHoldRef.current = hold;
    attachHoldListeners();
  };

  const handleImageDoubleClick = (
    image: PdfPageImage,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (Date.now() - lastTouchAtRef.current < 800) return;
    event.preventDefault();
    event.stopPropagation();
    lastTouchAtRef.current = Date.now();
    suppressClickUntilRef.current = Date.now() + 650;
    onOpenImage?.(image.url);
  };

  const handleImageClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    // Suppress only the synthetic click produced by the long-press /
    // double-click that opens the viewer. Normal single clicks/taps should
    // bubble to the reader surface so bars/page turns behave normally.
    if (Date.now() < suppressClickUntilRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const passages = useMemo(
    () => (model ? getPdfPagePassages(model) : []),
    [model],
  );
  const blocks = useMemo(() => {
    if (!model) return [] as ExtractedBlock[];
    const next: ExtractedBlock[] = [];
    passages.forEach((passage, passageIndex) => {
      next.push({
        kind: "text",
        key: `text-${passageIndex}`,
        top: passage.top,
        passage,
      });
    });
    (images ?? []).forEach((image) => {
      next.push({
        kind: "image",
        key: image.id,
        top: image.top,
        image,
      });
    });
    next.sort((a, b) => a.top - b.top);
    return next;
  }, [images, model, passages]);

  const hasText = Boolean(model?.flatText.trim());
  const isLoading = !model || images === null;

  return (
    <section
      ref={pageElRef}
      className={`neo-pdf-text-page${
        columnBreakBefore ? " neo-pdf-text-page--column-break" : ""
      }`}
      data-pdf-page-number={pageNumber}
      data-pdf-text-page="true"
      data-pdf-page-loading={isLoading ? "true" : undefined}
      style={
        topPadding !== undefined || topMargin !== undefined
          ? {
              ...(topPadding !== undefined
                ? { paddingTop: `${Math.max(0, topPadding)}px` }
                : {}),
              ...(topMargin !== undefined
                ? { marginTop: `${topMargin}px` }
                : {}),
            }
          : undefined
      }
    >
      <span className="neo-pdf-text-page__label" aria-hidden="true">
        Page {pageNumber}
      </span>
      <div ref={contentRef} className="neo-pdf-text-page__content">
        {isLoading ? (
          <p className="neo-pdf-text-page__empty">Loading page…</p>
        ) : !hasText && blocks.length === 0 ? (
          <p className="neo-pdf-text-page__empty">
            No readable text on this page.
          </p>
        ) : (
          blocks.map((block) => {
            if (block.kind === "image") {
              const image = block.image;
              const widthPercent =
                image.pageWidth > 0
                  ? Math.max(
                      8,
                      Math.min(100, (image.width / image.pageWidth) * 100),
                    )
                  : 100;
              const aspectRatio =
                image.naturalWidth > 0 && image.naturalHeight > 0
                  ? image.naturalWidth / image.naturalHeight
                  : image.width > 0 && image.height > 0
                    ? image.width / image.height
                    : 1;
              const held = heldImageId === image.id;
              return (
                <figure
                  key={block.key}
                  className="neo-pdf-text-figure"
                  data-pdf-extracted-image="true"
                >
                  <button
                    type="button"
                    className={`neo-pdf-text-figure__button${
                      held ? " neo-pdf-text-figure__button--held" : ""
                    }`}
                    style={{
                      width: `min(${widthPercent}%, calc(var(--neo-pdf-extracted-image-max-height, 68vh) * ${aspectRatio}))`,
                      aspectRatio: `${aspectRatio}`,
                    }}
                    aria-label={`Open page ${pageNumber} image`}
                    onMouseDown={(event) => event.preventDefault()}
                    onTouchStart={(event) => handleImageTouchStart(image, event)}
                    onDoubleClick={(event) =>
                      handleImageDoubleClick(image, event)
                    }
                    onClick={handleImageClick}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                  >
                    <img
                      src={image.url}
                      alt={`Page ${pageNumber} image`}
                      width={image.naturalWidth}
                      height={image.naturalHeight}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                    />
                  </button>
                </figure>
              );
            }
            const passage = block.passage;
            const nodes: React.ReactNode[] = [];
            let previousEnd: number | null = null;
            for (
              let itemIndex = passage.itemStartIndex;
              itemIndex <= passage.itemEndIndex;
              itemIndex++
            ) {
              const item = model!.items[itemIndex];
              if (!item || item.str.length === 0) continue;
              // Mirror the separators stored in flatText (space/newline)
              // instead of inserting a space between every pair of runs;
              // styled headings split into multiple runs must stay contiguous.
              if (previousEnd !== null && item.start > previousEnd) {
                nodes.push(" ");
              }
              nodes.push(
                <span
                  key={`${block.key}-${itemIndex}`}
                  data-pdf-item-index={itemIndex}
                  ref={(el) => {
                    if (el) spanRefs.current[itemIndex] = el;
                  }}
                >
                  {item.str}
                </span>,
              );
              previousEnd = item.end;
            }
            return (
              <p key={block.key} className="neo-pdf-text-page__paragraph">
                {nodes.map((node, i) => (
                  <Fragment key={i}>{node}</Fragment>
                ))}
              </p>
            );
          })
        )}
      </div>
    </section>
  );
}

export default memo(PdfExtractedPage);
