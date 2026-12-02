import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";
import { signSession } from "../src/hosted-auth.js";
import { installedVersion } from "../src/runtime-version.js";
import { serveWorkspace } from "../src/server.js";
import { buildCommitFromEnv, createSiteStatus, describeSiteStatus, relativeAge, SYNC_STAMP_FILE } from "../src/site-status.js";
import { APP_SCRIPT, APP_STYLES } from "../src/web.js";
import { loadWorkspace } from "../src/workspace.js";
import { makeComprehensiveWorkspace } from "./fixtures.js";

const execute = promisify(execFile);
const SESSION_SECRET = "test-session-secret-with-enough-length";
const OWNER = "person-example";
const BUILD = "0123abc64885e12ae6cd985ce282fd83f4a49814";
const NOW = Date.parse("2026-12-02T12:00:00Z");
const git = async (cwd, args) => (await execute("git", args, { cwd })).stdout.trim();
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const describe = (status, options = {}) => describeSiteStatus(status, { now: NOW, formatTime: (value) => value, ...options });

function status(fields = {}) {
  return {
    now: NOW,
    hosted: true,
    site: { version: "0.21.15", commit: BUILD },
    data: { commit: "1a2b3c4aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", committedAt: minutesAgo(90), branch: "main" },
    actions: null,
    sync: { at: minutesAgo(1) },
    warnAfterSeconds: 600,
    staleAfterSeconds: 3600,
    ...fields
  };
}

// A committed workspace with a bare remote, served locally or in hosted mode.
async function fixture(context, { hosted = false, serve = {}, repository = true } = {}) {
  const parent = await mkdtemp(join(tmpdir(), "filegrc-site-status-"));
  const root = join(parent, "workspace");
  const remote = join(parent, "remote.git");
  await makeComprehensiveWorkspace(root, "13");
  const owner = (await loadWorkspace(root)).entries.find(({ record }) => record.id === OWNER);
  await writeFile(owner.path, json({ ...owner.record, email: "jordan.lee@example.test" }));
  if (repository) {
    await writeFile(join(root, "data", "renderer.json"), json({
      id: "renderer-settings", type: "renderer-settings", title: "Renderer settings", showOnboarding: false,
      repositoryMode: "trunk", authoritativeBranch: "main", repositoryRemote: "origin"
    }));
    await git(root, ["init", "--initial-branch=main"]);
    await git(root, ["config", "user.name", "FileGRC Server"]);
    await git(root, ["config", "user.email", "server@example.test"]);
    await git(root, ["config", "commit.gpgSign", "false"]);
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "Create test workspace"]);
    await git(parent, ["init", "--bare", "--initial-branch=main", remote]);
    await git(root, ["remote", "add", "origin", remote]);
    await git(root, ["push", "-u", "origin", "main"]);
  }
  const running = await serveWorkspace(root, {
    port: 0,
    env: {},
    ...serve,
    ...(hosted ? { hostedAuth: {
      clientId: "test-client.apps.example.com",
      clientSecret: "test-client-secret",
      allowedDomain: "example.test",
      sessionSecret: SESSION_SECRET,
      publicUrl: "https://filegrc.example.com"
    } } : {})
  });
  context.after(async () => {
    await new Promise((resolve) => running.server.close(resolve));
    await rm(parent, { recursive: true, force: true });
  });
  const cookie = `filegrc_session=${signSession({ personId: OWNER, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET)}`;
  const read = async () => (await fetch(`${running.url}/api/site-status`, { headers: hosted ? { cookie } : {} })).json();
  return { root, remote, url: running.url, cookie, read };
}

test("the build commit comes from FILEGRC_BUILD_COMMIT and anything that is not a commit id is ignored", () => {
  assert.equal(buildCommitFromEnv({ FILEGRC_BUILD_COMMIT: ` ${BUILD.toUpperCase()}\n` }), BUILD);
  assert.equal(buildCommitFromEnv({ FILEGRC_BUILD_COMMIT: "0123abc" }), "0123abc");
  assert.equal(buildCommitFromEnv({ FILEGRC_BUILD_COMMIT: "<script>" }), null);
  assert.equal(buildCommitFromEnv({ FILEGRC_BUILD_COMMIT: "" }), null);
  assert.equal(buildCommitFromEnv({}), null);
});

