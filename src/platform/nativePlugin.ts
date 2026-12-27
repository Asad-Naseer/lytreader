import { registerPlugin } from "@capacitor/core";
import type { ShelfTheme } from "../theme";

export interface SaveImageOptions {
  fileName: string;
  folderName?: string;
  mimeType: string;
  /** Raw base64 (no data: URL prefix). */
  data: string;
}

export interface SaveImageResult {
  uri: string;
  location: string;
}

export interface CopyImageOptions {
  mimeType: string;
  /** Raw base64 (no data: URL prefix). */
  data: string;
}

export interface CopyImageResult {
  copied: boolean;
}

export interface FetchJsonOptions {
  url: string;
}

export interface DownloadApkOptions {
  url: string;
  fileName: string;
  sha256: string;
}

export interface DownloadApkResult {
  filePath: string;
  fileName: string;
}

export interface InstallApkResult {
  launched: boolean;
  needsPermission?: boolean;
}

export interface DownloadProgressEvent {
  loaded: number;
  total: number;
  percent: number;
}

export interface DictionaryStatusResult {
  installed: boolean;
  version?: string;
  size?: number;
  sha256?: string;
  installedAt?: number;
}

export interface DownloadDictionaryOptions {
  url: string;
  version: string;
  sha256: string;
  size: number;
}

export interface ReadDictionaryRangeOptions {
  offset: number;
  length: number;
}

export interface OpenBrowserOptions {
  url: string;
  theme: ShelfTheme;
  /** "auth" keeps OAuth in Chrome Custom Tabs; "web" uses the themed in-app WebView. */
  mode?: "web" | "auth";
}

export interface GestureExclusionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LytReaderNativePlugin {
  saveImage(options: SaveImageOptions): Promise<SaveImageResult>;
  copyImage(options: CopyImageOptions): Promise<CopyImageResult>;
  openBrowser(options: OpenBrowserOptions): Promise<void>;
  closeBrowser(): Promise<void>;
  setSystemBarsTheme(options: {
    isLight: boolean;
    backgroundColor: string;
  }): Promise<void>;
  setSelectionGestureExclusion(options: {
    rects: GestureExclusionRect[];
    viewportWidth: number;
    viewportHeight: number;
  }): Promise<void>;
  fetchJson(options: FetchJsonOptions): Promise<Record<string, unknown>>;
  downloadApk(options: DownloadApkOptions): Promise<DownloadApkResult>;
  installApk(): Promise<InstallApkResult>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  dictionaryStatus(): Promise<DictionaryStatusResult>;
  downloadDictionary(
    options: DownloadDictionaryOptions,
  ): Promise<DictionaryStatusResult>;
  readDictionaryRange(
    options: ReadDictionaryRangeOptions,
  ): Promise<{ data: string }>;
  removeDictionary(): Promise<DictionaryStatusResult>;
  addListener(
    eventName: "downloadProgress" | "dictionaryProgress",
    listener: (event: DownloadProgressEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export const LytReaderNative = registerPlugin<LytReaderNativePlugin>(
  "LytReaderNative",
);
