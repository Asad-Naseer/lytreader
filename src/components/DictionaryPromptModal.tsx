import { useEffect, useRef, useState } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import {
  DICTIONARY_SIZE_LABEL,
  DICTIONARY_SOURCE_LABEL,
} from "../dictionary/config";
import {
  declineDictionaryPrompt,
  downloadDictionary,
  getDictionarySnapshot,
  useDictionaryState,
} from "../dictionary/store";
import { useBackdropDismiss } from "../utils/backdropDismiss";

interface DictionaryPromptModalProps {
  theme: ShelfTheme;
  query: string;
  onCancel: () => void;
  onDecline: () => void;
  onDownloaded: () => void;
}

export default function DictionaryPromptModal({
  theme,
  query,
  onCancel,
  onDecline,
  onDownloaded,
}: DictionaryPromptModalProps) {
  const state = useDictionaryState();
  const [busy, setBusy] = useState(false);
  const notifiedDownloadedRef = useRef(false);

  const isDownloading = state.phase === "downloading";
  const isError = state.phase === "error";
  const backdropDismissProps = useBackdropDismiss(
    onCancel,
    busy || isDownloading,
  );

  useEffect(() => {
    return registerBackHandler(() => {
      if (
        getDictionarySnapshot().phase === "downloading" ||
        busy
      ) {
        return true;
      }
      onCancel();
      return true;
    });
  }, [busy, onCancel]);

  // Handles both downloads started from this dialog and a download already
  // running from the library sidebar when Define was tapped.
  useEffect(() => {
    if (state.installed && !notifiedDownloadedRef.current) {
      notifiedDownloadedRef.current = true;
      onDownloaded();
    }
  }, [state.installed, onDownloaded]);

  const handleRequestClose = () => {
    if (busy || getDictionarySnapshot().phase === "downloading") return;
    onCancel();
  };

  const handleDownload = async () => {
    if (busy || isDownloading) return;
    setBusy(true);
    try {
      await downloadDictionary();
    } finally {
      setBusy(false);
    }
  };

  const handleDecline = async () => {
    if (busy || isDownloading) return;
    setBusy(true);
    try {
      await declineDictionaryPrompt();
      onDecline();
    } finally {
      setBusy(false);
    }
  };

  const percent = Math.max(
    0,
    Math.min(100, state.progress?.percent ?? 0),
  );
  const loadedMb =
    state.progress && state.progress.loaded > 0
      ? (state.progress.loaded / 1024 / 1024).toFixed(1)
      : null;
  const totalMb =
    state.progress && state.progress.total > 0
      ? (state.progress.total / 1024 / 1024).toFixed(1)
      : null;

  const title = isDownloading
    ? "Downloading Dictionary"
    : isError
      ? "Dictionary Download Failed"
      : "Offline Dictionary";

  return (
    <div
      {...backdropDismissProps}
      className={`theme-${theme} fixed inset-0 z-[85] neo-overlay p-4 flex items-center justify-center`}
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
        aria-labelledby="dictionary-prompt-title"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-md max-h-[84vh] flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="dictionary-prompt-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close offline dictionary dialog"
            disabled={isDownloading || busy}
            onClick={handleRequestClose}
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

        <div className="neo-scroll flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 bg-neo-surface text-sm">
          {isDownloading ? (
            <>
              <p className="leading-relaxed">
                Downloading the offline English dictionary for{" "}
                <span className="font-bold break-words">{query}</span>…{" "}
                <span className="font-mono font-bold tabular-nums">
                  {percent}%
                </span>
              </p>
              <div className="neo-progress">
                <div
                  className="neo-progress__bar"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p className="text-xs font-medium leading-relaxed text-neo-muted">
                {loadedMb && totalMb
                  ? `${loadedMb} MB of ${totalMb} MB downloaded. `
                  : ""}
                Keep the app open while the download finishes.
              </p>
            </>
          ) : (
            <>
              <p className="leading-relaxed">
                Download the offline English dictionary (
                <span className="font-bold">{DICTIONARY_SIZE_LABEL}</span>) to
                define words for{" "}
                <span className="font-bold break-words">{query}</span> without
                internet?
              </p>

              {isError && (
                <p className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-2.5 text-xs font-medium leading-relaxed text-neo-danger-soft-ink break-words">
                  {state.error ??
                    "Could not download the offline dictionary. Check your connection and try again."}
                </p>
              )}

              <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 text-xs font-medium leading-relaxed text-neo-ink space-y-1.5">
                <p>
                  Single words use the offline dictionary. Multi-word selections
                  and holding Define still use Google.
                </p>
                <p>
                  If you choose <span className="font-bold">Not now</span>,
                  Define keeps using Google. You can download it later from the
                  shelf sidebar under{" "}
                  <span className="font-bold">Offline Dictionary</span>.
                </p>
              </div>

              <p className="text-[11px] font-medium leading-relaxed text-neo-muted">
                Source: {DICTIONARY_SOURCE_LABEL}.
              </p>
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-end gap-2">
          {isDownloading ? (
            <button
              type="button"
              disabled
              className="neo-btn neo-btn--sm"
            >
              <span className="w-3.5 h-3.5 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
              <span className="tabular-nums">Downloading… {percent}%</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDecline()}
                className="neo-btn neo-btn--sm"
              >
                Not now
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDownload()}
                className="neo-btn neo-btn--sm"
              >
                {isError ? "Try Again" : "Download Dictionary"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
