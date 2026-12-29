import {
  Fragment,
  memo,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import { getPdfPagePassages } from "../../../pdf/pdfPassages";
import {
  createPdfPageRuntime,
  getPdfPageRelativeRects,
  type PdfPageRegistry,
  type PdfPageRuntime,
} from "./pdfPageRuntime";
import { normalizeSelectionRects } from "../selectionGeometry";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
} from "../../../utils/highlightColors";
import type { PdfPageHighlightSegment } from "./PdfPageView";

interface PdfExtractedPageProps {
  session: PdfSession;
  pageNumber: number;
  registry: PdfPageRegistry;
  highlightSegments?: PdfPageHighlightSegment[];
  ttsHighlight?: {
    start: number;
    end: number;
    background: string;
    border: string;
  } | null;
  onPageReady?: (pageNumber: number) => void;
}

const needsSpaceBetween = (prev: string, next: string): boolean => {
  if (!prev || !next) return false;
  return !/\s$/.test(prev) && !/^\s/.test(next);
};

function PdfExtractedPage({
  session,
  pageNumber,
  registry,
  highlightSegments = [],
  ttsHighlight = null,
  onPageReady,
}: PdfExtractedPageProps) {
  const pageElRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const highlightLayerRef = useRef<HTMLDivElement>(null);
  const ttsLayerRef = useRef<HTMLDivElement>(null);
  const spanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const runtimeRef = useRef<PdfPageRuntime | null>(null);
  const onPageReadyRef = useRef(onPageReady);
  const [model, setModel] = useState<PdfPageTextModel | null>(null);
  const [textReady, setTextReady] = useState(false);
  const [paintVersion, setPaintVersion] = useState(0);

  useEffect(() => {
    onPageReadyRef.current = onPageReady;
  }, [onPageReady]);

  useEffect(() => {
    let cancelled = false;
    setModel(null);
    setTextReady(false);
    void session
      .getPageText(pageNumber)
      .then((loaded) => {
        if (!cancelled) setModel(loaded);
      })
      .catch(() => {
        if (!cancelled) {
          setModel({
            pageNumber,
            flatText: "",
            items: [],
            chars: 0,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session, pageNumber]);

  useEffect(() => {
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
    runtimeRef.current = runtime;
    registry.set(runtime);
    setTextReady(true);
    onPageReadyRef.current?.(pageNumber);
    return () => {
      runtimeRef.current = null;
      registry.delete(pageNumber);
    };
  }, [model, pageNumber, registry]);

  useEffect(() => {
    if (!textReady) return;
    const pageEl = pageElRef.current;
    if (!pageEl) return;
    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        setPaintVersion((v) => v + 1);
      });
    };
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    ro?.observe(pageEl);
    window.addEventListener("resize", schedule);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [textReady]);

  useEffect(() => {
    const layer = highlightLayerRef.current;
    const runtime = runtimeRef.current;
    if (!layer) return;
    if (!runtime || !textReady) {
      layer.replaceChildren();
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const segment of highlightSegments) {
      if (segment.end <= segment.start) continue;
      const rawRects = getPdfPageRelativeRects(
        runtime,
        segment.start,
        segment.end,
      );
      if (rawRects.length === 0) continue;
      const merged = normalizeSelectionRects(rawRects);
      const color = normalizeHighlightColor(segment.color);
      const fill = HIGHLIGHT_COLOR_CONFIG[color].fill;
      for (const rect of merged) {
        const div = document.createElement("div");
        div.className = "neo-pdf-highlight-rect";
        div.dataset.highlightKey = segment.key;
        div.style.left = `${rect.left}px`;
        div.style.top = `${rect.top}px`;
        div.style.width = `${rect.width}px`;
        div.style.height = `${rect.height}px`;
        div.style.backgroundColor = fill;
        div.style.opacity = "0.3";
        fragment.appendChild(div);
      }
    }
    layer.replaceChildren(fragment);
  }, [highlightSegments, paintVersion, textReady]);

  useEffect(() => {
    const layer = ttsLayerRef.current;
    const runtime = runtimeRef.current;
    if (!layer) return;
    if (
      !runtime ||
      !textReady ||
      !ttsHighlight ||
      ttsHighlight.end <= ttsHighlight.start
    ) {
      layer.replaceChildren();
      return;
    }
    const rawRects = getPdfPageRelativeRects(
      runtime,
      ttsHighlight.start,
      ttsHighlight.end,
    );
    if (rawRects.length === 0) {
      layer.replaceChildren();
      return;
    }
    const merged = normalizeSelectionRects(rawRects);
    const fragment = document.createDocumentFragment();
    for (const rect of merged) {
      const div = document.createElement("div");
      div.className = "neo-pdf-tts-rect";
      div.style.left = `${rect.left}px`;
      div.style.top = `${rect.top}px`;
      div.style.width = `${rect.width}px`;
      div.style.height = `${rect.height}px`;
      div.style.backgroundColor = ttsHighlight.background;
      div.style.borderBottom = `1.5px solid ${ttsHighlight.border}`;
      fragment.appendChild(div);
    }
    layer.replaceChildren(fragment);
  }, [paintVersion, textReady, ttsHighlight]);

  const passages = model ? getPdfPagePassages(model) : [];

  return (
    <section
      ref={pageElRef}
      className="neo-pdf-text-page"
      data-pdf-page-number={pageNumber}
      data-pdf-text-page="true"
    >
      <div ref={highlightLayerRef} className="neo-pdf-highlight-layer" />
      <div ref={ttsLayerRef} className="neo-pdf-tts-layer" />
      <span className="neo-pdf-text-page__label" aria-hidden="true">
        Page {pageNumber}
      </span>
      <div ref={contentRef} className="neo-pdf-text-page__content">
        {!model ? (
          <p className="neo-pdf-text-page__empty">Loading page…</p>
        ) : !model.flatText.trim() ? (
          <p className="neo-pdf-text-page__empty">
            No readable text on this page.
          </p>
        ) : (
          passages.map((passage, passageIndex) => {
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
                  key={`${passageIndex}-${itemIndex}`}
                  data-pdf-item-index={itemIndex}
                  ref={(el) => {
                    spanRefs.current[itemIndex] = el;
                  }}
                >
                  {item.str}
                </span>,
              );
              previousStr = item.str;
            }
            return (
              <p key={passageIndex} className="neo-pdf-text-page__paragraph">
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
