import { useEffect, useState } from "react";
import { buildSleepyChatGptUrl } from "./readerUtils";

interface SleepyPromptModalProps {
  selectionText: string;
  isLight: boolean;
  onContinue: (dontShowAgain: boolean) => void;
  onClose: () => void;
}

export default function SleepyPromptModal({
  selectionText,
  isLight,
  onContinue,
  onClose,
}: SleepyPromptModalProps) {
  const [dontShowAgain, setDontShowAgain] = useState<boolean>(true);
  const sleepyUrl = buildSleepyChatGptUrl(selectionText);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sleepy-notice-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-sm rounded-2xl p-5 shadow-2xl border ${
          isLight
            ? "bg-[#fdfaf3] text-stone-800 border-stone-900/12"
            : "bg-[#1e1e24] text-zinc-100 border-white/12"
        }`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              isLight
                ? "bg-blue-600/12 text-blue-700 border-blue-600/20"
                : "bg-blue-500/18 text-blue-300 border-blue-400/25"
            }`}
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="sleepy-notice-title"
              className="text-sm font-semibold leading-snug m-0"
            >
              ChatGPT App Required on Mobile
            </h2>
            <p
              className={`mt-1.5 mb-0 text-xs leading-relaxed ${
                isLight ? "text-stone-600" : "text-zinc-300"
              }`}
            >
              On Android and iOS, install the ChatGPT app for Sleepy to open
              your summary directly in the app. Without the app installed, it
              will fall back to opening ChatGPT in your browser instead.
            </p>
          </div>
        </div>

        <label
          className={`mt-4 flex items-center gap-2 text-xs select-none cursor-pointer ${
            isLight ? "text-stone-700" : "text-zinc-300"
          }`}
        >
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-blue-600 cursor-pointer"
          />
          <span>Don&apos;t show this again</span>
        </label>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className={`px-3 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
              isLight
                ? "bg-stone-900/[0.06] hover:bg-stone-900/[0.12] text-stone-700 border-stone-900/10"
                : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-200 border-white/10"
            }`}
          >
            Cancel
          </button>

          <a
            href={sleepyUrl || "https://chatgpt.com/"}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (!sleepyUrl) {
                e.preventDefault();
                onClose();
                return;
              }
              onContinue(dontShowAgain);
            }}
            style={{
              fontFamily: "sans-serif",
              fontSize: "100%",
              lineHeight: 1.15,
            }}
            className={`m-0 px-3.5 py-2 rounded-xl text-xs font-medium border no-underline select-none inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              isLight
                ? "bg-blue-600 hover:bg-blue-700 text-white visited:text-white border-blue-700/20"
                : "bg-blue-500 hover:bg-blue-400 text-white visited:text-white border-blue-400/30"
            }`}
          >
            <span>Continue to ChatGPT</span>
          </a>
        </div>
      </div>
    </div>
  );
}