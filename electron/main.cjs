const {
  app,
  BrowserWindow,
  Menu,
  ClipboardItem,
  WebContentsView,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  screen,
  session,
  shell,
} = require("electron");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { autoUpdater } = require("electron-updater");
const { normalizeReleaseNotes } = require("./releaseNotes.cjs");

const APP_SCHEME = "app";
const APP_HOST = "lytreader";
const DROPBOX_CALLBACK_PORT = 53682;
const DROPBOX_REDIRECT_URI = `http://127.0.0.1:${DROPBOX_CALLBACK_PORT}/callback`;
const IN_APP_BROWSER_PARTITION = "persist:lytreader-in-app-browser";
const IN_APP_BROWSER_HEADER_HEIGHT = 56;
const IN_APP_BROWSER_STATE_CHANNEL = "in-app-browser:state";

app.setName("LytReader");

// Chromium's Wayland color management renders dark surfaces washed out on KDE
// Plasma (e.g. #1c1c1c appears as #222222). Keep SDR colors accurate by default.
if (process.platform === "linux") {
  const WAYLAND_COLOR_MANAGER_FEATURE = "WaylandWpColorManagerV1";
  const disabledFeatures = app.commandLine
    .getSwitchValue("disable-features")
    .split(",")
    .map((feature) => feature.trim())
    .filter(Boolean);
  if (!disabledFeatures.includes(WAYLAND_COLOR_MANAGER_FEATURE)) {
    disabledFeatures.push(WAYLAND_COLOR_MANAGER_FEATURE);
    app.commandLine.appendSwitch(
      "disable-features",
      disabledFeatures.join(","),
    );
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
]);

const isDev = !app.isPackaged;
const webDistDir = path.join(__dirname, "..", "dist-desktop");
const preloadPath = path.join(__dirname, "preload.cjs");
const windowStatePath = () => path.join(app.getPath("userData"), "window-state.json");
const uiScalePath = () => path.join(app.getPath("userData"), "ui-scale.json");

const UI_SCALE_MIN = 0.75;
const UI_SCALE_MAX = 2;
const UI_SCALE_STEP = 0.1;
let uiScale = 1;

let mainWindow = null;
let appTheme = "dark";
let activeDropboxAuth = null;

const LIGHT_SHELF_THEMES = new Set([
  "light",
  "sakura-light",
  "christmas-light",
  "catppuccin-latte",
]);
const DARK_SHELF_THEMES = new Set([
  "dark",
  "soft-dark",
  "sakura-dark",
  "christmas-dark",
  "catppuccin-mocha",
  "blood-dark",
]);
const SHELF_THEME_BROWSER_BACKGROUNDS = {
  light: "#fbf5e6",
  dark: "#1c1c1c",
  "soft-dark": "#1c1c1c",
  "sakura-light": "#fff4f8",
  "sakura-dark": "#20131c",
  "christmas-light": "#f4faf2",
  "christmas-dark": "#142019",
  "catppuccin-latte": "#eff1f5",
  "catppuccin-mocha": "#1e1e2e",
  "blood-dark": "#0e0c0d",
};
const isShelfTheme = (theme) =>
  typeof theme === "string" &&
  (LIGHT_SHELF_THEMES.has(theme) || DARK_SHELF_THEMES.has(theme));
const isLightShelfTheme = (theme) => LIGHT_SHELF_THEMES.has(theme);
let activeInAppBrowserView = null;
let inAppBrowserSession = null;

const getInAppBrowserSession = () => {
  if (!inAppBrowserSession) {
    inAppBrowserSession = session.fromPartition(IN_APP_BROWSER_PARTITION);
    inAppBrowserSession.webRequest.onBeforeSendHeaders(
      { urls: ["http://*/*", "https://*/*"] },
      (details, callback) => {
        const headers = { ...(details.requestHeaders || {}) };
        const existing = Object.keys(headers).find(
          (key) => key.toLowerCase() === "sec-ch-prefers-color-scheme",
        );
        const headerName = existing || "Sec-CH-Prefers-Color-Scheme";
        headers[headerName] = isLightShelfTheme(appTheme) ? "light" : "dark";
        callback({ requestHeaders: headers });
      },
    );
  }
  return inAppBrowserSession;
};

