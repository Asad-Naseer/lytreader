import { useEffect, useRef, useState } from "react";
import { EpubCFI } from "epubjs";
import type { SearchResult, TocItem } from "./readerUtils";
import {
  buildHighlightRegex,
  normalizeSearchText,
  searchSectionForMatches,
} from "./readerSearch";

interface BookSearchModalProps {
  book: any;
  rendition: any;
  toc: TocItem[];
  locationsPromiseRef: { current: Promise<any> | null };
  searchQuery: string;
  backwardsOnly: boolean;
  isLight: boolean;
  onSearchQueryChange: (query: string) => void;
  onBackwardsOnlyToggle: () => void;
  onInputFocus: () => void;
  onSelectResult: (cfi: string) => void | Promise<void>;
  onClose: () => void;
}

export default function BookSearchModal({
  book,
  rendition,
  toc,
  locationsPromiseRef,
  searchQuery,
  backwardsOnly,
  isLight,
  onSearchQueryChange,
  onBackwardsOnlyToggle,
  onInputFocus,
  onSelectResult,
  onClose,
}: BookSearchModalProps) {
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [occurrenceCount, setOccurrenceCount] = useState<number>(0);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [executedSearchKey, setExecutedSearchKey] = useState<string>("");
  const searchIdRef = useRef<number>(0);
  const prevSearchQueryRef = useRef<string>(searchQuery);

  const highlightQuery = searchQuery.trim();
  const normalizedHighlightQuery = normalizeSearchText(highlightQuery);
  const safeRegex = buildHighlightRegex(highlightQuery);
  const currentSearchKey = normalizedHighlightQuery
    ? `${normalizedHighlightQuery}::${backwardsOnly ? "1" : "0"}`
    : "";
  const isDebouncePending =
    Boolean(currentSearchKey) &&
    !isSearching &&
    executedSearchKey !== currentSearchKey;

  const executeSearch = async (query: string, modeBackwardsOnly: boolean) => {
    const normalizedQuery = normalizeSearchText(query);
    if (!book || !normalizedQuery) return;

    const currentSearchId = ++searchIdRef.current;
    const searchKey = `${normalizedQuery}::${modeBackwardsOnly ? "1" : "0"}`;

    setExecutedSearchKey(searchKey);
    setIsSearching(true);
    setSearchResults([]);
    setOccurrenceCount(0);

    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }
      if (currentSearchId !== searchIdRef.current) return;

      const currentLoc =
        (await rendition?.currentLocation?.()) || rendition?.location;
      if (currentSearchId !== searchIdRef.current) return;

      const cutoffCfi = currentLoc?.end?.cfi || currentLoc?.start?.cfi;
      const currentSpineIndex =
        currentLoc?.end?.index ?? currentLoc?.start?.index ?? null;
      const cfiHelper = rendition?.epubcfi || new EpubCFI();

      const isBeforeCutoff =
        modeBackwardsOnly && cutoffCfi
          ? (cfi: string) => {
              try {
                const matchCfi = new EpubCFI(cfi);
                matchCfi.collapse(true);
                return cfiHelper.compare(matchCfi, cutoffCfi) <= 0;
              } catch {
                return true;
              }
            }
          : undefined;

      const results: SearchResult[] = [];
      let totalOccurrences = 0;
      const spineItems = book.spine.spineItems;

      for (let i = 0; i < spineItems.length; i++) {
        if (currentSearchId !== searchIdRef.current) return;

        const item = spineItems[i];
        if (
          modeBackwardsOnly &&
          currentSpineIndex !== null &&
          (item.index ?? i) > currentSpineIndex
        ) {
          break;
        }
        await item.load(book.load.bind(book));

        let matches: { cfi: string; excerpt: string }[] = [];
        let sectionOccurrences = 0;
        try {
          if (currentSearchId !== searchIdRef.current) {
            return;
          }
          const sectionResult = searchSectionForMatches(
            item,
            query,
            isBeforeCutoff,
          );
          matches = sectionResult.matches;
          sectionOccurrences = sectionResult.totalOccurrences;
        } finally {
          item.unload();
        }

        if (currentSearchId !== searchIdRef.current) return;

        if (sectionOccurrences > 0) {
          totalOccurrences += sectionOccurrences;
          setOccurrenceCount(totalOccurrences);
        }

        if (matches.length > 0) {
          const searchToc = (
            items: TocItem[],
            targetHref: string,
          ): string | null => {
            for (const t of items) {
              if (t.href === targetHref || t.href.split("#")[0] === targetHref)
                return t.label;
              if (t.subitems && t.subitems.length > 0) {
                const found = searchToc(t.subitems, targetHref);
                if (found) return found;
              }
            }
            return null;
          };

          const chapterName = searchToc(toc, item.href) || "Unknown Chapter";

          for (const match of matches) {
            let percentage = 0;
            if (book.locations && book.locations.length() > 0) {
              const percentCfi = book.locations.percentageFromCfi(match.cfi);
              if (percentCfi > 0) {
                percentage = Math.round(percentCfi * 100);
              }
            }

            results.push({
              cfi: match.cfi,
              excerpt: match.excerpt,
              chapter: chapterName.trim(),
              percentage,
            });
          }

          if (currentSearchId === searchIdRef.current) {
            setSearchResults([...results]);
          }
        }
      }

      if (currentSearchId === searchIdRef.current) {
        setIsSearching(false);
      }
    } catch (error) {
      console.error("Search failed:", error);
      if (currentSearchId === searchIdRef.current) setIsSearching(false);
    }
  };

  useEffect(() => {
    const queryChanged = prevSearchQueryRef.current !== searchQuery;
    prevSearchQueryRef.current = searchQuery;

    searchIdRef.current++;

    if (!normalizeSearchText(searchQuery)) {
      setExecutedSearchKey("");
      setSearchResults([]);
      setOccurrenceCount(0);
      setIsSearching(false);
      return;
    }

    if (!queryChanged) {
      void executeSearch(searchQuery, backwardsOnly);
      return;
    }

    setIsSearching(false);
    const delayFn = setTimeout(() => {
      void executeSearch(searchQuery, backwardsOnly);
    }, 1000);

    return () => clearTimeout(delayFn);
  }, [searchQuery, backwardsOnly]);

  useEffect(() => {
    return () => {
      searchIdRef.current++;
    };
  }, []);

  return (
    <div
      onClick={onClose}
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-lg h-[80%] max-h-[700px] rounded-2xl shadow-2xl border flex flex-col overflow-hidden ${
          isLight
            ? "bg-[#fdfaf3] border-stone-900/10 text-stone-800"
            : "bg-[#18181c] border-white/10 text-zinc-100"
        }`}
      >
        {/* Search Card Header */}
        <div
          className={`flex items-center justify-between px-4 py-3.5 border-b ${
            isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
          }`}
        >
          <h2 className="text-sm font-semibold tracking-tight">Search Book</h2>
          <button
            onClick={onClose}
            aria-label="Close search"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              isLight
                ? "text-stone-500 hover:bg-stone-900/[0.07] hover:text-stone-800"
                : "text-zinc-400 hover:bg-white/[0.08] hover:text-white"
            }`}
          >
            <svg
              className="w-4 h-4"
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
        </div>

        {/* Search Input Area */}
        <div
          className={`p-4 border-b flex flex-col gap-3 ${
            isLight
              ? "border-stone-900/[0.08] bg-stone-900/[0.02]"
              : "border-white/[0.08] bg-white/[0.02]"
          }`}
        >
          <input
            type="text"
            placeholder="Start typing to search..."
            value={searchQuery}
            onFocus={onInputFocus}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            className={`w-full rounded-xl px-3.5 py-2 text-sm border focus:outline-none transition-colors ${
              isLight
                ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
            }`}
          />

          <button
            type="button"
            role="switch"
            aria-checked={backwardsOnly}
            onClick={onBackwardsOnlyToggle}
            className="w-full flex items-center justify-between cursor-pointer select-none"
          >
            <span
              className={`text-xs font-medium ${
                isLight ? "text-stone-600" : "text-zinc-300"
              }`}
            >
              Backwards only
            </span>
            <span
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                backwardsOnly
                  ? isLight
                    ? "bg-blue-600"
                    : "bg-blue-500"
                  : isLight
                    ? "bg-stone-900/15"
                    : "bg-white/20"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  backwardsOnly ? "translate-x-5" : "translate-x-0.5"
                }`}
              />
            </span>
          </button>
        </div>

        {/* Occurrence Count Indicator Bar */}
        {normalizedHighlightQuery && (
          <div
            className={`px-4 py-2 border-b flex items-center justify-between gap-2 text-xs shrink-0 ${
              isLight
                ? "border-stone-900/[0.08] bg-stone-900/[0.03] text-stone-600"
                : "border-white/[0.08] bg-white/[0.03] text-zinc-400"
            }`}
          >
            {isDebouncePending ? (
              <span className="italic opacity-80">
                {backwardsOnly
                  ? "Searching book read so far..."
                  : "Searching entire book..."}
              </span>
            ) : (
              <>
                <span className="truncate">
                  Appears{" "}
                  <span
                    className={`font-semibold tabular-nums ${
                      isLight ? "text-stone-900" : "text-zinc-100"
                    }`}
                  >
                    {occurrenceCount}
                  </span>{" "}
                  {occurrenceCount === 1 ? "time" : "times"}{" "}
                  {backwardsOnly ? "in book read so far" : "in the book"}
                </span>

                {isSearching ? (
                  <span className="inline-flex items-center gap-1.5 shrink-0 text-[11px] font-medium">
                    <span
                      className={`w-3 h-3 rounded-full border-[1.5px] border-t-transparent animate-spin ${
                        isLight ? "border-blue-600" : "border-blue-400"
                      }`}
                    />
                    Scanning
                  </span>
                ) : (
                  searchResults.length > 0 &&
                  occurrenceCount !== searchResults.length && (
                    <span
                      className={`shrink-0 text-[11px] tabular-nums ${
                        isLight ? "text-stone-500" : "text-zinc-500"
                      }`}
                    >
                      {searchResults.length}{" "}
                      {searchResults.length === 1 ? "passage" : "passages"}
                    </span>
                  )
                )}
              </>
            )}
          </div>
        )}

        {/* Search Results Area */}
        <div className="flex-1 overflow-y-auto p-2">
          {searchResults.length > 0 ? (
            <div className="space-y-1">
              {searchResults.map((res, i) => (
                <button
                  key={i}
                  onClick={() => void onSelectResult(res.cfi)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                    isLight
                      ? "border-stone-900/[0.06] hover:bg-stone-900/[0.04]"
                      : "border-white/[0.06] hover:bg-white/[0.05]"
                  }`}
                >
                  <div
                    className={`flex justify-between items-start text-[10px] uppercase tracking-widest font-semibold mb-1.5 ${
                      isLight ? "text-stone-500" : "text-zinc-400"
                    }`}
                  >
                    <span className="truncate pr-2">{res.chapter}</span>
                    <span className="shrink-0">{res.percentage}%</span>
                  </div>

                  <p
                    className={`text-xs sm:text-sm italic leading-relaxed ${
                      isLight ? "text-stone-700" : "text-zinc-300"
                    }`}
                  >
                    {safeRegex
                      ? (res.excerpt || "")
                          .split(safeRegex)
                          .map((part, index) =>
                            part &&
                            normalizeSearchText(part) ===
                              normalizedHighlightQuery ? (
                              <mark
                                key={index}
                                className={`rounded px-1 ${
                                  isLight
                                    ? "bg-amber-400/40 text-stone-900"
                                    : "bg-amber-400/30 text-amber-100"
                                }`}
                              >
                                {part}
                              </mark>
                            ) : (
                              part
                            ),
                          )
                      : res.excerpt}
                  </p>
                </button>
              ))}

              {isSearching && (
                <div
                  className={`text-center py-4 text-[10px] uppercase tracking-widest animate-pulse font-semibold ${
                    isLight ? "text-stone-500" : "text-zinc-500"
                  }`}
                >
                  Scanning remaining chapters...
                </div>
              )}
            </div>
          ) : isSearching || isDebouncePending ? (
            <div
              className={`flex flex-col items-center justify-center h-full gap-3 ${
                isLight ? "text-stone-500" : "text-zinc-400"
              }`}
            >
              <span
                className={`w-6 h-6 rounded-full border-2 border-t-transparent animate-spin ${
                  isLight ? "border-blue-600" : "border-blue-400"
                }`}
              />
              <p className="text-xs sm:text-sm">
                {backwardsOnly
                  ? "Scanning book read so far..."
                  : "Scanning entire book..."}
              </p>
            </div>
          ) : normalizedHighlightQuery ? (
            <p
              className={`text-center mt-10 text-xs sm:text-sm ${
                isLight ? "text-stone-500" : "text-zinc-500"
              }`}
            >
              No results found for "{searchQuery}".
            </p>
          ) : (
            <p
              className={`text-center mt-10 text-xs sm:text-sm ${
                isLight ? "text-stone-500" : "text-zinc-500"
              }`}
            >
              Type a keyword to begin searching.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}