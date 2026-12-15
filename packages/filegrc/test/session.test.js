import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { actionAnswerRevision, actionOptions } from "../src/action-register.js";
import { signSession } from "../src/hosted-auth.js";
import { serveWorkspace } from "../src/server.js";
import { buildSession, findSessionItem, parseSessionFile, sessionItemRevision } from "../src/session.js";
import { renderSessionPage } from "../src/session-page.js";
import { loadWorkspace } from "../src/workspace.js";
import { makeComprehensiveWorkspace } from "./fixtures.js";

const execute = promisify(execFile);
const SESSION_SECRET = "test-session-secret-with-enough-length";
const OWNER = "person-example";
const OTHER = "person-independent-approver-example";
const BRANCH = "action-decisions";
const REPO = "https://github.com/example-org/program";

const git = async (cwd, args) => (await execute("git", args, { cwd })).stdout.trim();
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function action(id, fields = {}) {
  return {
    id, title: `Question ${id}`, ownerId: OWNER, status: "proposed", priority: "p2", blocksPeriodStart: false, due: "2026-11-20",
    question: `What should ${id} say?`, suggestedAnswer: `Suggested answer for ${id}.`, evidence: [], confidence: "medium", kind: "decision",
    source: { type: "agent", ref: "nightly" }, links: [], createdOn: "2026-11-01", updatedOn: "2026-11-01", decision: null, history: [], ...fields
  };
}

const sessionFile = (items, fields = {}) => ({ personId: OWNER, generatedAt: "2026-12-15T07:30:00Z", month: "2026-12", items, ...fields });
const prItem = (number, fields = {}) => ({
  id: `PR-${number}`, kind: "approve", title: `Change ${number}`, what: `Pull request ${number} changes the access policy.`,
  changed: "Two lines.", url: `${REPO}/pull/${number}`, pullRequest: number, ...fields
});

test("a session file lists items and drops malformed ones with a reason", () => {
  const problems = [];
  const parsed = parseSessionFile(JSON.stringify(sessionFile([
    prItem(7),
    { id: "PR-8", kind: "approve", title: "No number", what: "x" },
    { id: "PR-9", kind: "approve", title: "Wrong id", what: "x", pullRequest: 10 },
    { id: "ACT-001", kind: "approve", title: "Poses as an action", what: "x", pullRequest: 11 },
    { id: "REVIEW-schedules", kind: "review", title: "Schedule set", what: "29 schedules.", confirms: [] },
    { id: "REVIEW-sources", kind: "review", title: "Sources", what: "Two decisions.", confirms: ["They still stand."], draft: "# Draft\n\nText." },
    { id: "RATIFY-305", kind: "ratify", title: "Operations Security Procedure v5", what: "Alert review rule added.", url: `${REPO}/pull/305` },
    { id: "FYI-1", kind: "fyi", title: "Vendor list", url: "javascript:alert(1)" },
    prItem(7),
    prItem(12, { url: `${REPO}/pull/999` })
  ])), OWNER, problems);
  assert.deepEqual(parsed.items.map(({ id }) => id), ["PR-7", "REVIEW-sources", "RATIFY-305", "FYI-1"]);
  assert.equal(parsed.items.at(-1).url, undefined, "only https links are kept");
  assert.equal(problems.length, 6);
  assert.match(problems.join("\n"), /PR-12\): its link is not its own pull request/);
  assert.match(problems.join("\n"), /ACT-001\): its id is not PR-/);
  assert.match(problems.join("\n"), /a review needs the list of what the person confirms/);
  assert.match(problems.join("\n"), /PR-7\): its id is repeated/);
  assert.equal(parseSessionFile("{", OWNER, problems), null);
  assert.equal(parseSessionFile(JSON.stringify(sessionFile([], { personId: OTHER })), OWNER, problems), null, "a file for someone else is not this person's session");
});

