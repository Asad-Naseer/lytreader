package com.lytreader.app;

import android.graphics.Color;

/** Shared color mapping for native Android chrome that mirrors src/index.css. */
public final class ShelfThemePalette {

    private ShelfThemePalette() {}

    public static boolean isLight(String theme) {
        return "light".equals(theme)
            || "sakura-light".equals(theme)
            || "christmas-light".equals(theme)
            || "catppuccin-latte".equals(theme);
    }

    public static int readerBackground(String theme) {
        if (theme == null) {
            return Color.parseColor("#1c1c1c");
        }
        switch (theme) {
            case "light":
                return Color.parseColor("#fbf5e6");
            case "dark":
            case "soft-dark":
                return Color.parseColor("#1c1c1c");
            case "sakura-light":
                return Color.parseColor("#fff4f8");
            case "sakura-dark":
                return Color.parseColor("#20131c");
            case "christmas-light":
                return Color.parseColor("#f4faf2");
            case "christmas-dark":
                return Color.parseColor("#142019");
            case "catppuccin-latte":
                return Color.parseColor("#eff1f5");
            case "catppuccin-mocha":
                return Color.parseColor("#1e1e2e");
            case "blood-dark":
                return Color.parseColor("#0e0c0d");
            default:
                return Color.parseColor("#1c1c1c");
        }
    }

    public static int libraryBackground(String theme) {
        if (theme == null) {
            return Color.parseColor("#121212");
        }
        switch (theme) {
            case "light":
                return Color.parseColor("#f4ecd8");
            case "dark":
            case "soft-dark":
                return Color.parseColor("#121212");
            case "sakura-light":
                return Color.parseColor("#fff5f8");
            case "sakura-dark":
                return Color.parseColor("#1b1018");
            case "christmas-light":
                return Color.parseColor("#f2f8f1");
            case "christmas-dark":
                return Color.parseColor("#0f1f18");
            case "catppuccin-latte":
                return Color.parseColor("#eff1f5");
            case "catppuccin-mocha":
                return Color.parseColor("#181825");
            case "blood-dark":
                return Color.parseColor("#030303");
            default:
                return Color.parseColor("#121212");
        }
    }

    public static int surfaceColor(String theme) {
        if (theme == null) {
            return Color.parseColor("#1e1e1e");
        }
        switch (theme) {
            case "light":
                return Color.parseColor("#fffdf5");
            case "dark":
            case "soft-dark":
                return Color.parseColor("#1e1e1e");
            case "sakura-light":
                return Color.parseColor("#fffafc");
            case "sakura-dark":
                return Color.parseColor("#271722");
            case "christmas-light":
                return Color.parseColor("#fbfffa");
            case "christmas-dark":
                return Color.parseColor("#15271f");
            case "catppuccin-latte":
                return Color.parseColor("#f7f8fc");
            case "catppuccin-mocha":
                return Color.parseColor("#1e1e2e");
            case "blood-dark":
                return Color.parseColor("#141213");
            default:
                return Color.parseColor("#1e1e1e");
        }
    }

    public static int inkColor(String theme) {
        if (theme == null) {
            return Color.parseColor("#fff7e6");
        }
        switch (theme) {
            case "light":
                return Color.parseColor("#14120e");
            case "dark":
                return Color.parseColor("#fff7e6");
            case "soft-dark":
                return Color.parseColor("#c2c2c2");
            case "sakura-light":
                return Color.parseColor("#42212f");
            case "sakura-dark":
                return Color.parseColor("#fbe4ee");
            case "christmas-light":
                return Color.parseColor("#1e3a2b");
            case "christmas-dark":
                return Color.parseColor("#f6efe2");
            case "catppuccin-latte":
                return Color.parseColor("#4c4f69");
            case "catppuccin-mocha":
                return Color.parseColor("#cdd6f4");
            case "blood-dark":
                return Color.parseColor("#f6ede9");
            default:
                return Color.parseColor("#fff7e6");
        }
    }

    public static int borderColor(String theme) {
        if (theme == null) {
            return Color.parseColor("#fff7e6");
        }
        switch (theme) {
            case "light":
                return Color.parseColor("#14120e");
            case "dark":
                return Color.parseColor("#fff7e6");
            case "soft-dark":
                return Color.parseColor("#c2c2c2");
            case "sakura-light":
                return Color.parseColor("#6b3150");
            case "sakura-dark":
                return Color.parseColor("#f5b8d0");
            case "christmas-light":
                return Color.parseColor("#1f5a3c");
            case "christmas-dark":
                return Color.parseColor("#8fd3a4");
            case "catppuccin-latte":
                return Color.parseColor("#4c4f69");
            case "catppuccin-mocha":
                return Color.parseColor("#cdd6f4");
            case "blood-dark":
                return Color.parseColor("#ff4057");
            default:
                return Color.parseColor("#fff7e6");
        }
    }

    public static boolean isChristmasTheme(String theme) {
        return "christmas-light".equals(theme) || "christmas-dark".equals(theme);
    }

    public static int dangerColor(String theme) {
        if ("christmas-light".equals(theme)) {
            return Color.parseColor("#c62828");
        }
        if ("christmas-dark".equals(theme)) {
            return Color.parseColor("#d93a40");
        }
        if ("blood-dark".equals(theme)) {
            return Color.parseColor("#ff6b7a");
        }
        return Color.parseColor("#dc2626");
    }

    public static int dangerInkColor(String theme) {
        if ("blood-dark".equals(theme)) {
            return Color.parseColor("#24070d");
        }
        if ("dark".equals(theme)) {
            return Color.parseColor("#fff7e6");
        }
        if ("soft-dark".equals(theme)) {
            return Color.parseColor("#c2c2c2");
        }
        if ("sakura-dark".equals(theme)) {
            return Color.parseColor("#260a10");
        }
        if ("catppuccin-mocha".equals(theme)) {
            return Color.parseColor("#11111b");
        }
        return Color.parseColor("#ffffff");
    }

    /** Close/X stays neutral at rest on every theme and turns red on hover/press. */
    public static int closeButtonBackground(String theme) {
        return surfaceColor(theme);
    }

    public static int closeButtonInk(String theme) {
        return inkColor(theme);
    }

    public static int customTabToolbarColor(String theme) {
        if (isLight(theme)) {
            return libraryBackground(theme);
        }
        return surfaceColor(theme);
    }

    public static int customTabNavigationBarColor(String theme) {
        return libraryBackground(theme);
    }
}
