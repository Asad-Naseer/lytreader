import { APP_TARGET, APP_VERSION, isAndroid, isDesktop, isNative, isWeb } from "./target";
import { getElectronBridge } from "./electronBridge";
import { LytReaderNative } from "./nativePlugin";
import type { ShelfTheme } from "../theme";

export { APP_TARGET, APP_VERSION, isAndroid, isDesktop, isNative, isWeb };

export function setSelectionGestureExclusionRects(
  rects: Array<{ left: number; top: number; right: number; bottom: number }>,
): void {
  if (!isAndroid) return;
  void LytReaderNative.setSelectionGestureExclusion({
    rects,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  }).catch(() => {});
}

export interface SaveResult {
  saved: boolean;
  canceled?: boolean;
  message?: string;
}

export interface SaveImageResultInfo {
  saved: boolean;
  canceled?: boolean;
  message?: string;
}

export interface CopyImageResultInfo {
  copied: boolean;
  message?: string;
}

/* -------------------------------------------------------------------------- */
/* External links                                                             */
/* -------------------------------------------------------------------------- */

export async function openExternalUrl(
  url: string,
  theme: ShelfTheme = "dark",
): Promise<void> {
  if (isWeb) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  if (isDesktop) {
    const bridge = getElectronBridge();
    if (bridge) {
      await bridge.openExternal(url, theme);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  if (isAndroid) {
    await LytReaderNative.openBrowser({ url, theme });
  }
}

/* -------------------------------------------------------------------------- */
/* File helpers                                                               */
/* -------------------------------------------------------------------------- */

export function downloadBlobInBrowser(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/* -------------------------------------------------------------------------- */
/* Backup export                                                              */
/* -------------------------------------------------------------------------- */

export async function saveBackupFile(
  blob: Blob,
  fileName: string,
): Promise<SaveResult> {
  if (isWeb) {
    downloadBlobInBrowser(blob, fileName);
    return { saved: true };
  }

  if (isDesktop) {
    const bridge = getElectronBridge();
    if (!bridge) {
      downloadBlobInBrowser(blob, fileName);
      return { saved: true };
    }
    const data = await blob.arrayBuffer();
    const result = await bridge.saveFile({
      defaultName: fileName,
      data,
      mimeType: "application/json",
      filters: [{ name: "JSON backup", extensions: ["json"] }],
    });
    if (!result.saved || result.canceled) {
      return { saved: false, canceled: true };
    }
    return {
      saved: true,
      message: result.filePath ? `Backup saved to ${result.filePath}` : "Backup saved",
    };
  }

  // Android: save a copy in Documents and open the system share sheet.
  const { Directory, Filesystem } = await import("@capacitor/filesystem");
  const { Share } = await import("@capacitor/share");
  const base64 = await blobToBase64(blob);
  const portableName = fileName.replace(/[\\/:*?"<>|]/g, "_");

  let fileUri: string | null = null;
  let savedLocation = "";

  try {
    await Filesystem.writeFile({
      path: `LytReader/${portableName}`,
      data: base64,
      directory: Directory.Documents,
      recursive: true,
    });
    const uriResult = await Filesystem.getUri({
      path: `LytReader/${portableName}`,
      directory: Directory.Documents,
    });
    fileUri = uriResult.uri;
    savedLocation = `Documents/LytReader/${portableName}`;
  } catch (error) {
    console.warn("Saving backup to Documents failed, falling back to app storage:", error);
    await Filesystem.writeFile({
      path: portableName,
      data: base64,
      directory: Directory.Cache,
      recursive: true,
    });
    const uriResult = await Filesystem.getUri({
      path: portableName,
      directory: Directory.Cache,
    });
    fileUri = uriResult.uri;
    savedLocation = `app storage/${portableName}`;
  }

  try {
    if (fileUri) {
      await Share.share({
        title: "LytReader backup",
        text: `LytReader backup (${portableName})`,
        files: [fileUri],
        dialogTitle: "Share or save backup",
      });
    }
  } catch (error) {
    // User dismissing the share sheet is fine; the Documents copy still exists.
    console.warn("Share sheet was not completed:", error);
  }

  return { saved: true, message: `Backup saved to ${savedLocation}` };
}

/* -------------------------------------------------------------------------- */
/* Image save                                                                 */
/* -------------------------------------------------------------------------- */

export async function saveImageFile(
  blob: Blob,
  fileName: string,
  mimeType: string,
  folderName?: string,
): Promise<SaveImageResultInfo> {
  if (isWeb) {
    downloadBlobInBrowser(blob, fileName);
    return { saved: true, message: "Image downloaded" };
  }

  if (isDesktop) {
    const bridge = getElectronBridge();
    if (!bridge) {
      downloadBlobInBrowser(blob, fileName);
      return { saved: true };
    }
    const data = await blob.arrayBuffer();
    const result = await bridge.saveImage({
      fileName,
      folderName,
      data,
      mimeType,
    });
    if (!result.saved) {
      return { saved: false, canceled: true };
    }
    return {
      saved: true,
      message: result.filePath ? `Saved to ${result.filePath}` : "Image saved",
    };
  }

  const base64 = await blobToBase64(blob);
  const result = await LytReaderNative.saveImage({
    fileName: fileName.replace(/[\\/:*?"<>|]/g, "_"),
    folderName,
    mimeType,
    data: base64,
  });
  return { saved: true, message: `Saved to ${result.location}` };
}

async function normalizePngForClipboard(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not decode the image."));
      img.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error("Could not read the image dimensions.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not prepare the image for copying.");
    }
    context.drawImage(img, 0, 0, width, height);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("Could not encode the image."));
      }, "image/png");
    });
    return png;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function copyImageToClipboard(
  blob: Blob,
): Promise<CopyImageResultInfo> {
  const pngBlob = await normalizePngForClipboard(blob);

  if (isWeb) {
    if (
      typeof ClipboardItem === "undefined" ||
      !navigator.clipboard ||
      typeof navigator.clipboard.write !== "function"
    ) {
      throw new Error("Copying images is not supported in this browser.");
    }
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": pngBlob }),
      ]);
    } catch (error) {
      console.warn("Clipboard image write failed:", error);
      throw new Error("Could not copy image. Check clipboard permissions and try again.");
    }
    return { copied: true, message: "Image copied to clipboard" };
  }

  if (isDesktop) {
    const bridge = getElectronBridge();
    if (!bridge) {
      throw new Error("Copying images is unavailable in this build.");
    }
    const data = await pngBlob.arrayBuffer();
    const result = await bridge.copyImage({ data, mimeType: "image/png" });
    if (!result.copied) {
      throw new Error(result.error || "Could not copy image to clipboard.");
    }
    return { copied: true, message: "Image copied to clipboard" };
  }

  const base64 = await blobToBase64(pngBlob);
  await LytReaderNative.copyImage({ mimeType: "image/png", data: base64 });
  return { copied: true, message: "Image copied to clipboard" };
}

