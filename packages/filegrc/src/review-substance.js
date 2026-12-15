import { createHash } from "node:crypto";
import { parseCalendarDate } from "./recurrence.js";

// A review confirms what a record is, not every field it carries. A recorded
// review stays valid for REVIEW_VALIDITY_MONTHS from reviewedOn while the
// substance below is unchanged. Status flips, added links, procedure text and
// evidence are not substance.
//
// The stored review is never rewritten. Its hash still identifies exactly what
// was reviewed, and FileGRC first proves the review against Git history as it
// was recorded. Only then does it compare the substance at that time with the
// substance now.
export const REVIEW_VALIDITY_MONTHS = 12;

// Applicability decisions: what the record says, who answers for it and
// whether it applies. Links to Systems, Requirements, Components and Policies
// are not substance.
export const APPLICABILITY_SUBSTANCE_FIELDS = Object.freeze({
  control: ["statement", "ownerIds"],
  requirement: ["frameworkId", "reference", "description"],
  commitment: ["commitmentKind", "statement", "customerFacing", "ownerIds"],
  "complementary-control": ["responsibleParty", "statement", "vendorId"],
  // A Source Coverage decision says a source family does or does not apply to
  // one source in one scope.
  "source-coverage": ["sourceFamilyId", "coverageKind", "componentId", "scopeResourceIds", "excludedPopulation", "ownerIds"]
});

// Schedule set review: owner, cadence and what the schedule covers.
export const SCHEDULE_SUBSTANCE_FIELDS = Object.freeze({
  obligation: ["status", "activityType", "customActivity", "scheduleMode", "activeRuleId", "ownerIds", "recurrence", "window",
    "startsOn", "endsOn", "scopeResourceIds", "templateResourceId", "eventRiskLevels"],
  "obligation-rule": ["status", "obligationId", "recurrence", "window", "selector", "timezone", "effectiveAt", "supersedesId",
    "retiredOn", "completionCoverage"],
  // Owners are compared as the people they resolve to.
  person: ["status"],
  team: ["status", "memberIds", "chairIds"],
  appointment: ["status", "holderId", "startsOn", "endsOn"]
});

const UNAVAILABLE = new Set(["not-applicable", "retired", "superseded"]);

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function project(record, fields) {
  const value = { id: record.id, type: record.type };
  for (const field of fields) {
    if (record[field] === undefined) continue;
    // ID lists are sets: reordering is not a change.
    value[field] = Array.isArray(record[field]) && record[field].every((item) => typeof item === "string")
      ? [...record[field]].sort() : record[field];
  }
  return value;
}

export function substanceValue(record, fieldsByType) {
  const fields = fieldsByType[record?.type];
  return fields ? project(record, fields) : null;
}

export function applicabilitySubstance(record) {
  const value = substanceValue(record, APPLICABILITY_SUBSTANCE_FIELDS);
  if (!value) return null;
  value.unavailable = UNAVAILABLE.has(record.status);
  return createHash("sha256").update(stable(value)).digest("hex");
}

export function reviewValidThrough(reviewedOn, months = REVIEW_VALIDITY_MONTHS) {
  if (typeof reviewedOn !== "string" || !parseCalendarDate(reviewedOn)) return null;
  const [year, month, day] = reviewedOn.split("-").map(Number);
  const end = new Date(Date.UTC(year, month - 1 + months, day));
  // 31 Mar + 1 month must not skip to May.
  if (end.getUTCDate() !== day) end.setUTCDate(0);
  return end.toISOString().slice(0, 10);
}

export function reviewWithinValidity(reviewedOn, asOf, months = REVIEW_VALIDITY_MONTHS) {
  const through = reviewValidThrough(reviewedOn, months);
  return Boolean(through && typeof asOf === "string" && reviewedOn <= asOf && asOf < through);
}
