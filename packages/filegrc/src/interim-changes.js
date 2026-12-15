import { partiesIndependent, partyPeople } from "./parties.js";
import { revisionDigest, revisionsMatch } from "./revisions.js";
import { personWasActiveOn } from "./soc2.js";
import { parseCalendarDate } from "./recurrence.js";
import { currentCalendarDate } from "./time.js";

// Between independent approvals, management may approve a change to approved
// Policy, Document or Training text. The independent approval (approverIds,
// approvedOn, approvedContentRevisions) is never rewritten: it keeps saying what
// the independent approver saw. Each later change is its own dated entry in
// interimChanges, approved by management (who may be the owner) and ratified
// later by someone independent of the owner.

export const INTERIM_CHANGE_TYPES = new Set(["policy", "document", "training"]);
export const DEFAULT_INTERIM_RATIFICATION_DAYS = 120;
const BOUND_STATUSES = new Set(["approved", "active", "superseded", "retired"]);

const date = (value) => typeof value === "string" && parseCalendarDate(value) ? value : null;

function entries(record) {
  return INTERIM_CHANGE_TYPES.has(record?.type) && Array.isArray(record.interimChanges)
    ? record.interimChanges.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    : [];
}

// Changes made before the current independent approval are covered by it.
export function openInterimChanges(record) {
  const approvedOn = date(record?.approvedOn);
  return entries(record).filter((entry) => date(entry.approvedOn) && (!approvedOn || entry.approvedOn >= approvedOn));
}

export function currentInterimChange(record) {
  return openInterimChanges(record).at(-1) || null;
}

// The revisions the current text may match: the independently approved text,
// or the latest interim change made since that approval.
export function approvedContentCandidates(record, field = "approvedContentRevisions") {
  const current = currentInterimChange(record);
  return [record?.[field], current?.contentRevisions].filter((value) => value && typeof value === "object" && !Array.isArray(value));
}

export function contentMatchesApproval(record, actual, field = "approvedContentRevisions") {
  return approvedContentCandidates(record, field).some((expected) => {
    const paths = [...new Set([...Object.keys(actual), ...Object.keys(expected)])];
    return paths.length > 0 && paths.every((path) => revisionDigest("content", expected[path])
      && revisionsMatch("content", expected[path], actual[path]));
  });
}

export function revisionMatchesApproval(record, path, revision, field = "approvedContentRevisions") {
  return approvedContentCandidates(record, field).some((expected) => revisionsMatch("content", expected[path], revision));
}

