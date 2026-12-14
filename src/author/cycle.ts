import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanEnvironment } from "../agent/binary.ts";
import { checkAgent } from "../agent/check.ts";
import { buildArguments, type Profile } from "../agent/invocation.ts";
import { effortFor, readCatalog, readiness } from "../agent/models.ts";
import { runAgent, type RunOptions, type RunOutcome } from "../agent/runner.ts";
import { readAgentSettings } from "../agent/settings.ts";
import type { AgentEvent } from "../agent/stream.ts";
import type { Database } from "../db/database.ts";
import { getConnectionToken, listConnections, listQueue, type QueueItem } from "../db/store.ts";
import { agentGit, agentRunGit, checkoutBranch, clonePaths, ensureAgentClone, writeIdentity, type AgentClone } from "../environment/clone.ts";
import { composeProblems, dockerEnvironment, environmentDirectory, projectName, resolveCompose, writeComposeFile, type Compose } from "../environment/compose.ts";
import { composeDown, dockerProblem, markPrepared, preparedAt, runInService, runSuite, type ServiceRun, type SuiteResult } from "../environment/docker.ts";
import { regressions } from "../environment/junit.ts";
import { getEnvironment, type AgentEnvironment } from "../environment/store.ts";
import { sameCommit } from "../git/commit.ts";
import { basicAuthEnv } from "../git/git.ts";
import { createProvider } from "../providers/factory.ts";
import type { Provider } from "../providers/types.ts";
import { writeEvent } from "../service/records.ts";
import { failureMessage, type Failure, type FailureCode, type FailureParams } from "../shared/failures.ts";
import { recordUsage, recordWindows } from "../service/usage.ts";
import {
  ADDRESS_PROMPT,
  addressInstructions,
  AUTHOR_FILES,
  AUTHOR_SCHEMA,
  CONFLICT_PROMPT,
  conflictInstructions,
  FIX_PROMPT,
  openThreads,
  readAuthorAnswer,
  readReplyChecks,
  VERIFY_FILES,
  VERIFY_REPLIES_INSTRUCTIONS,
  VERIFY_REPLIES_PROMPT,
  VERIFY_REPLIES_SCHEMA,
  type AuthorAnswer,
} from "./prompts.ts";
import {
  addAuthorEvent,
  discardOtherAuthorRuns,
  getAuthorRun,
  markReply,
  NOTHING_TO_DO,
  runReplies,
  saveReplies,
  updateAuthorRun,
  type AuthorPass,
  type AuthorReply,
  type AuthorRun,
  type AuthorStatus,
  type CommitRecord,
  type SuiteRecord,
} from "./runs.ts";
import { TEST_CONFIG_VARIABLE, type TestServerConfig } from "./testServer.ts";

export type DockerPort = {
  problem: () => Promise<string | null>;
  resolve: typeof resolveCompose;
  suite: typeof runSuite;
  service: typeof runInService;
  down: typeof composeDown;
};

export type AuthorDependencies = {
  dataDir: string;
  providerFactory?: typeof createProvider;
  check?: typeof checkAgent;
  run?: (options: RunOptions) => Promise<RunOutcome>;
  docker?: Partial<DockerPort>;
  testServer?: { command: string; args: string[] };
  command?: (binary: string) => { command: string; leading: string[] };
  onChange?: () => void;
};

const MAX_FIX_ROUNDS = 2;
const MARKER = /^(<{7}|={7}|>{7})( |$)/m;

class Stop extends Error {
  readonly status: AuthorStatus | "paused";
  readonly failure: Failure;
  constructor(status: AuthorStatus | "paused", code: FailureCode, params: FailureParams = {}) {
    const failure = { code, params };
    super(failureMessage(failure));
    this.status = status;
    this.failure = failure;
  }
}

const defaultTestServer = (): { command: string; args: string[] } => ({
  command: process.execPath,
  args: [fileURLToPath(new URL("./testServer.ts", import.meta.url))],
});

