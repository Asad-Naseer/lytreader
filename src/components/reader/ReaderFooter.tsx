import type { ReadingMode } from "./readerUtils";
import { getShelfThemeLabel, type ShelfTheme } from "../../theme";
import ThemeIcon from "../ThemeIcon";

interface ReaderFooterProps {
  isLight: boolean;
  showHeaderFooter: boolean;
  showSidebar: boolean;
  pageInfo: string;
  currentChapter: string;
  currentPercentage: number;
  fontSize: number;
  nextTheme: ShelfTheme;
  readingMode: ReadingMode;
  showFontMenu: boolean;
  ttsBarOpen: boolean;
  extractedTextMode?: boolean;
  onExpandFooter: () => void;
  onToggleFontMenu: () => void;
  onChangeFontSize: (delta: number) => void;
  onToggleTheme: () => void;
  onChangeReadingMode: (mode: ReadingMode) => void;
  onToggleExtractedTextMode?: () => void;
  onOpenReadAloud: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onOpenSearch: () => void;
}

export default function ReaderFooter({
  showHeaderFooter,
  showSidebar,
  pageInfo,
  currentChapter,
  currentPercentage,
  fontSize,
  nextTheme,
  readingMode,
  showFontMenu,
  ttsBarOpen,
  extractedTextMode = false,
  onExpandFooter,
  onToggleFontMenu,
  onChangeFontSize,
  onToggleTheme,
  onChangeReadingMode,
  onToggleExtractedTextMode,
  onOpenReadAloud,
  onPrevPage,
  onNextPage,
  onOpenSearch,
}: ReaderFooterProps) {
  const isPaginated = readingMode === "paginated";
  const showPersistentBar = !showHeaderFooter || isPaginated;
  const nextThemeLabel = getShelfThemeLabel(nextTheme);

  return (
    <>
      {/* PERSISTENT MINI FOOTER (also keeps viewport height constant in paginated mode) */}
      {showPersistentBar && (
        <div
          onClick={!showHeaderFooter && !showSidebar ? onExpandFooter : undefined}
          className={`h-6 w-full shrink-0 flex items-center justify-between px-3 sm:px-4 relative z-10 select-none neo-reader-mini ${
            !showHeaderFooter && !showSidebar
              ? "cursor-pointer"
              : "pointer-events-none opacity-0"
          }`}
        >
          <div className="flex-1 truncate">{pageInfo}</div>
          <div className="flex-1 text-center truncate px-2">
            {currentChapter}
          </div>
          <div className="flex-1 text-right">{currentPercentage}%</div>
        </div>
      )}

      {/* FOOTER CONTROLS */}
      {showHeaderFooter && (
        <div
          className={`${
            isPaginated
              ? "absolute bottom-0 left-0 right-0 z-20"
              : "relative z-10 shrink-0"
          } w-full px-3 py-2.5 flex items-center justify-between gap-2 neo-reader-footer`}
        >
          {/* Left Side: Typography, Reading Mode, Reader Theme & Read Aloud */}
          <div className="relative w-1/3 min-w-0">
            <button
              onClick={onToggleFontMenu}
              aria-label="Typography and reading settings"
              aria-expanded={showFontMenu}
              className={`neo-btn neo-btn--icon ${
                showFontMenu ? "neo-btn--active" : ""
              }`}
            >
              <span className="text-sm font-bold leading-none">Aa</span>
            </button>

            {showFontMenu && (
              <div className="absolute bottom-full left-0 mb-3 p-3 neo-floating flex flex-col gap-3 min-w-[210px] z-30">
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => onChangeFontSize(-10)}
                    aria-label="Decrease font size"
                    className="neo-btn neo-btn--icon-sm"
                  >
                    −
                  </button>
                  <span className="w-12 text-center font-mono text-xs font-bold tabular-nums">
                    {fontSize}%
                  </span>
                  <button
                    onClick={() => onChangeFontSize(10)}
                    aria-label="Increase font size"
                    className="neo-btn neo-btn--icon-sm"
                  >
                    +
                  </button>
                </div>

                <div className="h-0.5 w-full bg-neo-border" />

                <div className="neo-segmented grid grid-cols-2">
                  <button
                    type="button"
                    onClick={() => onChangeReadingMode("scrolled")}
                    className={`neo-segmented__btn ${
                      readingMode === "scrolled" && !extractedTextMode
                        ? "is-active"
                        : ""
                    }`}
                  >
                    Scrolled
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeReadingMode("paginated")}
                    className={`neo-segmented__btn ${
                      readingMode === "paginated" && !extractedTextMode
                        ? "is-active"
                        : ""
                    }`}
                  >
                    Paged
                  </button>
                </div>

                {onToggleExtractedTextMode && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={extractedTextMode}
                    onClick={onToggleExtractedTextMode}
                    className={`neo-btn neo-btn--between w-full text-xs ${
                      extractedTextMode ? "neo-btn--active" : ""
                    }`}
                  >
                    <span>Extracted text</span>
                    <span
                      className={`neo-switch ${extractedTextMode ? "is-on" : ""}`}
                      aria-hidden="true"
                    >
                      <span className="neo-switch__thumb" />
                    </span>
                  </button>
                )}

                <div className="h-0.5 w-full bg-neo-border" />

                <button
                  onClick={onToggleTheme}
                  className="neo-btn w-full text-xs"
                >
                  <ThemeIcon theme={nextTheme} className="w-3.5 h-3.5 shrink-0" />
                  <span>{nextThemeLabel}</span>
                </button>

                <div className="h-0.5 w-full bg-neo-border" />

                <button
                  onClick={onOpenReadAloud}
                  className={`neo-btn w-full text-xs ${
                    ttsBarOpen ? "neo-btn--active" : ""
                  }`}
                >
                  <svg
                    className="w-3.5 h-3.5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                  <span>Read Aloud</span>
                </button>
              </div>
            )}
          </div>

          {/* Center Side: Navigation and Page Info */}
          <div className="flex items-center gap-2 sm:gap-4">
            <button
              onClick={onPrevPage}
              aria-label="Previous page"
              className="neo-btn neo-btn--icon"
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
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <div className="text-center font-mono text-[10px] sm:text-[11px] uppercase whitespace-nowrap font-bold tracking-wider tabular-nums text-neo-ink px-2.5 py-1 rounded-neo border-2 border-neo-border bg-neo-surface-2 shadow-[2px_2px_0_0_var(--neo-shadow)]">
              {pageInfo}
            </div>

            <button
              onClick={onNextPage}
              aria-label="Next page"
              className="neo-btn neo-btn--icon"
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
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>

          {/* Right Side: Search */}
          <div className="w-1/3 flex justify-end">
            <button
              onClick={onOpenSearch}
              aria-label="Search book"
              className="neo-btn neo-btn--icon"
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
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
