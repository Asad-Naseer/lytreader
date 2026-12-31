import { memo, useEffect, useRef, useState } from "react";
import type { PdfSession, PdfLinkArea } from "../../../pdf/pdfSession";
import { pdfjsLib } from "../../../pdf/pdfEngine";
import type { PdfPageTextModel } from "../../../pdf/pdfText";
import {
  getPdfPageRelativeRects,
  createPdfPageRuntime,
  type PdfPageRegistry,
  type PdfPageRuntime,
} from "./pdfPageRuntime";
import { normalizeSelectionRects } from "../selectionGeometry";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
  type HighlightColor,
} from "../../../utils/highlightColors";
import { getPdfFixedImageRelativeRect } from "./pdfReadAloudGeometry";
import type { PdfTtsHighlight } from "./usePdfReadAloud";

export interface PdfPageHighlightSegment {
  key: string;
  start: number;
  end: number;
  color?: HighlightColor;
}

interface PdfPageViewProps {
  session: PdfSession;
  pageNumber: number;
  width: number;
  height: number;
  scaleFactor: number;
  registry: PdfPageRegistry;
  highlightSegments?: PdfPageHighlightSegment[];
  ttsHighlight?: PdfTtsHighlight | null;
  onPageReady?: (pageNumber: number) => void;
  onLinkClick?: (link: PdfLinkArea) => void;
}

const isCancelledRenderError = (err: unknown): boolean =>
  Boolean(err) &&
  (err instanceof pdfjsLib.RenderingCancelledException ||
    (err as { name?: string }).name === "RenderingCancelledException" ||
    (err as { name?: string }).name === "AbortException");

