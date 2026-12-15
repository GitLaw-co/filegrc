import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runCli } from "../src/cli.js";
import { createResource, currentCalendarDate, loadWorkspace, updateResource, validateWorkspace } from "../src/index.js";
import {
  listInterimChanges, planInterimChange, planInterimRatification, ratifyInterimChanges, recordInterimChange
} from "../src/interim-change-commands.js";
import {
  DEFAULT_INTERIM_RATIFICATION_DAYS, approvedContentCandidates, currentInterimChange, interimChangeIssues,
  interimRatificationDays, openInterimChanges, unratifiedInterimChanges
} from "../src/interim-changes.js";
import { captureCli, makeWorkspace, writeJson } from "./helpers.js";

const POLICY = "policy-access";
const errors = (result, code) => result.diagnostics.filter((item) => item.severity === "error" && (!code || item.code === code));

async function policyWorkspace(context) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-interim-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await makeWorkspace(root);
  await writeJson(join(root, "data", "workspace.json"), { dataModelVersion: "13", id: "workspace", type: "workspace",
    title: "Test SOC 2 Program", organizationName: "Test Organization", timezone: "UTC" });
  await createResource(root, { id: POLICY, type: "policy", title: "Access Policy", status: "draft", ownerIds: ["person-owner"] },
    { content: { content: "# Access Policy\n\nAccess is approved before it is granted." } });
  const entry = (await loadWorkspace(root)).entries.find(({ record }) => record.id === POLICY);
  await updateResource(root, "policy", POLICY, { ...entry.record, status: "approved", approverIds: ["person-approver"],
    approvedOn: currentCalendarDate("UTC") }, { expectedRevision: entry.revision });
  return root;
}

const policy = async (root) => (await loadWorkspace(root)).entries.find(({ record }) => record.id === POLICY);
const markdown = (root) => join(root, "data", "policies", `${POLICY}.md`);

test("the owner approves an interim change and the independent approval stays as recorded", async (context) => {
  const root = await policyWorkspace(context);
  const approved = (await policy(root)).record;
  const original = await readFile(markdown(root), "utf8");
  await appendFile(markdown(root), "\nAccess is removed on the leaver's last day.\n");
  assert.match(errors(await validateWorkspace(root), "approval-content-changed")[0].message, /interim-changes record policy-access/);

  await assert.rejects(planInterimChange(root, POLICY, { approvedByIds: ["person-owner"] }), /Say what changed/);
  await assert.rejects(planInterimChange(root, POLICY, { summary: "Leaver rule." }), /Name the Person/);
  await assert.rejects(planInterimChange(root, POLICY, { approvedByIds: ["person-owner"], summary: "Leaver rule.", approvedOn: "2020-01-01" }), /Do not backdate/);
  await assert.rejects(recordInterimChange(root, POLICY, { approvedByIds: ["person-owner"], summary: "Leaver rule." }), /--preview/);
  const result = await recordInterimChange(root, POLICY, { approvedByIds: ["person-owner"], summary: "Leaver rule.", confirmed: true });
  assert.equal(result.entry.approvedOn, currentCalendarDate("UTC"));

  const changed = (await policy(root)).record;
  assert.equal(changed.status, "approved", "the record stays approved");
  for (const field of ["approverIds", "approvedOn", "approvedContentRevisions"]) {
    assert.deepEqual(changed[field], approved[field], `${field} still records the independent approval`);
  }
  assert.deepEqual(changed.interimChanges[0].approvedByIds, ["person-owner"]);
  assert.notDeepEqual(changed.interimChanges[0].contentRevisions, approved.approvedContentRevisions);
  assert.equal(errors(await validateWorkspace(root)).length, 0, "validation accepts the latest interim change");
  await assert.rejects(planInterimChange(root, POLICY, { approvedByIds: ["person-owner"], summary: "Again." }), /Nothing to record/);

  // Text that matches neither the approval nor the latest interim change fails.
  await appendFile(markdown(root), "\nUnapproved line.\n");
  assert.equal(errors(await validateWorkspace(root), "approval-content-changed").length, 1);
  // The independently approved text itself always passes.
  await writeFile(markdown(root), original);
  assert.equal(errors(await validateWorkspace(root)).length, 0);
});

