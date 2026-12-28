import { useEffect, useState } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import {
  getWebInstallDescription,
  getWebInstallTitle,
  type WebInstallTarget,
} from "../utils/webInstall";
import { useBackdropDismiss } from "../utils/backdropDismiss";

interface WebInstallModalProps {
  theme: ShelfTheme;
  target: WebInstallTarget | null;
  onInstall: () => Promise<void>;
  onClose: () => void;
}

export default function WebInstallModal({
  theme,
  target,
  onInstall,
  onClose,
}: WebInstallModalProps) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    return registerBackHandler(() => {
      if (!busy) onClose();
      return true;
    });
  }, [target, busy, onClose]);

  const backdropDismissProps = useBackdropDismiss(
    onClose,
    !target || busy,
  );

  if (!target) return null;

  const handleInstall = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onInstall();
    } finally {
      setBusy(false);
      onClose();
    }
  };

  const isLinux = target === "linux";

  return (
    <div
      {...backdropDismissProps}
      className={`theme-${theme} fixed inset-0 z-[88] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-install-title"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-md flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="web-install-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            {getWebInstallTitle(target)}
          </h2>
          <button
            type="button"
            aria-label="Close install dialog"
            disabled={busy}
            onClick={onClose}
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
        </div>

        <div className="p-4 space-y-3 bg-neo-surface text-sm">
          <p className="leading-relaxed">
            {getWebInstallDescription(target)}
          </p>
          <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 text-xs font-medium leading-relaxed text-neo-muted">
            {isLinux ? (
              <>
                Download the AppImage and run it directly, or manage it with
                Gearlever. You can also install it later from the library menu.
              </>
            ) : (
              <>
                Download the APK and open it to install. You may need to allow
                installs from your browser. You can also install it later from
                the library menu.
              </>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="neo-btn neo-btn--sm"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleInstall()}
            className="neo-btn neo-btn--sm"
          >
            {busy ? (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
            ) : (
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            )}
            <span>{busy ? "Opening..." : "Install"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
