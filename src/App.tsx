import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import "./App.css";
import localforage from "localforage";
import { showAppConfirm } from "./utils/appDialog";
import { normalizeShelfTheme, type ShelfTheme } from "./theme";
export type { ShelfTheme } from "./theme";
import { useAppUpdater } from "./platform/useAppUpdater";
import {
  initDropboxAuth,
  startDropboxAuth,
  DropboxAuthError,
} from "./utils/dropbox";
import type { HighlightColor } from "./utils/highlightColors";
import { getBookFormat, stripBookExtension, type BookFormat } from "./utils/bookFormat";
import {
  detectWebInstallTarget,
  downloadWebNativeApp,
  type WebInstallTarget,
} from "./utils/webInstall";
import {
  syncWithDropbox,
  deleteBookLocally,
  touchBookLastOpenedMeta,
  setBookPinnedMeta,
  getBookSortTimestamps,
  getLibraryOrderMeta,
  sortBooksList,
  getAllBookDailyStats,
  getBookSummaries,
  type BookDailyStat,
} from "./utils/sync";
import {
  PAGE_SESSION_ID,
  canNavigateBackFromReader,
  getCleanLibraryUrl,
  isReaderHash,
  recoverMissingBookCovers,
} from "./app/appHelpers";
import { useAppTheme } from "./app/useAppTheme";
import type { SyncToastState } from "./components/SyncToast";
import LibraryScreen from "./components/LibraryScreen";
import AppModals from "./components/AppModals";
import { useAppGlobalEffects } from "./app/useAppEffects";
import { useAppShortcuts } from "./app/useAppShortcuts";
import { useAppHistoryEffects } from "./app/useAppHistoryEffects";

export type { BookFormat } from "./utils/bookFormat";

export type BookSummary = {
  id: string;
  name: string;
  cover: string;
  byteLength?: number;
  format?: BookFormat;
};

export type Book = BookSummary & {
  data: ArrayBuffer;
};

export interface ReaderSyncUpdate {
  id: number;
  bookId: string;
  progressCfi?: string;
  highlightsUpdated?: boolean;
  theme?: ShelfTheme;
  highlightColorOrder?: HighlightColor[];
}

const Reader = lazy(() => import("./components/Reader.tsx"));

