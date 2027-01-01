import { useCallback, useState } from "react";
import localforage from "localforage";
import {
  getToggledLightDarkTheme,
  isDarkShelfTheme,
  isLightShelfTheme,
  normalizeShelfTheme,
  type DarkShelfTheme,
  type LightShelfTheme,
  type ShelfTheme,
} from "../theme";
import {
  HIGHLIGHT_COLOR_ORDER_KEY,
  normalizeHighlightColorOrder,
  type HighlightColor,
} from "../utils/highlightColors";
import { touchSettingsMeta } from "../utils/sync";
import {
  LEGACY_LAST_DARK_THEME_KEY,
  LEGACY_SHELF_THEME_KEY,
  SELECTED_DARK_THEME_KEY,
  SELECTED_LIGHT_THEME_KEY,
  THEME_KEY,
} from "./appHelpers";

export function useAppTheme() {
  const [theme, setTheme] = useState<ShelfTheme>("dark");
  const [selectedLightTheme, setSelectedLightTheme] =
    useState<LightShelfTheme>("light");
  const [selectedDarkTheme, setSelectedDarkTheme] =
    useState<DarkShelfTheme>("dark");
  const [highlightColorOrder, setHighlightColorOrder] = useState<
    HighlightColor[]
  >(() => normalizeHighlightColorOrder(null));

  const initializeTheme = useCallback(async (isActive: () => boolean) => {
    const [
      savedTheme,
      legacyShelfTheme,
      savedLightTheme,
      savedDarkTheme,
      savedLegacyDarkTheme,
      savedHighlightColorOrder,
    ] = await Promise.all([
      localforage.getItem<ShelfTheme>(THEME_KEY),
      localforage.getItem<ShelfTheme>(LEGACY_SHELF_THEME_KEY),
      localforage.getItem<LightShelfTheme>(SELECTED_LIGHT_THEME_KEY),
      localforage.getItem<DarkShelfTheme>(SELECTED_DARK_THEME_KEY),
      localforage.getItem<DarkShelfTheme>(LEGACY_LAST_DARK_THEME_KEY),
      localforage.getItem<unknown>(HIGHLIGHT_COLOR_ORDER_KEY),
    ]);

    if (!isActive()) return;

    const validTheme =
      normalizeShelfTheme(savedTheme) ??
      normalizeShelfTheme(legacyShelfTheme);
    const resolvedLight: LightShelfTheme = isLightShelfTheme(savedLightTheme)
      ? savedLightTheme
      : validTheme && isLightShelfTheme(validTheme)
        ? validTheme
        : "light";
    const normalizedSavedDarkTheme = normalizeShelfTheme(savedDarkTheme);
    const normalizedLegacyDarkTheme = normalizeShelfTheme(
      savedLegacyDarkTheme,
    );
    const resolvedDark: DarkShelfTheme = isDarkShelfTheme(
      normalizedSavedDarkTheme,
    )
      ? normalizedSavedDarkTheme
      : isDarkShelfTheme(normalizedLegacyDarkTheme)
        ? normalizedLegacyDarkTheme
        : validTheme && isDarkShelfTheme(validTheme)
          ? validTheme
          : "dark";
    const resolvedTheme: ShelfTheme = validTheme ?? resolvedDark;
    if (legacyShelfTheme !== null) {
      void localforage.removeItem(LEGACY_SHELF_THEME_KEY);
    }
    if (!isActive()) return;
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
  }, []);

  const applySyncedTheme = useCallback((nextTheme: ShelfTheme) => {
    setTheme(nextTheme);
    if (isLightShelfTheme(nextTheme)) {
      setSelectedLightTheme(nextTheme);
      void localforage.setItem(SELECTED_LIGHT_THEME_KEY, nextTheme);
    } else {
      setSelectedDarkTheme(nextTheme);
      void localforage.setItem(SELECTED_DARK_THEME_KEY, nextTheme);
      void localforage.setItem(LEGACY_LAST_DARK_THEME_KEY, nextTheme);
    }
  }, []);

  const applySyncedHighlightColorOrder = useCallback((order: unknown) => {
    setHighlightColorOrder(normalizeHighlightColorOrder(order));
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

  return {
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
  };
}
