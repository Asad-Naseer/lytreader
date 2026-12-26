const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lytreader", {
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  saveFile: (payload) => ipcRenderer.invoke("app:save-file", payload),
  saveImage: (payload) => ipcRenderer.invoke("app:save-image", payload),
  copyImage: (payload) => ipcRenderer.invoke("app:copy-image", payload),
  startDropboxAuth: (authUrl) =>
    ipcRenderer.invoke("dropbox:authorize", authUrl),
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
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
