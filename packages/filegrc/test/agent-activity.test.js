import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";
import { parseActionFiles } from "../src/action-register.js";
import { actionAgent, actionAgentLine, AGENT_ACTIVITY_EMPTY, AGENT_ANSWER_RECEIVED, agentActivityPanel, parseAgentActivity, summarizeAgentActivity } from "../src/agent-activity.js";
import { signSession } from "../src/hosted-auth.js";
import { serveWorkspace } from "../src/server.js";
import { APP_SCRIPT, APP_STYLES, renderActionsPage } from "../src/web.js";
import { loadWorkspace } from "../src/workspace.js";
import { makeComprehensiveWorkspace } from "./fixtures.js";

const execute = promisify(execFile);
const SESSION_SECRET = "test-session-secret-with-enough-length";
const OWNER = "person-example";
const OTHER = "person-independent-approver-example";
const NOW = Date.parse("2026-12-02T12:00:00Z");
const git = async (cwd, args) => (await execute("git", args, { cwd })).stdout.trim();
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const minutesAgo = (minutes, from = NOW) => new Date(from - minutes * 60_000).toISOString();
const PEOPLE = [{ id: OWNER, title: "Jordan Lee" }, { id: OTHER, title: "Sam Rivera" }];

function action(id, fields = {}) {
  return { id, title: `Question ${id}`, ownerId: OWNER, status: "open", priority: "p2", due: "2026-12-10", kind: "fix", history: [], ...fields };
}

const decision = (actionId, on, fields = {}) => ({ id: `d-${actionId}`, actionId, outcome: "feedback", by: OWNER, on, note: "Use the other vendor.", ...fields });

test("an action's agent field is read defensively", () => {
  assert.equal(actionAgent(action("A")), null, "an action without the field has no agent line");
  assert.equal(actionAgent(action("A", { agent: "working" })), null);
  assert.equal(actionAgent(action("A", { agent: { state: "thinking", note: "x", on: minutesAgo(1) } })), null, "an unknown state is not shown");
  assert.deepEqual(actionAgent(action("A", { agent: { state: "working", note: "  Drafting the policy  ", on: minutesAgo(3), link: "https://example.com/x" } })), {
    state: "working", note: "Drafting the policy", on: minutesAgo(3), link: "https://example.com/x"
  });
  const loose = actionAgent(action("A", { agent: { state: "needs-you", note: "n".repeat(300), on: "yesterday", link: "javascript:alert(1)" } }));
  assert.equal(loose.note.length, 200);
  assert.equal(loose.on, null, "a time that is not a timestamp is dropped");
  assert.equal(loose.link, undefined, "only https links are kept");
  assert.deepEqual(actionAgent(action("A", { agent: { state: "done" } })), { state: "done", note: "", on: null });
});

test("the agent line says the state in plain words with its age, note and link", () => {
  const line = (agent, extra = {}) => actionAgentLine(action("A", { agent, ...extra }), { now: NOW });
  assert.deepEqual(line({ state: "working", note: "Drafting the policy", on: minutesAgo(3), link: "https://example.com/x" }), {
    kind: "agent", state: "working", label: "Working on it", age: "3 min ago", on: minutesAgo(3), note: "Drafting the policy", link: "https://example.com/x"
  });
  assert.equal(line({ state: "done", on: minutesAgo(120) }).label, "Done");
  assert.equal(line({ state: "waiting", on: minutesAgo(1) }).label, "Waiting");
  assert.equal(line({ state: "needs-you", on: minutesAgo(1) }).label, "Needs you");
  assert.equal(line({ state: "done" }).age, "", "no age without a time");
  assert.equal(actionAgentLine(action("A"), { now: NOW }), null);
});