const isInAppBrowserContents = (contents) => {
  try {
    return contents.session === getInAppBrowserSession();
  } catch {
    return false;
  }
};

const getInAppBrowserTheme = () => {
  const isLight = isLightShelfTheme(appTheme);
  return {
    isLight,
    backgroundColor:
      SHELF_THEME_BROWSER_BACKGROUNDS[appTheme] ??
      (isLight ? "#fbf5e6" : "#1c1c1c"),
  };
};

const applyInAppBrowserTheme = () => {
  const { isLight, backgroundColor } = getInAppBrowserTheme();
  nativeTheme.themeSource = isLight ? "light" : "dark";
  const entry = activeInAppBrowserView;
  if (!entry) return;
  try {
    entry.view.setBackgroundColor(backgroundColor);
  } catch {
    // Optional on older Electron builds
  }
  for (const popup of entry.popups) {
    try {
      if (!popup.isDestroyed()) popup.setBackgroundColor(backgroundColor);
    } catch {
      // Ignore popup theme update failures
    }
  }
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

const registerAppProtocol = () => {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const requestUrl = new URL(request.url);
      if (requestUrl.hostname !== APP_HOST) {
        return new Response("Not found", { status: 404 });
      }

      let pathname;
      try {
        pathname = decodeURIComponent(requestUrl.pathname);
      } catch {
        return new Response("Bad request", { status: 400 });
      }

      if (pathname === "/" || pathname === "") {
        pathname = "/index.html";
      }

      const relative = pathname.replace(/^\/+/, "");
      const candidate = path.resolve(webDistDir, relative);
      const rootWithSep = path.resolve(webDistDir) + path.sep;

      let filePath = candidate;
      if (!filePath.startsWith(rootWithSep) && filePath !== path.resolve(webDistDir)) {
        return new Response("Forbidden", { status: 403 });
      }

      let stat = null;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        stat = null;
      }

      if (!stat || !stat.isFile()) {
        // SPA fallback for extensionless paths.
        if (!path.extname(relative)) {
          filePath = path.join(webDistDir, "index.html");
        } else {
          return new Response("Not found", { status: 404 });
        }
      }

      const data = await fsp.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      return new Response(data, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
        },
      });
    } catch (error) {
      console.error("app:// protocol error:", error);
      return new Response("Internal error", { status: 500 });
    }
  });
};

/* -------------------------------------------------------------------------- */
/* Window state                                                               */
/* -------------------------------------------------------------------------- */

const readWindowState = () => {
  try {
    const raw = fs.readFileSync(windowStatePath(), "utf8");
    const data = JSON.parse(raw);
    if (
      data &&
      Number.isFinite(data.width) &&
      Number.isFinite(data.height) &&
      data.width >= 700 &&
      data.height >= 500
    ) {
      return {
        x: Number.isFinite(data.x) ? data.x : undefined,
        y: Number.isFinite(data.y) ? data.y : undefined,
        width: data.width,
        height: data.height,
        isMaximized: Boolean(data.isMaximized),
      };
    }
  } catch {
    // No saved state yet.
  }
  return { width: 1280, height: 860, isMaximized: false };
};

const isVisibleOnSomeDisplay = (bounds) => {
  if (bounds.x === undefined || bounds.y === undefined) return true;
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      bounds.x < area.x + area.width - 80 &&
      bounds.x + 200 > area.x &&
      bounds.y < area.y + area.height - 80 &&
      bounds.y + 100 > area.y
    );
  });
};

const saveWindowState = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const isMaximized = mainWindow.isMaximized();
    const bounds = mainWindow.getNormalBounds();
    fs.mkdirSync(path.dirname(windowStatePath()), { recursive: true });
    fs.writeFileSync(
      windowStatePath(),
      JSON.stringify(
        {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          isMaximized,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.warn("Could not save window state:", error);
  }
};

/* -------------------------------------------------------------------------- */
/* UI scale                                                                   */
/* -------------------------------------------------------------------------- */

const clampUiScale = (value) =>
  Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(value * 100) / 100));