test("a session queues the person's own items by kind and marks what one click can approve", () => {
  const file = parseSessionFile(JSON.stringify(sessionFile([
    prItem(7, { summarizedAt: "a".repeat(40) }),
    prItem(8),
    prItem(9),
    { id: "REVIEW-sources", kind: "review", title: "Sources", what: "Two decisions.", confirms: ["They still stand."] },
    { id: "RATIFY-305", kind: "ratify", title: "Procedure v5", what: "Alert review rule added." },
    { id: "FYI-1", kind: "fyi", title: "Vendor list" }
  ])), OWNER);
  const actions = [
    action("ACT-001", { kind: "approval", pullRequests: [{ number: 9, url: `${REPO}/pull/9`, headSha: "c".repeat(40) }] }),
    action("ACT-002", { kind: "fix", status: "open", due: "2026-12-01" }),
    action("ACT-003", { kind: "fix", status: "open", due: "2027-01-10" }),
    action("ACT-004", { options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }),
    action("ACT-005", { ownerId: OTHER }),
    action("ACT-006", { blockedBy: [{ label: "Something else" }] }),
    action("ACT-007", { status: "done" })
  ];
  const session = buildSession({
    personId: OWNER, actions, file, today: "2026-12-15", repositoryUrl: REPO,
    heads: new Map([[7, "b".repeat(40)]]), actionRevision: actionAnswerRevision, actionOptions,
    decisions: []
  });
  assert.deepEqual(session.sections.approve.map(({ id }) => id), ["PR-7", "PR-8"], "a pull request an action already covers is listed once, under the action");
  assert.deepEqual(session.sections.review.map(({ id }) => id), ["ACT-001", "REVIEW-sources"]);
  assert.deepEqual(session.sections.decide.map(({ id }) => id), ["ACT-004"]);
  assert.deepEqual(session.sections.task.map(({ id, overdue }) => [id, overdue]), [["ACT-002", true], ["ACT-003", false]]);
  assert.deepEqual(session.counts, { approve: 2, review: 2, decide: 1, task: 2, overdue: 1, ratify: 1, fyi: 1, blocked: 1, oneClick: 3 });

  const seven = findSessionItem(session, "PR-7");
  assert.equal(seven.approvable, true);
  assert.equal(seven.pullRequests[0].url, `${REPO}/pull/7`);
  const elsewhere = buildSession({ personId: OWNER, file: parseSessionFile(JSON.stringify(sessionFile([prItem(7, { url: "https://github.com/other-org/elsewhere/pull/7" })])), OWNER), heads: new Map([[7, "b".repeat(40)]]), repositoryUrl: REPO });
  assert.equal(findSessionItem(elsewhere, "PR-7").pullRequests[0].url, `${REPO}/pull/7`, "an approval names the program repository's pull request, whatever the file links");
  assert.equal(seven.stale, true, "the summary was written for an older version");
  assert.equal(seven.versions, `7:${"b".repeat(40)}`);
  const eight = findSessionItem(session, "PR-8");
  assert.equal(eight.approvable, false, "no known head, no approval");
  assert.match(eight.reason, /could not be read/);
  assert.equal(findSessionItem(session, "ACT-004").approvable, false);
  assert.match(findSessionItem(session, "ACT-004").reason, /options/);
  assert.equal(findSessionItem(session, "ACT-001").sign, true);
  assert.equal(findSessionItem(session, "ACT-005"), null, "someone else's action is never in this session");

  // An approval of the same head is shown as approved; one of an older head is not.
  const approval = (headSha) => ({ id: "20261215T080000000Z-abcdef", actionId: "PR-7", outcome: "approved", by: OWNER, on: "2026-12-15T08:00:00.000Z", pullRequest: { number: 7, headSha } });
  const after = (decisions) => findSessionItem(buildSession({ personId: OWNER, actions: [], file, heads: new Map([[7, "b".repeat(40)]]), decisions }), "PR-7");
  assert.equal(after([approval("b".repeat(40))]).approvable, false);
  assert.equal(after([approval("b".repeat(40))]).approved.on, "2026-12-15T08:00:00.000Z");
  assert.equal(after([approval("a".repeat(40))]).approved, null, "the pull request moved, so the old approval does not count");
  assert.equal(after([{ ...approval("b".repeat(40)), by: OTHER }]).approved, null, "someone else's approval is not theirs");
});