test("an answer newer than the agent's last word reads as received, so it never looks lost", () => {
  const answered = (agent, on) => actionAgentLine(action("A", { ...(agent ? { agent } : {}), pendingDecisions: [decision("A", on)] }), { now: NOW });
  assert.deepEqual(answered(null, minutesAgo(1)), { kind: "answer", label: AGENT_ANSWER_RECEIVED });
  assert.equal(AGENT_ANSWER_RECEIVED, "Answer received — the agent picks it up within a few minutes");
  assert.equal(answered({ state: "needs-you", note: "Pick a vendor", on: minutesAgo(60) }, minutesAgo(1)).kind, "answer", "the answer is newer than the agent's note");
  assert.equal(answered({ state: "needs-you", on: "not a time" }, minutesAgo(1)).kind, "answer");
  const picked = answered({ state: "working", note: "Switching vendor", on: minutesAgo(1) }, minutesAgo(5));
  assert.equal(picked.kind, "agent", "once the agent has spoken after the answer, its line shows again");
  assert.equal(picked.label, "Working on it");
  // The newest answer counts, and offsets compare as times, not as text.
  const two = actionAgentLine(action("A", { agent: { state: "working", on: "2026-12-02T12:30:00+01:00" }, pendingDecisions: [decision("A", "2026-12-02T10:00:00.000Z"), decision("A", "2026-12-02T11:45:00.000Z")] }), { now: NOW });
  assert.equal(two.kind, "answer");
  assert.equal(actionAgentLine(action("A", { agent: { state: "working", on: "2026-12-02T12:50:00+01:00" }, pendingDecisions: [decision("A", "2026-12-02T11:45:00.000Z")] }), { now: NOW }).kind, "agent");
  assert.equal(actionAgentLine(action("A", { pendingDecisions: [] }), { now: NOW }), null);
});

test("activity.json is read defensively: a bad file is reported, bad entries are skipped", () => {
  const problems = [];
  assert.deepEqual(parseAgentActivity("{nope", problems), []);
  assert.deepEqual(parseAgentActivity(json({ entries: "none" }), problems), []);
  assert.deepEqual(problems, ["actions/activity.json was skipped: it is not valid JSON.", "actions/activity.json was skipped: it has no entries list."]);

  const quiet = [];
  const entries = parseAgentActivity(json({ entries: [
    { on: minutesAgo(30), kind: "did", text: "Filed the access review" },
    null,
    "did something",
    { on: minutesAgo(5), kind: "working", text: " Drafting the vendor policy ", actionId: "ACT-001", link: "https://example.com/1", personId: OWNER },
    { on: "soon", kind: "did", text: "No time" },
    { on: minutesAgo(2), kind: "shipped", text: "Unknown kind" },
    { on: minutesAgo(2), kind: "did", text: "   " },
    { on: minutesAgo(1), kind: "waiting", text: "t".repeat(400), actionId: "../etc", link: "http://example.com/plain" }
  ] }), quiet);
  assert.deepEqual(quiet, [], "skipped entries are not shown to people as errors");
  assert.deepEqual(entries.map(({ kind }) => kind), ["waiting", "working", "did"], "newest first, whatever the file order");
  assert.deepEqual(entries[1], { on: minutesAgo(5), kind: "working", text: "Drafting the vendor policy", actionId: "ACT-001", link: "https://example.com/1", personId: OWNER });
  assert.equal(entries[0].text.length, 160);
  assert.equal("actionId" in entries[0], false);
  assert.equal("link" in entries[0], false);
  const many = parseAgentActivity(json({ entries: Array.from({ length: 250 }, (_, index) => ({ on: minutesAgo(index), kind: "did", text: `Step ${index}` })) }));
  assert.equal(many.length, 200);
  assert.equal(many[0].text, "Step 0");
});

test("activity.json in the actions folder is the activity log, not a broken action", async () => {
  const file = (name, value) => ({ name, read: async () => (typeof value === "string" ? value : json(value)) });
  const withLog = await parseActionFiles([
    file("ACT-001.json", action("ACT-001", { agent: { state: "working", note: "On it", on: minutesAgo(1) } })),
    file("activity.json", { entries: [{ on: minutesAgo(1), kind: "did", text: "Filed it" }] })
  ]);
  assert.deepEqual(withLog.problems, []);
  assert.deepEqual(withLog.actions.map(({ id }) => id), ["ACT-001"]);
  assert.equal(withLog.actions[0].agent.state, "working", "an action carrying agent is kept as it is");
  assert.deepEqual(withLog.activity, [{ on: minutesAgo(1), kind: "did", text: "Filed it" }]);
  assert.equal(withLog.hasActivity, true);

  const without = await parseActionFiles([file("ACT-001.json", action("ACT-001"))]);
  assert.deepEqual(without.activity, []);
  assert.equal(without.hasActivity, false);
  const broken = await parseActionFiles([file("ACT-001.json", action("ACT-001")), file("activity.json", "[")]);
  assert.deepEqual(broken.actions.map(({ id }) => id), ["ACT-001"]);
  assert.deepEqual(broken.problems, ["actions/activity.json was skipped: it is not valid JSON."]);
});

