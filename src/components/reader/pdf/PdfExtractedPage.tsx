import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  PdfPageImage,
  PdfSession,
} from "../../../pdf/pdfSession";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import {
  getPdfPagePassages,
  type PdfPagePassage,
} from "../../../pdf/pdfPassages";
import {
  createPdfPageRuntime,
  type PdfPageRegistry,
} from "./pdfPageRuntime";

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
  const imageLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const imageLongPressOpenedRef = useRef(false);
  const imageLongPressMovedRef = useRef(false);
  const imagePointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const imageLongPressResetRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const onPageReadyRef = useRef(onPageReady);
  const [model, setModel] = useState<PdfPageTextModel | null>(null);
  const [images, setImages] = useState<PdfPageImage[]>([]);

  useEffect(() => {
    onPageReadyRef.current = onPageReady;
  }, [onPageReady]);

  useEffect(() => {
    let cancelled = false;
    setModel(null);
    setImages([]);
    void Promise.all([
      session.getPageText(pageNumber).catch(() => ({
        pageNumber,
        flatText: "",
        items: [],
        chars: 0,
      })),
      session.getPageImages(pageNumber).catch(() => []),
    ]).then(([loadedModel, loadedImages]) => {
      if (cancelled) return;
      setModel(loadedModel);
      setImages(loadedImages);
    });
    return () => {
      cancelled = true;
    };
  }, [session, pageNumber]);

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

  useEffect(() => {
    return () => {
      if (imageLongPressTimerRef.current) {
        clearTimeout(imageLongPressTimerRef.current);
        imageLongPressTimerRef.current = null;
      }
      if (imageLongPressResetRef.current) {
        clearTimeout(imageLongPressResetRef.current);
        imageLongPressResetRef.current = null;
      }
    };
  }, []);

  const clearImageLongPress = () => {
    if (imageLongPressTimerRef.current) {
      clearTimeout(imageLongPressTimerRef.current);
      imageLongPressTimerRef.current = null;
    }
  };

  const handleImagePointerDown = (
    image: PdfPageImage,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType !== "touch") return;
    imageLongPressOpenedRef.current = false;
    imageLongPressMovedRef.current = false;
    imagePointerStartRef.current = { x: event.clientX, y: event.clientY };
    clearImageLongPress();
    imageLongPressTimerRef.current = setTimeout(() => {
      imageLongPressTimerRef.current = null;
      imageLongPressOpenedRef.current = true;
      onOpenImage?.(image.url);
      if (imageLongPressResetRef.current) {
        clearTimeout(imageLongPressResetRef.current);
      }
      imageLongPressResetRef.current = setTimeout(() => {
        imageLongPressResetRef.current = null;
        imageLongPressOpenedRef.current = false;
      }, 600);
    }, 380);
  };

  const handleImagePointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType !== "touch") return;
    const start = imagePointerStartRef.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      imageLongPressMovedRef.current = true;
      clearImageLongPress();
    }
  };

  const handleImageClick = (
    image: PdfPageImage,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (imageLongPressOpenedRef.current || imageLongPressMovedRef.current) {
      imageLongPressOpenedRef.current = false;
      imageLongPressMovedRef.current = false;
      return;
    }
    onOpenImage?.(image.url);
  };

  const passages = model ? getPdfPagePassages(model) : [];
  const blocks: ExtractedBlock[] = [];
  if (model) {
    passages.forEach((passage, passageIndex) => {
      blocks.push({
        kind: "text",
        key: `text-${passageIndex}`,
        top: passage.top,
        passage,
      });
    });
    images.forEach((image) => {
      blocks.push({
        kind: "image",
        key: image.id,
        top: image.top,
        image,
      });
    });
    blocks.sort((a, b) => a.top - b.top);
  }

  return (
    <section
      ref={pageElRef}
      className="neo-pdf-text-page"
      data-pdf-page-number={pageNumber}
      data-pdf-text-page="true"
    >
      <span className="neo-pdf-text-page__label" aria-hidden="true">
        Page {pageNumber}
      </span>
      <div ref={contentRef} className="neo-pdf-text-page__content">
        {!model ? (
          <p className="neo-pdf-text-page__empty">Loading page…</p>
        ) : !model.flatText.trim() && images.length === 0 ? (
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
              return (
                <figure
                  key={block.key}
                  className="neo-pdf-text-figure"
                  data-pdf-extracted-image="true"
                >
                  <button
                    type="button"
                    className="neo-pdf-text-figure__button"
                    style={{ width: `${widthPercent}%` }}
                    aria-label={`Open page ${pageNumber} image`}
                    onPointerDown={(event) =>
                      handleImagePointerDown(image, event)
                    }
                    onPointerMove={handleImagePointerMove}
                    onPointerUp={clearImageLongPress}
                    onPointerCancel={clearImageLongPress}
                    onPointerLeave={clearImageLongPress}
                    onClick={(event) => handleImageClick(image, event)}
                    onContextMenu={(event) => event.preventDefault()}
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
              const item = model.items[itemIndex];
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