function PdfPageView({
  session,
  pageNumber,
  width,
  height,
  scaleFactor,
  registry,
  highlightSegments = [],
  ttsHighlight = null,
  onPageReady,
  onLinkClick,
}: PdfPageViewProps) {
  const pageElRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const highlightLayerRef = useRef<HTMLDivElement>(null);
  const ttsLayerRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<PdfPageRuntime | null>(null);
  const rawDimsRef = useRef<{ pageWidth: number; pageHeight: number } | null>(
    null,
  );
  const onPageReadyRef = useRef(onPageReady);
  const [textReady, setTextReady] = useState(false);
  const [renderFailed, setRenderFailed] = useState(false);
  const [links, setLinks] = useState<PdfLinkArea[]>([]);
  const hasRenderedCanvasRef = useRef(false);
  const scaleFactorRef = useRef(scaleFactor);
  useEffect(() => {
    onPageReadyRef.current = onPageReady;
  }, [onPageReady]);
  useEffect(() => {
    scaleFactorRef.current = scaleFactor;
  }, [scaleFactor]);

  // Render text layer once per page and register runtime for selection/highlights
  useEffect(() => {
    let cancelled = false;
    let textLayerObj: InstanceType<typeof pdfjsLib.TextLayer> | null = null;
    const pageEl = pageElRef.current;
    const layerEl = textLayerRef.current;
    if (!pageEl || !layerEl) return;

    const setup = async () => {
      try {
        const [page, content, model] = await Promise.all([
          session.getPage(pageNumber),
          session.getPageTextContent(pageNumber),
          session.getPageText(pageNumber),
        ]);
        if (cancelled) return;
        layerEl.replaceChildren();
        const baseViewport = page.getViewport({ scale: 1 });
        const rawDims = baseViewport.rawDims as {
          pageWidth: number;
          pageHeight: number;
        };
        rawDimsRef.current = {
          pageWidth: rawDims.pageWidth,
          pageHeight: rawDims.pageHeight,
        };
        const layer = new pdfjsLib.TextLayer({
          textContentSource: content as never,
          container: layerEl,
          viewport: baseViewport,
        });
        textLayerObj = layer;
        await layer.render();
        if (cancelled) return;
        layerEl.style.width = `${rawDims.pageWidth * scaleFactorRef.current}px`;
        layerEl.style.height = `${rawDims.pageHeight * scaleFactorRef.current}px`;
        const runtime = createPdfPageRuntime({
          pageNumber,
          pageEl,
          textLayerEl: layerEl,
          textModel: model as PdfPageTextModel,
          textDivs: layer.textDivs,
          scale: scaleFactorRef.current,
        });
        runtimeRef.current = runtime;
        registry.set(runtime);
        setRenderFailed(false);
        setTextReady(true);
        onPageReadyRef.current?.(pageNumber);
      } catch (err) {
        if (!cancelled && !isCancelledRenderError(err)) {
          console.warn("Could not render PDF text layer:", err);
          // Scanned/untextured pages simply have no selectable text
          try {
            const page = await session.getPage(pageNumber);
            const content = await session.getPageTextContent(pageNumber);
            const model = await session.getPageText(pageNumber);
            if (cancelled) return;
            const runtime = createPdfPageRuntime({
              pageNumber,
              pageEl,
              textLayerEl: layerEl,
              textModel: model,
              textDivs: [],
              scale: scaleFactorRef.current,
            });
            void page;
            void content;
            runtimeRef.current = runtime;
            registry.set(runtime);
            setTextReady(true);
          } catch {
            // Ignore
          }
        }
      }
    };
    void setup();

    return () => {
      cancelled = true;
      try {
        textLayerObj?.cancel();
      } catch {
        // Ignore cancel failures
      }
      runtimeRef.current = null;
      registry.delete(pageNumber);
    };
  }, [session, pageNumber, registry]);

  // Update runtime scale and text layer dimensions when zoom changes
  useEffect(() => {
    if (runtimeRef.current) {
      runtimeRef.current.scale = scaleFactor;
    }
    const raw = rawDimsRef.current;
    const layerEl = textLayerRef.current;
    if (raw && layerEl) {
      layerEl.style.width = `${raw.pageWidth * scaleFactor}px`;
      layerEl.style.height = `${raw.pageHeight * scaleFactor}px`;
    }
  }, [scaleFactor, textReady]);

  // Render page canvas (debounced during zoom/resize, immediate on first paint)
  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const delay = hasRenderedCanvasRef.current ? 120 : 0;

    const render = async () => {
      try {
        const page = await session.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = width / Math.max(1, base.width);
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const maxPixels = 16_000_000;
        const projected = viewport.width * viewport.height * dpr * dpr;
        const outputScale =
          projected > maxPixels
            ? Math.max(
                0.5,
                Math.sqrt(maxPixels / (viewport.width * viewport.height)),
              )
            : dpr;
        const canvas = document.createElement("canvas");
        canvas.className = "neo-pdf-canvas";
        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        const params: Record<string, unknown> = {
          canvas,
          viewport,
          background: "#ffffff",
        };
        if (Math.abs(outputScale - 1) > 0.001) {
          params.transform = [outputScale, 0, 0, outputScale, 0, 0];
        }
        const task = page.render(params as never);
        renderTask = task;
        await task.promise;
        if (cancelled) return;
        const wrap = canvasWrapRef.current;
        if (wrap) {
          wrap.replaceChildren(canvas);
        }
        hasRenderedCanvasRef.current = true;
        setRenderFailed(false);
      } catch (err) {
        if (!cancelled && !isCancelledRenderError(err)) {
          console.warn("Could not render PDF page:", err);
          setRenderFailed(true);
        }
      }
    };

    timer = setTimeout(() => {
      timer = null;
      void render();
    }, delay);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore cancel failures
        }
      }
    };
  }, [session, pageNumber, width, height]);

  // Prefetch lightweight image bounds so long-press/double-click can target
  // images even in fixed-layout (non-extracted) pages.
  useEffect(() => {
    const timer = setTimeout(() => {
      void session.getPageImageRegions(pageNumber).catch(() => []);
    }, 180);
    return () => clearTimeout(timer);
  }, [session, pageNumber]);

  // Load link annotations
  useEffect(() => {
    let cancelled = false;
    void session.getLinks(pageNumber).then((areas) => {
      if (!cancelled) setLinks(areas);
    });
    return () => {
      cancelled = true;
    };
  }, [session, pageNumber]);

  // Draw saved highlight overlays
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
  }, [highlightSegments, textReady, scaleFactor]);

  // Draw Read Aloud sentence or image highlight
  useEffect(() => {
    const layer = ttsLayerRef.current;
    const runtime = runtimeRef.current;
    if (!layer) return;
    if (
      !ttsHighlight ||
      (!ttsHighlight.image && ttsHighlight.end <= ttsHighlight.start)
    ) {
      layer.replaceChildren();
      return;
    }
    if (!runtime || !textReady) {
      layer.replaceChildren();
      return;
    }
    const fragment = document.createDocumentFragment();
    if (ttsHighlight.image) {
      const rel = getPdfFixedImageRelativeRect(
        runtime.pageEl,
        ttsHighlight.image.bounds,
      );
      if (!rel) {
        layer.replaceChildren();
        return;
      }
      const div = document.createElement("div");
      div.className = "neo-pdf-tts-rect neo-pdf-tts-image-rect";
      div.style.left = `${rel.left}px`;
      div.style.top = `${rel.top}px`;
      div.style.width = `${rel.width}px`;
      div.style.height = `${rel.height}px`;
      div.style.backgroundColor = ttsHighlight.background;
      div.style.border = `1.5px solid ${ttsHighlight.border}`;
      div.style.boxSizing = "border-box";
      fragment.appendChild(div);
      layer.replaceChildren(fragment);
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
  }, [ttsHighlight, textReady, scaleFactor]);

  return (
    <div
      ref={pageElRef}
      className="neo-pdf-page"
      data-pdf-page-number={pageNumber}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        ["--scale-factor" as string]: scaleFactor,
        ["--user-unit" as string]: 1,
      }}
    >
      <div ref={canvasWrapRef} className="neo-pdf-canvas-wrap" />
      {renderFailed && (
        <div className="neo-pdf-page-error">Could not render page {pageNumber}</div>
      )}
      <div ref={highlightLayerRef} className="neo-pdf-highlight-layer" />
      <div ref={ttsLayerRef} className="neo-pdf-tts-layer" />
      <div ref={textLayerRef} className="textLayer neo-pdf-text-layer" />
      {links.length > 0 && (
        <div className="neo-pdf-link-layer">
          {links.map((link, index) => (
            <button
              key={index}
              type="button"
              className="neo-pdf-link"
              aria-label={link.url ? "Open link" : "Go to page"}
              style={{
                left: `${link.left * width}px`,
                top: `${link.top * height}px`,
                width: `${link.width * width}px`,
                height: `${link.height * height}px`,
              }}
              onClick={(e) => {
                e.stopPropagation();
                onLinkClick?.(link);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(PdfPageView);