test("the activity groups: working on now, done today, waiting on people", () => {
  const actions = [
    action("ACT-001", { agent: { state: "working", note: "Drafting the vendor policy", on: minutesAgo(4), link: "https://example.com/1" } }),
    action("ACT-002", { ownerId: OTHER, due: "2026-11-20" }),
    action("ACT-003", { ownerId: OTHER, due: "2026-12-20", status: "proposed" }),
    action("ACT-004", { due: null }),
    action("ACT-005", { status: "done", agent: { state: "working", note: "Stale", on: minutesAgo(9) } }),
    action("ACT-006", { ownerId: OTHER, due: "2026-11-01", blockedBy: [{ label: "The vendor's reply" }] }),
    action("ACT-007", { ownerId: null, due: "2026-12-05" })
  ];
  const entries = parseAgentActivity(json({ entries: [
    { on: minutesAgo(2), kind: "working", text: "Checking laptop encryption" },
    { on: minutesAgo(4), kind: "working", text: "Started on the vendor policy", actionId: "ACT-001" },
    { on: minutesAgo(10), kind: "did", text: "Closed the access review", actionId: "ACT-009", link: "https://example.com/9" },
    { on: minutesAgo(20), kind: "working", text: "Reviewing access", actionId: "ACT-009" },
    { on: minutesAgo(30), kind: "waiting", text: "Asked Sam for the insurance certificate", actionId: "ACT-002", personId: OTHER },
    { on: minutesAgo(40), kind: "did", text: "Sent the weekly summary" },
    { on: minutesAgo(13 * 60), kind: "did", text: "Yesterday's work" },
    { on: minutesAgo(26 * 60), kind: "working", text: "Left over from yesterday" },
    { on: minutesAgo(8 * 24 * 60), kind: "waiting", text: "Asked long ago" },
    { on: minutesAgo(50), kind: "waiting", text: "Asked about a closed action", actionId: "ACT-005" }
  ] }));
  const summary = summarizeAgentActivity({ entries, actions, people: PEOPLE, now: NOW });

  assert.equal(summary.today, "2026-12-02");
  assert.deepEqual(summary.working, [
    { on: minutesAgo(2), text: "Checking laptop encryption" },
    { on: minutesAgo(4), text: "Drafting the vendor policy", actionId: "ACT-001", link: "https://example.com/1" }
  ], "an action the agent works on shows once, with its note; finished or day-old work is gone");
  assert.deepEqual(summary.doneToday, [
    { on: minutesAgo(10), text: "Closed the access review", actionId: "ACT-009", link: "https://example.com/9" },
    { on: minutesAgo(40), text: "Sent the weekly summary" }
  ]);
  assert.deepEqual(summary.waitingOnPeople, [
    { personId: OTHER, name: "Sam Rivera", count: 2, oldestDue: "2026-11-20" },
    { personId: null, name: "No owner", count: 1, oldestDue: "2026-12-05" },
    { personId: OWNER, name: "Jordan Lee", count: 2, oldestDue: "2026-12-10" }
  ], "open actions that are not blocked, by owner, the oldest due date first");
  assert.deepEqual(summary.waiting, [
    { on: minutesAgo(30), text: "Asked Sam for the insurance certificate", actionId: "ACT-002", personId: OTHER, personName: "Sam Rivera" }
  ]);

  const empty = summarizeAgentActivity({ entries: [], actions: [], people: [], now: NOW });
  assert.deepEqual([empty.working, empty.doneToday, empty.waitingOnPeople, empty.waiting], [[], [], [], []]);
  assert.deepEqual(summarizeAgentActivity({ now: NOW }).working, [], "missing inputs read as nothing");
});

