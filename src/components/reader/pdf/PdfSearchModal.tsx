import { useEffect, useRef, useState } from "react";
import type { SearchResult } from "../readerUtils";
import {
  buildSearchMatchRegex,
  normalizeSearchText,
} from "../readerSearch";
import SearchModalView from "../SearchModalView";
import type { PdfSession } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { FlatOutlineEntry } from "../../../pdf/pdfOutline";
import { searchPdfPageMatches } from "./pdfSearch";

interface PdfSearchModalProps {
  session: PdfSession;
  currentAnchor: PdfPointAnchor;
  outlineFlat: FlatOutlineEntry[];
  searchQuery: string;
  backwardsOnly: boolean;
  onSearchQueryChange: (query: string) => void;
  onBackwardsOnlyToggle: () => void;
  onInputFocus: () => void;
  onSelectResult: (cfi: string) => void | Promise<void>;
  onClose: () => void;
}

const PROGRESS_FLUSH_MS = 120;
const YIELD_INTERVAL_MS = 16;

export default function PdfSearchModal({
  session,
  currentAnchor,
  outlineFlat,
  searchQuery,
  backwardsOnly,
  onSearchQueryChange,
  onBackwardsOnlyToggle,
  onInputFocus,
  onSelectResult,
  onClose,
}: PdfSearchModalProps) {
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [occurrenceCount, setOccurrenceCount] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [executedSearchKey, setExecutedSearchKey] = useState("");
  const searchIdRef = useRef(0);
  const prevSearchQueryRef = useRef(searchQuery);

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
    if (!normalizedQuery) return;
    const precheckRegex = buildSearchMatchRegex(query);
    if (!precheckRegex) return;
    const regex = new RegExp(precheckRegex.source, "gi");
    const currentSearchId = ++searchIdRef.current;
    const searchKey = `${normalizedQuery}::${modeBackwardsOnly ? "1" : "0"}`;
    setExecutedSearchKey(searchKey);
    setIsSearching(true);
    setSearchResults([]);
    setOccurrenceCount(0);

    try {
      const results: SearchResult[] = [];
      let totalOccurrences = 0;
      let lastFlushedCount = 0;
      let lastFlushedOccurrences = 0;
      let lastFlushAt = 0;
      let lastYieldAt = performance.now();
      const totalPages = session.numPages;
      const cutoffPage = Math.max(1, Math.min(totalPages, currentAnchor.page));
      const lastPage = modeBackwardsOnly ? cutoffPage : totalPages;

      for (let page = 1; page <= lastPage; page++) {
        if (currentSearchId !== searchIdRef.current) return;
        let model;
        try {
          model = await session.getPageText(page);
        } catch {
          continue;
        }
        if (currentSearchId !== searchIdRef.current) return;
        const text = model.flatText;
        if (text) {
          const pageResult = searchPdfPageMatches(
            session,
            page,
            model,
            regex,
            totalPages,
            outlineFlat,
          );
          totalOccurrences += pageResult.occurrences;
          if (pageResult.results.length > 0) {
            results.push(...pageResult.results);
          }
        }

        const now = performance.now();
        const hasNewData =
          totalOccurrences !== lastFlushedOccurrences ||
          results.length !== lastFlushedCount;
        if (
          hasNewData &&
          (lastFlushAt === 0 || now - lastFlushAt >= PROGRESS_FLUSH_MS)
        ) {
          lastFlushAt = now;
          lastFlushedOccurrences = totalOccurrences;
          lastFlushedCount = results.length;
          setOccurrenceCount(totalOccurrences);
          setSearchResults(results.slice());
        }
        if (now - lastYieldAt >= YIELD_INTERVAL_MS) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYieldAt = performance.now();
        }
      }

      if (currentSearchId === searchIdRef.current) {
        setOccurrenceCount(totalOccurrences);
        setSearchResults(results.slice());
        setIsSearching(false);
      }
    } catch (error) {
      console.error("PDF search failed:", error);
      if (currentSearchId === searchIdRef.current) setIsSearching(false);
    }
  };

  useEffect(() => {
    const queryChanged = prevSearchQueryRef.current !== searchQuery;
    prevSearchQueryRef.current = searchQuery;
    searchIdRef.current += 1;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, backwardsOnly, session]);

  useEffect(() => {
    return () => {
      searchIdRef.current += 1;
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
