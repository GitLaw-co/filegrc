import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runGitCommand, repositorySynchronizationState } from "./git.js";
import { resolveWorkspaceRoot } from "./paths.js";

// Reading the workspace, fingerprinting it and reading its Git state take about a
// second on a large workspace, and much longer on a small server. This token is
// cheap (one stat per file, no Git process in the usual case) and changes whenever
// anything those reads depend on could have changed:
// - every file and directory in the repository's working tree, by size, mode,
//   inode and nanosecond times (`.git` and `node_modules` are left out);
// - Git's HEAD, the checked-out branch and its upstream, the index content, packed refs,
//   configuration, attributes, shallow file and operation markers;
// - the synchronization state this process holds in memory.
// Remote-tracking refs of other branches (the action register, saved decisions)
// are left out: fetching them changes neither the workspace nor its Git state.
// So is the `filegrc-synced` marker a hosted sync loop touches every few minutes:
// a sync that brought anything in moved the branch and its files, which the token
// already covers, and the site status line reads the marker's time itself.
export async function workspaceChangeToken(input) {
  const root = resolveWorkspaceRoot(input);
  const hash = createHash("sha256");
  const git = await gitLocations(root);
  hashTree(git?.topLevel ?? root, "", hash);
  if (git) hashGitState(git, hash);
  for (const path of globalGitConfigurationPaths()) hashEntry(path, `global:${path}`, hash);
  hash.update(`sync\0${repositorySynchronizationState(root)}\0`);
  return hash.digest("hex");
}

// Keeps the last value computed for a workspace and returns it while the change
// token is unchanged. A value counts as stable, and is kept, only when the token
// was the same before and after it was computed, so a change made during the
// computation is never hidden. An unstable value is computed again, up to
// `attempts` times; after that the last one is returned, or `unstable()` is thrown.
//
// `reuseMs` lets a lookup trust a token read up to that long ago, so the many
// reads of one page load walk the files once. A change made outside the server
// then shows up to `reuseMs` later; `clear()` drops the remembered token, and the
// check after a computation always reads a new one. It is 0 (off) by default.
export function createWorkspaceSnapshotCache({ reuseMs = 0 } = {}) {
  const entries = new Map();
  let generation = 0;
  let lastToken = null;
  async function currentToken(root, { reuse = false } = {}) {
    if (reuse && reuseMs > 0 && lastToken?.root === root && performance.now() - lastToken.at < reuseMs) return lastToken.token;
    const startGeneration = generation;
    const token = await workspaceChangeToken(root);
    if (startGeneration === generation) lastToken = { root, token, at: performance.now() };
    return token;
  }
  return {
    async get(input, key, compute, { attempts = 3, unstable = null } = {}) {
      const root = resolveWorkspaceRoot(input);
      const id = `${root}\0${key}`;
      let before = await currentToken(root, { reuse: true });
      const known = entries.get(id);
      if (known && known.token === before) return known.value;
      let value;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const startGeneration = generation;
        value = await compute();
        const after = await currentToken(root);
        if (after === before && startGeneration === generation) {
          entries.set(id, { token: after, value });
          return value;
        }
        entries.delete(id);
        before = after;
      }
      if (unstable) throw unstable();
      return value;
    },
    clear() {
      generation += 1;
      lastToken = null;
      entries.clear();
    }
  };
}

const gitLocationCache = new Map();

async function gitLocations(root) {
  const cached = gitLocationCache.get(root);
  if (cached !== undefined) return cached;
  let locations = null;
  try {
    const [gitDirectory, topLevel] = (await runGitCommand(root, ["rev-parse", "--absolute-git-dir", "--show-toplevel"], {
      operation: "locate repository state"
    })).trim().split("\n");
    let commonDirectory = gitDirectory;
    try {
      commonDirectory = resolve(gitDirectory, readFileSync(join(gitDirectory, "commondir"), "utf8").trim());
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    locations = { gitDirectory, commonDirectory, topLevel };
  } catch {
    locations = null;
  }
  gitLocationCache.set(root, locations);
  return locations;
}

function hashTree(directory, relative, hash) {
  let items;
  try {
    items = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    hash.update(`unreadable\0${relative}\0${error.code}\0`);
    return;
  }
  items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of items) {
    if (item.name === "node_modules" || (relative === "" && item.name === ".git")) continue;
    const path = join(directory, item.name);
    const name = `${relative}/${item.name}`;
    if (!hashEntry(path, name, hash)) continue;
    if (item.isDirectory()) hashTree(path, name, hash);
  }
}

