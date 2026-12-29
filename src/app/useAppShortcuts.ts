import { useEffect, type Dispatch, type SetStateAction } from "react";

interface UseAppShortcutsParams {
  isInReaderView: boolean;
  showKeybindsRef: { readonly current: boolean };
  isLoggedInDropbox: boolean;
  handleToggleLightDarkTheme: () => void;
  runSync: () => Promise<void>;
  setShowKeybinds: Dispatch<SetStateAction<boolean>>;
}

export function useAppShortcuts({
  isInReaderView,
  showKeybindsRef,
  isLoggedInDropbox,
  handleToggleLightDarkTheme,
  runSync,
  setShowKeybinds,
}: UseAppShortcutsParams) {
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
  }, [
    isInReaderView,
    isLoggedInDropbox,
    handleToggleLightDarkTheme,
    runSync,
    setShowKeybinds,
    showKeybindsRef,
  ]);
}
