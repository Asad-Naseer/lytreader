import { useState, useEffect, memo } from "react";
import type { BookSummary, ShelfTheme } from "../App";
import type { BookDailyStat } from "../utils/sync";
import { registerBackHandler } from "../platform";

interface ShelfProps {
  books: BookSummary[];
  totalBooksCount: number;
  pinnedIds: Set<string>;
  bookStats: Record<string, BookDailyStat[]>;
  searchQuery: string;
  shelfTheme: ShelfTheme;
  onOpenBook: (book: BookSummary) => void;
  onDeleteBook: (book: BookSummary) => void;
  onTogglePin: (book: BookSummary) => void;
}

const formatDisplayTitle = (name: string): string =>
  name.replace(/\.epub$/i, "");

const formatStatDate = (dateStr: string): string => {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return dateStr;
  }
  const [year, month, day] = parts;
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const formatReadingDuration = (rawSeconds: number): string => {
  const total = Math.max(0, Math.round(rawSeconds));
  if (total === 0) return "0m";
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
};

const getCoverKey = (book: BookSummary): string =>
  `${book.id}:${book.cover.length}:${book.cover.slice(0, 48)}`;

function Shelf({
  books,
  totalBooksCount,
  pinnedIds,
  bookStats,
  searchQuery,
  onOpenBook,
  onDeleteBook,
  onTogglePin,
}: ShelfProps) {
  const [openMenu, setOpenMenu] = useState<{
    bookId: string;
    align: "left" | "right";
  } | null>(null);
  const [infoBook, setInfoBook] = useState<BookSummary | null>(null);
  const [failedCoverKeys, setFailedCoverKeys] = useState<Set<string>>(
    () => new Set(),
  );

  const markCoverFailed = (coverKey: string) => {
    setFailedCoverKeys((prev) => {
      if (prev.has(coverKey)) return prev;
      const next = new Set(prev);
      next.add(coverKey);
      return next;
    });
  };

  useEffect(() => {
    if (!openMenu) return;
    return registerBackHandler(() => {
      setOpenMenu(null);
      return true;
    });
  }, [openMenu]);

  useEffect(() => {
    if (!infoBook) return;
    return registerBackHandler(() => {
      setInfoBook(null);
      return true;
    });
  }, [infoBook]);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutsideClick = () => setOpenMenu(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("click", handleOutsideClick);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleOutsideClick);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!infoBook) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInfoBook(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [infoBook]);

  if (totalBooksCount === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="neo-panel p-6 sm:p-8 w-full max-w-md flex flex-col items-center">
          <div className="neo-empty-icon w-16 h-16 rounded-neo border-2 border-neo-border bg-neo-accent text-neo-accent-ink shadow-[3px_3px_0_0_var(--neo-shadow)] flex items-center justify-center mb-4">
            <svg
              className="w-8 h-8"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
          </div>
          <p className="text-lg font-bold tracking-tight">No Books Imported</p>
          <p className="text-sm font-medium mt-1.5 text-neo-muted">
            Open the menu to import EPUB files
          </p>
        </div>
      </div>
    );
  }

  if (books.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="neo-panel px-5 py-4 max-w-md text-sm font-bold">
          No books found for "{searchQuery.trim()}"
        </div>
      </div>
    );
  }

  const infoStats = infoBook ? (bookStats[infoBook.id] ?? []) : [];
  const totalReadingSeconds = infoStats.reduce(
    (sum, stat) => sum + (stat.readingSeconds ?? stat.seconds ?? 0),
    0,
  );
  const infoCoverKey = infoBook?.cover ? getCoverKey(infoBook) : "";
  const showInfoCoverImage =
    Boolean(infoBook?.cover) && !failedCoverKeys.has(infoCoverKey);

  return (
    <>
      <main className="flex-1 p-3 sm:p-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-6">
          {books.map((book) => {
            const isPinned = pinnedIds.has(book.id);
            const isMenuOpen = openMenu?.bookId === book.id;
            const menuAlign = openMenu?.align ?? "right";
            const displayTitle = formatDisplayTitle(book.name);
            const coverKey = book.cover ? getCoverKey(book) : "";
            const showCoverImage =
              Boolean(book.cover) && !failedCoverKeys.has(coverKey);

            return (
              <div
                key={book.id}
                className={`group relative flex flex-col ${isMenuOpen ? "z-30" : ""}`}
              >
                <div
                  onClick={() => onOpenBook(book)}
                  className="neo-book-card aspect-[2/3] w-full cursor-pointer"
                >
                  {/* Cover Image / Fallback */}
                  <div className="w-full h-full rounded-[2px] overflow-hidden">
                    {showCoverImage ? (
                      <img
                        src={book.cover}
                        alt={displayTitle}
                        loading="lazy"
                        decoding="async"
                        onError={() => markCoverFailed(coverKey)}
                        className="w-full h-full object-cover block"
                      />
                    ) : (
                      <div className="w-full h-full p-4 flex flex-col items-center justify-center text-center bg-neo-surface-3 text-neo-ink">
                        <span className="text-xs font-bold leading-snug line-clamp-4">
                          {displayTitle}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Pinned Badge */}
                  {isPinned && (
                    <button
                      type="button"
                      aria-label={`Unpin ${displayTitle}`}
                      title="Unpin book"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePin(book);
                      }}
                      className="neo-btn neo-btn--icon-sm absolute top-1 left-1 z-10"
                    >
                      <svg
                        className="w-4 h-4"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                      >
                        <path d="M16 3a1 1 0 0 1 .707 1.707L15 6.414V11l2.293 2.293A1 1 0 0 1 16.586 15H13v5.5a1 1 0 1 1-2 0V15H7.414a1 1 0 0 1-.707-1.707L9 11V6.414L7.293 4.707A1 1 0 0 1 8 3h8z" />
                      </svg>
                    </button>
                  )}

                  {/* Three-Dot Menu Button */}
                  <button
                    type="button"
                    aria-label={`Options for ${displayTitle}`}
                    title={`Options for ${displayTitle}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isMenuOpen) {
                        setOpenMenu(null);
                        return;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const align = rect.left < 185 ? "left" : "right";
                      setOpenMenu({ bookId: book.id, align });
                    }}
                    className="neo-btn neo-btn--icon-sm absolute top-1 right-1 z-10"
                  >
                    <svg
                      className="w-4 h-4"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <circle cx="12" cy="5.5" r="1.75" />
                      <circle cx="12" cy="12" r="1.75" />
                      <circle cx="12" cy="18.5" r="1.75" />
                    </svg>
                  </button>

                  {/* Dropdown Menu */}
                  {isMenuOpen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute top-11 ${
                        menuAlign === "left" ? "left-2" : "right-2"
                      } z-30 w-48 neo-floating p-1.5 flex flex-col gap-0.5`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onTogglePin(book);
                        }}
                        className="neo-menu-item"
                      >
                        <svg
                          className="w-3.5 h-3.5 shrink-0"
                          viewBox="0 0 24 24"
                          fill={isPinned ? "currentColor" : "none"}
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M12 17v5" />
                          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                        </svg>
                        <span>{isPinned ? "Unpin Book" : "Pin Book"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          setInfoBook(book);
                        }}
                        className="neo-menu-item"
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
                          <circle cx="12" cy="12" r="9" />
                          <line x1="12" y1="16" x2="12" y2="12" />
                          <line x1="12" y1="8" x2="12.01" y2="8" />
                        </svg>
                        <span>Book Information</span>
                      </button>

                      <div className="my-1 border-t-2 border-neo-border" />

                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onDeleteBook(book);
                        }}
                        className="neo-menu-item neo-menu-item--danger"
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
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                          <path d="M10 11v6" />
                          <path d="M14 11v6" />
                          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                        </svg>
                        <span>Delete Book</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Book Title */}
                <p
                  onClick={() => onOpenBook(book)}
                  title={displayTitle}
                  className="mt-2.5 px-0.5 text-xs sm:text-sm font-bold truncate cursor-pointer group-hover:underline decoration-2 underline-offset-2"
                >
                  {displayTitle}
                </p>
              </div>
            );
          })}
        </div>
      </main>

      {/* BOOK INFORMATION MODAL */}
      {infoBook && (
        <div
          onClick={() => setInfoBook(null)}
          className="fixed inset-0 z-50 neo-overlay p-4 flex items-center justify-center"
          style={{
            paddingTop: "max(1rem, env(safe-area-inset-top))",
            paddingBottom: "max(1rem, env(safe-area-inset-bottom))",
            paddingLeft: "max(1rem, env(safe-area-inset-left))",
            paddingRight: "max(1rem, env(safe-area-inset-right))",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="neo-panel neo-panel--modal w-full max-w-md max-h-[84vh] flex flex-col overflow-hidden"
          >
            {/* Modal Header */}
            <div className="p-4 border-b-2 border-neo-border bg-neo-surface-2 flex items-start gap-3.5">
              {showInfoCoverImage ? (
                <img
                  src={infoBook.cover}
                  alt={formatDisplayTitle(infoBook.name)}
                  loading="lazy"
                  decoding="async"
                  onError={() => markCoverFailed(infoCoverKey)}
                  className="w-14 h-20 rounded-neo object-cover shrink-0 border-2 border-neo-border shadow-[2px_2px_0_0_var(--neo-shadow)]"
                />
              ) : (
                <div className="w-14 h-20 rounded-neo shrink-0 flex items-center justify-center p-1 text-center font-mono text-[10px] font-bold bg-neo-surface-3 text-neo-ink border-2 border-neo-border shadow-[2px_2px_0_0_var(--neo-shadow)]">
                  EPUB
                </div>
              )}

              <div className="flex-1 min-w-0">
                <h2 className="text-base font-bold leading-snug truncate">
                  {formatDisplayTitle(infoBook.name)}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {pinnedIds.has(infoBook.id) && (
                    <span className="neo-chip neo-chip--accent">Pinned</span>
                  )}
                  <span className="neo-chip">
                    <svg
                      className="w-3 h-3 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <polyline points="12 7 12 12 15 14" />
                    </svg>
                    <span>
                      Total time: {formatReadingDuration(totalReadingSeconds)}
                    </span>
                  </span>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close book information"
                onClick={() => setInfoBook(null)}
                className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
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

            {/* Modal Body: Daily Reading Log */}
            <div className="neo-scroll flex-1 overflow-y-auto p-4 space-y-2.5 bg-neo-surface">
              <div className="flex items-center justify-between px-0.5">
                <span className="neo-label">Daily Reading Log</span>
                {infoStats.length > 0 && (
                  <span className="font-mono text-[11px] font-bold text-neo-muted">
                    {infoStats.length} day{infoStats.length !== 1 ? "s" : ""}
                  </span>
                )}
              </div>

              {infoStats.length === 0 ? (
                <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-5 text-center shadow-[3px_3px_0_0_var(--neo-shadow)]">
                  <p className="text-sm font-bold">
                    No reading sessions recorded yet
                  </p>
                  <p className="text-xs mt-1.5 leading-relaxed font-medium text-neo-muted">
                    Open and read this book to track the percentage reached,
                    reading time, and your reading speed (WPM) for each day.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {infoStats.map((stat) => {
                    const daySeconds = stat.readingSeconds ?? stat.seconds ?? 0;
                    return (
                      <div
                        key={stat.date}
                        className="rounded-neo border-2 border-neo-border bg-neo-surface p-3 shadow-[3px_3px_0_0_var(--neo-shadow)]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-bold">
                            {formatStatDate(stat.date)}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="neo-chip neo-chip--accent">
                              {stat.percentage}% reached
                            </span>
                            <span className="neo-chip">
                              <svg
                                className="w-3 h-3 shrink-0"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <circle cx="12" cy="12" r="9" />
                                <polyline points="12 7 12 12 15 14" />
                              </svg>
                              <span>{formatReadingDuration(daySeconds)}</span>
                            </span>
                            <span className="neo-chip">
                              {stat.wpm > 0 ? `${stat.wpm} WPM` : "— WPM"}
                            </span>
                          </div>
                        </div>

                        {/* Slim progress indicator */}
                        <div className="neo-progress mt-2.5">
                          <div
                            className="neo-progress__bar"
                            style={{ width: `${stat.percentage}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default memo(Shelf);