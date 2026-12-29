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
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";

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
    <ModalBackdrop
      theme={theme}
      zClass="z-[85]"
      onDismiss={onCancel}
      disabled={busy || isDownloading}
    >
      <ModalPanel
        role="dialog"
        ariaLabelledby="dictionary-prompt-title"
        className="max-w-md max-h-[84vh]"
      >
        <ModalHeader
          title={title}
          titleId="dictionary-prompt-title"
          ariaLabel="Close offline dictionary dialog"
          onClose={handleRequestClose}
          closeDisabled={isDownloading || busy}
        />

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

        <ModalFooter>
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
        </ModalFooter>
      </ModalPanel>
    </ModalBackdrop>
  );
}
