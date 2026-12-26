// Builds the Linux x64 AppImage and writes release artifacts:
//   release/LytReader-<version>-x86_64.AppImage
//   release/latest-linux.yml
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  copyFileSync,
  copyFileSync as copyFile,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const version = pkg.version;

const toolchainDir = resolve(homedir(), ".local/share/lytreader-toolchain");
const env = { ...process.env };
if (existsSync(resolve(toolchainDir, "node/bin"))) {
  env.PATH = `${resolve(toolchainDir, "node/bin")}:${env.PATH}`;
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

const nodeBin = existsSync(resolve(toolchainDir, "node/bin/node"))
  ? resolve(toolchainDir, "node/bin/node")
  : "node";

// 1. Build the web bundle for desktop.
run("bun", ["run", "build:desktop"]);

// 2. Build the AppImage locally (never publish from the build script).
run(
  nodeBin,
  [
    resolve(rootDir, "node_modules/electron-builder/cli.js"),
    "--linux",
    "AppImage",
    "--x64",
    "--publish",
    "never",
  ],
);

// 3. Copy artifacts into release/.
const outDir = resolve(rootDir, "dist-electron");
const appImageName = `LytReader-${version}-x86_64.AppImage`;
const builtAppImage = resolve(outDir, appImageName);
const builtLatest = resolve(outDir, "latest-linux.yml");

if (!existsSync(builtAppImage) || !existsSync(builtLatest)) {
  throw new Error(`Expected AppImage artifacts were not produced in ${outDir}`);
}

const releaseDir = resolve(rootDir, "release");
mkdirSync(releaseDir, { recursive: true });
const releaseAppImage = resolve(releaseDir, appImageName);
const releaseLatest = resolve(releaseDir, "latest-linux.yml");
rmSync(releaseAppImage, { force: true });
copyFileSync(builtAppImage, releaseAppImage);
copyFile(builtLatest, releaseLatest);

console.log("\nLinux release artifacts ready:");
console.log(`  ${releaseAppImage}`);
console.log(`  ${releaseLatest}`);
