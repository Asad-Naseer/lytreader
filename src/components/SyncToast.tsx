export interface SyncToastState {
  status: "syncing" | "success" | "error";
  message: string;
}

interface SyncToastProps {
  toast: SyncToastState;
  onDismiss: () => void;
}

export default function SyncToast({ toast, onDismiss }: SyncToastProps) {
  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-md pointer-events-none">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto neo-floating flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-bold transition-all"
      >
        {toast.status === "syncing" && (
          <span className="w-4 h-4 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
        )}
        {toast.status === "success" && (
          <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-success-soft text-neo-success-soft-ink flex items-center justify-center shrink-0">
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </span>
        )}
        {toast.status === "error" && (
          <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-danger-soft text-neo-danger-soft-ink flex items-center justify-center shrink-0">
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </span>
        )}

        <span className="flex-1 leading-snug">{toast.message}</span>

        {toast.status !== "syncing" && (
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={onDismiss}
            className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
          >
            <svg
              className="w-3.5 h-3.5"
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
        )}
      </div>
    </div>
  );
}
