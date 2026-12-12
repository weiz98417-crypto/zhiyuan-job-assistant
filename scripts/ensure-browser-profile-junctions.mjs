/**
 * Next 16 / Turbopack traces server entrypoints before `outputFileTracingExcludes`
 * is applied. If a Chromium test profile lives under `.private/`, a running
 * browser keeps `LevelDB/LOCK` files open and `next build` fails with os error 32/33.
 *
 * Keep test browser profiles outside the repository and expose them back through
 * directory junctions. The launcher still uses the old `.private/...` path, but
 * the bytes live under the user profile, outside the build's trace root.
 *
 * Windows-only; no-op elsewhere. Safe to run repeatedly.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const projectRoot = process.cwd();
const privateRoot = path.join(projectRoot, ".private");
const externalRoot = process.env.ZHIYUAN_BROWSER_PROFILE_ROOT
  || path.join(os.homedir(), ".zhiyuan", "browser-profiles");

// Known launcher paths that must exist as junctions even before a browser runs.
const KNOWN_PROFILE_PATHS = [
  path.join(".private", "lifecycle-2026-12-08", "chrome-rerun-1209"),
  path.join(".private", "walkthrough-2026-12-06", "profiles"),
];

function log(message) {
  console.log(`[browser-profile] ${message}`);
}

function isLink(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function exists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function isChromiumProfile(dir) {
  if (!exists(dir)) return false;
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }
  if (fs.existsSync(path.join(dir, "Local State"))) return true;
  const chromeDefault = path.join(dir, "Default");
  return exists(chromeDefault)
    && (exists(path.join(chromeDefault, "Preferences")) || exists(path.join(chromeDefault, "History")));
}

function walkProfiles(root, depth = 0, found = []) {
  if (depth > 4 || !exists(root)) return found;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const full = path.join(root, entry.name);
    if (isChromiumProfile(full) || entry.name === "profiles") {
      found.push(full);
      continue;
    }
    walkProfiles(full, depth + 1, found);
  }
  return found;
}

function ensureParent(target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
}

function moveLegacyProfile(source, destination) {
  if (!exists(destination)) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
      fs.renameSync(source, destination);
    } catch (error) {
      if (error?.code !== "EXDEV") throw error;
      // The external root may be on another drive (e.g. %USERPROFILE% on C:).
      fs.cpSync(source, destination, { recursive: true, errorOnExist: false, force: false });
      fs.rmSync(source, { recursive: true, force: true });
    }
    return true;
  }
  // Destination already exists: move the source aside, then let the junction
  // point at the canonical destination. If the source is locked, leave it and
  // let the build report the real error instead of deleting evidence.
  const parked = `${source}.unlinked-${Date.now()}`;
  fs.renameSync(source, parked);
  log(`kept legacy profile at ${path.relative(projectRoot, parked)} (destination already existed)`);
  return true;
}

function ensureJunction(relativePath) {
  const linkPath = path.resolve(projectRoot, relativePath);
  const destination = path.resolve(externalRoot, relativePath);

  if (isLink(linkPath)) {
    return `${relativePath}: already a junction`;
  }

  if (!exists(linkPath)) {
    fs.mkdirSync(destination, { recursive: true });
    ensureParent(linkPath);
    fs.symlinkSync(destination, linkPath, "junction");
    return `${relativePath}: created junction -> ${destination}`;
  }

  try {
    const moved = moveLegacyProfile(linkPath, destination);
    if (!moved) return `${relativePath}: skipped (could not move legacy directory)`;
    fs.symlinkSync(destination, linkPath, "junction");
    return `${relativePath}: moved legacy directory -> ${destination}`;
  } catch (error) {
    return `${relativePath}: FAILED (${error instanceof Error ? error.message : String(error)})`;
  }
}

if (process.platform !== "win32") {
  process.exit(0);
}

fs.mkdirSync(privateRoot, { recursive: true });

const targets = new Set(KNOWN_PROFILE_PATHS.map((item) => path.normalize(item)));
for (const found of walkProfiles(privateRoot)) {
  targets.add(path.relative(projectRoot, found));
}

let failed = false;
for (const relativePath of targets) {
  const result = ensureJunction(relativePath);
  log(result);
  if (result.includes("FAILED")) failed = true;
}

// A crashed build can leave this behind and make the next build think another
// build is still running. prebuild runs before the build starts, so it is safe.
fs.rmSync(path.join(projectRoot, ".next", "lock"), { force: true });

if (failed) process.exitCode = 1;
