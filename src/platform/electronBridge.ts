import type { ShelfTheme } from "../theme";
import type {
  DictionaryProgress,
  DictionaryStoredMeta,
} from "../dictionary/types";

export type NativeUpdaterPhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "error"
  | "unsupported";

export interface NativeUpdaterState {
  phase: NativeUpdaterPhase;
  version?: string;
  releaseNotes?: string;
  percent?: number;
  error?: string;
  isPackaged?: boolean;
}

export interface SaveFilePayload {
  defaultName: string;
  data: ArrayBuffer;
  mimeType?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveFileResult {
  saved: boolean;
  canceled?: boolean;
  filePath?: string;
}

export interface SaveImagePayload {
  fileName: string;
  folderName?: string;
  data: ArrayBuffer;
  mimeType: string;
}

export interface SaveImageFileResult {
  saved: boolean;
  filePath?: string;
}

export interface CopyImagePayload {
  data: ArrayBuffer;
  mimeType: string;
}

export interface CopyImageFileResult {
  copied: boolean;
  error?: string;
}

export interface ElectronAppInfo {
  version: string;
  platform: string;
  isPackaged: boolean;
}

export interface DropboxLoopbackResult {
  callbackUrl?: string;
  canceled?: boolean;
  error?: string;
}

export interface InAppBrowserState {
  open: boolean;
  title?: string;
}

export interface ElectronBridge {
  openExternal(url: string, theme?: ShelfTheme): Promise<void>;
  setTheme(theme: ShelfTheme): Promise<{ theme: string }>;
  saveFile(payload: SaveFilePayload): Promise<SaveFileResult>;
  saveImage(payload: SaveImagePayload): Promise<SaveImageFileResult>;
  copyImage(payload: CopyImagePayload): Promise<CopyImageFileResult>;
  startDropboxAuth(authUrl: string): Promise<DropboxLoopbackResult>;
  closeInAppBrowser(): Promise<{ closed: boolean }>;
  onInAppBrowserState(
    callback: (state: InAppBrowserState) => void,
  ): () => void;
  getAppInfo(): Promise<ElectronAppInfo>;
  dictionaryStatus(): Promise<{
    installed: boolean;
    meta?: DictionaryStoredMeta;
  }>;
  dictionaryDownload(payload: {
    url: string;
    version: string;
    sha256: string;
    size: number;
  }): Promise<DictionaryStoredMeta>;
  dictionaryReadRange(payload: {
    offset: number;
    length: number;
  }): Promise<ArrayBuffer>;
  dictionaryDelete(): Promise<void>;
  onDictionaryProgress(
    callback: (progress: DictionaryProgress) => void,
  ): () => void;
  updaterGetState(): Promise<NativeUpdaterState>;
  updaterCheck(): Promise<NativeUpdaterState>;
  updaterDownload(): Promise<void>;
  updaterInstall(): Promise<void>;
  onUpdaterState(callback: (state: NativeUpdaterState) => void): () => void;
}

declare global {
  interface Window {
    lytreader?: ElectronBridge;
  }
}

export const getElectronBridge = (): ElectronBridge | undefined => {
  if (typeof window === "undefined") return undefined;
  return window.lytreader;
};
