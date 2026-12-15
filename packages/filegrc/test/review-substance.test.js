import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeComprehensiveWorkspace } from "./fixtures.js";
import { makeScheduleReviewFixture } from "./schedule-review-fixture.js";
import { commitWorkspaceFiles, initializeExistingModel12Workspace, writeJson } from "./helpers.js";
import { adoptWorkflowRuntime } from "./fixtures/workflow-runtime.js";
import { applicabilityReviewIsCurrent, applicabilityScopeRevision } from "../src/applicability-scope.js";
import { assessCollectionReview } from "../src/collection-review.js";
import { collectionReviewDecisionMatches } from "../src/collection-revision.js";
import { scopedCollectionRecords } from "../src/collection-scope.js";
import { resolveProgram } from "../src/program.js";
import { applicabilitySubstance, reviewValidThrough, reviewWithinValidity } from "../src/review-substance.js";
import { scheduleReviewPacket } from "../src/schedule-review-packet.js";
import { currentCalendarDate } from "../src/time.js";
import { loadWorkspace } from "../src/workspace.js";

const monthsAgo = (months) => {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString().slice(0, 10);
};

test("a review is valid for twelve months from reviewedOn", () => {
  assert.equal(reviewValidThrough("2026-12-08"), "2027-12-08");
  assert.equal(reviewValidThrough("2024-02-29"), "2025-02-28");
  assert.equal(reviewWithinValidity("2026-12-08", "2026-12-08"), true);
  assert.equal(reviewWithinValidity("2026-12-08", "2027-12-07"), true);
  assert.equal(reviewWithinValidity("2026-12-08", "2027-12-08"), false);
  assert.equal(reviewWithinValidity("2026-12-08", "2026-12-07"), false, "a review cannot be valid before it was made");
  assert.equal(reviewWithinValidity("not-a-date", "2027-01-01"), false);
});

test("applicability substance ignores links and status flips but not the statement, owner or whether it applies", () => {
  const control = { id: "control-a", type: "control", status: "planned", statement: "Access is reviewed.", ownerIds: ["person-a"], systemIds: ["system-a"] };
  const base = applicabilitySubstance(control);
  assert.equal(applicabilitySubstance({ ...control, status: "implemented" }), base);
  assert.equal(applicabilitySubstance({ ...control, systemIds: ["system-a", "system-b"], requirementIds: ["requirement-a"], policyIds: ["policy-a"] }), base);
  assert.notEqual(applicabilitySubstance({ ...control, statement: "Access is reviewed each quarter." }), base);
  assert.notEqual(applicabilitySubstance({ ...control, ownerIds: ["person-b"] }), base);
  assert.notEqual(applicabilitySubstance({ ...control, status: "not-applicable" }), base);
  const coverage = { id: "source-coverage-a", type: "source-coverage", status: "active", sourceFamilyId: "training-acknowledgement",
    coverageKind: "not-applicable", componentId: "component-a", scopeResourceIds: ["program-a"], ownerIds: ["person-a"] };
  assert.equal(applicabilitySubstance({ ...coverage, retentionScheduleItemIds: ["retention-schedule-item-a"] }), applicabilitySubstance(coverage));
  assert.notEqual(applicabilitySubstance({ ...coverage, componentId: "component-b" }), applicabilitySubstance(coverage));
  assert.equal(applicabilitySubstance({ id: "vendor-a", type: "vendor" }), null, "types without a chosen substance keep the exact binding");
});

