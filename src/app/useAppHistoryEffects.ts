import { useEffect } from "react";
import {
  exitNativeApp,
  isNative,
  setRootBackHandler,
} from "../platform";
import {
  PAGE_SESSION_ID,
  getCleanLibraryUrl,
  isReaderHash,
} from "./appHelpers";
import type { Book, BookSummary } from "../App";

interface AppHistoryEffectsParams {
  activeBookRef: { current: Book | null };
  openingBookIdRef: { current: string | null };
  activeHistoryTokenRef: { current: number | null };
  isProgrammaticBackRef: { current: boolean };
  programmaticBackTimerRef: {
    current: ReturnType<typeof setTimeout> | null;
  };
  readerCloseFnRef: { current: (() => Promise<void> | void) | null };
  openRequestIdRef: { current: number };
  booksRef: { current: BookSummary[] };
  loadAndActivateBookRef: {
    current: (book: BookSummary, requestId: number) => Promise<void>;
  };
  handleCloseBookRef: { current: () => Promise<void> };
  setShowKeybinds: (show: boolean) => void;
}

export function useAppHistoryEffects({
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
}: AppHistoryEffectsParams) {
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

}
