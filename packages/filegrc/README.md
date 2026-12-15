# FileGRC

FileGRC is a zero-dependency Node.js engine for Git-native GRC workspaces. It validates structured JSON records and their Markdown companions, renders a local web app, provides safe CRUD operations, and builds a read-only audit view.

Program Readiness checks management-owned scope, policy adoption, control implementation, and authoritative evidence mapping without requiring an audit record. Audit Readiness starts after CPA engagement and checks the firm-agreed date or period, engagement-specific management documents, operating evidence, and Type 2 population completeness.

The Controls list focuses on implementation and its next action. The Obligations list shows schedule state separately, including proposals, approved schedules, and Policies awaiting activation or their effective date. Enabled work starts when its governing content is effective and a linked Control is implemented.

Most users should create a complete workspace:

```sh
npx create-filegrc@latest company-grc
```

Inside a workspace:

```sh
npx filegrc validate
npx filegrc serve
npx filegrc setup --help
npx filegrc build
npx filegrc guide risk-assessment
npx filegrc program-path --next --json
npx filegrc scaffold risk-assessment --title "2026 Annual Risk Assessment"
npx filegrc list risk --json
npx filegrc references risk-example --json
npx filegrc describe risk
npx filegrc search "access review"
npx filegrc evidence-map --json
npx filegrc program-readiness --summary --json
npx filegrc program-readiness --require-ready
npx filegrc audit-readiness audit-id
npx filegrc prepare-audit audit-id
npx filegrc evidence-packet --start 2026-01-01 --end 2026-06-30 --audit audit-id
```

## Upgrade an existing workspace

Package updates may include optional starter Policy and Control revisions. Review them without writing:

```sh
npx filegrc policy-library
```

The command shows an exact diff only when the current text still matches the prior starter default. It skips customized, approved, active, superseded, and retired Policy content. Accept one named proposal revision only with the command printed by the review, which includes `--accept`, `--proposal-revision`, and `--yes`. Acceptance fails if the proposal changed after review. It changes only the listed defaults and does not approve a Policy, activate it, or mark a Control implemented.

The normal runtime uses data model v13. Model v11 adds Control oversight; existing model v10 workspaces start with a read-only preview:

```sh
npx filegrc migrate --to-model 11 --preview --json
```

