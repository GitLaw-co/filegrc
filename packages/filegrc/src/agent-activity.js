import { relativeAge } from "./site-status.js";

// What the agent that maintains an action register did and is doing, for the people
// who answer its questions. The agent writes two things, both optional:
//
// - `agent` on an action file: `{ state, note, on, link? }`, its last word on that
//   action. `state` is working, done, waiting or needs-you; `note` is at most 200
//   characters; `on` is an ISO timestamp; `link` is an https URL.
// - `actions/activity.json`: `{ entries: [{ on, kind, text, actionId?, link?, personId? }] }`,
//   its log, newest first. `kind` is did, working or waiting; `text` is at most 160
//   characters.
//
// FileGRC only reads them. Anything malformed is dropped, so a bad file shows less
// rather than breaking the page.
export const AGENT_ACTIVITY_FILE = "activity.json";
export const AGENT_STATES = ["working", "done", "waiting", "needs-you"];
export const AGENT_STATE_LABELS = { working: "Working on it", done: "Done", waiting: "Waiting", "needs-you": "Needs you" };
export const AGENT_ENTRY_KINDS = ["did", "working", "waiting"];
export const AGENT_ANSWER_RECEIVED = "Answer received — the agent picks it up within a few minutes";
export const AGENT_DONE_TODAY_LIMIT = 8;
// A "working" entry is current for a day and a "waiting" entry for a week, unless
// a newer entry about the same action replaces it sooner. The agent runs at least
// daily, so anything older was not renewed.
export const AGENT_WORKING_WINDOW_MS = 24 * 3_600_000;
export const AGENT_WAITING_WINDOW_MS = 7 * 24 * 3_600_000;
const MAX_NOTE_LENGTH = 200;
const MAX_TEXT_LENGTH = 160;
const MAX_ENTRIES = 200;
const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const OPEN_STATUSES = new Set(["open", "proposed"]);

const timestamp = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) ? value : null);
const httpsLink = (value) => (typeof value === "string" && /^https:\/\/\S+$/i.test(value.trim()) ? value.trim() : null);
const clipped = (value, length) => (typeof value === "string" ? value.trim().slice(0, length) : "");

// The action's `agent` field, or null when it is missing or names no known state.
export function actionAgent(action) {
  const agent = action?.agent;
  if (!agent || typeof agent !== "object" || !AGENT_STATES.includes(agent.state)) return null;
  const link = httpsLink(agent.link);
  return { state: agent.state, note: clipped(agent.note, MAX_NOTE_LENGTH), on: timestamp(agent.on), ...(link ? { link } : {}) };
}

// The line an action card shows about the agent. A person's answer that the agent
// has not spoken after (it is newer than `agent.on`, or there is no `agent`) reads
// as received, so it never looks lost. `pendingDecisions` are the answers saved on
// the decisions branch that the register does not hold yet.
export function actionAgentLine(action, { now = Date.now() } = {}) {
  const agent = actionAgent(action);
  const answeredAt = Math.max(-Infinity, ...(Array.isArray(action?.pendingDecisions) ? action.pendingDecisions : [])
    .map((decision) => Date.parse(decision?.on)).filter(Number.isFinite));
  if (Number.isFinite(answeredAt) && !(agent?.on && Date.parse(agent.on) > answeredAt)) return { kind: "answer", label: AGENT_ANSWER_RECEIVED };
  if (!agent) return null;
  return {
    kind: "agent",
    state: agent.state,
    label: AGENT_STATE_LABELS[agent.state],
    age: agent.on ? relativeAge(now - Date.parse(agent.on)) : "",
    on: agent.on,
    note: agent.note,
    ...(agent.link ? { link: agent.link } : {})
  };
}