test("the page shows each item's sentence, what changed, the version and the draft a review confirms", () => {
  const file = parseSessionFile(JSON.stringify(sessionFile([
    prItem(7, { title: "Policy <b>bold</b>", ifApproved: "The new text becomes the approved version." }),
    { id: "REVIEW-sources", kind: "review", title: "Sources", what: "Two decisions.", changed: "One field.", confirms: ["They still stand."], draft: "# Draft\n\nRationale text." },
    { id: "FYI-1", kind: "fyi", title: "Vendor list", what: "Deel removed.", url: `${REPO}/pull/336` }
  ])), OWNER);
  const session = buildSession({ personId: OWNER, actions: [action("ACT-002", { kind: "fix", status: "open", due: "2026-12-01" })], file, heads: new Map([[7, "b".repeat(40)]]), today: "2026-12-15", actionRevision: actionAnswerRevision, actionOptions });
  const people = [{ id: OWNER, title: "Jordan Lee" }];
  const own = renderSessionPage({ viewer: { personId: OWNER, name: "Jordan Lee" }, personId: OWNER, session, people, today: "2026-12-15" });
  assert.match(own, /<h1 class="action-heading">My session<\/h1>/);
  assert.match(own, /Policy &lt;b&gt;bold&lt;\/b&gt;/);
  assert.match(own, /Pull request 7 changes the access policy\./);
  assert.match(own, /<strong>What changed:<\/strong> Two lines\./);
  assert.match(own, /Approves pull request <a href="https:\/\/github\.com\/example-org\/program\/pull\/7\/files"[^>]*>#7<\/a> at version <code>bbbbbbb<\/code>/);
  assert.match(own, new RegExp(`name="versions:PR-7" value="7:${"b".repeat(40)}"`));
  assert.match(own, new RegExp(`name="revision:PR-7" value="${sessionItemRevision(file.items[0])}"`));
  assert.match(own, /name="item" value="PR-7"/);
  assert.match(own, /You are confirming:<\/strong><\/p><ol><li>They still stand\.<\/li><\/ol>/);
  assert.match(own, /Rationale text\./);
  assert.match(own, /name="confirm" value="REVIEW-sources"[^>]*> I have read the draft and I confirm the points above/);
  assert.doesNotMatch(own, /name="item" value="REVIEW-sources"/, "Select all never ticks a review");
  assert.match(own, /Approve selected/);
  assert.match(own, /Overdue/);

  // Anyone else reads the same queue but gets no way to approve it.
  for (const viewer of [{ personId: OTHER, name: "Sam", isAdmin: true }, null]) {
    const other = renderSessionPage({ viewer, personId: OWNER, session, people, today: "2026-12-15" });
    assert.match(other, /Jordan&#39;s session|Jordan's session/);
    assert.doesNotMatch(other, /type="submit"/);
    assert.doesNotMatch(other, /type="checkbox"/);
    assert.match(other, /Only Jordan Lee can approve these/);
  }
});

// A workspace with an action register and a session file, pushed to a bare remote.
async function fixture(context, items) {
  const parent = await mkdtemp(join(tmpdir(), "filegrc-session-"));
  const root = join(parent, "workspace");
  const remote = join(parent, "remote.git");
  await makeComprehensiveWorkspace(root, "13");
  for (const entry of (await loadWorkspace(root)).entries.filter(({ record }) => ["policy", "document", "training"].includes(record.type))) {
    const record = { ...entry.record, status: "approved" };
    for (const field of ["effectiveOn", "activationBasis", "activatedOn", "activatedByIds", "activatedContentRevisions"]) delete record[field];
    await writeFile(entry.path, json(record));
  }
  const owner = (await loadWorkspace(root)).entries.find(({ record }) => record.id === OWNER);
  await writeFile(owner.path, json({ ...owner.record, email: "jordan.lee@example.test" }));
  await writeFile(join(root, "data", "renderer.json"), json({
    id: "renderer-settings", type: "renderer-settings", title: "Renderer settings", showOnboarding: false,
    repositoryMode: "trunk", authoritativeBranch: "main", repositoryRemote: "origin"
  }));
  await mkdir(join(root, "actions", "sessions"), { recursive: true });
  await writeFile(join(root, "actions", "ACT-001.json"), json(action("ACT-001", { kind: "approval", links: [`${REPO}/pull/9`] })));
  await writeFile(join(root, "actions", "ACT-002.json"), json(action("ACT-002", { ownerId: OTHER })));
  await writeFile(join(root, "actions", "sessions", `${OWNER}.json`), json(sessionFile(items)));
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["config", "user.name", "FileGRC Server"]);
  await git(root, ["config", "user.email", "server@example.test"]);
  await git(root, ["config", "commit.gpgSign", "false"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Create test workspace"]);
  await git(parent, ["init", "--bare", "--initial-branch=main", remote]);
  await git(root, ["remote", "add", "origin", remote]);
  await git(root, ["push", "-u", "origin", "main"]);
  const pushHead = async (number, message) => {
    const commit = await git(root, ["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", message]);
    await git(root, ["push", "--force", "origin", `${commit}:refs/pull/${number}/head`]);
    return commit;
  };
  const running = await serveWorkspace(root, {
    port: 0, env: {}, actionRefreshMs: 0, actionPullRequestRepository: "Example-Org/Program",
    hostedAuth: {
      clientId: "test-client.apps.example.com", clientSecret: "test-client-secret", allowedDomain: "example.test",
      sessionSecret: SESSION_SECRET, publicUrl: "https://filegrc.example.com", adminEmails: ["sam@example.test"]
    }
  });
  context.after(async () => {
    await new Promise((resolve) => running.server.close(resolve));
    await rm(parent, { recursive: true, force: true });
  });
  const as = (personId) => `filegrc_session=${signSession({ personId, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET)}`;
  const page = async (personId, query = "") => {
    const response = await fetch(`${running.url}/session${query}`, { headers: { cookie: as(personId) } });
    return { status: response.status, body: await response.text() };
  };
  const approve = async (personId, fields) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const entry of [].concat(value)) body.append(key, entry);
    const response = await fetch(`${running.url}/session`, {
      method: "POST", redirect: "manual",
      headers: { cookie: as(personId), "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
      body: body.toString()
    });
    return { status: response.status, body: await response.text() };
  };
  const decisions = async () => {
    const listing = await git(remote, ["ls-tree", "-r", "--name-only", BRANCH]).catch(() => "");
    return Promise.all((listing ? listing.split("\n") : []).map(async (file) => ({ file, ...JSON.parse(await git(remote, ["show", `${BRANCH}:${file}`])) })));
  };
  // The hidden fields the page carries for one item, as a browser would send them.
  const seen = (body, id) => ({
    [`revision:${id}`]: new RegExp(`name="revision:${id}" value="([^"]*)"`).exec(body)?.[1] ?? "",
    [`versions:${id}`]: new RegExp(`name="versions:${id}" value="([^"]*)"`).exec(body)?.[1] ?? ""
  });
  return { root, remote, url: running.url, as, page, approve, decisions, pushHead, seen };
}

test("one click approves every selected item as its own decision, bound to the head the person saw", async (context) => {
  const { remote, root, page, approve, decisions, pushHead, seen } = await fixture(context, [
    prItem(7), prItem(8),
    { id: "REVIEW-sources", kind: "review", title: "Sources", what: "Two decisions.", confirms: ["They still stand."], draft: "Rationale text." }
  ]);
  const seven = await pushHead(7, "Seven");
  const eight = await pushHead(8, "Eight");
  const nine = await pushHead(9, "Nine");

  const shown = await page(OWNER);
  assert.equal(shown.status, 200);
  assert.match(shown.body, /My session/);
  assert.match(shown.body, new RegExp(`name="versions:PR-7" value="7:${seven}"`));
  assert.match(shown.body, new RegExp(`name="versions:ACT-001" value="9:${nine}"`), "an action's own pull request is bound the same way");

  const result = await approve(OWNER, {
    person: OWNER, item: ["PR-7", "PR-8"], confirm: ["REVIEW-sources", "ACT-001"],
    ...seen(shown.body, "PR-7"), ...seen(shown.body, "PR-8"), ...seen(shown.body, "REVIEW-sources"), ...seen(shown.body, "ACT-001")
  });
  assert.equal(result.status, 200, result.body);
  assert.match(result.body, /<strong>4 approved\.<\/strong>/);

  const saved = await decisions();
  assert.equal(saved.length, 4, "one decision file per item");
  const by = Object.fromEntries(saved.map((decision) => [decision.actionId, decision]));
  assert.equal(by["PR-7"].file, `actions/decisions/PR-7/${by["PR-7"].id}.json`);
  assert.deepEqual(by["PR-7"].pullRequest, { url: `${REPO}/pull/7`, number: 7, headSha: seven });
  assert.deepEqual(by["PR-8"].pullRequest, { url: `${REPO}/pull/8`, number: 8, headSha: eight });
  assert.deepEqual(by["ACT-001"].pullRequest, { url: `${REPO}/pull/9`, number: 9, headSha: nine });
  assert.equal(by["ACT-001"].approvedAnswer, "Suggested answer for ACT-001.");
  assert.equal(by["ACT-001"].actionStatusBefore, "proposed");
  assert.equal(by["REVIEW-sources"].pullRequest, undefined);
  assert.match(by["REVIEW-sources"].approvedAnswer, /Confirmed:\n1\. They still stand\.\n\nDraft:\nRationale text\./);
  for (const decision of saved) {
    assert.equal(decision.outcome, "approved");
    assert.equal(decision.by, OWNER);
    assert.equal(decision.email, "jordan.lee@example.test");
    assert.equal(decision.session.personId, OWNER);
  }
  assert.equal(new Set(saved.map(({ id }) => id)).size, 4);
  const authors = await git(remote, ["log", "--format=%ae", BRANCH]);
  assert.deepEqual([...new Set(authors.split("\n"))], ["jordan.lee@example.test"], "every decision commit is authored by the person");
  assert.equal(await git(remote, ["rev-parse", "main"]), await git(root, ["rev-parse", "main"]), "main never moves");

  // Approved items stay on the page as approved and cannot be approved twice.
  const after = await page(OWNER);
  assert.match(after.body, /Approved by you on \d{4}-\d{2}-\d{2} at version <code>/);
  assert.doesNotMatch(after.body, /name="item" value="PR-7"/);
  const again = await approve(OWNER, { person: OWNER, item: "PR-7", ...seen(shown.body, "PR-7") });
  assert.match(again.body, /You already approved this version/);
  assert.equal((await decisions()).length, 4);
});

test("an item whose pull request moved after the page loaded is refused; the others are saved", async (context) => {
  const { page, approve, decisions, pushHead, seen } = await fixture(context, [prItem(7), prItem(8)]);
  await pushHead(7, "Seven");
  const eight = await pushHead(8, "Eight");
  await pushHead(9, "Nine");
  const shown = await page(OWNER);
  const moved = await pushHead(7, "Seven, pushed after the page loaded");

  const result = await approve(OWNER, { person: OWNER, item: ["PR-7", "PR-8"], ...seen(shown.body, "PR-7"), ...seen(shown.body, "PR-8") });
  assert.equal(result.status, 200);
  assert.match(result.body, /<strong>1 approved\.<\/strong>/);
  assert.match(result.body, /<strong>1 not approved:<\/strong>/);
  assert.match(result.body, /PR-7<\/a>: The pull request changed since you opened this page/);
  const saved = await decisions();
  assert.deepEqual(saved.map(({ actionId }) => actionId), ["PR-8"]);
  assert.equal(saved[0].pullRequest.headSha, eight);

  // No version, a made-up version, or a changed summary is refused too.
  for (const fields of [{}, { "versions:PR-7": `7:${"0".repeat(40)}` }, { "versions:PR-7": `7:${moved}`, "revision:PR-7": "0000000000000000" }]) {
    const refused = await approve(OWNER, { person: OWNER, only: "PR-7", "revision:PR-7": seen(shown.body, "PR-7")["revision:PR-7"], ...fields });
    assert.match(refused.body, /not approved/);
  }
  assert.equal((await decisions()).length, 1);

  // Reloading shows the new version, and that one can be approved.
  const reloaded = await page(OWNER);
  const approved = await approve(OWNER, { person: OWNER, only: "PR-7", ...seen(reloaded.body, "PR-7") });
  assert.match(approved.body, /<strong>1 approved\.<\/strong>/);
  assert.equal((await decisions()).find(({ actionId }) => actionId === "PR-7").pullRequest.headSha, moved);
});

test("nobody approves for the person: not an admin, not another owner, not a signed-out request", async (context) => {
  const { url, page, approve, decisions, pushHead, seen } = await fixture(context, [
    prItem(7), { id: "REVIEW-sources", kind: "review", title: "Sources", what: "Two decisions.", confirms: ["They still stand."] }
  ]);
  await pushHead(7, "Seven");
  await pushHead(9, "Nine");
  const shown = await page(OWNER);
  const fields = { person: OWNER, item: "PR-7", confirm: "ACT-001", ...seen(shown.body, "PR-7"), ...seen(shown.body, "ACT-001") };

  // Another signed-in person can read the queue, without any way to approve.
  const reader = await page(OTHER, `?person=${OWNER}`);
  assert.equal(reader.status, 200);
  assert.match(reader.body, /Change 7/);
  assert.doesNotMatch(reader.body, /type="submit"/);

  const other = await approve(OTHER, fields);
  assert.equal(other.status, 403);
  assert.match(other.body, /Only the person a session belongs to can approve its items/);
  // Naming their own session does not let them approve someone else's items either.
  const own = await approve(OTHER, { ...fields, person: OTHER });
  assert.match(own.body, /no longer in your session/);
  const signedOut = await fetch(`${url}/session`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams(fields).toString()
  });
  assert.notEqual(signedOut.status, 200);
  const crossOrigin = await fetch(`${url}/session`, {
    method: "POST", redirect: "manual",
    headers: { cookie: `filegrc_session=${signSession({ personId: OWNER, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET)}`, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    body: new URLSearchParams(fields).toString()
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await decisions()).length, 0, "nothing was recorded");

  // A review is signed only with its own box ticked.
  const unticked = await approve(OWNER, { person: OWNER, only: "REVIEW-sources", ...seen(shown.body, "REVIEW-sources") });
  assert.match(unticked.body, /Tick the box to confirm you read the draft/);
  assert.equal((await decisions()).length, 0);
  const ticked = await approve(OWNER, { person: OWNER, only: "REVIEW-sources", confirm: "REVIEW-sources", ...seen(shown.body, "REVIEW-sources") });
  assert.match(ticked.body, /<strong>1 approved\.<\/strong>/);
  assert.equal((await decisions()).length, 1);
});
