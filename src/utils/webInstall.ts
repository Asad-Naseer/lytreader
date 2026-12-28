import { isWeb } from "../platform";

export type WebInstallTarget = "linux" | "android";

const RELEASES_LATEST_PAGE =
  "https://github.com/Asad-Naseer/lytreader/releases/latest";
const RELEASES_LATEST_API =
  "https://api.github.com/repos/Asad-Naseer/lytreader/releases/latest";

export const detectWebInstallTarget = (): WebInstallTarget | null => {
  if (!isWeb || typeof navigator === "undefined") return null;
  const userAgent = navigator.userAgent ?? "";
  if (/Android/i.test(userAgent)) return "android";
  if (/Linux/i.test(userAgent) && !/Android|CrOS/i.test(userAgent)) {
    return "linux";
  }
  return null;
};

export const getWebInstallLabel = (target: WebInstallTarget): string =>
  target === "android" ? "Install Android App" : "Install Linux App";

export const getWebInstallTitle = (target: WebInstallTarget): string =>
  target === "android"
    ? "Install LytReader for Android"
    : "Install LytReader for Linux";

export const getWebInstallDescription = (target: WebInstallTarget): string =>
  target === "android"
    ? "Get the native Android app (APK) for a full-screen app experience. The latest APK downloads from GitHub."
    : "Get the native Linux desktop app (AppImage) for a native window experience. The latest AppImage downloads from GitHub.";

const triggerDownload = (url: string) => {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
};

const openReleasePage = () => {
  window.location.assign(RELEASES_LATEST_PAGE);
};

export async function downloadWebNativeApp(
  target: WebInstallTarget,
): Promise<{ downloaded: boolean; fallback: boolean }> {
  if (!isWeb) return { downloaded: false, fallback: false };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(RELEASES_LATEST_API, {
      headers: {
        Accept: "application/vnd.github+json",
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`GitHub release lookup failed: ${response.status}`);
    }
    const data = (await response.json()) as {
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const asset =
      target === "android"
        ? assets.find(
            (item) =>
              typeof item.name === "string" &&
              /\.apk$/i.test(item.name) &&
              typeof item.browser_download_url === "string",
          ) ??
          assets.find(
            (item) =>
              typeof item.name === "string" &&
              item.name.toLowerCase().includes("android") &&
              typeof item.browser_download_url === "string" &&
              /\.apk$/i.test(item.name),
          )
        : assets.find(
            (item) =>
              typeof item.name === "string" &&
              /x86_64\.AppImage$/i.test(item.name) &&
              typeof item.browser_download_url === "string",
          ) ??
          assets.find(
            (item) =>
              typeof item.name === "string" &&
              /\.AppImage$/i.test(item.name) &&
              typeof item.browser_download_url === "string",
          );
    if (!asset?.browser_download_url) {
      throw new Error(`No ${target} asset found in latest release`);
    }
    triggerDownload(asset.browser_download_url);
    return { downloaded: true, fallback: false };
  } catch {
    openReleasePage();
    return { downloaded: false, fallback: true };
  } finally {
    clearTimeout(timeout);
  }
}
