import { createHash, randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { agentEscape } from "./agent-activity.js";
import { currentPartyPeople } from "./parties.js";
import { resolveWorkspaceRoot } from "./paths.js";
import { loadWorkspace } from "./workspace.js";

// What makes each control pass, for the control's own page. Whoever maintains the
// workspace, usually a nightly job, may write `audit/handover/control-status.json`:
//
//   { controls: [{ id, met, minimumBar, rigorous, barStatus,
//                  conditions: [{ type, label, met, detail }], waitsOn: [personId] }] }
//
// `met` says whether every condition holds. `minimumBar` is the lightest option
// that passes and `rigorous` the stricter one; `barStatus` is "proposed" until a
// person approves the bar, then "approved". FileGRC only reads the file. Without
// it nothing changes; a file that is not JSON, or a control without a boolean
// `met`, is left out, so a bad file shows less rather than breaking the page.
//
// Picking a proposed minimum bar is saved as
// `actions/minimum-bars/<control id>/<id>.json` on the action decisions branch,
// through the same write as an action decision. It changes nothing on its own:
// whoever maintains the workspace reads it and sets `barStatus`.
export const CONTROL_STATUS_FILE = "audit/handover/control-status.json";
export const MINIMUM_BAR_DIRECTORY = "actions/minimum-bars";
export const MINIMUM_BAR_KIND = "minimum-bar-accepted";
export const MINIMUM_BAR_RECORDED = "Recorded — the agent picks it up within a few minutes";
const MAX_FILE_BYTES = 4_000_000;
const MAX_CONTROLS = 2000;
const MAX_CONDITIONS = 40;
const MAX_TEXT_LENGTH = 600;
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const BAR_STATUSES = ["proposed", "approved"];

const clipped = (value) => (typeof value === "string" ? value.trim().slice(0, MAX_TEXT_LENGTH) : "");

// Ties a pick to the exact minimum bar the person read.
export function barRevision(minimumBar) {
  return createHash("sha256").update(String(minimumBar ?? "")).digest("hex").slice(0, 16);
}

// The id of the action an unmet "action" condition names: its label starts with
// the id, as in "ACT-031 is done: Add the alert-review rule".
function conditionActionId(condition) {
  if (condition.type !== "action" || condition.met) return null;
  return /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?=[\s:]|$)/.exec(condition.label)?.[1] ?? null;
}

// The controls of a control-status file, by id. Anything malformed is dropped.
export function parseControlStatus(source) {
  const controls = new Map();
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    return controls;
  }
  if (!Array.isArray(parsed?.controls)) return controls;
  for (const control of parsed.controls.slice(0, MAX_CONTROLS)) {
    if (!control || typeof control !== "object" || typeof control.id !== "string" || !RECORD_ID.test(control.id) || typeof control.met !== "boolean") continue;
    const conditions = (Array.isArray(control.conditions) ? control.conditions : []).slice(0, MAX_CONDITIONS)
      .filter((condition) => condition && typeof condition === "object" && typeof condition.met === "boolean" && clipped(condition.label))
      .map((condition) => ({ type: clipped(condition.type).slice(0, 40), label: clipped(condition.label), met: condition.met, detail: clipped(condition.detail) }));
    const minimumBar = clipped(control.minimumBar);
    controls.set(control.id, {
      id: control.id,
      met: control.met,
      minimumBar: minimumBar || null,
      rigorous: clipped(control.rigorous) || null,
      barStatus: minimumBar && BAR_STATUSES.includes(control.barStatus) ? control.barStatus : null,
      barRevision: minimumBar ? barRevision(minimumBar) : null,
      conditions,
      waitsOn: [...new Set((Array.isArray(control.waitsOn) ? control.waitsOn : []).filter((id) => typeof id === "string" && RECORD_ID.test(id)))],
      actionIds: [...new Set(conditions.map(conditionActionId).filter(Boolean))]
    });
  }
  return controls;
}

