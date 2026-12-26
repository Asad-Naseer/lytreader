import { registerSW } from "virtual:pwa-register";
import { isWeb } from "./platform/target";

export function setupPwa() {
  if (!isWeb) return;

  // Register the Service Worker (web/PWA target only)
  const updateSW = registerSW({
    onNeedRefresh() {
      if (confirm("New content available. Reload?")) {
        void updateSW(true);
      }
    },
    onOfflineReady() {
      // App is ready to work offline
    },
  });
}
