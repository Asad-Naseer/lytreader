import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EpubCFI } from "epubjs";
import type { SearchResult, TocItem } from "./readerUtils";
import {
  buildHighlightRegex,
  buildSearchMatchRegex,
  normalizeSearchText,
  searchSectionForMatches,
} from "./readerSearch";
import { useBackdropDismiss } from "../../utils/backdropDismiss";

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

const PROGRESS_FLUSH_MS = 120;
const YIELD_INTERVAL_MS = 16;

interface SearchResultItemProps {
  result: SearchResult;
  safeRegex: RegExp | null;
  normalizedHighlightQuery: string;
  onSelectResult: (cfi: string) => void | Promise<void>;
}

const SearchResultItem = memo(function SearchResultItem({
  result,
  safeRegex,
  normalizedHighlightQuery,
  onSelectResult,
}: SearchResultItemProps) {
  return (
    <button
      onClick={() => void onSelectResult(result.cfi)}
      className="neo-lift w-full text-left p-3.5 rounded-neo border-2 border-neo-border bg-neo-surface cursor-pointer"
    >
      <div className="flex justify-between items-start gap-2 font-mono text-[10px] uppercase tracking-widest font-bold text-neo-muted mb-1.5">
        <span className="truncate pr-2">{result.chapter}</span>
        <span className="shrink-0">{result.percentage}%</span>
      </div>

      <p className="text-xs sm:text-sm italic leading-relaxed text-neo-ink">
        {safeRegex
          ? (result.excerpt || "").split(safeRegex).map((part, index) =>
              part &&
              normalizeSearchText(part) === normalizedHighlightQuery ? (
                <mark
                  key={index}
                  className="bg-neo-accent text-neo-accent-ink border border-neo-border rounded-[2px] px-1 font-medium"
                >
                  {part}
                </mark>
              ) : (
                part
              ),
            )
          : result.excerpt}
      </p>
    </button>
  );
});