function hashEntry(path, name, hash) {
  try {
    const stat = lstatSync(path, { bigint: true });
    hash.update(`${name}\0${stat.mode}\0${stat.size}\0${stat.ino}\0${stat.mtimeNs}\0${stat.ctimeNs}\0`);
    return true;
  } catch (error) {
    hash.update(`${name}\0missing\0${error.code}\0`);
    return false;
  }
}

function indexDigest(path) {
  try { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
  catch (error) { return `unavailable:${error.code}`; }
}

function readSmall(path) {
  try { return readFileSync(path, "utf8"); } catch (error) { return `unavailable:${error.code}`; }
}

function hashGitState({ gitDirectory, commonDirectory }, hash) {
  const head = readSmall(join(gitDirectory, "HEAD"));
  hash.update(`HEAD\0${head}\0`);
  // `git status` rewrites the index file even when nothing changed, so the token
  // uses its content. Staging a change still changes it.
  hash.update(`index\0${indexDigest(join(gitDirectory, "index"))}\0`);
  for (const name of ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "sequencer",
    "REVERT_HEAD", "BISECT_START", "shallow", "config.worktree", "info/attributes"]) {
    hashEntry(join(gitDirectory, name), `git:${name}`, hash);
  }
  for (const name of ["config", "packed-refs", "shallow", "info/attributes"]) {
    hashEntry(join(commonDirectory, name), `common:${name}`, hash);
  }
  const branch = /^ref: (refs\/heads\/.+)\s*$/.exec(head)?.[1];
  if (!branch) return;
  hash.update(`branch\0${readSmall(join(commonDirectory, branch))}\0`);
  // The upstream ref follows from the configuration, which is part of the token.
  const config = readSmall(join(commonDirectory, "config"));
  const short = branch.slice("refs/heads/".length);
  const upstream = upstreamRef(config, short);
  if (upstream) hash.update(`upstream\0${upstream}\0${readSmall(join(commonDirectory, upstream))}\0`);
}

// refs/remotes/<remote>/<branch> for [branch "<short>"] remote and merge, the
// common case. Anything unusual hashes the whole configuration section instead,
// which is still in the token through the config file's stat.
function upstreamRef(config, short) {
  const section = new RegExp(`^\\s*\\[branch\\s+"${short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\]\\s*$`, "m").exec(config);
  if (!section) return null;
  const rest = config.slice(section.index + section[0].length);
  const end = rest.search(/^\s*\[/m);
  const body = end === -1 ? rest : rest.slice(0, end);
  const remote = /^\s*remote\s*=\s*(\S+)\s*$/m.exec(body)?.[1];
  const merge = /^\s*merge\s*=\s*refs\/heads\/(\S+)\s*$/m.exec(body)?.[1];
  if (!remote || !merge || remote === ".") return null;
  return `refs/remotes/${remote}/${merge}`;
}

function globalGitConfigurationPaths() {
  const paths = [];
  if (process.env.GIT_CONFIG_GLOBAL) paths.push(process.env.GIT_CONFIG_GLOBAL);
  else {
    const home = process.env.HOME || homedir();
    if (home) paths.push(join(home, ".gitconfig"));
    paths.push(join(process.env.XDG_CONFIG_HOME || join(home || "", ".config"), "git", "config"));
  }
  paths.push(process.env.GIT_CONFIG_SYSTEM || "/etc/gitconfig");
  return paths;
}
