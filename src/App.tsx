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
import Navigation, { KeybindsModal } from "./components/Navigation.tsx";
import Shelf from "./components/Shelf.tsx";
import localforage from "localforage";
import UpdatePromptModal from "./components/UpdatePromptModal";
import ThemeModal from "./components/ThemeModal";
import WebInstallModal from "./components/WebInstallModal";
import AppDialogHost from "./components/AppDialogHost";
import ThemeParticles from "./components/ThemeParticles";
import { showAppConfirm } from "./utils/appDialog";
import {
  LIBRARY_THEME_BACKGROUNDS,
  READER_THEME_COLORS,
  getToggledLightDarkTheme,
  isDarkShelfTheme,
  isLightShelfTheme,
  isShelfTheme,
  type DarkShelfTheme,
  type LightShelfTheme,
  type ShelfTheme,
} from "./theme";
export type { ShelfTheme } from "./theme";
import { InAppBrowserBar } from "./components/InAppBrowserBar";
import {
  applySystemBarsTheme,
  exitNativeApp,
  initNativePlatform,
  isDesktop,
  isNative,
  onOpenUrl,
  setRootBackHandler,
} from "./platform";
import { getElectronBridge } from "./platform/electronBridge";
import { useAppUpdater } from "./platform/useAppUpdater";
import {
  initDropboxAuth,
  startDropboxAuth,
  handleDropboxAuthCallbackUrl,
  DropboxAuthError,
} from "./utils/dropbox";
import { extractEpubCover, isValidImageDataUrl } from "./utils/cover";
import {
  HIGHLIGHT_COLOR_ORDER_KEY,
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "./utils/highlightColors";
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
  getBookMetaKey,
  toBookSummary,
  touchSettingsMeta,
  type BookDailyStat,
} from "./utils/sync";

