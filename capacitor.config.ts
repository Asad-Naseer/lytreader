import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.lytreader.app",
  appName: "LytReader",
  webDir: "dist-android",
  backgroundColor: "#121212",
  server: {
    androidScheme: "https",
  },
  plugins: {
    Keyboard: {
      resize: "native",
    },
    SystemBars: {
      insetsHandling: "native",
      initialViewportFitValueHint: "cover",
      style: "DARK",
    },
    SplashScreen: {
      launchShowDuration: 350,
      launchAutoHide: true,
      backgroundColor: "#121212",
      androidScaleType: "CENTER_INSIDE",
      showSpinner: false,
    },
  },
};

export default config;
