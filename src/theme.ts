export const LIGHT_THEME_OPTIONS = [
  "light",
  "sakura-light",
  "christmas-light",
  "catppuccin-latte",
] as const;

export const DARK_THEME_OPTIONS = [
  "dark",
  "soft-dark",
  "sakura-dark",
  "christmas-dark",
  "catppuccin-mocha",
  "blood-dark",
] as const;

export type LightShelfTheme = (typeof LIGHT_THEME_OPTIONS)[number];
export type DarkShelfTheme = (typeof DARK_THEME_OPTIONS)[number];
export type ShelfTheme = LightShelfTheme | DarkShelfTheme;

export const isLightShelfTheme = (value: unknown): value is LightShelfTheme =>
  typeof value === "string" &&
  (LIGHT_THEME_OPTIONS as readonly string[]).includes(value);

export const isDarkShelfTheme = (value: unknown): value is DarkShelfTheme =>
  typeof value === "string" &&
  (DARK_THEME_OPTIONS as readonly string[]).includes(value);

export const isShelfTheme = (value: unknown): value is ShelfTheme =>
  isLightShelfTheme(value) || isDarkShelfTheme(value);

const LEGACY_SHELF_THEME_ALIASES: Record<string, ShelfTheme> = {
  "blood-light": "blood-dark",
};

/** Resolves current and retired theme ids (e.g. saved/synced Blood Light) to a valid theme. */
export const normalizeShelfTheme = (value: unknown): ShelfTheme | null => {
  if (isShelfTheme(value)) return value;
  if (typeof value === "string" && value in LEGACY_SHELF_THEME_ALIASES) {
    return LEGACY_SHELF_THEME_ALIASES[value];
  }
  return null;
};

export const normalizeLightShelfTheme = (
  value: unknown,
  fallback: LightShelfTheme = "light",
): LightShelfTheme => {
  if (isLightShelfTheme(value)) return value;
  return isLightShelfTheme(fallback) ? fallback : "light";
};

export const normalizeDarkShelfTheme = (
  value: unknown,
  fallback: DarkShelfTheme = "dark",
): DarkShelfTheme => {
  if (isDarkShelfTheme(value)) return value;
  return isDarkShelfTheme(fallback) ? fallback : "dark";
};

export const SHELF_THEME_LABELS: Record<ShelfTheme, string> = {
  light: "Light Mode",
  dark: "Dark Mode",
  "soft-dark": "Soft Dark",
  "sakura-light": "Sakura Light",
  "sakura-dark": "Sakura Dark",
  "christmas-light": "Christmas Light",
  "christmas-dark": "Christmas Dark",
  "catppuccin-latte": "Catppuccin Latte",
  "catppuccin-mocha": "Catppuccin Mocha",
  "blood-dark": "Blood Dark",
};

export const getShelfThemeLabel = (theme: ShelfTheme): string =>
  SHELF_THEME_LABELS[theme] ?? "Dark Mode";

export type ThemeParticleKind = "sakura" | "christmas";

export const getShelfThemeParticleKind = (
  theme: ShelfTheme,
): ThemeParticleKind | null => {
  if (theme === "sakura-light" || theme === "sakura-dark") return "sakura";
  if (theme === "christmas-light" || theme === "christmas-dark") {
    return "christmas";
  }
  return null;
};

export const getToggledLightDarkTheme = (
  theme: ShelfTheme,
  lightTheme: LightShelfTheme,
  darkTheme: DarkShelfTheme,
): ShelfTheme => (isLightShelfTheme(theme) ? darkTheme : lightTheme);

export interface ReaderThemeColors {
  isLight: boolean;
  bg: string;
  bgRgb: { r: number; g: number; b: number };
  fg: string;
  minContrast: number;
}

export const LIBRARY_THEME_BACKGROUNDS: Record<ShelfTheme, string> = {
  light: "#f4ecd8",
  dark: "#121212",
  "soft-dark": "#121212",
  "sakura-light": "#fff5f8",
  "sakura-dark": "#1b1018",
  "christmas-light": "#f2f8f1",
  "christmas-dark": "#0f1f18",
  "catppuccin-latte": "#eff1f5",
  "catppuccin-mocha": "#181825",
  "blood-dark": "#030303",
};

