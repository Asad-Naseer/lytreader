// Builds the signed Android release APK and writes release artifacts:
//   release/LytReader-<version>.apk
//   release/android-latest.json
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  copyFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const version = pkg.version;
const gradlePath = resolve(rootDir, "android/app/build.gradle");
const gradleText = readFileSync(gradlePath, "utf8");

const versionCodeMatch = gradleText.match(/versionCode\s+(\d+)/);
const versionNameMatch = gradleText.match(/versionName\s+"([^"]+)"/);
if (!versionCodeMatch || !versionNameMatch) {
  throw new Error("Could not read versionCode/versionName from android/app/build.gradle");
}
const versionCode = Number(versionCodeMatch[1]);
if (versionNameMatch[1] !== version) {
  throw new Error(
    `Version mismatch: package.json is ${version} but Android versionName is ${versionNameMatch[1]}.`,
  );
}

const toolchainDir = resolve(homedir(), ".local/share/lytreader-toolchain");
const env = { ...process.env };
if (!env.JAVA_HOME && existsSync(resolve(toolchainDir, "java"))) {
  env.JAVA_HOME = resolve(toolchainDir, "java");
}
if (!env.ANDROID_HOME && existsSync(resolve(homedir(), "Android/Sdk"))) {
  env.ANDROID_HOME = resolve(homedir(), "Android/Sdk");
}
if (env.ANDROID_HOME) {
  env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
  const extraPaths = [
    resolve(env.ANDROID_HOME, "platform-tools"),
    resolve(env.ANDROID_HOME, "cmdline-tools/latest/bin"),
  ];
  env.PATH = `${extraPaths.join(":")}:${env.PATH}`;
}
if (existsSync(resolve(toolchainDir, "node/bin"))) {
  env.PATH = `${resolve(toolchainDir, "node/bin")}:${env.PATH}`;
}
if (env.JAVA_HOME) {
  env.PATH = `${resolve(env.JAVA_HOME, "bin")}:${env.PATH}`;
}

const run = (command, args, options = {}) => {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env,
    cwd: rootDir,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status ?? "unknown"}`);
  }
};

// 1. Build the web bundle for Android (copies app content into dist-android).
run("bun", ["run", "build:android"]);

// 2. Sync Capacitor config/assets into the native project.
run("bunx", ["cap", "sync", "android"]);

// 3. Build the signed release APK.
const gradlew = resolve(rootDir, "android/gradlew");
if (!process.env.LYTREADER_KEYSTORE_PROPERTIES) {
  const defaultProps = resolve(homedir(), ".config/lytreader/android/keystore.properties");
  if (!existsSync(defaultProps)) {
    throw new Error(
      `Missing Android signing config at ${defaultProps}. Run the keystore generation step or set LYTREADER_KEYSTORE_PROPERTIES.`,
    );
  }
}
run(gradlew, ["assembleRelease", "--no-daemon"], { cwd: resolve(rootDir, "android") });

// 4. Copy APK + write update metadata into release/.
const builtApk = resolve(rootDir, "android/app/build/outputs/apk/release/app-release.apk");
if (!existsSync(builtApk)) {
  throw new Error(`Expected APK not found at ${builtApk}`);
}

const releaseDir = resolve(rootDir, "release");
mkdirSync(releaseDir, { recursive: true });
const apkName = `LytReader-${version}.apk`;
const apkDest = resolve(releaseDir, apkName);
rmSync(apkDest, { force: true });
copyFileSync(builtApk, apkDest);
chmodSync(apkDest, 0o644);

const apkBytes = readFileSync(apkDest);
const sha256 = createHash("sha256").update(apkBytes).digest("hex");
const tag = `v${version}`;
const downloadUrl = `https://github.com/Asad-Naseer/lytreader/releases/download/${tag}/${apkName}`;

const metadata = {
  version,
  versionCode,
  url: downloadUrl,
  sha256,
  size: apkBytes.byteLength,
  notes: `LytReader ${version} for Android.`,
};
const metadataPath = resolve(releaseDir, "android-latest.json");
writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n");

console.log("\nAndroid release artifacts ready:");
console.log(`  ${apkDest} (${(apkBytes.byteLength / 1024 / 1024).toFixed(1)} MiB)`);
console.log(`  ${metadataPath}`);
console.log(`  sha256 ${sha256}`);
