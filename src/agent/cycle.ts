import { randomUUID } from "node:crypto";

import type { Database } from "../db/database.ts";
import { getConnectionToken, listConnections, listQueue } from "../db/store.ts";
import { basicAuthEnv } from "../git/git.ts";
import { checkMerge } from "../git/mergeCheck.ts";
import { ensureMirror, resolveRef } from "../git/mirror.ts";
import { createProvider } from "../providers/factory.ts";
import { instructionsFor } from "../rules/store.ts";
import { cleanEnvironment } from "./binary.ts";
import { checkAgent } from "./check.ts";
import { buildArguments } from "./invocation.ts";
import { effortFor, readCatalog, readiness } from "./models.ts";
import { reviewInstructions, reviewPrompt, VERIFY_INSTRUCTIONS, verifyPrompt } from "./prompts.ts";
import {
  anchorProblem,
  decide,
  judge,
  readChecks,
  readReview,
  REVIEW_SCHEMA,
  VERIFY_SCHEMA,
  type Mode,
} from "./review.ts";
import { runAgent, type RunOptions, type RunOutcome } from "./runner.ts";
import { addRunEvent, getRun, saveComments, updateRun, type Pass, type RunStatus } from "./runs.ts";
import { readAgentSettings } from "./settings.ts";
import type { AgentEvent } from "./stream.ts";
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
  readonly status: RunStatus;
  constructor(status: RunStatus, message: string) {
    super(message);
    this.status = status;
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
  updateRun(db, runId, { status: "running", startedAt: now() });
  dependencies.onChange?.();

  let workspace: Workspace | null = null;
  let cost = 0;
  try {
    const item = listQueue(db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
    if (item === undefined) throw new Stop("skipped", "the pull request is no longer open");
    if (item.classification.state !== "awaiting_review") {
      throw new Stop("skipped", `the pull request is not waiting for review (${item.classification.rule})`);
    }

    const settings = readAgentSettings(db);
    if (!settings.rehearsal) throw new Stop("failed", "posting is not built yet; switch Rehearsal back on");

    const catalog = readCatalog(db);
    const unready = readiness(settings, catalog);
    if (unready.length > 0) throw new Stop("failed", `the agent's ${unready.includes("model_unavailable") ? "model" : "effort"} is not available`);

    const check = await (dependencies.check ?? checkAgent)(settings.binary);
    const blocking = check.problems.filter((problem) => problem !== "login_expiring");
    if (check.binary === null || blocking.length > 0) throw new Stop("failed", `Claude Code is not ready: ${blocking.join(", ") || "not found"}`);

    const connection = listConnections(db).find((candidate) => candidate.id === item.connectionId);
    const token = getConnectionToken(db, item.connectionId);
    if (connection === undefined || token === null) throw new Stop("failed", "unknown connection");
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
    if (detail === null || detail.pullRequest.state !== "open") throw new Stop("skipped", "the pull request is no longer open");
    const head = await (dependencies.head ?? resolveRef)(mirror, detail.pullRequest.head);
    if (head === null) throw new Stop("failed", "the head commit is not in the mirror yet; refresh and try again");

    const merge = await (dependencies.merge ?? checkMerge)(mirror, `refs/heads/${item.targetBranch}`, head);
    if (merge.conflict === "conflict") throw new Stop("skipped", "it conflicts with its target branch");

    const mode: Mode = item.myVerdict === "changes_requested" ? "rereview" : "review";
    updateRun(db, runId, { head, mode });
    note("prepare", "checkout", head.slice(0, 12));

    const previous: PreviousReview | null =
      mode === "review"
        ? null
        : {
            reviewedHead: item.reviewedHead,
            comments: detail.comments
              .filter((comment) => comment.parentId === null && comment.author.ref === connection.identityRef)
              .map((comment) => ({ path: comment.inline?.path ?? null, line: comment.inline?.to ?? null, body: comment.body })),
          };

    workspace = await (dependencies.prepare ?? prepareWorkspace)({
      dataDir: dependencies.dataDir,
      connectionId: connection.id,
      repository: item.repository,
      mirror,
      head,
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
    });
    const space = workspace;

    const invoke = async (pass: Pass, schema: object, instructions: string, prompt: string): Promise<unknown> => {
      const { command, leading } = (dependencies.command ?? ((binary) => ({ command: binary, leading: [] })))(check.binary!.path);
      const args = buildArguments({
        model: settings.model,
        effort: effortFor(settings, catalog),
        sessionId: randomUUID(),
        schema,
        instructions,
        directories: [space.context],
      });
      const outcome = await (dependencies.run ?? runAgent)({
        command,
        args: [...leading, ...args],
        cwd: space.checkout,
        env: cleanEnvironment(process.env),
        prompt,
        timeoutMs: settings.timeoutMinutes * 60_000,
        signal,
        onEvent: (event) => record(pass, event, space.checkout),
      });
      cost += outcome.result?.costUsd ?? 0;
      if (outcome.status === "stopped") throw new Stop("cancelled", "stopped");
      if (outcome.status !== "done") throw new Stop("failed", `${pass}: ${outcome.error ?? outcome.status}`);
      return outcome.result?.structured ?? null;
    };

    const record = (pass: Pass, event: AgentEvent, root: string): void => {
      if (event.kind === "init") {
        updateRun(db, runId, { model: event.model });
        note(pass, "started", event.model);
      } else if (event.kind === "tool" && event.name !== "StructuredOutput") {
        note(pass, event.name, event.target === null ? null : relative(event.target, root));
      } else if (event.kind === "text") {
        note(pass, "thinking", event.text.trim().slice(0, 300));
      }
    };

    const answer = readReview(
      await invoke("review", REVIEW_SCHEMA, reviewInstructions(mode, instructionsFor(db, item.repositoryId)), reviewPrompt(mode)),
    );
    if (answer === null) throw new Stop("failed", "the review answer could not be read");

    const anchors = answer.comments.map((comment) => anchorProblem(comment, space));
    let checks = null;
    if (answer.comments.some((_comment, index) => anchors[index] === null)) {
      checks = readChecks(await invoke("verify", VERIFY_SCHEMA, VERIFY_INSTRUCTIONS, verifyPrompt(answer.comments)));
      if (checks === null) throw new Stop("failed", "the second pass answer could not be read");
    }

    const judged = judge(answer.comments, anchors, checks);
    const decision = decide(answer, judged);
    saveComments(db, runId, judged);
    note("decide", decision, `${judged.filter((comment) => comment.status !== "dropped").length} of ${judged.length} comments stand`);

    updateRun(db, runId, {
      status: decision === "needs_you" ? "needs_you" : "done",
      decision,
      summary: answer.summary,
      reason: answer.reason,
      costUsd: cost,
      finishedAt: now(),
    });
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop("failed", error instanceof Error ? error.message : String(error));
    updateRun(db, runId, { status: stop.status, error: stop.message, costUsd: cost, finishedAt: now() });
  } finally {
    await workspace?.dispose().catch(() => undefined);
    dependencies.onChange?.();
  }
}

function relative(target: string, root: string): string {
  const normalizedTarget = target.replaceAll("\\", "/");
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
  return normalizedTarget.startsWith(`${normalizedRoot}/`) ? normalizedTarget.slice(normalizedRoot.length + 1) : target;
}