export const READER_SELECTION_COLORS: Record<
  ShelfTheme,
  { accent: string; ink: string }
> = {
  light: { accent: "#ffd23f", ink: "#14120e" },
  dark: { accent: "#ffd23f", ink: "#14120e" },
  "soft-dark": { accent: "#ffd23f", ink: "#14120e" },
  "sakura-light": { accent: "#ff79ad", ink: "#3d1027" },
  "sakura-dark": { accent: "#ff79ad", ink: "#2a0f1d" },
  "christmas-light": { accent: "#2a8a57", ink: "#f8fff9" },
  "christmas-dark": { accent: "#3fa86e", ink: "#07150e" },
  "catppuccin-latte": { accent: "#8839ef", ink: "#f7f8ff" },
  "catppuccin-mocha": { accent: "#b4befe", ink: "#11111b" },
  "blood-dark": { accent: "#dc1f3a", ink: "#fff8f5" },
};

export const READ_ALOUD_HIGHLIGHT_COLORS: Record<
  ShelfTheme,
  { background: string; border: string }
> = {
  light: {
    background: "rgba(255, 210, 63, 0.32)",
    border: "rgba(202, 138, 4, 0.78)",
  },
  dark: {
    background: "rgba(255, 210, 63, 0.22)",
    border: "rgba(255, 210, 63, 0.82)",
  },
  "soft-dark": {
    background: "rgba(255, 210, 63, 0.2)",
    border: "rgba(255, 210, 63, 0.78)",
  },
  "sakura-light": {
    background: "rgba(255, 121, 173, 0.26)",
    border: "rgba(219, 39, 119, 0.75)",
  },
  "sakura-dark": {
    background: "rgba(255, 121, 173, 0.24)",
    border: "rgba(255, 121, 173, 0.8)",
  },
  "christmas-light": {
    background: "rgba(42, 138, 87, 0.24)",
    border: "rgba(31, 90, 60, 0.8)",
  },
  "christmas-dark": {
    background: "rgba(63, 168, 110, 0.24)",
    border: "rgba(63, 168, 110, 0.82)",
  },
  "catppuccin-latte": {
    background: "rgba(136, 57, 239, 0.2)",
    border: "rgba(136, 57, 239, 0.68)",
  },
  "catppuccin-mocha": {
    background: "rgba(180, 190, 254, 0.24)",
    border: "rgba(180, 190, 254, 0.78)",
  },
  "blood-dark": {
    background: "rgba(255, 64, 87, 0.24)",
    border: "rgba(255, 64, 87, 0.84)",
  },
};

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
  "sakura-light": {
    isLight: true,
    bg: "#fff4f8",
    bgRgb: { r: 255, g: 244, b: 248 },
    fg: "#4a2237",
    minContrast: 3.2,
  },
  "sakura-dark": {
    isLight: false,
    bg: "#20131c",
    bgRgb: { r: 32, g: 19, b: 28 },
    fg: "#f9dce8",
    minContrast: 4.5,
  },
  "christmas-light": {
    isLight: true,
    bg: "#f4faf2",
    bgRgb: { r: 244, g: 250, b: 242 },
    fg: "#1e3a2b",
    minContrast: 3.2,
  },
  "christmas-dark": {
    isLight: false,
    bg: "#142019",
    bgRgb: { r: 20, g: 32, b: 25 },
    fg: "#f3e7cf",
    minContrast: 4.5,
  },
  "catppuccin-latte": {
    isLight: true,
    bg: "#eff1f5",
    bgRgb: { r: 239, g: 241, b: 245 },
    fg: "#4c4f69",
    minContrast: 3.2,
  },
  "catppuccin-mocha": {
    isLight: false,
    bg: "#1e1e2e",
    bgRgb: { r: 30, g: 30, b: 46 },
    fg: "#cdd6f4",
    minContrast: 4.5,
  },
  "blood-dark": {
    isLight: false,
    bg: "#0e0c0d",
    bgRgb: { r: 14, g: 12, b: 13 },
    fg: "#f4eae5",
    minContrast: 4.5,
  },
};
