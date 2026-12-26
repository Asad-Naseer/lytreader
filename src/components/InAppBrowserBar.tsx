import { useEffect, useState } from "react";
import { registerBackHandler } from "../platform";
import { getElectronBridge } from "../platform/electronBridge";
import type { ShelfTheme } from "../theme";

interface InAppBrowserBarProps {
  theme: ShelfTheme;
}

export function InAppBrowserBar({ theme }: InAppBrowserBarProps) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("Browser");

  useEffect(() => {
    const bridge = getElectronBridge();
    if (!bridge) return;
    return bridge.onInAppBrowserState((state) => {
      setOpen(Boolean(state?.open));
      if (state?.title) setTitle(state.title);
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    return registerBackHandler(() => {
      void getElectronBridge()?.closeInAppBrowser();
      return true;
    });
  }, [open]);

  if (!open) return null;

  const closeBrowser = () => {
    void getElectronBridge()?.closeInAppBrowser();
  };

  return (
    <div
      className={`theme-${theme} fixed top-0 left-0 right-0 z-[200] flex items-center gap-2 px-3 bg-neo-surface text-neo-ink border-b-2 border-neo-border`}
      style={{ height: "56px" }}
    >
      <button
        type="button"
        onClick={closeBrowser}
        aria-label="Close browser"
        className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
      >
        <svg
          className="w-4 h-4"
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
      <span className="flex-1 min-w-0 text-center text-sm font-bold tracking-tight truncate">
        {title}
      </span>
      <span className="w-8 h-8 shrink-0" aria-hidden="true" />
    </div>
  );
}