// The entries of actions/activity.json, newest first, at most 200. A file that is
// not JSON or has no entries list is reported; an entry without a timestamp, a
// known kind and a text is skipped without a message.
export function parseAgentActivity(source, problems = []) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    problems.push(`actions/${AGENT_ACTIVITY_FILE} was skipped: it is not valid JSON.`);
    return [];
  }
  if (!Array.isArray(parsed?.entries)) {
    problems.push(`actions/${AGENT_ACTIVITY_FILE} was skipped: it has no entries list.`);
    return [];
  }
  const entries = [];
  for (const entry of parsed.entries) {
    if (!entry || typeof entry !== "object") continue;
    const on = timestamp(entry.on);
    const text = clipped(entry.text, MAX_TEXT_LENGTH);
    if (!on || !text || !AGENT_ENTRY_KINDS.includes(entry.kind)) continue;
    const link = httpsLink(entry.link);
    entries.push({
      on,
      kind: entry.kind,
      text,
      ...(typeof entry.actionId === "string" && ACTION_ID.test(entry.actionId) ? { actionId: entry.actionId } : {}),
      ...(link ? { link } : {}),
      ...(typeof entry.personId === "string" && entry.personId.trim() ? { personId: entry.personId.trim() } : {})
    });
  }
  return entries.sort((left, right) => Date.parse(right.on) - Date.parse(left.on)).slice(0, MAX_ENTRIES);
}

// The three groups the Agent activity panel shows.
// - working: actions whose `agent.state` is working, plus "working" entries from
//   the last day that no newer entry about the same action has replaced.
// - doneToday: "did" entries dated today (the server's UTC day), newest first.
// - waitingOnPeople: open actions that nothing blocks, by owner, with how many
//   and the oldest due date; the owner with the oldest due date comes first.
// - waiting: "waiting" entries from the last week that are still current.
export function summarizeAgentActivity({ entries = [], actions = [], people = [], now = Date.now() } = {}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const byId = new Map(actions.map((action) => [action.id, action]));
  const names = new Map(people.map((person) => [person.id, person.title]));
  const isOpen = (action) => OPEN_STATUSES.has(action?.status);
  const newestAbout = new Map();
  for (const entry of entries) {
    if (entry.actionId && !newestAbout.has(entry.actionId)) newestAbout.set(entry.actionId, entry);
  }
  // Current: recent enough, the newest entry about its action, and that action is not closed.
  const current = (entry, windowMs) => now - Date.parse(entry.on) <= windowMs
    && (!entry.actionId || (newestAbout.get(entry.actionId) === entry && (!byId.has(entry.actionId) || isOpen(byId.get(entry.actionId)))));
  const item = ({ on, text, actionId, link }) => ({ on, text, ...(actionId ? { actionId } : {}), ...(link ? { link } : {}) });

  const working = [];
  const workingActions = new Set();
  for (const action of actions) {
    const agent = actionAgent(action);
    if (agent?.state !== "working" || !isOpen(action)) continue;
    workingActions.add(action.id);
    working.push(item({ on: agent.on, text: agent.note || String(action.title || action.id), actionId: action.id, link: agent.link }));
  }
  for (const entry of entries) {
    if (entry.kind !== "working" || workingActions.has(entry.actionId) || !current(entry, AGENT_WORKING_WINDOW_MS)) continue;
    // The action's own `agent` field is the agent's last word on it.
    const agent = actionAgent(byId.get(entry.actionId));
    if (agent?.on && Date.parse(agent.on) >= Date.parse(entry.on)) continue;
    working.push(item(entry));
  }
  working.sort((left, right) => (Date.parse(right.on) || 0) - (Date.parse(left.on) || 0));

  const doneToday = entries.filter((entry) => entry.kind === "did" && new Date(entry.on).toISOString().slice(0, 10) === today).map(item);

  const owners = new Map();
  for (const action of actions) {
    if (!isOpen(action) || (Array.isArray(action.blockedBy) && action.blockedBy.length)) continue;
    const personId = typeof action.ownerId === "string" && action.ownerId ? action.ownerId : null;
    if (!owners.has(personId)) owners.set(personId, { personId, name: personId ? names.get(personId) || personId : "No owner", count: 0, oldestDue: null });
    const owner = owners.get(personId);
    owner.count += 1;
    const due = /^\d{4}-\d{2}-\d{2}$/.test(String(action.due ?? "")) ? action.due : null;
    if (due && (!owner.oldestDue || due < owner.oldestDue)) owner.oldestDue = due;
  }
  const waitingOnPeople = [...owners.values()].sort((left, right) => String(left.oldestDue ?? "9999").localeCompare(String(right.oldestDue ?? "9999"))
    || right.count - left.count || left.name.localeCompare(right.name));

  const waiting = entries.filter((entry) => entry.kind === "waiting" && current(entry, AGENT_WAITING_WINDOW_MS))
    .map((entry) => ({ ...item(entry), ...(entry.personId ? { personId: entry.personId, personName: names.get(entry.personId) || entry.personId } : {}) }));

  return { today, working, doneToday, waitingOnPeople, waiting };
}

