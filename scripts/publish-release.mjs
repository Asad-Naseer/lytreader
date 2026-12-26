// Publishes release/ artifacts to GitHub Releases via the authenticated `gh` CLI.
// Only run this after testing and explicit approval to publish.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;
const releaseDir = resolve(rootDir, "release");

const args = process.argv.slice(2);
const getOption = (name) => {
  const index = args.indexOf(name);
  if (index < 0) return "";
  return (args[index + 1] ?? "").trim();
};
const summary = getOption("--summary");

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

const branchResult = spawnSync("git", ["symbolic-ref", "--short", "HEAD"], {
  cwd: rootDir,
  encoding: "utf8",
});
const targetBranch = branchResult.status === 0 ? branchResult.stdout.trim() : "";

// Keep Android update metadata notes in sync with the release summary.
if (summary) {
  const metadataPath = resolve(releaseDir, "android-latest.json");
  const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  metadata.notes = `LytReader ${version} for Android.\n\n${summary}`;
  writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n");
}

const notesLines = [
  `LytReader ${version}`,
  "",
  "- Linux x64 AppImage",
  "- Android APK (Android 8.0+)",
];
if (summary) {
  notesLines.push("", summary);
}
notesLines.push(
  "",
  "You can check for and install updates from within the app (Library sidebar → Updates).",
);
const notes = notesLines.join("\n");

// Embed plain-text notes in latest-linux.yml so older AppImages (which read
// GitHub Atom HTML directly) show clean notes when updating to this release.
const stripReleaseNotesField = (yaml) => {
  const kept = [];
  let skipping = false;
  for (const line of yaml.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^releaseNotes:/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && (/^[ \t]/.test(line) || line.trim() === "")) continue;
    skipping = false;
    kept.push(line);
  }
  return kept.join("\n").trimEnd();
};

const linuxMetadataPath = resolve(releaseDir, "latest-linux.yml");
const linuxMetadataBase = stripReleaseNotesField(
  readFileSync(linuxMetadataPath, "utf8"),
);
const linuxReleaseNotes = notes
  .split("\n")
  .map((line) => (line ? `  ${line}` : ""))
  .join("\n");
writeFileSync(
  linuxMetadataPath,
  `${linuxMetadataBase}\nreleaseNotes: |-\n${linuxReleaseNotes}\n`,
);

const ghArgs = [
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
if (targetBranch) {
  ghArgs.push("--target", targetBranch);
}

console.log(`$ gh ${ghArgs.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}`);
const result = spawnSync("gh", ghArgs, { cwd: rootDir, stdio: "inherit" });
if (result.status !== 0) {
  throw new Error(`gh release create failed with code ${result.status}`);
}
console.log(`\nPublished ${tag}.`);