export function interimRatificationDays(workspace) {
  const value = workspace?.interimChangeRatificationDays;
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_INTERIM_RATIFICATION_DAYS;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function interimChangeIsRatified(entry) {
  return Boolean(date(entry?.ratifiedOn) && Array.isArray(entry.ratifiedByIds) && entry.ratifiedByIds.length);
}

// Every interim change made since the current independent approval that no
// independent person has ratified yet. Derived, never stored.
export function unratifiedInterimChanges(resources, options = {}) {
  const workspace = resources.find(({ type }) => type === "workspace");
  const asOf = options.asOf || currentCalendarDate(workspace?.timezone || "UTC");
  const limitDays = options.limitDays || interimRatificationDays(workspace);
  const selected = options.resourceIds ? new Set(options.resourceIds) : null;
  const result = [];
  for (const record of resources) {
    if (!INTERIM_CHANGE_TYPES.has(record.type) || selected && !selected.has(record.id)) continue;
    const open = openInterimChanges(record);
    open.forEach((entry, index) => {
      if (interimChangeIsRatified(entry)) return;
      const ageDays = daysBetween(entry.approvedOn, asOf);
      result.push({
        resourceId: record.id, resourceType: record.type, title: record.title, ownerIds: record.ownerIds || [],
        index: entries(record).indexOf(entry), version: entry.version, summary: entry.summary,
        approvedByIds: entry.approvedByIds || [], approvedOn: entry.approvedOn,
        current: index === open.length - 1, ageDays, limitDays, overdue: ageDays > limitDays,
        ratifyBy: new Date(Date.parse(`${entry.approvedOn}T00:00:00Z`) + limitDays * 86_400_000).toISOString().slice(0, 10)
      });
    });
  }
  return result.sort((left, right) => left.approvedOn.localeCompare(right.approvedOn) || left.resourceId.localeCompare(right.resourceId));
}

// Returns { errors, warnings } as plain messages for one record.
export function interimChangeIssues(record, byId, options = {}) {
  const errors = [];
  const warnings = [];
  if (!INTERIM_CHANGE_TYPES.has(record?.type) || record.interimChanges === undefined) return { errors, warnings };
  if (!Array.isArray(record.interimChanges)) return { errors: ["interimChanges must be an array."], warnings };
  if (record.interimChanges.length && !BOUND_STATUSES.has(record.status)) {
    errors.push("interimChanges are only allowed on an approved or active record. A draft is changed and approved in the normal way.");
    return { errors, warnings };
  }
  const today = options.today || currentCalendarDate(options.timezone || "UTC");
  let previous = null;
  record.interimChanges.forEach((entry, index) => {
    const label = `interimChanges[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`${label} must be an object.`); return; }
    if (typeof entry.version !== "string" || !entry.version.trim()) errors.push(`${label}.version is required.`);
    if (typeof entry.summary !== "string" || !entry.summary.trim()) errors.push(`${label}.summary must say what changed.`);
    const approvedOn = date(entry.approvedOn);
    if (!approvedOn) errors.push(`${label}.approvedOn must be the actual approval date (YYYY-MM-DD).`);
    else {
      if (approvedOn > today) errors.push(`${label}.approvedOn is in the future. Record the approval on the day it is given.`);
      if (previous && approvedOn < previous) errors.push(`${label}.approvedOn is before the entry above it. Keep interim changes in date order; never insert one into the past.`);
      previous = approvedOn;
    }
    const approvers = Array.isArray(entry.approvedByIds) ? entry.approvedByIds : [];
    if (!approvers.length) errors.push(`${label}.approvedByIds must name the Person who approved the change.`);
    else if (approvedOn && approvers.some((id) => !personWasActiveOn(byId.get(id), approvedOn))) {
      errors.push(`${label}.approvedByIds must be People who were active on ${approvedOn}.`);
    }
    const revisions = entry.contentRevisions;
    if (!revisions || typeof revisions !== "object" || Array.isArray(revisions) || !Object.keys(revisions).length
      || Object.values(revisions).some((revision) => !revisionDigest("content", revision))) {
      errors.push(`${label}.contentRevisions must bind the exact Markdown revision that was approved.`);
    }
    const ratifiers = Array.isArray(entry.ratifiedByIds) ? entry.ratifiedByIds : [];
    if (Boolean(ratifiers.length) !== Boolean(entry.ratifiedOn)) {
      errors.push(`${label} needs both ratifiedByIds and ratifiedOn, or neither.`);
    } else if (ratifiers.length) {
      const ratifiedOn = date(entry.ratifiedOn);
      if (!ratifiedOn) errors.push(`${label}.ratifiedOn must be the actual ratification date (YYYY-MM-DD).`);
      else {
        if (ratifiedOn > today) errors.push(`${label}.ratifiedOn is in the future.`);
        if (approvedOn && ratifiedOn < approvedOn) errors.push(`${label}.ratifiedOn is before the change was approved.`);
        if (ratifiers.some((id) => !personWasActiveOn(byId.get(id), ratifiedOn))) {
          errors.push(`${label}.ratifiedByIds must be People who were active on ${ratifiedOn}.`);
        }
      }
      if (!partiesIndependent(record.ownerIds || [], ratifiers, byId)) {
        errors.push(`${label}.ratifiedByIds must be independent of the record's owners.`);
      }
      const approverPeople = partyPeople(approvers, byId);
      if (ratifiers.some((id) => approverPeople.has(id))) {
        errors.push(`${label}.ratifiedByIds must not include the Person who approved the change.`);
      }
    }
  });
  return { errors, warnings };
}
