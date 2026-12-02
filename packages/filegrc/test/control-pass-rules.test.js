import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";
import { barRevision, CONTROL_STATUS_FILE, controlPassRuleMark, controlPassRulePanel, controlWaits, MINIMUM_BAR_RECORDED, parseControlStatus } from "../src/control-pass-rules.js";
import { signSession } from "../src/hosted-auth.js";
import { serveWorkspace } from "../src/server.js";
import { APP_SCRIPT, APP_STYLES } from "../src/web.js";
import { loadWorkspace } from "../src/workspace.js";
import { makeComprehensiveWorkspace } from "./fixtures.js";

const execute = promisify(execFile);
const SESSION_SECRET = "test-session-secret-with-enough-length";
const OWNER = "person-example";
const OTHER = "person-independent-approver-example";
const CONTROL = "control-example";
const BRANCH = "action-decisions";
const BAR = "One approved job description per role family.";
const git = async (cwd, args) => (await execute("git", args, { cwd })).stdout.trim();
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function control(fields = {}) {
  return {
    id: CONTROL,
    code: "SDC 3",
    title: "Roles",
    status: "planned",
    met: false,
    minimumBar: BAR,
    rigorous: "A signed description per person.",
    barStatus: "proposed",
    conditions: [
      { type: "policy", label: "Approved: HR Security Procedure", met: true, detail: "HR Security Procedure is approved" },
      { type: "action", label: "ACT-031 is done: Add the alert-review rule", met: false, detail: "ACT-031 is accepted: Add the alert-review rule" },
      { type: "record", label: "people/job-descriptions.md <b>exists</b>", met: false, detail: "it is missing" }
    ],
    waitsOn: [OWNER, OTHER],
    ...fields
  };
}

test("a control-status file is read by control id; anything malformed is dropped", () => {
  assert.equal(parseControlStatus("not json").size, 0);
  assert.equal(parseControlStatus(json({ controls: "none" })).size, 0);
  const parsed = parseControlStatus(json({ controls: [
    control(),
    null,
    { id: "control-no-verdict", conditions: [] },
    { id: "../escape", met: true },
    control({ id: "control-bare", met: true, minimumBar: 7, rigorous: null, barStatus: "proposed", conditions: [{ label: "No verdict" }, "x", { label: " ", met: true }], waitsOn: "nobody" }),
    control({ id: "control-odd-status", barStatus: "signed-off", waitsOn: [OWNER, OWNER, 5, "bad id"] })
  ] }));
  assert.deepEqual([...parsed.keys()], [CONTROL, "control-bare", "control-odd-status"]);
  const rule = parsed.get(CONTROL);
  assert.equal(rule.met, false);
  assert.equal(rule.barStatus, "proposed");
  assert.equal(rule.barRevision, barRevision(BAR));
  assert.deepEqual(rule.actionIds, ["ACT-031"], "only an unmet action condition names an action");
  assert.equal(rule.conditions.length, 3);
  assert.deepEqual(parsed.get("control-bare"), { id: "control-bare", met: true, minimumBar: null, rigorous: null, barStatus: null, barRevision: null, conditions: [], waitsOn: [], actionIds: [] });
  assert.equal(parsed.get("control-odd-status").barStatus, null);
  assert.deepEqual(parsed.get("control-odd-status").waitsOn, [OWNER]);
});

