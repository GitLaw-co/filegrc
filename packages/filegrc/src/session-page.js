import { appName } from "./app-name.js";
import { escapeHtml, renderMarkdown } from "./markdown.js";

// The session page: everything that waits on one person, queued on one page.
// One form holds every item. "Approve selected" saves one decision per ticked
// item; each item also has its own Approve button. A review the person signs
// shows the prepared draft and what they confirm, and is approved only with its
// own box ticked. Works without script; the app adds "Select all" and the count.
//
// `session` is buildSession's result; `results` is what the last Approve saved
// and refused, by item.
export function renderSessionPage({ viewer = null, personId = null, exists = true, session = null, people = [], problems = [], results = null, error = null, fragment = false, today = new Date().toISOString().slice(0, 10) }) {
  const base = fragment ? "#/session" : "/session";
  const actionsBase = fragment ? "#/actions" : "/actions";
  const personName = (id) => people.find((person) => person.id === id)?.title || id || "Nobody";
  const own = Boolean(viewer?.personId && personId && viewer.personId === personId);
  const name = personId ? personName(personId) : "";
  const first = name.split(" ")[0] || name;
  const title = own ? "My session" : personId ? `${first}'s session` : "Session";

  const resultFor = new Map((results ?? []).map((result) => [result.id, result]));
  const saved = (results ?? []).filter((result) => result.ok);
  const refused = (results ?? []).filter((result) => !result.ok);
  const notice = results
    ? `<div class="panel session-result" role="status">${saved.length ? `<p><strong>${saved.length} approved.</strong> Each one is recorded under your name with the version you saw. The agent picks them up within a few minutes.</p>` : ""}${refused.length ? `<p><strong>${refused.length} not approved:</strong></p><ul>${refused.map((result) => `<li><a href="#session-${escapeHtml(result.id)}">${escapeHtml(result.id)}</a>: ${escapeHtml(result.error)}</li>`).join("")}</ul>` : ""}</div>`
    : "";

  const prScope = (item) => (item.pullRequests ?? []).map((pr) => pr.headSha
    ? `<p class="session-version">Approves pull request ${pr.url ? `<a href="${escapeHtml(`${pr.url}/files`)}" target="_blank" rel="noopener noreferrer">#${escapeHtml(pr.number)}</a>` : `#${escapeHtml(pr.number)}`} at version <code>${escapeHtml(pr.headSha.slice(0, 7))}</code>.${item.stale ? ' <strong class="session-stale">It changed after this summary was written. Read the pull request before approving.</strong>' : ""}</p>`
    : `<p class="session-version">The current version of pull request #${escapeHtml(pr.number)} could not be read. Reload the page before approving.</p>`).join("");
  const hiddenFor = (item) => `<input type="hidden" name="revision:${escapeHtml(item.id)}" value="${escapeHtml(item.revision ?? "")}"><input type="hidden" name="versions:${escapeHtml(item.id)}" value="${escapeHtml(item.versions ?? "")}">`;
  const link = (item) => {
    const url = item.url ?? item.pullRequests?.[0]?.url ?? null;
    if (url) return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${item.pullRequests?.length ? `Open pull request #${escapeHtml(item.pullRequests[0].number)}` : "Open"}</a>`;
    if (item.source === "action") return `<a href="${actionsBase}?${escapeHtml(new URLSearchParams({ q: item.id, owner: "", status: "all" }).toString())}">Open ${escapeHtml(item.id)}</a>`;
    return "";
  };
  const outcome = (item) => {
    const result = resultFor.get(item.id);
    if (result && !result.ok) return `<p class="session-refused" role="alert">Not approved: ${escapeHtml(result.error)}</p>`;
    if (item.approved) return `<p class="session-approved">Approved by ${own ? "you" : escapeHtml(first)} on ${escapeHtml(String(item.approved.on).slice(0, 10))}${item.pullRequests?.[0]?.headSha ? ` at version <code>${escapeHtml(item.pullRequests[0].headSha.slice(0, 7))}</code>` : ""}.</p>`;
    return "";
  };
  const body = (item) => `<p class="session-what">${escapeHtml(item.what)}</p>
    ${item.changed ? `<p class="session-changed"><strong>What changed:</strong> ${escapeHtml(item.changed)}</p>` : ""}
    ${item.ifApproved ? `<p class="session-changed"><strong>If you approve:</strong> ${escapeHtml(item.ifApproved)}</p>` : ""}`;
  const meta = (item) => [item.id, item.due ? `Due ${item.due}` : "", item.waitingSince ? `Waiting since ${item.waitingSince}` : ""].filter(Boolean).map(escapeHtml).join(" · ");
  const head = (item, tags = "") => `<header class="action-card-head"><div class="action-card-main"><h3 class="action-title">${escapeHtml(item.title)}</h3><p class="action-meta">${meta(item)}${link(item) ? ` · ${link(item)}` : ""}</p></div><div class="action-tags">${tags}${item.overdue ? '<span class="status-pill tone-amber-outline">Overdue</span>' : ""}</div></header>`;

  const confirmsList = (item) => (item.confirms?.length
    ? `<div class="session-confirms"><p><strong>You are confirming:</strong></p><ol>${item.confirms.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ol></div>` : "");
  // A plain approval: tick it for the batch, or approve it alone.
  const approveCard = (item) => {
    const can = own && item.approvable;
    return `<article class="panel action-card session-item${item.approved ? " is-closed" : ""}" id="session-${escapeHtml(item.id)}">
      ${head(item)}
      ${body(item)}
      ${confirmsList(item)}
      ${item.approved ? "" : prScope(item)}
      ${outcome(item)}
      ${can ? `${hiddenFor(item)}<div class="session-respond"><label class="session-pick"><input type="checkbox" name="item" value="${escapeHtml(item.id)}" data-session-pick> Select</label><button class="button outline" type="submit" name="only" value="${escapeHtml(item.id)}">Approve this one</button></div>` : ""}
      ${!item.approved && !item.approvable && item.reason ? `<p class="action-note">${escapeHtml(item.reason)}</p>` : ""}
    </article>`;
  };
  // A review the person signs: the draft and what they confirm, then their own tick.
  const reviewCard = (item) => {
    const can = own && item.approvable;
    const confirms = confirmsList(item);
    const draft = item.draft ? `<details class="session-draft" open><summary>${item.source === "action" ? "What you are signing off" : "The prepared draft"}</summary><div class="markdown">${renderMarkdown(item.draft)}</div></details>` : "";
    return `<article class="panel action-card session-item${item.approved ? " is-closed" : ""}" id="session-${escapeHtml(item.id)}">
      ${head(item, '<span class="action-kind">You sign this</span>')}
      ${body(item)}
      ${confirms}
      ${draft}
      ${item.approved ? "" : prScope(item)}
      ${outcome(item)}
      ${can ? `${hiddenFor(item)}<div class="session-respond"><label class="session-pick"><input type="checkbox" name="confirm" value="${escapeHtml(item.id)}" data-session-pick> I have read the draft and I confirm the points above</label><button class="button outline" type="submit" name="only" value="${escapeHtml(item.id)}">Sign this one</button></div>` : ""}
      ${!item.approved && !item.approvable && item.reason ? `<p class="action-note">${escapeHtml(item.reason)}</p>` : ""}
    </article>`;
  };
  // A question or a task: answered on its action card, linked here.
  const decideCard = (item) => item.approvable
    ? `<article class="panel action-card session-item" id="session-${escapeHtml(item.id)}">
      ${head(item, '<span class="action-kind">Question</span>')}
      ${body(item)}
      <details class="session-draft"><summary>Suggested answer</summary><div class="markdown">${renderMarkdown(item.draft)}</div></details>
      ${prScope(item)}
      ${outcome(item)}
      ${own ? `${hiddenFor(item)}<div class="session-respond"><label class="session-pick"><input type="checkbox" name="item" value="${escapeHtml(item.id)}" data-session-pick> Select</label><button class="button outline" type="submit" name="only" value="${escapeHtml(item.id)}">Approve this one</button></div>` : ""}
    </article>`
    : `<article class="panel action-card session-item" id="session-${escapeHtml(item.id)}">${head(item, '<span class="action-kind">Question</span>')}${body(item)}<p class="action-note">${escapeHtml(item.reason ?? "")}</p></article>`;
  const taskCard = (item) => `<article class="panel action-card session-item" id="session-${escapeHtml(item.id)}">${head(item, '<span class="action-kind">Task</span>')}${body(item)}${item.steps ? `<details class="session-draft"><summary>Steps</summary><div class="markdown">${renderMarkdown(item.steps)}</div></details>` : ""}<p class="action-note">Mark it done on its action card.</p></article>`;
  const readRow = (item) => `<li id="session-${escapeHtml(item.id)}"><strong>${escapeHtml(item.title)}</strong>${item.what ? ` — ${escapeHtml(item.what)}` : ""}${item.changed ? ` <span class="session-read-changed">${escapeHtml(item.changed)}</span>` : ""}${link(item) ? ` ${link(item)}` : ""}</li>`;

  const group = (id, heading, count, lead, inner) => inner
    ? `<section class="action-group session-group" id="session-${id}"><h2 class="action-group-title">${escapeHtml(heading)} <span class="action-group-count">${count}</span></h2><p class="session-lead">${escapeHtml(lead)}</p>${inner}</section>`
    : "";
  let content = "";
  if (!exists) {
    content = `<p class="empty">This program has no action register, so there is no session to show.</p>`;
  } else if (!personId || !session) {
    content = `<p class="empty">Sign in on the hosted site to see your session, or open one by person: <code>${base}?person=&lt;Person ID&gt;</code>.</p>`;
  } else {
    const { sections, counts } = session;
    const oneClick = [...sections.approve, ...sections.decide].filter((item) => item.approvable).length;
    const parts = [
      counts.approve ? `${counts.approve} to approve` : "",
      counts.review ? `${counts.review} to sign` : "",
      counts.decide ? `${counts.decide} ${counts.decide === 1 ? "question" : "questions"}` : "",
      counts.task ? `${counts.task} ${counts.task === 1 ? "task" : "tasks"}${counts.overdue ? ` (${counts.overdue} overdue)` : ""}` : "",
      counts.ratify ? `${counts.ratify} to ratify at the next oversight review` : "",
      counts.fyi ? `${counts.fyi} to read` : ""
    ].filter(Boolean);
    const summary = `<section class="panel session-summary" aria-label="Summary"><p><strong>${parts.length ? escapeHtml(parts.join(" · ")) : "Nothing is waiting."}</strong></p>
      <p class="session-lead">${session.generatedAt ? `Pull requests and reading list as of ${escapeHtml(session.generatedAt.slice(0, 16).replace("T", " "))} UTC. ` : "No queue file has been written for this person yet, so only their action cards are listed. "}${session.sessionOn ? `Next session: ${escapeHtml(session.sessionOn)}. ` : ""}${counts.blocked ? `${counts.blocked} more ${counts.blocked === 1 ? "action waits" : "actions wait"} on something else first and ${counts.blocked === 1 ? "is" : "are"} left out.` : ""}</p>
      ${own ? "" : `<p class="action-note">Only ${escapeHtml(name)} can approve these, signed in as themselves. Nobody approves for them.</p>`}</section>`;
    const bar = own && oneClick + sections.review.filter((item) => item.approvable).length > 0
      ? `<div class="panel session-bar"><label class="session-pick"><input type="checkbox" data-session-all> Select all plain approvals <span class="action-person-count">${oneClick}</span></label><button class="button primary" type="submit" data-session-submit>Approve selected</button></div><p class="session-lead">One decision is saved per item, under your name, for the version shown on its card. An item whose pull request changed after you opened this page is refused and stays here. Reviews you sign are included only when you tick their own box.</p>`
      : "";
    const approveGroup = group("approve", "Approve", counts.approve, "Changes that need your approval before they merge. One sentence each; the link opens the change.", sections.approve.length ? `<div class="action-list">${sections.approve.map(approveCard).join("\n")}</div>` : "");
    const reviewGroup = group("review", "Reviews you sign", counts.review, "Each one shows the prepared draft and what you confirm. Your approval is your signature, so each has its own box.", sections.review.length ? `<div class="action-list">${sections.review.map(reviewCard).join("\n")}</div>` : "");
    const decideGroup = group("decide", "Questions for you", counts.decide, "A suggested answer waits for your yes. One with options is answered on its action card.", sections.decide.length ? `<div class="action-list">${sections.decide.map(decideCard).join("\n")}</div>` : "");
    const taskGroup = group("task", "Your tasks", counts.task, "Work only you can do, overdue first.", sections.task.length ? `<div class="action-list">${sections.task.map(taskCard).join("\n")}</div>` : "");
    const ratifyGroup = group("ratify", "To ratify at the next oversight review", counts.ratify, "Policy and procedure changes management approved since the last oversight review. They are already in effect; you ratify them together at the review. Nothing to press here.", sections.ratify.length ? `<ul class="session-read">${sections.ratify.map(readRow).join("")}</ul>` : "");
    const fyiGroup = group("fyi", "For your information", counts.fyi, "Merged without needing your approval. Read them; comment on the linked page if something is wrong.", sections.fyi.length ? `<ul class="session-read">${sections.fyi.map(readRow).join("")}</ul>` : "");
    const form = `<form class="session-form" method="post" action="/session"><input type="hidden" name="person" value="${escapeHtml(personId)}">${bar}${approveGroup}${reviewGroup}${decideGroup}</form>`;
    content = `${summary}${form}${taskGroup}${ratifyGroup}${fyiGroup}`;
  }
  const page = `<div class="page-intro"><div>
      <p class="kicker">${escapeHtml(viewer?.name || viewer?.email || "Session")}</p>
      <h1 class="action-heading">${escapeHtml(title)}</h1>
      <p>Everything waiting on ${own ? "you" : escapeHtml(name || "one person")}, on one page. As of ${escapeHtml(today)}.</p>
    </div></div>
    ${error ? `<p class="panel dialog-error" role="alert">${escapeHtml(error)}</p>` : ""}
    ${problems.map((problem) => `<p class="panel dialog-error" role="alert">${escapeHtml(problem)}</p>`).join("")}
    ${notice}
    ${content}`;
  if (fragment) return `<div class="action-page session-page">${page}</div>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)} · ${escapeHtml(appName())}</title>
  <link rel="stylesheet" href="/filegrc.css">
</head>
<body class="standalone-page">
  <a class="skip-link" href="#main">Skip to content</a>
  <main id="main" class="page action-page session-page">
    ${page}
    <p><a href="/">Open the program</a>${viewer ? ` · <a href="/auth/logout">Sign out</a>` : ""}</p>
  </main>
  <script>(${wireSessionForm.toString()})(document);</script>
</body>
</html>`;
}

// "Select all" ticks every plain approval (never a review's own box) and the
// button shows how many items it will approve. Embedded in the standalone page
// and in the app, so it may only use its argument.
export function wireSessionForm(root) {
  const form = root.querySelector("form.session-form");
  if (!form) return;
  const picks = [...form.querySelectorAll("input[data-session-pick]")];
  const all = form.querySelector("input[data-session-all]");
  const submit = form.querySelector("button[data-session-submit]");
  const refresh = () => {
    const count = picks.filter((pick) => pick.checked).length;
    if (submit) {
      submit.textContent = count ? "Approve selected (" + count + ")" : "Approve selected";
      submit.disabled = count === 0;
    }
    const plain = picks.filter((pick) => pick.name === "item");
    if (all) all.checked = plain.length > 0 && plain.every((pick) => pick.checked);
  };
  all?.addEventListener("change", () => {
    for (const pick of picks) if (pick.name === "item") pick.checked = all.checked;
    refresh();
  });
  for (const pick of picks) pick.addEventListener("change", refresh);
  refresh();
}

export const SESSION_STYLES = `
.session-summary,.session-bar,.session-result{display:grid;gap:6px;padding:14px 18px;margin:0 0 14px}.session-summary p,.session-bar p,.session-result p{margin:0}.session-result{border-left:3px solid var(--accent)}.session-result ul{margin:0;padding-left:20px}.session-bar{position:sticky;top:0;z-index:2;grid-template-columns:1fr auto;align-items:center;margin-bottom:8px;box-shadow:0 1px 0 var(--line)}.session-lead{margin:0 0 10px;color:var(--muted);font-size:13px;max-width:80ch}.session-what{margin:0;max-width:76ch;font-size:14px}.session-changed{margin:0;max-width:76ch;font-size:13.5px;color:var(--muted)}.session-changed strong{color:var(--ink)}.session-version{margin:0;font-size:13px}.session-stale{color:var(--warn,#9a5b00)}.session-respond{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px}.session-pick{display:inline-flex;align-items:center;gap:8px;min-height:40px;font-size:14px;cursor:pointer}.session-pick input{width:18px;height:18px}.session-approved{margin:0;font-size:13px;color:var(--muted)}.session-refused{margin:0;font-size:13.5px;font-weight:600}.session-confirms p{margin:0 0 4px;font-size:13.5px}.session-confirms ol{margin:0;padding-left:22px;font-size:14px;max-width:76ch}.session-draft{border-top:1px solid var(--line);padding-top:8px}.session-draft>summary{cursor:pointer;color:var(--muted);font-size:13px;font-weight:650}.session-draft .markdown{max-width:76ch;font-size:14px}.session-draft .markdown p,.session-draft .markdown li{font-size:14px;line-height:1.5}.session-read{margin:0;padding-left:20px;display:grid;gap:6px;font-size:14px;max-width:90ch}.session-read-changed{color:var(--muted)}
@media(max-width:620px){.session-bar{grid-template-columns:1fr}.session-respond .button,.session-bar .button{width:100%;justify-content:center}}
`;
