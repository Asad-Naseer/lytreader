import type { Dispatch, SetStateAction } from "react";
import type { BookSummary } from "../App";
import type { BookDailyStat } from "../utils/sync";
import type { AppUpdaterController } from "../platform/useAppUpdater";
import type { ShelfTheme } from "../theme";
import type { WebInstallTarget } from "../utils/webInstall";
import ThemeParticles from "./ThemeParticles";
import ThemeBloodSpace from "./ThemeBloodSpace";
import ThemeBloodMass from "./ThemeBloodMass";
import Navigation from "./Navigation";
import Shelf from "./Shelf";
import SyncToast, { type SyncToastState } from "./SyncToast";

interface LibraryScreenProps {
  theme: ShelfTheme;
  setBooks: Dispatch<SetStateAction<BookSummary[]>>;
  totalBooksCount: number;
  filteredBooks: BookSummary[];
  pinnedIds: Set<string>;
  bookStats: Record<string, BookDailyStat[]>;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onToggleShelfTheme: () => void;
  onOpenThemeModal: () => void;
  isLoggedInDropbox: boolean;
  setIsLoggedInDropbox: Dispatch<SetStateAction<boolean>>;
  isSyncing: boolean;
  onSyncDropbox: () => Promise<void>;
  onConnectDropbox: () => Promise<void>;
  onOpenKeybinds: () => void;
  updater: AppUpdaterController;
  webInstallTarget: WebInstallTarget | null;
  onInstallNativeApp: () => Promise<void>;
  onOpenBook: (book: BookSummary) => void;
  onDeleteBook: (book: BookSummary) => Promise<void>;
  onTogglePin: (book: BookSummary) => Promise<void>;
  syncToast: SyncToastState | null;
  onDismissSyncToast: () => void;
}

export default function LibraryScreen({
  theme,
  setBooks,
  totalBooksCount,
  filteredBooks,
  pinnedIds,
  bookStats,
  searchQuery,
  onSearchChange,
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
  onOpenBook,
  onDeleteBook,
  onTogglePin,
  syncToast,
  onDismissSyncToast,
}: LibraryScreenProps) {
  return (
    <div
      className={`theme-${theme} neo-app relative isolate min-h-screen flex flex-col transition-colors duration-200`}
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "var(--neo-safe-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
    >
      <ThemeBloodSpace theme={theme} />
      <ThemeParticles theme={theme} />
      <ThemeBloodMass theme={theme} />
      <Navigation
        setBooks={setBooks}
        pinnedIds={pinnedIds}
        searchQuery={searchQuery}
        onSearchChange={onSearchChange}
        shelfTheme={theme}
        onToggleShelfTheme={onToggleShelfTheme}
        onOpenThemeModal={onOpenThemeModal}
        isLoggedInDropbox={isLoggedInDropbox}
        setIsLoggedInDropbox={setIsLoggedInDropbox}
        isSyncing={isSyncing}
        onSyncDropbox={onSyncDropbox}
        onConnectDropbox={onConnectDropbox}
        onOpenKeybinds={onOpenKeybinds}
        updater={updater}
        webInstallTarget={webInstallTarget}
        onInstallNativeApp={onInstallNativeApp}
      />

      <Shelf
        books={filteredBooks}
        totalBooksCount={totalBooksCount}
        pinnedIds={pinnedIds}
        bookStats={bookStats}
        searchQuery={searchQuery}
        shelfTheme={theme}
        onOpenBook={onOpenBook}
        onDeleteBook={onDeleteBook}
        onTogglePin={onTogglePin}
      />

      {syncToast && (
        <SyncToast toast={syncToast} onDismiss={onDismissSyncToast} />
      )}
    </div>
  );
}
