export type AppTarget = "web" | "android" | "desktop";

const compiledTarget: AppTarget =
  typeof __APP_TARGET__ !== "undefined" ? __APP_TARGET__ : "web";

export const APP_TARGET: AppTarget = compiledTarget;
export const isWeb = APP_TARGET === "web";
export const isAndroid = APP_TARGET === "android";
export const isDesktop = APP_TARGET === "desktop";
export const isNative = !isWeb;

export const APP_VERSION =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "1.0.10";