// Whether a register carries anything from an agent: the log, or `agent` on an action.
export function hasAgentActivity({ hasActivity = false, actions = [] } = {}) {
  return hasActivity === true || actions.some((action) => actionAgent(action) !== null);
}

// The functions below are also embedded in the browser app, so each one may only
// use its arguments, relativeAge and the other functions in this list.
export function agentEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

export function agentActivityEmptyText() {
  return "Nothing yet today. The agent runs every morning and whenever someone answers.";
}

// The Agent activity panel: Working on now, Done today, Waiting on people.
// `activity` is summarizeAgentActivity's result with `enabled`; a register with
// nothing from an agent has no panel. `base` is where the Actions page lives
// ("#/actions" in the app, "/actions" standalone). Ages are measured from `now`,
// the server's clock.
export function agentActivityPanel(activity, { now = Date.now(), base = "#/actions", collapsible = false, className = "panel", limit = 8 } = {}) {
  if (!activity || activity.enabled !== true) return "";
  const working = activity.working || [];
  const done = activity.doneToday || [];
  const people = activity.waitingOnPeople || [];
  const waiting = activity.waiting || [];
  const age = (on) => (on ? relativeAge(now - Date.parse(on)) : "");
  const small = (parts) => {
    const shown = parts.filter(Boolean);
    return shown.length ? "<small>" + shown.join(" · ") + "</small>" : "";
  };
  const actionLink = (id) => (id ? '<a href="' + agentEscape(base + "?q=" + encodeURIComponent(id) + "&owner=&status=all") + '">' + agentEscape(id) + "</a>" : "");
  const openLink = (link) => (link ? '<a href="' + agentEscape(link) + '" target="_blank" rel="noopener noreferrer">Open</a>' : "");
  const row = (item) => '<li><span class="agent-activity-text">' + agentEscape((item.personName ? item.personName + ": " : "") + item.text) + "</span>"
    + small([actionLink(item.actionId), age(item.on), openLink(item.link)]) + "</li>";
  const person = (owner) => '<li><a href="' + agentEscape(base + "?owner=" + encodeURIComponent(owner.personId || "") + "&status=waiting") + '">' + agentEscape(owner.name) + "</a>"
    + small([owner.count + " open", owner.oldestDue ? "oldest due " + agentEscape(owner.oldestDue) : ""]) + "</li>";
  const group = (title, count, inner) => '<section class="agent-activity-group"><h4>' + title + " <span>" + count + "</span></h4>" + inner + "</section>";
  const more = done.length > limit
    ? '<details class="agent-activity-more"><summary>Show ' + (done.length - limit) + " more</summary><ul>" + done.slice(limit).map(row).join("") + "</ul></details>"
    : "";
  const counts = [
    working.length ? working.length + " working" : "",
    done.length ? done.length + " done today" : "",
    people.length ? "waiting on " + people.length + (people.length === 1 ? " person" : " people") : ""
  ].filter(Boolean).join(" · ");
  const head = "<h3>Agent activity</h3>" + (counts ? '<span class="agent-activity-counts">' + counts + "</span>" : "");
  const body = (!working.length && !done.length ? '<p class="agent-activity-empty">' + agentEscape(agentActivityEmptyText()) + "</p>" : "")
    + '<div class="agent-activity-groups">'
    + (working.length ? group("Working on now", working.length, "<ul>" + working.map(row).join("") + "</ul>") : "")
    + (done.length ? group("Done today", done.length, "<ul>" + done.slice(0, limit).map(row).join("") + "</ul>" + more) : "")
    + (people.length || waiting.length ? group("Waiting on people", people.length, "<ul>" + people.map(person).join("") + waiting.map(row).join("") + "</ul>") : "")
    + "</div>";
  const classes = agentEscape(className) + " agent-activity";
  return collapsible
    ? '<details class="' + classes + '" open><summary class="agent-activity-head">' + head + "</summary>" + body + "</details>"
    : '<section class="' + classes + '"><div class="agent-activity-head">' + head + "</div>" + body + "</section>";
}

export const AGENT_ACTIVITY_EMPTY = agentActivityEmptyText();
export const AGENT_ACTIVITY_FUNCTIONS = [agentEscape, agentActivityEmptyText, agentActivityPanel];