test("the panel shows the three groups, eight done items before Show more, and the empty line", () => {
  const entries = parseAgentActivity(json({ entries: [
    { on: minutesAgo(3), kind: "working", text: "Drafting <the> policy", actionId: "ACT-001", link: "https://example.com/1" },
    ...Array.from({ length: 11 }, (_, index) => ({ on: minutesAgo(10 + index), kind: "did", text: `Finished step ${index + 1}` })),
    { on: minutesAgo(30), kind: "waiting", text: "Asked for the certificate", personId: OTHER }
  ] }));
  const activity = { enabled: true, ...summarizeAgentActivity({ entries, actions: [action("ACT-001"), action("ACT-002", { ownerId: OTHER, due: "2026-11-20" })], people: PEOPLE, now: NOW }) };
  const html = agentActivityPanel(activity, { now: NOW, base: "#/actions" });
  assert.match(html, /^<section class="panel agent-activity">/);
  assert.match(html, /<h3>Agent activity<\/h3><span class="agent-activity-counts">1 working · 11 done today · waiting on 2 people<\/span>/);
  assert.match(html, /<h4>Working on now <span>1<\/span><\/h4><ul><li><span class="agent-activity-text">Drafting &lt;the&gt; policy<\/span><small><a href="#\/actions\?q=ACT-001&amp;owner=&amp;status=all">ACT-001<\/a> · 3 min ago · <a href="https:\/\/example\.com\/1" target="_blank" rel="noopener noreferrer">Open<\/a><\/small><\/li><\/ul>/);
  const done = html.slice(html.indexOf("<h4>Done today"), html.indexOf("<h4>Waiting on people"));
  const [shown, more] = done.split('<details class="agent-activity-more">');
  assert.equal(shown.match(/<li>/g).length, 8);
  assert.match(shown, /<h4>Done today <span>11<\/span><\/h4><ul><li><span class="agent-activity-text">Finished step 1<\/span><small>10 min ago<\/small><\/li>/);
  assert.match(more, /^<summary>Show 3 more<\/summary>/);
  assert.equal(more.match(/<li>/g).length, 3);
  assert.match(html, /<h4>Waiting on people <span>2<\/span><\/h4><ul><li><a href="#\/actions\?owner=person-independent-approver-example&amp;status=waiting">Sam Rivera<\/a><small>1 open · oldest due 2026-11-20<\/small><\/li><li><a href="#\/actions\?owner=person-example&amp;status=waiting">Jordan Lee<\/a><small>1 open · oldest due 2026-12-10<\/small><\/li><li><span class="agent-activity-text">Sam Rivera: Asked for the certificate<\/span><small>30 min ago<\/small><\/li><\/ul>/);
  assert.doesNotMatch(html.replace(/<a [^>]*>/g, ""), /\b(PR|pull request|branch|commit|merge)\b/i, "no Git words in what is shown");

  const collapsible = agentActivityPanel(activity, { now: NOW, base: "/actions", collapsible: true });
  assert.match(collapsible, /^<details class="panel agent-activity" open><summary class="agent-activity-head"><h3>Agent activity<\/h3>/);
  assert.match(collapsible, /href="\/actions\?owner=person-example&amp;status=waiting"/);

  const quiet = { enabled: true, ...summarizeAgentActivity({ entries: [], actions: [action("ACT-002", { ownerId: OTHER })], people: PEOPLE, now: NOW }) };
  const idle = agentActivityPanel(quiet, { now: NOW });
  assert.equal(AGENT_ACTIVITY_EMPTY, "Nothing yet today. The agent runs every morning and whenever someone answers.");
  assert.ok(idle.includes(`<p class="agent-activity-empty">${AGENT_ACTIVITY_EMPTY}</p>`));
  assert.doesNotMatch(idle, /Working on now|Done today/);
  assert.match(idle, /Waiting on people <span>1<\/span>/, "what waits on people still shows on a quiet day");
  assert.equal(agentActivityPanel({ enabled: false, working: [], doneToday: [], waitingOnPeople: [], waiting: [] }, { now: NOW }), "", "a register without an agent has no panel");
  assert.equal(agentActivityPanel(null, { now: NOW }), "");
});

