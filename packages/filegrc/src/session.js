import { createHash } from "node:crypto";

// A session is everything that waits on one person, on one page, so they can
// clear it in one sitting instead of one request at a time.
//
// Two sources feed it:
//   1. the action register: the person's own open actions;
//   2. `actions/sessions/<Person ID>.json`, written by whoever can see the code
//      host (FileGRC never calls GitHub): open pull requests that need the
//      person's approval and have no action of their own, reviews they sign,
//      changes they ratify later, and things to read.
//
//   { "personId": "person-x", "generatedAt": "<ISO>", "month": "YYYY-MM",
//     "sessionOn": "YYYY-MM-DD"?, "items": [
//       { "id": "PR-12", "kind": "approve", "title", "what", "changed", "ifApproved"?,
//         "confirms"?: ["..."], "url", "pullRequest": 12, "summarizedAt": "<head sha>"? },
//       { "id": "PR-13" | "REVIEW-<slug>", "kind": "review", "title", "what", "changed",
//         "confirms": ["..."], "draft": "<markdown>", "url"?, "pullRequest"? },
//       { "id": "RATIFY-<slug>", "kind": "ratify", "title", "what", "changed"?, "url"? },
//       { "id": "FYI-<slug>", "kind": "fyi", "title", "what"?, "url"? } ] }
//
// The file only lists. It never approves: an approval is written when the person
// presses Approve while signed in, one decision per item, bound to the head commit
// of the item's pull request as read from the remote at that moment.
export const SESSION_DIRECTORY = "actions/sessions";
export const SESSION_ITEM_KINDS = ["approve", "review", "ratify", "fyi"];
const SESSION_ITEM_ID = /^(PR-[1-9][0-9]{0,8}|(REVIEW|RATIFY|FYI)-[A-Za-z0-9][A-Za-z0-9_-]{0,56})$/;
const PERSON_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS = 200;
const MAX_TEXT = 600;
const MAX_DRAFT = 20_000;

export function isSessionPersonId(value) {
  return PERSON_ID.test(String(value ?? ""));
}