const readUiScale = () => {
  try {
    const raw = fs.readFileSync(uiScalePath(), "utf8");
    const data = JSON.parse(raw);
    const value = typeof data === "number" ? data : Number(data?.scale);
    if (Number.isFinite(value)) return clampUiScale(value);
  } catch {
    // No saved UI scale yet.
  }
  return 1;
};

const saveUiScale = () => {
  try {
    fs.mkdirSync(path.dirname(uiScalePath()), { recursive: true });
    fs.writeFileSync(uiScalePath(), JSON.stringify({ scale: uiScale }, null, 2));
  } catch (error) {
    console.warn("Could not save UI scale:", error);
  }
};

const applyUiScale = (contents) => {
  if (!contents || contents.isDestroyed()) return;
  try {
    contents.setZoomFactor(uiScale);
  } catch (error) {
    console.warn("Could not apply UI scale:", error);
  }
};

const setUiScale = (value) => {
  const next = clampUiScale(value);
  if (next === uiScale) return;
  uiScale = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    applyUiScale(mainWindow.webContents);
  }
  layoutInAppBrowserView();
  saveUiScale();
};

/* -------------------------------------------------------------------------- */
/* Updater                                                                    */
/* -------------------------------------------------------------------------- */

let updaterState = {
  phase: app.isPackaged ? "idle" : "unsupported",
  isPackaged: app.isPackaged,
};
let updaterCheckPromise = null;

const broadcastUpdaterState = () => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send("updater:state", updaterState);
    }
  }
};

const setUpdaterState = (patch) => {
  updaterState = { ...updaterState, ...patch, isPackaged: app.isPackaged };
  broadcastUpdaterState();
};

const setupAutoUpdater = () => {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = console;

  const feedOverride = process.env.LYTREADER_UPDATE_URL;
  if (feedOverride) {
    try {
      autoUpdater.setFeedURL({ provider: "generic", url: feedOverride });
      console.log("[updater] Using override feed:", feedOverride);
    } catch (error) {
      console.warn("[updater] Could not set override feed:", error);
    }
  }

  autoUpdater.on("checking-for-update", () => {
    setUpdaterState({
      phase: "checking",
      error: undefined,
      percent: undefined,
    });
  });

  autoUpdater.on("update-available", (info) => {
    setUpdaterState({
      phase: "available",
      version: info?.version,
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      percent: undefined,
      error: undefined,
    });
  });

  autoUpdater.on("update-not-available", () => {
    setUpdaterState({
      phase: "up-to-date",
      version: undefined,
      releaseNotes: undefined,
      percent: undefined,
      error: undefined,
    });
  });

  autoUpdater.on("download-progress", (progress) => {
    const percent = Math.max(
      0,
      Math.min(100, Math.round(Number(progress?.percent) || 0)),
    );
    setUpdaterState({ phase: "downloading", percent, error: undefined });
  });

  autoUpdater.on("update-downloaded", (info) => {
    setUpdaterState({
      phase: "downloaded",
      version: info?.version ?? updaterState.version,
      releaseNotes:
        normalizeReleaseNotes(info?.releaseNotes) ?? updaterState.releaseNotes,
      percent: 100,
      error: undefined,
    });
  });

  autoUpdater.on("error", (error) => {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Update failed.";
    console.error("[updater] error:", message);
    setUpdaterState({ phase: "error", error: message, percent: undefined });
  });
};

const runUpdaterCheck = async () => {
  if (!app.isPackaged) {
    return { ...updaterState, phase: "unsupported", isPackaged: false };
  }
  if (updaterCheckPromise) return updaterCheckPromise;

  updaterCheckPromise = (async () => {
    try {
      setUpdaterState({
        phase: "checking",
        error: undefined,
        percent: undefined,
      });
      await autoUpdater.checkForUpdates();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not check for updates.";
      console.error("[updater] check failed:", message);
      setUpdaterState({ phase: "error", error: message });
    }
    return updaterState;
  })();

  try {
    return await updaterCheckPromise;
  } finally {
    updaterCheckPromise = null;
  }
};

/* -------------------------------------------------------------------------- */
/* Dropbox loopback OAuth                                                     */
/* -------------------------------------------------------------------------- */

