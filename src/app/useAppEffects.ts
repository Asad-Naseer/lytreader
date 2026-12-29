import { useEffect, type Dispatch, type SetStateAction } from "react";
import {
  LIBRARY_THEME_BACKGROUNDS,
  READER_THEME_COLORS,
  isLightShelfTheme,
  type ShelfTheme,
} from "../theme";
import {
  applySystemBarsTheme,
  initNativePlatform,
  isDesktop,
  isNative,
  onOpenUrl,
} from "../platform";
import { getElectronBridge } from "../platform/electronBridge";
import { handleDropboxAuthCallbackUrl } from "../utils/dropbox";

interface UseAppGlobalEffectsParams {
  theme: ShelfTheme;
  isInReaderView: boolean;
  runSync: () => Promise<void>;
  setIsLoggedInDropbox: Dispatch<SetStateAction<boolean>>;
}

export function useAppGlobalEffects({
  theme,
  isInReaderView,
  runSync,
  setIsLoggedInDropbox,
}: UseAppGlobalEffectsParams) {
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
  }, [runSync, setIsLoggedInDropbox]);

  // Keep root page background synced with the shared app theme
  useEffect(() => {
    if (isInReaderView) return;
    const bg = LIBRARY_THEME_BACKGROUNDS[theme];
    document.documentElement.style.backgroundColor = bg;
    document.body.style.backgroundColor = bg;
  }, [theme, isInReaderView]);
}