test("every action card carries the agent line, or Answer received after a newer answer", () => {
  const base = { viewer: { personId: OWNER, name: "Jordan Lee" }, people: PEOPLE, filters: { status: "all", owner: "" }, today: "2026-12-02", now: NOW };
  const cards = [
    action("ACT-001", { agent: { state: "working", note: "Drafting <the> policy", on: minutesAgo(3), link: "https://example.com/1" } }),
    action("ACT-002", { agent: { state: "needs-you", note: "Pick a vendor", on: minutesAgo(90) }, pendingDecisions: [decision("ACT-002", minutesAgo(1))] }),
    action("ACT-003"),
    action("ACT-004", { agent: { state: "done", on: minutesAgo(200) }, status: "done" }),
    action("ACT-005", { agent: { state: "waiting", note: "Waiting for the vendor's reply", on: minutesAgo(50) }, pendingDecisions: [decision("ACT-005", minutesAgo(70))] })
  ];
  const html = renderActionsPage({ ...base, allActions: cards, actions: cards });
  const card = (id) => html.slice(html.indexOf(`id="${id}"`), html.indexOf("</article>", html.indexOf(`id="${id}"`)));
  assert.match(card("ACT-001"), /<p class="action-agent action-agent-working"><strong>Agent<\/strong> · Working on it · <time datetime="[^"]+">3 min ago<\/time> — Drafting &lt;the&gt; policy <a href="https:\/\/example\.com\/1" target="_blank" rel="noopener noreferrer">Open<\/a><\/p>/);
  assert.match(card("ACT-002"), /<p class="action-agent action-agent-answer">Answer received — the agent picks it up within a few minutes<\/p>/);
  assert.doesNotMatch(card("ACT-002"), /Pick a vendor|Needs you ·/, "the older agent note gives way to the answer");
  assert.doesNotMatch(card("ACT-003"), /action-agent/, "an action the agent has not touched has no line");
  assert.match(card("ACT-004"), /<p class="action-agent action-agent-done"><strong>Agent<\/strong> · Done · <time datetime="[^"]+">3 h ago<\/time><\/p>/);
  assert.match(card("ACT-005"), /<strong>Agent<\/strong> · Waiting · <time datetime="[^"]+">50 min ago<\/time> — Waiting for the vendor&#39;s reply<\/p>/);
  assert.doesNotMatch(card("ACT-005"), /Answer received/, "the agent has spoken since the answer");
  assert.doesNotMatch(html, /when someone next asks the agent to file responses/, "an answer is never described as waiting for someone to ask");

  // The panel sits above the list when the register has agent activity.
  const activity = { enabled: true, ...summarizeAgentActivity({ entries: [], actions: cards, people: PEOPLE, now: NOW }) };
  const withPanel = renderActionsPage({ ...base, allActions: cards, actions: cards, activity, fragment: true });
  assert.ok(withPanel.indexOf('<details class="panel agent-activity" open>') > -1);
  assert.ok(withPanel.indexOf('<details class="panel agent-activity" open>') < withPanel.indexOf('class="action-group action-needs"'));
  assert.match(withPanel, /href="#\/actions\?q=ACT-001&amp;owner=&amp;status=all">ACT-001<\/a>/);
  assert.doesNotMatch(html, /class="panel agent-activity"/);

  // The Actions page keeps the panel short: three finished items, the rest behind Show more.
  const busy = parseAgentActivity(json({ entries: Array.from({ length: 5 }, (_, index) => ({ on: minutesAgo(index + 1), kind: "did", text: `Finished step ${index + 1}` })) }));
  const long = renderActionsPage({ ...base, allActions: cards, actions: cards, activity: { enabled: true, ...summarizeAgentActivity({ entries: busy, actions: cards, people: PEOPLE, now: NOW }) } });
  assert.match(long, /Finished step 3<\/span><small>3 min ago<\/small><\/li><\/ul><details class="agent-activity-more"><summary>Show 2 more<\/summary>/);
});