const callbackHtml = () => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>LytReader - Dropbox</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #121212; color: #fff7e6; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .card { max-width: 420px; margin: 24px; padding: 28px; background: #1e1e1e; border: 2px solid #fff7e6; border-radius: 6px; box-shadow: 5px 5px 0 0 #ffd23f; }
  .mark { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; background: #ffd23f; color: #14120e; border: 2px solid #fff7e6; border-radius: 4px; font-weight: 800; margin-bottom: 14px; }
  h1 { font-size: 20px; margin: 0 0 10px; }
  p { margin: 0; line-height: 1.55; color: #d8cfbe; font-size: 14px; }
</style>
</head>
<body>
  <div class="card">
    <div class="mark">L</div>
    <h1>Dropbox connection complete</h1>
    <p>You can close this tab and return to LytReader.</p>
  </div>
  <script>setTimeout(function () { try { window.close(); } catch (e) {} }, 900);</script>
</body>
</html>`;

const cancelActiveDropboxAuth = () => {
  if (!activeDropboxAuth) return;
  const current = activeDropboxAuth;
  activeDropboxAuth = null;
  current.cancel();
};

const sendInAppBrowserState = (open, title = "Browser") => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send(IN_APP_BROWSER_STATE_CHANNEL, {
    open,
    title,
  });
};

const layoutInAppBrowserView = () => {
  if (!activeInAppBrowserView || !mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getContentSize();
  const headerHeight = Math.round(IN_APP_BROWSER_HEADER_HEIGHT * uiScale);
  activeInAppBrowserView.view.setBounds({
    x: 0,
    y: headerHeight,
    width,
    height: Math.max(0, height - headerHeight),
  });
};

const destroyInAppBrowserView = () => {
  const entry = activeInAppBrowserView;
  if (!entry) return;
  activeInAppBrowserView = null;
  for (const popup of entry.popups) {
    try {
      if (!popup.isDestroyed()) popup.destroy();
    } catch {
      // Ignore popup teardown failures
    }
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.contentView.removeChildView(entry.view);
    }
  } catch {
    // View may already be detached
  }
  try {
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  } catch {
    // Ignore WebContents teardown failures
  }
  sendInAppBrowserState(false);
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
      mainWindow.webContents.focus();
    }
  } catch {
    // Ignore focus restoration failures
  }
};

const closeActiveInAppBrowser = () => {
  if (activeDropboxAuth) {
    cancelActiveDropboxAuth();
  } else {
    destroyInAppBrowserView();
  }
};

const handleInAppBrowserInput = (event, input) => {
  if (input.type !== "keyDown" || input.key !== "Escape") return;
  event.preventDefault();
  closeActiveInAppBrowser();
};

const openInAppBrowserView = (url, options = {}) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error("LytReader window is not available.");
  }

  const { title = "Browser", onFail = null } = options;
  destroyInAppBrowserView();

  const { backgroundColor } = getInAppBrowserTheme();
  nativeTheme.themeSource = isLightShelfTheme(appTheme) ? "light" : "dark";

  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      partition: IN_APP_BROWSER_PARTITION,
    },
  });
  try {
    view.setBackgroundColor(backgroundColor);
  } catch {
    // Optional on older Electron builds
  }

  const popups = [];
  const entry = {
    view,
    popups,
    title,
  };
  activeInAppBrowserView = entry;

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: mainWindow || undefined,
          autoHideMenuBar: true,
          backgroundColor,
          width: 560,
          height: 760,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition: IN_APP_BROWSER_PARTITION,
          },
        },
      };
    }
    if (/^mailto:/i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  view.webContents.on("before-input-event", handleInAppBrowserInput);

  view.webContents.on("did-create-window", (window) => {
    popups.push(window);
    try {
      window.setBackgroundColor(backgroundColor);
    } catch {
      // Optional on older Electron builds
    }
    window.webContents.on("before-input-event", handleInAppBrowserInput);
    window.on("closed", () => {
      const index = popups.indexOf(window);
      if (index >= 0) popups.splice(index, 1);
    });
  });

  view.webContents.on("page-title-updated", (_event, pageTitle) => {
    if (activeInAppBrowserView !== entry) return;
    entry.title = pageTitle || title;
    sendInAppBrowserState(true, entry.title);
  });

  view.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      if (activeInAppBrowserView !== entry) return;
      if (onFail) {
        onFail(errorDescription || "Could not load page.");
      } else {
        destroyInAppBrowserView();
      }
    },
  );

  view.webContents.on("render-process-gone", () => {
    if (activeInAppBrowserView !== entry) return;
    if (onFail) {
      onFail("Browser window closed unexpectedly.");
    } else {
      destroyInAppBrowserView();
    }
  });

  try {
    mainWindow.contentView.addChildView(view);
  } catch (error) {
    activeInAppBrowserView = null;
    try {
      view.webContents.close();
    } catch {
      // Ignore cleanup failures
    }
    throw error;
  }

  layoutInAppBrowserView();
  sendInAppBrowserState(true, title);
  void view.webContents.loadURL(url).catch(() => {
    // Load failures are reported through did-fail-load.
  });
};

const startDropboxLoopback = (authUrl) =>
  new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      destroyInAppBrowserView();
      try {
        server.close();
      } catch {
        // Ignore close failures
      }
      if (activeDropboxAuth === record) {
        activeDropboxAuth = null;
      }
      resolve(result);
    };

    const server = http.createServer((req, res) => {
      try {
        const callbackUrl = new URL(req.url || "/", DROPBOX_REDIRECT_URI);
        if (callbackUrl.pathname !== "/callback") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(callbackHtml());
        finish({ callbackUrl: callbackUrl.toString() });
      } catch (error) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad request");
        finish({ error: error instanceof Error ? error.message : "Bad callback" });
      }
    });

    const record = {
      cancel: () => finish({ canceled: true }),
    };
    activeDropboxAuth = record;

    server.on("error", (error) => {
      finish({ error: error.message || "Could not start local callback server." });
    });

    server.listen(DROPBOX_CALLBACK_PORT, "127.0.0.1", () => {
      try {
        openInAppBrowserView(authUrl, {
          title: "Sign in to Dropbox",
          onFail: (message) => finish({ error: message }),
        });
      } catch (error) {
        finish({
          error:
            error instanceof Error ? error.message : "Could not open Dropbox login.",
        });
      }
    });

    timer = setTimeout(() => {
      finish({ canceled: true });
    }, 5 * 60 * 1000);
  });

/* -------------------------------------------------------------------------- */
/* Offline dictionary                                                         */
/* -------------------------------------------------------------------------- */

const dictionaryDir = () => path.join(app.getPath("userData"), "dictionary");
const dictionaryPackPath = () => path.join(dictionaryDir(), "pack.bin");
const dictionaryMetaPath = () => path.join(dictionaryDir(), "meta.json");
let dictionaryDownloadInFlight = false;

const isStoredDictionaryMeta = (value) =>
  Boolean(
    value &&
      typeof value === "object" &&
      typeof value.version === "string" &&
      typeof value.size === "number" &&
      typeof value.sha256 === "string" &&
      typeof value.installedAt === "number",
  );

const readDictionaryMeta = async () => {
  try {
    const raw = await fsp.readFile(dictionaryMetaPath(), "utf8");
    const meta = JSON.parse(raw);
    if (!isStoredDictionaryMeta(meta)) return null;
    const stat = await fsp.stat(dictionaryPackPath());
    if (!stat.isFile() || stat.size !== meta.size) return null;
    return meta;
  } catch {
    return null;
  }
};

/* -------------------------------------------------------------------------- */
/* IPC                                                                        */
/* -------------------------------------------------------------------------- */

const registerIpcHandlers = () => {
  ipcMain.handle("app:get-info", () => ({
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
  }));

  ipcMain.handle("app:open-external", async (_event, rawUrl, theme) => {
    if (typeof rawUrl !== "string") throw new Error("Invalid URL.");
    if (isShelfTheme(theme)) {
      appTheme = theme;
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("Invalid URL.");
    }
    if (!["https:", "http:", "mailto:"].includes(parsed.protocol)) {
      throw new Error("Unsupported URL protocol.");
    }
    if (parsed.protocol === "mailto:") {
      await shell.openExternal(parsed.toString());
      return;
    }
    cancelActiveDropboxAuth();
    openInAppBrowserView(parsed.toString(), {
      title: parsed.hostname || "Browser",
    });
  });

  const toBuffer = (rawData) => {
    if (rawData instanceof ArrayBuffer) {
      return Buffer.from(rawData);
    }
    if (ArrayBuffer.isView(rawData)) {
      return Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength);
    }
    if (Array.isArray(rawData)) {
      return Buffer.from(rawData);
    }
    throw new Error("Invalid file data.");
  };

  ipcMain.handle("app:save-image", async (_event, payload) => {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid save request.");
    }
    const rawName = path.basename(String(payload.fileName || "image.png"));
    const safeName = rawName.replace(/[\\/:*?"<>|]/g, "_") || "image.png";
    const rawFolder = typeof payload.folderName === "string" ? payload.folderName : "";
    const safeFolder = rawFolder
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\u0000-\u001f]/g, "")
      .trim()
      .slice(0, 120);
    const bookFolder = safeFolder && safeFolder !== "." && safeFolder !== ".." ? safeFolder : "Untitled";
    const buffer = toBuffer(payload.data);

    const targetDir = path.join(app.getPath("pictures"), "LytReader", bookFolder);
    await fsp.mkdir(targetDir, { recursive: true });

    const ext = path.extname(safeName);
    const base = ext ? safeName.slice(0, -ext.length) : safeName;
    let filePath = path.join(targetDir, safeName);
    let counter = 1;
    while (fs.existsSync(filePath)) {
      filePath = path.join(targetDir, `${base}-${counter}${ext}`);
      counter += 1;
    }

    await fsp.writeFile(filePath, buffer);
    return { saved: true, filePath };
  });

  ipcMain.handle("app:copy-image", async (_event, payload) => {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid copy request.");
    }
    const buffer = toBuffer(payload.data);
    if (buffer.length === 0) {
      throw new Error("Image data is empty.");
    }
    const mimeType =
      typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
    if (mimeType && !["image/png", "image/jpeg", "image/jpg"].includes(mimeType)) {
      throw new Error("Unsupported clipboard image format.");
    }
    const clipboardItem = new ClipboardItem({
      "image/png": new Blob([buffer], { type: "image/png" }),
    });
    await clipboard.write([clipboardItem]);
    return { copied: true };
  });

  ipcMain.handle("app:save-file", async (event, payload) => {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid save request.");
    }
    const defaultName = path.basename(String(payload.defaultName || "file"));
    const buffer = toBuffer(payload.data);

    const filters = Array.isArray(payload.filters)
      ? payload.filters
          .filter(
            (filter) =>
              filter &&
              typeof filter.name === "string" &&
              Array.isArray(filter.extensions),
          )
          .map((filter) => ({
            name: filter.name,
            extensions: filter.extensions.filter((ext) => typeof ext === "string"),
          }))
      : undefined;

    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(ownerWindow || mainWindow, {
      defaultPath: path.join(app.getPath("documents"), defaultName),
      filters,
    });

    if (result.canceled || !result.filePath) {
      return { saved: false, canceled: true };
    }

    await fsp.writeFile(result.filePath, buffer);
    return { saved: true, filePath: result.filePath };
  });

  ipcMain.handle("dropbox:authorize", async (_event, authUrl) => {
    if (typeof authUrl !== "string") {
      return { error: "Invalid authorization URL." };
    }
    let parsed;
    try {
      parsed = new URL(authUrl);
    } catch {
      return { error: "Invalid authorization URL." };
    }
    if (
      parsed.protocol !== "https:" ||
      !(parsed.hostname === "dropbox.com" || parsed.hostname.endsWith(".dropbox.com")) ||
      !parsed.pathname.startsWith("/oauth2/authorize")
    ) {
      return { error: "Unexpected authorization URL." };
    }

    cancelActiveDropboxAuth();
    return startDropboxLoopback(parsed.toString());
  });

  ipcMain.handle("app:set-theme", (_event, theme) => {
    if (isShelfTheme(theme)) {
      appTheme = theme;
    }
    applyInAppBrowserTheme();
    return { theme: appTheme };
  });

  ipcMain.handle("in-app-browser:close", () => {
    closeActiveInAppBrowser();
    return { closed: true };
  });

  ipcMain.handle("dictionary:status", async () => {
    const meta = await readDictionaryMeta();
    return meta ? { installed: true, meta } : { installed: false };
  });

  ipcMain.handle("dictionary:read-range", async (_event, payload) => {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid dictionary read request.");
    }
    const offset = Number(payload.offset);
    const length = Number(payload.length);
    if (
      !Number.isFinite(offset) ||
      !Number.isFinite(length) ||
      offset < 0 ||
      length < 0 ||
      length > 16 * 1024 * 1024
    ) {
      throw new Error("Invalid dictionary read range.");
    }
    if (length === 0) return new ArrayBuffer(0);
    const handle = await fsp.open(dictionaryPackPath(), "r");
    try {
      const stat = await handle.stat();
      if (offset + length > stat.size) {
        throw new Error("Dictionary read range is out of bounds.");
      }
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + bytesRead,
      );
    } finally {
      await handle.close();
    }
  });

  ipcMain.handle("dictionary:delete", async () => {
    await fsp.rm(dictionaryDir(), { recursive: true, force: true });
  });

  ipcMain.handle("dictionary:download", async (event, payload) => {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid dictionary download request.");
    }
    const rawUrl = typeof payload.url === "string" ? payload.url : "";
    const version = typeof payload.version === "string" ? payload.version : "";
    const expectedSha = String(payload.sha256 || "").trim().toLowerCase();
    const expectedSize = Number(payload.size);
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error("Invalid dictionary download URL.");
    }
    if (!["https:", "http:"].includes(parsedUrl.protocol)) {
      throw new Error("Unsupported dictionary download URL.");
    }
    if (!version) throw new Error("Missing dictionary version.");
    if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
      throw new Error("Invalid dictionary checksum.");
    }
    if (
      !Number.isFinite(expectedSize) ||
      expectedSize <= 0 ||
      expectedSize > 500 * 1024 * 1024
    ) {
      throw new Error("Invalid dictionary size.");
    }
    if (dictionaryDownloadInFlight) {
      throw new Error("A dictionary download is already in progress.");
    }
    dictionaryDownloadInFlight = true;
    const partPath = path.join(dictionaryDir(), "pack.part");
    const metaPartPath = path.join(dictionaryDir(), "meta.part.json");
    try {
      await fsp.mkdir(dictionaryDir(), { recursive: true });
      await fsp.rm(partPath, { force: true });
      let loaded = 0;
      let total = expectedSize;
      let lastProgressAt = 0;
      const sendProgress = (value, force) => {
        const now = Date.now();
        if (!force && now - lastProgressAt < 100) return;
        lastProgressAt = now;
        if (!event.sender.isDestroyed()) {
          event.sender.send("dictionary:progress", {
            loaded: value,
            total,
            percent:
              total > 0
                ? Math.min(100, Math.round((value / total) * 100))
                : 0,
          });
        }
      };
      const response = await fetch(parsedUrl.toString(), {
        redirect: "follow",
      });
      if (!response.ok || !response.body) {
        throw new Error(
          `Could not download the dictionary (HTTP ${response.status}).`,
        );
      }
      total =
        Number(response.headers.get("content-length") ?? 0) || expectedSize;
      const reader = response.body.getReader();
      const hash = crypto.createHash("sha256");
      const fileHandle = await fsp.open(partPath, "w");
      try {
        sendProgress(0, true);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const chunk = Buffer.from(value);
          hash.update(chunk);
          await fileHandle.write(chunk, 0, chunk.byteLength, loaded);
          loaded += chunk.byteLength;
          sendProgress(loaded, false);
        }
      } finally {
        await fileHandle.close();
      }
      const digestHex = hash.digest("hex");
      if (loaded !== expectedSize) {
        throw new Error("Dictionary download was incomplete.");
      }
      if (digestHex.toLowerCase() !== expectedSha) {
        throw new Error(
          "Downloaded dictionary failed its integrity check. Please try again.",
        );
      }
      await fsp.rm(dictionaryPackPath(), { force: true });
      await fsp.rename(partPath, dictionaryPackPath());
      const meta = {
        version,
        size: loaded,
        sha256: expectedSha,
        installedAt: Date.now(),
      };
      await fsp.writeFile(metaPartPath, JSON.stringify(meta), "utf8");
      await fsp.rename(metaPartPath, dictionaryMetaPath());
      sendProgress(loaded, true);
      return meta;
    } catch (error) {
      await fsp.rm(partPath, { force: true }).catch(() => {});
      await fsp.rm(metaPartPath, { force: true }).catch(() => {});
      throw error;
    } finally {
      dictionaryDownloadInFlight = false;
    }
  });

  ipcMain.handle("updater:get-state", () => updaterState);
  ipcMain.handle("updater:check", () => runUpdaterCheck());

  ipcMain.handle("updater:download", async () => {
    if (!app.isPackaged) {
      setUpdaterState({ phase: "unsupported" });
      return;
    }
    if (updaterState.phase !== "available" && updaterState.phase !== "error") {
      if (updaterState.phase === "downloaded") return;
      // Allow retrying download if the state got out of sync.
    }
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not download update.";
      console.error("[updater] download failed:", message);
      setUpdaterState({ phase: "error", error: message, percent: undefined });
      throw error;
    }
  });

  ipcMain.handle("updater:install", () => {
    if (!app.isPackaged) return;
    if (updaterState.phase === "downloaded") {
      // Quit and install; electron-updater relaunches the app.
      setImmediate(() => {
        autoUpdater.quitAndInstall(false, true);
      });
    }
  });
};

/* -------------------------------------------------------------------------- */
/* Window                                                                     */
/* -------------------------------------------------------------------------- */

const createMainWindow = () => {
  const saved = readWindowState();
  const positionValid = isVisibleOnSomeDisplay(saved);

  mainWindow = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(positionValid && saved.x !== undefined && saved.y !== undefined
      ? { x: saved.x, y: saved.y }
      : {}),
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: "#121212",
    autoHideMenuBar: true,
    title: "LytReader",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
    },
  });

  if (typeof mainWindow.removeMenu === "function") {
    mainWindow.removeMenu();
  }

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11") {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      return;
    }
    if (!input.control || input.alt || input.meta) return;

    const key = String(input.key || "");
    const code = String(input.code || "");
    if (key === "+" || code === "Equal" || code === "NumpadAdd") {
      event.preventDefault();
      setUiScale(uiScale + UI_SCALE_STEP);
      return;
    }
    if (key === "-" || key === "_" || code === "Minus" || code === "NumpadSubtract") {
      event.preventDefault();
      setUiScale(uiScale - UI_SCALE_STEP);
      return;
    }
    if (key === "0" || code === "Digit0" || code === "Numpad0") {
      event.preventDefault();
      setUiScale(1);
      return;
    }
    if (key.toLowerCase() === "q") {
      event.preventDefault();
      app.quit();
    }
  });

  mainWindow.webContents.on("did-finish-load", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyUiScale(mainWindow.webContents);
    }
  });

  if (saved.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyUiScale(mainWindow.webContents);
      mainWindow.show();
    }
  });

  mainWindow.on("close", () => {
    saveWindowState();
  });

  mainWindow.on("closed", () => {
    cancelActiveDropboxAuth();
    activeInAppBrowserView = null;
    mainWindow = null;
  });

  mainWindow.on("resize", layoutInAppBrowserView);
  mainWindow.on("maximize", layoutInAppBrowserView);
  mainWindow.on("unmaximize", layoutInAppBrowserView);
  mainWindow.on("enter-full-screen", layoutInAppBrowserView);
  mainWindow.on("leave-full-screen", layoutInAppBrowserView);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  mainWindow.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  void mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/`);
};

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    getInAppBrowserSession();
    registerAppProtocol();
    registerIpcHandlers();
    setupAutoUpdater();
    uiScale = readUiScale();
    // No native application menu: Alt never reveals a Chromium menu bar.
    Menu.setApplicationMenu(null);
    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  saveWindowState();
  cancelActiveDropboxAuth();
});

// Required so custom scheme/history navigation works reliably with electron-updater.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) return;
    if (isInAppBrowserContents(contents) && /^https?:\/\//i.test(url)) return;
    event.preventDefault();
  });
});