/* -------------------------------------------------------------------------- */
/* App info / lifecycle                                                       */
/* -------------------------------------------------------------------------- */

export interface AppVersionInfo {
  version: string;
  build?: string;
  platform: string;
}

export async function getAppVersionInfo(): Promise<AppVersionInfo> {
  if (isDesktop) {
    const bridge = getElectronBridge();
    if (bridge) {
      const info = await bridge.getAppInfo();
      return { version: info.version, platform: info.platform };
    }
  }
  if (isAndroid) {
    const { App } = await import("@capacitor/app");
    const info = await App.getInfo();
    return { version: info.version, build: info.build, platform: "android" };
  }
  return { version: APP_VERSION, platform: APP_TARGET };
}

export async function exitNativeApp(): Promise<void> {
  if (!isAndroid) return;
  const { App } = await import("@capacitor/app");
  await App.exitApp();
}

export async function getNativeLaunchUrl(): Promise<string | null> {
  if (!isAndroid) return null;
  try {
    const { App } = await import("@capacitor/app");
    const launch = await App.getLaunchUrl();
    return launch?.url ?? null;
  } catch {
    return null;
  }
}

export function onOpenUrl(handler: (url: string) => void): () => void {
  if (!isAndroid) return () => {};
  let removed = false;
  let handle: { remove: () => Promise<void> } | null = null;

  void import("@capacitor/app").then(async ({ App }) => {
    const listener = await App.addListener("appUrlOpen", (event) => {
      if (event.url) handler(event.url);
    });
    if (removed) {
      void listener.remove();
    } else {
      handle = listener;
    }
  });

  return () => {
    removed = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}

export function onAppActiveChange(
  handler: (isActive: boolean) => void,
): () => void {
  if (!isAndroid) return () => {};
  let removed = false;
  let handle: { remove: () => Promise<void> } | null = null;

  void import("@capacitor/app").then(async ({ App }) => {
    const listener = await App.addListener("appStateChange", (event) => {
      handler(event.isActive);
    });
    if (removed) {
      void listener.remove();
    } else {
      handle = listener;
    }
  });

  return () => {
    removed = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}

/* -------------------------------------------------------------------------- */
/* Back button / Escape handling                                              */
/* -------------------------------------------------------------------------- */

const backHandlerStack: Array<() => boolean> = [];
let rootBackHandler: (() => void) | null = null;
let backListenerStarted = false;
let escapeListenerStarted = false;

/** Run the topmost registered modal/menu handler. Returns true if consumed. */
export function dispatchBackHandler(): boolean {
  for (let i = backHandlerStack.length - 1; i >= 0; i--) {
    const handler = backHandlerStack[i];
    if (handler && handler()) return true;
  }
  return false;
}

function ensureGlobalEscapeListener(): void {
  if (escapeListenerStarted || typeof window === "undefined") return;
  escapeListenerStarted = true;
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || event.repeat) return;
      if (!dispatchBackHandler()) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    },
    true,
  );
}

