import { useEffect } from "react";
import { isAndroid, registerBackHandler } from "../platform";
import type { AppUpdaterController } from "../platform/useAppUpdater";

interface UpdatePromptModalProps {
  isLight: boolean;
  updater: AppUpdaterController;
}

export default function UpdatePromptModal({
  isLight,
  updater,
}: UpdatePromptModalProps) {
  const { state, promptOpen, dismissPrompt, downloadUpdate, installUpdate, checkForUpdates } =
    updater;

  useEffect(() => {
    if (!promptOpen) return;
    return registerBackHandler(() => {
      dismissPrompt();
      return true;
    });
  }, [promptOpen, dismissPrompt]);

  useEffect(() => {
    if (!promptOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissPrompt();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [promptOpen, dismissPrompt]);

  if (!promptOpen) return null;

  const phase = state.phase;
  if (
    phase !== "available" &&
    phase !== "downloading" &&
    phase !== "downloaded" &&
    phase !== "error" &&
    phase !== "up-to-date"
  ) {
    return null;
  }

  const isDownloading = phase === "downloading";
  const isDownloaded = phase === "downloaded";
  const isError = phase === "error";
  const isUpToDate = phase === "up-to-date";

  const title = isDownloaded
    ? "Update Ready"
    : isDownloading
      ? "Downloading Update"
      : isError
        ? "Update Failed"
        : isUpToDate
          ? "Up to Date"
          : "Update Available";

  return (
    <div
      onClick={dismissPrompt}
      className={`${
        isLight ? "theme-light" : "theme-dark"
      } fixed inset-0 z-[90] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, env(safe-area-inset-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-prompt-title"
        className="neo-panel neo-panel--modal w-full max-w-md flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="update-prompt-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close update dialog"
            onClick={dismissPrompt}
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
          {phase === "available" && (
            <p className="leading-relaxed">
              LytReader{" "}
              <span className="font-bold">{state.version ?? "update"}</span> is
              available. You are on version{" "}
              <span className="font-bold">{state.currentVersion}</span>. Download
              it now? You can also do this later from the library menu.
            </p>
          )}

          {isDownloading && (
            <>
              <p className="leading-relaxed">
                Downloading LytReader {state.version ?? "update"}…{" "}
                <span className="font-mono font-bold">
                  {state.percent ?? 0}%
                </span>
              </p>
              <div className="neo-progress">
                <div
                  className="neo-progress__bar"
                  style={{ width: `${state.percent ?? 0}%` }}
                />
              </div>
              <p className="text-xs font-medium text-neo-muted">
                You can hide this dialog; the download continues in the
                background and the update button stays in the library menu.
              </p>
            </>
          )}

          {isDownloaded && (
            <>
              <p className="leading-relaxed">
                LytReader {state.version ?? "update"} is ready to install.
                {isAndroid
                  ? " Android will ask you to confirm the installation."
                  : " Restart the app to finish updating."}
              </p>
              {state.notice && (
                <p className="text-xs font-medium leading-relaxed text-neo-info-soft-ink bg-neo-info-soft border-2 border-neo-border rounded-neo p-2.5">
                  {state.notice}
                </p>
              )}
            </>
          )}

          {isError && (
            <p className="leading-relaxed text-neo-danger-soft-ink">
              {state.error ?? "Could not check for updates."}
            </p>
          )}

          {isUpToDate && (
            <p className="leading-relaxed">
              You are running the latest version of LytReader (
              {state.currentVersion}).
            </p>
          )}

          {phase === "available" && state.error && (
            <p className="text-xs font-medium leading-relaxed text-neo-danger-soft-ink">
              {state.error}
            </p>
          )}

          {(phase === "available" || isDownloaded) &&
            state.releaseNotes && (
              <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 max-h-36 overflow-y-auto neo-scroll">
                <p className="neo-label mb-1">What's new</p>
                <p className="text-xs leading-relaxed whitespace-pre-wrap">
                  {state.releaseNotes}
                </p>
              </div>
            )}
        </div>

        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-end gap-2">
          {phase === "available" && (
            <>
              <button
                type="button"
                onClick={dismissPrompt}
                className="neo-btn neo-btn--sm"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => void downloadUpdate()}
                className="neo-btn neo-btn--sm"
              >
                Download Update
              </button>
            </>
          )}

          {isDownloading && (
            <button
              type="button"
              onClick={dismissPrompt}
              className="neo-btn neo-btn--sm"
            >
              Hide
            </button>
          )}

          {isDownloaded && (
            <>
              <button
                type="button"
                onClick={dismissPrompt}
                className="neo-btn neo-btn--sm"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => void installUpdate()}
                className="neo-btn neo-btn--sm"
              >
                {isAndroid ? "Install Update" : "Restart & Install"}
              </button>
            </>
          )}

          {isError && (
            <>
              <button
                type="button"
                onClick={dismissPrompt}
                className="neo-btn neo-btn--sm"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void checkForUpdates()}
                className="neo-btn neo-btn--sm"
              >
                Try Again
              </button>
            </>
          )}

          {isUpToDate && (
            <button
              type="button"
              onClick={dismissPrompt}
              className="neo-btn neo-btn--sm"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
