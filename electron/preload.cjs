const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lytreader", {
  openExternal: (url, theme) =>
    ipcRenderer.invoke("app:open-external", url, theme),
  setTheme: (theme) => ipcRenderer.invoke("app:set-theme", theme),
  saveFile: (payload) => ipcRenderer.invoke("app:save-file", payload),
  saveImage: (payload) => ipcRenderer.invoke("app:save-image", payload),
  copyImage: (payload) => ipcRenderer.invoke("app:copy-image", payload),
  startDropboxAuth: (authUrl) =>
    ipcRenderer.invoke("dropbox:authorize", authUrl),
  closeInAppBrowser: () => ipcRenderer.invoke("in-app-browser:close"),
  onInAppBrowserState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, state) => {
      try {
        callback(state);
      } catch (error) {
        console.error("In-app browser state callback failed:", error);
      }
    };
    ipcRenderer.on("in-app-browser:state", listener);
    return () => {
      ipcRenderer.removeListener("in-app-browser:state", listener);
    };
  },
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
  dictionaryStatus: () => ipcRenderer.invoke("dictionary:status"),
  dictionaryDownload: (payload) =>
    ipcRenderer.invoke("dictionary:download", payload),
  dictionaryReadRange: (payload) =>
    ipcRenderer.invoke("dictionary:read-range", payload),
  dictionaryDelete: () => ipcRenderer.invoke("dictionary:delete"),
  onDictionaryProgress: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, progress) => {
      try {
        callback(progress);
      } catch (error) {
        console.error("Dictionary progress callback failed:", error);
      }
    };
    ipcRenderer.on("dictionary:progress", listener);
    return () => {
      ipcRenderer.removeListener("dictionary:progress", listener);
    };
  },
  updaterGetState: () => ipcRenderer.invoke("updater:get-state"),
  updaterCheck: () => ipcRenderer.invoke("updater:check"),
  updaterDownload: () => ipcRenderer.invoke("updater:download"),
  updaterInstall: () => ipcRenderer.invoke("updater:install"),
  onUpdaterState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, state) => {
      try {
        callback(state);
      } catch (error) {
        console.error("Updater state callback failed:", error);
      }
    };
    ipcRenderer.on("updater:state", listener);
    return () => {
      ipcRenderer.removeListener("updater:state", listener);
    };
  },
});
