import type { ShelfTheme } from "../theme";

interface ThemeIconProps {
  theme: ShelfTheme;
  className?: string;
}

export default function ThemeIcon({
  theme,
  className = "w-4 h-4 shrink-0",
}: ThemeIconProps) {
  if (theme === "light") {
    return (
      <svg
        className={className}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="m4.93 4.93 1.41 1.41" />
        <path d="m17.66 17.66 1.41 1.41" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m6.34 17.66-1.41 1.41" />
        <path d="m19.07 4.93-1.41 1.41" />
      </svg>
    );
  }

  if (theme === "sakura-light" || theme === "sakura-dark") {
    return (
      <svg
        className={className}
        viewBox="0 0 24 24"
        fill="currentColor"
        stroke="none"
      >
        {/* Filled falling-sakura petal silhouette. */}
        <path
          transform="rotate(25 12 12)"
          d="M12 3.4C20.17 6.41 18.71 17.33 12 20.6C5.29 17.33 3.83 6.41 12 3.4Z"
        />
      </svg>
    );
  }

  if (theme === "christmas-light" || theme === "christmas-dark") {
    return (
      <svg
        className={className}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <line x1="12" y1="2.4" x2="12" y2="21.6" />
        <line x1="3.68" y1="7.2" x2="20.32" y2="16.8" />
        <line x1="20.32" y1="7.2" x2="3.68" y2="16.8" />
        <polyline points="9.4 4.5 12 7.1 14.6 4.5" />
        <polyline points="9.4 19.5 12 16.9 14.6 19.5" />
        <polyline points="5.4 9 8.6 9.6 8 12.8" />
        <polyline points="18.6 9 15.4 9.6 16 12.8" />
        <polyline points="5.4 15 8.6 14.4 8 11.2" />
        <polyline points="18.6 15 15.4 14.4 16 11.2" />
      </svg>
    );
  }

  if (theme === "blood-dark") {
    return (
      <svg
        className={className}
        viewBox="0 0 24 24"
        fill="currentColor"
        stroke="none"
      >
        <path d="M12 2.4c-.32 0-.62.15-.82.4C9.7 4.87 4.4 11.3 4.4 15.2a7.6 7.6 0 0 0 15.2 0c0-3.9-5.3-10.33-6.78-12.4a1.02 1.02 0 0 0-.82-.4Z" />
        <path
          d="M8.6 14.2c.08 1.58 1.02 2.91 2.45 3.55"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          opacity="0.55"
        />
      </svg>
    );
  }

  if (theme === "catppuccin-latte" || theme === "catppuccin-mocha") {
    return (
      <svg
        className={className}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 9.5h10.5v4.3a4.7 4.7 0 0 1-4.7 4.7h-1.1A4.7 4.7 0 0 1 5 13.8V9.5z" />
        <path d="M15.5 10.3h1.6a2.4 2.4 0 0 1 0 4.8h-1.6" />
        <path d="M8.2 6.3c-.6-.7-.6-1.4 0-2.1" />
        <path d="M11.5 6.3c-.6-.7-.6-1.4 0-2.1" />
        <path d="M5.2 20.2h11" />
        {theme === "catppuccin-mocha" && (
          <path d="m18.4 4.2.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3z" />
        )}
      </svg>
    );
  }

  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      {theme === "soft-dark" && (
        <>
          <path d="M18.5 4.5v2" />
          <path d="M17.5 5.5h2" />
        </>
      )}
    </svg>
  );
}