/** Register a modal/menu back handler. Return true to consume the back press. */
export function registerBackHandler(handler: () => boolean): () => void {
  ensureGlobalEscapeListener();
  backHandlerStack.push(handler);
  return () => {
    const index = backHandlerStack.lastIndexOf(handler);
    if (index >= 0) backHandlerStack.splice(index, 1);
  };
}

export function setRootBackHandler(handler: (() => void) | null): void {
  if (!isAndroid) return;
  rootBackHandler = handler;
}

function ensureBackButtonListener(): void {
  if (!isAndroid || backListenerStarted) return;
  backListenerStarted = true;

  void import("@capacitor/app").then(({ App }) => {
    void App.addListener("backButton", () => {
      if (dispatchBackHandler()) return;
      if (rootBackHandler) {
        rootBackHandler();
        return;
      }
      void App.exitApp();
    });
  });
}

export async function applySystemBarsTheme(options: {
  isLight: boolean;
  backgroundColor: string;
}): Promise<void> {
  if (!isAndroid) return;
  try {
    const { SystemBars, SystemBarsStyle } = await import("@capacitor/core");
    await SystemBars.setStyle({
      style: options.isLight ? SystemBarsStyle.Light : SystemBarsStyle.Dark,
    });
  } catch {
    // Best-effort system bar theming.
  }
  try {
    await LytReaderNative.setSystemBarsTheme({
      isLight: options.isLight,
      backgroundColor: options.backgroundColor,
    });
  } catch {
    // Best-effort native window background sync.
  }
}

let nativePlatformInitialized = false;

export function initNativePlatform(): void {
  if (!isNative || nativePlatformInitialized) return;
  nativePlatformInitialized = true;
  if (isAndroid) {
    ensureBackButtonListener();
  }
}