test("ages read as plain words", () => {
  assert.equal(relativeAge(-5_000), "just now");
  assert.equal(relativeAge(59_000), "just now");
  assert.equal(relativeAge(60_000), "1 min ago");
  assert.equal(relativeAge(14 * 60_000 + 59_000), "14 min ago");
  assert.equal(relativeAge(3 * 3_600_000), "3 h ago");
  assert.equal(relativeAge(47 * 3_600_000), "47 h ago");
  assert.equal(relativeAge(72 * 3_600_000), "3 days ago");
});

test("a recent sync is green and names the short site and data versions", () => {
  const view = describe(status());
  assert.equal(view.level, "ok");
  assert.equal(view.label, "Data synced 1 min ago");
  assert.equal(view.versions, "Site 0123abc · Data 1a2b3c4");
  assert.equal(view.reload, false);
  assert.deepEqual(view.detail, [
    "Site version: 0.21.15 (0123abc)",
    `Data version: 1a2b3c4, last changed ${minutesAgo(90)}`,
    `Data last synced: ${minutesAgo(1)}`
  ]);
  assert.doesNotMatch(view.label + view.versions, /commit|branch|fetch|HEAD/i, "no Git words in what is shown");
});

test("the line turns amber after ten minutes without a sync and red after an hour", () => {
  assert.equal(describe(status({ sync: { at: minutesAgo(9) } })).level, "ok");
  const amber = describe(status({ sync: { at: minutesAgo(10) } }));
  assert.equal(amber.level, "warn");
  assert.equal(amber.label, "Data last synced 10 min ago");
  assert.ok(amber.detail.includes("Changes made since then are not shown yet."));
  const red = describe(status({ sync: { at: minutesAgo(60 * 50) } }));
  assert.equal(red.level, "stale");
  assert.equal(red.label, "Data out of date, last synced 2 days ago");
});

test("without a reported sync the line makes no freshness claim", () => {
  const hosted = describe(status({ sync: null }));
  assert.equal(hosted.level, "neutral");
  assert.equal(hosted.label, "Data last changed 1 h ago");
  assert.ok(hosted.detail.includes("This site does not report when it last synced."));
  const local = describe(status({ sync: null, hosted: false, site: { version: "0.21.15", commit: null } }));
  assert.equal(local.level, "neutral");
  assert.equal(local.label, "Local copy");
  assert.equal(local.versions, "Site v0.21.15 · Data 1a2b3c4");
  const bare = describe(status({ sync: null, hosted: false, data: null, site: { version: "0.21.15", commit: null } }));
  assert.equal(bare.label, "Local copy");
  assert.equal(bare.versions, "Site v0.21.15");
  assert.equal(describe(status({ sync: null, data: null })).label, "Data version unknown");
});

test("a separate action register shows its own version and a failed refresh turns the line amber", () => {
  const actions = { branch: "actions", commit: "5d6e7f8bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", committedAt: minutesAgo(30), checkedAt: minutesAgo(2), failed: false };
  const fresh = describe(status({ actions }));
  assert.equal(fresh.level, "ok");
  assert.equal(fresh.versions, "Site 0123abc · Data 1a2b3c4 · Actions 5d6e7f8");
  assert.ok(fresh.detail.includes(`Actions version: 5d6e7f8, last changed ${minutesAgo(30)}, checked ${minutesAgo(2)}`));
  const failed = describe(status({ actions: { ...actions, failed: true } }));
  assert.equal(failed.level, "warn");
  assert.equal(failed.label, "Actions list not refreshed");
  const both = describe(status({ actions: { ...actions, failed: true }, sync: { at: minutesAgo(600) } }));
  assert.equal(both.level, "stale");
  assert.match(both.label, /^Data out of date/);
  assert.equal(describe(status({ actions: { branch: "actions", commit: null, committedAt: null, checkedAt: null, failed: false } })).versions, "Site 0123abc · Data 1a2b3c4");
});

