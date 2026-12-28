import { useRef, useState, useEffect, memo } from "react";
import localforage from "localforage";
import { extractEpubCover } from "../utils/cover";
import { bufferToBase64, base64ToBuffer } from "../utils/backup";
import { disconnectDropbox } from "../utils/dropbox";
import { registerBackHandler, saveBackupFile } from "../platform";
import type { AppUpdaterController } from "../platform/useAppUpdater";
import UpdateSection from "./UpdateSection";
import {
  BOOK_META_PREFIX,
  getBookMetaKey,
  getBookSummaries,
  toBookSummary,
  touchBookAddedMeta,
  getBookSortTimestamps,
  sortBooksList,
} from "../utils/sync";
import type { Book, BookSummary, ShelfTheme } from "../App";
import ThemeHoldButton from "./ThemeHoldButton";
import DictionarySection from "./DictionarySection";
import { showAppAlert, showAppConfirm } from "../utils/appDialog";
import {
  getWebInstallLabel,
  type WebInstallTarget,
} from "../utils/webInstall";
import { useBackdropDismiss } from "../utils/backdropDismiss";

interface NavigationProps {
  setBooks: React.Dispatch<React.SetStateAction<BookSummary[]>>;
  pinnedIds: Set<string>;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  shelfTheme: ShelfTheme;
  onToggleShelfTheme: () => void;
  onOpenThemeModal: () => void;
  isLoggedInDropbox: boolean;
  setIsLoggedInDropbox: React.Dispatch<React.SetStateAction<boolean>>;
  isSyncing: boolean;
  onSyncDropbox: () => void;
  onConnectDropbox: () => void | Promise<void>;
  onOpenKeybinds: () => void;
  updater: AppUpdaterController;
  webInstallTarget: WebInstallTarget | null;
  onInstallNativeApp: () => void | Promise<void>;
}

interface KeybindsModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: ShelfTheme;
}

interface KeybindEntry {
  keys: string[];
  altKeys?: string[];
  description: string;
}

const renderKeyCombo = (keys: string[]) => (
  <div className="flex items-center gap-1.5">
    {keys.map((k, idx) => (
      <span key={`${k}-${idx}`} className="flex items-center gap-1.5">
        {idx > 0 && (
          <span className="font-mono text-xs font-bold text-neo-muted">+</span>
        )}
        <kbd className="neo-kbd">{k}</kbd>
      </span>
    ))}
  </div>
);

