import { useEffect, useSyncExternalStore } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import {
  getAppDialogSnapshot,
  settleAppDialog,
  subscribeAppDialog,
} from "../utils/appDialog";
import { useBackdropDismiss } from "../utils/backdropDismiss";

interface AppDialogHostProps {
  theme: ShelfTheme;
}

export default function AppDialogHost({ theme }: AppDialogHostProps) {
  const dialog = useSyncExternalStore(
    subscribeAppDialog,
    getAppDialogSnapshot,
    getAppDialogSnapshot,
  );

  useEffect(() => {
    if (!dialog) return;
    return registerBackHandler(() => {
      settleAppDialog(false);
      return true;
    });
  }, [dialog]);

  const backdropDismissProps = useBackdropDismiss(
    () => settleAppDialog(false),
    !dialog,
  );

  if (!dialog) return null;

  return (
    <div
      {...backdropDismissProps}
      className={`theme-${theme} fixed inset-0 z-[100] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby="app-dialog-message"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-md max-h-[84vh] flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="app-dialog-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            {dialog.title}
          </h2>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => settleAppDialog(false)}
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

        <div className="neo-scroll flex-1 overflow-y-auto overscroll-contain p-4 bg-neo-surface text-sm">
          <p id="app-dialog-message" className="leading-relaxed break-words">
            {dialog.message}
          </p>
        </div>

        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-end gap-2">
          {dialog.type === "confirm" && (
            <button
              type="button"
              onClick={() => settleAppDialog(false)}
              className="neo-btn neo-btn--sm"
            >
              {dialog.cancelLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => settleAppDialog(true)}
            className={`neo-btn neo-btn--sm ${dialog.danger ? "neo-btn--danger-hover" : ""}`}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