test("saving an answer says the agent picks it up, in plain words", () => {
  const page = (outcome) => renderActionsPage({ people: PEOPLE, filters: { status: "all", owner: "" }, decided: { actionId: "ACT-001", outcome }, now: NOW });
  for (const outcome of ["approved", "done", "feedback", "rejected"]) {
    const notice = /<p class="panel action-saved" role="status">([^<]+)<\/p>/.exec(page(outcome))[1];
    assert.match(notice, /ACT-001\. The agent picks it up within a few minutes/, outcome);
    assert.doesNotMatch(notice, /pull request|merge|branch|commit|register/i, outcome);
  }
  assert.match(page("progress"), /Progress saved for ACT-001\. The action stays open for the remaining steps\./);
});

test("the browser draws the same panel on the dashboard and loads it with the action summary", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function shortCommit"), APP_SCRIPT.indexOf("const STAGE_PAGE_SUMMARIES"));
  const entries = parseAgentActivity(json({ entries: [{ on: minutesAgo(3), kind: "did", text: "Filed the access review", actionId: "ACT-001" }] }));
  const activity = { enabled: true, ...summarizeAgentActivity({ entries, actions: [action("ACT-001")], people: PEOPLE, now: NOW }) };
  const drawn = vm.runInNewContext(`${source}\nagentActivityPanel(${JSON.stringify(activity)}, { now: ${NOW}, base: "#/actions", className: "dash-card" })`, {});
  assert.equal(drawn, agentActivityPanel(activity, { now: NOW, base: "#/actions", className: "dash-card" }), "one wording for the server page and the dashboard");
  assert.match(drawn, /^<section class="dash-card agent-activity">/);
  assert.match(drawn, /<h4>Done today <span>1<\/span><\/h4>/);
  assert.ok(APP_SCRIPT.includes('fetchJson("/api/agent-activity")'));
  assert.ok(APP_SCRIPT.includes("agentActivityDashboardPanel()"), "the dashboard renders the panel");
  assert.doesNotMatch(APP_SCRIPT.slice(APP_SCRIPT.indexOf("function loadAgentActivity"), APP_SCRIPT.indexOf("function loadAgentActivity") + 900), /setInterval|setTimeout/, "no polling loop of its own");
  for (const name of [".agent-activity", ".agent-activity-groups", ".action-agent", ".action-agent-answer", ".action-agent-working"]) assert.ok(APP_STYLES.includes(name), name);
});

// A hosted workspace with an action register on disk and a bare remote.
async function fixture(context, files = {}) {
  const parent = await mkdtemp(join(tmpdir(), "filegrc-agent-activity-"));
  const root = join(parent, "workspace");
  const remote = join(parent, "remote.git");
  await makeComprehensiveWorkspace(root, "13");
  const owner = (await loadWorkspace(root)).entries.find(({ record }) => record.id === OWNER);
  await writeFile(owner.path, json({ ...owner.record, email: "jordan.lee@example.test" }));
  await writeFile(join(root, "data", "renderer.json"), json({
    id: "renderer-settings", type: "renderer-settings", title: "Renderer settings", showOnboarding: false,
    repositoryMode: "trunk", authoritativeBranch: "main", repositoryRemote: "origin"
  }));
  if (Object.keys(files).length) await mkdir(join(root, "actions"));
  for (const [name, value] of Object.entries(files)) await writeFile(join(root, "actions", name), typeof value === "string" ? value : json(value));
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
      publicUrl: "https://filegrc.example.com"
    }
  });
  context.after(async () => {
    await new Promise((resolve) => running.server.close(resolve));
    await rm(parent, { recursive: true, force: true });
  });
  const cookie = `filegrc_session=${signSession({ personId: OWNER, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET)}`;
  const read = async () => (await fetch(`${running.url}/api/agent-activity`, { headers: { cookie } })).json();
  const page = async (query = "") => (await fetch(`${running.url}/actions${query}`, { headers: { cookie } })).text();
  const decide = (fields) => fetch(`${running.url}/actions`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams(fields).toString()
  });
  return { root, url: running.url, read, page, decide };
}