test("a tab left open across a deploy asks for a reload, and an unanswered check says so", () => {
  assert.equal(describe(status(), { loadedSite: BUILD }).reload, false);
  const deployed = describe(status(), { loadedSite: "1111111" });
  assert.equal(deployed.reload, true);
  assert.equal(deployed.level, "warn");
  assert.equal(deployed.label, "Site updated, reload this page");
  const lost = describe(status(), { unreachable: true });
  assert.equal(lost.level, "warn");
  assert.equal(lost.label, "Site status unavailable");
  assert.equal(describe(null), null);
  assert.equal(describe(null, { unreachable: true }).label, "Site status unavailable");
});

test("the browser script draws the line in the sidebar footer with the same wording", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function shortCommit"), APP_SCRIPT.indexOf("const STAGE_PAGE_SUMMARIES"))
    + APP_SCRIPT.slice(APP_SCRIPT.indexOf("let siteStatus = null"), APP_SCRIPT.indexOf("function paintSiteStatus"))
    + APP_SCRIPT.slice(APP_SCRIPT.indexOf("function esc("), APP_SCRIPT.lastIndexOf("}") + 1);
  const line = (value, extra = "") => vm.runInNewContext(`${source}\nsiteStatus = ${JSON.stringify(value)}; siteStatusClockOffset = ${NOW} - Date.now(); ${extra} siteStatusLine()`, {});
  const fresh = line(status());
  assert.match(fresh, /^<div class="site-status site-status-ok" title="Site version: 0\.21\.15 \(0123abc\)\n/);
  assert.match(fresh, /<strong>Data synced 1 min ago<\/strong><small>Site 0123abc · Data 1a2b3c4<\/small>/);
  assert.match(line(status({ sync: { at: minutesAgo(30) } })), /site-status-warn/);
  assert.match(line(status({ sync: { at: minutesAgo(300) } })), /site-status-stale/);
  assert.match(line(status(), 'siteStatusLoadedSite = "1111111";'), /<button class="site-status-reload" type="button">Site updated, reload this page<\/button>/);
  assert.equal(line(null), "");
  assert.ok(APP_SCRIPT.includes(`<div class="site-status-slot">' + siteStatusLine() + '</div></div></aside>`), "every page's sidebar carries the line");
  assert.ok(APP_SCRIPT.includes("if (!embedded) watchSiteStatus();"), "a static build does not ask a server");
  for (const level of ["ok", "warn", "stale"]) assert.ok(APP_STYLES.includes(`.site-status-${level}`));
});

test("a local server reports the package version and the workspace commit, with no sync claim", async (context) => {
  const { root, read } = await fixture(context);
  const before = Date.now();
  const body = await read();
  assert.equal(body.hosted, false);
  assert.deepEqual(body.site, { version: installedVersion, commit: null });
  assert.equal(body.data.commit, await git(root, ["rev-parse", "HEAD"]));
  assert.equal(body.data.committedAt, await git(root, ["log", "-1", "--format=%cI"]));
  assert.equal(body.data.branch, "main");
  assert.equal(body.actions, null);
  assert.equal(body.sync, null, "a local startup sync is not reported as a sync");
  assert.ok(body.now >= before && body.now <= Date.now());
  assert.equal(describeSiteStatus(body).label, "Local copy");
});

test("a folder that is not a Git repository still answers", async (context) => {
  const { read } = await fixture(context, { repository: false });
  const body = await read();
  assert.equal(body.data, null);
  assert.equal(body.sync, null);
  assert.equal(body.site.version, installedVersion);
});

