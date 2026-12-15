import { compareActionsByUrgency, observationPeriodStart } from "./action-status.js";
import { scaffoldPeriodImpactReview, previewPeriodImpactReview, recordPeriodImpactReview } from "./period-impact.js";
import { scaffoldObligationRuleWithdrawal, previewObligationRuleWithdrawal, withdrawObligationRule } from "./obligation-rule-withdrawal.js";
import { planWorkQueue, sourceDeadlineValidation } from "./work-queue.js";
import { scaffoldObligationRuleCorrection, previewObligationRuleCorrection, correctObligationRule } from "./obligation-rule-correction.js";
import { scaffoldRetentionApplication, saveRetentionApplication } from "./retention-applications.js";
import { firstOperatingTasks } from "./operating-preparation.js";
import { createStateCalculator } from "./state-calculator.js";
import { withCalculationCache } from "./calculation-cache.js";
import { createServer as createHttpServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { getResourceDefinition } from "../model/index.js";
import { hostedAutomationForConnection, OPERATING_HOSTED_AUTOMATION } from "./hosted-automation.js";
import { createHostedAuth, hostedAuthFromEnv, verifySession } from "./hosted-auth.js";
import { completeOwnAttestation, listOwedAttestations, prepareOwnAttestation, readResourceContent } from "./resource-mutation.js";
import { prepareAuditWorkspace } from "./audit-preparation.js";
import { saveAuditPopulation, scaffoldAuditPopulationCorrection } from "./audit-populations.js";
import { activateDocuments, activateGovernedContent } from "./document-activation.js";
import { createNextAuditCycle, planNextAuditCycle } from "./audit-transition.js";
import { applyApplicabilityReviewWithContext, planApplicabilityReview } from "./batch-review.js";
import { applyCollectionReview, planCollectionReview } from "./collection-review.js";
import { generateEvidencePacket, prepareEvidencePacket } from "./evidence-packet.js";
import { auditorLinkSecretFromEnv, createAuditorView } from "./auditor-view.js";
import { ACTION_FILTER_KEYS, actionAnswerRevision, actionDecisionsBranchFromEnv, actionFilters, actionRegisterBranchFromEnv, canDecideAction, createActionRegister, filterActions, isActionAwaitingReview, isActionBlocked, pullRequestVersions, summarizeActions } from "./action-register.js";
import { FAVICON_PNG, LOGO_MARK_PNG } from "./favicon.js";
import {
  addEvidenceAttachment,
  createResource,
  deleteResource,
  removeEvidenceAttachment,
  updateContent,
  updateResource
} from "./files.js";
import {
  BROWSER_VALIDATION,
  commitAndPushWorkspace,
  commitAuthorEnvironment,
  getBrowserRepositoryState,
  getFileHistory,
  getRepositorySnapshot,
  getRepositoryStateSignature,
  prefetchBrowserRemote,
  pullWorkspace,
  pushWorkspace,
  retryBrowserSync,
  runBrowserMutation,
  synchronizeBrowserStartup,
  withGitCommandCache,
  withGitCommandDeadline
} from "./git.js";
import { normalizeResourceMutation, serializeWorkspaceMutation } from "./mutation.js";
import { renderMarkdown } from "./markdown.js";
import {
  approveReportingRouteSet,
  assessReportingRouteSets,
  cancelReportingRouteSet,
  proposeReportingRouteSet,
  scaffoldReportingRouteSet
} from "./reporting-route-sets.js";
import {
  activateObligationRule,
  completeObligationAction,
  completeObligationEvent,
  completeObligationOccurrence,
  createObligationEvent,
  planObligations,
  saveObligationOccurrence,
  scaffoldObligationOccurrence,
  scaffoldObligationRuleActivation
} from "./obligations.js";
import {
  planExternalReviewerGovernance,
  setupExternalReviewerGovernance
} from "./external-reviewer.js";
import { isWithin, relativeToWorkspace, resolveWorkspacePath, resolveWorkspaceRoot } from "./paths.js";
import { activatePolicies } from "./policy-activation.js";
import { resolveProgram } from "./program.js";
import { applyReconciliation, dismissReconciliation, planReconciliation } from "./reconciliation.js";
import { resourceReviewRevisions } from "./retention.js";
import { createAppBootstrap, createAppState, createAppStateSection, createResourceDetail, createResourceHistory } from "./state.js";
import { setupWorkspace } from "./setup.js";
import { collectTimings, measureTiming, timingEnabled } from "./timing.js";
import { fingerprintWorkspace } from "./validate.js";
import { createWorkspaceSnapshotCache, workspaceChangeToken } from "./workspace-snapshot.js";
import {
  assessWorkflow,
  buildWorkflowDelta,
  previewWorkflowMutation,
  workflowForResource
} from "./workflow.js";
import { scaffoldNonmaterialAmendment, saveNonmaterialAmendment } from "./nonmaterial-amendments.js";
import { loadWorkspace } from "./workspace.js";
import { buildCommitFromEnv, createSiteStatus } from "./site-status.js";
import { AGENT_DONE_TODAY_LIMIT, hasAgentActivity, summarizeAgentActivity } from "./agent-activity.js";
import { createControlPassRules } from "./control-pass-rules.js";
import { renderSessionPage } from "./session-page.js";
import { THEMED_APP_SCRIPT, THEMED_APP_STYLES } from "./theme.js";
import { APP_SCRIPT, APP_STYLES, renderAcknowledgementsPage, renderActionsPage, renderAuditorLinksPage, renderHelpIndexPage, renderHelpMissingPage, renderHelpPage, renderIndex } from "./web.js";
import { assertWorkspaceEngineVersion } from "./runtime-version.js";

const STATE_SESSION_MAX_AGE_MS = 5 * 60_000;
const MAX_STATE_SESSIONS = 8;
const MAX_STATE_SESSION_PROMISES = 64;
const RESOURCE_DETAIL_GIT_DEADLINE_MS = 10_000;
// A whole cold calculation can legitimately exceed a single Git command's
// timeout. Keep Git's per-command protection, but bound the complete read too.
const STATE_CALCULATION_DEADLINE_MS = 120_000;
const STATE_RESPONSE_WAIT_MS = 1_000;
const STATE_PENDING = Symbol("pending state calculation");
const HOSTED_WORKSPACE_TOKEN_REUSE_MS = 1_000;
const AUDITOR_LINKS_PATH = "/auditor-links";
const ACTIONS_PATH = "/actions";
const SESSION_PATH = "/session";
const SUGGESTIONS_PATH = "/api/suggestions";
const ACTION_SUMMARY_PATH = "/api/actions/summary";
const SITE_STATUS_PATH = "/api/site-status";
const AGENT_ACTIVITY_PATH = "/api/agent-activity";
const CONTROL_PASS_RULES_PATH = "/api/control-pass-rules";
const SUGGESTION_GUIDE_FILE = "suggest-a-change.md";
// Shown in the "Suggest a change" dialog unless the workspace has faq/suggest-a-change.md.
const DEFAULT_SUGGESTION_GUIDE = [
  "1. Your suggestion becomes an action in the action register.",
  "2. The compliance agent checks it and proposes a change.",
  "3. The record's owner approves the change on the Actions page.",
  "4. The change is recorded with who approved it and when."
].join("\n");

export function createFilegrcServer(input = process.cwd(), options = {}) {
  assertWorkspaceEngineVersion(input, { allowModelDiagnostics: true });
  const stateSessions = new Map();
  const fileDigestCache = new Map();
  // The workspace fingerprint and Git state signature, kept while nothing they
  // read has changed. Every state mutation clears it.
  // A hosted site changes only through its sync loop and its own writes, so the
  // reads of one page load share one look at the files.
  const workspaceSnapshots = createWorkspaceSnapshotCache({
    reuseMs: options.hostedAuth ? options.workspaceTokenReuseMs ?? HOSTED_WORKSPACE_TOKEN_REUSE_MS : 0
  });
  // The workspace as last read, for pages that only look records up. A read
  // that changes records goes through loadWorkspace itself.
  const cachedWorkspace = () => workspaceSnapshots.get(input, "workspace", () => loadWorkspace(input));
  let bootstrapSnapshotPromise = null;
  let verifiedGitCache = null;
  let stateInvalidationGeneration = 0;
  let activeStateMutations = 0;
  let stateMutationWaiters = [];
  const calculator = createStateCalculator();
  const hostedAuth = options.hostedAuth ? createHostedAuth(input, options.hostedAuth, { readWorkspace: cachedWorkspace }) : null;
  const helpRoot = join(resolveWorkspaceRoot(input), "faq");
  const auditorView = createAuditorView(input, { secret: options.auditorSecret, now: options.now });
  const actionRegister = createActionRegister(input, { decisionsBranch: options.actionDecisionsBranch, registerBranch: options.actionRegisterBranch, refreshMs: options.actionRefreshMs, pullRequestRepository: options.actionPullRequestRepository, loadWorkspace: cachedWorkspace });
  const siteStatus = createSiteStatus(input, { actionRegister, buildCommit: options.buildCommit, hosted: Boolean(hostedAuth), startupSyncedAt: hostedAuth ? options.startupSyncedAt : null, now: options.now });
  const controlPassRules = createControlPassRules(input, { actionRegister, now: options.now, loadWorkspace: cachedWorkspace });
  // Locally, auditor links open on their own read-only listener, started with the
  // first link, so auditors never reach this editing server's routes. In hosted
  // mode the main server answers /auditor/ itself, behind the public URL.
  let auditorListener = null;
  const auditorBaseUrl = () => {
    if (hostedAuth) return Promise.resolve(new URL(options.hostedAuth.publicUrl).origin);
    if (!auditorListener) {
      auditorListener = (async () => {
        const listener = createAuditorServer(auditorView);
        const host = options.auditorHost ?? "127.0.0.1";
        await listen(listener, options.auditorPort ?? 0, host);
        return { listener, url: `http://${urlHost(host)}:${listener.address().port}` };
      })();
      auditorListener.catch(() => { auditorListener = null; });
    }
    return auditorListener.then(({ url }) => url);
  };
  const server = createHttpServer(async (request, response) => {
    const requestStarted = performance.now();
    if (timingEnabled()) {
      response.once("finish", () => {
        console.error(`[filegrc timing] ${JSON.stringify({
          operation: "http-request",
          method: request.method,
          path: request.url?.split("?")[0],
          status: response.statusCode,
          durationMs: performance.now() - requestStarted
        })}`);
      });
    }
    try {
      if (!expectedHost(request, options.allowedHosts)) {
        return json(response, 403, { error: "The request host is not allowed." });
      }
      const url = new URL(request.url, "http://localhost");
      // Signed auditor links need no session; nothing else under /auditor/ is served.
      if (hostedAuth && url.pathname.startsWith("/auditor/")) return await answerAuditor(auditorView, request, response, url);
      // Completing one's own acknowledgement is hosted mode's only write.
      const attestingPersonId = hostedAuth && url.pathname === "/acknowledgements"
        ? verifySession(sessionCookie(request), options.hostedAuth.sessionSecret)?.personId
        : null;
      // Issuing auditor links is the other hosted write, open only to FILEGRC_ADMIN_EMAILS.
      const admin = hostedAuth && (url.pathname === AUDITOR_LINKS_PATH
        || (request.method === "POST" && url.pathname === "/api/auditor-links"))
        ? await hostedAuth.admin(request)
        : null;
      // Deciding on one's own action (or any action, for an admin) is the third.
      // Suggesting a change to a record is the fourth, open to everyone signed in.
      // Picking a control's proposed minimum bar is the fifth, for its owner or an admin.
      const actionPersonId = hostedAuth && (url.pathname === ACTIONS_PATH || url.pathname === SESSION_PATH || url.pathname === SUGGESTIONS_PATH || url.pathname === ACTION_SUMMARY_PATH || url.pathname === CONTROL_PASS_RULES_PATH)
        ? verifySession(sessionCookie(request), options.hostedAuth.sessionSecret)?.personId
        : null;
      if (hostedAuth && !((attestingPersonId || actionPersonId) && request.method === "POST") && !admin
        && await hostedAuth.handle(request, response, url)) return;
      const requestOptions = {
        ...options,
        programId: url.searchParams.get("programId") || undefined,
        fastResponse: prefersFastMutation(request),
        beginStateMutation: () => {
          stateInvalidationGeneration += 1;
          activeStateMutations += 1;
          invalidateStateSessions(stateSessions);
          verifiedGitCache = null;
          workspaceSnapshots.clear();
        },
        endStateMutation: () => {
          stateInvalidationGeneration += 1;
          activeStateMutations -= 1;
          invalidateStateSessions(stateSessions);
          verifiedGitCache = null;
          workspaceSnapshots.clear();
          if (activeStateMutations === 0) {
            const waiters = stateMutationWaiters;
            stateMutationWaiters = [];
            for (const resolve of waiters) resolve();
          }
        }
      };
      if (["POST", "PUT", "DELETE"].includes(request.method) && !sameOrigin(request)) {
        return json(response, 403, { error: "Cross-origin writes are not allowed." });
      }
      if (hostedAuth && url.pathname === AUDITOR_LINKS_PATH) {
        if (!admin || request.method !== "GET") {
          return text(response, 403, renderAuditorLinksPage({ denied: true }), "text/html; charset=utf-8");
        }
        // Links are made on the Audits pages now; old bookmarks land there.
        response.writeHead(302, { location: "/#/resources/audit" });
        return response.end();
      }
      if (request.method === "GET" && url.pathname === `${SUGGESTIONS_PATH}/guide`) {
        const custom = (await helpPages(helpRoot)).find(({ slug }) => `${slug}.md` === SUGGESTION_GUIDE_FILE);
        return json(response, 200, { html: renderMarkdown(custom?.source.replace(/^#[ \t]+.+\n*/m, "") ?? DEFAULT_SUGGESTION_GUIDE) });
      }
      if (request.method === "POST" && url.pathname === SUGGESTIONS_PATH) {
        const viewer = actionPersonId ? await actionViewer(cachedWorkspace, hostedAuth, request, actionPersonId) : null;
        if (!viewer) return json(response, 403, { error: "Suggestions are sent from the hosted site. Change the record directly here." });
        const payload = await readJson(request);
        try {
          const result = await actionRegister.suggest({ recordType: payload?.recordType, recordId: payload?.recordId, text: payload?.text, viewer });
          console.log(`[filegrc audit] ${JSON.stringify({
            event: "change-suggested", personId: viewer.personId, email: viewer.email, recordType: result.suggestion.recordType,
            recordId: result.suggestion.recordId, suggestionId: result.suggestion.id, branch: result.branch, commit: result.commit
          })}`);
          return json(response, 201, { suggestion: result.suggestion });
        } catch (error) {
          const status = error.status ?? statusFor(error);
          return json(response, status, { error: publicErrorMessage(error, status) });
        }
      }
      // What makes each control pass, from audit/handover/control-status.json. A
      // workspace without the file answers { exists: false }.
      if (url.pathname === CONTROL_PASS_RULES_PATH && ["GET", "POST"].includes(request.method)) {
        const viewer = actionPersonId ? await actionViewer(cachedWorkspace, hostedAuth, request, actionPersonId) : null;
        if (request.method === "GET") return json(response, 200, await controlPassRules.read({ viewer }));
        if (!viewer) return json(response, 403, { error: "The minimum bar is picked on the hosted site." });
        const payload = await readJson(request);
        try {
          const result = await controlPassRules.pick({ controlId: payload?.controlId, barRevision: payload?.barRevision, viewer });
          console.log(`[filegrc audit] ${JSON.stringify({
            event: "minimum-bar-accepted", personId: viewer.personId, email: viewer.email, controlId: result.pick.controlId,
            pickId: result.pick.id, branch: result.branch, commit: result.commit
          })}`);
          return json(response, 201, { pick: result.pick });
        } catch (error) {
          const status = error.status ?? statusFor(error);
          return json(response, status, { error: publicErrorMessage(error, status) });
        }
      }
      if (request.method === "GET" && url.pathname === SITE_STATUS_PATH) return json(response, 200, await siteStatus.read());
      // What the agent behind the action register did and is doing. It reads the
      // register through the same view as the Actions page, so it shares its refresh.
      if (request.method === "GET" && url.pathname === AGENT_ACTIVITY_PATH) {
        const view = await actionRegister.view({ wait: false });
        const now = (options.now ?? Date.now)();
        return json(response, 200, { now, exists: view.exists, entries: view.activity ?? [], ...agentActivityView(view, now), doneTodayLimit: AGENT_DONE_TODAY_LIMIT });
      }
      if (request.method === "GET" && url.pathname === ACTION_SUMMARY_PATH) {
        const view = await actionRegister.view({ wait: false });
        const summary = view.exists ? summarizeActions(view.actions, { viewerPersonId: actionPersonId || null, limit: 8, today: new Date((options.now ?? Date.now)()).toISOString().slice(0, 10) }) : null;
        const people = new Map((view.people ?? []).map((person) => [person.id, person.title]));
        if (summary) for (const item of summary.items) item.ownerName = people.get(item.ownerId) || item.ownerId || null;
        if (summary) summary.viewerPersonId = actionPersonId || null;
        return json(response, 200, { exists: view.exists, summary });
      }
      // A browser opening /actions, /faq or (signed in) /acknowledgements directly lands on
      // the same page inside the app.
      if (request.method === "GET" && isPageNavigation(request) && !url.searchParams.has("fragment")
        && (url.pathname === ACTIONS_PATH || url.pathname === SESSION_PATH || (attestingPersonId && url.pathname === "/acknowledgements") || /^\/faq(?:\/[^/?#]*)?$/.test(url.pathname))) {
        const query = new URLSearchParams(url.searchParams);
        const target = url.pathname === ACTIONS_PATH ? "#/actions"
          : url.pathname === SESSION_PATH ? "#/session"
          : url.pathname === "/acknowledgements" ? "#/acknowledgements"
            : `#/help${url.pathname.slice(4)}`;
        response.writeHead(302, { location: `/${target}${query.size ? `?${query}` : ""}${url.hash}`, "cache-control": "no-store" });
        return response.end();
      }
      if (url.pathname === ACTIONS_PATH && ["GET", "POST"].includes(request.method)) {
        const viewer = actionPersonId ? await actionViewer(cachedWorkspace, hostedAuth, request, actionPersonId) : null;
        return await actions(actionRegister, request, response, url, viewer, observationPeriodStart((await cachedWorkspace()).resources), options.now ?? Date.now);
      }
      // A person's session: everything that waits on them, and one click to approve
      // what they select. Only that person, signed in, can approve from it.
      if (url.pathname === SESSION_PATH && ["GET", "POST"].includes(request.method)) {
        const viewer = actionPersonId ? await actionViewer(cachedWorkspace, hostedAuth, request, actionPersonId) : null;
        return await sessionPage(actionRegister, request, response, url, viewer, options.now ?? Date.now);
      }
      if (attestingPersonId && ["GET", "POST"].includes(request.method)) {
        return await acknowledgements(input, request, response, url, attestingPersonId, requestOptions, actionRegister, cachedWorkspace);
      }
      if (request.method === "GET" && url.pathname === "/api/state") {
        if (timingEnabled()) {
          const { result, timings } = await collectTimings(() => measureTiming("state", () => createAppState(input, {
            readOnly: Boolean(hostedAuth),
            allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites,
            programId: requestOptions.programId,
            includeDetails: false
          })));
          console.error(`[filegrc timing] ${JSON.stringify({ operation: "state", ...timings })}`);
          return json(response, 200, result);
        }
        return json(response, 200, await createAppState(input, {
          readOnly: Boolean(hostedAuth),
          allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites,
          programId: requestOptions.programId,
          includeDetails: false
        }));
      }
      if (request.method === "GET" && url.pathname === "/api/state/bootstrap") {
        if (!sameOriginBrowserRead(request)) {
          return json(response, 403, { error: "Cross-origin state requests are not allowed." });
        }
        const deadlineAt = performance.now() + RESOURCE_DETAIL_GIT_DEADLINE_MS;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (activeStateMutations > 0) {
            await awaitWithinDeadline(new Promise((resolve) => stateMutationWaiters.push(resolve)), deadlineAt);
          }
          const generation = stateInvalidationGeneration;
          if (!bootstrapSnapshotPromise) {
            bootstrapSnapshotPromise = withReadGitDeadline(deadlineAt, () => stableStateSnapshot(input, {
              fileDigestCache,
              deadlineAt,
              snapshots: workspaceSnapshots
            })).finally(() => {
              bootstrapSnapshotPromise = null;
            });
          }
          const [snapshot, repositorySignature] = await awaitWithinDeadline(bootstrapSnapshotPromise, deadlineAt);
          // Bootstrap checks files and Git independently of the calculation cache.
          // A new revision gets a new cache; time-sensitive sections are recalculated.
          if (!verifiedGitCache || verifiedGitCache.revoked
            || verifiedGitCache.fingerprint !== snapshot.fingerprint
            || verifiedGitCache.repositorySignature !== repositorySignature) {
            verifiedGitCache = {
              fingerprint: snapshot.fingerprint,
              repositorySignature,
              loaded: snapshot.loaded,
              id: randomUUID(),
              calculator,
              commands: new Map(),
              calculations: new WeakMap(),
              sections: new Map()
            };
          }
          const loaded = verifiedGitCache.loaded;
          const token = randomUUID();
          const session = {
            loaded,
            fingerprint: snapshot.fingerprint,
            repositorySignature,
            fileDigestCache,
            workspaceSnapshots,
            generatedAt: new Date().toISOString(),
            expiresAt: Date.now() + STATE_SESSION_MAX_AGE_MS,
            revoked: false,
            promises: new Map(),
            reads: new Map(),
            verificationPromise: null,
            calculationCache: verifiedGitCache,
            gitCommandCache: verifiedGitCache.commands
          };
          const state = await createAppBootstrap(loaded, {
            generatedAt: session.generatedAt,
            programId: url.searchParams.get("programId") || undefined
          });
          if (activeStateMutations > 0 || generation !== stateInvalidationGeneration) continue;
          pruneStateSessions(stateSessions);
          stateSessions.set(token, session);
          while (stateSessions.size > MAX_STATE_SESSIONS) {
            const oldestToken = stateSessions.keys().next().value;
            const oldestSession = stateSessions.get(oldestToken);
            if (oldestSession) oldestSession.revoked = true;
            stateSessions.delete(oldestToken);
          }
          state.stateToken = token;
          return json(response, 200, state);
        }
        throw stateSessionExpiredError();
      }
      if (request.method === "GET" && url.pathname.startsWith("/api/state/")) {
        const section = url.pathname.slice("/api/state/".length);
        if (!["repository", "program", "obligations", "audits", "workflow"].includes(section)) {
          return json(response, 404, { error: "Unknown app-state section." });
        }
        const token = url.searchParams.get("token");
        pruneStateSessions(stateSessions);
        const session = stateSessions.get(token);
        if (!session) return json(response, 409, { error: "The workspace state expired. Reload it and try again." });
        const sectionDeadlineMs = Number.isFinite(options.stateSectionDeadlineMs)
          ? Math.max(0, options.stateSectionDeadlineMs)
          : STATE_CALCULATION_DEADLINE_MS;
        const deadlineAt = performance.now() + sectionDeadlineMs;
        const calculate = () => withReadGitDeadline(deadlineAt, () => (
          loadStateSessionSection(session, section, options, url.searchParams.get("programId") || undefined, null, deadlineAt)
        ));
        const measuredCalculate = timingEnabled() ? async () => {
          const measured = await collectTimings(calculate);
          console.error(`[filegrc timing] ${JSON.stringify({ operation: "state-section", section, ...measured.timings })}`);
          return measured.result;
        } : calculate;
        const state = await respondToStateRead(session, `section:${section}:${requestOptions.programId || ""}`, request, options, measuredCalculate);
        if (state === STATE_PENDING) return pendingStateResponse(response, token);
        assertCurrentStateSession(session);
        return json(response, 200, { stateToken: token, section, state });
      }
      if (request.method === "GET" && url.pathname === "/api/history") {
        const path = url.searchParams.get("path");
        if (!path || path.includes("..") || !path.startsWith("data/")) return json(response, 400, { error: "A safe data path is required." });
        return json(response, 200, getFileHistory(input, path));
      }
      if (request.method === "GET" && url.pathname === "/api/obligations") {
        const loaded = await loadWorkspace(input);
        const obligations = planObligations(loaded.resources, { root: loaded.root, loaded,
          programId: url.searchParams.get("programId") || undefined,
          asOf: url.searchParams.get("asOf") || undefined,
          from: url.searchParams.get("from") || undefined,
          through: url.searchParams.get("through") || undefined,
          now: url.searchParams.get("now") || undefined,
          includeComplete: url.searchParams.get("includeComplete") === "true",
          model: loaded.model
        });
        const workQueue = planWorkQueue(loaded.resources, obligations, { validationOk: await sourceDeadlineValidation(loaded), program: resolveProgram(loaded, url.searchParams.get("programId") || undefined), model: loaded.model, includeComplete: url.searchParams.get("includeComplete") === "true" });
        return json(response, 200, { ...obligations, workQueue, recommendations: [hostedAutomationForConnection(OPERATING_HOSTED_AUTOMATION, loaded.hostedAutomationConnection)] });
      }
      if (request.method === "GET" && url.pathname === "/api/workflow") {
        const start = url.searchParams.get("start");
        const end = url.searchParams.get("end");
        return json(response, 200, await assessWorkflow(input, {
          auditId: url.searchParams.get("auditId") || undefined,
          programId: url.searchParams.get("programId") || undefined,
          asOf: url.searchParams.get("asOf") || undefined,
          through: url.searchParams.get("through") || undefined,
          coverage: start || end ? { kind: "range", startsOn: start, endsOn: end } : undefined,
          includeComplete: url.searchParams.get("includeComplete") === "true"
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/git/prefetch") {
        return json(response, 200, await prefetchBrowserRemote(input, {
          allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/workflow/preview") {
        return json(response, 200, await previewWorkflowMutation(input, await readJson(request)));
      }
      if (request.method === "GET" && url.pathname === "/api/reconciliation") {
        return json(response, 200, await planReconciliation(input));
      }
      if (request.method === "POST" && url.pathname === "/api/reconciliation") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Reconcile policy event: ${result.event?.title || payload.candidateId}`
        }, () => applyReconciliation(input, {
          ...payload,
          programId: payload.programId || requestOptions.programId,
          confirmed: payload.confirmed === true
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/reconciliation/dismissal") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Dismiss Git transition candidate: ${result.candidate?.eventType || payload.candidateId}`
        }, () => dismissReconciliation(input, {
          ...payload,
          confirmed: payload.confirmed === true
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/external-reviewer-governance/preview") {
        return json(response, 200, await planExternalReviewerGovernance(input, await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/api/external-reviewer-governance") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Assign external independent reviewer: ${result.reviewerId}`
        }, () => setupExternalReviewerGovernance(input, {
          ...payload,
          confirmed: payload.confirmed === true
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/audit-cycle/preview") {
        return json(response, 200, await planNextAuditCycle(input, await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/api/audit-cycle") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Create next audit cycle: ${result.audit?.title || payload.priorAuditId}`
        }, () => createNextAuditCycle(input, {
          ...payload,
          confirmed: payload.confirmed === true
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/applicability-review/preview") {
        const payload = await readJson(request);
        return json(response, 200, await planApplicabilityReview(input, {
          ...payload,
          programId: url.searchParams.get("programId") || payload.programId
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/applicability-review") {
        const payload = await readJson(request);
        const { prefetchToken, ...reviewPayload } = payload;
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Record ${result.reviewedIds?.length || 0} applicability decisions`,
          fastResponse: prefersFastMutation(request),
          prefetchToken
        }, (_root, mutationContext) => applyApplicabilityReviewWithContext(input, {
          ...reviewPayload,
          programId: url.searchParams.get("programId") || reviewPayload.programId,
          confirmed: payload.confirmed === true
        }, {
          repositorySnapshot: mutationContext?.repositorySnapshot
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/collection-review/preview") {
        const payload = await readJson(request);
        return json(response, 200, await planCollectionReview(input, {
          ...payload,
          programId: url.searchParams.get("programId") || payload.programId
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/collection-review") {
        const payload = await readJson(request);
        const { prefetchToken, ...reviewPayload } = payload;
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Confirm ${result.assessment?.configuration?.title || payload.resourceType}`,
          fastResponse: prefersFastMutation(request),
          prefetchToken
        }, (_root, mutationContext) => applyCollectionReview(input, {
          ...reviewPayload,
          programId: url.searchParams.get("programId") || reviewPayload.programId,
          scopeRevision: mutationContext?.repositorySnapshot?.currentCommit,
          confirmed: payload.confirmed === true
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-events") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: (result) => `Create policy event: ${result.event?.title || payload.title || payload.eventType}`
        }, () => createObligationEvent(input, { ...payload, programId: payload.programId || requestOptions.programId })));
      }
      if (request.method === "POST" && url.pathname === "/api/retention-applications/scaffold") {
        const payload = await readJson(request);
        return json(response, 200, await scaffoldRetentionApplication(input, payload.ruleId));
      }
      if (request.method === "POST" && url.pathname === "/api/retention-applications/preview") {
        return json(response, 200, await saveRetentionApplication(input, await readJson(request), { preview: true }));
      }
      if (request.method === "POST" && url.pathname === "/api/retention-applications") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Apply approved retention rule: ${payload.record?.title}`
        }, () => saveRetentionApplication(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/nonmaterial-amendments/scaffold") {
        const payload = await readJson(request);
        return json(response, 200, await scaffoldNonmaterialAmendment(input, payload.targetResourceId, payload));
      }
      if (request.method === "POST" && url.pathname === "/api/nonmaterial-amendments/preview") {
        return json(response, 200, await saveNonmaterialAmendment(input, await readJson(request), { preview: true }));
      }
      if (request.method === "POST" && url.pathname === "/api/nonmaterial-amendments") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Record nonmaterial amendment: ${payload.record?.targetResourceId}`
        }, () => saveNonmaterialAmendment(input, payload)));
      }
      if (request.method === "GET" && url.pathname === "/api/reporting-route-sets") {
        return json(response, 200, await assessReportingRouteSets(input, {
          programId: url.searchParams.get("programId") || requestOptions.programId,
          at: url.searchParams.get("at") || undefined
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/reporting-route-sets/scaffold") {
        return json(response, 200, scaffoldReportingRouteSet(await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/api/reporting-route-sets/propose") {
        const payload = await readJson(request);
        if (!safeSegment(payload.routeSetId)) return json(response, 400, { error: "A safe Reporting Route Set ID is required." });
        return json(response, 200, await browserMutation(input, requestOptions, {
          message: () => `Propose reporting route set: ${payload.routeSetId}`
        }, () => proposeReportingRouteSet(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/reporting-route-sets/approve") {
        const payload = await readJson(request);
        if (!safeSegment(payload.routeSetId)) return json(response, 400, { error: "A safe Reporting Route Set ID is required." });
        return json(response, 200, await browserMutation(input, requestOptions, {
          message: () => `Approve reporting route set: ${payload.routeSetId}`
        }, () => approveReportingRouteSet(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/reporting-route-sets/cancel") {
        const payload = await readJson(request);
        if (!safeSegment(payload.routeSetId)) return json(response, 400, { error: "A safe Reporting Route Set ID is required." });
        return json(response, 200, await browserMutation(input, requestOptions, {
          message: () => `Cancel reporting route set: ${payload.routeSetId}`
        }, () => cancelReportingRouteSet(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-completions") {
        const payload = await readJson(request);
        if (!safeSegment(payload.obligationId)) return json(response, 400, { error: "A safe obligation ID is required." });
        const result = await browserMutation(input, requestOptions, {
          message: () => `Complete ${resourceTypeLabel(payload.record?.type)}: ${payload.record?.title || payload.obligationId}`
        }, () => completeObligationOccurrence(input, {
          obligationId: payload.obligationId,
          programId: requestOptions.programId || payload.programId,
          windowStart: payload.completionContext?.windowStart,
          completionContext: payload.completionContext,
          populationAsOf: payload.populationAsOf,
          record: payload.record,
          content: payload.content,
          expectedRevision: requireRevision(payload.revision, `obligation/${payload.obligationId}`)
        }));
        return json(response, 201, result);
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-occurrences/scaffold") {
        const payload = await readJson(request);
        if (!safeSegment(payload.obligationId)) return json(response, 400, { error: "A safe Obligation ID is required." });
        return json(response, 200, await scaffoldObligationOccurrence(input, { ...payload, programId: payload.programId || requestOptions.programId }));
      }
      if (request.method === "POST" && url.pathname === "/api/audit-population-corrections/scaffold") {
        const payload = await readJson(request);
        if (!safeSegment(payload.populationId)) return json(response, 400, { error: "A safe Audit Population ID is required." });
        return json(response, 200, await scaffoldAuditPopulationCorrection(input, payload));
      }
      if (request.method === "POST" && url.pathname === "/api/audit-population-corrections") {
        const payload = await readJson(request);
        if (!safeSegment(payload.record?.id)) return json(response, 400, { error: "A safe Audit Population correction ID is required." });
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Correct audit population: ${payload.record.title || payload.record.id}`
        }, () => saveAuditPopulation(input, {
          record: payload.record,
          content: payload.content,
          expectedRevision: requireRevision(payload.revision, `audit-population/${payload.record.supersedesId}`)
        })));
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-occurrences") {
        const payload = await readJson(request);
        if (!safeSegment(payload.record?.id)) return json(response, 400, { error: "A safe occurrence ID is required." });
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Save obligation occurrence: ${payload.record.title || payload.record.id}`
        }, () => saveObligationOccurrence(input, {
          record: payload.record,
          programId: payload.programId || requestOptions.programId,
          content: payload.content,
          expectedRevision: payload.record?.supersedesId
            ? requireRevision(payload.revision, `obligation-occurrence/${payload.record.supersedesId}`)
            : payload.revision
        })));
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/period-impact-reviews")) {
        const action = url.pathname.slice("/api/period-impact-reviews".length);
        if (["/scaffold", "/preview", ""].includes(action)) {
          const payload = await readJson(request);
          if (!safeSegment(payload.resourceId)) return json(response, 400, { error: "A safe resource ID is required." });
          if (action === "/scaffold") return json(response, 200, await scaffoldPeriodImpactReview(input, payload));
          if (action === "/preview") return json(response, 200, await previewPeriodImpactReview(input, payload));
          return json(response, 201, await browserMutation(input, requestOptions, {
            message: () => `Review period impact: ${payload.resourceId}`
          }, () => recordPeriodImpactReview(input, payload)));
        }
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/obligation-rule-withdrawals")) {
        const action = url.pathname.slice("/api/obligation-rule-withdrawals".length);
        if (["/scaffold", "/preview", ""].includes(action)) {
          const payload = await readJson(request);
          if (!safeSegment(payload.ruleId)) return json(response, 400, { error: "A safe Obligation Rule ID is required." });
          if (action === "/scaffold") return json(response, 200, await scaffoldObligationRuleWithdrawal(input, payload));
          if (action === "/preview") return json(response, 200, await previewObligationRuleWithdrawal(input, payload));
          return json(response, 201, await browserMutation(input, requestOptions, {
            message: () => `Withdraw obligation rule: ${payload.ruleId}`
          }, () => withdrawObligationRule(input, payload)));
        }
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/obligation-rule-corrections")) {
        const action = url.pathname.slice("/api/obligation-rule-corrections".length);
        if (["/scaffold", "/preview", ""].includes(action)) {
          const payload = await readJson(request);
          if (!safeSegment(payload.ruleId)) return json(response, 400, { error: "A safe Obligation Rule ID is required." });
          if (action === "/scaffold") return json(response, 200, await scaffoldObligationRuleCorrection(input, payload));
          if (action === "/preview") return json(response, 200, await previewObligationRuleCorrection(input, payload));
          return json(response, 201, await browserMutation(input, requestOptions, {
            message: () => `Correct obligation rule: ${payload.ruleId}`
          }, () => correctObligationRule(input, payload)));
        }
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-rule-activations/scaffold") {
        const payload = await readJson(request);
        if (!safeSegment(payload.ruleId)) return json(response, 400, { error: "A safe Obligation Rule ID is required." });
        return json(response, 200, await scaffoldObligationRuleActivation(input, payload));
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-rule-activations") {
        const payload = await readJson(request);
        if (!safeSegment(payload.ruleId)) return json(response, 400, { error: "A safe Obligation Rule ID is required." });
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Activate obligation rule: ${payload.ruleId}`
        }, () => activateObligationRule(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/action-completions") {
        const payload = await readJson(request);
        if (!safeSegment(payload.actionItemId)) {
          return json(response, 400, { error: "A safe Action Item ID is required." });
        }
        const result = await browserMutation(input, requestOptions, {
          message: () => `Complete action item: ${payload.actionItemId}`
        }, () => completeObligationAction(input, {
          actionItemId: payload.actionItemId,
          completedOn: payload.completedOn,
          record: payload.record,
          content: payload.content,
          expectedRevision: requireRevision(payload.revision, `action-item/${payload.actionItemId}`)
        }));
        return json(response, 201, result);
      }
      if (request.method === "POST" && url.pathname === "/api/obligation-event-completions") {
        const payload = await readJson(request);
        if (!safeSegment(payload.eventId)) {
          return json(response, 400, { error: "A safe Policy Event ID is required." });
        }
        const result = await browserMutation(input, requestOptions, {
          message: () => `Complete policy event: ${payload.eventId}`
        }, () => completeObligationEvent(input, {
          eventId: payload.eventId,
          programId: payload.programId || requestOptions.programId,
          completedOn: payload.completedOn,
          expectedRevision: requireRevision(payload.revision, `obligation-event/${payload.eventId}`)
        }));
        return json(response, 200, result);
      }
      const attachmentMatch = /^\/api\/evidence-attachments\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (attachmentMatch && request.method === "POST") {
        const evidenceId = decodeURIComponent(attachmentMatch[1]);
        const attachment = decodeURIComponent(attachmentMatch[2]);
        if (!safeSegment(evidenceId) || !safeAttachmentName(attachment)) {
          return json(response, 400, { error: "Safe Evidence and attachment identifiers are required." });
        }
        const revision = requireRevision(url.searchParams.get("revision"), `evidence/${evidenceId}`);
        const temporaryDirectory = await mkdtemp(join(tmpdir(), "filegrc-evidence-upload-"));
        try {
          const temporaryPath = join(temporaryDirectory, attachment);
          await writeFile(temporaryPath, await readBytes(request));
          const result = await browserMutation(input, requestOptions, {
            message: () => `Attach evidence file: ${attachment}`
          }, () => addEvidenceAttachment(input, evidenceId, temporaryPath, {
            name: attachment,
            expectedRevision: revision
          }));
          return json(response, 201, result);
        } finally {
          await rm(temporaryDirectory, { recursive: true, force: true });
        }
      }
      if (attachmentMatch && request.method === "DELETE") {
        const evidenceId = decodeURIComponent(attachmentMatch[1]);
        const attachment = decodeURIComponent(attachmentMatch[2]);
        if (!safeSegment(evidenceId) || !safeAttachmentName(attachment)) {
          return json(response, 400, { error: "Safe Evidence and attachment identifiers are required." });
        }
        const revision = requireRevision(url.searchParams.get("revision"), `evidence/${evidenceId}`);
        const result = await browserMutation(input, requestOptions, {
          message: () => `Remove evidence file: ${attachment}`
        }, () => removeEvidenceAttachment(input, evidenceId, attachment, {
          expectedRevision: revision
        }));
        return json(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/auditor-links") {
        const issue = async (payload) => {
          const link = await auditorView.createLink(payload);
          if (admin) {
            console.log(`[filegrc audit] ${JSON.stringify({
              event: "auditor-link-issued", personId: admin.personId, email: admin.email,
              tag: link.tag, auditId: link.auditId, commit: link.commit, expiresAt: link.expiresAt
            })}`);
          }
          return { ...link, url: `${await auditorBaseUrl()}${link.url}` };
        };
        if (!admin || String(request.headers["content-type"] || "").startsWith("application/json")) {
          return json(response, 201, await issue(await readJson(request)));
        }
        // The admin page posts a plain form and gets the page back with the link.
        const form = new URLSearchParams(await readForm(request));
        const values = { tag: form.get("tag") || "", auditId: form.get("auditId") || "", hours: form.get("hours") || "" };
        try {
          const link = await issue({ tag: values.tag, auditId: values.auditId, hours: values.hours ? Number(values.hours) : undefined });
          return text(response, 201, renderAuditorLinksPage({ admin, link, values }), "text/html; charset=utf-8");
        } catch (error) {
          const status = statusFor(error);
          return text(response, status, renderAuditorLinksPage({ admin, values, error: publicErrorMessage(error, status) }), "text/html; charset=utf-8");
        }
      }
      if (request.method === "GET" && url.pathname === "/api/evidence-packet") {
        return json(response, 200, await prepareEvidencePacket(input, {
          start: url.searchParams.get("start"),
          end: url.searchParams.get("end"),
          auditId: url.searchParams.get("auditId") || undefined,
          programId: url.searchParams.get("programId") || undefined
        }));
      }
      if (request.method === "POST" && url.pathname === "/api/evidence-packet") {
        const payload = await readJson(request);
        const { packet, output: writtenOutput, files } = await generateEvidencePacket(input, payload);
        const output = relativeToWorkspace(input, writtenOutput);
        const outputSegments = output.split("/");
        const packetUrl = outputSegments.length === 3
          && outputSegments[0] === ".filegrc"
          && outputSegments[1] === "evidence-packets"
          ? `/packet/${outputSegments.map(encodeURIComponent).join("/")}/index.html`
          : null;
        return json(response, 201, {
          packet,
          output,
          packetUrl,
          files
        });
      }
      if (request.method === "POST" && url.pathname === "/api/audit-preparation") {
        const payload = await readJson(request);
        return json(response, 201, await browserMutation(input, requestOptions, {
          message: () => `Prepare audit: ${payload.auditId || "engagement"}`
        }, () => prepareAuditWorkspace(input, payload)));
      }
      if (request.method === "POST" && url.pathname === "/api/setup") {
        const payload = await readJson(request);
        const completeSetup = async () => {
          return browserMutation(input, requestOptions, {
            message: (setupResult) => `${payload.draft === true ? "Save onboarding draft" : "Complete onboarding"} for ${setupResult.workspace.organizationName}`,
            fastResponse: prefersFastMutation(request)
          }, () => setupWorkspace(input, payload));
        };
        return json(response, 200, await completeSetup());
      }
      if (request.method === "POST" && url.pathname === "/api/operating-preview") {
        const payload = await readJson(request);
        const loaded = await loadWorkspace(input);
        return json(response, 200, firstOperatingTasks(loaded, resolveProgram(loaded, payload.programId), payload));
      }
      if (request.method === "POST" && url.pathname === "/api/policy-activations") {
        const payload = await readJson(request);
        const result = await browserMutation(input, requestOptions, {
          message: (activation) => `Activate ${activation.policyIds.length} ${activation.policyIds.length === 1 ? "Policy" : "Policies"}`,
          prefetchToken: payload.prefetchToken
        }, () => activatePolicies(input, { ...payload, confirmed: true }));
        return json(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/document-activations") {
        const payload = await readJson(request);
        const result = await browserMutation(input, requestOptions, {
          message: (activation) => `Activate ${activation.documentIds.length} governed ${activation.documentIds.length === 1 ? "Document" : "Documents"}`,
          prefetchToken: payload.prefetchToken
        }, () => activateDocuments(input, { ...payload, confirmed: true }));
        return json(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/governed-content-activations") {
        const payload = await readJson(request);
        const result = await browserMutation(input, requestOptions, {
          message: (activation) => `Activate ${activation.resourceIds.length} governed-content ${activation.resourceIds.length === 1 ? "record" : "records"}`,
          prefetchToken: payload.prefetchToken
        }, () => activateGovernedContent(input, { ...payload, confirmed: true }));
        return json(response, 200, result);
      }
      if (request.method === "POST" && url.pathname === "/api/resources") {
        const requestPayload = await readJson(request);
        const payload = normalizeResourceMutation(requestPayload);
        const { record } = payload;
        const result = await browserMutation(input, requestOptions, {
          message: () => `Create ${resourceTypeLabel(record.type)}: ${record.title || record.id}`,
          fastResponse: prefersFastMutation(request),
          prefetchToken: requestPayload.prefetchToken
        }, () => createResource(input, record, { content: payload.content }));
        return json(response, 201, result);
      }
      if (request.method === "POST" && url.pathname === "/api/commit") {
        await requireManualBrowserGit(input, options);
        const payload = await readJson(request);
        return json(response, 201, await manualGitResultWithState(input, requestOptions, () => commitAndPushWorkspace(input, payload.message)));
      }
      if (request.method === "POST" && url.pathname === "/api/git/pull") {
        await requireManualBrowserGit(input, options);
        return json(response, 200, await manualGitResultWithState(input, requestOptions, () => pullWorkspace(input)));
      }
      if (request.method === "POST" && url.pathname === "/api/git/push") {
        await requireManualBrowserGit(input, options);
        return json(response, 200, await manualGitResultWithState(input, requestOptions, () => pushWorkspace(input)));
      }
      if (request.method === "POST" && url.pathname === "/api/git/retry-sync") {
        const result = await manualGitResultWithState(input, requestOptions, () => (
          retryBrowserSync(input, {
            allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites
          })
        ));
        return json(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/api/git/sync-status") {
        const git = { ...await getRepositorySnapshot(input) };
        const repository = await getBrowserRepositoryState(input, {
          allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites,
          repositorySnapshot: git
        });
        delete git.root;
        return json(response, 200, {
          repository,
          git,
          readOnly: Boolean(options.hostedAuth) || (repository.mode === "trunk" && !repository.writesAllowed)
        });
      }
      if (request.method === "GET" && url.pathname === "/api/review-revisions") {
        const ids = [...new Set(url.searchParams.getAll("id"))];
        if (!ids.length || ids.some((id) => !safeSegment(id))) {
          return json(response, 400, { error: "Pass one or more safe resource IDs." });
        }
        const loaded = await loadWorkspace(input);
        const sourceSectionHeadings = Object.create(null);
        for (const value of url.searchParams.getAll("section")) {
          const separator = value.indexOf(":");
          const id = value.slice(0, separator);
          const heading = value.slice(separator + 1).trim();
          if (separator < 1 || !ids.includes(id) || !heading || heading.length > 200) {
            return json(response, 400, { error: "Each reviewed section must name a selected source and a Markdown heading." });
          }
          sourceSectionHeadings[id] = heading;
        }
        const revisions = await resourceReviewRevisions(loaded, ids, "legacy", { sourceSectionHeadings });
        const missing = ids.filter((id) => !revisions.has(id));
        if (missing.length) return json(response, 404, {
          error: missing.some((id) => sourceSectionHeadings[id])
            ? `A selected source heading is missing or ambiguous: ${missing.filter((id) => sourceSectionHeadings[id]).join(", ")}.`
            : `Resources not found: ${missing.join(", ")}.`
        });
        return json(response, 200, { revisions: Object.fromEntries(revisions) });
      }
      if (request.method === "PUT" && url.pathname === "/api/content") {
        const payload = await readJson(request);
        const result = await browserMutation(input, requestOptions, {
          message: () => `Update content: ${payload.path}`,
          fastResponse: prefersFastMutation(request),
          prefetchToken: payload.prefetchToken
        }, () => updateContent(input, payload.path, payload.source, {
          expectedRevision: requireRevision(payload.revision, `content/${payload.path}`)
        }));
        return json(response, 200, {
          ...result,
          ...(result.stateRefresh ? { html: renderMarkdown(result.source) } : {})
        });
      }
      const match = /^\/api\/resource\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (match) {
        const type = decodeURIComponent(match[1]);
        const id = decodeURIComponent(match[2]);
        if (!safeSegment(type) || !safeSegment(id)) return json(response, 400, { error: "Unsafe resource identifier." });
        if (request.method === "GET") {
          const token = url.searchParams.get("token");
          pruneStateSessions(stateSessions);
          const session = token ? stateSessions.get(token) : null;
          if (token && !session) return json(response, 409, { error: "The workspace state expired. Reload it and try again." });
          const includeWorkflow = url.searchParams.get("workflow") === "true";
          const historyOnly = url.searchParams.get("history") === "only";
          if (historyOnly) {
            const history = session
              ? await respondToStateRead(session, `history:${type}:${id}`, request, options,
                () => loadStateSessionResourceHistory(session, token, type, id, options))
              : await createResourceHistory(input, type, id);
            if (history === STATE_PENDING) return pendingStateResponse(response, token);
            if (!history) return json(response, 404, { error: "Resource not found." });
            return json(response, 200, history);
          }
          const entry = session
            ? await respondToStateRead(session, `detail:${type}:${id}:${requestOptions.programId || ""}:${includeWorkflow}:${url.searchParams.get("history") !== "false"}`, request, options,
              () => loadStateSessionResource(session, token, type, id, options, requestOptions.programId, includeWorkflow, url.searchParams.get("history") !== "false"))
            : await createResourceDetail(input, type, id, { includeHistory: url.searchParams.get("history") !== "false" });
          if (entry === STATE_PENDING) return pendingStateResponse(response, token);
          if (!entry) return json(response, 404, { error: "Resource not found." });
          if (includeWorkflow && !session) {
            const loaded = await loadWorkspace(input);
            const workflow = await assessWorkflow(loaded, { programId: requestOptions.programId });
            entry.workflow = workflowForResource(workflow, type, id, loaded);
          }
          return json(response, 200, entry);
        }
        if (request.method === "PUT") {
          const requestPayload = await readJson(request);
          const payload = normalizeResourceMutation(requestPayload, { requireRevision: true });
          const { record } = payload;
          const result = await browserMutation(input, requestOptions, {
            message: () => `Update ${resourceTypeLabel(type)}: ${record.title || id}`,
            fastResponse: prefersFastMutation(request),
            prefetchToken: requestPayload.prefetchToken
          }, () => updateResource(input, type, id, record, {
            content: payload.content,
            expectedRevision: payload.revision,
            expectedContentRevisions: payload.contentRevisions,
            requireExpectedContentRevisions: true
          }));
          return json(response, 200, result);
        }
        if (request.method === "DELETE") {
          const revision = requireRevision(url.searchParams.get("revision"), `${type}/${id}`);
          const result = await browserMutation(input, requestOptions, {
            message: () => `Delete ${resourceTypeLabel(type)}: ${id}`,
            prefetchToken: url.searchParams.get("prefetchToken") || undefined
          }, () => deleteResource(input, type, id, { expectedRevision: revision }));
          return json(response, 200, {
            deleted: true,
            type,
            id,
            deletedContent: result.deletedContent,
            synchronization: result.synchronization,
            workflowDelta: result.workflowDelta,
            state: result.state,
            stateRefresh: result.stateRefresh
          });
        }
      }
      if (request.method === "GET" && url.pathname === "/favicon.png") return text(response, 200, FAVICON_PNG, "image/png");
      if (request.method === "GET" && url.pathname === "/logo-mark-white.png") return text(response, 200, LOGO_MARK_PNG, "image/png");
      if (request.method === "GET" && url.pathname === "/filegrc-app.js") return text(response, 200, THEMED_APP_SCRIPT, "text/javascript; charset=utf-8");
      if (request.method === "GET" && url.pathname === "/filegrc.css") return text(response, 200, THEMED_APP_STYLES, "text/css; charset=utf-8");
      if (request.method === "GET" && url.pathname.startsWith("/packet/")) {
        const segments = url.pathname.slice("/packet/".length).split("/").map(decodeURIComponent);
        if (
          segments.some((segment) => (
            !segment
            || segment === "."
            || segment === ".."
            || segment.includes("/")
            || segment.includes("\\")
            || segment.includes("\0")
          ))
          || segments[0] !== ".filegrc"
          || segments[1] !== "evidence-packets"
        ) {
          return json(response, 400, { error: "A generated evidence-packet path is required." });
        }
        const relativePath = segments.join("/");
        const path = resolveWorkspacePath(input, relativePath);
        const packetRoot = resolveWorkspacePath(input, ".filegrc/evidence-packets");
        if (!isWithin(packetRoot, path)) return json(response, 400, { error: "A generated evidence-packet path is required." });
        const [realPacketRoot, realPath] = await Promise.all([realpath(packetRoot), realpath(path)]);
        if (realPacketRoot !== resolve(packetRoot) || !isWithin(realPacketRoot, realPath)) {
          return json(response, 400, { error: "A generated evidence-packet path is required." });
        }
        const isPacketIndex = segments.length === 4 && segments.at(-1) === "index.html";
        return text(response, 200, await readFile(path), packetContentType(path, isPacketIndex));
      }
      // Match help routes on the raw path: URL parsing would resolve `/faq/../x` first.
      const helpRoute = /^\/faq(?:\/([^?#]*))?(?:[?#]|$)/.exec(request.url);
      if (request.method === "GET" && helpRoute) {
        const pages = await helpPages(helpRoot);
        const fragment = url.searchParams.has("fragment");
        if (helpRoute[1] === undefined || helpRoute[1] === "") return text(response, 200, renderHelpIndexPage(pages, { fragment }), "text/html; charset=utf-8");
        const page = pages.find(({ slug }) => slug === helpRoute[1]);
        return page
          ? text(response, 200, renderHelpPage(page, { fragment }), "text/html; charset=utf-8")
          : text(response, 404, renderHelpMissingPage({ fragment }), "text/html; charset=utf-8");
      }
      if (request.method === "GET" && !url.pathname.startsWith("/api/")) {
        const helpHref = (await helpPages(helpRoot)).length ? "/faq" : null;
        const actionsHref = (await actionRegister.exists()) ? ACTIONS_PATH : null;
        // Every signed-in person has an acknowledgements page; only admins can issue auditor links.
        const acknowledgementsHref = hostedAuth ? "/acknowledgements" : null;
        const auditorLinksHref = hostedAuth && await hostedAuth.admin(request) ? AUDITOR_LINKS_PATH : null;
        return text(response, 200, renderIndex(null, { helpHref, actionsHref, suggestHref: hostedAuth ? SUGGESTIONS_PATH : null, acknowledgementsHref, auditorLinksHref }), "text/html; charset=utf-8");
      }
      json(response, 404, { error: "Not found." });
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : statusFor(error);
      json(response, status, { error: publicErrorMessage(error, status) });
    }
  });
  server.once("close", () => {
    calculator.close();
    auditorView.close();
    auditorListener?.then(({ listener }) => listener.close(), () => {});
  });
  return server;
}

// A form post redirects back to the page; a JSON `{ record, content }` post
// gets the created record. Either way the session names the attesting person.
// A form post from the app shell carries `fragment`, and lands on the fragment page.
// Unless the workspace is in trunk mode, where the server commits and pushes the
// authoritative branch itself, the Attestation is saved on the action decisions
// branch instead, for a reviewed change to add, and counts as done meanwhile.
// `readWorkspace` serves the page, which only looks records up; saving an
// acknowledgement reads the files itself.
async function acknowledgements(input, request, response, url, personId, requestOptions, register, readWorkspace = () => loadWorkspace(input)) {
  let fragment = url.searchParams.has("fragment");
  const initial = await readWorkspace();
  const renderer = initial.resources.find(({ type, id }) => type === "renderer-settings" && id === "renderer-settings");
  const aside = renderer?.repositoryMode !== "trunk";
  const attestationDirectory = `data/${initial.model.resources.attestation?.collection || "attestations"}`;
  const savedAttestations = async () => aside
    ? (await register.savedRecords(attestationDirectory))
      .filter((record) => record?.type === "attestation" && record.personId === personId)
    : [];
  const pendingSubjects = async () => new Set((await savedAttestations()).flatMap((record) => record.subjectResourceIds ?? []));
  const page = async (status, extra = {}) => {
    const loaded = await readWorkspace();
    const saved = await savedAttestations();
    const pending = new Set(saved.flatMap((record) => record.subjectResourceIds ?? []));
    const owed = (await listOwedAttestations(loaded, personId)).filter(({ subjectId }) => !pending.has(subjectId));
    const byId = new Map(loaded.resources.map((record) => [record.id, record]));
    const describe = (subject) => ({
      subjectType: subject.type,
      title: subject.title,
      version: subject.version ?? null,
      approvedOn: subject.approvedOn ?? null,
      approvedBy: (subject.approverIds ?? []).map((id) => byId.get(id)?.title).filter(Boolean)
    });
    const items = await Promise.all(owed.map(async (item) => {
      const subject = byId.get(item.subjectId);
      const content = await readResourceContent(loaded, subject);
      return { ...item, ...describe(subject), content: Object.values(content).map(({ source }) => source).join("\n\n") };
    }));
    // What this person already completed, newest per subject, so finished work
    // stays on the page. A subject owed again shows only as owed.
    const owedIds = new Set(owed.map(({ subjectId }) => subjectId));
    const completed = new Map();
    const finished = [
      ...loaded.resources.filter((record) => record.type === "attestation" && record.personId === personId),
      ...saved
    ].filter((record) => record.status === "completed" && LISTED_ATTESTATION_KINDS.has(record.attestationKind));
    for (const record of finished) {
      for (const subjectId of record.subjectResourceIds ?? []) {
        const subject = byId.get(subjectId);
        const previous = completed.get(subjectId);
        if (!subject || owedIds.has(subjectId) || (previous && String(previous.completedOn) >= String(record.completedOn))) continue;
        completed.set(subjectId, { subjectId, attestationKind: record.attestationKind, completedOn: record.completedOn, ...describe(subject) });
      }
    }
    const person = byId.get(personId);
    return text(response, status, renderAcknowledgementsPage({ person, items, completed: [...completed.values()], savedAside: aside, fragment, ...extra }), "text/html; charset=utf-8");
  };
  const doneLocation = (subjectId) => `/acknowledgements?done=${encodeURIComponent(subjectId)}${fragment ? "&fragment=1" : ""}`;
  if (request.method === "GET") return page(200, { done: url.searchParams.get("done"), item: url.searchParams.get("item") });
  const asJson = String(request.headers["content-type"] || "").startsWith("application/json");
  let subjectId = null;
  try {
    const form = asJson ? null : new URLSearchParams(await readForm(request));
    fragment ||= Boolean(form?.has("fragment"));
    const payload = asJson
      ? await readJson(request)
      : { record: { subjectResourceIds: [form.get("subjectResourceId")] } };
    subjectId = payload.record?.subjectResourceIds?.[0] ?? null;
    const person = (await loadWorkspace(input)).resources.find(({ id }) => id === personId);
    const author = { name: person?.title, email: person?.email };
    commitAuthorEnvironment(author);
    if (aside) {
      const prepared = await prepareOwnAttestation(input, personId, payload);
      if ((await pendingSubjects()).has(prepared.record.subjectResourceIds[0])) {
        throw Object.assign(new Error("You have already recorded this acknowledgement."), { status: 409 });
      }
      await register.saveRecord({
        path: prepared.path,
        record: prepared.record,
        message: `Record attestation: ${prepared.record.title} (${personId})`,
        viewer: { personId, name: person?.title, email: String(person?.email ?? "").trim().toLowerCase() }
      });
      console.log(`[filegrc audit] ${JSON.stringify({ event: "attestation-saved", personId, path: prepared.path, branch: register.branch })}`);
      if (asJson) return json(response, 201, { record: prepared.record, path: prepared.path, branch: register.branch });
      response.writeHead(303, { location: doneLocation(prepared.record.subjectResourceIds[0]), "cache-control": "no-store" });
      return response.end();
    }
    const result = await browserMutation(input, requestOptions, {
      message: ({ record }) => `Record attestation: ${record.title} (${record.personId})`,
      author,
      fastResponse: true
    }, () => completeOwnAttestation(input, personId, payload));
    if (asJson) return json(response, 201, result);
    response.writeHead(303, { location: doneLocation(result.record.subjectResourceIds[0]), "cache-control": "no-store" });
    return response.end();
  } catch (error) {
    if (asJson) throw error;
    const status = error.status ?? statusFor(error);
    return page(status, { error: publicErrorMessage(error, status), item: subjectId });
  }
}

// The attestation kinds the acknowledgements page lists: the two listOwedAttestations assigns.
const LISTED_ATTESTATION_KINDS = new Set(["training", "workforce-acknowledgement"]);

// The signed-in Person, with the email decisions are recorded under.
async function actionViewer(readWorkspace, hostedAuth, request, personId) {
  const person = (await readWorkspace()).resources.find((record) => (
    record.type === "person" && record.id === personId && record.status === "active"
  ));
  if (!person) return null;
  return {
    personId,
    name: person.title,
    email: String(person.email ?? "").trim().toLowerCase(),
    isAdmin: Boolean(await hostedAuth.admin(request))
  };
}

// A top-level browser navigation, as opposed to the app's own fetch of a page fragment.
function isPageNavigation(request) {
  return request.headers["sec-fetch-mode"] === "navigate" && request.headers["sec-fetch-dest"] !== "iframe";
}

// Everyone signed in can read the register; only the owner or an admin can
// decide. A decision is saved away from the authoritative branch, then the page
// shows it as pending until the register records it.
// The Agent activity groups for a register view; `enabled` is false when the
// register holds nothing from an agent, so the pages show no panel.
function agentActivityView(view, now) {
  return {
    enabled: view.exists === true && hasAgentActivity(view),
    ...summarizeAgentActivity({ entries: view.activity ?? [], actions: view.actions ?? [], people: view.people ?? [], now })
  };
}

async function actions(register, request, response, url, viewer, periodStart = null, clock = Date.now) {
  let fragment = url.searchParams.has("fragment");
  const page = async (status, extra = {}) => {
    const view = await register.view();
    const now = clock();
    const filters = actionFilters(extra.filterParams ?? url.searchParams, viewer?.personId);
    const today = new Date().toISOString().slice(0, 10);
    const ordered = (list) => [...list].sort(compareActionsByUrgency(today)).map((action) => ({
      ...action,
      canDecide: canDecideAction(action, viewer),
      answerRevision: actionAnswerRevision(action),
      ...(action.pullRequests ? { pullRequestVersions: pullRequestVersions(action.pullRequests) } : {})
    }));
    // The default "waiting" view also carries the selected person's closed actions
    // (shown with Show done) and, for the viewer's own list, what waits on others.
    const waitingView = filters.status === "waiting";
    const doneActions = waitingView
      ? filterActions(view.actions, { ...filters, status: "all" }).filter((action) => !["open", "proposed"].includes(action.status))
      : [];
    const otherActions = waitingView && viewer?.personId && filters.owner === viewer.personId
      ? filterActions(view.actions, { ...filters, owner: "" }).filter((action) => action.ownerId !== viewer.personId)
      : [];
    // In the waiting view, actions blocked by what they wait on leave the main list
    // for a collapsed Blocked group under it, and those an open pull request closes
    // for a "Done, waiting for approval" group.
    const matching = filterActions(view.actions, filters);
    const blockedActions = waitingView ? matching.filter((action) => isActionBlocked(action) && !isActionAwaitingReview(action)) : [];
    const reviewActions = waitingView ? matching.filter(isActionAwaitingReview) : [];
    return text(response, status, renderActionsPage({
      viewer,
      exists: view.exists,
      people: view.people ?? [],
      allActions: view.actions,
      actions: ordered(waitingView ? matching.filter((action) => !isActionBlocked(action)) : matching),
      blockedActions: ordered(blockedActions),
      reviewActions: ordered(reviewActions),
      doneActions: ordered(doneActions),
      otherActions: ordered(otherActions),
      today,
      filters,
      problems: view.problems,
      decided: extra.decided ?? (url.searchParams.get("decided") ? { actionId: url.searchParams.get("decided"), outcome: url.searchParams.get("outcome") } : null),
      error: extra.error ?? null,
      fragment,
      periodStart,
      now,
      activity: agentActivityView(view, now)
    }), "text/html; charset=utf-8");
  };
  if (request.method === "GET") return page(200);
  const form = new URLSearchParams(await readForm(request));
  fragment ||= form.has("fragment");
  const filterParams = new URLSearchParams();
  for (const key of ACTION_FILTER_KEYS) {
    if (form.has(key)) filterParams.set(key, form.get(key));
  }
  if (!viewer) return page(403, { filterParams, error: "Sign in on the hosted site to decide on an action." });
  try {
    const outcome = { approve: "approved", done: "done", progress: "progress", feedback: "feedback", reject: "rejected" }[form.get("decision")];
    const result = await register.decide({
      actionId: form.get("actionId"), outcome, note: form.get("note"), option: form.get("option"), answerRevision: form.get("answerRevision"), pullRequestVersions: form.get("pullRequestVersions"), viewer
    });
    console.log(`[filegrc audit] ${JSON.stringify({
      event: "action-decision", personId: viewer.personId, email: viewer.email, actionId: result.decision.actionId,
      outcome: result.decision.outcome, decisionId: result.decision.id, branch: result.branch, commit: result.commit
    })}`);
    filterParams.set("decided", result.decision.actionId);
    filterParams.set("outcome", result.decision.outcome);
    if (fragment) filterParams.set("fragment", "1");
    response.writeHead(303, { location: `${ACTIONS_PATH}?${filterParams}#${encodeURIComponent(result.decision.actionId)}`, "cache-control": "no-store" });
    return response.end();
  } catch (error) {
    const status = error.status ?? statusFor(error);
    return page(status, { filterParams, error: publicErrorMessage(error, status) });
  }
}

// GET shows the session of `?person=` (the viewer's own by default). POST approves
// the ticked items, or the one whose button was pressed (`only`), each as its own
// decision, and shows the page again with what was saved and what was refused.
async function sessionPage(register, request, response, url, viewer, clock = Date.now) {
  let fragment = url.searchParams.has("fragment");
  const today = new Date(clock()).toISOString().slice(0, 10);
  const page = async (status, { personId, results = null, error = null }) => {
    const view = personId ? await register.session({ personId, today }) : { exists: true, session: null, problems: [], people: [] };
    return text(response, status, renderSessionPage({
      viewer, personId, exists: view.exists, session: view.session ?? null, people: view.people ?? [], problems: view.problems ?? [], results, error, fragment, today
    }), "text/html; charset=utf-8");
  };
  if (request.method === "GET") return page(200, { personId: url.searchParams.get("person") || viewer?.personId || null });
  const form = new URLSearchParams(await readForm(request));
  fragment ||= form.has("fragment");
  const personId = form.get("person") || viewer?.personId || null;
  if (!viewer) return page(403, { personId, error: "Sign in on the hosted site to approve." });
  const confirmed = form.getAll("confirm");
  const only = form.get("only");
  const ids = only ? [only] : [...new Set([...form.getAll("item"), ...confirmed])];
  try {
    const result = await register.approveSession({
      personId, viewer, confirmed, today,
      items: ids.map((id) => ({ id, revision: form.get(`revision:${id}`) ?? "", versions: form.get(`versions:${id}`) ?? "" }))
    });
    for (const saved of result.results.filter(({ ok }) => ok)) {
      console.log(`[filegrc audit] ${JSON.stringify({
        event: "action-decision", via: "session", personId: viewer.personId, email: viewer.email, actionId: saved.decision.actionId,
        outcome: saved.decision.outcome, decisionId: saved.decision.id, pullRequest: saved.decision.pullRequest ?? null, branch: result.branch, commit: result.commit
      })}`);
    }
    return page(200, { personId, results: result.results });
  } catch (error) {
    const status = error.status ?? statusFor(error);
    return page(status, { personId, error: publicErrorMessage(error, status) });
  }
}

// Every regular `faq/<slug>.md` file, sorted by file name. Symlinks, folders and
// names outside the slug pattern are skipped, so no path leaves `faq/`.
async function helpPages(helpRoot) {
  let entries;
  try {
    entries = await readdir(helpRoot, { withFileTypes: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return [];
    throw error;
  }
  const names = entries.filter((entry) => entry.isFile() && /^[a-z0-9][a-z0-9-]*\.md$/.test(entry.name)).map(({ name }) => name).sort();
  return Promise.all(names.map(async (name) => {
    const slug = name.slice(0, -".md".length);
    const source = await readFile(join(helpRoot, name), "utf8");
    return { slug, title: /^#[ \t]+(.+)$/m.exec(source)?.[1].trim() || slug, source };
  }));
}

function sessionCookie(request) {
  for (const part of String(request.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === "filegrc_session") return part.slice(index + 1).trim();
  }
  return null;
}

function createAuditorServer(auditorView) {
  return createHttpServer(async (request, response) => {
    let url;
    try {
      url = new URL(request.url, "http://localhost");
    } catch {
      return json(response, 400, { error: "Bad request." });
    }
    if (request.method === "GET" && !url.pathname.startsWith("/auditor/")) return json(response, 404, { error: "Not found." });
    return answerAuditor(auditorView, request, response, url);
  });
}

async function answerAuditor(auditorView, request, response, url) {
  try {
    if (request.method !== "GET") return json(response, 403, { error: "The auditor view is read-only." });
    const result = await auditorView.respond(url);
    if (result.html) return text(response, 200, result.html, "text/html; charset=utf-8");
    if (result.file) return text(response, 200, result.file, packetContentType(result.path));
    return json(response, result.status, { error: result.error });
  } catch (error) {
    json(response, 500, { error: publicErrorMessage(error, 500) });
  }
}

async function stableStateSnapshot(input, options) {
  if (options.snapshots) return cachedStateSnapshot(input, options.snapshots, options, { unstable: stateSessionExpiredError });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const first = await fingerprintWorkspace(input, {
      fileDigestCache: options.fileDigestCache,
      deadlineAt: options.deadlineAt
    });
    const firstRepositorySignature = await getRepositoryStateSignature(input, {
      timeoutMs: Math.max(1, Math.ceil(options.deadlineAt - performance.now()))
    });
    const second = await fingerprintWorkspace(input, {
      fileDigestCache: options.fileDigestCache,
      deadlineAt: options.deadlineAt
    });
    const secondRepositorySignature = await getRepositoryStateSignature(input, {
      timeoutMs: Math.max(1, Math.ceil(options.deadlineAt - performance.now()))
    });
    if (
      first.fingerprint === second.fingerprint
      && firstRepositorySignature === secondRepositorySignature
    ) return [second, secondRepositorySignature];
  }
  throw stateSessionExpiredError();
}

// The fingerprint and Git state signature, read once and kept while the
// workspace change token stays the same. The cache keeps a value only when the
// token was the same before and after the read, which also proves the read saw
// one stable state.
function cachedStateSnapshot(input, snapshots, options, retry = {}) {
  return snapshots.get(input, "state-snapshot", () => Promise.all([
    fingerprintWorkspace(input, { fileDigestCache: options.fileDigestCache, deadlineAt: options.deadlineAt }),
    getRepositoryStateSignature(input, {
      timeoutMs: options.deadlineAt === undefined ? undefined : Math.max(1, Math.ceil(options.deadlineAt - performance.now()))
    })
  ]), retry);
}

export async function serveWorkspace(input = process.cwd(), options = {}) {
  const host = String(options.host ?? "127.0.0.1").trim();
  const port = Number(options.port ?? 8787);
  if (!host) throw new Error("The server host must be a non-empty string.");
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("The server port must be an integer from 0 through 65535.");
  }
  const hostedAuth = options.hostedAuth ?? hostedAuthFromEnv(options.env ?? process.env);
  const auditorSecret = options.auditorSecret ?? auditorLinkSecretFromEnv(options.env ?? process.env);
  let startupSynchronization;
  try {
    startupSynchronization = await synchronizeBrowserStartup(input, {
      allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites === true
    });
  } catch (error) {
    startupSynchronization = {
      status: "failed",
      updated: false,
      message: error.message
    };
  }
  const loaded = await loadWorkspace(input);
  getResourceDefinition(loaded.model, "workspace");
  const server = createFilegrcServer(loaded.root, {
    allowedHosts: hostedAuth ? [host, new URL(hostedAuth.publicUrl).hostname] : [host],
    hostedAuth,
    auditorHost: host,
    auditorSecret,
    actionDecisionsBranch: options.actionDecisionsBranch ?? actionDecisionsBranchFromEnv(options.env ?? process.env),
    actionRegisterBranch: options.actionRegisterBranch ?? actionRegisterBranchFromEnv(options.env ?? process.env),
    actionPullRequestRepository: options.actionPullRequestRepository,
    actionRefreshMs: options.actionRefreshMs,
    buildCommit: options.buildCommit ?? buildCommitFromEnv(options.env ?? process.env),
    // A startup sync that ran and left the checkout at the remote's commit.
    startupSyncedAt: ["current", "updated"].includes(startupSynchronization.status) ? Date.now() : null,
    allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites === true,
    backgroundPushDelayMs: options.backgroundPushDelayMs,
    stateSectionDeadlineMs: options.stateSectionDeadlineMs,
    resourceDetailDeadlineMs: options.resourceDetailDeadlineMs,
    stateResponseWaitMs: options.stateResponseWaitMs,
    workspaceTokenReuseMs: options.workspaceTokenReuseMs
  });
  let usedFallbackPort = false;
  try {
    await listen(server, port, host);
  } catch (error) {
    if (
      error.code !== "EADDRINUSE"
      || port === 0
      || options.fallbackToAvailablePort !== true
    ) {
      throw error;
    }
    await listen(server, 0, host);
    usedFallbackPort = true;
  }
  return {
    server,
    root: loaded.root,
    address: server.address(),
    url: `http://${urlHost(host)}:${server.address().port}`,
    requestedPort: port,
    usedFallbackPort,
    startupSynchronization
  };
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function browserMutation(input, requestOptions, mutationOptions, task) {
  const run = () => serializeWorkspaceMutation(input, async (root) => {
    const fastResponse = mutationOptions.fastResponse ?? requestOptions.fastResponse;
    const workflowBefore = fastResponse
      ? null
      : await measureTiming("workflow-before", () => assessWorkflow(root, { programId: requestOptions.programId }));
    let result;
    requestOptions.beginStateMutation?.();
    try {
      result = await measureTiming("mutation", () => runBrowserMutation(root, {
        ...mutationOptions,
        allowNonAuthoritativeWrites: requestOptions.allowNonAuthoritativeWrites === true,
        backgroundPushDelayMs: requestOptions.backgroundPushDelayMs,
        includeValidationProof: !fastResponse
      }, task));
    } finally {
      requestOptions.endStateMutation?.();
    }
    if (fastResponse) {
      return {
        ...result,
        stateRefresh: true
      };
    }
    const state = await measureTiming("state", () => createAppState(root, {
      allowNonAuthoritativeWrites: requestOptions.allowNonAuthoritativeWrites,
      programId: requestOptions.programId,
      includeDetails: false,
      validationProof: result?.[BROWSER_VALIDATION]
    }));
    if (result?.synchronization) {
      result.synchronization = reconcileMutationSynchronization(result.synchronization, state.repository);
    }
    return {
      ...result,
      workflowDelta: buildWorkflowDelta(workflowBefore, state.workflow),
      state
    };
  });
  if (!timingEnabled()) return run();
  return collectTimings(run).then(({ result, timings }) => {
    console.error(`[filegrc timing] ${JSON.stringify({ operation: "browser-mutation", ...timings })}`);
    return result;
  });
}

export function reconcileMutationSynchronization(synchronization, repository) {
  if (synchronization?.status !== "syncing" || repository.status === "syncing") return synchronization;
  const backgroundFailed = repository.backgroundSynchronization?.status === "failed";
  if (repository.status !== "synced" && !backgroundFailed) {
    // A repository snapshot can finish just before a fast background push while
    // its state is inspected just after the push. Keep the queued result until
    // a verified success or failure replaces it.
    return synchronization;
  }
  return {
    ...synchronization,
    status: repository.status === "synced" ? "synced" : "not-synced",
    synchronizedAt: repository.lastSuccessfulSynchronization ?? null,
    pushError: repository.backgroundSyncError
      ?? repository.backgroundSynchronization?.error
      ?? null
  };
}

async function loadStateSessionSection(session, section, serverOptions, programId, verificationContext = null, deadlineAt) {
  const requestStartedAt = performance.now();
  assertCurrentStateSession(session);
  const selectedProgramId = section === "repository"
    ? null
    : resolveProgram(session.loaded, programId).id;
  const cacheKey = section === "repository" ? section : `${section}:${selectedProgramId}`;
  const ownsVerification = verificationContext === null;
  const sharedVerification = verificationContext || {};
  let calculationEntry = session.promises.get(cacheKey);
  // The repository section reports live Git status. It is reused only while the
  // workspace change token, which covers every input of that status, is unchanged.
  let repositoryToken = null;
  if (!calculationEntry && section === "repository" && session.workspaceSnapshots) {
    repositoryToken = await workspaceChangeToken(session.loaded.root);
    assertCurrentStateSession(session);
    calculationEntry = session.promises.get(cacheKey);
  }
  if (!calculationEntry) {
    // A later page load at the same revision reuses what an earlier one calculated,
    // when it is no older than a state session may itself be.
    const shared = section === "repository"
      ? sharedRepositoryCalculation(session, cacheKey, repositoryToken)
      : sharedStateCalculation(session, cacheKey);
    if (shared) {
      makeStateSessionCalculationRoom(session);
      session.promises.set(cacheKey, shared);
      calculationEntry = shared;
    }
  }
  if (!calculationEntry) {
    makeStateSessionCalculationRoom(session);
    const dependencies = section === "workflow"
      ? Promise.all([
          loadStateSessionSection(session, "repository", serverOptions, programId, sharedVerification, deadlineAt),
          loadStateSessionSection(session, "program", serverOptions, programId, sharedVerification, deadlineAt),
          loadStateSessionSection(session, "obligations", serverOptions, programId, sharedVerification, deadlineAt),
          loadStateSessionSection(session, "audits", serverOptions, programId, sharedVerification, deadlineAt)
        ])
      : section === "audits"
        ? Promise.all([loadStateSessionSection(session, "program", serverOptions, programId, sharedVerification, deadlineAt)])
        : Promise.resolve([]);
    calculationEntry = { promise: null, completedAt: null, deadlineAt, token: repositoryToken };
    calculationEntry.promise = dependencies.then(async (results) => {
      const repository = section === "workflow" ? results[0] : null;
      const program = section === "workflow" ? results[1] : section === "audits" ? results[0] : null;
      const obligations = section === "workflow" ? results[2] : null;
      const audits = section === "workflow" ? results[3] : null;
      const [validation, repositorySnapshot] = section === "repository"
        ? await Promise.all([
            sharedStateValidation(session, deadlineAt),
            withCalculationCache(session.calculationCache.calculations, () => withGitCommandCache(session.gitCommandCache, () => getRepositorySnapshot(session.loaded.root)))
          ])
        : [repository?.validation, null];
      const calculationOptions = {
        readOnly: Boolean(serverOptions.hostedAuth),
        allowNonAuthoritativeWrites: serverOptions.allowNonAuthoritativeWrites,
        repositorySnapshot,
        generatedAt: session.generatedAt,
        programReadiness: program?.programReadiness,
        auditPreparations: audits?.auditPreparations,
        obligations: obligations?.obligations,
        git: repository?.git,
        validation,
        strictHistory: repository?.git?.available === true,
        programId: selectedProgramId || programId
      };
      return measureTiming(`state-section-${section}`, () => section === "repository"
        ? withCalculationCache(session.calculationCache.calculations, () => withGitCommandCache(session.gitCommandCache, () =>
            createAppStateSection(session.loaded, section, calculationOptions)))
        : session.calculationCache.calculator.calculate(session.calculationCache.id, session.loaded, section, calculationOptions, deadlineAt));
    }).then((state) => {
      calculationEntry.completedAt = performance.now();
      if (section !== "repository" || calculationEntry.token) session.calculationCache.sections?.set(cacheKey, calculationEntry);
      return state;
    }).catch((error) => {
      if (session.promises.get(cacheKey) === calculationEntry) session.promises.delete(cacheKey);
      throw error;
    });
    session.promises.set(cacheKey, calculationEntry);
  } else if (calculationEntry.completedAt !== null) {
    session.promises.delete(cacheKey);
    session.promises.set(cacheKey, calculationEntry);
  }
  let state;
  try {
    state = await awaitWithinDeadline(calculationEntry.promise, deadlineAt);
  } catch (error) {
    if (error?.code === "FILEGRC_GIT_DEADLINE"
      && calculationEntry.deadlineAt !== deadlineAt
      && deadlineAt !== undefined
      && performance.now() < deadlineAt) {
      return loadStateSessionSection(
        session,
        section,
        serverOptions,
        programId,
        verificationContext,
        deadlineAt
      );
    }
    throw error;
  }
  if (ownsVerification) {
    await verifyStateSessionSnapshot(session, Math.max(requestStartedAt, calculationEntry.completedAt || 0), deadlineAt);
  }
  return state;
}

function sharedStateCalculation(session, key) {
  const entry = session.calculationCache.sections?.get(key);
  if (!entry || entry.completedAt === null) return null;
  if (performance.now() - entry.completedAt > STATE_SESSION_MAX_AGE_MS) {
    session.calculationCache.sections.delete(key);
    return null;
  }
  return entry;
}

function sharedRepositoryCalculation(session, key, token) {
  if (!token) return null;
  const entry = sharedStateCalculation(session, key);
  return entry?.token === token ? entry : null;
}

function sharedStateValidation(session, deadlineAt) {
  const cache = session.calculationCache;
  const calculate = () => measureTiming("state-validation", () => cache.calculator.calculate(cache.id, session.loaded, "validation", {}, deadlineAt));
  if (!cache.sections) return calculate();
  const shared = sharedStateCalculation(session, "validation");
  if (shared) return shared.promise;
  const entry = { promise: null, completedAt: null, deadlineAt };
  entry.promise = calculate().then((validation) => {
    entry.completedAt = performance.now();
    cache.sections.set("validation", entry);
    return validation;
  });
  return entry.promise;
}

async function loadStateSessionResource(session, token, type, id, serverOptions, programId, includeWorkflow, includeHistory = true) {
  assertCurrentStateSession(session);
  const detailDeadlineMs = Number.isFinite(serverOptions.resourceDetailDeadlineMs)
    ? Math.max(0, serverOptions.resourceDetailDeadlineMs)
    : STATE_CALCULATION_DEADLINE_MS;
  const deadlineAt = performance.now() + detailDeadlineMs;
  return withReadGitDeadline(deadlineAt, async () => {
    const detail = await withGitCommandCache(session.gitCommandCache, () => createResourceDetail(session.loaded, type, id, {
      historyDeadlineAt: deadlineAt,
      includeHistory
    }));
    if (detail && includeWorkflow) {
      const section = await loadStateSessionSection(
        session, "workflow", serverOptions, programId, {}, deadlineAt
      );
      detail.workflow = workflowForResource(section.workflow, type, id, session.loaded);
    }
    await verifyStateSessionSnapshot(session, performance.now(), deadlineAt);
    assertCurrentStateSession(session);
    return detail ? { ...detail, stateToken: token } : null;
  });
}

async function loadStateSessionResourceHistory(session, token, type, id, serverOptions) {
  assertCurrentStateSession(session);
  const detailDeadlineMs = Number.isFinite(serverOptions.resourceDetailDeadlineMs)
    ? Math.max(0, serverOptions.resourceDetailDeadlineMs)
    : STATE_CALCULATION_DEADLINE_MS;
  const deadlineAt = performance.now() + detailDeadlineMs;
  return withReadGitDeadline(deadlineAt, async () => {
    const history = await withGitCommandCache(session.gitCommandCache, () => createResourceHistory(session.loaded, type, id, {
      historyDeadlineAt: deadlineAt
    }));
    await verifyStateSessionSnapshot(session, performance.now(), deadlineAt);
    assertCurrentStateSession(session);
    return history ? { ...history, stateToken: token } : null;
  });
}

function withReadGitDeadline(deadlineAt, task) {
  return withGitCommandDeadline(deadlineAt, task, { commandTimeoutMs: RESOURCE_DETAIL_GIT_DEADLINE_MS });
}

// Only opt-in browser reads use pending responses. Other API clients retain the
// original await-until-complete contract. A pending response is never valid data.
async function respondToStateRead(session, key, request, options, calculate) {
  if (!prefersFastMutation(request)) return calculate();
  assertCurrentStateSession(session);
  let job = session.reads.get(key);
  if (!job) {
    if (session.reads.size >= MAX_STATE_SESSION_PROMISES) {
      const completed = [...session.reads].find(([, value]) => value.completed)?.[0];
      if (completed === undefined) throw stateSessionCapacityError();
      session.reads.delete(completed);
    }
    job = { completed: false, promise: null };
    // Retain failures until a caller receives them, then allow an explicit retry.
    job.promise = Promise.resolve().then(calculate).finally(() => { job.completed = true; });
    job.promise.catch(() => {});
    session.reads.set(key, job);
  }
  const waitMs = Number.isFinite(options.stateResponseWaitMs)
    ? Math.max(0, options.stateResponseWaitMs) : STATE_RESPONSE_WAIT_MS;
  let timer;
  let result;
  try {
    result = await Promise.race([
      job.promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve(STATE_PENDING), waitMs); })
    ]);
    if (result === STATE_PENDING) { assertCurrentStateSession(session); return result; }
    // A completed read may have waited for its next poll. Verify its snapshot
    // again before delivering it; no stale result may enable browser writes.
    await verifyStateSessionSnapshot(session, performance.now(), performance.now() + RESOURCE_DETAIL_GIT_DEADLINE_MS);
    return result;
  } finally {
    clearTimeout(timer);
    if (job.completed && session.reads.get(key) === job) session.reads.delete(key);
  }
}

function pendingStateResponse(response, token) {
  response.setHeader("Retry-After", "1");
  return json(response, 202, { stateToken: token, status: "pending" });
}

function prefersFastMutation(request) {
  return String(request.headers.prefer || "")
    .split(",")
    .some((value) => value.trim().toLowerCase() === "respond-async");
}

async function requireManualBrowserGit(input, options) {
  const repository = await getBrowserRepositoryState(input, {
    allowNonAuthoritativeWrites: options.allowNonAuthoritativeWrites
  });
  if (repository.mode === "trunk") {
    throw new Error("Browser commit, pull, and push controls are disabled in trunk mode. Saved changes synchronize automatically.");
  }
}

async function manualGitResultWithState(input, requestOptions, task) {
  let result;
  requestOptions.beginStateMutation?.();
  try {
    result = await task();
  } finally {
    requestOptions.endStateMutation?.();
  }
  const state = await createAppState(input, {
    allowNonAuthoritativeWrites: requestOptions.allowNonAuthoritativeWrites,
    programId: requestOptions.programId,
    includeDetails: false
  });
  return { ...result, state };
}

function pruneStateSessions(stateSessions, now = Date.now()) {
  for (const [token, session] of stateSessions) {
    if (session.revoked || session.expiresAt <= now) {
      session.revoked = true;
      stateSessions.delete(token);
    }
  }
}

function invalidateStateSessions(stateSessions) {
  for (const session of stateSessions.values()) session.revoked = true;
  stateSessions.clear();
}

function assertCurrentStateSession(session) {
  if (session.revoked || session.calculationCache?.revoked || session.expiresAt <= Date.now()) throw stateSessionExpiredError();
}

function stateSessionExpiredError() {
  const error = new Error("The workspace state expired. Reload it and try again.");
  error.code = "FILEGRC_STATE_EXPIRED";
  return error;
}

function stateSessionCapacityError() {
  const error = new Error("The workspace state has too many calculations in progress. Reload it and try again.");
  error.code = "FILEGRC_STATE_CAPACITY";
  return error;
}

function makeStateSessionCalculationRoom(session) {
  const pending = [...session.promises.values()].filter(({ completedAt }) => completedAt === null).length;
  if (pending >= MAX_STATE_SESSION_PROMISES) throw stateSessionCapacityError();
  while (session.promises.size >= MAX_STATE_SESSION_PROMISES) {
    const completedKey = [...session.promises].find(([, entry]) => entry.completedAt !== null)?.[0];
    if (completedKey === undefined) throw stateSessionCapacityError();
    session.promises.delete(completedKey);
  }
}

function assertStateSessionFingerprint(session, fingerprint) {
  if (fingerprint === session.fingerprint) return;
  session.revoked = true;
  if (session.calculationCache) session.calculationCache.revoked = true;
  throw stateSessionExpiredError();
}

async function verifyStateSessionSnapshot(session, notBefore = 0, deadlineAt) {
  assertCurrentStateSession(session);
  while (session.verificationPromise) {
    const current = session.verificationPromise;
    if (current.startedAt >= notBefore) {
      try {
        return await awaitWithinDeadline(current.promise, deadlineAt);
      } catch (error) {
        if (!replaceableVerificationError(error)
          || error.source === "caller-deadline"
          || current.deadlineAt === deadlineAt
          || deadlineAt === undefined
          || performance.now() >= deadlineAt) throw error;
        if (session.verificationPromise === current) session.verificationPromise = null;
        assertCurrentStateSession(session);
        continue;
      }
    }
    try {
      await awaitWithinDeadline(current.promise, deadlineAt);
      assertCurrentStateSession(session);
    } catch (error) {
      if (!replaceableVerificationError(error)
        || error.source === "caller-deadline"
        || current.deadlineAt === deadlineAt
        || deadlineAt === undefined
        || performance.now() >= deadlineAt) throw error;
      if (session.verificationPromise === current) session.verificationPromise = null;
      assertCurrentStateSession(session);
      continue;
    }
  }
  const verification = { startedAt: Number.POSITIVE_INFINITY, promise: null, deadlineAt };
  verification.promise = (async () => {
    // Let concurrent section requests join the same future verification. Once
    // file reads begin, callers whose calculation finishes later must wait for
    // a new pass.
    await new Promise((resolve) => setImmediate(resolve));
    verification.startedAt = performance.now();
    if (session.workspaceSnapshots) {
      return measureTiming("state-verification", () => cachedStateSnapshot(session.loaded.root, session.workspaceSnapshots, {
        fileDigestCache: session.fileDigestCache,
        deadlineAt
      }, { attempts: 1 }));
    }
    return Promise.all([
      measureTiming("state-verification-files", () => fingerprintWorkspace(session.loaded.root, {
        fileDigestCache: session.fileDigestCache,
        deadlineAt
      })),
      measureTiming("state-verification-git", () => getRepositoryStateSignature(session.loaded.root, {
        timeoutMs: deadlineAt === undefined ? undefined : Math.max(1, Math.ceil(deadlineAt - performance.now()))
      }))
    ]);
  })().then(([snapshot, repositorySignature]) => {
    assertStateSessionFingerprint(session, snapshot.fingerprint);
    if (repositorySignature !== session.repositorySignature) {
      session.revoked = true;
      if (session.calculationCache) session.calculationCache.revoked = true;
      throw stateSessionExpiredError();
    }
    assertCurrentStateSession(session);
    return { ...snapshot, repositorySignature };
  }).finally(() => {
    if (session.verificationPromise === verification) session.verificationPromise = null;
  });
  session.verificationPromise = verification;
  return awaitWithinDeadline(verification.promise, deadlineAt);
}

function awaitWithinDeadline(promise, deadlineAt) {
  if (deadlineAt === undefined) return promise;
  const remaining = Math.ceil(deadlineAt - performance.now());
  if (remaining <= 0) {
    promise.catch(() => {});
    return Promise.reject(gitDeadlineError());
  }
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(gitDeadlineError()), remaining);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function gitDeadlineError() {
  const error = new Error("The shared Git request deadline expired.");
  error.code = "FILEGRC_GIT_DEADLINE";
  error.source = "caller-deadline";
  return error;
}

function replaceableVerificationError(error) {
  return ["FILEGRC_GIT_DEADLINE", "FILEGRC_FINGERPRINT_BUDGET"].includes(error?.code);
}

function resourceTypeLabel(value) {
  return String(value || "record").replaceAll("-", " ");
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error("Request body exceeds 2 MB.");
    chunks.push(chunk);
  }
  const source = Buffer.concat(chunks).toString("utf8");
  if (!source) throw new Error("A JSON request body is required.");
  const value = JSON.parse(source);
  if (!value || Array.isArray(value) || typeof value !== "object") {
    throw new Error("The JSON request body must be an object.");
  }
  return value;
}

async function readForm(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error("Request body exceeds 2 MB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readBytes(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 25_000_000) throw new Error("Attachment exceeds 25 MB.");
    chunks.push(chunk);
  }
  if (size === 0) throw new Error("An attachment body is required.");
  return Buffer.concat(chunks);
}

function json(response, status, value) {
  text(response, status, `${JSON.stringify(value, null, 2)}\n`, "application/json; charset=utf-8");
}

function text(response, status, value, contentType) {
  response.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), geolocation=(), microphone=()",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  });
  response.end(value);
}

function packetContentType(path, isPacketIndex = false) {
  if (isPacketIndex) return "text/html; charset=utf-8";
  return {
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".csv": "text/csv; charset=utf-8"
  }[extname(path).toLowerCase()] || "application/octet-stream";
}

function safeSegment(value) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function safeAttachmentName(value) {
  return typeof value === "string"
    && value.length > 0
    && value === value.split(/[\\/]/).at(-1)
    && !value.startsWith(".");
}

function requireRevision(value, target) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`A revision is required when changing ${target}. Reload the resource and try again.`);
  }
  return value;
}

function sameOrigin(request) {
  const fetchSite = String(request.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite === "same-origin") return true;
  if (fetchSite && fetchSite !== "none") return false;
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const expectedProtocol = request.socket.encrypted ? "https:" : "http:";
    return new URL(origin).origin === `${expectedProtocol}//${request.headers.host}`;
  } catch {
    return false;
  }
}

function sameOriginBrowserRead(request) {
  const fetchSite = String(request.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite) return ["same-origin", "none"].includes(fetchSite);
  if (!sameOrigin(request)) return false;
  const referrer = request.headers.referer;
  if (!referrer) return true;
  try {
    return new URL(referrer).host === request.headers.host;
  } catch {
    return false;
  }
}

function expectedHost(request, allowedHosts = []) {
  const host = request.headers.host;
  const localAddress = normalizeAddress(request.socket.localAddress);
  if (typeof host !== "string" || !host || !localAddress) return false;
  try {
    const requested = normalizeAddress(new URL(`http://${host}`).hostname);
    const allowed = new Set(allowedHosts.map(normalizeAddress));
    return allowed.has(requested)
      || requested === localAddress
      || (isLoopback(localAddress) && (requested === "localhost" || isLoopback(requested)));
  } catch {
    return false;
  }
}

function normalizeAddress(value) {
  return String(value ?? "").replace(/^\[|\]$/g, "").replace(/^::ffff:/, "").toLowerCase();
}

function isLoopback(value) {
  return value === "::1" || /^127(?:\.\d{1,3}){3}$/.test(value);
}

function urlHost(host) {
  const normalized = normalizeAddress(host);
  const display = normalized === "0.0.0.0" ? "127.0.0.1" : normalized === "::" ? "::1" : host;
  return display.includes(":") && !display.startsWith("[") ? `[${display}]` : display;
}

function statusFor(error) {
  if (error?.code === "FILEGRC_FINALIZED_PROOF") return 400;
  if (error?.code === "FILEGRC_RETENTION_APPLICATION") return 400;
  if (error?.code === "FILEGRC_SOURCE_RUNTIME_ADOPTION") return 400;
  if (error?.code === "FILEGRC_ACTIVATION_NOT_READY") return 400;
  if (error?.code === "FILEGRC_STATE_EXPIRED") return 409;
  if (error?.code === "FILEGRC_STATE_CAPACITY") return 429;
  if (error?.code === "FILEGRC_FINGERPRINT_BUDGET") return 503;
  if (error?.code === "FILEGRC_GIT_HISTORY_UNAVAILABLE") return 503;
  if (error?.code === "FILEGRC_GIT_DEADLINE") return 503;
  if (error instanceof SyntaxError || error instanceof URIError) return 400;
  if (/exceeds 2 MB/i.test(error.message)) return 413;
  if (/exceeds 25 MB/i.test(error.message)) return 413;
  if (/changed after you opened|source changed|revision changed/i.test(error.message)) return 409;
  if (/already exists|target file already exists/i.test(error.message)) return 409;
  if (/Git could not|Git is unavailable|Git timed out|upstream branch|multiple remotes|no Git remote|configured repository remote|safe Git name|check out a branch|before trying to (?:pull|push)|authoritative branch|not synchronized|not synced|diverged|waiting to be pushed|Retry sync|background push|outside this FileGRC workspace|worktree has uncommitted changes|development write override|browser commit, pull, and push/i.test(error.message)) return 409;
  if (/not found|ENOENT/i.test(error.message)) return 404;
  if (/invalid|required|unsafe|match|workspace|singleton|commit message|no changes|git history|git user|unknown resource type|must use|must be|content path|data path|path leaves|valid .*date|not found|no active obligations|end date|through date|already exists|EEXIST/i.test(error.message)) return 400;
  return 500;
}

function publicErrorMessage(error, status) {
  if (error?.code === "ENOENT") return "The requested file was not found.";
  if (status === 500) return "The server could not complete the request.";
  return error.message;
}
