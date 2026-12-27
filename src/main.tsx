import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/space-grotesk/latin-400.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-700.css";
import "@fontsource/space-mono/latin-700.css";
import "./index.css";
import App from "./App.tsx";
import { setupPwa } from "./pwa";
import { APP_TARGET } from "./platform/target";

if (APP_TARGET === "desktop") {
  document.documentElement.classList.add("app-desktop");
} else if (APP_TARGET === "android") {
  document.documentElement.classList.add("app-android");
}

setupPwa();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