test("a hosted server reports its build commit, counts its startup sync, and follows the sync stamp", async (context) => {
  const { root, url, read } = await fixture(context, { hosted: true, serve: { env: { FILEGRC_BUILD_COMMIT: BUILD } } });
  assert.equal((await fetch(`${url}/api/site-status`, { redirect: "manual" })).status, 401, "signed-out visitors get nothing");
  const started = await read();
  assert.equal(started.hosted, true);
  assert.equal(started.site.commit, BUILD);
  assert.ok(Date.now() - Date.parse(started.sync.at) < 60_000, "the startup sync counts");
  assert.equal(describeSiteStatus(started).level, "ok");

  // Whatever syncs the checkout touches the stamp; an old stamp never hides a newer startup sync.
  const stamp = join(await git(root, ["rev-parse", "--absolute-git-dir"]), SYNC_STAMP_FILE);
  await writeFile(stamp, "");
  const old = new Date(Date.now() - 3 * 3_600_000);
  await utimes(stamp, old, old);
  assert.equal((await read()).sync.at, started.sync.at);
  const later = new Date(Date.now() + 5_000);
  await utimes(stamp, later, later);
  assert.equal((await read()).sync.at, later.toISOString());

  // A new commit in the checkout shows as the data version on the next read.
  await writeFile(join(root, "note.txt"), "x\n");
  await git(root, ["add", "note.txt"]);
  await git(root, ["commit", "-m", "Change the data"]);
  assert.equal((await read()).data.commit, await git(root, ["rev-parse", "HEAD"]));
});

test("a sync stamp alone drives staleness when the server never synced at startup", async () => {
  const parent = await mkdtemp(join(tmpdir(), "filegrc-site-status-stamp-"));
  try {
    await makeComprehensiveWorkspace(parent, "13");
    await git(parent, ["init", "--initial-branch=main"]);
    await git(parent, ["-c", "user.name=T", "-c", "user.email=t@example.test", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "Start"]);
    const stamp = join(parent, ".git", SYNC_STAMP_FILE);
    await writeFile(stamp, "");
    const old = new Date(NOW - 45 * 60_000);
    await utimes(stamp, old, old);
    const body = await createSiteStatus(parent, { hosted: true, now: () => NOW }).read();
    assert.equal(body.sync.at, old.toISOString());
    assert.equal(describe(body).level, "warn");
    assert.equal(describe(body).label, "Data last synced 45 min ago");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("with a register branch the status names the register's own commit once it was fetched", async (context) => {
  const { root, url, cookie, read } = await fixture(context, { hosted: true, serve: { actionRegisterBranch: "actions", actionRefreshMs: 0 } });
  assert.deepEqual((await read()).actions, { branch: "actions", commit: null, committedAt: null, checkedAt: null, failed: false });
  await git(root, ["switch", "-c", "actions"]);
  await git(root, ["commit", "--allow-empty", "-m", "Register change"]);
  const tip = await git(root, ["rev-parse", "HEAD"]);
  await git(root, ["push", "origin", "actions"]);
  await git(root, ["switch", "main"]);
  // Opening any page checks for the register, which fetches it.
  assert.equal((await fetch(url, { headers: { cookie } })).status, 200);
  const body = await read();
  assert.equal(body.actions.commit, tip);
  assert.notEqual(body.actions.commit, body.data.commit);
  assert.ok(Date.parse(body.actions.checkedAt) <= Date.now());
  assert.equal(body.actions.failed, false);
});

test("a register that cannot be refreshed is reported as failed until a fetch works again", async (context) => {
  const { root, remote, url, cookie, read } = await fixture(context, { hosted: true, serve: { actionRegisterBranch: "actions", actionRefreshMs: 0 } });
  assert.equal((await fetch(url, { headers: { cookie } })).status, 200);
  assert.equal((await read()).actions.failed, false);
  await git(root, ["remote", "set-url", "origin", `${remote}-gone`]);
  assert.equal((await fetch(url, { headers: { cookie } })).status, 200);
  const failed = await read();
  assert.equal(failed.actions.failed, true);
  assert.equal(describeSiteStatus(failed).label, "Actions list not refreshed");
  await git(root, ["remote", "set-url", "origin", remote]);
  assert.equal((await fetch(url, { headers: { cookie } })).status, 200);
  assert.equal((await read()).actions.failed, false);
});
