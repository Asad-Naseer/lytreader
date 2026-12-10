import { useEffect, useRef, useState } from "react";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
  type HighlightItem,
  type TocItem,
} from "./readerUtils";

interface ReaderSidebarProps {
  book: any;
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

export default function ReaderSidebar({
  book,
  isLight,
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

        console.log(`[Photos] ${imageItems.length} images sorted by href`);

        const urls: string[] = [];

        for (const item of imageItems as any[]) {
          if (cancelled) break;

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
                photoBlobUrlsRef.current.push(url);
              }
            } catch (e) {
              console.warn("[Photos] book.load failed for", item.href, e);
            }
          }

          if (url) urls.push(url);
        }

        if (!cancelled) {
          setPhotosList(urls);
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
  const filteredHighlights = normalizedHighlightsSearch
    ? highlightsList.filter((hl) => {
        return (
          hl.text.toLowerCase().includes(normalizedHighlightsSearch) ||
          (hl.note ?? "").toLowerCase().includes(normalizedHighlightsSearch)
        );
      })
    : highlightsList;

  const renderHighlights = () => {
    if (filteredHighlights.length === 0) {
      return (
        <p
          className={`p-6 text-center text-xs ${
            isLight ? "text-stone-500" : "text-zinc-500"
          }`}
        >
          {highlightsSearch
            ? "No matching highlights found"
            : "No highlights yet"}
        </p>
      );
    }

    return (
      <div className="p-2 space-y-1">
        {filteredHighlights.map((item, index) => {
          const hlColor = normalizeHighlightColor(item.color);
          const colorCfg = HIGHLIGHT_COLOR_CONFIG[hlColor];
          return (
            <button
              key={item.cfi || index}
              className={`relative overflow-hidden text-left w-full pt-3.5 px-3 pb-3 rounded-xl border transition-colors cursor-pointer ${
                isLight
                  ? "border-stone-900/[0.06] hover:bg-stone-900/[0.05] text-stone-800"
                  : "border-white/[0.06] hover:bg-white/[0.06] text-zinc-200"
              }`}
              onClick={() => void onSelectHighlight(item.cfi)}
            >
              <span
                aria-hidden="true"
                className={`absolute top-0 left-0 right-0 h-[3px] ${colorCfg.streakClass}`}
              />
              <div
                className={`w-full flex justify-between items-start text-[10px] uppercase tracking-widest font-semibold mb-1.5 ${
                  isLight ? "text-stone-500" : "text-zinc-400"
                }`}
              >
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
                <div
                  className={`mt-2.5 pt-2 border-t flex items-start gap-2 ${
                    isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                  }`}
                >
                  <span
                    className={`text-[10px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                      isLight
                        ? "bg-amber-500/15 text-amber-800"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    Note
                  </span>
                  <p
                    className={`text-xs leading-relaxed whitespace-pre-wrap break-words ${
                      isLight ? "text-stone-700" : "text-zinc-300"
                    }`}
                  >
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
            className={`w-full py-2.5 pr-3 rounded-xl flex justify-between items-center transition-colors text-left text-xs sm:text-sm cursor-pointer ${
              isActive
                ? isLight
                  ? "bg-amber-500/15 text-amber-800 font-semibold"
                  : "bg-amber-500/15 text-amber-300 font-semibold"
                : isLight
                  ? "text-stone-700 hover:bg-stone-900/[0.05]"
                  : "text-zinc-200 hover:bg-white/[0.06]"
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
      className="fixed inset-0 z-20 bg-black/45 backdrop-blur-sm p-3 sm:p-5 flex items-stretch justify-start"
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className={`w-1/2 min-w-[80%] h-full rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          isLight
            ? "bg-[#fdfaf3]/95 border-stone-900/10 text-stone-800"
            : "bg-[#18181c]/95 border-white/10 text-zinc-100"
        }`}
      >
        {/* Segmented Tabs Header */}
        <div
          className={`p-2.5 border-b ${
            isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
          }`}
        >
          <div
            className={`p-1 rounded-xl grid grid-cols-3 gap-1 ${
              isLight ? "bg-stone-900/[0.05]" : "bg-white/[0.05]"
            }`}
          >
            <button
              className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                sidebarTab === "toc"
                  ? isLight
                    ? "bg-white text-stone-900 shadow-sm"
                    : "bg-white/15 text-white shadow-sm"
                  : isLight
                    ? "text-stone-500 hover:text-stone-800"
                    : "text-zinc-400 hover:text-zinc-200"
              }`}
              onClick={() => onTabChange("toc")}
            >
              Chapters
            </button>
            <button
              className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                sidebarTab === "highlights"
                  ? isLight
                    ? "bg-white text-stone-900 shadow-sm"
                    : "bg-white/15 text-white shadow-sm"
                  : isLight
                    ? "text-stone-500 hover:text-stone-800"
                    : "text-zinc-400 hover:text-zinc-200"
              }`}
              onClick={() => onTabChange("highlights")}
            >
              Highlights
            </button>
            <button
              className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                sidebarTab === "photos"
                  ? isLight
                    ? "bg-white text-stone-900 shadow-sm"
                    : "bg-white/15 text-white shadow-sm"
                  : isLight
                    ? "text-stone-500 hover:text-stone-800"
                    : "text-zinc-400 hover:text-zinc-200"
              }`}
              onClick={() => onTabChange("photos")}
            >
              Photos
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {sidebarTab === "toc" && (
            <div className="p-2 flex flex-col gap-0.5">
              {toc.length > 0 ? (
                renderToc(toc)
              ) : (
                <p
                  className={`p-4 text-center text-xs ${
                    isLight ? "text-stone-500" : "text-zinc-500"
                  }`}
                >
                  No Table of Contents found.
                </p>
              )}
            </div>
          )}

          {sidebarTab === "highlights" && (
            <div className="flex flex-col h-full overflow-hidden">
              <div className="flex-1 overflow-y-auto">
                {renderHighlights()}
              </div>

              <div
                className={`p-2.5 border-t ${
                  isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                }`}
              >
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Search highlights..."
                    value={highlightsSearch}
                    onFocus={onInputFocus}
                    onChange={(e) => onHighlightsSearchChange(e.target.value)}
                    className={`w-full rounded-xl px-3.5 py-2 pr-8 text-xs sm:text-sm border focus:outline-none transition-colors ${
                      isLight
                        ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                        : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
                    }`}
                  />
                  {highlightsSearch && (
                    <button
                      onClick={() => onHighlightsSearchChange("")}
                      aria-label="Clear highlights search"
                      className={`absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded cursor-pointer ${
                        isLight
                          ? "text-stone-400 hover:text-stone-700"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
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

          {sidebarTab === "photos" && (
            <>
              {photosLoading ? (
                <div
                  className={`flex items-center justify-center h-40 text-xs ${
                    isLight ? "text-stone-500" : "text-zinc-500"
                  }`}
                >
                  Loading images...
                </div>
              ) : photosList.length === 0 ? (
                <p
                  className={`p-4 text-center text-xs ${
                    isLight ? "text-stone-500" : "text-zinc-500"
                  }`}
                >
                  No images found in this book.
                </p>
              ) : (
                <>
                  <p
                    className={`text-[10px] uppercase tracking-widest font-semibold text-center py-2 border-b ${
                      isLight
                        ? "text-stone-400 border-stone-900/[0.08]"
                        : "text-zinc-500 border-white/[0.08]"
                    }`}
                  >
                    {photosList.length} image
                    {photosList.length !== 1 ? "s" : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-2.5 p-3">
                    {photosList.map((url, index) => (
                      <button
                        key={index}
                        onClick={() => onOpenPhoto(url)}
                        className={`aspect-square rounded-xl overflow-hidden border transition-all cursor-pointer ${
                          isLight
                            ? "bg-stone-900/[0.04] border-stone-900/10 hover:ring-2 hover:ring-blue-600/50"
                            : "bg-white/[0.05] border-white/10 hover:ring-2 hover:ring-blue-400/50"
                        }`}
                      >
                        <img
                          src={url}
                          alt={`Book image ${index + 1}`}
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