test("GET /api/agent-activity returns the entries and the groups behind sign-in", async (context) => {
  const recent = (minutes) => minutesAgo(minutes, Date.now());
  // Midday today, so "Done today" holds whatever time the test runs.
  const today = new Date().toISOString().slice(0, 10);
  const { url, read, page } = await fixture(context, {
    "ACT-001.json": action("ACT-001", { agent: { state: "working", note: "Drafting the vendor policy", on: recent(3) } }),
    "ACT-002.json": action("ACT-002", { ownerId: OTHER, due: "2026-11-20" }),
    "activity.json": { entries: [
      { on: `${today}T00:00:00.000Z`, kind: "did", text: "Filed the access review", actionId: "ACT-002", link: "https://example.com/2" },
      { kind: "did", text: "No time, skipped" }
    ] }
  });
  assert.equal((await fetch(`${url}/api/agent-activity`, { redirect: "manual" })).status, 401, "signed-out visitors get nothing");
  const before = Date.now();
  const body = await read();
  assert.ok(body.now >= before && body.now <= Date.now(), "the server clock, for relative times");
  assert.equal(body.exists, true);
  assert.equal(body.enabled, true);
  assert.equal(body.today, today);
  assert.equal(body.doneTodayLimit, 8);
  assert.deepEqual(body.entries, [{ on: `${today}T00:00:00.000Z`, kind: "did", text: "Filed the access review", actionId: "ACT-002", link: "https://example.com/2" }]);
  assert.deepEqual(body.working.map(({ text, actionId }) => [text, actionId]), [["Drafting the vendor policy", "ACT-001"]]);
  assert.deepEqual(body.doneToday.map(({ text }) => text), ["Filed the access review"]);
  assert.deepEqual(body.waitingOnPeople.map(({ personId, count, oldestDue }) => [personId, count, oldestDue]), [[OTHER, 1, "2026-11-20"], [OWNER, 1, "2026-12-10"]]);
  assert.equal(body.waitingOnPeople[1].name.length > 0, true);
  assert.deepEqual(body.waiting, []);

  const html = await page("?fragment=1");
  assert.match(html, /<details class="panel agent-activity" open>/);
  assert.match(html, /<strong>Agent<\/strong> · Working on it · <time datetime="[^"]+">3 min ago<\/time> — Drafting the vendor policy<\/p>/);
  assert.doesNotMatch(html, /activity\.json/, "the log is not reported as a broken action");
});

test("an answer given on the site shows as received until the agent speaks after it", async (context) => {
  const { root, page, decide, read } = await fixture(context, {
    "ACT-001.json": action("ACT-001", { agent: { state: "needs-you", note: "Pick a vendor", on: minutesAgo(20, Date.now()) } })
  });
  assert.match(await page(), /<strong>Agent<\/strong> · Needs you · <time datetime="[^"]+">(20|19) min ago<\/time> — Pick a vendor<\/p>/);
  assert.equal((await decide({ actionId: "ACT-001", decision: "done", note: "Chose the second vendor." })).status, 303);
  const answered = await page("?owner=&status=all");
  assert.match(answered, /<p class="action-agent action-agent-answer">Answer received — the agent picks it up within a few minutes<\/p>/);
  assert.doesNotMatch(answered, /Pick a vendor/);

  // The agent wakes, sees the answer and says so; its line takes over again.
  await writeFile(join(root, "actions", "ACT-001.json"), json(action("ACT-001", { agent: { state: "working", note: "Recording the vendor choice", on: new Date(Date.now() + 1000).toISOString() } })));
  const picked = await page("?owner=&status=all");
  assert.match(picked, /<strong>Agent<\/strong> · Working on it · <time datetime="[^"]+">just now<\/time> — Recording the vendor choice<\/p>/);
  assert.doesNotMatch(picked, /Answer received/);
  assert.equal((await read()).enabled, true);
});

test("a register without agent data has no panel, no agent lines and an empty answer", async (context) => {
  const { read, page } = await fixture(context, { "ACT-001.json": action("ACT-001") });
  const body = await read();
  assert.equal(body.exists, true);
  assert.equal(body.enabled, false);
  assert.deepEqual([body.entries, body.working, body.doneToday, body.waiting], [[], [], [], []]);
  const html = await page();
  assert.doesNotMatch(html, /agent-activity|action-agent/);

  const none = await fixture(context);
  assert.deepEqual(await none.read().then(({ exists, enabled, entries }) => ({ exists, enabled, entries })), { exists: false, enabled: false, entries: [] });
});