export default function BookSearchModal({
  book,
  rendition,
  toc,
  locationsPromiseRef,
  searchQuery,
  backwardsOnly,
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
  const onSelectResultRef = useRef(onSelectResult);
  onSelectResultRef.current = onSelectResult;
  const backdropDismissProps = useBackdropDismiss(onClose);

  const handleSelectResult = useCallback(
    (cfi: string) => onSelectResultRef.current(cfi),
    [],
  );

  const highlightQuery = searchQuery.trim();
  const normalizedHighlightQuery = useMemo(
    () => normalizeSearchText(highlightQuery),
    [highlightQuery],
  );
  const safeRegex = useMemo(
    () => buildHighlightRegex(highlightQuery),
    [highlightQuery],
  );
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
    const precheckRegex = buildSearchMatchRegex(query);
    const bookLoader = book.load.bind(book);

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
      let lastFlushedCount = 0;
      let lastFlushedOccurrences = 0;
      let lastFlushAt = 0;
      let lastYieldAt = performance.now();
      const spineItems = book.spine.spineItems;
      const chapterLabelByHref = new Map<string, string>();
      const indexToc = (items: TocItem[]) => {
        for (const t of items) {
          const href = t.href || "";
          if (href && !chapterLabelByHref.has(href)) {
            chapterLabelByHref.set(href, t.label);
          }
          const root = href.split("#")[0];
          if (root && !chapterLabelByHref.has(root)) {
            chapterLabelByHref.set(root, t.label);
          }
          if (t.subitems && t.subitems.length > 0) {
            indexToc(t.subitems);
          }
        }
      };
      indexToc(toc);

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
        await item.load(bookLoader);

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
            precheckRegex,
          );
          matches = sectionResult.matches;
          sectionOccurrences = sectionResult.totalOccurrences;
        } finally {
          item.unload();
        }

        if (currentSearchId !== searchIdRef.current) return;

        if (sectionOccurrences > 0) {
          totalOccurrences += sectionOccurrences;
        }

        if (matches.length > 0) {
          const chapterName =
            chapterLabelByHref.get(item.href) || "Unknown Chapter";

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
        }

        const now = performance.now();
        const hasNewData =
          totalOccurrences !== lastFlushedOccurrences ||
          results.length !== lastFlushedCount;
        const shouldFlush =
          hasNewData &&
          (lastFlushAt === 0 || now - lastFlushAt >= PROGRESS_FLUSH_MS);

        if (shouldFlush) {
          lastFlushAt = now;
          if (totalOccurrences !== lastFlushedOccurrences) {
            lastFlushedOccurrences = totalOccurrences;
            setOccurrenceCount(totalOccurrences);
          }
          if (results.length !== lastFlushedCount) {
            lastFlushedCount = results.length;
            setSearchResults(results.slice());
          }
        }

        if (now - lastYieldAt >= YIELD_INTERVAL_MS) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYieldAt = performance.now();
        }
      }

      if (currentSearchId === searchIdRef.current) {
        if (totalOccurrences !== lastFlushedOccurrences) {
          setOccurrenceCount(totalOccurrences);
        }
        if (results.length !== lastFlushedCount) {
          setSearchResults(results.slice());
        }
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
      {...backdropDismissProps}
      className="absolute inset-0 z-30 flex items-center justify-center neo-overlay p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-lg h-[82%] max-h-[720px] flex flex-col overflow-hidden"
      >
        {/* Search Card Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2">
          <h2 className="flex items-center gap-2 text-base font-bold tracking-tight">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-neo border-2 border-neo-border bg-neo-accent text-neo-accent-ink">
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </span>
            Search Book
          </h2>
          <button
            onClick={onClose}
            aria-label="Close search"
            className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Search Input Area */}
        <div className="p-4 border-b-2 border-neo-border bg-neo-surface-2 flex flex-col gap-3">
          <input
            type="text"
            placeholder="Start typing to search..."
            value={searchQuery}
            onFocus={onInputFocus}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            className="neo-input"
          />

          <button
            type="button"
            role="switch"
            aria-checked={backwardsOnly}
            onClick={onBackwardsOnlyToggle}
            className="neo-btn neo-btn--between w-full"
          >
            <span className="text-xs font-bold">Backwards only</span>
            <span
              className={`neo-switch ${backwardsOnly ? "is-on" : ""}`}
              aria-hidden="true"
            >
              <span className="neo-switch__thumb" />
            </span>
          </button>
        </div>

        {/* Occurrence Count Indicator Bar */}
        {normalizedHighlightQuery && (
          <div className="px-4 py-2 border-b-2 border-neo-border bg-neo-surface flex items-center justify-between gap-2 text-xs font-medium text-neo-muted shrink-0">
            {isDebouncePending ? (
              <span className="font-mono text-[11px] font-bold uppercase tracking-wider">
                {backwardsOnly
                  ? "Searching book read so far..."
                  : "Searching entire book..."}
              </span>
            ) : (
              <>
                <span className="truncate">
                  Appears{" "}
                  <span className="inline-block px-1.5 py-0.5 rounded-[2px] border-2 border-neo-border bg-neo-accent text-neo-accent-ink font-mono text-[11px] font-bold tabular-nums">
                    {occurrenceCount}
                  </span>{" "}
                  {occurrenceCount === 1 ? "time" : "times"}{" "}
                  {backwardsOnly ? "in book read so far" : "in the book"}
                </span>

                {isSearching ? (
                  <span className="inline-flex items-center gap-1.5 shrink-0 font-mono text-[10px] font-bold uppercase tracking-wider text-neo-ink">
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-neo-ink border-t-transparent animate-spin" />
                    Scanning
                  </span>
                ) : (
                  searchResults.length > 0 &&
                  occurrenceCount !== searchResults.length && (
                    <span className="shrink-0 font-mono text-[10px] font-bold tabular-nums text-neo-muted">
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
        <div className="neo-scroll flex-1 overflow-y-auto p-2.5 bg-neo-surface">
          {searchResults.length > 0 ? (
            <div className="space-y-2">
              {searchResults.map((res, i) => (
                <SearchResultItem
                  key={`${res.cfi}-${i}`}
                  result={res}
                  safeRegex={safeRegex}
                  normalizedHighlightQuery={normalizedHighlightQuery}
                  onSelectResult={handleSelectResult}
                />
              ))}

              {isSearching && (
                <div className="text-center py-4 font-mono text-[10px] uppercase tracking-widest animate-pulse font-bold text-neo-muted">
                  Scanning remaining chapters...
                </div>
              )}
            </div>
          ) : isSearching || isDebouncePending ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-neo-muted">
              <span className="w-7 h-7 rounded-full border-2 border-neo-ink border-t-transparent animate-spin" />
              <p className="text-xs sm:text-sm font-bold">
                {backwardsOnly
                  ? "Scanning book read so far..."
                  : "Scanning entire book..."}
              </p>
            </div>
          ) : normalizedHighlightQuery ? (
            <p className="text-center mt-10 text-xs sm:text-sm font-medium text-neo-muted">
              No results found for "{searchQuery}".
            </p>
          ) : (
            <p className="text-center mt-10 text-xs sm:text-sm font-medium text-neo-muted">
              Type a keyword to begin searching.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}