interface ReaderSyncToastProps {
  syncNotice: string;
  isLight: boolean;
  showTtsBar: boolean;
  onDismiss: () => void;
}

export default function ReaderSyncToast({
  syncNotice,
  isLight,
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
        className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md text-xs sm:text-sm font-medium ${
          isLight
            ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
            : "bg-[#1c1c21]/95 text-zinc-100 border-white/10"
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
            isLight
              ? "bg-emerald-600/15 text-emerald-700"
              : "bg-emerald-500/20 text-emerald-300"
          }`}
        >
          <svg
            className="w-3.5 h-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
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
          className={`p-1 rounded-lg transition-colors shrink-0 cursor-pointer ${
            isLight
              ? "text-stone-500 hover:bg-stone-900/10 hover:text-stone-800"
              : "text-zinc-400 hover:bg-white/10 hover:text-white"
          }`}
        >
          <svg
            className="w-3.5 h-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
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