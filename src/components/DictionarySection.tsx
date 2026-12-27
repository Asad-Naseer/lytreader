import { useState } from "react";
import {
  DICTIONARY_ENTRY_COUNT,
  DICTIONARY_SIZE_LABEL,
} from "../dictionary/config";
import {
  downloadDictionary,
  removeDictionary,
  useDictionaryState,
} from "../dictionary/store";
import { showAppConfirm } from "../utils/appDialog";

function DownloadIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

export default function DictionarySection() {
  const state = useDictionaryState();
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const isDownloading = state.phase === "downloading";
  const isError = state.phase === "error";
  const percent = Math.max(0, Math.min(100, state.progress?.percent ?? 0));

  const handleDownload = () => {
    if (busy || isDownloading) return;
    setRemoveError(null);
    void downloadDictionary();
  };

  const handleRemove = async () => {
    if (busy) return;
    setRemoveError(null);
    const confirmed = await showAppConfirm(
      "Remove the offline dictionary? Define will use Google until you download it again from this menu.",
      {
        title: "Remove Dictionary",
        confirmLabel: "Remove",
        danger: true,
      },
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      await removeDictionary();
    } catch (error) {
      setRemoveError(
        error instanceof Error && error.message
          ? error.message
          : "Could not remove the offline dictionary.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="neo-label">Offline Dictionary</p>
        {state.installed && (
          <span className="font-mono text-[10px] font-bold text-neo-muted">
            {state.version ? `v${state.version}` : ""}
          </span>
        )}
      </div>

      <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-2.5 space-y-2.5">
        {!state.ready || state.phase === "checking" ? (
          <p className="text-xs font-medium leading-relaxed text-neo-ink">
            Checking offline dictionary…
          </p>
        ) : state.installed ? (
          <>
            <p className="text-xs font-medium leading-relaxed text-neo-ink">
              Installed · {DICTIONARY_SIZE_LABEL} ·{" "}
              {DICTIONARY_ENTRY_COUNT.toLocaleString()} words
            </p>
            <p className="text-[11px] font-medium leading-relaxed text-neo-muted">
              Tap Define for offline definitions. Hold Define to search Google.
            </p>
            {removeError && (
              <p className="text-[11px] font-medium leading-relaxed text-neo-danger-soft-ink break-words">
                {removeError}
              </p>
            )}
            <button
              type="button"
              disabled={busy || isDownloading}
              onClick={() => void handleRemove()}
              className="neo-btn neo-btn--start neo-btn--danger-hover w-full"
            >
              <TrashIcon />
              <span className="truncate">
                {busy ? "Removing…" : "Remove Dictionary"}
              </span>
            </button>
          </>
        ) : (
          <>
            <p className="text-xs font-medium leading-relaxed text-neo-ink">
              Download the offline English dictionary ({DICTIONARY_SIZE_LABEL})
              to define single words without internet. Multi-word selections
              still use Google.
            </p>

            {isDownloading && (
              <>
                <div className="neo-progress">
                  <div
                    className="neo-progress__bar"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <p className="font-mono text-[11px] font-bold text-neo-muted tabular-nums">
                  {percent}% downloaded
                </p>
              </>
            )}

            {isError && state.error && (
              <p className="text-[11px] font-medium leading-relaxed text-neo-danger-soft-ink break-words">
                {state.error}
              </p>
            )}

            {removeError && (
              <p className="text-[11px] font-medium leading-relaxed text-neo-danger-soft-ink break-words">
                {removeError}
              </p>
            )}

            {isDownloading ? (
              <button
                type="button"
                disabled
                className="neo-btn neo-btn--start w-full"
              >
                <span className="w-4 h-4 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
                <span className="truncate tabular-nums">
                  Downloading… {percent}%
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleDownload}
                className="neo-btn neo-btn--start w-full"
              >
                {isError ? <BookIcon /> : <DownloadIcon />}
                <span className="truncate">
                  {isError ? "Retry Download" : "Download Dictionary"}
                </span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
