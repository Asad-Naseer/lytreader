import { useCallback, useEffect, useRef, useState } from "react";
import {
  APP_VERSION,
  getAppVersionInfo,
  isAndroid,
  isDesktop,
  isNative,
  onAppActiveChange,
} from "./index";
import { getElectronBridge, type NativeUpdaterState } from "./electronBridge";
import { LytReaderNative } from "./nativePlugin";

const DEFAULT_ANDROID_METADATA_URL =
  "https://github.com/Asad-Naseer/lytreader/releases/latest/download/android-latest.json";

export interface AppUpdaterState {
  phase: NativeUpdaterState["phase"];
  currentVersion: string;
  version?: string;
  releaseNotes?: string;
  percent?: number;
  error?: string;
  notice?: string;
}

export interface AppUpdaterController {
  state: AppUpdaterState;
  promptOpen: boolean;
  dismissPrompt: () => void;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
}

interface AndroidUpdateMetadata {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  notes?: string;
}

const INITIAL_STATE: AppUpdaterState = {
  phase: "idle",
  currentVersion: APP_VERSION,
};

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return "Something went wrong while checking for updates.";
};

const compareVersions = (a: string, b: string): number => {
  const pa = a.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const parseAndroidMetadata = (
  raw: Record<string, unknown>,
): AndroidUpdateMetadata | null => {
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  const versionCode = Number(raw.versionCode);
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  const sha256 = typeof raw.sha256 === "string" ? raw.sha256.trim().toLowerCase() : "";
  const notes =
    typeof raw.notes === "string"
      ? raw.notes
      : typeof raw.releaseNotes === "string"
        ? raw.releaseNotes
        : undefined;

  if (!version || !url || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (!Number.isFinite(versionCode) || versionCode < 1) return null;

  return { version, versionCode, url, sha256, notes };
};

export function useAppUpdater(): AppUpdaterController {
  const [state, setState] = useState<AppUpdaterState>(INITIAL_STATE);
  const [promptOpen, setPromptOpen] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;

  const androidMetadataRef = useRef<AndroidUpdateMetadata | null>(null);
  const currentBuildRef = useRef<number | null>(null);
  const pendingInstallPermissionRef = useRef(false);
  const autoCheckStartedRef = useRef(false);
  const checkingRef = useRef(false);

  const refreshCurrentVersion = useCallback(async () => {
    try {
      const info = await getAppVersionInfo();
      const build = info.build ? Number.parseInt(info.build, 10) : NaN;
      if (Number.isFinite(build)) currentBuildRef.current = build;
      setState((prev) =>
        prev.currentVersion === info.version
          ? prev
          : { ...prev, currentVersion: info.version },
      );
    } catch {
      // Keep compiled version as fallback.
    }
  }, []);

  const applyDesktopState = useCallback((next: NativeUpdaterState) => {
    setState((prev) => {
      const merged: AppUpdaterState = {
        ...prev,
        phase: next.phase,
        version: next.version ?? prev.version,
        releaseNotes: next.releaseNotes ?? prev.releaseNotes,
        percent: next.percent,
        error: next.error,
        notice: undefined,
      };
      return merged;
    });

    if (next.phase === "available") {
      setPromptOpen(true);
    } else if (next.phase === "downloaded") {
      setPromptOpen(true);
    }
  }, []);

  const checkAndroid = useCallback(async () => {
    const metadataUrl =
      import.meta.env.VITE_ANDROID_UPDATE_METADATA_URL ||
      DEFAULT_ANDROID_METADATA_URL;

    const raw = await LytReaderNative.fetchJson({ url: metadataUrl });
    const meta = parseAndroidMetadata(raw);
    if (!meta) {
      throw new Error("Update metadata is invalid or unavailable.");
    }

    const currentBuild = currentBuildRef.current;
    let newer = false;
    if (currentBuild !== null) {
      newer = meta.versionCode > currentBuild;
    } else {
      newer = compareVersions(meta.version, stateRef.current.currentVersion) > 0;
    }

    if (!newer) {
      setState((prev) => ({
        ...prev,
        phase: "up-to-date",
        version: undefined,
        releaseNotes: undefined,
        percent: undefined,
        error: undefined,
        notice: undefined,
      }));
      return;
    }

    androidMetadataRef.current = meta;
    setState((prev) => ({
      ...prev,
      phase: "available",
      version: meta.version,
      releaseNotes: meta.notes,
      percent: undefined,
      error: undefined,
      notice: undefined,
    }));
    setPromptOpen(true);
  }, []);

  const checkForUpdates = useCallback(async () => {
    if (!isNative || checkingRef.current) return;
    if (stateRef.current.phase === "downloading") return;

    checkingRef.current = true;
    setState((prev) => ({
      ...prev,
      phase: "checking",
      error: undefined,
      notice: undefined,
    }));

    try {
      if (isDesktop) {
        const bridge = getElectronBridge();
        if (!bridge) {
          setState((prev) => ({
            ...prev,
            phase: "unsupported",
            error: "Updates are unavailable in browser preview.",
          }));
          return;
        }
        const result = await bridge.updaterCheck();
        applyDesktopState(result);
        return;
      }

      if (isAndroid) {
        await checkAndroid();
      }
    } catch (error) {
      setState((prev) => ({
        ...prev,
        phase: "error",
        error: getErrorMessage(error),
      }));
    } finally {
      checkingRef.current = false;
    }
  }, [applyDesktopState, checkAndroid]);

  const downloadUpdate = useCallback(async () => {
    if (!isNative) return;

    if (isDesktop) {
      const bridge = getElectronBridge();
      if (!bridge) return;
      setPromptOpen(true);
      setState((prev) => ({
        ...prev,
        phase: "downloading",
        percent: 0,
        error: undefined,
        notice: undefined,
      }));
      try {
        await bridge.updaterDownload();
      } catch (error) {
        setState((prev) => ({
          ...prev,
          phase: "error",
          error: getErrorMessage(error),
        }));
      }
      return;
    }

    if (isAndroid) {
      const meta = androidMetadataRef.current;
      if (!meta) {
        // Re-check first if metadata was cleared.
        setPromptOpen(true);
        await checkForUpdates();
        return;
      }

      setPromptOpen(true);
      setState((prev) => ({
        ...prev,
        phase: "downloading",
        percent: 0,
        error: undefined,
        notice: undefined,
      }));

      let listener: { remove: () => Promise<void> } | null = null;
      try {
        listener = await LytReaderNative.addListener(
          "downloadProgress",
          (event) => {
            const percent = Math.max(0, Math.min(100, Math.round(event.percent)));
            setState((prev) =>
              prev.phase === "downloading"
                ? { ...prev, percent }
                : prev,
            );
          },
        );

        await LytReaderNative.downloadApk({
          url: meta.url,
          fileName: `LytReader-${meta.version}.apk`,
          sha256: meta.sha256,
        });

        setState((prev) => ({
          ...prev,
          phase: "downloaded",
          percent: 100,
          error: undefined,
        }));
        setPromptOpen(true);
      } catch (error) {
        setState((prev) => ({
          ...prev,
          phase: "available",
          percent: undefined,
          error: getErrorMessage(error),
        }));
        setPromptOpen(true);
      } finally {
        if (listener) {
          try {
            await listener.remove();
          } catch {
            // Ignore listener teardown errors.
          }
        }
      }
    }
  }, [checkForUpdates]);

  const installUpdate = useCallback(async () => {
    if (isDesktop) {
      const bridge = getElectronBridge();
      if (!bridge) return;
      setState((prev) => ({
        ...prev,
        error: undefined,
        notice: "Restarting to install the update…",
      }));
      try {
        await bridge.updaterInstall();
      } catch (error) {
        setState((prev) => ({
          ...prev,
          error: getErrorMessage(error),
          notice: undefined,
        }));
      }
      return;
    }

    if (isAndroid) {
      try {
        const result = await LytReaderNative.installApk();
        if (result.launched) {
          pendingInstallPermissionRef.current = false;
          setState((prev) => ({
            ...prev,
            error: undefined,
            notice: "Android's install prompt is open. Confirm to update.",
          }));
        } else if (result.needsPermission) {
          pendingInstallPermissionRef.current = true;
          setState((prev) => ({
            ...prev,
            error: undefined,
            notice:
              "Allow LytReader to install unknown apps in Settings, then return and tap Install again.",
          }));
        }
      } catch (error) {
        setState((prev) => ({
          ...prev,
          error: getErrorMessage(error),
          notice: undefined,
        }));
      }
    }
  }, []);

  const dismissPrompt = useCallback(() => {
    setPromptOpen(false);
  }, []);

  // Initial version read + native updater subscriptions
  useEffect(() => {
    if (!isNative) return;
    void refreshCurrentVersion();

    if (isDesktop) {
      const bridge = getElectronBridge();
      if (!bridge) return;
      let unsub: (() => void) | null = null;
      void bridge.updaterGetState().then(applyDesktopState).catch(() => {});
      unsub = bridge.onUpdaterState(applyDesktopState);
      return () => {
        if (unsub) unsub();
      };
    }
  }, [applyDesktopState, refreshCurrentVersion]);

  // Automatic startup check (once)
  useEffect(() => {
    if (!isNative || autoCheckStartedRef.current) return;
    autoCheckStartedRef.current = true;
    const timer = setTimeout(() => {
      void checkForUpdates();
    }, 1200);
    return () => clearTimeout(timer);
  }, [checkForUpdates]);

  // Resume after granting "install unknown apps" permission: try launching installer.
  useEffect(() => {
    if (!isAndroid) return;
    return onAppActiveChange((isActive) => {
      if (!isActive || !pendingInstallPermissionRef.current) return;
      if (stateRef.current.phase !== "downloaded") return;
      void (async () => {
        try {
          const permission = await LytReaderNative.canInstallPackages();
          if (!permission.allowed) return;
          pendingInstallPermissionRef.current = false;
          const result = await LytReaderNative.installApk();
          if (result.launched) {
            setState((prev) => ({
              ...prev,
              error: undefined,
              notice: "Android's install prompt is open. Confirm to update.",
            }));
          }
        } catch {
          // Leave notice in place so the user can tap Install again.
        }
      })();
    });
  }, []);

  return {
    state,
    promptOpen,
    dismissPrompt,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
  };
}
