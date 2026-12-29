import { useEffect, useRef, useState } from "react";
import { EpubCFI } from "epubjs";
import type { SearchResult, TocItem } from "./readerUtils";
import {
  buildSearchMatchRegex,
  normalizeSearchText,
  searchSectionForMatches,
} from "./readerSearch";
import SearchModalView from "./SearchModalView";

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

  const normalizedHighlightQuery = normalizeSearchText(searchQuery.trim());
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
    <SearchModalView
      searchQuery={searchQuery}
      onSearchQueryChange={onSearchQueryChange}
      backwardsOnly={backwardsOnly}
      onBackwardsOnlyToggle={onBackwardsOnlyToggle}
      onInputFocus={onInputFocus}
      onClose={onClose}
      searchResults={searchResults}
      occurrenceCount={occurrenceCount}
      isSearching={isSearching}
      isDebouncePending={isDebouncePending}
      onSelectResult={onSelectResult}
    />
  );
}