test("an applicability review survives an added link and goes stale when the statement changes or after twelve months", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-review-substance-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await makeComprehensiveWorkspace(root, "13");
  await adoptWorkflowRuntime(root);
  await initializeExistingModel12Workspace(root);
  let loaded = await loadWorkspace(root);
  const program = resolveProgram(loaded);
  const today = currentCalendarDate(loaded.workspace.timezone);
  const entry = loaded.entries.find(({ record }) => record.type === "control" && program.controlIds.includes(record.id));
  const reviewed = (reviewedOn) => ({ decision: "applicable", rationale: "Applies to the service.", reviewedByIds: ["person-example"], reviewedOn,
    scopeRevision: applicabilityScopeRevision(entry.record, program, loaded.resources, loaded.model) });
  const review = reviewed(today);
  const stored = { ...entry.record, applicabilityReview: review };
  await writeJson(entry.path, stored);
  await commitWorkspaceFiles(root, "Record the applicability review");
  const current = async (candidate = review) => {
    loaded = await loadWorkspace(root);
    const record = loaded.resources.find(({ id }) => id === entry.record.id);
    return applicabilityReviewIsCurrent(candidate, record, resolveProgram(loaded), loaded.resources, loaded.model, loaded.root);
  };
  assert.equal(await current(), true);

  // An added link changes the stored hash input but not the substance.
  await writeJson(entry.path, { ...stored, externalIds: { ...(stored.externalIds || {}), internal: "CTL-900" } });
  await commitWorkspaceFiles(root, "Add an external identifier");
  loaded = await loadWorkspace(root);
  const linked = loaded.resources.find(({ id }) => id === entry.record.id);
  assert.notEqual(applicabilityScopeRevision(linked, resolveProgram(loaded), loaded.resources, loaded.model), review.scopeRevision,
    "the exact hash no longer matches");
  assert.equal(linked.applicabilityReview.scopeRevision, review.scopeRevision, "the stored review is not rewritten");
  assert.equal(await current(), true, "the review stays valid while the substance is unchanged");
  assert.equal(await current({ ...review, reviewedOn: monthsAgo(13) }), false, "after twelve months a changed record needs a fresh review");
  assert.equal(await current({ ...review, scopeRevision: `filegrc:applicability-scope:v1:sha256:${"0".repeat(64)}` }), false,
    "a hash that never matched any committed snapshot is not accepted");

  await writeJson(entry.path, { ...linked, statement: `${linked.statement} It now also covers contractors.` });
  await commitWorkspaceFiles(root, "Change the control statement");
  assert.equal(await current(), false, "a changed statement is a change of substance");
});

test("a schedule set review survives non-substance changes and goes stale when an owner changes or after twelve months", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-schedule-substance-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await makeScheduleReviewFixture(root, 1);
  let loaded = await loadWorkspace(root);
  assert.equal(assessCollectionReview(loaded, "obligation").complete, true, "the fixture review is current");
  const obligation = loaded.entries.find(({ record }) => record.type === "obligation");
  const linkedId = [...(obligation.record.controlIds || []), ...(obligation.record.policyIds || [])][0];
  const linked = loaded.entries.find(({ record }) => record.id === linkedId);
  assert.ok(linked, "the fixture schedule links a Control or Policy");

  // A linked record changes: the exact reviewed hash no longer matches.
  await writeJson(linked.path, { ...linked.record, title: `${linked.record.title} (renamed)` });
  await commitWorkspaceFiles(root, "Rename a linked record");
  loaded = await loadWorkspace(root);
  const assessment = assessCollectionReview(loaded, "obligation");
  assert.equal(assessment.complete, true, "a change to a linked record does not reopen the schedule review");
  const review = assessment.review;
  const program = resolveProgram(loaded);
  const records = scopedCollectionRecords(loaded, "obligation", program);
  const nextYear = `${Number(review.reviewedOn.slice(0, 4)) + 1}${review.reviewedOn.slice(4)}`;
  assert.equal(collectionReviewDecisionMatches(loaded, "obligation", review, records, { programId: program.id, asOf: nextYear }), false,
    "twelve months after reviewedOn the substance route ends");
  const packet = scheduleReviewPacket(loaded, program, review, null);
  assert.equal(packet.rows.find(({ obligationId }) => obligationId === obligation.record.id).state, "changed",
    "the withdrawn proposal is still a row change the reviewer sees");

  const owner = loaded.resources.find(({ type, status, id }) => type === "person" && status === "active" && !(obligation.record.ownerIds || []).includes(id));
  const current = loaded.entries.find(({ record }) => record.id === obligation.record.id);
  await writeJson(current.path, { ...current.record, ownerIds: [owner.id] });
  await commitWorkspaceFiles(root, "Change the schedule owner");
  loaded = await loadWorkspace(root);
  assert.equal(assessCollectionReview(loaded, "obligation").complete, false, "a new owner is a change of substance");
});
