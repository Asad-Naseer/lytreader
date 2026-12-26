export type ShelfTheme = "dark" | "soft-dark" | "light";

export const THEME_ORDER: readonly ShelfTheme[] = [
  "dark",
  "soft-dark",
  "light",
];

export const isShelfTheme = (value: unknown): value is ShelfTheme =>
  value === "dark" || value === "soft-dark" || value === "light";

export const getNextShelfTheme = (theme: ShelfTheme): ShelfTheme => {
  const index = THEME_ORDER.indexOf(theme);
  return THEME_ORDER[(index + 1) % THEME_ORDER.length];
};

export const getShelfThemeLabel = (theme: ShelfTheme): string => {
  if (theme === "light") return "Light Mode";
  if (theme === "soft-dark") return "Soft Dark";
  return "Dark Mode";
};

export type DarkShelfTheme = "dark" | "soft-dark";

export const isDarkShelfTheme = (
  theme: ShelfTheme,
): theme is DarkShelfTheme => theme !== "light";

export const normalizeDarkShelfTheme = (value: unknown): DarkShelfTheme =>
  value === "soft-dark" ? "soft-dark" : "dark";

export const getToggledLightDarkTheme = (
  theme: ShelfTheme,
  lastDarkTheme: DarkShelfTheme,
): ShelfTheme => (theme === "light" ? lastDarkTheme : "light");

export interface ReaderThemeColors {
  isLight: boolean;
  bg: string;
  bgRgb: { r: number; g: number; b: number };
  fg: string;
  minContrast: number;
}

export const READER_THEME_COLORS: Record<ShelfTheme, ReaderThemeColors> = {
  light: {
    isLight: true,
    bg: "#fbf5e6",
    bgRgb: { r: 251, g: 245, b: 230 },
    fg: "#2b2b2b",
    minContrast: 2.8,
  },
  dark: {
    isLight: false,
    bg: "#1c1c1c",
    bgRgb: { r: 28, g: 28, b: 28 },
    fg: "#fff7e6",
    minContrast: 4.5,
  },
  "soft-dark": {
    isLight: false,
    bg: "#1c1c1c",
    bgRgb: { r: 28, g: 28, b: 28 },
    fg: "#c2c2c2",
    minContrast: 4.5,
  },
};