export function KeybindsModal({ isOpen, onClose, theme }: KeybindsModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [isOpen, onClose]);

  const backdropDismissProps = useBackdropDismiss(onClose, !isOpen);

  if (!isOpen) return null;

  const globalKeybinds: KeybindEntry[] = [
    { keys: ["/"], description: "Open keyboard shortcuts" },
  ];

  const readerKeybinds: KeybindEntry[] = [
    { keys: ["A"], description: "Scroll 30% up (Previous page in Paged)" },
    { keys: ["S"], description: "Scroll 30% down (Next page in Paged)" },
    { keys: ["←"], description: "Previous page (Paged mode)" },
    { keys: ["→"], description: "Next page (Paged mode)" },
    { keys: ["Space"], description: "Next page / chapter" },
    { keys: ["Shift", "Space"], description: "Previous page / chapter" },
    {
      keys: ["Shift", "T"],
      altKeys: ["Caps Lock", "T"],
      description: "Toggle light/dark reader theme",
    },
    { keys: ["Esc"], description: "Cancel / close menu or return to shelf" },
  ];

  const readAloudKeybinds: KeybindEntry[] = [
    { keys: ["Space"], description: "Play / pause Read Aloud" },
    { keys: ["←"], description: "Previous line" },
    { keys: ["→"], description: "Next line" },
  ];

  const shelfKeybinds: KeybindEntry[] = [
    { keys: ["S"], description: "Sync library with Dropbox" },
    {
      keys: ["Shift", "T"],
      altKeys: ["Caps Lock", "T"],
      description: "Toggle light/dark shelf theme",
    },
    { keys: ["Esc"], description: "Close open menu, search, or modal" },
  ];

  const renderSection = (title: string, items: KeybindEntry[]) => (
    <div className="space-y-2">
      <p className="neo-label px-0.5">{title}</p>
      <div className="overflow-hidden rounded-neo border-2 border-neo-border bg-neo-surface shadow-[3px_3px_0_0_var(--neo-shadow)] divide-y-2 divide-neo-border">
        {items.map((item) => (
          <div
            key={`${title}-${item.description}`}
            className="px-3.5 py-2.5 flex items-center justify-between gap-3"
          >
            <span className="text-xs sm:text-sm font-medium text-neo-ink">
              {item.description}
            </span>
            <div className="flex flex-col items-end gap-1.5 shrink-0">
              {renderKeyCombo(item.keys)}
              {item.altKeys && (
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] font-bold uppercase text-neo-muted">
                    or
                  </span>
                  {renderKeyCombo(item.altKeys)}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div
      {...backdropDismissProps}
      className={`theme-${theme} fixed inset-0 z-[60] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-md max-h-[84vh] flex flex-col overflow-hidden"
      >
        {/* Card Header */}
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold tracking-tight">
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            Keyboard Shortcuts
          </h2>
          <button
            type="button"
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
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

        {/* Card Body */}
        <div className="neo-scroll flex-1 overflow-y-auto p-4 space-y-5 bg-neo-surface">
          {renderSection("Global", globalKeybinds)}
          {renderSection("Reader", readerKeybinds)}
          {renderSection("Read Aloud (When Active)", readAloudKeybinds)}
          {renderSection("Shelf", shelfKeybinds)}
        </div>
      </div>
    </div>
  );
}

const computeBookId = async (
  file: File,
  arrayBuffer: ArrayBuffer,
): Promise<string> => {
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", arrayBuffer);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `book-${hex.slice(0, 24)}`;
  }
  const safeName = file.name.replace(/[\\/:*?"<>|]/g, "_");
  return `book-${safeName}-${file.size}`;
};

function Navigation({
  setBooks,
  pinnedIds,
  searchQuery,
  onSearchChange,
  shelfTheme,
  onToggleShelfTheme,
  onOpenThemeModal,
  isLoggedInDropbox,
  setIsLoggedInDropbox,
  isSyncing,
  onSyncDropbox,
  onConnectDropbox,
  onOpenKeybinds,
  updater,
  webInstallTarget,
  onInstallNativeApp,
}: NavigationProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [showSidebar, setShowSidebar] = useState(false);
  const [showSearchBar, setShowSearchBar] = useState(false);

  useEffect(() => {
    if (showSearchBar) {
      searchInputRef.current?.focus();
    }
  }, [showSearchBar]);

  // Back/Escape closes the library sidebar first.
  useEffect(() => {
    if (!showSidebar) return;
    return registerBackHandler(() => {
      setShowSidebar(false);
      return true;
    });
  }, [showSidebar]);

  // Lock the shelf page while the menu drawer is open so scrolling inside
  // the menu never moves the library behind it.
  useEffect(() => {
    if (!showSidebar) return;
    const html = document.documentElement;
    const body = document.body;
    const previousHtmlOverflow = html.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = previousHtmlOverflow;
      body.style.overflow = previousBodyOverflow;
    };
  }, [showSidebar]);

  // Back/Escape closes the library search bar first.
  useEffect(() => {
    if (!showSearchBar && !searchQuery) return;
    return registerBackHandler(() => {
      onSearchChange("");
      setShowSearchBar(false);
      return true;
    });
  }, [showSearchBar, searchQuery, onSearchChange]);

  const buildBackupBlob = async (): Promise<Blob> => {
    const keys = await localforage.keys();
    const parts: BlobPart[] = ["{"];
    let isFirst = true;

    for (const key of keys) {
      if (key.startsWith(BOOK_META_PREFIX)) continue;
      const value = await localforage.getItem(key);

      if (key.startsWith("book-") && value && typeof value === "object") {
        const bookValue = value as Book;
        if (bookValue.data instanceof ArrayBuffer) {
          const { data, ...rest } = bookValue;
          const restJson = JSON.stringify(rest);
          if (!isFirst) parts.push(",");
          isFirst = false;
          parts.push(
            `${JSON.stringify(key)}:${restJson.slice(0, -1)}${
              restJson.length > 2 ? ',"data":"' : '"data":"'
            }`,
            bufferToBase64(data),
            '"}',
          );
          continue;
        }
      }

      const serialized = JSON.stringify(value);
      if (serialized === undefined) continue;
      if (!isFirst) parts.push(",");
      isFirst = false;
      parts.push(`${JSON.stringify(key)}:${serialized}`);
    }

    parts.push("}");
    return new Blob(parts, { type: "application/json" });
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = event.target.files;
    if (!files) return;

    const existingSummaries = await getBookSummaries();

    const newBooks: BookSummary[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.name.toLowerCase().endsWith(".epub")) continue;
      try {
        const arrayBuffer = await file.arrayBuffer();
        const bookId = await computeBookId(file, arrayBuffer);

        let alreadyExists =
          existingSummaries.some((b) => b.id === bookId) ||
          newBooks.some((b) => b.id === bookId);

        if (!alreadyExists) {
          for (const existing of existingSummaries) {
            if (existing.name !== file.name) continue;
            if (existing.byteLength !== undefined) {
              if (existing.byteLength === arrayBuffer.byteLength) {
                alreadyExists = true;
                break;
              }
            } else {
              const legacy = await localforage.getItem<Book>(existing.id);
              if (legacy?.data?.byteLength === arrayBuffer.byteLength) {
                alreadyExists = true;
                break;
              }
            }
          }
        }

        if (alreadyExists) continue;

        const permanentCover = await extractEpubCover(arrayBuffer);

        const newBookObj: Book = {
          id: bookId,
          name: file.name,
          cover: permanentCover || "",
          data: arrayBuffer,
        };
        const summary = toBookSummary(newBookObj);
        await Promise.all([
          localforage.setItem(bookId, newBookObj),
          localforage.setItem(getBookMetaKey(bookId), summary),
        ]);
        await touchBookAddedMeta(bookId);
        newBooks.push(summary);
      } catch (error) {
        console.error(error);
      }
    }
    if (newBooks.length > 0) {
      const timestamps = await getBookSortTimestamps();
      setBooks((prev: BookSummary[]) =>
        sortBooksList([...prev, ...newBooks], timestamps, pinnedIds),
      );
      setShowSidebar(false);
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleLocalExport = async () => {
    try {
      const blob = await buildBackupBlob();
      const fileName = `reader-backup-${new Date().toISOString().slice(0, 10)}.json`;
      await saveBackupFile(blob, fileName);
    } catch (error) {
      console.error("Backup export failed:", error);
      void showAppAlert("Export failed. Please try again.", {
        title: "Export Failed",
      });
    }
  };

  const handleLocalRestore = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const json = JSON.parse(e.target?.result as string) as Record<
          string,
          unknown
        >;
        await localforage.clear();
        for (const [key, value] of Object.entries(json)) {
          if (key.startsWith(BOOK_META_PREFIX)) continue;
          if (key.startsWith("book-") && value && typeof value === "object") {
            const bookValue = value as Omit<Book, "data"> & { data: string };
            const restoredBook: Book = {
              ...bookValue,
              data: base64ToBuffer(bookValue.data),
            };
            await Promise.all([
              localforage.setItem(key, restoredBook),
              localforage.setItem(
                getBookMetaKey(key),
                toBookSummary(restoredBook),
              ),
            ]);
          } else {
            await localforage.setItem(key, value);
          }
        }
        window.location.reload();
      } catch (error) {
        console.error("Backup restore failed:", error);
        void showAppAlert("Restore failed.", { title: "Restore Failed" });
      }
    };
    reader.readAsText(file);
  };

  const handleDisconnectDropbox = async () => {
    const confirmed = await showAppConfirm(
      "Disconnect Dropbox from this device?",
      {
        title: "Disconnect Dropbox",
        confirmLabel: "Disconnect",
        danger: true,
      },
    );
    if (!confirmed) return;
    await disconnectDropbox();
    setIsLoggedInDropbox(false);
  };

  const handleToggleSearch = () => {
    if (showSearchBar) {
      onSearchChange("");
      setShowSearchBar(false);
    } else {
      setShowSearchBar(true);
    }
  };

  return (
    <>
      {/* HIDDEN FILE INPUTS (kept outside sidebar so onChange always fires) */}
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        onChange={handleFileChange}
        multiple
        accept=".epub"
      />
      <input
        type="file"
        ref={restoreInputRef}
        style={{ display: "none" }}
        onChange={handleLocalRestore}
        accept=".json"
      />

      {/* TOP NAVIGATION BAR */}
      <header className="px-3 pt-3 pb-1 sm:px-5 sm:pt-4">
        <nav className="neo-panel h-16 px-2.5 sm:px-4 flex items-center justify-between gap-2 sm:gap-3">
          {/* Left: Menu Button & Library Label */}
          <div className="flex items-center gap-2.5 shrink-0 min-w-0">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setShowSidebar(true)}
              className="neo-btn neo-btn--icon"
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
              </svg>
            </button>

            {!showSearchBar && (
              <div
                className="flex items-center gap-1 min-w-0"
                aria-label="Library"
              >
                <span className="neo-brand-mark" aria-hidden="true">
                  L
                </span>
                <span
                  aria-hidden="true"
                  className="text-base font-bold tracking-tight uppercase select-none truncate"
                >
                  IBRARY
                </span>
                <span className="sr-only">Library</span>
              </div>
            )}
          </div>

          {/* Right: Real-time Shelf Search */}
          <div className="flex items-center justify-end gap-2 flex-1 max-w-md min-w-0">
            {(showSearchBar || searchQuery) && (
              <div className="relative flex-1 min-w-0">
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      onSearchChange("");
                      setShowSearchBar(false);
                    }
                  }}
                  placeholder="Search books..."
                  className="neo-input neo-input--clear"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      onSearchChange("");
                      searchInputRef.current?.focus();
                    }}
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
            )}

            <button
              type="button"
              aria-label={showSearchBar ? "Close search" : "Search books"}
              onClick={handleToggleSearch}
              className={`neo-btn neo-btn--icon shrink-0 ${
                showSearchBar || searchQuery ? "neo-btn--active" : ""
              }`}
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          </div>
        </nav>
      </header>

      {/* FLOATING SIDEBAR DRAWER */}
      {showSidebar && (
        <div
          onClick={() => setShowSidebar(false)}
          className="fixed inset-0 z-40 neo-overlay p-3 sm:p-5 flex items-stretch justify-start"
          style={{
            paddingTop: "max(0.75rem, env(safe-area-inset-top))",
            paddingBottom: "max(0.75rem, var(--neo-safe-bottom))",
            paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
            paddingRight: "max(0.75rem, env(safe-area-inset-right))",
          }}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="neo-panel neo-panel--modal w-[88%] max-w-sm min-w-[260px] h-full flex flex-col overflow-hidden"
          >
            {/* Sidebar Header */}
            <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
              <span className="text-base font-bold uppercase tracking-tight flex items-center gap-2">
                <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
                Menu
              </span>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setShowSidebar(false)}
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

            {/* Sidebar Body */}
            <div className="neo-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 space-y-5 bg-neo-surface">
              {/* Native App Install (web only) */}
              {webInstallTarget && (
                <div className="space-y-2">
                  <p className="neo-label px-1">Native App</p>
                  <button
                    type="button"
                    onClick={() => {
                      setShowSidebar(false);
                      void onInstallNativeApp();
                    }}
                    className="neo-btn neo-btn--start w-full"
                  >
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span className="truncate">
                      {getWebInstallLabel(webInstallTarget)}
                    </span>
                  </button>
                </div>
              )}

              {/* Library Section */}
              <div className="space-y-2">
                <p className="neo-label px-1">Library</p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="neo-btn neo-btn--start w-full"
                >
                  <svg
                    className="w-4 h-4 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                    <line x1="12" y1="7" x2="12" y2="13" />
                    <line x1="9" y1="10" x2="15" y2="10" />
                  </svg>
                  <span className="truncate">Import Books</span>
                </button>
              </div>

              {/* Appearance Section */}
              <div className="space-y-2">
                <p className="neo-label px-1 flex items-center gap-2">
                  <span>Appearance</span>
                  <span className="opacity-60">[HOLD FOR MORE]</span>
                </p>
                <ThemeHoldButton
                  theme={shelfTheme}
                  onTap={onToggleShelfTheme}
                  onHoldComplete={() => {
                    setShowSidebar(false);
                    onOpenThemeModal();
                  }}
                />
              </div>

              {/* Cloud Sync Section */}
              <div className="space-y-2">
                <p className="neo-label px-1">Dropbox Sync</p>

                {!isLoggedInDropbox ? (
                  <button
                    type="button"
                    onClick={() => void onConnectDropbox()}
                    className="neo-btn neo-btn--start w-full"
                  >
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                    </svg>
                    <span className="truncate">Connect Dropbox</span>
                  </button>
                ) : (
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={() => {
                        setShowSidebar(false);
                        onSyncDropbox();
                      }}
                      className="neo-btn neo-btn--start w-full"
                    >
                      <svg
                        className={`w-4 h-4 shrink-0 ${isSyncing ? "animate-spin" : ""}`}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                        <path d="M3 3v5h5" />
                        <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                        <path d="M16 16h5v5" />
                      </svg>
                      <span className="truncate">
                        {isSyncing ? "Syncing..." : "Sync Now"}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={handleDisconnectDropbox}
                      className="neo-btn neo-btn--danger-hover neo-btn--start w-full"
                    >
                      <span className="truncate">Disconnect Dropbox</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Local Backup Section */}
              <div className="space-y-2">
                <p className="neo-label px-1">Local Backup</p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={handleLocalExport}
                    className="neo-btn neo-btn--start w-full"
                  >
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                    <span className="truncate">Export Backup</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => restoreInputRef.current?.click()}
                    className="neo-btn neo-btn--start w-full"
                  >
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span className="truncate">Restore Backup</span>
                  </button>
                </div>
              </div>

              {/* App Updates Section (native targets only) */}
              <UpdateSection updater={updater} />

              {/* Keyboard Shortcuts Section */}
              <div className="space-y-2">
                <p className="neo-label px-1">Shortcuts</p>
                <button
                  type="button"
                  onClick={() => {
                    setShowSidebar(false);
                    onOpenKeybinds();
                  }}
                  className="neo-btn neo-btn--start w-full"
                >
                  <svg
                    className="w-4 h-4 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="M6 8h.01" />
                    <path d="M10 8h.01" />
                    <path d="M14 8h.01" />
                    <path d="M18 8h.01" />
                    <path d="M8 12h.01" />
                    <path d="M12 12h.01" />
                    <path d="M16 12h.01" />
                    <path d="M7 16h10" />
                  </svg>
                  <span className="truncate">Learn Keybinds</span>
                </button>
              </div>

              {/* Offline Dictionary Section */}
              <DictionarySection />
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

export default memo(Navigation);