// Who the control waits on, each with the open actions they own. An action whose
// owner is unknown is listed under no name. `actions` are the register's actions
// and `names` maps a person id to a name.
export function controlWaits(control, actions = [], names = new Map()) {
  const byId = new Map(actions.map((action) => [action.id, action]));
  const groups = new Map(control.waitsOn.map((personId) => [personId, { personId, name: names.get(personId) || personId, actions: [] }]));
  const unowned = { personId: null, name: null, actions: [] };
  for (const id of control.actionIds) {
    const action = byId.get(id);
    const ownerId = typeof action?.ownerId === "string" && action.ownerId ? action.ownerId : null;
    if (ownerId && !groups.has(ownerId)) groups.set(ownerId, { personId: ownerId, name: names.get(ownerId) || ownerId, actions: [] });
    (ownerId ? groups.get(ownerId) : unowned).actions.push({ id, title: clipped(action?.title) });
  }
  return [...groups.values(), ...(unowned.actions.length ? [unowned] : [])];
}

// A saved pick, or null when the file is not one.
function parsePick(record) {
  if (record?.kind !== MINIMUM_BAR_KIND || typeof record.controlId !== "string" || typeof record.by !== "string") return null;
  if (typeof record.on !== "string" || !Number.isFinite(Date.parse(record.on)) || typeof record.barRevision !== "string") return null;
  return { controlId: record.controlId, by: record.by, on: record.on, barRevision: record.barRevision };
}

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function createControlPassRules(input, options = {}) {
  const root = resolveWorkspaceRoot(input);
  const file = join(root, CONTROL_STATUS_FILE);
  const register = options.actionRegister ?? null;
  const now = options.now ?? Date.now;
  const readWorkspace = options.loadWorkspace ?? (() => loadWorkspace(root));
  let cached = { key: null, controls: new Map() };

  // The file as last written. Parsed again only when its time or size changes.
  async function controls() {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) return null;
    const key = `${info.mtimeMs}:${info.size}`;
    if (cached.key !== key) cached = { key, controls: parseControlStatus(await readFile(file, "utf8").catch(() => "")) };
    return cached.controls;
  }

  // The newest saved pick per control. A branch that cannot be read has none.
  async function picks() {
    const latest = new Map();
    const saved = register ? await register.savedRecords(MINIMUM_BAR_DIRECTORY).catch(() => []) : [];
    for (const pick of saved.map(parsePick).filter(Boolean)) {
      if (!latest.has(pick.controlId) || latest.get(pick.controlId).on < pick.on) latest.set(pick.controlId, pick);
    }
    return latest;
  }

  const mayPick = (record, byId, viewer) => Boolean(viewer?.personId)
    && (viewer.isAdmin === true || currentPartyPeople(record?.ownerIds ?? [], byId).has(viewer.personId));

  // Every control's rule for the signed-in `viewer`. `picked` is the saved pick of
  // the bar as it reads now; `canPick` is true for the control's owner or an admin
  // while the bar is proposed and nobody has picked it. Without a viewer, as on a
  // local server, the decisions branch is not read.
  async function read({ viewer = null } = {}) {
    const parsed = await controls();
    if (!parsed?.size) return { exists: false, controls: {} };
    const resources = (await readWorkspace()).resources;
    const byId = new Map(resources.map((record) => [record.id, record]));
    const names = new Map(resources.filter(({ type }) => type === "person").map((person) => [person.id, person.title]));
    const proposed = [...parsed.values()].some(({ barStatus }) => barStatus === "proposed");
    const [view, saved] = await Promise.all([
      register ? Promise.resolve(register.view()).catch(() => null) : null,
      proposed && viewer ? picks() : new Map()
    ]);
    const result = {};
    for (const control of parsed.values()) {
      const record = byId.get(control.id);
      if (record?.type !== "control") continue;
      const pick = control.barStatus === "proposed" ? saved.get(control.id) : null;
      const picked = pick?.barRevision === control.barRevision ? { by: pick.by, name: names.get(pick.by) || pick.by, on: pick.on } : null;
      const { waitsOn, actionIds, ...shown } = control;
      result[control.id] = {
        ...shown,
        waits: control.met ? [] : controlWaits(control, view?.actions ?? [], names),
        picked,
        canPick: control.barStatus === "proposed" && !picked && mayPick(record, byId, viewer)
      };
    }
    return { exists: Object.keys(result).length > 0, controls: result };
  }

  // Saves "this person accepts the minimum bar of this control" beside the action
  // decisions. `seenRevision` is the bar the page showed, so a bar that changed
  // since is read again first.
  async function pick({ controlId, barRevision: seenRevision, viewer }) {
    if (!register) throw requestError(403, "The minimum bar is picked on the hosted site.");
    if (!viewer?.personId || !viewer.email) throw requestError(403, "Sign in to pick the minimum bar.");
    const control = (await controls())?.get(String(controlId ?? ""));
    const resources = (await readWorkspace()).resources;
    const byId = new Map(resources.map((record) => [record.id, record]));
    const record = control ? byId.get(control.id) : null;
    if (record?.type !== "control" || !control.minimumBar) throw requestError(404, "That control has no minimum bar to pick.");
    if (control.barStatus !== "proposed") throw requestError(409, "The minimum bar for this control is already approved.");
    if (!mayPick(record, byId, viewer)) throw requestError(403, "Only the control's owner or an admin can pick the minimum bar.");
    if (seenRevision !== control.barRevision) throw requestError(409, "The minimum bar changed after you opened the page. Read it again before picking it.");
    if ((await picks()).get(control.id)?.barRevision === control.barRevision) throw requestError(409, "The minimum bar for this control is already recorded.");
    const on = new Date(now()).toISOString();
    const id = `${on.replace(/[-:.]/g, "")}-${randomBytes(3).toString("hex")}`;
    const saved = {
      id,
      kind: MINIMUM_BAR_KIND,
      controlId: control.id,
      controlCode: record.code ?? null,
      controlTitle: record.title ?? null,
      minimumBar: control.minimumBar,
      barRevision: control.barRevision,
      by: viewer.personId,
      email: viewer.email,
      as: currentPartyPeople(record.ownerIds ?? [], byId).has(viewer.personId) ? "owner" : "admin",
      on
    };
    const path = `${MINIMUM_BAR_DIRECTORY}/${control.id}/${id}.json`;
    const result = await register.saveRecord({ path, record: saved, message: `Accept the minimum bar for ${record.code || control.id}`, viewer });
    return { pick: saved, path, commit: result.commit, branch: result.branch };
  }

  return { read, pick };
}

