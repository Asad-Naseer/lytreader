import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import {
  findAnchorOffsetAtPointInPage,
  getPdfRangeClientRect,
} from "./pdfPageRuntime";
import { getPdfAnchorPercentage } from "./pdfSelectionUtils";
import type { PdfPageHighlightSegment } from "./PdfPageView";
import PdfExtractedPage from "./PdfExtractedPage";
import type { PdfTtsHighlight } from "./usePdfReadAloud";

type TextCheckStatus = "checking" | "hasText" | "empty";

interface PdfExtractedDocumentViewProps {
  session: PdfSession;
  numPages: number;
  registry: PdfPageRegistry;
  viewerRef: RefObject<HTMLDivElement | null>;
  apiRef: { current: PdfDocumentHandle | null };
  highlightSegmentsByPage: Map<number, PdfPageHighlightSegment[]>;
  ttsHighlight: PdfTtsHighlight | null;
  textSizePercent: number;
  onPositionChange: (anchor: PdfPointAnchor, percentage: number) => void;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export default function PdfExtractedDocumentView({
  session,
  numPages,
  registry,
  viewerRef,
  apiRef,
  highlightSegmentsByPage,
  ttsHighlight,
  textSizePercent,
  onPositionChange,
}: PdfExtractedDocumentViewProps) {
  const scrollElRef = viewerRef;
  const [textStatus, setTextStatus] = useState<TextCheckStatus>("checking");
  const textStatusRef = useRef<TextCheckStatus>("checking");
  const sessionRef = useRef(session);
  const numPagesRef = useRef(numPages);
  const onPositionChangeRef = useRef(onPositionChange);
  const registryRef = useRef(registry);
  const currentAnchorRef = useRef<PdfPointAnchor>({ page: 1, offset: 0 });
  const lastReportedKeyRef = useRef("");
  const scrollRafRef = useRef<number | null>(null);
  const layoutVersion = `${textSizePercent}:${textStatus}`;

  useEffect(() => {
    sessionRef.current = session;
    numPagesRef.current = numPages;
    onPositionChangeRef.current = onPositionChange;
    registryRef.current = registry;
  }, [numPages, onPositionChange, registry, session]);

  // Detect whether PDF has any extractable text at all (scanned PDFs)
  useEffect(() => {
    let cancelled = false;
    textStatusRef.current = "checking";
    void (async () => {
      const total = Math.max(0, numPages);
      if (total === 0) {
        if (!cancelled) {
          textStatusRef.current = "empty";
          setTextStatus("empty");
        }
        return;
      }
      for (let page = 1; page <= total; page++) {
        try {
          const model = await session.getPageText(page);
          if (cancelled) return;
          if (model.flatText.trim()) {
            textStatusRef.current = "hasText";
            setTextStatus("hasText");
            return;
          }
        } catch {
          // Ignore page text extraction errors and keep checking
        }
        if (cancelled) return;
      }
      if (!cancelled) {
        textStatusRef.current = "empty";
        setTextStatus("empty");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [numPages, session]);

  const emitPosition = useCallback((anchor: PdfPointAnchor) => {
    const key = `${anchor.page}:${anchor.offset}`;
    if (key === lastReportedKeyRef.current) return;
    lastReportedKeyRef.current = key;
    currentAnchorRef.current = anchor;
    const percentage = getPdfAnchorPercentage(
      anchor,
      numPagesRef.current,
      sessionRef.current,
    );
    onPositionChangeRef.current(anchor, percentage);
  }, []);

  const computeTopAnchor = useCallback((): PdfPointAnchor => {
    const viewer = scrollElRef.current;
    if (!viewer) return currentAnchorRef.current;
    const pages = Array.from(
      viewer.querySelectorAll<HTMLElement>("[data-pdf-text-page]"),
    );
    if (pages.length === 0) return { page: 1, offset: 0 };
    const viewerRect = viewer.getBoundingClientRect();
    // Probe inside the first line placed ~16px below the top by
    // goToAnchorInternal so repeated text-size changes stay anchored.
    const probeY = viewerRect.top + 24;
    let target = pages[pages.length - 1];
    for (const pageEl of pages) {
      const rect = pageEl.getBoundingClientRect();
      if (rect.bottom > probeY) {
        target = pageEl;
        break;
      }
    }
    const pageNumber = clamp(
      Number(target.dataset.pdfPageNumber) || 1,
      1,
      Math.max(1, numPagesRef.current),
    );
    const runtime = registryRef.current.get(pageNumber);
    let offset = 0;
    if (runtime && runtime.textModel.chars > 0) {
      const pageRect = runtime.pageEl.getBoundingClientRect();
      const probeX =
        pageRect.left + Math.min(26, Math.max(4, pageRect.width / 3));
      const clampedProbeY = clamp(
        probeY,
        pageRect.top + 1,
        Math.max(pageRect.top + 1, pageRect.bottom - 1),
      );
      const found = findAnchorOffsetAtPointInPage(
        runtime,
        probeX,
        clampedProbeY,
      );
      if (found !== null) {
        offset = clamp(found, 0, runtime.textModel.chars);
      }
    }
    return { page: pageNumber, offset };
  }, [scrollElRef]);

  const waitForTargetPage = useCallback(
    async (
      pageNumber: number,
      timeoutMs = 4000,
    ): Promise<HTMLElement | null> => {
      const viewer = scrollElRef.current;
      if (!viewer) return null;
      const deadline = performance.now() + timeoutMs;
      while (true) {
        const el = viewer.querySelector<HTMLElement>(
          `[data-pdf-page-number="${pageNumber}"]`,
        );
        if (el) return el;
        if (textStatusRef.current !== "hasText") {
          if (textStatusRef.current === "empty") return null;
        }
        if (performance.now() >= deadline) return null;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      }
    },
    [scrollElRef],
  );

  const waitForRuntime = useCallback(
    async (pageNumber: number, timeoutMs = 1400) => {
      const existing = registryRef.current.get(pageNumber);
      if (existing) return existing;
      return new Promise<ReturnType<PdfPageRegistry["get"]>>((resolve) => {
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (unsubscribe) unsubscribe();
          clearTimeout(timer);
          resolve(registryRef.current.get(pageNumber));
        };
        unsubscribe = registryRef.current.subscribe(() => {
          if (registryRef.current.get(pageNumber)) finish();
        });
        const timer = setTimeout(finish, timeoutMs);
      });
    },
    [],
  );

  // Scroll listener for top anchor reporting
  useEffect(() => {
    const viewer = scrollElRef.current;
    if (!viewer || textStatus !== "hasText") return;
    const schedule = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const anchor = computeTopAnchor();
        emitPosition(anchor);
      });
    };
    viewer.addEventListener("scroll", schedule, { passive: true });
    const unsubscribe = registry.subscribe(schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      viewer.removeEventListener("scroll", schedule);
      unsubscribe();
      window.removeEventListener("resize", schedule);
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [computeTopAnchor, emitPosition, registry, scrollElRef, textStatus]);

  const goToAnchorInternal = useCallback(
    async (rawAnchor: PdfPointAnchor): Promise<void> => {
      const viewer = scrollElRef.current;
      if (!viewer) return;
      const total = Math.max(1, numPagesRef.current);
      const pageNumber = clamp(Math.round(rawAnchor.page), 1, total);
      const anchor: PdfPointAnchor = {
        page: pageNumber,
        offset: Math.max(0, Math.floor(rawAnchor.offset)),
      };
      const targetPage = await waitForTargetPage(pageNumber);
      if (!targetPage) {
        currentAnchorRef.current = anchor;
        emitPosition(anchor);
        return;
      }
      const viewerRect = viewer.getBoundingClientRect();
      const pageRect = targetPage.getBoundingClientRect();
      const pageTopInScroll =
        viewer.scrollTop + (pageRect.top - viewerRect.top) - 8;
      viewer.scrollTop = Math.max(0, pageTopInScroll);
      if (anchor.offset > 0) {
        const runtime = await waitForRuntime(pageNumber, 1200);
        if (runtime && runtime.textModel.chars > 0) {
          const clampedOffset = clamp(
            anchor.offset,
            0,
            Math.max(0, runtime.textModel.chars - 1),
          );
          const rect = getPdfRangeClientRect(
            runtime,
            clampedOffset,
            Math.min(runtime.textModel.chars, clampedOffset + 1),
          );
          if (rect) {
            const currentViewerRect = viewer.getBoundingClientRect();
            const delta = rect.top - currentViewerRect.top - 16;
            viewer.scrollTop = Math.max(
              0,
              Math.min(
                viewer.scrollHeight - viewer.clientHeight,
                viewer.scrollTop + delta,
              ),
            );
          }
        }
      }
      currentAnchorRef.current = anchor;
      lastReportedKeyRef.current = "";
      emitPosition(anchor);
    },
    [emitPosition, scrollElRef, waitForRuntime, waitForTargetPage],
  );

  const handle: PdfDocumentHandle = useMemo(
    () => ({
      goToPage: async (pageNumber, opts) => {
        await goToAnchorInternal({
          page: pageNumber,
          offset: opts?.offset ?? 0,
        });
      },
      goToAnchor: async (anchor) => {
        await goToAnchorInternal(anchor);
      },
      turnPage: async (dir) => {
        const total = Math.max(1, numPagesRef.current);
        const viewer = scrollElRef.current;
        if (!viewer) return false;
        const current = computeTopAnchor().page;
        const target = clamp(current + (dir === "next" ? 1 : -1), 1, total);
        if (target === current) return false;
        await goToAnchorInternal({ page: target, offset: 0 });
        return true;
      },
      getCurrentPage: () => computeTopAnchor().page,
      getCurrentAnchor: () => computeTopAnchor(),
      scrollByFraction: (fraction, smooth = true) => {
        const viewer = scrollElRef.current;
        if (!viewer) return;
        viewer.scrollBy({
          top: Math.round(viewer.clientHeight * fraction),
          behavior: smooth ? "smooth" : "auto",
        });
      },
      getPercentageForAnchor: (anchor) =>
        getPdfAnchorPercentage(anchor, numPagesRef.current, sessionRef.current),
      isAtStart: () => {
        const viewer = scrollElRef.current;
        return !viewer || viewer.scrollTop <= 2;
      },
      isAtEnd: () => {
        const viewer = scrollElRef.current;
        if (!viewer) return true;
        return viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 4;
      },
    }),
    [computeTopAnchor, goToAnchorInternal, scrollElRef],
  );

  useEffect(() => {
    apiRef.current = handle;
    return () => {
      if (apiRef.current === handle) apiRef.current = null;
    };
  }, [apiRef, handle]);

  useEffect(() => {
    if (textStatus !== "hasText") return;
    const viewer = scrollElRef.current;
    if (!viewer) return;
    const timer = setTimeout(() => {
      const anchor = computeTopAnchor();
      emitPosition(anchor);
    }, 0);
    return () => clearTimeout(timer);
  }, [computeTopAnchor, emitPosition, layoutVersion, scrollElRef, textStatus]);

  return (
    <div
      ref={scrollElRef}
      className="neo-pdf-viewer neo-pdf-text-view"
      data-pdf-text-scroll="true"
    >
      {textStatus === "checking" ? (
        <div className="neo-pdf-text-empty-notice" role="status">
          Checking for extractable text…
        </div>
      ) : textStatus === "empty" ? (
        <div className="neo-pdf-text-empty-notice" role="status">
          No readable text found in this PDF.
        </div>
      ) : (
        <div
          className="neo-pdf-text-stage"
          style={{ fontSize: `${(16 * textSizePercent) / 100}px` }}
        >
          {Array.from({ length: Math.max(0, numPages) }, (_, index) => {
            const pageNumber = index + 1;
            return (
              <PdfExtractedPage
                key={pageNumber}
                session={session}
                pageNumber={pageNumber}
                registry={registry}
                highlightSegments={
                  highlightSegmentsByPage.get(pageNumber) ?? []
                }
                ttsHighlight={
                  ttsHighlight && ttsHighlight.page === pageNumber
                    ? ttsHighlight
                    : null
                }
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
