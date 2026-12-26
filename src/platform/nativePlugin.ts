import { registerPlugin } from "@capacitor/core";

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

export interface OpenBrowserOptions {
  url: string;
  theme: "dark" | "soft-dark" | "light";
  /** "auth" keeps OAuth in Chrome Custom Tabs; "web" uses the themed in-app WebView. */
  mode?: "web" | "auth";
}

export interface LytReaderNativePlugin {
  saveImage(options: SaveImageOptions): Promise<SaveImageResult>;
  copyImage(options: CopyImageOptions): Promise<CopyImageResult>;
  openBrowser(options: OpenBrowserOptions): Promise<void>;
  closeBrowser(): Promise<void>;
  fetchJson(options: FetchJsonOptions): Promise<Record<string, unknown>>;
  downloadApk(options: DownloadApkOptions): Promise<DownloadApkResult>;
  installApk(): Promise<InstallApkResult>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  addListener(
    eventName: "downloadProgress",
    listener: (event: DownloadProgressEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export const LytReaderNative = registerPlugin<LytReaderNativePlugin>(
  "LytReaderNative",
);
