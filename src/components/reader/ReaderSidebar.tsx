import { useEffect, useMemo, useRef, useState } from "react";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
} from "../../utils/highlightColors";
import type { HighlightItem, TocItem } from "./readerUtils";

export interface PdfThumbnailSource {
  numPages: number;
  renderThumbnail: (pageNumber: number) => Promise<string>;
}

interface ReaderSidebarProps {
  book: any;
  pdfThumbnailSource?: PdfThumbnailSource | null;
  isLight: boolean;
  sidebarTab: "toc" | "highlights" | "photos";
  toc: TocItem[];
  currentChapterHref: string;
  highlightsList: HighlightItem[];
  highlightsSearch: string;
  onTabChange: (tab: "toc" | "highlights" | "photos") => void;
  onHighlightsSearchChange: (value: string) => void;
  onInputFocus: () => void;
  onSelectTocItem: (href: string) => void | Promise<void>;
  onSelectHighlight: (cfi: string) => void | Promise<void>;
  onOpenPhoto: (url: string) => void;
  onClose: () => void;
}

const PHOTO_BATCH_SIZE = 6;
const PDF_THUMB_BATCH_SIZE = 12;

export default function ReaderSidebar({
  book,
  pdfThumbnailSource = null,
  sidebarTab,
  toc,
  currentChapterHref,
  highlightsList,
  highlightsSearch,
  onTabChange,
  onHighlightsSearchChange,
  onInputFocus,
  onSelectTocItem,
  onSelectHighlight,
  onOpenPhoto,
  onClose,
}: ReaderSidebarProps) {
  const [photosList, setPhotosList] = useState<string[]>([]);
  const [photosLoading, setPhotosLoading] = useState<boolean>(false);
  const photoBlobUrlsRef = useRef<string[]>([]);
  const [pdfThumbs, setPdfThumbs] = useState<
    Array<{ page: number; url: string }>
  >([]);
  const [pdfThumbsLoading, setPdfThumbsLoading] = useState<boolean>(false);
  const [pdfThumbsHasMore, setPdfThumbsHasMore] = useState<boolean>(false);
  const pdfNextPageRef = useRef<number>(1);
  const pdfThumbSourceRef = useRef<PdfThumbnailSource | null>(pdfThumbnailSource);
  const pdfLoadMoreRef = useRef<(() => void) | null>(null);
  pdfThumbSourceRef.current = pdfThumbnailSource;

  useEffect(() => {
    if (sidebarTab !== "photos" || !pdfThumbnailSource) {
      pdfLoadMoreRef.current = null;
      setPdfThumbs([]);
      setPdfThumbsLoading(false);
      setPdfThumbsHasMore(false);
      return;
    }
    let cancelled = false;
    let loading = false;
    let nextPage = 1;
    pdfNextPageRef.current = 1;
    setPdfThumbs([]);
    setPdfThumbsHasMore(pdfThumbnailSource.numPages > 0);
    setPdfThumbsLoading(pdfThumbnailSource.numPages > 0);

    const loadBatch = async () => {
      if (cancelled || loading) return;
      const source = pdfThumbSourceRef.current;
      if (!source) return;
      if (nextPage > source.numPages) {
        setPdfThumbsHasMore(false);
        return;
      }
      loading = true;
      setPdfThumbsLoading(true);
      const pages: number[] = [];
      for (
        let i = 0;
        i < PDF_THUMB_BATCH_SIZE && nextPage <= source.numPages;
        i++
      ) {
        pages.push(nextPage++);
      }
      const batchResults: Array<{ page: number; url: string }> = [];
      for (const page of pages) {
        if (cancelled) return;
        try {
          const url = await source.renderThumbnail(page);
          if (cancelled) return;
          if (url) batchResults.push({ page, url });
        } catch {
          // Skip pages that fail to render
        }
      }
      if (cancelled) return;
      loading = false;
      pdfNextPageRef.current = nextPage;
      setPdfThumbs((prev) => [...prev, ...batchResults]);
      setPdfThumbsHasMore(nextPage <= source.numPages);
      setPdfThumbsLoading(false);
    };

    pdfLoadMoreRef.current = () => {
      void loadBatch();
    };
    void loadBatch();

    return () => {
      cancelled = true;
      pdfLoadMoreRef.current = null;
    };
  }, [sidebarTab, pdfThumbnailSource]);

  useEffect(() => {
    if (sidebarTab === "toc") {
      const timer = setTimeout(() => {
        const activeEl = document.getElementById("active-toc-item");
        if (activeEl) {
          activeEl.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 50);

      return () => clearTimeout(timer);
    }
  }, [sidebarTab, currentChapterHref]);

  useEffect(() => {
    if (sidebarTab !== "photos" || !book) return;

    setPhotosList([]);
    setPhotosLoading(true);

    let cancelled = false;

    const loadPhotos = async () => {
      try {
        await book.ready;
        if (cancelled) return;
        const manifest = book.packaging.manifest;

        const imageItems = (Object.values(manifest) as any[])
          .filter(
            (item) =>
              typeof item.type === "string" && item.type.startsWith("image/"),
          )
          .sort((a, b) =>
            a.href.localeCompare(b.href, undefined, {
              numeric: true,
              sensitivity: "base",
            }),
          );

        const loadSinglePhoto = async (item: any): Promise<string | null> => {
          let url: string | null = null;

          try {
            const resolvedHref = book.path.resolve(item.href);
            if (book.archive && typeof book.archive.createUrl === "function") {
              url = await book.archive.createUrl(resolvedHref, {
                base64: false,
              });
            }
          } catch (e) {
            console.warn("[Photos] archive.createUrl failed for", item.href, e);
          }

          if (!url) {
            try {
              const blob = await book.load(item.href);
              if (blob instanceof Blob) {
                url = URL.createObjectURL(blob);
                if (cancelled) {
                  URL.revokeObjectURL(url);
                  return null;
                }
                photoBlobUrlsRef.current.push(url);
              }
            } catch (e) {
              console.warn("[Photos] book.load failed for", item.href, e);
            }
          }

          return url;
        };

        let hasShownAny = false;
        for (let i = 0; i < imageItems.length; i += PHOTO_BATCH_SIZE) {
          if (cancelled) break;
          const batch = imageItems.slice(i, i + PHOTO_BATCH_SIZE);
          const batchUrls = (
            await Promise.all(batch.map(loadSinglePhoto))
          ).filter((u): u is string => Boolean(u));
          if (cancelled) break;

          if (batchUrls.length > 0) {
            setPhotosList((prev) => [...prev, ...batchUrls]);
            if (!hasShownAny) {
              hasShownAny = true;
              setPhotosLoading(false);
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[Photos] Fatal error loading photos:", err);
          setPhotosList([]);
        }
      } finally {
        if (!cancelled) {
          setPhotosLoading(false);
        }
      }
    };

    void loadPhotos();

    return () => {
      cancelled = true;
      photoBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      photoBlobUrlsRef.current = [];
    };
  }, [sidebarTab, book]);

  const normalizedHighlightsSearch = highlightsSearch.trim().toLowerCase();
  const filteredHighlights = useMemo(() => {
    if (!normalizedHighlightsSearch) return highlightsList;
    return highlightsList.filter((hl) => {
      return (
        hl.text.toLowerCase().includes(normalizedHighlightsSearch) ||
        (hl.note ?? "").toLowerCase().includes(normalizedHighlightsSearch)
      );
    });
  }, [highlightsList, normalizedHighlightsSearch]);

  const renderHighlights = () => {
    if (filteredHighlights.length === 0) {
      return (
        <p className="p-6 text-center text-xs font-medium text-neo-muted">
          {highlightsSearch
            ? "No matching highlights found"
            : "No highlights yet"}
        </p>
      );
    }

    return (
      <div className="p-2.5 space-y-2">
        {filteredHighlights.map((item, index) => {
          const hlColor = normalizeHighlightColor(item.color);
          const colorCfg = HIGHLIGHT_COLOR_CONFIG[hlColor];
          return (
            <button
              key={item.cfi || index}
              className="neo-lift relative overflow-hidden text-left w-full pt-4 px-3 pb-3 rounded-neo border-2 border-neo-border bg-neo-surface cursor-pointer"
              onClick={() => void onSelectHighlight(item.cfi)}
            >
              <span
                aria-hidden="true"
                className={`absolute top-0 left-0 right-0 h-1.5 border-b-2 border-neo-border ${colorCfg.streakClass}`}
              />
              <div className="w-full flex justify-between items-start gap-2 font-mono text-[10px] uppercase tracking-widest font-bold text-neo-muted mb-1.5">
                <span className="truncate pr-2">
                  {item.chapter || "Unknown Chapter"}
                </span>
                <span className="shrink-0">
                  {item.percentage !== undefined ? `${item.percentage}%` : ""}
                </span>
              </div>

              <p className="text-xs sm:text-sm italic leading-relaxed">
                "{item.text}"
              </p>

              {item.note && (
                <div className="mt-2.5 pt-2 border-t-2 border-neo-border flex items-start gap-2">
                  <span className="neo-chip neo-chip--accent shrink-0 mt-0.5">
                    Note
                  </span>
                  <p className="text-xs leading-relaxed whitespace-pre-wrap break-words font-medium text-neo-muted">
                    {item.note}
                  </p>
                </div>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const renderToc = (items: TocItem[], level = 0) => {
    return items.map((item, index) => {
      const isActive = item.href === currentChapterHref;

      return (
        <div key={item.id || index}>
          <button
            id={isActive ? "active-toc-item" : undefined}
            className={`w-full py-2.5 pr-3 rounded-neo flex justify-between items-center transition-colors text-left text-xs sm:text-sm cursor-pointer border-2 ${
              isActive
                ? "bg-neo-accent text-neo-accent-ink border-neo-border font-bold shadow-[2px_2px_0_0_var(--neo-shadow)]"
                : "border-transparent text-neo-ink hover:bg-neo-surface-2 hover:border-neo-border"
            }`}
            style={{ paddingLeft: `${level * 1.1 + 0.75}rem` }}
            onClick={() => void onSelectTocItem(item.href)}
          >
            <span className="truncate pr-3">{item.label}</span>
            {isActive && (
              <svg
                className="w-3.5 h-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </button>
          {item.subitems &&
            item.subitems.length > 0 &&
            renderToc(item.subitems, level + 1)}
        </div>
      );
    });
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-20 neo-overlay p-3 sm:p-5 flex items-stretch justify-start"
      style={{
        paddingTop: "max(0.75rem, env(safe-area-inset-top))",
        paddingBottom: "max(0.75rem, var(--neo-safe-bottom))",
        paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
        paddingRight: "max(0.75rem, env(safe-area-inset-right))",
      }}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="neo-panel w-[88%] max-w-md min-w-[260px] h-full flex flex-col overflow-hidden"
      >
        {/* Segmented Tabs Header */}
        <div className="p-2.5 border-b-2 border-neo-border bg-neo-surface-2">
          <div className="neo-segmented grid grid-cols-3">
            <button
              className={`neo-segmented__btn truncate ${
                sidebarTab === "toc" ? "is-active" : ""
              }`}
              onClick={() => onTabChange("toc")}
            >
              Chapters
            </button>
            <button
              className={`neo-segmented__btn truncate ${
                sidebarTab === "highlights" ? "is-active" : ""
              }`}
              onClick={() => onTabChange("highlights")}
            >
              Highlights
            </button>
            <button
              className={`neo-segmented__btn truncate ${
                sidebarTab === "photos" ? "is-active" : ""
              }`}
              onClick={() => onTabChange("photos")}
            >
              Photos
            </button>
          </div>
        </div>

        <div
          className="neo-scroll flex-1 overflow-y-auto bg-neo-surface"
          onScroll={(e) => {
            if (sidebarTab !== "photos" || !pdfThumbnailSource) return;
            const el = e.currentTarget;
            if (
              el.scrollTop + el.clientHeight >=
              el.scrollHeight - 240
            ) {
              pdfLoadMoreRef.current?.();
            }
          }}
        >
          {sidebarTab === "toc" && (
            <div className="p-2 flex flex-col gap-1">
              {toc.length > 0 ? (
                renderToc(toc)
              ) : (
                <p className="p-4 text-center text-xs font-medium text-neo-muted">
                  No Table of Contents found.
                </p>
              )}
            </div>
          )}

          {sidebarTab === "highlights" && (
            <div className="flex flex-col h-full overflow-hidden">
              <div className="neo-scroll flex-1 overflow-y-auto">
                {renderHighlights()}
              </div>

              <div className="p-2.5 border-t-2 border-neo-border bg-neo-surface-2">
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Search highlights..."
                    value={highlightsSearch}
                    onFocus={onInputFocus}
                    onChange={(e) => onHighlightsSearchChange(e.target.value)}
                    className="neo-input neo-input--clear text-xs sm:text-sm"
                  />
                  {highlightsSearch && (
                    <button
                      onClick={() => onHighlightsSearchChange("")}
                      aria-label="Clear highlights search"
                      className="neo-input-clear"
                    >
                      <svg
                        className="w-3 h-3"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {sidebarTab === "photos" && pdfThumbnailSource && (
            <>
              {pdfThumbsLoading && pdfThumbs.length === 0 ? (
                <div className="flex items-center justify-center h-40 text-xs font-medium text-neo-muted">
                  Loading pages...
                </div>
              ) : pdfThumbs.length === 0 ? (
                <p className="p-4 text-center text-xs font-medium text-neo-muted">
                  No pages found in this PDF.
                </p>
              ) : (
                <>
                  <p className="neo-label text-center py-2 border-b-2 border-neo-border">
                    {pdfThumbnailSource.numPages} page
                    {pdfThumbnailSource.numPages !== 1 ? "s" : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-3 p-3">
                    {pdfThumbs.map((thumb) => (
                      <button
                        key={thumb.page}
                        onClick={() => onOpenPhoto(thumb.url)}
                        className="neo-lift relative aspect-[3/4] rounded-neo overflow-hidden border-2 border-neo-border bg-white cursor-pointer"
                        aria-label={`View page ${thumb.page}`}
                      >
                        <img
                          src={thumb.url}
                          alt={`Page ${thumb.page}`}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-contain"
                        />
                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-[2px] border-2 border-neo-border bg-neo-surface text-[10px] font-mono font-bold text-neo-ink">
                          {thumb.page}
                        </span>
                      </button>
                    ))}
                  </div>
                  {pdfThumbsLoading && (
                    <div className="text-center py-3 text-xs font-medium text-neo-muted">
                      Loading more pages...
                    </div>
                  )}
                  {!pdfThumbsLoading && pdfThumbsHasMore && (
                    <div className="p-3 pt-0">
                      <button
                        type="button"
                        onClick={() => pdfLoadMoreRef.current?.()}
                        className="neo-btn neo-btn--sm w-full"
                      >
                        Load more pages
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {sidebarTab === "photos" && !pdfThumbnailSource && (
            <>
              {photosLoading ? (
                <div className="flex items-center justify-center h-40 text-xs font-medium text-neo-muted">
                  Loading images...
                </div>
              ) : photosList.length === 0 ? (
                <p className="p-4 text-center text-xs font-medium text-neo-muted">
                  No images found in this book.
                </p>
              ) : (
                <>
                  <p className="neo-label text-center py-2 border-b-2 border-neo-border">
                    {photosList.length} image
                    {photosList.length !== 1 ? "s" : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-3 p-3">
                    {photosList.map((url, index) => (
                      <button
                        key={index}
                        onClick={() => onOpenPhoto(url)}
                        className="neo-lift aspect-square rounded-neo overflow-hidden border-2 border-neo-border bg-neo-surface-2 cursor-pointer"
                      >
                        <img
                          src={url}
                          alt={`Book image ${index + 1}`}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            const btn = (e.target as HTMLImageElement).closest(
                              "button",
                            );
                            if (btn) btn.style.display = "none";
                          }}
                        />
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}