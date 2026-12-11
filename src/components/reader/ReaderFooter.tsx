import type { ReadingMode } from "./readerUtils";

interface ReaderFooterProps {
  isLight: boolean;
  showHeaderFooter: boolean;
  showSidebar: boolean;
  pageInfo: string;
  currentChapter: string;
  currentPercentage: number;
  fontSize: number;
  theme: "dark" | "light";
  readingMode: ReadingMode;
  showFontMenu: boolean;
  ttsBarOpen: boolean;
  onExpandFooter: () => void;
  onToggleFontMenu: () => void;
  onChangeFontSize: (delta: number) => void;
  onToggleTheme: () => void;
  onChangeReadingMode: (mode: ReadingMode) => void;
  onOpenReadAloud: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onOpenSearch: () => void;
}

export default function ReaderFooter({
  isLight,
  showHeaderFooter,
  showSidebar,
  pageInfo,
  currentChapter,
  currentPercentage,
  fontSize,
  theme,
  readingMode,
  showFontMenu,
  ttsBarOpen,
  onExpandFooter,
  onToggleFontMenu,
  onChangeFontSize,
  onToggleTheme,
  onChangeReadingMode,
  onOpenReadAloud,
  onPrevPage,
  onNextPage,
  onOpenSearch,
}: ReaderFooterProps) {
  const isPaginated = readingMode === "paginated";
  const showPersistentBar = (!showHeaderFooter && !showSidebar) || isPaginated;

  return (
    <>
      {/* PERSISTENT FOOTER (also keeps viewport height constant in paginated mode) */}
      {showPersistentBar && (
        <div
          onClick={!showHeaderFooter && !showSidebar ? onExpandFooter : undefined}
          className={`h-6 w-full shrink-0 flex items-center justify-between px-4 text-[10px] uppercase tracking-widest font-semibold relative z-10 select-none ${
            !showHeaderFooter && !showSidebar ? "cursor-pointer" : "pointer-events-none opacity-0"
          } ${
            isLight
              ? "bg-[#fbf5e6] text-stone-500"
              : "bg-[#1c1c1c] text-zinc-500"
          }`}
        >
          <div className="flex-1">{pageInfo}</div>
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
          } w-full px-3 py-2 flex items-center justify-between border-t backdrop-blur-md ${
            isLight
              ? "bg-[#f4ecd8]/92 text-stone-800 border-stone-900/10"
              : "bg-[#18181c]/92 text-zinc-100 border-white/[0.08]"
          }`}
        >
          {/* Left Side: Typography, Reading Mode, Reader Theme & Read Aloud */}
          <div className="relative w-1/3">
            <button
              onClick={onToggleFontMenu}
              className={`rounded-xl font-semibold text-sm py-2 px-3 flex items-center justify-center border transition-colors cursor-pointer ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10 text-stone-800"
                  : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10 text-zinc-100"
              }`}
            >
              Aa
            </button>

            {showFontMenu && (
              <div
                className={`absolute bottom-full left-0 mb-3 p-3 rounded-2xl shadow-2xl border backdrop-blur-xl flex flex-col gap-2.5 min-w-[180px] ${
                  isLight
                    ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
                    : "bg-[#18181c]/95 text-zinc-100 border-white/10"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => onChangeFontSize(-10)}
                    className={`w-8 h-8 rounded-xl font-semibold text-lg flex items-center justify-center border transition-colors cursor-pointer ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                        : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                    }`}
                  >
                    −
                  </button>
                  <span className="w-12 text-center text-xs font-semibold">
                    {fontSize}%
                  </span>
                  <button
                    onClick={() => onChangeFontSize(10)}
                    className={`w-8 h-8 rounded-xl font-semibold text-lg flex items-center justify-center border transition-colors cursor-pointer ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                        : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                    }`}
                  >
                    +
                  </button>
                </div>

                <div
                  className={`border-t ${
                    isLight ? "border-stone-900/10" : "border-white/10"
                  }`}
                />

                <div
                  className={`p-1 rounded-xl grid grid-cols-2 gap-1 ${
                    isLight ? "bg-stone-900/[0.05]" : "bg-white/[0.06]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onChangeReadingMode("scrolled")}
                    className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      readingMode === "scrolled"
                        ? isLight
                          ? "bg-white text-stone-900 shadow-sm"
                          : "bg-white/15 text-white shadow-sm"
                        : isLight
                          ? "text-stone-500 hover:text-stone-800"
                          : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Scrolled
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeReadingMode("paginated")}
                    className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      readingMode === "paginated"
                        ? isLight
                          ? "bg-white text-stone-900 shadow-sm"
                          : "bg-white/15 text-white shadow-sm"
                        : isLight
                          ? "text-stone-500 hover:text-stone-800"
                          : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Paged
                  </button>
                </div>

                <div
                  className={`border-t ${
                    isLight ? "border-stone-900/10" : "border-white/10"
                  }`}
                />

                <button
                  onClick={onToggleTheme}
                  className={`w-full py-2 px-3 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                    isLight
                      ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                      : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                  }`}
                >
                  {theme === "dark" ? "Light mode" : "Dark mode"}
                </button>

                <div
                  className={`border-t ${
                    isLight ? "border-stone-900/10" : "border-white/10"
                  }`}
                />

                <button
                  onClick={onOpenReadAloud}
                  className={`w-full py-2 px-3 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer ${
                    ttsBarOpen
                      ? isLight
                        ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                        : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
                      : isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                        : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                  }`}
                >
                  <svg
                    className="w-3.5 h-3.5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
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
          <div className="flex items-center gap-3 sm:gap-5">
            <button
              onClick={onPrevPage}
              aria-label="Previous page"
              className={`flex items-center justify-center rounded-xl p-2 border transition-colors cursor-pointer ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/20 border-stone-900/10"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/25 border-white/10"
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
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <div
              className={`text-center text-[11px] uppercase whitespace-nowrap font-semibold tracking-wider ${
                isLight ? "text-stone-600" : "text-zinc-400"
              }`}
            >
              {pageInfo}
            </div>

            <button
              onClick={onNextPage}
              aria-label="Next page"
              className={`flex items-center justify-center rounded-xl p-2 border transition-colors cursor-pointer ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/20 border-stone-900/10"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/25 border-white/10"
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
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>

          {/* Right Side: Search */}
          <div className="w-1/3 flex justify-end">
            <button
              onClick={onOpenSearch}
              aria-label="Search book"
              className={`rounded-xl p-2.5 border transition-colors cursor-pointer ${
                isLight
                  ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                  : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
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