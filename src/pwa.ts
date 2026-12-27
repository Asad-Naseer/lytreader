import { registerSW } from "virtual:pwa-register";
import { isWeb } from "./platform/target";
import { showAppConfirm } from "./utils/appDialog";

export function setupPwa() {
  if (!isWeb) return;

  // Register the Service Worker (web/PWA target only)
  const updateSW = registerSW({
    onNeedRefresh() {
      void showAppConfirm("New content available. Reload?", {
        title: "Update Available",
        confirmLabel: "Reload",
        cancelLabel: "Later",
      }).then((confirmed) => {
        if (confirmed) void updateSW(true);
      });
    },
    onOfflineReady() {
      // App is ready to work offline
    },
  });
}
