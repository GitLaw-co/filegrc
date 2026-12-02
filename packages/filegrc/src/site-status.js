import { stat } from "node:fs/promises";
import { join } from "node:path";
import { runGitCommand } from "./git.js";
import { resolveWorkspaceRoot } from "./paths.js";
import { installedVersion } from "./runtime-version.js";

// The commit this server was built from. A deployment sets it at build time; a
// plain install has none and the package version stands in.
export const BUILD_COMMIT_ENV = "FILEGRC_BUILD_COMMIT";
// Whatever keeps the checkout current (a cron job, a container loop) touches this
// file in the Git directory after each successful sync. Its modification time is
// the last sync. FileGRC never writes it; a hosted server also counts its own
// successful startup sync.
export const SYNC_STAMP_FILE = "filegrc-synced";
export const SYNC_WARN_AFTER_SECONDS = 600;
export const SYNC_STALE_AFTER_SECONDS = 3600;

export function buildCommitFromEnv(env = process.env) {
  const value = String(env[BUILD_COMMIT_ENV] ?? "").trim().toLowerCase();
  return /^[0-9a-f]{7,64}$/.test(value) ? value : null;
}

// What the site is showing: the server build, the workspace commit, the action
// register commit when it lives on its own branch, and the last successful sync.
// Every part is null when it cannot be read, so a folder without Git still answers.
export function createSiteStatus(input, options = {}) {
  const root = resolveWorkspaceRoot(input);
  const now = options.now ?? Date.now;
  const startupSyncedAt = Number.isFinite(options.startupSyncedAt) ? options.startupSyncedAt : null;
  let gitDirectory;

  async function commit(ref) {
    const output = await runGitCommand(root, ["log", "-1", "--format=%H%n%cI", ref, "--"], { operation: "read the data version" }).catch(() => "");
    const [id, committedAt] = output.split("\n");
    return /^[0-9a-f]{40,64}$/.test(id ?? "") && committedAt ? { commit: id, committedAt } : null;
  }

  async function stampedAt() {
    gitDirectory ??= await runGitCommand(root, ["rev-parse", "--absolute-git-dir"], { operation: "locate the repository" }).catch(() => "");
    if (!gitDirectory) return null;
    return stat(join(gitDirectory, SYNC_STAMP_FILE)).then(({ mtimeMs }) => mtimeMs, () => null);
  }

  async function read() {
    const [head, branch, stamp, actions] = await Promise.all([
      commit("HEAD"),
      runGitCommand(root, ["symbolic-ref", "--short", "-q", "HEAD"], { operation: "find the checked-out branch" }).catch(() => ""),
      stampedAt(),
      Promise.resolve(options.actionRegister?.status()).catch(() => null)
    ]);
    const syncedAt = Math.max(stamp ?? 0, startupSyncedAt ?? 0);
    return {
      now: now(),
      hosted: options.hosted === true,
      site: { version: installedVersion, commit: options.buildCommit ?? null },
      data: head ? { ...head, branch: branch || null } : null,
      actions: actions ?? null,
      sync: syncedAt ? { at: new Date(syncedAt).toISOString() } : null,
      warnAfterSeconds: SYNC_WARN_AFTER_SECONDS,
      staleAfterSeconds: SYNC_STALE_AFTER_SECONDS
    };
  }

  return { read };
}

export function shortCommit(commit) {
  return typeof commit === "string" && commit ? commit.slice(0, 7) : "";
}

export function relativeAge(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + " min ago";
  if (seconds < 172_800) return Math.floor(seconds / 3600) + " h ago";
  return Math.floor(seconds / 86_400) + " days ago";
}

// The footer line for a status: a level (ok, warn, stale or neutral), a plain
// label, the short versions and the tooltip lines. `loadedSite` is the site
// version this browser tab loaded, so a tab left open across a deploy says so.
export function describeSiteStatus(status, { now = Date.now(), loadedSite = null, unreachable = false, formatTime = (value) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) } = {}) {
  if (!status) return unreachable ? { level: "warn", label: "Site status unavailable", versions: "", detail: ["The site did not answer. Reload to check that this page is current."], reload: false } : null;
  const site = status.site || {};
  const siteId = site.commit || site.version || "";
  const detail = ["Site version: " + (site.version || "unknown") + (site.commit ? " (" + shortCommit(site.commit) + ")" : "")];
  const versions = ["Site " + (site.commit ? shortCommit(site.commit) : "v" + (site.version || "?"))];
  if (status.data) {
    versions.push("Data " + shortCommit(status.data.commit));
    detail.push("Data version: " + shortCommit(status.data.commit) + ", last changed " + formatTime(status.data.committedAt));
  }
  if (status.actions?.commit) {
    versions.push("Actions " + shortCommit(status.actions.commit));
    detail.push("Actions version: " + shortCommit(status.actions.commit) + ", last changed " + formatTime(status.actions.committedAt)
      + (status.actions.checkedAt ? ", checked " + formatTime(status.actions.checkedAt) : ""));
  }
  let level = "neutral";
  let label = !status.hosted ? "Local copy"
    : status.data ? "Data last changed " + relativeAge(now - Date.parse(status.data.committedAt)) : "Data version unknown";
  if (status.sync) {
    const age = now - Date.parse(status.sync.at);
    const ago = relativeAge(age);
    level = age >= status.staleAfterSeconds * 1000 ? "stale" : age >= status.warnAfterSeconds * 1000 ? "warn" : "ok";
    label = level === "stale" ? "Data out of date, last synced " + ago : level === "warn" ? "Data last synced " + ago : "Data synced " + ago;
    detail.push("Data last synced: " + formatTime(status.sync.at));
    if (level !== "ok") detail.push("Changes made since then are not shown yet.");
  } else if (status.hosted) {
    detail.push("This site does not report when it last synced.");
  }
  if (status.actions?.failed) {
    detail.push("The actions list could not be refreshed, so it may be out of date.");
    if (level === "ok" || level === "neutral") { level = "warn"; label = "Actions list not refreshed"; }
  }
  const reload = Boolean(loadedSite && siteId && loadedSite !== siteId);
  if (reload) {
    detail.unshift("The site was updated after this page loaded.");
    if (level !== "stale") level = "warn";
    label = "Site updated, reload this page";
  }
  if (unreachable) {
    detail.unshift("The site did not answer the last check, so this may be out of date.");
    if (level !== "stale") level = "warn";
    label = "Site status unavailable";
  }
  return { level, label, versions: versions.join(" · "), detail, reload };
}

// Serialized into the browser script, so the page and the tests share one wording.
export const SITE_STATUS_FUNCTIONS = [shortCommit, relativeAge, describeSiteStatus];
