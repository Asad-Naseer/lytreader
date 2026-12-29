import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { SearchResult } from "./readerUtils";
import {
  buildHighlightRegex,
  normalizeSearchText,
} from "./readerSearch";
import {
  ModalBackdrop,
  ModalCloseButton,
  ModalPanel,
} from "../ModalPrimitives";

interface SearchModalViewProps {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  backwardsOnly: boolean;
  onBackwardsOnlyToggle: () => void;
  onInputFocus: () => void;
  onClose: () => void;
  searchResults: SearchResult[];
  occurrenceCount: number;
  isSearching: boolean;
  isDebouncePending: boolean;
  onSelectResult: (cfi: string) => void | Promise<void>;
}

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

export default function SearchModalView({
  searchQuery,
  onSearchQueryChange,
  backwardsOnly,
  onBackwardsOnlyToggle,
  onInputFocus,
  onClose,
  searchResults,
  occurrenceCount,
  isSearching,
  isDebouncePending,
  onSelectResult,
}: SearchModalViewProps) {
  const onSelectResultRef = useRef(onSelectResult);
  useEffect(() => {
    onSelectResultRef.current = onSelectResult;
  });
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

  return (
    <ModalBackdrop
      variant="absolute"
      zClass="z-30"
      safeArea={false}
      onDismiss={onClose}
    >
      <ModalPanel className="max-w-lg h-[82%] max-h-[720px]">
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
          <ModalCloseButton ariaLabel="Close search" onClick={onClose} />
        </div>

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
      </ModalPanel>
    </ModalBackdrop>
  );
}