function App() {
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const [isOpeningBook, setIsOpeningBook] = useState<boolean>(false);
  const [readerSyncUpdate, setReaderSyncUpdate] =
    useState<ReaderSyncUpdate | null>(null);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [bookStats, setBookStats] = useState<Record<string, BookDailyStat[]>>(
    {},
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const {
    theme,
    selectedLightTheme,
    selectedDarkTheme,
    highlightColorOrder,
    initializeTheme,
    applySyncedTheme,
    applySyncedHighlightColorOrder,
    handleSelectTheme,
    handleToggleLightDarkTheme,
    handleHighlightColorOrderChange,
    handleReaderThemeChange,
  } = useAppTheme();
  const [showKeybinds, setShowKeybinds] = useState<boolean>(false);
  const [showThemeModal, setShowThemeModal] = useState<boolean>(false);
  const webInstallTarget = useMemo<WebInstallTarget | null>(
    () => detectWebInstallTarget(),
    [],
  );
  const [showWebInstallModal, setShowWebInstallModal] = useState<boolean>(
    () => webInstallTarget !== null,
  );

  const [isLoggedInDropbox, setIsLoggedInDropbox] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncToast, setSyncToast] = useState<SyncToastState | null>(null);
  const updater = useAppUpdater();

  const syncInFlightRef = useRef<boolean>(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinnedIdsRef = useRef<Set<string>>(pinnedIds);
  const activeBookRef = useRef<Book | null>(activeBook);
  const openingBookIdRef = useRef<string | null>(null);
  const openRequestIdRef = useRef<number>(0);
  const booksRef = useRef<BookSummary[]>(books);
  const showKeybindsRef = useRef<boolean>(showKeybinds);
  const readerSyncIdRef = useRef<number>(0);
  const readerCloseFnRef = useRef<(() => Promise<void> | void) | null>(null);
  const historyTokenRef = useRef<number>(0);
  const activeHistoryTokenRef = useRef<number | null>(null);
  const isProgrammaticBackRef = useRef<boolean>(false);
  const programmaticBackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const isInReaderView = Boolean(activeBook) || isOpeningBook;

  useEffect(() => {
    pinnedIdsRef.current = pinnedIds;
  }, [pinnedIds]);

  useEffect(() => {
    activeBookRef.current = activeBook;
  }, [activeBook]);

  useEffect(() => {
    booksRef.current = books;
  }, [books]);

  useEffect(() => {
    showKeybindsRef.current = showKeybinds;
  }, [showKeybinds]);

  const handleOpenKeybinds = useCallback(() => {
    setShowKeybinds(true);
  }, []);

  const handleCloseKeybinds = useCallback(() => {
    setShowKeybinds(false);
  }, []);

  const handleRegisterReaderClose = useCallback(
    (fn: (() => Promise<void> | void) | null) => {
      readerCloseFnRef.current = fn;
    },
    [],
  );

  const showToast = useCallback(
    (toast: SyncToastState, autoDismissMs?: number) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setSyncToast(toast);
      if (autoDismissMs) {
        toastTimerRef.current = setTimeout(() => {
          toastTimerRef.current = null;
          setSyncToast(null);
        }, autoDismissMs);
      }
    },
    [],
  );

  const leaveReaderHistory = useCallback((pendingToken: number | null) => {
    if (canNavigateBackFromReader(pendingToken)) {
      isProgrammaticBackRef.current = true;
      if (programmaticBackTimerRef.current) {
        clearTimeout(programmaticBackTimerRef.current);
      }
      programmaticBackTimerRef.current = setTimeout(() => {
        programmaticBackTimerRef.current = null;
        isProgrammaticBackRef.current = false;
      }, 500);
      try {
        window.history.back();
      } catch {
        isProgrammaticBackRef.current = false;
        if (programmaticBackTimerRef.current) {
          clearTimeout(programmaticBackTimerRef.current);
          programmaticBackTimerRef.current = null;
        }
      }
    } else if (
      window.history.state?.lytreaderView === "reader" ||
      isReaderHash(window.location.hash)
    ) {
      try {
        window.history.replaceState(
          { lytreaderView: "library", sessionId: PAGE_SESSION_ID },
          "",
          getCleanLibraryUrl(),
        );
      } catch {
        // Ignore history restrictions if any
      }
    }
  }, []);

  const loadAndActivateBook = useCallback(
    async (book: BookSummary, requestId: number) => {
      openingBookIdRef.current = book.id;
      setIsOpeningBook(true);

      let fullBook: Book | null = null;
      try {
        fullBook = await localforage.getItem<Book>(book.id);
      } catch (error) {
        console.error("Failed to open book:", error);
      }

      if (openRequestIdRef.current !== requestId) {
        return;
      }

      openingBookIdRef.current = null;
      if (!fullBook?.data) {
        const pendingToken = activeHistoryTokenRef.current;
        activeHistoryTokenRef.current = null;
        setIsOpeningBook(false);
        leaveReaderHistory(pendingToken);
        showToast(
          {
            status: "error",
            message: `Could not open "${stripBookExtension(book.name)}".`,
          },
          5000,
        );
        return;
      }

      const normalizedBook: Book = {
        ...fullBook,
        format: getBookFormat(fullBook),
      };
      activeBookRef.current = normalizedBook;
      setIsOpeningBook(false);
      setReaderSyncUpdate(null);
      setActiveBook(normalizedBook);
    },
    [leaveReaderHistory, showToast],
  );

  const loadAndActivateBookRef = useRef(loadAndActivateBook);
  loadAndActivateBookRef.current = loadAndActivateBook;

  const loadLibraryMetadata = useCallback(async () => {
    const [{ timestamps, pinnedIds: pinned }, stats] = await Promise.all([
      getLibraryOrderMeta(),
      getAllBookDailyStats(),
    ]);
    setPinnedIds(pinned);
    setBookStats(stats);
    setBooks((prev) => sortBooksList(prev, timestamps, pinned));
    return { timestamps, pinned, stats };
  }, []);

  const runSync = useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setIsSyncing(true);
    showToast({
      status: "syncing",
      message: "Syncing library with Dropbox...",
    });

    try {
      const result = await syncWithDropbox({
        onBookDownloaded: (book) => {
          setBooks((prev) => {
            if (prev.some((existing) => existing.id === book.id)) return prev;
            return [...prev, book];
          });
        },
      });
      const [{ timestamps, pinnedIds: pinned }, stats] = await Promise.all([
        getLibraryOrderMeta(),
        getAllBookDailyStats(),
      ]);

      setPinnedIds(pinned);
      setBookStats(stats);

      const syncedTheme = normalizeShelfTheme(
        result.appliedChanges.theme,
      );
      if (syncedTheme) {
        applySyncedTheme(syncedTheme);
      }
      if (result.appliedChanges.highlightColorOrder) {
        applySyncedHighlightColorOrder(
          result.appliedChanges.highlightColorOrder,
        );
      }

      const deletedSet = new Set(result.deletedBookIds);
      setBooks((prev) => {
        const remaining = prev.filter((b) => !deletedSet.has(b.id));
        const existingIds = new Set(remaining.map((b) => b.id));
        const additions = result.downloadedBooks.filter(
          (b) => !existingIds.has(b.id),
        );
        return sortBooksList([...remaining, ...additions], timestamps, pinned);
      });

      const currentActive = activeBookRef.current;
      const currentOpenId = currentActive?.id ?? openingBookIdRef.current;
      if (currentOpenId && deletedSet.has(currentOpenId)) {
        const removedTitle =
          currentActive?.name ??
          booksRef.current.find((b) => b.id === currentOpenId)?.name ??
          "Book";
        openRequestIdRef.current += 1;
        openingBookIdRef.current = null;
        const pendingToken = activeHistoryTokenRef.current;
        activeHistoryTokenRef.current = null;
        activeBookRef.current = null;
        setIsOpeningBook(false);
        setActiveBook(null);
        setReaderSyncUpdate(null);
        leaveReaderHistory(pendingToken);
        showToast(
          {
            status: "success",
            message: `"${removedTitle}" was removed by Dropbox sync`,
          },
          5000,
        );
        return;
      }

      if (currentActive) {
        const bookUpdate = result.appliedChanges.bookUpdates[currentActive.id];
        const hasThemeUpdate = result.appliedChanges.theme !== undefined;
        const hasColorOrderUpdate =
          result.appliedChanges.highlightColorOrder !== undefined;
        const hasProgressUpdate = bookUpdate?.progressCfi !== undefined;
        const hasHighlightsUpdate = Boolean(bookUpdate?.highlightsUpdated);

        if (
          hasProgressUpdate ||
          hasHighlightsUpdate ||
          hasThemeUpdate ||
          hasColorOrderUpdate
        ) {
          setReaderSyncUpdate({
            id: ++readerSyncIdRef.current,
            bookId: currentActive.id,
            ...(hasProgressUpdate
              ? { progressCfi: bookUpdate.progressCfi }
              : {}),
            ...(hasHighlightsUpdate ? { highlightsUpdated: true } : {}),
            ...(hasThemeUpdate
              ? { theme: result.appliedChanges.theme }
              : {}),
            ...(hasColorOrderUpdate
              ? {
                  highlightColorOrder:
                    result.appliedChanges.highlightColorOrder,
                }
              : {}),
          });
        }

        if (toastTimerRef.current) {
          clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }
        setSyncToast(null);
        return;
      }

      const parts: string[] = [];
      if (result.uploadedBooksCount > 0) {
        parts.push(`↑ ${result.uploadedBooksCount} uploaded`);
      }
      if (result.downloadedBooks.length > 0) {
        parts.push(`↓ ${result.downloadedBooks.length} downloaded`);
      }
      if (result.deletedFromCloudCount > 0) {
        parts.push(`${result.deletedFromCloudCount} removed from cloud`);
      }
      if (result.deletedBookIds.length > 0) {
        parts.push(`${result.deletedBookIds.length} removed locally`);
      }
      if (result.metadataChanged) {
        parts.push("progress & highlights synced");
      }
      if (result.failedBookIds.length > 0) {
        parts.push(`${result.failedBookIds.length} failed to download`);
      }

      const hasFailures = result.failedBookIds.length > 0;
      showToast(
        {
          status: hasFailures ? "error" : "success",
          message: hasFailures
            ? `Sync incomplete — ${parts.join(", ")}`
            : parts.length > 0
              ? `Synced — ${parts.join(", ")}`
              : "Sync complete — already up to date",
        },
        hasFailures ? 6000 : 4000,
      );
    } catch (error) {
      if (error instanceof DropboxAuthError) {
        setIsLoggedInDropbox(false);
        showToast({ status: "error", message: error.message }, 6000);
      } else {
        console.error("Dropbox sync error:", error);
        showToast(
          {
            status: "error",
            message: "Sync failed. Please check your connection and try again.",
          },
          6000,
        );
      }
    } finally {
      syncInFlightRef.current = false;
      setIsSyncing(false);
    }
  }, [applySyncedHighlightColorOrder, applySyncedTheme, leaveReaderHistory, showToast]);

  useAppGlobalEffects({
    theme,
    isInReaderView,
    runSync,
    setIsLoggedInDropbox,
  });

  // Initial load: lightweight book summaries, theme, pins, reading stats, Dropbox auth + auto-sync
  useEffect(() => {
    let active = true;

    const initApp = async () => {
      try {
        const [keys] = await Promise.all([
          localforage.keys(),
          initializeTheme(() => active),
        ]);

        if (!active) return;

        const [savedSummaries, { timestamps, pinnedIds: pinned }, stats] =
          await Promise.all([
            getBookSummaries(keys),
            getLibraryOrderMeta(),
            getAllBookDailyStats(keys),
          ]);

        if (!active) return;

        setPinnedIds(pinned);
        setBookStats(stats);
        const loadedBooks = sortBooksList(savedSummaries, timestamps, pinned);
        setBooks(loadedBooks);
        void recoverMissingBookCovers(
          loadedBooks,
          () => active,
          (bookId, cover) => {
            setBooks((prev) =>
              prev.map((b) => (b.id === bookId ? { ...b, cover } : b)),
            );
          },
        );

        const connected = await initDropboxAuth();
        if (!active) return;

        setIsLoggedInDropbox(connected);
        if (connected) {
          void runSync();
        }
      } catch (error) {
        console.error("Failed to initialize library:", error);
      }
    };

    void initApp();

    return () => {
      active = false;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [initializeTheme, runSync]);

  const handleConnectDropbox = useCallback(async () => {
    const connected = await startDropboxAuth(theme);
    if (connected) {
      setIsLoggedInDropbox(true);
      void runSync();
    }
  }, [runSync, theme]);

  const handleOpenThemeModal = useCallback(() => {
    setShowThemeModal(true);
  }, []);

  const handleCloseThemeModal = useCallback(() => {
    setShowThemeModal(false);
  }, []);

  const handleInstallNativeApp = useCallback(async () => {
    if (!webInstallTarget) return;
    await downloadWebNativeApp(webInstallTarget);
  }, [webInstallTarget]);

  useAppShortcuts({
    isInReaderView,
    showKeybindsRef,
    isLoggedInDropbox,
    handleToggleLightDarkTheme,
    runSync,
    setShowKeybinds,
  });

  const handleOpenBook = useCallback(
    (book: BookSummary) => {
      isProgrammaticBackRef.current = false;
      if (programmaticBackTimerRef.current) {
        clearTimeout(programmaticBackTimerRef.current);
        programmaticBackTimerRef.current = null;
      }

      const requestId = ++openRequestIdRef.current;
      activeBookRef.current = null;
      setActiveBook(null);
      setReaderSyncUpdate(null);

      const token = ++historyTokenRef.current;
      activeHistoryTokenRef.current = token;
      const baseUrl = getCleanLibraryUrl();
      const targetHash =
        window.location.hash === "#reader" ? `#reader-${token}` : "#reader";
      try {
        if (window.history.state?.lytreaderView === "reader") {
          window.history.replaceState(
            { lytreaderView: "library", sessionId: PAGE_SESSION_ID },
            "",
          );
        }
        window.history.pushState(
          {
            lytreaderView: "reader",
            bookId: book.id,
            token,
            sessionId: PAGE_SESSION_ID,
          },
          "",
          `${baseUrl}${targetHash}`,
        );
      } catch {
        // Ignore history restrictions if any
      }

      void touchBookLastOpenedMeta(book.id);
      setBooks((prev) => {
        const reordered = [book, ...prev.filter((b) => b.id !== book.id)];
        const pinnedGroup = reordered.filter((b) =>
          pinnedIdsRef.current.has(b.id),
        );
        const unpinnedGroup = reordered.filter(
          (b) => !pinnedIdsRef.current.has(b.id),
        );
        return [...pinnedGroup, ...unpinnedGroup];
      });

      void loadAndActivateBook(book, requestId);
    },
    [loadAndActivateBook],
  );

  const handleCloseBook = useCallback(async () => {
    openRequestIdRef.current += 1;
    openingBookIdRef.current = null;
    const pendingToken = activeHistoryTokenRef.current;
    activeHistoryTokenRef.current = null;
    activeBookRef.current = null;
    setIsOpeningBook(false);
    setActiveBook(null);
    setReaderSyncUpdate(null);
    setShowKeybinds(false);

    leaveReaderHistory(pendingToken);

    await loadLibraryMetadata();
    if (isLoggedInDropbox) {
      void runSync();
    }
  }, [isLoggedInDropbox, leaveReaderHistory, loadLibraryMetadata, runSync]);

  const handleCloseBookRef = useRef(handleCloseBook);
  handleCloseBookRef.current = handleCloseBook;

  useAppHistoryEffects({
    activeBookRef,
    openingBookIdRef,
    activeHistoryTokenRef,
    isProgrammaticBackRef,
    programmaticBackTimerRef,
    readerCloseFnRef,
    openRequestIdRef,
    booksRef,
    loadAndActivateBookRef,
    handleCloseBookRef,
    setShowKeybinds,
  });


  const handleDeleteBook = useCallback(async (book: BookSummary) => {
    const confirmed = await showAppConfirm(
      `Delete "${book.name}" from your library?`,
      {
        title: "Delete Book",
        confirmLabel: "Delete",
        danger: true,
      },
    );
    if (!confirmed) return;
    await deleteBookLocally(book.id);
    setBooks((prev) => prev.filter((b) => b.id !== book.id));
    setPinnedIds((prev) => {
      const next = new Set(prev);
      next.delete(book.id);
      pinnedIdsRef.current = next;
      return next;
    });
    setBookStats((prev) => {
      const next = { ...prev };
      delete next[book.id];
      return next;
    });
  }, []);

  const handleTogglePin = useCallback(
    async (book: BookSummary) => {
      const nextPinned = !pinnedIdsRef.current.has(book.id);
      const nextSet = new Set(pinnedIdsRef.current);
      if (nextPinned) {
        nextSet.add(book.id);
      } else {
        nextSet.delete(book.id);
      }
      pinnedIdsRef.current = nextSet;
      setPinnedIds(nextSet);
      await setBookPinnedMeta(book.id, nextPinned);
      const timestamps = await getBookSortTimestamps();
      setBooks((prev) => sortBooksList(prev, timestamps, nextSet));
      const title = stripBookExtension(book.name);
      showToast(
        {
          status: "success",
          message: nextPinned ? `Pinned "${title}"` : `Unpinned "${title}"`,
        },
        2500,
      );
    },
    [showToast],
  );

  const filteredBooks = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) return books;
    return books.filter((b) => {
      const cleanName = stripBookExtension(b.name).toLowerCase();
      return (
        cleanName.includes(normalizedQuery) ||
        b.name.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [books, searchQuery]);

  const openingFallback = (
    <div
      className={`theme-${theme} neo-reader-paper flex items-center justify-center absolute w-full h-full top-0`}
      role="status"
      aria-live="polite"
    >
      <span className="text-sm font-bold">Opening book…</span>
    </div>
  );

  return (
    <>
      {!isInReaderView ? (
        <LibraryScreen
          theme={theme}
          setBooks={setBooks}
          totalBooksCount={books.length}
          filteredBooks={filteredBooks}
          pinnedIds={pinnedIds}
          bookStats={bookStats}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onToggleShelfTheme={handleToggleLightDarkTheme}
          onOpenThemeModal={handleOpenThemeModal}
          isLoggedInDropbox={isLoggedInDropbox}
          setIsLoggedInDropbox={setIsLoggedInDropbox}
          isSyncing={isSyncing}
          onSyncDropbox={runSync}
          onConnectDropbox={handleConnectDropbox}
          onOpenKeybinds={handleOpenKeybinds}
          updater={updater}
          webInstallTarget={webInstallTarget}
          onInstallNativeApp={handleInstallNativeApp}
          onOpenBook={handleOpenBook}
          onDeleteBook={handleDeleteBook}
          onTogglePin={handleTogglePin}
          syncToast={syncToast}
          onDismissSyncToast={() => setSyncToast(null)}
        />
      ) : activeBook ? (
        <Suspense fallback={openingFallback}>
          <Reader
            onClose={handleCloseBook}
            onRegisterClose={handleRegisterReaderClose}
            bookData={activeBook}
            syncUpdate={readerSyncUpdate}
            showKeybinds={showKeybinds}
            onOpenKeybinds={handleOpenKeybinds}
            onCloseKeybinds={handleCloseKeybinds}
            initialTheme={theme}
            selectedLightTheme={selectedLightTheme}
            selectedDarkTheme={selectedDarkTheme}
            highlightColorOrder={highlightColorOrder}
            onThemeChange={handleReaderThemeChange}
            onHighlightColorOrderChange={handleHighlightColorOrderChange}
          />
        </Suspense>
      ) : (
        openingFallback
      )}

      <AppModals
        theme={theme}
        updater={updater}
        showKeybinds={showKeybinds}
        onCloseKeybinds={handleCloseKeybinds}
        showThemeModal={showThemeModal}
        onCloseThemeModal={handleCloseThemeModal}
        selectedLightTheme={selectedLightTheme}
        selectedDarkTheme={selectedDarkTheme}
        onSelectTheme={handleSelectTheme}
        showWebInstallModal={showWebInstallModal}
        webInstallTarget={webInstallTarget}
        onInstallNativeApp={handleInstallNativeApp}
        onCloseWebInstall={() => setShowWebInstallModal(false)}
      />
    </>
  );
}

export default App;