function docker(dependencies: AuthorDependencies): DockerPort {
  return {
    problem: dependencies.docker?.problem ?? (() => dockerProblem()),
    resolve: dependencies.docker?.resolve ?? resolveCompose,
    suite: dependencies.docker?.suite ?? runSuite,
    service: dependencies.docker?.service ?? runInService,
    down: dependencies.docker?.down ?? composeDown,
  };
}

const record = (result: SuiteResult): SuiteRecord => ({
  code: result.code,
  timedOut: result.timedOut,
  failing: result.junit?.failing ?? null,
  total: result.junit?.total ?? null,
  output: result.output.slice(-4000),
});

export async function authorCycle(db: Database, runId: number, dependencies: AuthorDependencies, signal: AbortSignal): Promise<void> {
  const now = (): string => new Date().toISOString();
  const note = (pass: AuthorPass, kind: string, detail: string | null = null): void => {
    addAuthorEvent(db, runId, pass, kind, detail, now());
    dependencies.onChange?.();
  };

  const run = getAuthorRun(db, runId);
  if (run === null) return;
  const restarted = Object.keys(run.sessions).length > 0 || Object.keys(run.outputs).length > 0;
  if (!restarted) discardOtherAuthorRuns(db, run);
  run.sessions = {};
  run.outputs = {};
  updateAuthorRun(db, runId, { status: "running", startedAt: run.startedAt ?? now(), pausedAt: null, sessions: {}, outputs: {} });
  if (restarted) note("prepare", "restarted");

  const ports = docker(dependencies);
  let compose: Compose | null = null;
  let context: string | null = null;
  let cost = run.costUsd ?? 0;
  try {
    const item = listQueue(db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
    if (item === undefined) throw new Stop("unable", "pr_not_open");
    if (item.classification.state !== "mine") throw new Stop("unable", "not_mine");
    if (item.draft) throw new Stop("unable", "draft");
    if (item.fork) throw new Stop("unable", "fork");

    const settings = readAgentSettings(db);
    const environment = getEnvironment(db, item.repositoryId);
    if (environment === null) throw new Stop("unable", "no_environment");
    const identity = { name: environment.commitName ?? "", email: environment.commitEmail ?? "" };
    if (identity.name === "" || identity.email === "") throw new Stop("unable", "no_commit_identity");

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

    const unavailable = await ports.problem();
    if (unavailable !== null) throw new Stop("unable", "docker_unavailable", { detail: unavailable });

    const clone = clonePaths(dependencies.dataDir, connection.id, item.repository);
    const directory = environmentDirectory(dependencies.dataDir, connection.id, item.repository);
    compose = { project: projectName(connection.id, item.repositoryId), file: writeComposeFile(directory, "compose.yml", environment.compose), checkout: clone.work };
    const resolved = await ports.resolve(compose);
    const problems = resolved.error !== null ? [resolved.error] : composeProblems(environment.compose, resolved.config, compose, environment.service);
    if (problems.length > 0) throw new Stop("unable", "environment_checks", { problems: problems.join("; ") });

    const credentials = provider.gitCredentials();
    const auth = basicAuthEnv(credentials.username, credentials.token);
    note("prepare", "fetching");
    writeIdentity(clone, identity);
    await ensureAgentClone(clone, provider.cloneUrl(item.repository), auth);
    writeIdentity(clone, identity);

    const detail = await provider.pullRequestDetail(item.repository, item.number);
    if (detail === null || detail.pullRequest.state !== "open") throw new Stop("unable", "pr_not_open");
    const branch = detail.pullRequest.sourceBranch;
    const start = await checkoutBranch(clone, branch, auth);
    updateAuthorRun(db, runId, { startHead: start, branch });
    note("prepare", "checkout", `${branch} @ ${start.slice(0, 12)}`);

    const target = `refs/remotes/origin/${item.targetBranch}`;
    const behind = Number((await agentGit(clone, ["rev-list", "--count", `HEAD..${target}`], auth)).trim());
    const threads = openThreads(detail.comments, connection.identityRef);
    if (behind === 0 && threads.length === 0) {
      note("decide", "nothing_to_do");
      updateAuthorRun(db, runId, { status: "done", summary: "Up to date with its base and no open threads.", reason: NOTHING_TO_DO, resultHead: start, costUsd: cost, finishedAt: now() });
      return;
    }

    context = join(dependencies.dataDir, "author-runs", String(runId));
    mkdirSync(context, { recursive: true });
    const recent = await agentGit(clone, ["log", "-15", "--format=%s"], auth);
    writeFileSync(join(context, AUTHOR_FILES.pullRequest), JSON.stringify(pullRequestFile(item, detail.description), null, 2));
    writeFileSync(join(context, AUTHOR_FILES.threads), JSON.stringify(threads, null, 2));
    writeFileSync(join(context, AUTHOR_FILES.commits), recent);

    const merge = behind > 0 ? await agentRunGit(clone, ["merge", "--no-ff", "--no-edit", target], auth) : null;
    const conflicted =
      merge !== null && merge.code !== 0 ? (await agentGit(clone, ["diff", "--name-only", "--diff-filter=U"], auth)).split("\n").filter((file) => file !== "") : [];
    if (merge !== null && merge.code !== 0 && conflicted.length === 0) throw new Stop("failed", "base_merge_failed", { detail: merge.stderr.trim().split("\n")[0] ?? "" });
    updateAuthorRun(db, runId, { work: { mergedBase: behind > 0, conflict: conflicted.length > 0, threads: threads.length } });
    if (merge !== null && merge.code === 0) note("prepare", "merged_base", `${behind} commits`);

    const contextDirectory = context;
    const suiteOptions = { timeoutMs: settings.testTimeoutMinutes * 60_000, signal };
    const runBaseline = async (): Promise<SuiteResult> => {
      note("tests", "baseline");
      const result = await ports.suite(environment, compose!, suiteOptions);
      if (result.stopped) throw new Stop("cancelled", "stopped");
      if (result.timedOut) throw new Stop("unable", "baseline_timeout");
      if (result.junit === null && result.code !== 0) throw new Stop("unable", "baseline_failing_without_junit");
      updateAuthorRun(db, runId, { baseline: record(result) });
      note("tests", "baseline_done", result.junit === null ? "passing" : `${result.junit.failing.length} already failing of ${result.junit.total}`);
      writeFileSync(join(contextDirectory, AUTHOR_FILES.baseline), (result.junit?.failing ?? []).join("\n"));
      return result;
    };
    const baselineAtStart = async (): Promise<SuiteResult> => {
      const current = (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim();
      await agentGit(clone, ["checkout", "--quiet", "--detach", start], auth);
      try {
        return await runBaseline();
      } finally {
        await agentGit(clone, ["checkout", "--quiet", "--force", "-B", branch, current], auth);
      }
    };

    const agentWork = conflicted.length > 0 || threads.length > 0;
    let baseline: SuiteResult | null = null;
    if (conflicted.length > 0) {
      await agentGit(clone, ["merge", "--abort"], auth);
      await prepare(environment, compose, clone, start, settings.testTimeoutMinutes, ports, signal, note);
      baseline = await runBaseline();
      const again = await agentRunGit(clone, ["merge", "--no-ff", "--no-edit", target], auth);
      if (again.code === 0) note("prepare", "merged_base", `${behind} commits`);
    } else if (agentWork) {
      await prepare(environment, compose, clone, (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim(), settings.testTimeoutMinutes, ports, signal, note);
    }
    const beforeAgent = (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim();

    const testServer = dependencies.testServer ?? defaultTestServer();
    const serverConfig: TestServerConfig = {
      project: compose.project,
      file: compose.file,
      checkout: compose.checkout,
      service: environment.service,
      testCommand: environment.testCommand,
      focusedCommand: environment.focusedCommand,
      junitPath: environment.junitPath,
      timeoutMs: settings.testTimeoutMinutes * 60_000,
    };
    const { command, leading } = (dependencies.command ?? ((binary) => ({ command: binary, leading: [] })))(check.binary.path);
    const contextDir = context;
    const invoke = async (pass: AuthorPass, profile: Profile, schema: object, instructions: string, prompt: string, resume = false): Promise<unknown> => {
      const earlier = run.sessions[pass];
      const sessionId = resume && earlier !== undefined ? earlier : randomUUID();
      run.sessions[pass] = sessionId;
      updateAuthorRun(db, runId, { sessions: run.sessions });
      const args = buildArguments({
        model: settings.model,
        effort: effortFor(settings, catalog),
        sessionId,
        resume: resume && earlier !== undefined,
        schema,
        instructions,
        directories: [contextDir],
        profile,
        ...(profile === "author"
          ? {
              testServer: {
                command: testServer.command,
                args: testServer.args,
                env: { ...dockerEnvironment(process.env, clone.work), [TEST_CONFIG_VARIABLE]: JSON.stringify(serverConfig) },
              },
            }
          : {}),
      });
      const outcome = await (dependencies.run ?? runAgent)({
        command,
        args: [...leading, ...args],
        cwd: clone.work,
        env: cleanEnvironment(process.env),
        prompt,
        timeoutMs: settings.authorTimeoutMinutes * 60_000,
        signal,
        profile,
        onEvent: (event) => recordEvent(pass, event),
      });
      cost += outcome.result?.costUsd ?? 0;
      recordUsage(db, { agent: "author", runId, repository: item.repository, number: item.number, pass }, outcome.result?.models ?? [], now());
      if (outcome.status === "paused") throw new Stop("paused", "paused");
      if (outcome.status === "stopped") throw new Stop("cancelled", "stopped");
      if (outcome.status !== "done") throw new Stop("failed", "agent_failed", { pass, detail: outcome.error ?? outcome.status });
      run.outputs[pass] = outcome.result?.structured ?? null;
      updateAuthorRun(db, runId, { outputs: run.outputs });
      return outcome.result?.structured ?? null;
    };
    const recordEvent = (pass: AuthorPass, event: AgentEvent): void => {
      if (event.kind === "limits") {
        recordWindows(db, event, now());
      } else if (event.kind === "init") {
        updateAuthorRun(db, runId, { model: event.model });
        note(pass, "started", event.model);
      } else if (event.kind === "tool" && event.name !== "StructuredOutput") {
        note(pass, event.name.replace(/^mcp__prr__/, ""), event.target === null ? null : relative(event.target, clone.work));
      } else if (event.kind === "text") {
        note(pass, "thinking", event.text.trim().slice(0, 300));
      }
    };

    let lastPass: AuthorPass | null = null;
    let summary = "";
    if (conflicted.length > 0) {
      writeFileSync(join(context, AUTHOR_FILES.conflicts), JSON.stringify(conflicted, null, 2));
      note("conflict", "conflicted", conflicted.join(", "));
      const answer = readAuthorAnswer(await invoke("conflict", "author", AUTHOR_SCHEMA, conflictInstructions(environment.instructions), CONFLICT_PROMPT));
      if (answer === null) throw new Stop("failed", "answer_unreadable", { pass: "conflict" });
      const left = conflicted.filter((file) => existsSync(join(clone.work, file)) && MARKER.test(readFileSync(join(clone.work, file), "utf8")));
      if (left.length > 0) throw new Stop("unable", "markers_remain", { files: left.join(", ") });
      await agentGit(clone, ["add", "-A"], auth);
      await agentGit(clone, ["commit", "--quiet", "--no-edit"], auth);
      note("conflict", "resolved", answer.summary.slice(0, 300));
      summary = answer.summary;
      lastPass = "conflict";
    }

    let answer: AuthorAnswer | null = null;
    if (threads.length > 0) {
      answer = readAuthorAnswer(await invoke("address", "author", AUTHOR_SCHEMA, addressInstructions(environment.instructions), ADDRESS_PROMPT));
      if (answer === null) throw new Stop("failed", "answer_unreadable", { pass: "address" });
      const made = await commitGroups(clone, auth, answer.commits, "Address review comments");
      note("address", "committed", made === 0 ? "no code changes" : `${made} commits`);
      summary = [summary, answer.summary].filter((part) => part !== "").join("\n\n");
      lastPass = "address";
    }

    const changed = (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim();
    const runFullSuite = async (pass: AuthorPass): Promise<boolean> => {
      let fixed = false;
      for (let round = 0; ; round++) {
        note("tests", "suite", round === 0 ? null : `after fix ${round}`);
        const final = await ports.suite(environment, compose!, suiteOptions);
        if (final.stopped) throw new Stop("cancelled", "stopped");
        updateAuthorRun(db, runId, { final: record(final) });
        const clean = !final.timedOut && final.code === 0 && (final.junit?.failing.length ?? 0) === 0;
        if (!clean && baseline === null) baseline = await baselineAtStart();
        const broken = clean ? [] : newFailures(baseline!, final);
        if (broken.length === 0) {
          note("tests", "suite_passed");
          return fixed;
        }
        note("tests", "suite_failed", broken.slice(0, 20).join(", "));
        if (round >= MAX_FIX_ROUNDS) throw new Stop("unable", "suite_still_fails", { rounds: MAX_FIX_ROUNDS, tests: broken.slice(0, 10).join(", ") });
        const fix = readAuthorAnswer(
          await invoke(pass, "author", AUTHOR_SCHEMA, pass === "conflict" ? conflictInstructions(environment.instructions) : addressInstructions(environment.instructions), FIX_PROMPT(broken.join("\n") + `\n\n${final.output.slice(-3000)}`), true),
        );
        if ((await commitGroups(clone, auth, fix?.commits ?? [], "Fix the tests")) > 0) fixed = true;
      }
    };

    const known = new Map(threads.map((thread) => [thread.id, thread]));
    let replies = (answer?.threads ?? [])
      .filter((reply) => known.has(reply.threadId) && reply.reply !== "")
      .map((reply) => ({
        threadId: reply.threadId,
        path: known.get(reply.threadId)!.path,
        line: known.get(reply.threadId)!.line,
        outcome: reply.outcome,
        body: reply.reply,
        status: "draft" as AuthorReply["status"],
        note: null as string | null,
      }));
    const drafts = replies;
    const verifyReplies = async (): Promise<boolean> => {
      writeFileSync(join(contextDirectory, VERIFY_FILES.replies), JSON.stringify(drafts.map((reply, index) => ({ index, thread: known.get(reply.threadId), outcome: reply.outcome, reply: reply.body })), null, 2));
      writeFileSync(join(contextDirectory, VERIFY_FILES.changes), await agentGit(clone, ["diff", `${start}..HEAD`], auth));
      writeFileSync(join(contextDirectory, VERIFY_FILES.ownChanges), await agentGit(clone, ["diff", `${beforeAgent}..HEAD`], auth));
      const verified = readReplyChecks(await invoke("verify", "review", VERIFY_REPLIES_SCHEMA, VERIFY_REPLIES_INSTRUCTIONS, VERIFY_REPLIES_PROMPT));
      if (verified === null) throw new Stop("failed", "answer_unreadable", { pass: "verify" });
      replies = drafts.map((reply, index) => {
        const verdict = verified.checks.find((candidate) => candidate.index === index);
        if (verdict?.outcome === "drop") return { ...reply, status: "dropped" as const, note: verdict.reason };
        if (verdict?.outcome === "fix" && verdict.body !== null && verdict.body.trim() !== "") return { ...reply, body: verdict.body.trim(), note: verdict.reason };
        return reply;
      });
      return verified.testsNeeded;
    };

    const agentChanged = changed !== beforeAgent;
    let verified = false;
    let suiteNeeded = conflicted.length > 0 || (agentChanged && answer?.testsNeeded !== false);
    if (!suiteNeeded && agentChanged) {
      if (drafts.length === 0) {
        suiteNeeded = true;
      } else {
        verified = true;
        suiteNeeded = await verifyReplies();
        note("tests", suiteNeeded ? "suite_wanted_by_check" : "suite_skipped", suiteNeeded ? null : "text only");
      }
    } else if (!agentChanged && agentWork) {
      note("tests", "suite_skipped", "no code changes");
    }
    if (suiteNeeded && lastPass !== null && (await runFullSuite(lastPass))) verified = false;
    if (drafts.length > 0 && !verified) await verifyReplies();

    const resultHead = (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim();
    const commits = await commitsSince(clone, auth, start);
    updateAuthorRun(db, runId, { resultHead, commits, summary });
    saveReplies(db, runId, replies);

    const needsYou = replies.some((reply) => reply.status !== "dropped" && reply.outcome !== "fixed");
    note("decide", needsYou ? "needs_you" : "ready", `${commits.length} commits, ${replies.filter((reply) => reply.status !== "dropped").length} replies`);

    if (!run.rehearsal && !needsYou) {
      const approved = runReplies(db, runId).filter((reply) => reply.status === "draft");
      await publish({ db, run: { ...getAuthorRun(db, runId)! }, provider, clone, auth, item, replies: approved, note });
      updateAuthorRun(db, runId, { appliedAt: now() });
    }
    updateAuthorRun(db, runId, { status: needsYou ? "needs_you" : "done", costUsd: cost, finishedAt: now(), reason: changed === start ? "no code changes" : null });
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop("failed", "unexpected", { detail: error instanceof Error ? error.message : String(error) });
    if (stop.status === "paused") {
      updateAuthorRun(db, runId, { status: "queued", pausedAt: now(), costUsd: cost });
      note("prepare", "paused");
    } else {
      updateAuthorRun(db, runId, { status: stop.status, error: stop.message, failure: stop.failure, costUsd: cost, finishedAt: now() });
      note("decide", stop.status, stop.message);
    }
  } finally {
    if (compose !== null) await ports.down(compose).catch(() => undefined);
    if (context !== null) rmSync(context, { recursive: true, force: true });
    dependencies.onChange?.();
  }
}

async function prepare(
  environment: AgentEnvironment,
  compose: Compose,
  clone: AgentClone,
  head: string,
  timeoutMinutes: number,
  ports: DockerPort,
  signal: AbortSignal,
  note: (pass: AuthorPass, kind: string, detail?: string | null) => void,
): Promise<void> {
  if (environment.setupCommand === null) return;
  const directory = join(clone.work, "..");
  const last = preparedAt(directory);
  let due = last === null;
  if (!due && environment.setupTriggers.length > 0) {
    const known = await agentRunGit(clone, ["cat-file", "-e", `${last}^{commit}`]);
    due = known.code !== 0 || (await agentGit(clone, ["diff", "--name-only", `${last}..${head}`, "--", ...environment.setupTriggers])).trim() !== "";
  }
  if (!due) return;
  note("tests", "preparing", environment.setupCommand);
  const result: ServiceRun = await ports.service(compose, environment.service, environment.setupCommand, [], { timeoutMs: timeoutMinutes * 60_000, signal });
  if (result.stopped) throw new Stop("cancelled", "stopped");
  if (result.timedOut) throw new Stop("unable", "setup_timeout", { command: environment.setupCommand });
  if (result.code !== 0) throw new Stop("unable", "setup_failed", { command: environment.setupCommand, code: result.code, output: result.output.slice(-500) });
  markPrepared(directory, head);
}

function newFailures(baseline: SuiteResult, final: SuiteResult): string[] {
  if (final.timedOut) return ["the suite timed out"];
  if (final.junit !== null && baseline.junit !== null) {
    const broken = regressions(baseline.junit.failing, final.junit.failing);
    return broken.length > 0 ? broken : final.code !== 0 && final.junit.failing.length === 0 ? [`exit code ${final.code}`] : [];
  }
  return final.code === 0 ? [] : [`exit code ${final.code}`];
}

export async function commitGroups(clone: AgentClone, auth: Record<string, string>, groups: { message: string; files: string[] }[], fallback: string): Promise<number> {
  const status = await agentGit(clone, ["status", "--porcelain=v1", "-uall"], auth);
  const changed = status
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => {
      const path = line.slice(3);
      return (path.includes(" -> ") ? path.split(" -> ")[1]! : path).replace(/^"|"$/g, "");
    });
  if (changed.length === 0) return 0;

  const normalise = (file: string): string => file.replaceAll("\\", "/").replace(/^\.\//, "");
  const wanted = new Set(changed.map(normalise));
  const seen = new Map<string, number>();
  groups.forEach((group) => group.files.forEach((file) => seen.set(normalise(file), (seen.get(normalise(file)) ?? 0) + 1)));
  const valid =
    groups.length > 0 && [...wanted].every((file) => seen.get(file) === 1) && [...seen.keys()].every((file) => wanted.has(file));

  if (!valid) {
    await agentGit(clone, ["add", "-A"], auth);
    await agentGit(clone, ["commit", "--quiet", "-m", groups.map((group) => group.message).join("\n\n") || fallback], auth);
    return 1;
  }
  for (const group of groups) {
    await agentGit(clone, ["add", "-A", "--", ...group.files.map(normalise)], auth);
    await agentGit(clone, ["commit", "--quiet", "-m", group.message], auth);
  }
  return groups.length;
}

async function commitsSince(clone: AgentClone, auth: Record<string, string>, start: string): Promise<CommitRecord[]> {
  const log = await agentGit(clone, ["log", "--reverse", "--format=%H%x09%s", `${start}..HEAD`], auth);
  return log
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha, ...message] = line.split("\t");
      return { sha: sha!, message: message.join("\t") };
    });
}

function pullRequestFile(item: QueueItem, description: string | null): Record<string, unknown> {
  return {
    number: item.number,
    title: item.title,
    sourceBranch: item.sourceBranch,
    targetBranch: item.targetBranch,
    description,
  };
}

type Publish = {
  db: Database;
  run: AuthorRun;
  provider: Provider;
  clone: AgentClone;
  auth: Record<string, string>;
  item: Pick<QueueItem, "repositoryId" | "number" | "repository">;
  replies: AuthorReply[];
  note: (pass: AuthorPass, kind: string, detail?: string | null) => void;
};

async function publish({ db, run, provider, clone, auth, item, replies, note }: Publish): Promise<void> {
  if (run.startHead === null || run.resultHead === null || run.branch === null) throw new Stop("failed", "nothing_to_publish");
  const fresh = await provider.getPullRequest(item.repository, item.number);
  if (fresh === null || fresh.state !== "open") throw new Stop("unable", "closed_nothing_pushed");
  if (!sameCommit(fresh.head, run.startHead)) throw new Stop("stale", "branch_moved");

  const at = (): string => new Date().toISOString();
  if (run.resultHead !== run.startHead) {
    await agentGit(clone, ["push", "--quiet", "origin", `${run.resultHead}:refs/heads/${run.branch}`], auth);
    const committedAt = (await agentGit(clone, ["log", "-1", "--format=%cI", run.resultHead], auth)).trim();
    db.prepare("UPDATE pull_request SET head = ?, head_committed_at = ? WHERE repository_id = ? AND number = ?").run(
      run.resultHead,
      committedAt === "" ? at() : committedAt,
      item.repositoryId,
      item.number,
    );
    if (run.commits.length > 0) {
      const authoredAt = (await agentGit(clone, ["log", "-1", "--no-merges", "--format=%cI", run.resultHead], auth)).trim();
      db.prepare("UPDATE pull_request SET authored_at = ? WHERE repository_id = ? AND number = ?").run(
        authoredAt === "" ? at() : authoredAt,
        item.repositoryId,
        item.number,
      );
    }
    writeEvent(
      db,
      item.repositoryId,
      item.number,
      "pushed",
      at(),
      JSON.stringify({ commits: run.commits.length, mergedBase: run.work?.mergedBase === true, conflict: run.work?.conflict === true }),
      "author_agent",
    );
    note("publish", "pushed", `${run.commits.length} commits`);
  }
  if (replies.length === 0) return;

  const short = run.resultHead.slice(0, 8);
  const result = await provider.submitReview(item.repository, item.number, {
    head: run.resultHead,
    comments: replies.map((reply) => ({
      path: null,
      line: null,
      body: reply.outcome === "fixed" && run.resultHead !== run.startHead ? `${reply.body}\n\n\`${short}\`` : reply.body,
      inReplyTo: reply.threadId,
    })),
    verdict: null,
    body: null,
  });
  let posted = 0;
  const outcomes: Record<string, number> = {};
  for (const [index, reply] of replies.entries()) {
    const outcome = result.comments[index];
    if (outcome?.externalId == null) {
      markReply(db, reply.id, "failed", null, outcome?.error ?? "not posted");
      continue;
    }
    posted++;
    outcomes[reply.outcome] = (outcomes[reply.outcome] ?? 0) + 1;
    markReply(db, reply.id, "posted", outcome.externalId, null);
    if (reply.outcome === "fixed" && reply.path !== null && provider.resolveComment !== undefined) {
      await provider.resolveComment(item.repository, item.number, reply.threadId).catch(() => undefined);
    }
  }
  writeEvent(db, item.repositoryId, item.number, "commented", at(), JSON.stringify({ replies: posted, ...outcomes }), "author_agent");
  note("publish", "replied", `${posted} of ${replies.length}`);
  if (posted < replies.length) throw new Stop("failed", "replies_not_posted", { count: replies.length - posted });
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

export async function publishAuthorRun(db: Database, runId: number, dependencies: Pick<AuthorDependencies, "dataDir" | "providerFactory" | "onChange">): Promise<void> {
  const run = getAuthorRun(db, runId);
  if (run === null) throw new PublishError(404, "unknown_run");
  if (run.appliedAt !== null) throw new PublishError(409, "already_published");
  if (run.status !== "needs_you" && !(run.status === "done" && run.rehearsal)) throw new PublishError(409, "author_not_publishable");
  const replies = runReplies(db, runId).filter((reply) => reply.status === "draft");
  if (replies.some((reply) => reply.choice === "pending")) throw new PublishError(409, "decide_every_reply");

  const item = listQueue(db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
  if (item === undefined) throw new PublishError(409, "pr_not_open");
  const connection = listConnections(db).find((candidate) => candidate.id === item.connectionId);
  const token = getConnectionToken(db, item.connectionId);
  if (connection === undefined || token === null) throw new PublishError(404, "unknown_connection");
  const provider = (dependencies.providerFactory ?? createProvider)(connection, token);
  const credentials = provider.gitCredentials();
  const clone = clonePaths(dependencies.dataDir, connection.id, item.repository);
  const note = (pass: AuthorPass, kind: string, detail: string | null = null): void => {
    addAuthorEvent(db, runId, pass, kind, detail, new Date().toISOString());
    dependencies.onChange?.();
  };
  try {
    await publish({
      db,
      run,
      provider,
      clone,
      auth: basicAuthEnv(credentials.username, credentials.token),
      item,
      replies: replies.filter((reply) => reply.choice === "approved"),
      note,
    });
  } catch (error) {
    if (error instanceof Stop) {
      if (error.status === "stale") updateAuthorRun(db, runId, { status: "stale", error: error.message, failure: error.failure });
      throw new PublishError(error.status === "failed" ? 502 : 409, error.failure.code, error.failure.params);
    }
    throw new PublishError(502, "unexpected", { detail: error instanceof Error ? error.message : String(error) });
  }
  updateAuthorRun(db, runId, { status: "done", appliedAt: new Date().toISOString() });
  dependencies.onChange?.();
}

function relative(target: string, root: string): string {
  const normalizedTarget = target.replaceAll("\\", "/");
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
  return normalizedTarget.startsWith(`${normalizedRoot}/`) ? normalizedTarget.slice(normalizedRoot.length + 1) : target;
}