test("unratified interim changes are listed, warn after the limit and need an independent ratifier", async (context) => {
  const root = await policyWorkspace(context);
  await appendFile(markdown(root), "\nAccess is removed on the leaver's last day.\n");
  await recordInterimChange(root, POLICY, { approvedByIds: ["person-owner"], summary: "Leaver rule.", confirmed: true });
  const today = currentCalendarDate("UTC");

  const listed = await listInterimChanges(root);
  assert.equal(listed.count, 1);
  assert.equal(listed.limitDays, DEFAULT_INTERIM_RATIFICATION_DAYS);
  assert.deepEqual([listed.unratified[0].resourceId, listed.unratified[0].overdue, listed.unratified[0].approvedOn], [POLICY, false, today]);
  const cli = JSON.parse((await captureCli(runCli, ["interim-changes", "--json", "--root", root])).stdout);
  assert.equal(cli.unratified[0].summary, "Leaver rule.");

  const later = new Date(Date.parse(`${today}T00:00:00Z`) + 121 * 86_400_000).toISOString().slice(0, 10);
  const overdue = await listInterimChanges(root, { asOf: later });
  assert.equal(overdue.overdue, 1, "past 120 days it is flagged");
  assert.equal(errors(await validateWorkspace(root)).length, 0, "waiting for ratification is never an error");

  const self = await planInterimRatification(root, { ratifiedByIds: ["person-owner"] });
  assert.equal(self.ratified.length, 0);
  assert.match(self.skipped[0].reason, /independent/);
  await assert.rejects(ratifyInterimChanges(root, { ratifiedByIds: ["person-owner"], confirmed: true }), /owned or was approved by them/);
  await assert.rejects(planInterimRatification(root, { ratifiedByIds: ["person-approver"], ratifiedOn: "2020-01-01" }), /Do not backdate/);
  const ratified = await ratifyInterimChanges(root, { ratifiedByIds: ["person-approver"], confirmed: true });
  assert.equal(ratified.ratified.length, 1);
  const record = (await policy(root)).record;
  assert.deepEqual([record.interimChanges[0].ratifiedByIds, record.interimChanges[0].ratifiedOn], [["person-approver"], today]);
  assert.equal((await listInterimChanges(root)).count, 0);
  assert.equal(errors(await validateWorkspace(root)).length, 0);

  // A hand-written ratification by the owner is rejected.
  const entry = await policy(root);
  await writeJson(entry.path, { ...entry.record, interimChanges: [{ ...entry.record.interimChanges[0], ratifiedByIds: ["person-owner"] }] });
  assert.match(errors(await validateWorkspace(root), "invalid-interim-change").map(({ message }) => message).join(" "), /independent of the record's owners/);
});

test("interim change rules: order, dates, binding and the configurable limit", () => {
  const people = new Map([["person-owner", { id: "person-owner", type: "person", status: "active" }],
    ["person-approver", { id: "person-approver", type: "person", status: "active" }]]);
  const revision = `filegrc:content:v1:sha256:${"a".repeat(64)}`;
  const entry = { version: "1.1", approvedByIds: ["person-owner"], approvedOn: "2026-12-15", contentRevisions: { "policies/p.md": revision }, summary: "Changed." };
  const record = { id: "policy-p", type: "policy", status: "approved", ownerIds: ["person-owner"], approverIds: ["person-approver"],
    approvedOn: "2026-06-01", approvedContentRevisions: { "policies/p.md": `filegrc:content:v1:sha256:${"b".repeat(64)}` }, interimChanges: [entry] };
  const issues = (candidate) => interimChangeIssues(candidate, people, { today: "2026-12-20" }).errors.join(" ");
  assert.equal(issues(record), "");
  assert.match(issues({ ...record, status: "draft" }), /only allowed on an approved or active record/);
  assert.match(issues({ ...record, interimChanges: [{ ...entry, approvedOn: "2026-12-25" }] }), /future/);
  assert.match(issues({ ...record, interimChanges: [entry, { ...entry, approvedOn: "2026-12-01" }] }), /date order/);
  assert.match(issues({ ...record, interimChanges: [{ ...entry, contentRevisions: {} }] }), /exact Markdown revision/);
  assert.match(issues({ ...record, interimChanges: [{ ...entry, summary: " " }] }), /what changed/);
  assert.match(issues({ ...record, interimChanges: [{ ...entry, ratifiedOn: "2026-12-16" }] }), /both ratifiedByIds and ratifiedOn/);
  assert.match(issues({ ...record, interimChanges: [{ ...entry, ratifiedByIds: ["person-approver"], ratifiedOn: "2026-12-10" }] }), /before the change was approved/);
  assert.equal(issues({ ...record, interimChanges: [{ ...entry, ratifiedByIds: ["person-approver"], ratifiedOn: "2026-12-16" }] }), "");

  assert.equal(currentInterimChange(record), entry);
  assert.equal(approvedContentCandidates(record).length, 2);
  // A later independent approval covers the changes made before it.
  const reapproved = { ...record, approvedOn: "2027-01-10" };
  assert.deepEqual(openInterimChanges(reapproved), []);
  assert.equal(approvedContentCandidates(reapproved).length, 1);
  assert.equal(unratifiedInterimChanges([reapproved], { asOf: "2027-06-01" }).length, 0);

  const workspace = { id: "workspace", type: "workspace", timezone: "UTC" };
  assert.equal(interimRatificationDays(workspace), 120);
  assert.equal(interimRatificationDays({ ...workspace, interimChangeRatificationDays: 30 }), 30);
  const waiting = (resources, asOf) => unratifiedInterimChanges(resources, { asOf })[0];
  assert.equal(waiting([workspace, record], "2027-04-14").overdue, false, "day 120 is still inside the limit");
  assert.equal(waiting([workspace, record], "2027-04-15").overdue, true);
  assert.equal(waiting([{ ...workspace, interimChangeRatificationDays: 30 }, record], "2027-01-15").overdue, true);
});

test("program readiness lists unratified interim changes and keeps the record approved", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-interim-readiness-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const { makeComprehensiveWorkspace } = await import("./fixtures.js");
  const { assessProgramReadiness } = await import("../src/program-readiness.js");
  await makeComprehensiveWorkspace(root, "13");
  const before = await assessProgramReadiness(root);
  assert.deepEqual(before.interimChanges, { limitDays: 120, unratified: [], overdue: 0 });
  const policies = before.stages.find(({ id }) => id === "policies").items;
  const target = policies.find(({ id, status, resourceType }) => id.startsWith("policy-") && resourceType === "policy" && status === "complete");
  assert.ok(target, "the fixture has an independently approved Policy");
  const loaded = await loadWorkspace(root);
  const record = loaded.resources.find(({ id }) => id === target.resourceId);
  const owner = [...(await import("../src/parties.js")).currentPartyPeople(record.ownerIds, new Map(loaded.resources.map((item) => [item.id, item])))][0];
  await appendFile(join(root, "data", "policies", `${record.id}.md`), "\nManagement added this rule between independent approvals.\n");
  await recordInterimChange(root, record.id, { approvedByIds: [owner], summary: "Added one rule.", confirmed: true });

  const after = await assessProgramReadiness(root);
  assert.equal(after.interimChanges.unratified.length, 1);
  assert.equal(after.interimChanges.unratified[0].resourceId, record.id);
  const afterPolicies = after.stages.find(({ id }) => id === "policies").items;
  assert.equal(afterPolicies.find(({ id }) => id === target.id).status, "complete", "the owner-approved change leaves the Policy approved");
  const waiting = afterPolicies.find(({ id }) => id === "interim-changes-ratification");
  assert.equal(waiting.status, "info", "waiting for ratification is not an action or an error");
  assert.equal(waiting.warning, undefined);
  assert.equal(after.stages.find(({ id }) => id === "policies").counts.action, before.stages.find(({ id }) => id === "policies").counts.action);

  const later = new Date(Date.now() + 125 * 86_400_000).toISOString().slice(0, 10);
  const overdue = await assessProgramReadiness(root, { asOf: later });
  assert.equal(overdue.interimChanges.overdue, 1);
  const flagged = overdue.stages.find(({ id }) => id === "policies").items.find(({ id }) => id === "interim-changes-ratification");
  assert.deepEqual([flagged.status, flagged.warning], ["info", true], "past the limit it is a warning, still not an error");
});
