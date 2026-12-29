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
}

const needsSpaceBetween = (prev: string, next: string): boolean => {
  if (!prev || !next) return false;
  return !/\s$/.test(prev) && !/^\s/.test(next);
};

type ExtractedBlock =
  | { kind: "text"; key: string; top: number; passage: PdfPagePassage }
  | { kind: "image"; key: string; top: number; image: PdfPageImage };

interface ImageHoldState {
  pointerId: number;
  imageUrl: string;
  startX: number;
  startY: number;
  startTime: number;
  ready: boolean;
  moved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

function PdfExtractedPage({
  session,
  pageNumber,
  registry,
  onOpenImage,
  onPageReady,
}: PdfExtractedPageProps) {
  const pageElRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const spanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const imageHoldRef = useRef<ImageHoldState | null>(null);
  const lastTouchAtRef = useRef(0);
  const onPageReadyRef = useRef(onPageReady);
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

  const clearHoldTimer = useCallback(() => {
    const hold = imageHoldRef.current;
    if (hold?.timer) {
      clearTimeout(hold.timer);
      hold.timer = null;
    }
  }, []);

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
    };
  }, [clearHoldTimer, session, pageNumber]);

  useLayoutEffect(() => {
    if (!model) return;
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
  }, [model, pageNumber, registry]);

  const handleImagePointerDown = (
    image: PdfPageImage,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType !== "touch") return;
    // A tap that dismisses an open highlight/selection card must not leak into
    // an image long-press on the same gesture.
    if (document.querySelector("[data-reader-context-card]")) return;
    lastTouchAtRef.current = Date.now();
    clearHoldTimer();
    setHeldImageId(null);
    const pointerId = event.pointerId;
    const hold: ImageHoldState = {
      pointerId,
      imageUrl: image.url,
      startX: event.clientX,
      startY: event.clientY,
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
  };

  const handleImagePointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType !== "touch") return;
    const hold = imageHoldRef.current;
    if (!hold || hold.pointerId !== event.pointerId) return;
    if (
      Math.hypot(
        event.clientX - hold.startX,
        event.clientY - hold.startY,
      ) > 10
    ) {
      hold.moved = true;
      clearHoldTimer();
      setHeldImageId(null);
    }
  };

  const finishImageHold = (
    event: React.PointerEvent<HTMLButtonElement>,
    cancelled: boolean,
  ) => {
    if (event.pointerType !== "touch") return;
    const hold = imageHoldRef.current;
    if (!hold || hold.pointerId !== event.pointerId) return;
    clearHoldTimer();
    imageHoldRef.current = null;
    setHeldImageId(null);
    const movedNow =
      Math.hypot(event.clientX - hold.startX, event.clientY - hold.startY) > 10;
    const heldLongEnough =
      hold.ready || Date.now() - hold.startTime >= IMAGE_HOLD_MS;
    if (
      cancelled ||
      hold.moved ||
      movedNow ||
      !heldLongEnough
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    lastTouchAtRef.current = Date.now();
    onOpenImage?.(hold.imageUrl);
  };

  const handleImageDoubleClick = (
    image: PdfPageImage,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (Date.now() - lastTouchAtRef.current < 800) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenImage?.(image.url);
  };

  const handleImageClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    // Images open by long-press (touch) or double-click (mouse), like EPUB.
    event.preventDefault();
    event.stopPropagation();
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
  const isLoading = !model || (images === null && !hasText);

  return (
    <section
      ref={pageElRef}
      className="neo-pdf-text-page"
      data-pdf-page-number={pageNumber}
      data-pdf-text-page="true"
      data-pdf-page-loading={isLoading ? "true" : undefined}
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
                    style={{ width: `${widthPercent}%` }}
                    aria-label={`Open page ${pageNumber} image`}
                    onPointerDown={(event) =>
                      handleImagePointerDown(image, event)
                    }
                    onPointerMove={handleImagePointerMove}
                    onPointerUp={(event) => finishImageHold(event, false)}
                    onPointerCancel={(event) => finishImageHold(event, true)}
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
            let previousStr = "";
            for (
              let itemIndex = passage.itemStartIndex;
              itemIndex <= passage.itemEndIndex;
              itemIndex++
            ) {
              const item = model!.items[itemIndex];
              if (!item || item.str.length === 0) continue;
              if (
                nodes.length > 0 &&
                needsSpaceBetween(previousStr, item.str)
              ) {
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
              previousStr = item.str;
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
