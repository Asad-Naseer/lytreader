interface ReaderSyncToastProps {
  syncNotice: string;
  isLight: boolean;
  showTtsBar: boolean;
  onDismiss: () => void;
}

export default function ReaderSyncToast({
  syncNotice,
  showTtsBar,
  onDismiss,
}: ReaderSyncToastProps) {
  return (
    <div
      className={`absolute left-1/2 -translate-x-1/2 z-40 px-4 w-full max-w-md pointer-events-none transition-all ${
        showTtsBar ? "bottom-24" : "bottom-3"
      }`}
    >
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto neo-floating flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-bold"
      >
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

        <span className="flex-1 leading-snug">{syncNotice}</span>

        <button
          type="button"
          aria-label="Dismiss sync notification"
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
      </div>
    </div>
  );
}
