import { randomUUID } from "node:crypto";

import type { Database } from "../db/database.ts";
import { getConnectionToken, listConnections, listQueue, type QueueItem } from "../db/store.ts";
import { sameCommit } from "../git/commit.ts";
import { ProviderError, type Provider, type PullRequest } from "../providers/types.ts";
import { REVIEWABLE_STATES, slotTakenBy } from "../queue/classify.ts";
import { countApprovals } from "../queue/gates.ts";
import { recordMerged, recordPostedComment, recordReview, writeEvent } from "../service/records.ts";
import { recordUsage, recordWindows } from "../service/usage.ts";
import { basicAuthEnv } from "../git/git.ts";
import { checkMerge } from "../git/mergeCheck.ts";
import { ensureMirror, resolveRef } from "../git/mirror.ts";
import { createProvider } from "../providers/factory.ts";
import { instructionsFor } from "../rules/store.ts";
import { cleanEnvironment } from "./binary.ts";
import { checkAgent } from "./check.ts";
import { buildArguments } from "./invocation.ts";
import { failureMessage, type Failure, type FailureCode, type FailureParams } from "../shared/failures.ts";
import { effortFor, readCatalog, readiness } from "./models.ts";
import {
  PREVIOUS_ANSWER_FILE,
  REVISION_RULES,
  reviewInstructions,
  reviewPrompt,
  revisionPrompt,
  VERIFY_INSTRUCTIONS,
  verifyPrompt,
} from "./prompts.ts";
import {
  anchorProblem,
  decide,
  items,
  judge,
  missingReplies,
  onlyKnownThreads,
  publishDecision,
  readChecks,
  readReview,
  readRevision,
  settleThreads,
  REVISION_SCHEMA,
  REVIEW_SCHEMA,
  VERIFY_SCHEMA,
  type Mode,
} from "./review.ts";
import { runAgent, type RunOptions, type RunOutcome } from "./runner.ts";
import {
  addRunEvent,
  discardOtherRuns,
  getRun,
  markComment,
  publishable,
  runComments,
  saveComments,
  updateRun,
  type Pass,
  type RunComment,
  type RunRow,
  type RunStatus,
} from "./runs.ts";
import { readAgentSettings } from "./settings.ts";
import type { AgentEvent } from "./stream.ts";
import { answeredByOthers, buildThreads } from "./threads.ts";
import { prepareWorkspace, type PreviousReview, type Workspace } from "./workspace.ts";

export type CycleDependencies = {
  dataDir: string;
  providerFactory?: typeof createProvider;
  check?: typeof checkAgent;
  prepare?: typeof prepareWorkspace;
  run?: (options: RunOptions) => Promise<RunOutcome>;
  mirror?: typeof ensureMirror;
  merge?: typeof checkMerge;
  head?: (mirror: string, head: string) => Promise<string | null>;
  command?: (binary: string) => { command: string; leading: string[] };
  onChange?: () => void;
};

class Stop extends Error {
  readonly status: RunStatus | "paused";
  readonly failure: Failure;
  constructor(status: RunStatus | "paused", code: FailureCode, params: FailureParams = {}) {
    const failure = { code, params };
    super(failureMessage(failure));
    this.status = status;
    this.failure = failure;
  }
}