// The functions below are also embedded in the browser app, so each one may only
// use its arguments, agentEscape and the other functions in this list.

// The small mark a control gets in the controls list: one that is switched on but
// does not pass its own rule today, or a planned one that is ready to switch on.
export function controlPassRuleMark(rule, status) {
  if (!rule || typeof rule.met !== "boolean") return "";
  if (status === "implemented" && !rule.met) return '<small class="pass-rule-mark tone-red" title="Switched on, but it does not pass its own rule today.">Does not pass its rule</small>';
  if (status === "planned" && rule.met) return '<small class="pass-rule-mark tone-green" title="Every condition of its pass rule is met.">Ready to switch on</small>';
  return "";
}

// The "Pass rule" panel on a control's page: whether it passes, each condition
// met or not met with its detail, who it waits on with their actions, and the
// minimum bar next to the rigorous option. `status` is the control's own status;
// `base` is where the Actions page lives; `formatDate` formats an ISO timestamp.
export function controlPassRulePanel(rule, { status = "", base = "#/actions", formatDate = (value) => String(value).slice(0, 10) } = {}) {
  if (!rule || typeof rule.met !== "boolean") return "";
  const conditions = rule.conditions || [];
  const metCount = conditions.filter((condition) => condition.met).length;
  const on = status === "implemented";
  const summary = !conditions.length ? "No pass rule is written for this control yet."
    : rule.met ? (on ? "Switched on. Every condition is met." : "Ready to switch on. Every condition is met.")
      : (on ? "Switched on, but it does not pass its own rule today. " : "Not switched on yet. ") + metCount + " of " + conditions.length + (conditions.length === 1 ? " condition" : " conditions") + " met.";
  const pill = '<span class="status-pill tone-' + (rule.met ? "green" : on ? "red" : "amber") + '">' + (rule.met ? "Passes" : "Does not pass yet") + "</span>";
  const rows = conditions.map((condition) => '<li class="' + (condition.met ? "met" : "unmet") + '"><span class="pass-rule-state">' + (condition.met ? "Met" : "Not met") + "</span><span><strong>"
    + agentEscape(condition.label) + "</strong>" + (condition.detail ? "<small>" + agentEscape(condition.detail) + "</small>" : "") + "</span></li>").join("");
  const actionLink = (action) => '<a href="' + agentEscape(base + "?q=" + encodeURIComponent(action.id) + "&owner=&status=all") + '"'
    + (action.title ? ' title="' + agentEscape(action.title) + '"' : "") + ">" + agentEscape(action.id) + "</a>";
  const waits = (rule.waits || []).map((wait) => "<li>" + (wait.name ? "Waits on " + agentEscape(wait.name) : "Open action")
    + (wait.actions?.length ? ": " + wait.actions.map(actionLink).join(", ") : "") + "</li>").join("");
  const missing = rule.met ? ""
    : '<div class="pass-rule-missing"><h4>What is missing</h4>' + (waits ? "<ul>" + waits + "</ul>" : '<p class="muted">Nobody is named for the open conditions yet.</p>') + "</div>";
  const barPill = rule.barStatus === "approved" ? '<span class="status-pill tone-green">Approved</span>'
    : rule.barStatus === "proposed" ? '<span class="status-pill tone-amber">Proposed</span>' : "";
  const pick = rule.barStatus !== "proposed" ? ""
    : rule.picked ? '<p class="pass-rule-recorded" role="status">Recorded — the agent picks it up within a few minutes<small>' + agentEscape(rule.picked.name) + " picked the minimum bar on " + agentEscape(formatDate(rule.picked.on)) + "</small></p>"
      : rule.canPick ? '<p class="pass-rule-pick"><button class="button primary" type="button" data-pick-minimum-bar="' + agentEscape(rule.id) + '" data-bar-revision="' + agentEscape(rule.barRevision) + '">Pick the minimum bar</button><small>No person has approved this bar yet.</small></p><p class="dialog-error pass-rule-error" role="alert"></p>'
        : '<p class="pass-rule-pick"><small>No person has approved this bar yet. The control\'s owner or an admin can pick it.</small></p>';
  const bars = rule.minimumBar
    ? '<div class="pass-rule-bars"><div><h4>Minimum bar ' + barPill + "</h4><p>" + agentEscape(rule.minimumBar) + "</p>" + pick + "</div><div><h4>Rigorous option</h4>"
      + (rule.rigorous ? "<p>" + agentEscape(rule.rigorous) + "</p>" : '<p class="muted">None written. The minimum bar is the only option.</p>') + "</div></div>"
    : "";
  return '<section class="panel pass-rule"><div class="pass-rule-head"><h3>Pass rule</h3>' + pill + "<span>" + summary + "</span></div>"
    + (rows ? '<ul class="pass-rule-conditions">' + rows + "</ul>" : "") + missing + bars + "</section>";
}

export const CONTROL_PASS_RULE_FUNCTIONS = [controlPassRuleMark, controlPassRulePanel];
