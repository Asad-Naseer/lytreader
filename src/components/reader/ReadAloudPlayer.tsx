import type { TtsStage } from "./useReadAloud";

interface ReadAloudPlayerProps {
  isLight: boolean;
  ttsStage: TtsStage;
  ttsDownloadPercent: number | null;
  ttsError: string | null;
  ttsSpeed: number;
  ttsIsPlaying: boolean;
  onDismissError: () => void;
  onCycleSpeed: () => void;
  onStepSentence: (delta: -1 | 1) => void;
  onTogglePlayPause: () => void;
  onClose: () => void;
}

export default function ReadAloudPlayer({
  isLight,
  ttsStage,
  ttsDownloadPercent,
  ttsError,
  ttsSpeed,
  ttsIsPlaying,
  onDismissError,
  onCycleSpeed,
  onStepSentence,
  onTogglePlayPause,
  onClose,
}: ReadAloudPlayerProps) {
  const isTtsBusy =
    ttsStage === "downloading" ||
    ttsStage === "loading" ||
    ttsStage === "synthesizing";

  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3 w-full max-w-sm transition-all">
      <div
        className={`rounded-2xl border shadow-2xl backdrop-blur-xl px-3 py-2.5 flex flex-col gap-2 ${
          isLight
            ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
            : "bg-[#18181c]/95 text-zinc-100 border-white/10"
        }`}
      >
        {(ttsStage === "downloading" || ttsStage === "loading") && (
          <div className="px-1 flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] font-medium">
              <span className={isLight ? "text-stone-600" : "text-zinc-300"}>
                {ttsStage === "downloading"
                  ? "Downloading voice..."
                  : "Loading voice..."}
              </span>
              {ttsStage === "downloading" && ttsDownloadPercent !== null && (
                <span className="tabular-nums opacity-80">
                  {ttsDownloadPercent}%
                </span>
              )}
            </div>
            <div
              className={`h-1 w-full rounded-full overflow-hidden ${
                isLight ? "bg-stone-900/10" : "bg-white/10"
              }`}
            >
              <div
                className={`h-full rounded-full transition-all duration-150 ${
                  isLight ? "bg-blue-600" : "bg-blue-400"
                } ${
                  ttsStage === "loading" || ttsDownloadPercent === null
                    ? "w-full animate-pulse"
                    : ""
                }`}
                style={
                  ttsStage === "downloading" && ttsDownloadPercent !== null
                    ? { width: `${ttsDownloadPercent}%` }
                    : undefined
                }
              />
            </div>
          </div>
        )}

        {ttsError && (
          <div
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-medium flex items-center justify-between gap-2 ${
              isLight
                ? "bg-rose-600/10 text-rose-700"
                : "bg-rose-500/15 text-rose-300"
            }`}
          >
            <span className="leading-snug">{ttsError}</span>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss read aloud error"
              className="opacity-70 hover:opacity-100 cursor-pointer shrink-0 p-1.5 touch-manipulation"
            >
              ×
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          {/* Speed Control */}
          <button
            type="button"
            onClick={onCycleSpeed}
            aria-label="Playback speed"
            className={`h-11 min-w-[3.25rem] px-3 rounded-xl text-xs sm:text-sm font-semibold tabular-nums border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
              isLight
                ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
            }`}
          >
            {ttsSpeed}×
          </button>

          {/* Transport Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onStepSentence(-1)}
              aria-label="Previous line"
              className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
              }`}
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onTogglePlayPause}
              aria-label={
                ttsIsPlaying ? "Pause read aloud" : "Play read aloud"
              }
              className={`w-14 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                isLight
                  ? "bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white border-blue-600"
                  : "bg-blue-500 hover:bg-blue-600 active:bg-blue-700 text-white border-blue-500"
              }`}
            >
              {isTtsBusy && ttsIsPlaying ? (
                <span className="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin" />
              ) : ttsIsPlaying ? (
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg
                  className="w-5 h-5 translate-x-[1px]"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={() => onStepSentence(1)}
              aria-label="Next line"
              className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                  : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
              }`}
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>

          {/* Close Read Aloud */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close read aloud"
            className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
              isLight
                ? "bg-stone-900/[0.04] text-stone-500 hover:bg-stone-900/[0.1] hover:text-stone-800 border-stone-900/10"
                : "bg-white/[0.05] text-zinc-400 hover:bg-white/[0.12] hover:text-white border-white/10"
            }`}
          >
            <svg
              className="w-5 h-5"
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
    </div>
  );
}