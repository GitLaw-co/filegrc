import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { serveWorkspace } from "../src/index.js";
import { createWorkspaceSnapshotCache, workspaceChangeToken } from "../src/workspace-snapshot.js";
import { makeWorkspace } from "./helpers.js";

const execute = promisify(execFile);
const git = (root, args) => execute("git", args, { cwd: root });

async function gitWorkspace(context) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-snapshot-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await makeWorkspace(root);
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["config", "user.name", "Test User"]);
  await git(root, ["config", "user.email", "test@example.test"]);
  await git(root, ["config", "commit.gpgSign", "false"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-q", "-m", "Initial workspace"]);
  return root;
}

const personPath = (root) => join(root, "data", "people", "person-owner.json");

async function renameOwner(root, title) {
  const record = JSON.parse(await readFile(personPath(root), "utf8"));
  record.title = title;
  await writeFile(personPath(root), `${JSON.stringify(record, null, 2)}\n`);
}

test("the cache returns the last value until a workspace file changes", async (context) => {
  const root = await gitWorkspace(context);
  const cache = createWorkspaceSnapshotCache();
  let computed = 0;
  const read = () => cache.get(root, "owner", async () => {
    computed += 1;
    return JSON.parse(await readFile(personPath(root), "utf8")).title;
  });
  assert.equal(await read(), "Program Owner");
  assert.equal(await read(), "Program Owner");
  assert.equal(computed, 1);

  // Same size and the original modification time: the inode change time still moves.
  const { mtime } = await import("node:fs").then(({ statSync }) => statSync(personPath(root)));
  await renameOwner(root, "Program 0wner");
  await utimes(personPath(root), mtime, mtime);
  assert.equal(await read(), "Program 0wner");
  assert.equal(computed, 2);

  await writeFile(join(root, "data", "people", "notes.md"), "new file\n");
  await read();
  assert.equal(computed, 3);
  cache.clear();
  await read();
  assert.equal(computed, 4);
});

test("the sync marker a hosted loop touches does not change the token", async (context) => {
  const root = await gitWorkspace(context);
  const before = await workspaceChangeToken(root);
  await writeFile(join(root, ".git", "filegrc-synced"), "");
  assert.equal(await workspaceChangeToken(root), before);
  await utimes(join(root, ".git", "filegrc-synced"), new Date(), new Date(Date.now() + 60_000));
  assert.equal(await workspaceChangeToken(root), before);
});

test("with a reuse time, lookups share one look at the files and still pick up a change after it", async (context) => {
  const root = await gitWorkspace(context);
  const cache = createWorkspaceSnapshotCache({ reuseMs: 150 });
  let computed = 0;
  const read = () => cache.get(root, "owner", async () => {
    computed += 1;
    return JSON.parse(await readFile(personPath(root), "utf8")).title;
  });
  assert.equal(await read(), "Program Owner");
  await renameOwner(root, "Renamed Owner");
  assert.equal(await read(), "Program Owner", "inside the reuse time the last look at the files stands");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await read(), "Renamed Owner");
  assert.equal(computed, 2);

  // clear() forgets the remembered look, so a write through the server shows at once.
  await renameOwner(root, "Owner Again");
  cache.clear();
  assert.equal(await read(), "Owner Again");

  // A value computed while a file changed is not kept, reuse time or not.
  let changedDuring = false;
  const racing = () => cache.get(root, "racing", async () => {
    const title = JSON.parse(await readFile(personPath(root), "utf8")).title;
    if (!changedDuring) { changedDuring = true; await renameOwner(root, "Changed During"); }
    return title;
  });
  assert.equal(await racing(), "Changed During");
});

test("the change token follows commits and the upstream, not other remote branches", async (context) => {
  const root = await gitWorkspace(context);
  const base = (await git(root, ["rev-parse", "HEAD"])).stdout.trim();
  const before = await workspaceChangeToken(root);
  assert.equal(await workspaceChangeToken(root), before);

  // Fetching the action register or saved decisions moves only their tracking refs.
  await git(root, ["update-ref", "refs/remotes/origin/action-register", base]);
  await git(root, ["update-ref", "refs/remotes/origin/action-decisions", base]);
  assert.equal(await workspaceChangeToken(root), before);

  await git(root, ["commit", "-q", "--allow-empty", "-m", "Second commit"]);
  const afterCommit = await workspaceChangeToken(root);
  assert.notEqual(afterCommit, before);

  await git(root, ["update-ref", "refs/remotes/origin/main", base]);
  await git(root, ["config", "branch.main.remote", "origin"]);
  await git(root, ["config", "branch.main.merge", "refs/heads/main"]);
  const tracked = await workspaceChangeToken(root);
  assert.notEqual(tracked, afterCommit);
  await git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  assert.notEqual(await workspaceChangeToken(root), tracked);
});

test("a served workspace shows an edited record and a new commit without a restart", async (context) => {
  const root = await gitWorkspace(context);
  const served = await serveWorkspace(root, { port: 0 });
  context.after(() => new Promise((resolve) => served.server.close(resolve)));
  const owner = async () => {
    const response = await fetch(`${served.url}/api/state/bootstrap`);
    assert.equal(response.status, 200);
    const state = await response.json();
    return state.resources.find(({ record }) => record.id === "person-owner").record.title;
  };
  assert.equal(await owner(), "Program Owner");
  assert.equal(await owner(), "Program Owner");

  await renameOwner(root, "Edited Owner");
  assert.equal(await owner(), "Edited Owner");

  await git(root, ["commit", "-q", "-am", "Rename the owner"]);
  await renameOwner(root, "Committed Later");
  await git(root, ["commit", "-q", "-am", "Rename the owner again"]);
  assert.equal(await owner(), "Committed Later");

  // A session issued before a commit expires, as it did before the cache.
  const session = await (await fetch(`${served.url}/api/state/bootstrap`)).json();
  await git(root, ["commit", "-q", "--allow-empty", "-m", "Move HEAD"]);
  const section = await fetch(`${served.url}/api/state/repository?token=${encodeURIComponent(session.stateToken)}`);
  assert.equal(section.status, 409);
});

test("the batch data path resolver rejects what resolveDataPath rejects", async (context) => {
  const { mkdir, symlink } = await import("node:fs/promises");
  const { createDataPathResolver, resolveDataPath } = await import("../src/paths.js");
  const root = await mkdtemp(join(tmpdir(), "filegrc-resolver-"));
  const outside = await mkdtemp(join(tmpdir(), "filegrc-outside-"));
  context.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]));
  await makeWorkspace(root);
  await mkdir(join(root, "data", "evidence", "real"), { recursive: true });
  await writeFile(join(root, "data", "evidence", "real", "file.txt"), "x");
  await writeFile(join(outside, "secret.txt"), "x");
  await symlink(outside, join(root, "data", "evidence", "linked"));
  await symlink(join(outside, "secret.txt"), join(root, "data", "evidence", "real", "leaf.txt"));
  const resolvePath = createDataPathResolver(root);
  for (const path of ["evidence/real/file.txt", "evidence/real/missing.txt", "evidence/new/dir/file.txt", "workspace.json"]) {
    assert.equal(resolvePath(path), resolveDataPath(root, path), path);
  }
  for (const path of ["evidence/linked/secret.txt", "evidence/real/leaf.txt", "../outside.txt", "evidence/../../x", "/etc/passwd", ""]) {
    assert.throws(() => resolveDataPath(root, path), undefined, `resolveDataPath ${path}`);
    assert.throws(() => resolvePath(path), undefined, `resolver ${path}`);
  }
});