Review every automatic, review-required, and unsupported item. Model v11 removes the old per-Control implementation approval fields. Owners can record implementation directly, while periodic Control oversight uses one Collection Review at the end of Step 3. Policy, Document, and Training approvals stay independent. Resolve unsupported items before applying the same migration with `--yes`. The [model v11 upgrade guide](https://github.com/Alignbase/filegrc/blob/main/docs/upgrading-to-model-v11.md) documents the review.

A model v2 workspace must migrate to v3 first:

```sh
npx filegrc migrate --to-model 3 --preview --json
```

The migration writes one atomic batch, validates model v3, changes no Git history, and is safe to rerun. The [model v3 upgrade guide](https://github.com/Alignbase/filegrc/blob/main/docs/upgrading-to-model-v3.md) explains every migration class and the review that follows. Apply it before previewing models v4, v5, and v6 in order.

A model v1 workspace must migrate to v2 first:

```sh
npx filegrc migrate --to-model 2 --preview --json
```

Follow the [model v2 upgrade guide](https://github.com/Alignbase/filegrc/blob/main/docs/upgrading-to-model-v2.md), then migrate one model version at a time through model v12.

`filegrc serve --help` prints bind, port, environment, and safety options without starting the server. The editable server prefers `127.0.0.1:8787` and chooses another available port when that port is occupied. Set `FILEGRC_HOST`, `FILEGRC_PORT`, or the matching flags when needed. In trunk mode, browser saves synchronize, commit, and push from the authoritative branch. Use `--allow-non-authoritative-writes` for local development in a task checkout; the override never commits or pushes.

`filegrc setup` provides the headless equivalent of browser onboarding. Run it without arguments for guided terminal setup, or pass all initial service-boundary fields and a management program goal as flags or a JSON payload. Add `--preview` to validate and inspect the planned System and Program writes without saving. Add `--summary --json` for compact agent output. Selecting Type 1 or Type 2 updates the Program goal and selected Systems. Setup does not select Framework records, link Controls, create Evidence Artifacts, or create an Audit record.

`filegrc program-path --next --json` gives an agent the current step and first action without loading the full lifecycle. Use `--summary` for compact status across all five steps, `--current` for the full current-step guide, or no compact flag for every step. `filegrc guide <type>` repeats the matching page guidance and adds fields, relationship candidates, Markdown slots, and timing for that record type.

`filegrc program-readiness` reports whether management can start a candidate Type 2 period. Add `--summary --json` for compact stage counts and next actions, or omit `--summary` for every readiness item. Use `--require-ready` in automation. Pass `--program PROGRAM_ID` when more than one active Program exists. The command does not require an Audit ID or CPA firm.

Step 2 uses one Policies page to review Policies, program Documents, and Training, while keeping their record types separate. Step 3 implements linked requirements, defines schedules as Obligations, and uses `filegrc activate-content --scaffold` to record the active Person, separate activation date, and revision for approved Documents and Training. Control implementation also checks expected evidence, authoritative source Components, and source readiness. During Step 4, create Evidence only when operation produces a real record or artifact. Keep engagement-scoped terms, management assertions, representation letters, and other Audit Documents in Step 5. Link each one to one Audit and use `filegrc activate-documents --audit AUDIT_ID --scaffold` after approval.

`filegrc obligations` shows recurring work and a task-level preview for each Policy Event, including owners, deadlines, and requested proof. `filegrc trigger` adds the event and all of its Action Items to the Work Queue atomically, then prints the created task IDs and deadlines.

Long-form Markdown lives beside its JSON record. FileGRC derives the Markdown path, so records do not store it.

Headless creates and updates require the `{ "record": {...}, "content": {...}, "revision": "...", "contentRevisions": {...} }` mutation envelope used by the web app. Run `filegrc scaffold` for a new mutation or `filegrc get <id> --mutation` before an update; stale record and Markdown writes are rejected. Use `filegrc content <type> <id>` to read a companion and `--write <file|->` to replace it. `filegrc guide --json` is the compact action and resource index for agents.

Use `filegrc attach <evidence-id> <source-file>` to copy a fixed evidence file under its record and update `filePaths` without overwriting an existing attachment.

Use `filegrc detach <evidence-id> <attachment-name> --yes` for explicit removal. Evidence records with linked local attachments cannot be deleted.

The package requires Node.js 20 or newer. It uses Git for authors, commit timestamps, messages, diffs, and revisions. New workspaces use trunk mode, which fetches and fast-forwards before each browser mutation, validates and commits the saved change, then pushes. Agents and terminal users use Git directly; the FileGRC CLI does not wrap pull, commit, or push.

The editable server has no authentication and binds to loopback by default. Put it behind trusted authentication before exposing it on a network, or publish the read-only static build.

To let an auditor browse an audit, `POST /api/auditor-links` with `{ "auditId": "audit-id", "hours": 168 }`. The response URL opens a read-only page built from the evidence-packet indexes at the commit checked out when the link was issued, organised by the Audit's control tests. Pass `"tag": "audit-2026"` to use the commit a Git tag names instead. Later commits and moved tags do not change what a link shows. Links are HMAC-signed over path, commit, and expiry and last 1 to 168 hours. By default the signing key is generated at startup, so links stop working when the server restarts; set `FILEGRC_AUDITOR_LINK_SECRET` to at least 32 random characters to keep them valid across restarts. Changing it revokes every issued link. Evidence file links on the page expire after one hour. Locally, the URL points to a separate read-only listener on the same host, started with the first link. In hosted mode, the URL starts with `FILEGRC_PUBLIC_URL` and the main server answers `/auditor/...` itself, without sign-in, so links work behind the TLS proxy. Either way only `GET /auditor/...` with a valid signature is served; other methods get `403`, no cookie is set, and the signature never opens the editing server's routes. The page lists the evidence management linked; it does not judge whether that evidence is sufficient. In hosted mode only people listed in `FILEGRC_ADMIN_EMAILS` can issue links, by API or with the Share with auditor button on the Audits list and each Audit (`/auditor-links` redirects there); each issued link is logged to stdout as one `[filegrc audit]` JSON line naming the Person, email, tag (`snapshot-<date>` when none was given), Audit ID, commit, and expiry.

### Hosted mode with Google sign-in

Hosted mode puts Google sign-in in front of every page and API route. It is off unless all five required variables are set; setting only some of them stops the server from starting.

| Variable | Value |
| --- | --- |
| `FILEGRC_GOOGLE_CLIENT_ID` | OAuth 2.0 web client ID from Google Cloud. |
| `FILEGRC_GOOGLE_CLIENT_SECRET` | The client's secret. |
| `FILEGRC_ALLOWED_EMAIL_DOMAIN` | The one email domain that may sign in, such as `example.com`. |
| `FILEGRC_SESSION_SECRET` | At least 32 random characters used to sign session cookies. |
| `FILEGRC_PUBLIC_URL` | The HTTPS address people open, such as `https://grc.example.com`. Register `<FILEGRC_PUBLIC_URL>/auth/callback` as the client's redirect URI. |
| `FILEGRC_ADMIN_EMAILS` | Optional. Comma-separated emails of people who may issue auditor links. Each must be in the allowed domain and match an `active` Person; other entries are ignored. |
| `FILEGRC_AUDITOR_LINK_SECRET` | Optional. At least 32 random characters used to sign auditor links, so they stay valid across restarts. Unset, each start uses a new key. |
| `FILEGRC_APP_NAME` | Optional. The name shown in window titles and the sidebar instead of FileGRC, such as `Example Compliance`. |
| `FILEGRC_ACTION_DECISIONS_BRANCH` | Optional. The branch that action decisions and change suggestions are pushed to. Defaults to `action-decisions`. `main`, `master`, `trunk`, `develop`, the authoritative branch and the checked-out branch are refused. |
| `FILEGRC_ACTION_REGISTER_BRANCH` | Optional. Read the action register (`actions/`) from this branch of the repository remote instead of the checked-out workspace, fetched with the decisions. Action changes are then committed straight to that branch, with no pull request into the authoritative branch. Must differ from the decisions branch. When the branch is missing, the Actions page shows no register. |
| `FILEGRC_BUILD_COMMIT` | Optional. The commit the server was built from, shown as the site version in the sidebar. Unset, the package version is shown. |

The bottom of the sidebar shows what the site is serving: the site version, the data version (the workspace commit), the action register version when it has its own branch, and when the data was last synced. `GET /api/site-status` returns the same facts as JSON. FileGRC syncs the checkout once at startup. If something else keeps it current, such as a loop in the container, have it run `touch "$(git rev-parse --absolute-git-dir)/filegrc-synced"` after each successful sync: the file's modification time is the last sync. The line turns amber after 10 minutes without a sync and red after 60. A local server shows the versions and makes no sync claim unless that file exists. A page left open across a deploy asks for a reload.

A person can sign in only when Google reports a verified email in the allowed domain and an `active` Person record has the same `email`. Anyone else gets a 403 page and no session. The session is an HMAC-signed `HttpOnly`, `Secure`, `SameSite=Lax` cookie that lasts 8 hours; nothing is stored on disk or under `data/`. Changing `FILEGRC_SESSION_SECRET` signs everyone out. Open `/auth/logout` to sign out.

Signed-in people can read the program but cannot change it: the app reports itself read-only and hides edit controls, and hosted mode rejects every write with 403, except four: acknowledgements, below, `POST /api/auditor-links` for people listed in `FILEGRC_ADMIN_EMAILS`, and the action decisions and change suggestions described in the next section. Admins get no other write access; when the variable is unset, everyone gets 403 for auditor links. At `/acknowledgements` a signed-in person sees the approved Training, Policies, and Documents that program readiness says they still owe, reads each one, and confirms it. The server creates one completed `git-approval` Attestation for the signed-in Person, bound to the subject's current content revision, and, in trunk mode, commits only that file to the authoritative branch through the normal trunk browser write, then pushes it. In any other repository mode (including no renderer settings), for example when branch protection does not let the server push the authoritative branch, the same Attestation file is committed to the action decisions branch at its normal `data/attestations/<id>.json` path instead, the page counts it as done, and a second submit for the same subject is refused; a reviewed change adds it to the program. The request cannot choose the Person. The commit uses the server's Git identity; the message names the Person. A JSON `POST /acknowledgements` with `{ "record": { "subjectResourceIds": ["<id>"] } }` does the same and returns the created record. Serve over HTTPS, for example behind a TLS reverse proxy, because browsers drop `Secure` cookies on plain HTTP.

### Action register and change suggestions

A workspace may keep an action register: one JSON file per question in `actions/<ID>.json`, outside `data/` and not validated as records. FileGRC reads `id`, `title`, `ownerId` (a Person ID), `status` (`open`, `proposed`, `accepted`, `rejected`, `done`, `dropped`), `priority` (`p1`-`p3`), `blocksPeriodStart`, `due`, `question`, `suggestedAnswer`, `evidence` (`[{ label, url | path }]`), `confidence`, `kind`, `links`, `decision` and `history`, plus three optional fields for the page: `why` (one or two lines of Markdown shown under the title), `options` (`[{ value, label, detail?, recommended? }]`, the choices for a decision, sign-off or information request) and `tables` (`[{ title?, note?, cols: [string], rows: [[cell] | { <col>: cell }] }]`, compact tables shown on the card; cells are text). An optional `waitingOn` lists what the action waits on: `[{ action: "<ID>" } | { label, until? }]`, another action in the register or an outside party (`until` is a `YYYY-MM-DD` date shown beside the label). An `open` or `proposed` action is blocked while an action it waits on is still `open`, `proposed` or `accepted`, or while it has a `label` entry; a label entry blocks until someone removes it. Once every action it waits on is `done`, `dropped` or `rejected` (a pending response counts), the action stops being blocked on its own. An entry naming an action that is not in the register, or the action itself, does not block, and the Actions page lists it as a problem. An optional `actions/pending.json`, written by a job that can see open pull requests (FileGRC never calls GitHub), lists actions an open pull request marks `done` or `dropped`: `{ generatedAt, entries: [{ actionId, status, pullRequest: { number, url }, waitingFor? }] }`, where `waitingFor` is the Person ID the pull request waits for. An `open` or `proposed` action with an entry shows "Done — waiting for <person> in #<number>" and moves from Needs you to a collapsed "Done, waiting for approval" group; it counts as blocked. Entries for actions already closed are ignored, and an entry naming an action not in the register is listed as a problem. An action without these fields shows as before. `actions/schema.json` is ignored. When the folder has an action, the sidebar links to Actions, with a count of the signed-in person's actions waiting for a decision, and the overview opens with those actions: how many wait, how many block the period start, how many are overdue, and the first five. Blocked actions are left out of all of these. `GET /api/actions/summary` returns the same figures as JSON, plus `blocked` and `blockedEveryone`, the blocked actions that were left out, and `awaitingReview` and `awaitingReviewEveryone`, the part of those waiting on an open pull request.

Whoever maintains the register, usually an agent, may also say what it is doing. Both parts are optional and FileGRC only reads them. On an action file, `agent` is its last word on that action: `{ state, note, on, link? }`, where `state` is `working`, `done`, `waiting` or `needs-you`, `note` is at most 200 characters, `on` is an ISO timestamp and `link` is an https URL. Each card shows it as one line, such as "Agent · Working on it · 3 min ago — <note> Open". When a person has responded and the response is newer than `agent.on`, or the action has no `agent`, the line reads "Answer received — the agent picks it up within a few minutes" until the agent writes a newer `agent` or files the response. `actions/activity.json` is the agent's log: `{ entries: [{ on, kind, text, actionId?, link?, personId? }] }`, newest first, where `kind` is `did`, `working` or `waiting` and `text` is at most 160 characters. FileGRC keeps the newest 200 entries, skips an entry without a timestamp, a known kind and a text, and lists a file that is not JSON as a problem; the file is never read as an action. When the register has the log or any action has `agent`, the dashboard and the top of the Actions page show an **Agent activity** panel with three groups. **Working on now**: actions whose `agent.state` is `working`, plus `working` entries from the last 24 hours that no newer entry about the same action replaced. **Done today**: `did` entries dated today in UTC, the first eight on the dashboard and the first three on the Actions page, with the rest behind "Show more". **Waiting on people**: open actions that nothing blocks, by owner, with the count and the oldest due date, each linking to that person's list, followed by `waiting` entries from the last 7 days that are still current. With nothing in the first two groups the panel says "Nothing yet today. The agent runs every morning and whenever someone answers." `GET /api/agent-activity` returns `{ now, exists, enabled, today, entries, working, doneToday, waitingOnPeople, waiting, doneTodayLimit }` behind the same sign-in as the rest of the site; `now` is the server clock in milliseconds, which the page measures ages from. It reads the register through the Actions page's 30-second refresh and adds no polling.

A workspace may also say what makes each control pass. Whoever maintains it, usually a nightly job, writes `audit/handover/control-status.json`: `{ controls: [{ id, met, minimumBar, rigorous, barStatus, conditions: [{ type, label, met, detail }], waitsOn: [personId] }] }`. `met` says whether every condition holds, `minimumBar` is the lightest option that passes, `rigorous` is the stricter one, and `barStatus` is `proposed` until a person approves the bar, then `approved`. FileGRC only reads the file. Without it nothing changes; a file that is not JSON, a control without a boolean `met` and a control the workspace does not hold are left out. Each control's page then opens with a **Pass rule** panel: "Passes" or "Does not pass yet", each condition as "Met" or "Not met" with its detail, and under **What is missing** one line per person, such as "Waits on Dmitry: ACT-031". The actions come from the unmet conditions of type `action`, whose label starts with the action id, and each is listed under its owner in the action register. Below that the panel shows the **Minimum bar**, marked "Proposed" or "Approved", next to the **Rigorous option**. In hosted mode the control's owner or an admin sees **Pick the minimum bar** while the bar is proposed. A pick is saved as `actions/minimum-bars/<control id>/<id>.json` on the action decisions branch, through the same write as an action decision and never to main: `{ id, kind: "minimum-bar-accepted", controlId, controlCode, controlTitle, minimumBar, barRevision, by, email, as, on }`, where `as` is `owner` or `admin` and `barRevision` is the first 16 hex characters of the SHA-256 of `minimumBar`. The panel then reads "Recorded — the agent picks it up within a few minutes" until `barStatus` is `approved` or the bar's wording changes; a reworded bar can be picked again. A pick changes nothing on its own: whoever maintains the workspace reads it and sets `barStatus`. On the controls list, a control that is implemented but not `met` is marked "Does not pass its rule", and a planned one that is `met` is marked "Ready to switch on". `GET /api/control-pass-rules` returns `{ exists, controls: { <id>: { id, met, minimumBar, rigorous, barStatus, barRevision, conditions, waits, picked, canPick } } }` behind the same sign-in as the rest of the site, and `POST` with `{ controlId, barRevision }` saves a pick.

A person's **session** queues everything that waits on them on one page, `#/session` (`/session?fragment=1`; `?person=<Person ID>` shows someone else's queue, read-only). It lists the person's own waiting actions and the items of an optional `actions/sessions/<Person ID>.json`, written by a job that can see open pull requests (FileGRC never calls GitHub): `{ personId, generatedAt, month, sessionOn?, items: [{ id, kind, title, what, changed, ifApproved?, confirms?, draft?, url?, pullRequest?, summarizedAt? }] }`. `kind` is `approve` (a pull request to approve; `id` is `PR-<number>`), `review` (something the person signs: `id` is `PR-<number>` or `REVIEW-<name>`, with `confirms`, the statements they confirm, and `draft`, the prepared text), `ratify` or `fyi` (lists to read; nothing to press). A malformed item is skipped and reported. The person ticks items and presses **Approve selected**, or approves one item alone. Each approved item gets its own decision file `actions/decisions/<item id>/<decision id>.json`, the same record a single Approve writes: `outcome: "approved"`, `by`, `email`, `on`, `approvedAnswer` (the text shown) and `pullRequest: { url, number, headSha }`, where `headSha` is read from the remote at that moment. All decisions of one click are pushed together. An item is refused, by name, when its pull request head is not the one the page showed, its text changed, or it was already approved at that version; the others are still saved. A review is approved only with its own box ticked, never by "Select all". Only the person the session belongs to, signed in, can approve from it: an admin cannot, and the file itself never approves anything.

Actions opens inside the app at `#/actions`; the app loads the page from `/actions?fragment=1`, and a browser that opens `/actions` directly is redirected there. With no filter in the URL a signed-in person sees **Needs you**: their own actions that wait for a decision (`open` or `proposed`), as cards ordered by what blocks the period start, then overdue, then priority. Blocked actions leave that list for a closed **Blocked · N** group under it, and the counts in the row of people leave them out. Below it, **Waiting on others** groups everyone else's waiting actions by owner ("Alex · 5"), and **Show done** (a checkbox, off by default and remembered per browser) reveals the person's closed actions. A header counts how many of the selected person's actions are done and how many still block the period start. A row of people (Me, Everyone, each owner with their waiting count) picks whose actions to show, and the toolbar filters by search, status, priority, type and "blocks the period start"; choosing a status other than waiting shows one plain list. Everyone signed in can read every action. Each card shows the title, owner, due date, `why` (or the `question` when there is no `why`), any `tables`, a **Waiting on:** line naming what blocks it (the action ID, linked, and its title, or the label), and the response buttons; the suggested answer, evidence, links and record (the register's `history` plus responses not yet filed) sit under a closed **Background**. The owner, or anyone in `FILEGRC_ADMIN_EMAILS`, responds according to the action's `kind`. A task (`fix`, `external`) offers **Mark as done** (outcome `done`, sets the status to done) and **Done part of it** (`progress`, stays open), each with a required note for the audit record. A decision, sign-off or information request (`decision`, `approval`, `information`) offers **Approve** (one click; accepts the suggested answer as written; refused with 409 if the answer changed after the page was opened). When it has `options`, each option is its own button instead of Approve: the click saves an `approved` decision whose `note` starts with `Chose: <label>` and which carries `option: { value, label }`; an Approve without a listed option is refused with 400, and the 409 check covers the options as well as the answer. Every action also offers **Message the agent** (`feedback`: free text for the agent, not a statement for the record; the status does not change) and **Won't do** / **Reject** (`rejected`, with a reason). Locally the page is read-only.

The server never writes a decision to the authoritative branch, so branch protection on it stays intact. Each decision is one new file, `actions/decisions/<ID>/<decision id>.json`, committed on top of the decisions branch with plumbing commands (the checked-out branch, its index and working tree are not touched) and pushed with the server's normal Git credentials. A rejected push is fetched and retried. The file holds:

```json
{
  "id": "20261103T140509123Z-a1b2c3",
  "actionId": "ACT-001",
  "outcome": "approved",
  "by": "person-id",
  "email": "person@example.com",
  "on": "2026-11-03T14:05:09.123Z",
  "note": "",
  "approvedAnswer": "The suggested answer as it read when approved",
  "actionStatusBefore": "proposed"
}
```

`outcome` is `approved`, `feedback` or `rejected`; `note` is required for the last two; `approvedAnswer` appears only on approvals; `on` is UTC. The commit's author is the deciding Person. The page shows these decisions over the register as "waiting to be filed" (an approval shows the action as accepted, a rejection as rejected) until the register catches up: when the action's `history` has an entry with the same `on`, `by` and `outcome` (or that `decisionId`), its own `decision.on` is the same or later, or its status is no longer `open` or `proposed`. Whoever maintains the register folds the files into the action records through a normal reviewed change and copies each decision's `outcome`, `by`, `on` and `note` into `history`.

When an action's `links` include a pull request of the program repository (`https://github.com/<owner>/<repo>/pull/<n>`, where `<owner>/<repo>` is the GitHub repository the remote points at; links to other repositories are ignored), Approve covers a specific version of it. The page reads each pull request's head with `git ls-remote <remote> refs/pull/<n>/head` (the server's normal Git credentials are enough; no GitHub token), shows "This approves pull request #n at version <short sha>" with a link to the pull request's files, and sends those heads with the Approve. At submit the server reads the heads again and refuses with 409 if any differs: "The pull request changed since you opened this page — reload and review again." The approval file then also holds `pullRequest: { "url", "number", "headSha" }`, or `pullRequests: [...]` with one such entry per pull request when the action links several. Other outcomes, and actions without such links, are unchanged.

Every record and list page in hosted mode also has **Suggest a change**. Anyone signed in describes what is wrong; the server saves `actions/suggestions/<timestamp>-<record>-<suffix>.json` on the same branch with `id`, `kind: "suggestion"`, `recordType`, `recordId` (`null` for a whole list), `recordTitle`, `recordPath`, `text`, `by`, `email` and `on`. The dialog's "How it works" text comes from `faq/suggest-a-change.md` when it exists, without its first heading, and from a built-in default otherwise. Each decision and suggestion is logged to stdout as one `[filegrc audit]` JSON line.

The sidebar shows the workspace record's optional `brandName` and `brandSubtitle`, defaulting to FileGRC and SOC 2 workspace.

The workspace record may also name its own how-to guide with `guideTitle`, `guideMessage` and `guideHref` (an app route such as `#/help/how-we-work`, a path on the site, or an https URL). When `guideHref` is set, the guide takes the place of the FileGRC Autopilot promotion in the sidebar and on the Step 3 and Step 4 pages, and the overview shows it beside the Actions panel.

The authoritative data model ships in this package. Import the public Node.js API from `filegrc` and the model loader from `filegrc/model`.

## Workflow notification contacts

`getWorkItems(root, options)` returns the same work items as `assessWorkflow(root, options).workItems`, including stable `ownerIds` and `notificationContacts`. Each contact contains `personId` and optional `email` from the Person record. `notificationContacts(ownerIds, resources)` resolves active Team members and chairs and active Appointment holders to active People, deduplicated and sorted by Person ID. Inactive People receive no contact entry. People without email still have a Person ID contact.

Core calculates work and exposes repository contacts. Autopilot manages notification settings and Person-to-Slack links in its database, using Core contact Person IDs to look up destinations.

## FileGRC Autopilot

Run your SOC 2 program automatically. FileGRC Autopilot is the optional hosted service for owner reminders and policy-driven escalation.

`filegrc automation` reports local FileGRC Autopilot configuration. Add `--json` for the stable contract or `--open` to open the dashboard, or the setup guide when configuration is unavailable. These commands do not check live service status.

After connecting a repository, the Autopilot webapp offers a reviewable PR adding `.filegrc/hosted-automation.json`:

```json
{ "version": 1, "connectionId": "opaque-non-secret-id" }
```

Version 1 accepts exactly these fields. The ID contains 1–128 ASCII letters, digits, underscores, or hyphens and grants no access. A valid marker means configured locally. Billing, access, and delivery health remain authoritative in the webapp. Removing the marker does not disconnect service.

Core builds dashboard links as `https://app.filegrc.com/connections/<encoded connectionId>?repository=<encoded owner/repo>`. It derives the optional repository hint from one supported GitHub `origin` URL without contacting GitHub, omitting it when unavailable or ambiguous. The hint grants no authorization. Invalid or unsupported markers produce warnings and leave local workflows available; Core never rewrites the marker.

Track this file in Git. Existing repositories that ignore `.filegrc/` should use `.filegrc/*` and add `!.filegrc/hosted-automation.json`. Person mappings and delivery policy remain separate files.

Model v12 requires a complete Program Obligation schedule-set review before activation. Use `npx filegrc review-collection obligation --program PROGRAM_ID --scaffold`, record adopted rules, replacements, retired duplicates, and intentionally inapplicable proposals, then preview and save the exact revision with an independent reviewer. Reporting Channel Sets need independent approval in Step 1; Step 3 verifies their effective coverage and usability at cutover. Existing model v11 workspaces preview `npx filegrc migrate --to-model 12 --preview --json`. See the [model v12 upgrade guide](https://github.com/Alignbase/filegrc/blob/main/docs/upgrading-to-model-v12.md).

Schedule-review scaffolds keep the new reviewer, date and conclusion blank. Prior reviews remain historical context. For Obligations, inspect `scheduleReview` for changed rules, governing sources and before/after configured windows as of its stated date. The CLI prints only rows requiring a fresh decision. After reviewing the unchanged dispositions, explicitly set `confirmUnchangedSchedules` to `true` and retain `expectedPriorReviewRevision` and `expectedCollectionRevision`; FileGRC reconstructs and validates the complete decision set at preview and save. Changed rules and excluded proposals still need explicit decisions. Missing historical proof cannot be carried forward. Add `--include-operating-preview` to the scaffold, preview or save command when detailed first eligible work and proof are needed. Generated commands create a private review payload outside the checkout with `--output`, keeping the reviewed Git revision clean. Existing drafts are never overwritten. Edit that payload, then use the generated `--summary --json` preview and save commands for concise counts, bound revisions, review history and governed-content effects. Omit `--summary` for the complete JSON result. Existing complete decision arrays remain supported.


## Hosted runtime compatibility

A hosted application can run one tested stable patch per supported compatibility line. Before 1.0, the line is the minor version, such as `0.17.x`. From 1.0 onward, it is the major version, such as `1.x`. Core accepts stable repository versions in its own line, including both older and newer patches, while retaining workspace model, record validation, and API contract checks. The 0.20 runtime also reads unchanged repositories in the supported 0.18 and 0.19 lines; older runtimes reject repositories that adopt 0.20. Prereleases, malformed versions, and other lines are rejected. Build metadata does not change the line. Diagnostic views remain available for model errors, with failed validation; ordinary mutations stay blocked.

Use `assessWorkspaceRuntimeCompatibility(root, { requiredApiContractVersion: 1 })` before presenting hosted operations. It returns `compatible`, `installedVersion`, `repositoryVersion`, `supportedLine`, `repositoryLine`, `dataModelVersion`, `supportedModelVersions`, `apiContractVersion`, and a nullable `reason`. Failures include a repair message. `workspaceEngineVersion` remains the raw lockfile reader; `assertWorkspaceEngineVersion` uses the compatibility policy and attaches the result to `error.compatibility` when rejecting an operation. Unmanaged workspaces may omit package files; package-managed workspaces still require a readable lockfile with a resolved version, including linked dependency targets.

Choose a tested runtime in the repository's line that supports its model and the adapter's API contract. For a local installation mismatch, run `npm ci`. Repair missing or malformed package files through normal dependency installation. Preview explicit migrations for unsupported older workspace models. Do not rewrite customer manifests, lockfiles, or workspace versions to bypass the guard. Published runtimes predating this policy retain their original exact-version mutation guard, so hosted adapters must deploy a runtime containing this change.

Patch releases must preserve readable records and generated records across their compatibility line. An incompatible record format, model requirement, or API contract needs a new compatibility line and an explicit upgrade path, rather than relaxed validation.

Model v13 adds scoped source retrieval, proof preservation, baseline execution and operating ownership checks. Existing v12 programs explicitly preview `npx filegrc migrate --to-model 13 --preview --json` before applying the upgrade. Use `npx filegrc program-readiness --json` for the missing facts, existing records, tangible checks and read/scaffold/preview/save commands shared with the browser. Active programs repair current gaps using actual dates and preserve historical activation and Control oversight. Reuse unchanged approvals; new or changed governed content, schedules and retention decisions use their existing independent reviews. See the [model v13 upgrade guide](https://github.com/Alignbase/filegrc/blob/main/docs/upgrading-to-model-v13.md).

### Apply an approved retention rule

Independent review approves the retention decision: data category and purpose,
cutoff, period, disposition, holds and required duties. The Policy Owner can apply
that complete unchanged rule to another service without approving the schedule
again. Matching a duration alone does not establish a fit.

```sh
npx filegrc apply-retention-rule RULE_ID --scaffold > application.json
# Fill the service scope, existing Information Types, actual owner authority,
# purpose, disposal implementation and every fit confirmation.
npx filegrc apply-retention-rule RULE_ID application.json --preview > reviewed-application.json
npx filegrc apply-retention-rule RULE_ID reviewed-application.json --yes
```

Preview binds the current service facts. Save rejects a changed service, rule or
approval instead of silently updating the decision. The browser's **Apply approved
rule** action uses the same checks. Original rule and approval records stay intact;
new applications retain the actual owner, date and exact approved source. Review
applications during periodic independent schedule oversight.

Use normal independent schedule review for a new category or purpose, a changed
cutoff or period, conflicting duties, unsupported disposal, or a material exception.
An application cannot supply missing independent approval. Retire an obsolete
application and record a new owner decision when the service facts change.


From FileGRC 0.20, an owner can also select an exact Source Coverage population in
an approved rule application. Upgrade the repository dependency and lockfile to
0.20 before previewing or saving this decision. Model v13 remains supported without
a migration. Hosted services must install a runtime supporting 0.20 before the
repository adopts that line.

Select the retained proof and its existing approved Information Types explicitly.
Preview binds its source family, authoritative Component, declared population,
collection and retrieval method, validity dates and preservation facts. Changes to
those facts require a fresh applicability review; unrelated metadata and retrieval
rehearsal Evidence do not replace the approved decision. Original rules and
independent approval records remain unchanged.

A preservation rule covers the declared proof, such as control metadata, approvals,
results or scoped exports. It does not extend raw log retention or restore deleted
customer content. Keep those source retention decisions separate and use normal
independent review when a new category, purpose or period is needed.

## Interim changes and review validity

**Interim changes.** An approved Policy, Document or Training record keeps its independent approval (`approverIds`, `approvedOn`, `approvedContentRevisions`) exactly as given. When management changes the text between independent approvals, record the change instead of moving the record back to draft:

```bash
# edit the Markdown, then
npx filegrc interim-changes record <id> --approved-by PERSON_ID --change "what changed" --preview
npx filegrc interim-changes record <id> --approved-by PERSON_ID --change "what changed" --yes
```

This appends `{ version, approvedByIds, approvedOn, contentRevisions, summary }` to `interimChanges`. The approver may be the owner. The change is in force from `approvedOn`, which must be today. Validation passes when the text matches the independent approval or the latest interim change. A later independent approval covers every interim change dated before it.

Someone independent of the owner ratifies the open changes, usually in one sitting at an oversight review:

```bash
npx filegrc interim-changes --json                                  # what waits
npx filegrc interim-changes ratify --ratified-by PERSON_ID --preview
npx filegrc interim-changes ratify --ratified-by PERSON_ID --yes
```

`program-readiness --json` lists them under `interimChanges`. A change unratified after 120 days (set `interimChangeRatificationDays` on the Workspace to change it) is a warning, not an error. The Data Retention Schedule keeps its exact whole-schedule approval, and an acknowledgement stays bound to the text the person read.

**Review validity.** A schedule set review and an applicability review stay valid for 12 months from `reviewedOn` while the substance is unchanged:

| Review | Substance |
|---|---|
| Schedule set (Obligations) | Each schedule's status, activity, owner, recurrence, window, start and end, scope and template; its rules' recurrence, window, selector and effective time; the people its owners resolve to |
| Control applicability | Statement, owners, whether it applies |
| Requirement applicability | Framework, reference, description |
| Commitment applicability | Kind, statement, customer-facing, owners, whether it applies |
| Complementary Control applicability | Responsible party, statement, vendor, whether it applies |
| Source Coverage decision | Source family, coverage kind, Component, scope, excluded population, owners |

Status flips, added links (Systems, Requirements, Controls, Policies, retention rows), procedure text and evidence do not reopen a review. FileGRC first proves the stored hash against the Git snapshot it was made on, then compares the substance then and now. A stored review is never rewritten. Other collection reviews already record that setup was done and do not go stale on field changes; the Data Retention Schedule approval stays exact.

**Activation.** `activate-content` needs the operating preparation and a current schedule set review. It does not wait for the Control collection review.

## Complete Work Queue

`filegrc obligations --json` preserves the obligation-only `items` and `counts`
and adds `workQueue` for the complete selected Program queue. This combines
recurring occurrences and assigned tasks with source-record deadlines, such as
risk reviews, treatment targets and Exception expirations. The browser, app-state
API, `GET /api/obligations`, program-operation summaries and
`filegrc workflow --json` use this same calculation. Headless callers can also
use `planWorkQueue(resources, obligationPlan, options)` from `filegrc`.

The queue includes source deadlines through the obligation plan's `through`
date, including older overdue work. `scheduled` source work appears as Upcoming;
proposals remain proposals and canceled/superseded records stay out of the board.
`--complete` also includes completed sources. Program selection, source deadlines,
record lifecycle and existing owner/contact resolution remain authoritative.
The full workflow's `workItems` retains its existing complete deadline listing.
No deadline, completion, approval or assignee is inferred from displaying a card.

## Evidence collection and review

An authorized collector may also review and finalize an Evidence Artifact unless an applicable approved Policy, Control, Commitment or legal requirement specifically requires independence. Collected proof remains distinct from reviewed proof. The UI shows Reviewed for the existing `verified` status; `verifierIds`, `verifiedOn`, `verifiedAt` and the evidence-index CSV columns “Verifier IDs” and “Verified On” retain their technical names for compatibility and record the actual review, without asserting independence. Preserve existing verification history. Completed Vendor Reviews may use collected supporting proof; audit packet delivery still requires substantive artifact review. Independent policy approvals, risk-assessment reviews and CPA examination judgments remain separate.