export async function reviewCycle(db: Database, runId: number, dependencies: CycleDependencies, signal: AbortSignal): Promise<void> {
  const now = (): string => new Date().toISOString();
  const note = (pass: Pass, kind: string, detail: string | null = null): void => {
    addRunEvent(db, runId, pass, kind, detail, now());
    dependencies.onChange?.();
  };

  const run = getRun(db, runId);
  if (run === null) return;
  const resuming = Object.keys(run.sessions).length > 0 || Object.keys(run.outputs).length > 0;
  if (run.parentRunId === null && !resuming) discardOtherRuns(db, run);
  updateRun(db, runId, { status: "running", startedAt: run.startedAt ?? now(), pausedAt: null });
  if (resuming) note("prepare", "resumed");
  dependencies.onChange?.();

  let workspace: Workspace | null = null;
  let cost = run.costUsd ?? 0;
  try {
    const item = listQueue(db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
    if (item === undefined) throw new Stop("skipped", "pr_not_open");
    if (!REVIEWABLE_STATES.includes(item.classification.state)) {
      throw new Stop("skipped", "not_awaiting_review", { rule: item.classification.rule ?? "" });
    }

    const settings = readAgentSettings(db);

    const catalog = readCatalog(db);
    const unready = readiness(settings, catalog);
    if (unready.length > 0) throw new Stop("failed", unready.includes("model_unavailable") ? "model_unavailable" : "effort_unavailable");

    const check = await (dependencies.check ?? checkAgent)(settings.binary);
    const blocking = check.problems.filter((problem) => problem !== "login_expiring");
    if (check.binary === null || blocking.length > 0) {
      throw blocking.length > 0 ? new Stop("failed", "claude_not_ready", { problems: blocking.join(", ") }) : new Stop("failed", "claude_not_found");
    }

    const connection = listConnections(db).find((candidate) => candidate.id === item.connectionId);
    const token = getConnectionToken(db, item.connectionId);
    if (connection === undefined || token === null) throw new Stop("failed", "unknown_connection");
    const provider = (dependencies.providerFactory ?? createProvider)(connection, token);

    note("prepare", "fetching");
    const credentials = provider.gitCredentials();
    const mirror = await (dependencies.mirror ?? ensureMirror)(
      dependencies.dataDir,
      { connectionId: connection.id, repository: item.repository },
      provider.cloneUrl(item.repository),
      { env: basicAuthEnv(credentials.username, credentials.token) },
    );

    const detail = await provider.pullRequestDetail(item.repository, item.number);
    if (detail === null || detail.pullRequest.state !== "open") throw new Stop("skipped", "pr_not_open");
    ensureSlot(detail.pullRequest, item, connection.identityRef);
    const head = await (dependencies.head ?? resolveRef)(mirror, detail.pullRequest.head);
    if (head === null) throw new Stop("failed", "head_not_in_mirror");

    const merge = await (dependencies.merge ?? checkMerge)(mirror, `refs/heads/${item.targetBranch}`, head);
    if (merge.conflict === "conflict") throw new Stop("skipped", "review_conflict");

    const parent = run.parentRunId === null ? null : getRun(db, run.parentRunId);
    if (run.parentRunId !== null && (parent === null || parent.head === null)) throw new Stop("failed", "revised_review_gone");
    const mode: Mode = parent?.mode ?? (item.myVerdict === "changes_requested" ? "rereview" : "review");
    const pinned = resuming && run.head !== null ? run.head : (parent?.head ?? null);
    const reviewed = pinned === null ? head : await (dependencies.head ?? resolveRef)(mirror, pinned);
    if (reviewed === null) throw new Stop("failed", "reviewed_commit_gone");
    if (pinned !== null && !sameCommit(reviewed, head)) note("prepare", "head_moved", "the pull request changed since this review started; publishing will refuse");
    updateRun(db, runId, { head: reviewed, mode });
    note("prepare", "checkout", head.slice(0, 12));

    const threads = buildThreads(detail.comments, connection.identityRef, detail.pullRequest.author.ref);
    const repliesOnly = mode === "rereview" && parent === null && item.reviewedHead !== null && sameCommit(item.reviewedHead, head);
    const previous: PreviousReview | null =
      mode === "review"
        ? null
        : {
            reviewedHead: item.reviewedHead,
            codeChanged: !repliesOnly,
            threads: threads.mine.map((thread) => ({ ...thread, answered: thread.replies.length > 0 && !thread.replies[thread.replies.length - 1]!.byMe })),
          };
    if (repliesOnly) note("prepare", "replies_only", "no new commit since my review: only the replies are weighed");

    workspace = await (dependencies.prepare ?? prepareWorkspace)({
      dataDir: dependencies.dataDir,
      connectionId: connection.id,
      repository: item.repository,
      mirror,
      head: reviewed,
      targetBranch: item.targetBranch,
      runId,
      pullRequest: {
        title: detail.pullRequest.title,
        author: detail.pullRequest.author.name ?? detail.pullRequest.author.ref,
        sourceBranch: detail.pullRequest.sourceBranch,
        targetBranch: detail.pullRequest.targetBranch,
        description: detail.description,
      },
      previous,
      others: threads.others,
      extraFiles: parent === null ? {} : { [PREVIOUS_ANSWER_FILE]: JSON.stringify(previousAnswer(db, parent), null, 2) },
    });
    const space = workspace;

    const invoke = async (pass: Pass, schema: object, instructions: string, prompt: string): Promise<unknown> => {
      if (pass in run.outputs) return run.outputs[pass];
      const earlier = run.sessions[pass];
      const sessionId = earlier ?? randomUUID();
      if (earlier === undefined) {
        run.sessions[pass] = sessionId;
        updateRun(db, runId, { sessions: run.sessions });
      }

      const { command, leading } = (dependencies.command ?? ((binary) => ({ command: binary, leading: [] })))(check.binary!.path);
      const args = buildArguments({
        model: settings.model,
        effort: effortFor(settings, catalog),
        sessionId,
        resume: earlier !== undefined,
        schema,
        instructions,
        directories: [space.context],
      });
      const outcome = await (dependencies.run ?? runAgent)({
        command,
        args: [...leading, ...args],
        cwd: space.checkout,
        env: cleanEnvironment(process.env),
        prompt: earlier === undefined ? prompt : RESUME_PROMPT,
        timeoutMs: settings.timeoutMinutes * 60_000,
        signal,
        onEvent: (event) => record(pass, event, space.checkout),
      });
      cost += outcome.result?.costUsd ?? 0;
      recordUsage(db, { agent: "reviewer", runId, repository: item.repository, number: item.number, pass }, outcome.result?.models ?? [], now());
      if (outcome.status === "paused") throw new Stop("paused", "paused");
      if (outcome.status === "stopped") throw new Stop("cancelled", "stopped");
      if (outcome.status !== "done") throw new Stop("failed", "agent_failed", { pass, detail: outcome.error ?? outcome.status });
      const structured = outcome.result?.structured ?? null;
      run.outputs[pass] = structured;
      updateRun(db, runId, { outputs: run.outputs });
      return structured;
    };

    const record = (pass: Pass, event: AgentEvent, root: string): void => {
      if (event.kind === "limits") {
        recordWindows(db, event, now());
      } else if (event.kind === "init") {
        updateRun(db, runId, { model: event.model });
        note(pass, "started", event.model);
      } else if (event.kind === "tool" && event.name !== "StructuredOutput") {
        note(pass, event.name, event.target === null ? null : relative(event.target, root));
      } else if (event.kind === "text") {
        note(pass, "thinking", event.text.trim().slice(0, 300));
      }
    };

    const reviewText = provider.features.requestChangesBody;
    const instructions = reviewInstructions(mode, instructionsFor(db, item.repositoryId), reviewText, repliesOnly);
    let read;
    let reply: string | null = null;
    if (parent === null) {
      read = readReview(await invoke("review", REVIEW_SCHEMA, instructions, reviewPrompt(mode, repliesOnly)));
    } else {
      const revised = readRevision(await invoke("review", REVISION_SCHEMA, `${instructions}\n${REVISION_RULES}`, revisionPrompt(run.personNote ?? "")));
      read = revised?.answer ?? null;
      reply = revised?.reply ?? null;
    }
    if (read === null) throw new Stop("failed", "answer_unreadable", { pass: "review" });
    const known = onlyKnownThreads(read, new Set(mode === "rereview" ? threads.mine.map((thread) => thread.id) : []));

    const drafts = items(known);
    const anchors = drafts.map((comment) => anchorProblem(comment, space, provider.features.inlineOutsideDiff));
    const mayRequestChanges = drafts.length > 0 || known.threads.some((thread) => thread.status !== "fixed");
    const checkText = reviewText && mayRequestChanges && known.summary.trim() !== "";
    let checks = null;
    if (drafts.some((_comment, index) => anchors[index] === null) || checkText) {
      if (!("verify" in run.outputs)) {
        const fresh = await provider.getPullRequest(item.repository, item.number);
        if (fresh === null || fresh.state !== "open") throw new Stop("skipped", "pr_not_open");
        ensureSlot(fresh, item, connection.identityRef);
      }
      checks = readChecks(await invoke("verify", VERIFY_SCHEMA, VERIFY_INSTRUCTIONS, verifyPrompt(drafts, checkText ? known.summary : null)));
      if (checks === null) throw new Stop("failed", "answer_unreadable", { pass: "verify" });
    }

    const judged = judge(drafts, anchors, checks);
    const answer = { ...known, threads: settleThreads(known.threads, judged) };
    const missing = missingReplies(answer, answeredByOthers(threads.mine));
    if (missing.length > 0) note("decide", "missing_reply", missing.join(", "));
    const textCheck = checkText ? checks?.find((check) => check.index === drafts.length) : undefined;
    const summary = textCheck?.outcome === "fix" && textCheck.body !== null ? textCheck.body : answer.summary;
    const decision = decide(answer, judged);
    saveComments(db, runId, judged);
    updateRun(db, runId, { threads: answer.threads, agentReply: reply, summary, reason: answer.reason });
    if (answer.verdict === "unclear" && decision === "approve") throw new Stop("failed", "review_unclear", { reason: answer.reason });
    if (reviewText && decision === "request_changes" && (summary.trim() === "" || textCheck === undefined || textCheck.outcome === "drop")) {
      note("decide", "review_text_missing", textCheck?.reason ?? null);
      throw new Stop("failed", "review_text_missing");
    }
    note("decide", decision, `${judged.filter((comment) => comment.status !== "dropped").length} of ${judged.length} comments stand`);

    if (!run.rehearsal && parent === null) {
      const standing = runComments(db, runId).filter((comment) => comment.status !== "dropped");
      await act({
        db,
        runId,
        provider,
        dependencies,
        note,
        item,
        identityRef: connection.identityRef,
        mirror: { refresh: () => (dependencies.mirror ?? ensureMirror)(dependencies.dataDir, { connectionId: connection.id, repository: item.repository }, provider.cloneUrl(item.repository), { env: basicAuthEnv(credentials.username, credentials.token) }) },
        head,
        decision,
        summary,
        toPost: decision === "approve" ? standing.filter((comment) => comment.inReplyTo !== null) : standing,
      });
      updateRun(db, runId, { appliedAt: now() });
    }

    updateRun(db, runId, {
      status: "done",
      decision,
      summary,
      reason: answer.reason,
      costUsd: cost,
      finishedAt: now(),
    });
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop("failed", "unexpected", { detail: error instanceof Error ? error.message : String(error) });
    if (stop.status === "paused") {
      updateRun(db, runId, { status: "queued", pausedAt: now(), costUsd: cost });
      note("prepare", "paused");
    } else {
      updateRun(db, runId, { status: stop.status, error: stop.message, failure: stop.failure, costUsd: cost, finishedAt: now() });
    }
  } finally {
    await workspace?.dispose().catch(() => undefined);
    dependencies.onChange?.();
  }
}

type Action = {
  db: Database;
  runId: number;
  provider: Provider;
  dependencies: CycleDependencies;
  note: (pass: Pass, kind: string, detail?: string | null) => void;
  item: QueueItem;
  identityRef: string;
  mirror: { refresh: () => Promise<string> };
  head: string;
  decision: "request_changes" | "approve";
  summary: string;
  toPost: RunComment[];
};

async function act(action: Action): Promise<void> {
  const { db, provider, note, item, head, decision } = action;
  const at = (): string => new Date().toISOString();

  const fresh = await provider.getPullRequest(item.repository, item.number);
  if (fresh === null || fresh.state !== "open") throw new Stop("skipped", "closed_during_review");
  ensureSlot(fresh, item, action.identityRef);
  if (!sameCommit(fresh.head, head)) throw new Stop("stale", "commits_during_review");

  const toPost = action.toPost;
  const verdict = decision === "approve" ? "approved" : "changes_requested";
  const result = await provider.submitReview(item.repository, item.number, {
    head,
    comments: toPost.map((comment) => ({ path: comment.path, line: comment.line, body: comment.body, inReplyTo: comment.inReplyTo })),
    verdict,
    body: provider.features.requestChangesBody && decision === "request_changes" && action.summary !== "" ? action.summary : null,
  });

  let posted = 0;
  let postedReplies = 0;
  toPost.forEach((comment, index) => {
    const outcome = result.comments[index];
    if (outcome?.externalId != null) {
      posted++;
      if (comment.inReplyTo !== null) postedReplies++;
      markComment(db, comment.id, "posted", outcome.externalId, null);
      if (comment.inReplyTo === null) recordPostedComment(db, item.repositoryId, item.number, { ...comment, externalId: outcome.externalId }, at());
    } else {
      markComment(db, comment.id, "failed", null, outcome?.error ?? "not posted");
    }
  });
  if (toPost.length > 0) {
    writeEvent(db, item.repositoryId, item.number, "commented", at(), JSON.stringify({ comments: posted - postedReplies, replies: postedReplies }), "reviewer_agent");
    note("decide", "posted", `${posted} of ${toPost.length} comments`);
  }

  if (result.verdictError !== null) throw new Stop("failed", "verdict_not_applied", { detail: result.verdictError });
  recordReview(db, item.repositoryId, item.number, head, verdict, at());
  writeEvent(db, item.repositoryId, item.number, decision, at(), JSON.stringify({ head: head.slice(0, 8) }), "reviewer_agent");
  note("decide", verdict);
  if (posted < toPost.length) throw new Stop("failed", "comments_not_posted", { count: toPost.length - posted });

  if (decision === "approve" && item.policies.mergeAfterApproval) await mergeIfAllowed(action);
}

async function mergeIfAllowed(action: Action): Promise<void> {
  const { db, provider, note, item, head } = action;
  const held = (why: string): void => note("decide", "merge_held", why);

  const mirror = await action.mirror.refresh();
  const recheck = await (action.dependencies.merge ?? checkMerge)(mirror, `refs/heads/${item.targetBranch}`, head);
  if (recheck.conflict !== "clean") return held("the target branch moved and the merge check is not clean");

  const current = await provider.getPullRequest(item.repository, item.number);
  if (current === null || !sameCommit(current.head, head)) return held("the pull request changed before merging");
  const approvals = countApprovals(
    current.reviewers.map((reviewer) => ({ userRef: reviewer.user.ref, verdict: reviewer.verdict })),
    current.author.ref,
    action.identityRef,
    "approved",
  );
  if (approvals < item.policies.minApprovals) return held(`it needs ${item.policies.minApprovals} approvals and has ${approvals}`);

  try {
    await provider.merge(item.repository, item.number, { strategy: item.policies.mergeStrategy, head });
  } catch (error) {
    if (error instanceof ProviderError && error.status < 500) return held(`the provider refused: ${error.message}`);
    throw error;
  }
  const mergedAt = new Date().toISOString();
  recordMerged(db, item.repositoryId, item.number, mergedAt);
  writeEvent(db, item.repositoryId, item.number, "merged", mergedAt, JSON.stringify({ strategy: item.policies.mergeStrategy }), "reviewer_agent");
  note("decide", "merged");
}

function ensureSlot(pullRequest: PullRequest, item: QueueItem, identityRef: string): void {
  const taken = slotTakenBy({
    identityRef,
    authorRef: pullRequest.author.ref,
    myVerdict: item.myVerdict,
    policies: item.policies,
    reviewers: pullRequest.reviewers.map((reviewer) => ({
      userRef: reviewer.user.ref,
      name: reviewer.user.name,
      verdict: reviewer.verdict,
      participatedAt: reviewer.updatedAt,
    })),
  });
  if (taken !== null) throw new Stop("skipped", "slot_taken", { reviewer: taken });
}

function previousAnswer(db: Database, parent: RunRow): Record<string, unknown> {
  const comments = runComments(db, parent.id);
  return {
    summary: parent.summary,
    decision: parent.decision,
    reason: parent.reason,
    comments: comments
      .filter((comment) => comment.inReplyTo === null)
      .map((comment) => ({
        path: comment.path,
        line: comment.line,
        body: comment.body,
        doubt: comment.doubt ?? null,
        evidence: comment.evidence,
        dropped: comment.status === "dropped" ? comment.note ?? true : false,
      })),
    threads: parent.threads.map((thread) => ({
      ...thread,
      reply: comments.find((comment) => comment.inReplyTo === thread.id)?.body ?? thread.reply,
    })),
  };
}

export class PublishError extends Error {
  readonly status: 404 | 409 | 502;
  readonly failure: Failure;
  constructor(status: 404 | 409 | 502, code: FailureCode, params: FailureParams = {}) {
    const failure = { code, params };
    super(failureMessage(failure));
    this.status = status;
    this.failure = failure;
  }
}

export async function publishRun(db: Database, runId: number, dependencies: CycleDependencies): Promise<void> {
  const run = getRun(db, runId);
  if (run === null) throw new PublishError(404, "unknown_run");
  if (!publishable(run)) throw new PublishError(409, "not_publishable");

  const standing = runComments(db, runId).filter((comment) => comment.status !== "dropped");
  if (run.status === "needs_you" && standing.some((comment) => comment.choice === "pending")) {
    throw new PublishError(409, "decide_every_comment");
  }
  const approved = standing.filter((comment) => comment.choice !== "rejected");
  const decision = publishDecision(approved, run.threads);

  const item = listQueue(db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
  if (item === undefined) throw new PublishError(409, "pr_not_open");
  const connection = listConnections(db).find((candidate) => candidate.id === item.connectionId);
  const token = getConnectionToken(db, item.connectionId);
  if (connection === undefined || token === null) throw new PublishError(404, "unknown_connection");
  const provider = (dependencies.providerFactory ?? createProvider)(connection, token);
  if (provider.features.requestChangesBody && decision === "request_changes" && (run.summary ?? "").trim() === "") {
    throw new PublishError(409, "review_text_required");
  }
  const credentials = provider.gitCredentials();
  const note = (pass: Pass, kind: string, detail: string | null = null): void => {
    addRunEvent(db, runId, pass, kind, detail, new Date().toISOString());
    dependencies.onChange?.();
  };

  try {
    await act({
      db,
      runId,
      provider,
      dependencies,
      note,
      item,
      identityRef: connection.identityRef,
      mirror: {
        refresh: () =>
          (dependencies.mirror ?? ensureMirror)(
            dependencies.dataDir,
            { connectionId: connection.id, repository: item.repository },
            provider.cloneUrl(item.repository),
            { env: basicAuthEnv(credentials.username, credentials.token) },
          ),
      },
      head: run.head!,
      decision,
      summary: run.summary ?? "",
      toPost: approved,
    });
  } catch (error) {
    if (error instanceof Stop) {
      if (error.status === "skipped") {
        updateRun(db, runId, { status: "skipped", error: error.message, failure: error.failure, finishedAt: new Date().toISOString() });
        note("decide", "expired", error.failure.code);
      }
      throw new PublishError(409, error.failure.code, error.failure.params);
    }
    throw new PublishError(502, "unexpected", { detail: error instanceof Error ? error.message : String(error) });
  } finally {
    dependencies.onChange?.();
  }
  updateRun(db, runId, { appliedAt: new Date().toISOString(), status: "done", decision });
  note("decide", "published", decision);
}

const RESUME_PROMPT = "You were paused. Continue exactly where you stopped and give your final answer in the required structure.";

function relative(target: string, root: string): string {
  const normalizedTarget = target.replaceAll("\\", "/");
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
  return normalizedTarget.startsWith(`${normalizedRoot}/`) ? normalizedTarget.slice(normalizedRoot.length + 1) : target;
}