export type BookSummary = {
  id: string;
  name: string;
  cover: string;
  byteLength?: number;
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

interface SyncToastState {
  status: "syncing" | "success" | "error";
  message: string;
}

const THEME_KEY = "reader-theme";
const SELECTED_LIGHT_THEME_KEY = "reader-selected-light-theme";
const SELECTED_DARK_THEME_KEY = "reader-selected-dark-theme";
const LEGACY_LAST_DARK_THEME_KEY = "reader-last-dark-theme";
const LEGACY_SHELF_THEME_KEY = "shelf-theme";
const COVER_CHECKED_KEY = "lytreader-cover-checked-v2";
const PAGE_SESSION_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const Reader = lazy(() => import("./components/Reader.tsx"));

const getCleanLibraryUrl = (): string =>
  `${window.location.pathname}${window.location.search}`;

const isReaderHash = (hash: string): boolean =>
  hash === "#reader" || hash.startsWith("#reader-");

const canNavigateBackFromReader = (pendingToken: number | null): boolean => {
  if (pendingToken === null) return false;
  const hState = window.history.state;
  if (
    hState?.lytreaderView !== "reader" ||
    hState?.token !== pendingToken ||
    hState?.sessionId !== PAGE_SESSION_ID
  ) {
    return false;
  }

  const nav = (window as any).navigation;
  if (nav && typeof nav.entries === "function") {
    const curEntry = nav.currentEntry;
    const entries = nav.entries();
    if (!curEntry || !Array.isArray(entries)) {
      return false;
    }
    if (!nav.canGoBack || curEntry.index <= 0) {
      return false;
    }
    const prevEntry = entries[curEntry.index - 1];
    if (!prevEntry || !prevEntry.sameDocument) {
      return false;
    }
  }

  return true;
};

const recoverMissingBookCovers = async (
  initialBooks: BookSummary[],
  isActive: () => boolean,
  onCoverRecovered: (bookId: string, cover: string) => void,
): Promise<void> => {
  const checked =
    (await localforage.getItem<Record<string, boolean>>(COVER_CHECKED_KEY)) ??
    {};
  const candidates = initialBooks.filter(
    (b) => !isValidImageDataUrl(b.cover) || !checked[b.id],
  );
  if (candidates.length === 0) return;

  let checkedChanged = false;
  void localforage.removeItem("lytreader-cover-checked-v1");

  try {
    for (const book of candidates) {
      if (!isActive()) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isActive()) return;

      try {
        const latest = await localforage.getItem<Book>(book.id);
        if (!isActive()) return;
        if (!latest?.data) continue;

        const recovered = await extractEpubCover(latest.data);
        if (!isActive()) return;

        if (isValidImageDataUrl(recovered)) {
          const updatedBook: Book =
            latest.cover === recovered
              ? latest
              : { ...latest, cover: recovered };
          if (latest.cover !== recovered) {
            await localforage.setItem(book.id, updatedBook);
          }
          if (book.cover !== recovered || latest.cover !== recovered) {
            await localforage.setItem(
              getBookMetaKey(book.id),
              toBookSummary(updatedBook),
            );
            if (!isActive()) return;
            onCoverRecovered(book.id, recovered);
          }
        }

        if (!checked[book.id]) {
          checked[book.id] = true;
          checkedChanged = true;
        }
      } catch {
        // Leave unchecked so transient failures can retry on next launch
      }
    }
  } finally {
    if (checkedChanged) {
      await localforage.setItem(COVER_CHECKED_KEY, checked);
    }
  }
};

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
  const [theme, setTheme] = useState<ShelfTheme>("dark");
  const [selectedLightTheme, setSelectedLightTheme] =
    useState<LightShelfTheme>("light");
  const [selectedDarkTheme, setSelectedDarkTheme] =
    useState<DarkShelfTheme>("dark");
  const [showKeybinds, setShowKeybinds] = useState<boolean>(false);
  const [showThemeModal, setShowThemeModal] = useState<boolean>(false);
  const [highlightColorOrder, setHighlightColorOrder] = useState<
    HighlightColor[]
  >(() => normalizeHighlightColorOrder(null));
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

  // Suppress sticky :hover styles after touch input on touch-capable devices
  useEffect(() => {
    const root = document.documentElement;
    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        root.classList.add("using-touch");
      } else if (e.pointerType === "mouse") {
        root.classList.remove("using-touch");
      }
    };
    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        root.classList.remove("using-touch");
      }
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointermove", handlePointerMove, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
    };
  }, []);

  useEffect(() => {
    activeBookRef.current = activeBook;
  }, [activeBook]);

  useEffect(() => {
    booksRef.current = books;
  }, [books]);

  useEffect(() => {
    showKeybindsRef.current = showKeybinds;
  }, [showKeybinds]);

  // Clear any stale reader history state or hash left over from a previous page load/reload
  useEffect(() => {
    if (
      !activeBookRef.current &&
      !openingBookIdRef.current &&
      ((window.history.state?.lytreaderView === "reader" &&
        window.history.state?.sessionId !== PAGE_SESSION_ID) ||
        isReaderHash(window.location.hash))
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
            message: `Could not open "${book.name.replace(/\.epub$/i, "")}".`,
          },
          5000,
        );
        return;
      }

      activeBookRef.current = fullBook;
      setIsOpeningBook(false);
      setReaderSyncUpdate(null);
      setActiveBook(fullBook);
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
      const result = await syncWithDropbox();
      const [{ timestamps, pinnedIds: pinned }, stats] = await Promise.all([
        getLibraryOrderMeta(),
        getAllBookDailyStats(),
      ]);

      setPinnedIds(pinned);
      setBookStats(stats);

      if (isShelfTheme(result.appliedChanges.theme)) {
        const nextTheme = result.appliedChanges.theme;
        setTheme(nextTheme);
        if (isLightShelfTheme(nextTheme)) {
          setSelectedLightTheme(nextTheme);
          void localforage.setItem(SELECTED_LIGHT_THEME_KEY, nextTheme);
        } else {
          setSelectedDarkTheme(nextTheme);
          void localforage.setItem(SELECTED_DARK_THEME_KEY, nextTheme);
          void localforage.setItem(LEGACY_LAST_DARK_THEME_KEY, nextTheme);
        }
      }
      if (result.appliedChanges.highlightColorOrder) {
        setHighlightColorOrder(
          normalizeHighlightColorOrder(
            result.appliedChanges.highlightColorOrder,
          ),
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

      showToast(
        {
          status: "success",
          message:
            parts.length > 0
              ? `Synced — ${parts.join(", ")}`
              : "Sync complete — already up to date",
        },
        4000,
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
  }, [leaveReaderHistory, showToast]);

  // Initial load: lightweight book summaries, theme, pins, reading stats, Dropbox auth + auto-sync
  useEffect(() => {
    let active = true;

    const initApp = async () => {
      try {
        const [
          keys,
          savedTheme,
          legacyShelfTheme,
          savedLightTheme,
          savedDarkTheme,
          savedLegacyDarkTheme,
          savedHighlightColorOrder,
        ] = await Promise.all([
          localforage.keys(),
          localforage.getItem<ShelfTheme>(THEME_KEY),
          localforage.getItem<ShelfTheme>(LEGACY_SHELF_THEME_KEY),
          localforage.getItem<LightShelfTheme>(SELECTED_LIGHT_THEME_KEY),
          localforage.getItem<DarkShelfTheme>(SELECTED_DARK_THEME_KEY),
          localforage.getItem<DarkShelfTheme>(LEGACY_LAST_DARK_THEME_KEY),
          localforage.getItem<unknown>(HIGHLIGHT_COLOR_ORDER_KEY),
        ]);

        if (!active) return;

        const validTheme = isShelfTheme(savedTheme)
          ? savedTheme
          : isShelfTheme(legacyShelfTheme)
            ? legacyShelfTheme
            : null;
        const resolvedLight: LightShelfTheme = isLightShelfTheme(savedLightTheme)
          ? savedLightTheme
          : validTheme && isLightShelfTheme(validTheme)
            ? validTheme
            : "light";
        const resolvedDark: DarkShelfTheme = isDarkShelfTheme(savedDarkTheme)
          ? savedDarkTheme
          : isDarkShelfTheme(savedLegacyDarkTheme)
            ? savedLegacyDarkTheme
            : validTheme && isDarkShelfTheme(validTheme)
              ? validTheme
              : "dark";
        const resolvedTheme: ShelfTheme = validTheme ?? resolvedDark;
        if (legacyShelfTheme !== null) {
          void localforage.removeItem(LEGACY_SHELF_THEME_KEY);
        }
        if (!active) return;
        const resolvedHighlightColorOrder =
          normalizeHighlightColorOrder(savedHighlightColorOrder);
        setTheme(resolvedTheme);
        setSelectedLightTheme(resolvedLight);
        setSelectedDarkTheme(resolvedDark);
        setHighlightColorOrder(resolvedHighlightColorOrder);
        void localforage.setItem(THEME_KEY, resolvedTheme);
        void localforage.setItem(SELECTED_LIGHT_THEME_KEY, resolvedLight);
        void localforage.setItem(SELECTED_DARK_THEME_KEY, resolvedDark);
        void localforage.setItem(LEGACY_LAST_DARK_THEME_KEY, resolvedDark);
        void localforage.setItem(
          HIGHLIGHT_COLOR_ORDER_KEY,
          resolvedHighlightColorOrder,
        );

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
  }, [runSync]);

  useEffect(() => {
    initNativePlatform();
  }, []);

  useEffect(() => {
    if (!isNative) return;
    const bg = isInReaderView
      ? READER_THEME_COLORS[theme].bg
      : LIBRARY_THEME_BACKGROUNDS[theme];
    void applySystemBarsTheme({
      isLight: isLightShelfTheme(theme),
      backgroundColor: bg,
    });
  }, [theme, isInReaderView]);

  // Keep Electron native surfaces (in-app browser) synced with the app theme.
  useEffect(() => {
    if (!isDesktop) return;
    void getElectronBridge()?.setTheme(theme).catch(() => {});
  }, [theme]);

  // Handle incoming native deep links (Android Dropbox OAuth redirect).
  useEffect(() => {
    return onOpenUrl((url) => {
      void (async () => {
        const result = await handleDropboxAuthCallbackUrl(url);
        if (result === null) return;
        setIsLoggedInDropbox(result);
        if (result) {
          void runSync();
        }
      })();
    });
  }, [runSync]);

  const handleConnectDropbox = useCallback(async () => {
    const connected = await startDropboxAuth(theme);
    if (connected) {
      setIsLoggedInDropbox(true);
      void runSync();
    }
  }, [runSync, theme]);

  // Keep root page background synced with the shared app theme
  useEffect(() => {
    if (isInReaderView) return;
    const bg = LIBRARY_THEME_BACKGROUNDS[theme];
    document.documentElement.style.backgroundColor = bg;
    document.body.style.backgroundColor = bg;
  }, [theme, isInReaderView]);

  const handleOpenThemeModal = useCallback(() => {
    setShowThemeModal(true);
  }, []);

  const handleCloseThemeModal = useCallback(() => {
    setShowThemeModal(false);
  }, []);

  const handleSelectTheme = useCallback((nextTheme: ShelfTheme) => {
    setTheme(nextTheme);
    void localforage.setItem(THEME_KEY, nextTheme);
    if (isLightShelfTheme(nextTheme)) {
      setSelectedLightTheme(nextTheme);
      void localforage.setItem(SELECTED_LIGHT_THEME_KEY, nextTheme);
    } else {
      setSelectedDarkTheme(nextTheme);
      void localforage.setItem(SELECTED_DARK_THEME_KEY, nextTheme);
      void localforage.setItem(LEGACY_LAST_DARK_THEME_KEY, nextTheme);
    }
    void touchSettingsMeta("theme");
  }, []);

  const handleToggleLightDarkTheme = useCallback(() => {
    const next: ShelfTheme = getToggledLightDarkTheme(
      theme,
      selectedLightTheme,
      selectedDarkTheme,
    );
    setTheme(next);
    void localforage.setItem(THEME_KEY, next);
    void touchSettingsMeta("theme");
  }, [theme, selectedLightTheme, selectedDarkTheme]);

  const handleHighlightColorOrderChange = useCallback(
    (nextOrder: HighlightColor[]) => {
      const normalized = normalizeHighlightColorOrder(nextOrder);
      setHighlightColorOrder(normalized);
      void localforage.setItem(HIGHLIGHT_COLOR_ORDER_KEY, normalized);
      void touchSettingsMeta("highlightColorOrder");
    },
    [],
  );

  const handleInstallNativeApp = useCallback(async () => {
    if (!webInstallTarget) return;
    await downloadWebNativeApp(webInstallTarget);
  }, [webInstallTarget]);

  const handleReaderThemeChange = useCallback(
    (nextTheme: ShelfTheme) => {
      setTheme(nextTheme);
      void localforage.setItem(THEME_KEY, nextTheme);
      if (isLightShelfTheme(nextTheme)) {
        if (selectedLightTheme !== nextTheme) {
          setSelectedLightTheme(nextTheme);
          void localforage.setItem(SELECTED_LIGHT_THEME_KEY, nextTheme);
        }
      } else if (selectedDarkTheme !== nextTheme) {
        setSelectedDarkTheme(nextTheme);
        void localforage.setItem(SELECTED_DARK_THEME_KEY, nextTheme);
        void localforage.setItem(LEGACY_LAST_DARK_THEME_KEY, nextTheme);
      }
    },
    [selectedLightTheme, selectedDarkTheme],
  );

  // Global `/` shortcut to open Keybinds modal + Shelf-only keyboard shortcuts
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          (target.isContentEditable &&
            !target.closest?.("[data-reader-content]")))
      ) {
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        setShowKeybinds(true);
        return;
      }

      if (isInReaderView || showKeybindsRef.current) return;

      const isToggleThemeKey =
        e.key === "T" ||
        (e.key.toLowerCase() === "t" &&
          (e.shiftKey || e.getModifierState?.("CapsLock")));
      if (isToggleThemeKey) {
        e.preventDefault();
        handleToggleLightDarkTheme();
        return;
      }

      if (!e.shiftKey && e.key.toLowerCase() === "s") {
        if (isLoggedInDropbox) {
          e.preventDefault();
          void runSync();
        }
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [isInReaderView, isLoggedInDropbox, handleToggleLightDarkTheme, runSync]);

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

  // Android root Back behavior: leave reader → library, or exit from library.
  // Modal/menu/sidebar handlers on the back stack run before this.
  useEffect(() => {
    if (!isNative) return;
    setRootBackHandler(() => {
      if (activeBookRef.current || openingBookIdRef.current) {
        if (activeBookRef.current && readerCloseFnRef.current) {
          void readerCloseFnRef.current();
        } else {
          void handleCloseBookRef.current();
        }
        return;
      }
      void exitNativeApp();
    });
    return () => setRootBackHandler(null);
  }, []);

  // Handle browser / mobile Back button while reading so it returns to the library
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const wasProgrammaticBack = isProgrammaticBackRef.current;
      if (wasProgrammaticBack) {
        isProgrammaticBackRef.current = false;
        if (programmaticBackTimerRef.current) {
          clearTimeout(programmaticBackTimerRef.current);
          programmaticBackTimerRef.current = null;
        }
      }

      if (
        (activeBookRef.current || openingBookIdRef.current) &&
        activeHistoryTokenRef.current !== null
      ) {
        if (
          e.state?.lytreaderView === "reader" &&
          e.state?.sessionId === PAGE_SESSION_ID &&
          e.state?.token === activeHistoryTokenRef.current
        ) {
          return;
        }
        activeHistoryTokenRef.current = null;
        setShowKeybinds(false);
        if (
          e.state?.lytreaderView === "reader" &&
          e.state?.sessionId !== PAGE_SESSION_ID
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
        if (activeBookRef.current && readerCloseFnRef.current) {
          void readerCloseFnRef.current();
        } else {
          void handleCloseBookRef.current();
        }
        return;
      }

      if (e.state?.lytreaderView === "reader") {
        if (
          e.state?.sessionId !== PAGE_SESSION_ID ||
          wasProgrammaticBack
        ) {
          if (e.state?.sessionId !== PAGE_SESSION_ID) {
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
          return;
        }

        if (
          !activeBookRef.current &&
          !openingBookIdRef.current &&
          typeof e.state?.bookId === "string"
        ) {
          const target = booksRef.current.find((b) => b.id === e.state.bookId);
          if (target) {
            activeHistoryTokenRef.current =
              typeof e.state.token === "number" ? e.state.token : null;
            const requestId = ++openRequestIdRef.current;
            void loadAndActivateBookRef.current(target, requestId);
          } else {
            const nav = (window as any).navigation;
            if (!nav || nav.canGoBack) {
              try {
                window.history.back();
              } catch {
                // Ignore history error
              }
            } else {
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
          }
        }
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      if (programmaticBackTimerRef.current) {
        clearTimeout(programmaticBackTimerRef.current);
        programmaticBackTimerRef.current = null;
      }
    };
  }, []);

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
      const title = book.name.replace(/\.epub$/i, "");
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
      const cleanName = b.name.replace(/\.epub$/i, "").toLowerCase();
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
        <div
          className={`theme-${theme} neo-app min-h-screen flex flex-col transition-colors duration-200`}
          style={{
            paddingTop: "env(safe-area-inset-top)",
            paddingBottom: "var(--neo-safe-bottom)",
            paddingLeft: "env(safe-area-inset-left)",
            paddingRight: "env(safe-area-inset-right)",
          }}
        >
          <ThemeParticles theme={theme} />
          <Navigation
            setBooks={setBooks}
            pinnedIds={pinnedIds}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            shelfTheme={theme}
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
          />

          <Shelf
            books={filteredBooks}
            totalBooksCount={books.length}
            pinnedIds={pinnedIds}
            bookStats={bookStats}
            searchQuery={searchQuery}
            shelfTheme={theme}
            onOpenBook={handleOpenBook}
            onDeleteBook={handleDeleteBook}
            onTogglePin={handleTogglePin}
          />

          {/* Sync Status Notification Toast */}
          {syncToast && (
            <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-md pointer-events-none">
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-auto neo-floating flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-bold transition-all"
              >
                {syncToast.status === "syncing" && (
                  <span className="w-4 h-4 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
                )}
                {syncToast.status === "success" && (
                  <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-success-soft text-neo-success-soft-ink flex items-center justify-center shrink-0">
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </span>
                )}
                {syncToast.status === "error" && (
                  <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-danger-soft text-neo-danger-soft-ink flex items-center justify-center shrink-0">
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  </span>
                )}

                <span className="flex-1 leading-snug">{syncToast.message}</span>

                {syncToast.status !== "syncing" && (
                  <button
                    type="button"
                    aria-label="Dismiss notification"
                    onClick={() => setSyncToast(null)}
                    className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
                  >
                    <svg
                      className="w-3.5 h-3.5"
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
                )}
              </div>
            </div>
          )}
        </div>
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

      <KeybindsModal
        isOpen={showKeybinds}
        onClose={handleCloseKeybinds}
        theme={theme}
      />

      <ThemeModal
        isOpen={showThemeModal}
        onClose={handleCloseThemeModal}
        theme={theme}
        selectedLightTheme={selectedLightTheme}
        selectedDarkTheme={selectedDarkTheme}
        onSelectTheme={handleSelectTheme}
      />

      <UpdatePromptModal theme={theme} updater={updater} />
      {showWebInstallModal && webInstallTarget && (
        <WebInstallModal
          theme={theme}
          target={webInstallTarget}
          onInstall={handleInstallNativeApp}
          onClose={() => setShowWebInstallModal(false)}
        />
      )}
      <AppDialogHost theme={theme} />
      <InAppBrowserBar theme={theme} />
    </>
  );
}

export default App;