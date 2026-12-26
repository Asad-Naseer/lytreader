// Publishes release/ artifacts to GitHub Releases via the authenticated `gh` CLI.
// Only run this after testing and explicit approval to publish.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;
const releaseDir = resolve(rootDir, "release");

const assets = [
  `LytReader-${version}-x86_64.AppImage`,
  "latest-linux.yml",
  `LytReader-${version}.apk`,
  "android-latest.json",
];

for (const asset of assets) {
  const path = resolve(releaseDir, asset);
  if (!existsSync(path)) {
    throw new Error(`Missing release asset: ${path}. Build both targets first.`);
  }
}

const existing = spawnSync("gh", ["release", "view", tag, "--json", "isDraft,assets"], {
  cwd: rootDir,
  encoding: "utf8",
});

if (existing.status === 0) {
  throw new Error(
    `GitHub release ${tag} already exists. Refusing to overwrite. Delete it manually or bump the version.`,
  );
}

const notes = `LytReader ${version}

- Linux x64 AppImage (auto-updates via GitHub Releases)
- Android APK (Android 8.0+, in-app APK update prompt)

Linux: if your distribution does not ship FUSE 2 (package \`fuse2\`), install it or run the AppImage with \`--appimage-extract-and-run\` (self-update requires launching the AppImage directly).`;

const args = [
  "release",
  "create",
  tag,
  ...assets.map((asset) => resolve(releaseDir, asset)),
  "--repo",
  "Asad-Naseer/lytreader",
  "--title",
  `LytReader ${version}`,
  "--notes",
  notes,
  "--latest",
];

console.log(`$ gh ${args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}`);
const result = spawnSync("gh", args, { cwd: rootDir, stdio: "inherit" });
if (result.status !== 0) {
  throw new Error(`gh release create failed with code ${result.status}`);
}
console.log(`\nPublished ${tag}.`);
