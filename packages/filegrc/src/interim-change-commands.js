import { readFile } from "node:fs/promises";
import { updateResource } from "./files.js";
import { calculateRevision } from "./revisions.js";
import { markdownEntries } from "./resource-markdown.js";
import { resolveDataPath } from "./paths.js";
import { partiesIndependent, partyPeople } from "./parties.js";
import { currentCalendarDate } from "./time.js";
import { loadWorkspace } from "./workspace.js";
import {
  INTERIM_CHANGE_TYPES, contentMatchesApproval, interimChangeIsRatified, interimRatificationDays,
  openInterimChanges, unratifiedInterimChanges
} from "./interim-changes.js";

const text = (value) => typeof value === "string" ? value.trim() : "";
const ids = (value) => [...new Set((Array.isArray(value) ? value : text(value).split(",")).map((id) => String(id).trim()).filter(Boolean))];

async function currentContentRevisions(loaded, record) {
  const revisions = {};
  for (const { path } of markdownEntries(loaded.model, record)) {
    try {
      revisions[path] = calculateRevision("content", await readFile(resolveDataPath(loaded.root, path), "utf8"));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return revisions;
}

export async function listInterimChanges(input = process.cwd(), options = {}) {
  const loaded = await loadWorkspace(input);
  const asOf = options.asOf || currentCalendarDate(loaded.workspace?.timezone || "UTC");
  const unratified = unratifiedInterimChanges(loaded.resources, { asOf });
  return { asOf, limitDays: interimRatificationDays(loaded.workspace), count: unratified.length,
    overdue: unratified.filter(({ overdue }) => overdue).length, unratified,
    ratifyCommand: "npx filegrc interim-changes ratify --ratified-by PERSON_ID --preview" };
}

// Management approves the text that is in the working tree now. The entry binds
// that exact text; the independent approval on the record is left as it is.
export async function planInterimChange(input, resourceId, options = {}) {
  const loaded = await loadWorkspace(input);
  const record = loaded.resources.find(({ id }) => id === resourceId);
  if (!record || !INTERIM_CHANGE_TYPES.has(record.type)) throw new Error(`"${resourceId}" is not a Policy, Document or Training record.`);
  if (!loaded.model.resources[record.type]?.fields?.interimChanges) throw new Error(`Interim changes need data model v13. This workspace uses v${loaded.model.modelVersion}.`);
  if (!["approved", "active"].includes(record.status)) throw new Error(`${record.title} is ${record.status}. Only approved or active content takes an interim change; change a draft in the normal way.`);
  const approvedByIds = ids(options.approvedByIds);
  if (!approvedByIds.length) throw new Error("Name the Person who approved the change: --approved-by PERSON_ID.");
  const summary = text(options.summary);
  if (!summary) throw new Error("Say what changed: --change \"...\".");
  const today = currentCalendarDate(loaded.workspace?.timezone || "UTC");
  const approvedOn = text(options.approvedOn) || today;
  if (approvedOn !== today) throw new Error(`An interim change is recorded on the day it is approved (${today}). Do not backdate or postdate it.`);
  const contentRevisions = await currentContentRevisions(loaded, record);
  if (!Object.keys(contentRevisions).length) throw new Error(`${record.title} has no Markdown content to bind.`);
  if (contentMatchesApproval(record, contentRevisions)) throw new Error(`${record.title} already matches its approved text or its latest interim change. Nothing to record.`);
  const prior = Array.isArray(record.interimChanges) ? record.interimChanges : [];
  const version = text(options.version) || `${record.version || "1"}-interim-${openInterimChanges(record).length + 1}`;
  const entry = { version, approvedByIds, approvedOn, contentRevisions, summary };
  return { operation: "interim-change", resourceId, resourceType: record.type, title: record.title, entry,
    independentApproval: { approverIds: record.approverIds || [], approvedOn: record.approvedOn || null },
    record: { ...record, interimChanges: [...prior, entry] } };
}

export async function recordInterimChange(input, resourceId, options = {}) {
  if (options.confirmed !== true) throw new Error("Review the interim change with --preview, then confirm with --yes.");
  const plan = await planInterimChange(input, resourceId, options);
  const result = await updateResource(input, plan.resourceType, resourceId, plan.record, {});
  return { ...plan, path: result.path };
}

// One independent person ratifies the open interim changes in one sitting.
export async function planInterimRatification(input, options = {}) {
  const loaded = await loadWorkspace(input);
  const byId = new Map(loaded.resources.map((record) => [record.id, record]));
  const ratifiedByIds = ids(options.ratifiedByIds);
  if (!ratifiedByIds.length) throw new Error("Name the Person who ratifies: --ratified-by PERSON_ID.");
  const today = currentCalendarDate(loaded.workspace?.timezone || "UTC");
  const ratifiedOn = text(options.ratifiedOn) || today;
  if (ratifiedOn !== today) throw new Error(`Ratification is recorded on the day it is given (${today}). Do not backdate or postdate it.`);
  const selected = ids(options.resourceIds);
  const open = unratifiedInterimChanges(loaded.resources, { asOf: today, ...(selected.length ? { resourceIds: selected } : {}) });
  const ratified = [];
  const skipped = [];
  const updates = new Map();
  for (const change of open) {
    const record = updates.get(change.resourceId) || structuredClone(byId.get(change.resourceId));
    const entry = record.interimChanges[change.index];
    const approvers = partyPeople(entry.approvedByIds || [], byId);
    if (!partiesIndependent(record.ownerIds || [], ratifiedByIds, byId) || ratifiedByIds.some((id) => approvers.has(id))) {
      skipped.push({ ...change, reason: "The ratifier owns this record or approved this change. Someone independent must ratify it." });
      continue;
    }
    if (interimChangeIsRatified(entry)) continue;
    entry.ratifiedByIds = ratifiedByIds;
    entry.ratifiedOn = ratifiedOn;
    updates.set(change.resourceId, record);
    ratified.push(change);
  }
  return { operation: "interim-change-ratification", ratifiedByIds, ratifiedOn, ratified, skipped, records: [...updates.values()] };
}

export async function ratifyInterimChanges(input, options = {}) {
  if (options.confirmed !== true) throw new Error("Review the ratification with --preview, then confirm with --yes.");
  const plan = await planInterimRatification(input, options);
  if (!plan.ratified.length) throw new Error(plan.skipped.length
    ? "No interim change can be ratified by this Person: each one is owned or was approved by them."
    : "No interim change waits for ratification.");
  const paths = [];
  for (const record of plan.records) paths.push((await updateResource(input, record.type, record.id, record, {})).path);
  return { ...plan, paths };
}