test("a control waits on people, each with the actions they own", () => {
  const rule = parseControlStatus(json({ controls: [control({ conditions: [
    { type: "action", label: "ACT-031 is done", met: false },
    { type: "action", label: "ACT-032 is done: Other", met: false },
    { type: "action", label: "ACT-040 is done", met: false },
    { type: "action", label: "ACT-050 is done", met: true }
  ] })] })).get(CONTROL);
  const names = new Map([[OWNER, "Jordan Lee"], ["person-dmitry", "Dmitry"]]);
  const actions = [{ id: "ACT-031", ownerId: "person-dmitry", title: "Add the rule" }, { id: "ACT-032", ownerId: OWNER }];
  assert.deepEqual(controlWaits(rule, actions, names), [
    { personId: OWNER, name: "Jordan Lee", actions: [{ id: "ACT-032", title: "" }] },
    { personId: OTHER, name: OTHER, actions: [] },
    { personId: "person-dmitry", name: "Dmitry", actions: [{ id: "ACT-031", title: "Add the rule" }] },
    { personId: null, name: null, actions: [{ id: "ACT-040", title: "" }] }
  ]);
});

test("the panel says whether the control passes, what is missing and which bar is proposed", () => {
  const base = { ...parseControlStatus(json({ controls: [control()] })).get(CONTROL), picked: null, canPick: true };
  const waits = [{ personId: "person-dmitry", name: "Dmitry <i>", actions: [{ id: "ACT-031", title: 'Add "the" rule' }] }, { personId: OWNER, name: "Nick", actions: [] }];
  const html = controlPassRulePanel({ ...base, waits }, { status: "planned" });
  assert.match(html, /<h3>Pass rule<\/h3><span class="status-pill tone-amber">Does not pass yet<\/span><span>Not switched on yet\. 1 of 3 conditions met\.<\/span>/);
  assert.match(html, /<li class="met"><span class="pass-rule-state">Met<\/span><span><strong>Approved: HR Security Procedure<\/strong><small>HR Security Procedure is approved<\/small>/);
  assert.match(html, /<li class="unmet"><span class="pass-rule-state">Not met<\/span><span><strong>people\/job-descriptions\.md &lt;b&gt;exists&lt;\/b&gt;<\/strong><small>it is missing<\/small>/);
  assert.match(html, /<h4>What is missing<\/h4><ul><li>Waits on Dmitry &lt;i&gt;: <a href="#\/actions\?q=ACT-031&amp;owner=&amp;status=all" title="Add &quot;the&quot; rule">ACT-031<\/a><\/li><li>Waits on Nick<\/li><\/ul>/);
  assert.match(html, /<h4>Minimum bar <span class="status-pill tone-amber">Proposed<\/span><\/h4><p>One approved job description per role family\.<\/p>/);
  assert.match(html, new RegExp(`<button class="button primary" type="button" data-pick-minimum-bar="${CONTROL}" data-bar-revision="${barRevision(BAR)}">Pick the minimum bar</button>`));
  assert.match(html, /<h4>Rigorous option<\/h4><p>A signed description per person\.<\/p>/);
  assert.doesNotMatch(html, /<b>|<i>/);

  const reader = controlPassRulePanel({ ...base, waits: [], canPick: false }, { status: "implemented" });
  assert.match(reader, /tone-red">Does not pass yet<\/span><span>Switched on, but it does not pass its own rule today\. 1 of 3 conditions met\./);
  assert.match(reader, /Nobody is named for the open conditions yet\./);
  assert.match(reader, /The control's owner or an admin can pick it\./);
  assert.doesNotMatch(reader, /<button/);

  const picked = controlPassRulePanel({ ...base, canPick: false, picked: { by: OWNER, name: "Nick", on: "2026-12-02T10:15:00.000Z" } }, { status: "planned" });
  assert.ok(picked.includes(`<p class="pass-rule-recorded" role="status">${MINIMUM_BAR_RECORDED}<small>Nick picked the minimum bar on 2026-12-02</small></p>`));
  assert.doesNotMatch(picked, /<button/);

  const passing = { ...base, met: true, barStatus: "approved", rigorous: null, conditions: base.conditions.slice(0, 1), waits: [] };
  const ready = controlPassRulePanel(passing, { status: "planned" });
  assert.match(ready, /tone-green">Passes<\/span><span>Ready to switch on\. Every condition is met\./);
  assert.match(ready, /Minimum bar <span class="status-pill tone-green">Approved<\/span>/);
  assert.match(ready, /None written\. The minimum bar is the only option\./);
  assert.doesNotMatch(ready, /What is missing|<button|pass-rule-pick/);
  assert.match(controlPassRulePanel(passing, { status: "implemented" }), /Switched on\. Every condition is met\./);
  assert.match(controlPassRulePanel({ ...passing, met: false, conditions: [], minimumBar: null }, { status: "planned" }), /No pass rule is written for this control yet\./);
  assert.equal(controlPassRulePanel(null), "");
  assert.equal(controlPassRulePanel({ id: CONTROL }), "");
});

test("the controls list marks a control that fails its own rule or is ready to switch on", () => {
  assert.match(controlPassRuleMark({ met: false }, "implemented"), /tone-red[^>]*>Does not pass its rule</);
  assert.match(controlPassRuleMark({ met: true }, "planned"), /tone-green[^>]*>Ready to switch on</);
  for (const [rule, status] of [[{ met: true }, "implemented"], [{ met: false }, "planned"], [{ met: true }, "retired"], [null, "implemented"], [{}, "planned"]]) {
    assert.equal(controlPassRuleMark(rule, status), "");
  }
});

test("the browser draws the same panel and mark, and loads the rules without a timer", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function shortCommit"), APP_SCRIPT.indexOf("const STAGE_PAGE_SUMMARIES"));
  const rule = { ...parseControlStatus(json({ controls: [control()] })).get(CONTROL), waits: [{ personId: OWNER, name: "Nick", actions: [{ id: "ACT-031", title: "" }] }], picked: null, canPick: true };
  const drawn = vm.runInNewContext(`${source}\ncontrolPassRulePanel(${JSON.stringify(rule)}, { status: "planned" }) + controlPassRuleMark(${JSON.stringify(rule)}, "implemented")`, {});
  assert.equal(drawn, controlPassRulePanel(rule, { status: "planned" }) + controlPassRuleMark(rule, "implemented"));
  assert.ok(APP_SCRIPT.includes('fetchJson("/api/control-pass-rules")'));
  assert.ok(APP_SCRIPT.includes("controlPassRulePanel(controlPassRule(record.id)"), "the control page renders the panel");
  assert.ok(APP_SCRIPT.includes("controlPassRuleMark(controlPassRule(record.id), record.status)"), "the controls list renders the mark");
  const loader = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function loadControlPassRules"), APP_SCRIPT.indexOf("function withFragment"));
  assert.doesNotMatch(loader, /setInterval|setTimeout/);
  for (const name of [".pass-rule", ".pass-rule-conditions", ".pass-rule-bars", ".pass-rule-mark", ".pass-rule-recorded"]) assert.ok(APP_STYLES.includes(name), name);
});

// A hosted workspace pushed to a bare remote, optionally with a control-status file.
async function fixture(context, { status, adminEmails } = {}) {
  const parent = await mkdtemp(join(tmpdir(), "filegrc-pass-rules-"));
  const root = join(parent, "workspace");
  const remote = join(parent, "remote.git");
  await makeComprehensiveWorkspace(root, "13");
  const owner = (await loadWorkspace(root)).entries.find(({ record }) => record.id === OWNER);
  await writeFile(owner.path, json({ ...owner.record, email: "jordan.lee@example.test" }));
  await writeFile(join(root, "data", "renderer.json"), json({
    id: "renderer-settings", type: "renderer-settings", title: "Renderer settings", showOnboarding: false,
    repositoryMode: "trunk", authoritativeBranch: "main", repositoryRemote: "origin"
  }));
  await mkdir(join(root, "actions"));
  await writeFile(join(root, "actions", "ACT-031.json"), json({ id: "ACT-031", title: "Add the alert-review rule", ownerId: OTHER, status: "accepted", priority: "p2" }));
  if (status !== undefined) {
    await mkdir(join(root, "audit", "handover"), { recursive: true });
    await writeFile(join(root, CONTROL_STATUS_FILE), typeof status === "string" ? status : json(status));
  }
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["config", "user.name", "FileGRC Server"]);
  await git(root, ["config", "user.email", "server@example.test"]);
  await git(root, ["config", "commit.gpgSign", "false"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Create test workspace"]);
  await git(parent, ["init", "--bare", "--initial-branch=main", remote]);
  await git(root, ["remote", "add", "origin", remote]);
  await git(root, ["push", "-u", "origin", "main"]);
  const running = await serveWorkspace(root, {
    port: 0,
    env: {},
    actionRefreshMs: 0,
    hostedAuth: {
      clientId: "test-client.apps.example.com",
      clientSecret: "test-client-secret",
      allowedDomain: "example.test",
      sessionSecret: SESSION_SECRET,
      publicUrl: "https://filegrc.example.com",
      ...(adminEmails ? { adminEmails } : {})
    }
  });
  context.after(async () => {
    await new Promise((resolve) => running.server.close(resolve));
    await rm(parent, { recursive: true, force: true });
  });
  const as = (personId) => `filegrc_session=${signSession({ personId, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET)}`;
  const read = async (personId) => {
    const response = await fetch(`${running.url}/api/control-pass-rules`, { redirect: "manual", headers: personId ? { cookie: as(personId) } : {} });
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
  };
  const pick = (personId, body, headers = {}) => fetch(`${running.url}/api/control-pass-rules`, {
    method: "POST",
    redirect: "manual",
    headers: { ...(personId ? { cookie: as(personId) } : {}), "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body)
  });
  const saved = async () => {
    const listing = await git(remote, ["ls-tree", "-r", "--name-only", BRANCH]).catch(() => "");
    return listing ? listing.split("\n") : [];
  };
  return { root, remote, url: running.url, read, pick, saved };
}

test("a workspace without the file, or with a broken one, answers that it has no rules", async (context) => {
  const missing = await fixture(context);
  assert.notEqual((await missing.read(null)).status, 200, "signed-out people get no rules");
  assert.deepEqual((await missing.read(OWNER)).body, { exists: false, controls: {} });
  assert.equal((await missing.pick(OWNER, { controlId: CONTROL, barRevision: barRevision(BAR) })).status, 404);

  const broken = await fixture(context, { status: "{ not json" });
  assert.deepEqual((await broken.read(OWNER)).body, { exists: false, controls: {} });
  const unknown = await fixture(context, { status: { controls: [control({ id: "control-not-in-the-workspace" }), { id: CONTROL }] } });
  assert.deepEqual((await unknown.read(OWNER)).body, { exists: false, controls: {} });
});

test("the owner picks the proposed minimum bar; it is saved beside decisions, never on main", async (context) => {
  const { root, remote, read, pick, saved } = await fixture(context, { status: { about: "Generated.", controls: [control()] } });
  const mainBefore = await git(remote, ["rev-parse", "main"]);
  const revision = barRevision(BAR);

  const first = (await read(OWNER)).body;
  assert.equal(first.exists, true);
  const rule = first.controls[CONTROL];
  assert.deepEqual({ met: rule.met, barStatus: rule.barStatus, barRevision: rule.barRevision, picked: rule.picked, canPick: rule.canPick },
    { met: false, barStatus: "proposed", barRevision: revision, picked: null, canPick: true });
  assert.equal(rule.waitsOn, undefined);
  assert.deepEqual(rule.waits.map(({ personId, actions }) => [personId, actions.map(({ id }) => id)]), [[OWNER, []], [OTHER, ["ACT-031"]]]);
  assert.equal(rule.waits[1].actions[0].title, "Add the alert-review rule");
  assert.equal((await read(OTHER)).body.controls[CONTROL].canPick, false, "someone who does not own the control cannot pick");

  assert.notEqual((await pick(null, { controlId: CONTROL, barRevision: revision })).status, 201);
  assert.equal((await pick(OWNER, { controlId: CONTROL, barRevision: revision }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await pick(OTHER, { controlId: CONTROL, barRevision: revision })).status, 403);
  assert.equal((await pick(OWNER, { controlId: "control-missing", barRevision: revision })).status, 404);
  assert.equal((await pick(OWNER, { controlId: CONTROL, barRevision: barRevision("An older bar.") })).status, 409);
  assert.equal((await saved()).length, 0);

  const response = await pick(OWNER, { controlId: CONTROL, barRevision: revision });
  assert.equal(response.status, 201, await response.clone().text());
  const files = await saved();
  assert.equal(files.length, 1);
  assert.match(files[0], new RegExp(`^actions/minimum-bars/${CONTROL}/\\d{8}T\\d{9}Z-[a-f0-9]{6}\\.json$`));
  const file = JSON.parse(await git(remote, ["show", `${BRANCH}:${files[0]}`]));
  assert.deepEqual(file, {
    id: files[0].split("/").at(-1).slice(0, -".json".length),
    kind: "minimum-bar-accepted",
    controlId: CONTROL,
    controlCode: file.controlCode,
    controlTitle: file.controlTitle,
    minimumBar: BAR,
    barRevision: revision,
    by: OWNER,
    email: "jordan.lee@example.test",
    as: "owner",
    on: file.on
  });
  assert.ok(file.controlTitle);
  assert.deepEqual((await response.json()).pick, file);
  assert.equal(await git(remote, ["log", "-1", "--format=%ae", BRANCH]), "jordan.lee@example.test");
  assert.equal(await git(remote, ["rev-parse", "main"]), mainBefore);
  assert.equal(await git(root, ["status", "--porcelain"]), "");

  const after = (await read(OTHER)).body.controls[CONTROL];
  assert.equal(after.canPick, false);
  assert.deepEqual({ by: after.picked.by, on: after.picked.on }, { by: OWNER, on: file.on });
  assert.equal((await read(OWNER)).body.controls[CONTROL].canPick, false);
  assert.equal((await pick(OWNER, { controlId: CONTROL, barRevision: revision })).status, 409, "a bar is picked once");
  assert.equal((await saved()).length, 1);

  // A bar that was reworded is a new proposal: the old pick no longer counts.
  const reworded = "One approved job description per role.";
  await writeFile(join(root, CONTROL_STATUS_FILE), json({ controls: [control({ minimumBar: reworded })] }));
  const again = (await read(OWNER)).body.controls[CONTROL];
  assert.deepEqual({ picked: again.picked, canPick: again.canPick, barRevision: again.barRevision }, { picked: null, canPick: true, barRevision: barRevision(reworded) });

  // An approved bar has nothing left to pick.
  await writeFile(join(root, CONTROL_STATUS_FILE), json({ controls: [control({ minimumBar: reworded, barStatus: "approved", extra: 1 })] }));
  const approved = (await read(OWNER)).body.controls[CONTROL];
  assert.deepEqual({ barStatus: approved.barStatus, picked: approved.picked, canPick: approved.canPick }, { barStatus: "approved", picked: null, canPick: false });
  assert.equal((await pick(OWNER, { controlId: CONTROL, barRevision: barRevision(reworded) })).status, 409);
});

test("an admin who does not own the control can pick its minimum bar", async (context) => {
  const { pick, saved, remote } = await fixture(context, { status: { controls: [control()] }, adminEmails: ["approver@example.test"] });
  const response = await pick(OTHER, { controlId: CONTROL, barRevision: barRevision(BAR) });
  assert.equal(response.status, 201, await response.clone().text());
  const file = JSON.parse(await git(remote, ["show", `${BRANCH}:${(await saved())[0]}`]));
  assert.deepEqual({ by: file.by, as: file.as }, { by: OTHER, as: "admin" });
});