const line = (value, max = MAX_TEXT) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const httpsUrl = (value) => (typeof value === "string" && /^https:\/\/[^\s<>"']+$/.test(value.trim()) ? value.trim() : null);

// What a person approves when they approve a session item: every word the page
// showed for it. An Approve carries this revision; if the file changed since the
// page was built, the Approve is refused.
export function sessionItemRevision(item) {
  return createHash("sha256").update(JSON.stringify([
    item.id, item.kind, item.title, item.what, item.changed, item.ifApproved ?? "", item.draft ?? "", item.confirms ?? [], item.url ?? "", item.pullRequest ?? null
  ])).digest("hex").slice(0, 16);
}

// The text an approval decision keeps as `approvedAnswer`.
export function sessionApprovedText(item) {
  return [
    item.what,
    item.changed ? `What changed: ${item.changed}` : "",
    item.ifApproved ? `If approved: ${item.ifApproved}` : "",
    item.confirms?.length ? `Confirmed:\n${item.confirms.map((text, index) => `${index + 1}. ${text}`).join("\n")}` : "",
    item.draft ? `Draft:\n${item.draft}` : ""
  ].filter(Boolean).join("\n\n");
}

// The session file for one person. A malformed file or item is skipped and
// reported, so a bad file shows fewer items instead of breaking the page.
export function parseSessionFile(source, personId, problems = []) {
  const name = `${SESSION_DIRECTORY}/${personId}.json`;
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    problems.push(`${name} was skipped: it is not valid JSON.`);
    return null;
  }
  if (!parsed || typeof parsed !== "object" || parsed.personId !== personId || !Array.isArray(parsed.items)) {
    problems.push(`${name} was skipped: it needs personId "${personId}" and an items list.`);
    return null;
  }
  const items = [];
  const seen = new Set();
  for (const entry of parsed.items.slice(0, MAX_ITEMS)) {
    const id = typeof entry?.id === "string" ? entry.id : "";
    const kind = entry?.kind;
    const title = line(entry?.title, 200);
    const number = Number.isInteger(entry?.pullRequest) && entry.pullRequest > 0 ? entry.pullRequest : null;
    const url = httpsUrl(entry?.url);
    const bad = !SESSION_ITEM_ID.test(id) ? "its id is not PR-<number>, REVIEW-<name>, RATIFY-<name> or FYI-<name>"
      : seen.has(id) ? "its id is repeated"
        : !SESSION_ITEM_KINDS.includes(kind) ? "its kind is not approve, review, ratify or fyi"
          : !title ? "it has no title"
            : kind === "approve" && !number ? "an approve item needs a pull request number"
              : number && id !== `PR-${number}` ? "a pull request item's id must be PR-<its number>"
                : !number && id.startsWith("PR-") ? "a PR- item needs a pull request number"
                  : ["approve", "review"].includes(kind) && !line(entry?.what) ? "it does not say what it is"
                    : kind === "review" && !(Array.isArray(entry.confirms) && entry.confirms.some((text) => line(text))) ? "a review needs the list of what the person confirms"
                      : kind === "review" && !id.startsWith("PR-") && !id.startsWith("REVIEW-") ? "a review's id is PR-<number> or REVIEW-<name>"
                        // The link of a pull request item is that pull request, so an approval can never name another one.
                        : number && url && !new RegExp(`^https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/${number}$`).test(url) ? "its link is not its own pull request"
                          : null;
    if (bad) {
      problems.push(`An item in ${name} was skipped (${id || "no id"}): ${bad}.`);
      continue;
    }
    seen.add(id);
    items.push({
      id,
      kind,
      title,
      what: line(entry.what),
      changed: line(entry.changed),
      ...(line(entry.ifApproved) ? { ifApproved: line(entry.ifApproved) } : {}),
      ...(url ? { url } : {}),
      ...(number ? { pullRequest: number } : {}),
      ...(typeof entry.summarizedAt === "string" && /^[0-9a-f]{40,64}$/.test(entry.summarizedAt) ? { summarizedAt: entry.summarizedAt } : {}),
      ...(["approve", "review"].includes(kind) && Array.isArray(entry.confirms) && entry.confirms.some((text) => line(text))
        ? { confirms: entry.confirms.map((text) => line(text)).filter(Boolean).slice(0, 10) } : {}),
      ...(kind === "review" && typeof entry.draft === "string" && entry.draft.trim() ? { draft: entry.draft.replace(/\r\n?/g, "\n").trim().slice(0, MAX_DRAFT) } : {}),
      ...(typeof entry.waitingSince === "string" && DAY.test(entry.waitingSince) ? { waitingSince: entry.waitingSince } : {})
    });
  }
  return {
    personId,
    generatedAt: typeof parsed.generatedAt === "string" && !Number.isNaN(Date.parse(parsed.generatedAt)) ? parsed.generatedAt : null,
    month: typeof parsed.month === "string" && /^\d{4}-\d{2}$/.test(parsed.month) ? parsed.month : null,
    sessionOn: typeof parsed.sessionOn === "string" && DAY.test(parsed.sessionOn) ? parsed.sessionOn : null,
    items
  };
}

const WAITING = new Set(["open", "proposed"]);
const isOverdue = (due, today) => DAY.test(String(due ?? "")) && due < today;

// The person's session: every waiting item in the order they should take it.
//   actions    the register as the Actions page sees it (pending decisions applied,
//              `blockedBy` resolved, `pullRequests` with their current heads)
//   file       parseSessionFile's result, or null
//   heads      Map of pull request number -> current head commit, for the file's items
//   decisions  every decision saved so far
//   repositoryUrl  `https://github.com/<owner>/<repo>`, for pull request links
// An item is `approvable` only when one click can record it honestly: it has
// something to approve, and every pull request it covers has a known head.
export function buildSession({ personId, actions = [], file = null, heads = new Map(), decisions = [], repositoryUrl = null, today = new Date().toISOString().slice(0, 10), actionRevision = () => "", actionOptions = () => [] }) {
  const mine = actions.filter((action) => action.ownerId === personId && WAITING.has(action.status));
  const open = mine.filter((action) => !(Array.isArray(action.blockedBy) && action.blockedBy.length));
  const linkedNumbers = new Set(open.flatMap((action) => (action.pullRequests ?? []).map(({ number }) => number)));
  const approvedAt = (id, headSha, revision) => decisions
    .filter((decision) => decision.actionId === id && decision.by === personId && decision.outcome === "approved"
      && (headSha ? decision.pullRequest?.headSha === headSha : decision.session?.revision === revision))
    .sort((a, b) => String(b.on).localeCompare(String(a.on)))[0] ?? null;

  const fromFile = (item) => {
    const headSha = item.pullRequest ? heads.get(item.pullRequest) ?? null : null;
    const revision = sessionItemRevision(item);
    const canApprove = ["approve", "review"].includes(item.kind);
    const approved = canApprove ? approvedAt(item.id, item.pullRequest ? headSha : null, revision) : null;
    // The link is used only when it points into the program repository; otherwise the
    // program repository's own address for that number.
    const inRepository = item.url && repositoryUrl && item.url.toLowerCase().startsWith(`${repositoryUrl.toLowerCase()}/pull/`);
    const pullRequests = item.pullRequest
      ? [{ number: item.pullRequest, url: inRepository || !repositoryUrl ? item.url ?? null : `${repositoryUrl}/pull/${item.pullRequest}`, headSha }]
      : [];
    return {
      ...item,
      source: "session",
      sign: item.kind === "review",
      revision,
      pullRequests,
      versions: pullRequests.map((pr) => `${pr.number}:${pr.headSha ?? ""}`).join(","),
      // The summary was written for another version of the pull request.
      stale: Boolean(item.summarizedAt && headSha && item.summarizedAt !== headSha),
      approved: approved ? { on: approved.on, id: approved.id } : null,
      approvable: canApprove && !approved && (!item.pullRequest || Boolean(headSha)),
      ...(canApprove && item.pullRequest && !headSha ? { reason: "The current version of the pull request could not be read. Reload before approving." } : {})
    };
  };
  const fromAction = (action) => {
    const signOff = action.kind === "approval";
    const decides = !["fix", "external"].includes(action.kind);
    const options = actionOptions(action);
    const pullRequests = action.pullRequests ?? [];
    const headsKnown = pullRequests.every((pr) => pr.headSha);
    const approvable = decides && !options.length && Boolean(String(action.suggestedAnswer ?? "").trim()) && headsKnown;
    return {
      id: action.id,
      source: "action",
      kind: signOff ? "review" : decides ? "decide" : "task",
      title: action.title || action.id,
      what: line(action.why || action.question, MAX_TEXT),
      changed: line(action.agent?.note, MAX_TEXT),
      draft: decides ? String(action.suggestedAnswer ?? "") : "",
      steps: decides ? "" : String(action.suggestedAnswer ?? ""),
      sign: signOff,
      due: DAY.test(String(action.due ?? "")) ? action.due : null,
      overdue: isOverdue(action.due, today),
      priority: action.priority ?? null,
      revision: actionRevision(action),
      pullRequests,
      versions: pullRequests.map((pr) => `${pr.number}:${pr.headSha ?? ""}`).join(","),
      approved: null,
      approvable,
      ...(decides && !approvable ? { reason: options.length ? "This one has options to choose from. Answer it on the Actions page."
        : !headsKnown ? "The current version of the pull request could not be read. Reload before approving."
          : "Nothing is proposed yet. Message the agent on the Actions page." } : {})
    };
  };

  const items = (file?.items ?? [])
    // An action that links the pull request already covers it; show it once.
    .filter((item) => !(item.pullRequest && linkedNumbers.has(item.pullRequest)))
    .map(fromFile);
  const fromActions = open.map(fromAction);
  const byDue = (a, b) => Number(b.overdue) - Number(a.overdue) || String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")) || a.id.localeCompare(b.id, undefined, { numeric: true });
  const sections = {
    approve: items.filter((item) => item.kind === "approve"),
    review: [...fromActions.filter((item) => item.kind === "review").sort(byDue), ...items.filter((item) => item.kind === "review")],
    decide: fromActions.filter((item) => item.kind === "decide").sort(byDue),
    task: fromActions.filter((item) => item.kind === "task").sort(byDue),
    ratify: items.filter((item) => item.kind === "ratify"),
    fyi: items.filter((item) => item.kind === "fyi")
  };
  const waiting = (list) => list.filter((item) => !item.approved).length;
  return {
    personId,
    generatedAt: file?.generatedAt ?? null,
    month: file?.month ?? null,
    sessionOn: file?.sessionOn ?? null,
    sections,
    counts: {
      approve: waiting(sections.approve),
      review: waiting(sections.review),
      decide: sections.decide.length,
      task: sections.task.length,
      overdue: sections.task.filter((item) => item.overdue).length,
      ratify: sections.ratify.length,
      fyi: sections.fyi.length,
      blocked: mine.length - open.length,
      oneClick: [...sections.approve, ...sections.review, ...sections.decide].filter((item) => item.approvable).length
    }
  };
}

// The item an Approve names, with its section, or null.
export function findSessionItem(session, id) {
  for (const list of Object.values(session.sections)) {
    const found = list.find((item) => item.id === id);
    if (found) return found;
  }
  return null;
}
