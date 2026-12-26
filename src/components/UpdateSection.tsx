import { isAndroid, isNative } from "../platform/target";
import type { AppUpdaterController } from "../platform/useAppUpdater";

interface UpdateSectionProps {
  updater: AppUpdaterController;
}

export default function UpdateSection({ updater }: UpdateSectionProps) {
  if (!isNative) return null;

  const { state, checkForUpdates, downloadUpdate, installUpdate } = updater;
  const { phase, currentVersion, percent, error, notice } = state;

  const isChecking = phase === "checking";
  const isDownloading = phase === "downloading";
  const isAvailable = phase === "available";
  const isDownloaded = phase === "downloaded";
  const isUnsupported = phase === "unsupported";

  let statusText = "Check for a newer version of LytReader.";
  if (isChecking) statusText = "Checking for updates…";
  else if (isAvailable)
    statusText = `Version ${state.version ?? "new"} is available.`;
  else if (isDownloading)
    statusText = `Downloading update${state.version ? ` ${state.version}` : ""}…`;
  else if (isDownloaded) statusText = "Update downloaded and ready to install.";
  else if (phase === "up-to-date") statusText = "LytReader is up to date.";
  else if (phase === "error") statusText = "Could not check for updates.";
  else if (isUnsupported) statusText = "Updates are unavailable in this build.";

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="neo-label">Updates</p>
        <span className="font-mono text-[10px] font-bold text-neo-muted">
          v{currentVersion}
        </span>
      </div>

      <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-2.5 space-y-2.5">
        <p className="text-xs font-medium leading-relaxed text-neo-ink">
          {statusText}
        </p>

        {isDownloading && (
          <div className="neo-progress">
            <div
              className="neo-progress__bar"
              style={{ width: `${percent ?? 0}%` }}
            />
          </div>
        )}

        {error && phase === "error" && (
          <p className="text-[11px] font-medium leading-relaxed text-neo-danger-soft-ink break-words">
            {error}
          </p>
        )}

        {isAvailable && error && (
          <p className="text-[11px] font-medium leading-relaxed text-neo-danger-soft-ink break-words">
            {error}
          </p>
        )}

        {notice && (
          <p className="text-[11px] font-medium leading-relaxed text-neo-info-soft-ink break-words">
            {notice}
          </p>
        )}

        {isAvailable && (
          <button
            type="button"
            onClick={() => void downloadUpdate()}
            className="neo-btn neo-btn--start w-full"
          >
            <DownloadIcon />
            <span className="truncate">Download Update</span>
          </button>
        )}

        {isDownloading && (
          <button type="button" disabled className="neo-btn neo-btn--start w-full">
            <span className="w-4 h-4 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
            <span className="truncate tabular-nums">
              Downloading… {percent ?? 0}%
            </span>
          </button>
        )}

        {isDownloaded && (
          <button
            type="button"
            onClick={() => void installUpdate()}
            className="neo-btn neo-btn--start w-full"
          >
            <RestartIcon />
            <span className="truncate">
              {isAndroid ? "Install Update" : "Restart & Install"}
            </span>
          </button>
        )}

        {!isAvailable && !isDownloading && !isDownloaded && !isUnsupported && (
          <button
            type="button"
            disabled={isChecking}
            onClick={() => void checkForUpdates()}
            className="neo-btn neo-btn--start w-full"
          >
            {isChecking ? (
              <span className="w-4 h-4 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
            ) : (
              <RefreshIcon />
            )}
            <span className="truncate">
              {isChecking
                ? "Checking…"
                : phase === "error"
                  ? "Try Again"
                  : "Check for Updates"}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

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
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function RestartIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  );
}
