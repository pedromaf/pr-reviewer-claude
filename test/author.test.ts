import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentCheck } from "../src/agent/check.ts";
import type { RunOptions, RunOutcome } from "../src/agent/runner.ts";
import { authorCycle, publishAuthorRun, type AuthorDependencies } from "../src/author/cycle.ts";
import { openThreads } from "../src/author/prompts.ts";
import { authorEvents, chooseReply, createAuthorRun, getAuthorRun, runReplies } from "../src/author/runs.ts";
import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository } from "../src/db/store.ts";
import type { SuiteResult } from "../src/environment/docker.ts";
import { saveEnvironment } from "../src/environment/store.ts";
import { git } from "../src/git/git.ts";
import type { createProvider } from "../src/providers/factory.ts";
import type { DetailComment, Provider } from "../src/providers/types.ts";

const NOW = "2026-12-02T12:00:00.000Z";
const IDENTITY = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.test" };
const ready: AgentCheck = {
  binary: { path: "claude", source: "path" },
  version: "2.1.334",
  auth: { loggedIn: true, method: "claude.ai", subscription: true, organization: null, plan: null, expiresAt: null },
  problems: [],
};
const passing = (failing: string[] = []): SuiteResult => ({ code: failing.length === 0 ? 0 : 1, timedOut: false, stopped: false, output: "ok", junit: { total: 5, failing } });

let root: string;
let origin: string;

async function commit(file: string, content: string, message: string): Promise<void> {
  writeFileSync(join(origin, file), content);
  await git(["add", file], { cwd: origin, env: IDENTITY });
  await git(["commit", "--quiet", "-m", message], { cwd: origin, env: IDENTITY });
}

const head = async (branch: string): Promise<string> => (await git(["rev-parse", branch], { cwd: origin })).trim();
const show = async (branch: string, file: string): Promise<string> => git(["show", `${branch}:${file}`], { cwd: origin });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pr-reviewer-author-"));
  origin = join(root, "origin");
  await git(["init", "--quiet", "-b", "main", origin], { env: IDENTITY });
  await commit("app.ts", "export const total = 1;\nexport const name = 'a';\n", "base");
  await git(["checkout", "--quiet", "-b", "feature"], { cwd: origin, env: IDENTITY });
  await commit("feature.ts", "export const feature = 1;\n", "feature work");
  await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

type Agent = (pass: string, cwd: string, prompt: string) => unknown;

async function setup(options: { comments?: DetailComment[]; agent?: Agent; verify?: unknown; suites?: SuiteResult[]; rehearsal?: boolean; environment?: boolean; identity?: boolean; dockerProblem?: string | null } = {}) {
  const db: Database = openDatabase(":memory:");
  const connectionId = createConnection(
    db,
    { provider: "bitbucket", host: "h", workspace: "w", label: "l", identityRef: "me", identityName: "Me", token: "t" },
    NOW,
  );
  const repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, draft, state, created_at, seen_at)
     VALUES (?, 5, 'My change', 'me', 'feature', 'main', ?, 'u', 0, 'open', ?, ?)`,
  ).run(repositoryId, await head("feature"), NOW, NOW);
  if (options.environment !== false) {
    saveEnvironment(
      db,
      repositoryId,
      { compose: "services: {}", service: "tests", setupCommand: null, setupTriggers: [], testCommand: "npm test", focusedCommand: null, junitPath: "junit.xml", instructions: "Write in Portuguese.", commitName: options.identity === false ? null : "Me Myself", commitEmail: options.identity === false ? null : "me@example.test" },
      NOW,
    );
  }

  const posted: { body: string; inReplyTo: string | null }[] = [];
  const resolved: string[] = [];
  const passes: string[] = [];
  const suites = [...(options.suites ?? [])];
  let suiteRuns = 0;
  const provider = {
    gitCredentials: () => ({ username: "x", token: "t" }),
    cloneUrl: () => origin,
    pullRequestDetail: async () => ({
      pullRequest: {
        number: 5,
        title: "My change",
        author: { ref: "me", name: "Me" },
        sourceBranch: "feature",
        targetBranch: "main",
        head: await head("feature"),
        url: "u",
        draft: false,
        fork: false,
        state: "open",
        createdAt: NOW,
        updatedAt: null,
        reviewers: [],
      },
      description: "A change.",
      participants: [],
      comments: options.comments ?? [],
      tasks: [],
      commits: [],
      builds: [],
      files: [],
      unavailable: [],
    }),
    getPullRequest: async () => ({ number: 5, state: "open", head: await head("feature") }),
    submitReview: async (_r: string, _n: number, submission: { comments: { body: string; inReplyTo: string | null }[] }) => {
      posted.push(...submission.comments.map((comment) => ({ body: comment.body, inReplyTo: comment.inReplyTo })));
      return { comments: submission.comments.map((_c, index) => ({ externalId: String(900 + index), error: null })), verdictError: null };
    },
    resolveComment: async (_r: string, _n: number, id: string) => void resolved.push(id),
  } as unknown as Provider;

  const dependencies: AuthorDependencies = {
    dataDir: join(root, "data"),
    providerFactory: (() => provider) as unknown as typeof createProvider,
    check: async () => ready,
    testServer: { command: "node", args: ["server.ts"] },
    docker: {
      problem: async () => options.dockerProblem ?? null,
      resolve: async (compose) => ({ config: { services: { tests: { image: "node:20", volumes: [{ type: "bind", source: compose.checkout, target: "/work" }] } } }, error: null }),
      suite: async () => {
        suiteRuns++;
        return suites.shift() ?? passing();
      },
      service: async () => ({ code: 0, timedOut: false, stopped: false, output: "" }),
      down: async () => undefined,
    },
    run: async (run: RunOptions): Promise<RunOutcome> => {
      const instructions = run.args[run.args.indexOf("--append-system-prompt") + 1] ?? "";
      const pass = instructions.includes("You check replies") ? "verify" : instructions.includes("Task: the base branch") ? "conflict" : "address";
      passes.push(pass);
      const structured = pass === "verify" ? (options.verify ?? { checks: [] }) : (options.agent?.(pass, run.cwd, run.prompt) ?? { summary: "", threads: [], commits: [] });
      return { status: "done", error: null, result: { kind: "result", isError: false, subtype: "success", text: null, structured, costUsd: 0.1, turns: 1, durationMs: 1, models: [] } };
    },
  };
  const runId = createAuthorRun(db, repositoryId, 5, options.rehearsal ?? false, NOW);
  return { db, runId, dependencies, posted, resolved, passes, suiteRuns: () => suiteRuns };
}

const cycle = (db: Database, runId: number, dependencies: AuthorDependencies) => authorCycle(db, runId, dependencies, new AbortController().signal);

const thread = (id: string, body: string, extra: Partial<DetailComment> = {}): DetailComment => ({
  id,
  parentId: null,
  author: { ref: "reviewer", name: "Reviewer" },
  body,
  createdAt: NOW,
  updatedAt: null,
  inline: { path: "feature.ts", from: null, to: 1, outdated: false },
  resolved: false,
  ...extra,
});

describe("openThreads", () => {
  it("keeps the reviewers' threads still waiting on me, and nothing else", () => {
    const later = "2026-12-02T13:00:00.000Z";
    const threads = openThreads(
      [
        thread("1", "Rename this."),
        thread("2", "Done already?", { resolved: true }),
        thread("3", "Why?"),
        { ...thread("4", "I replied."), parentId: "3", author: { ref: "me", name: "Me" }, createdAt: later },
        thread("5", "A note of mine.", { author: { ref: "me", name: "Me" } }),
        thread("6", "Automated suggestion.", { author: { ref: "bot", name: "linter[bot]", bot: true } }),
      ],
      "me",
    );
    expect(threads.map((item) => item.id)).toEqual(["1"]);
    expect(threads[0]).toMatchObject({ path: "feature.ts", line: 1, messages: [{ author: "Reviewer", mine: false, body: "Rename this." }] });
  });
});

describe("authorCycle", { timeout: 30_000 }, () => {
  it("merges a clean base and pushes without the agent or the suite", async () => {
    await commit("main.ts", "export const other = 1;\n", "base moved");
    const { db, runId, dependencies, passes, suiteRuns } = await setup();

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "done", error: null });
    expect(passes).toEqual([]);
    expect(suiteRuns()).toBe(0);
    expect(await show("feature", "main.ts")).toBe("export const other = 1;\n");
    expect((await git(["log", "-1", "--format=%an <%ae>", "feature"], { cwd: origin })).trim()).toBe("Me Myself <me@example.test>");
  });

  it("does nothing when the branch is current and nobody is waiting on me", async () => {
    const { db, runId, dependencies } = await setup();
    const before = await head("feature");

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "done", summary: "Up to date with its base and no open threads." });
    expect(await head("feature")).toBe(before);
  });

  it("addresses a thread, runs the suite once, pushes, replies with the commit and resolves the thread", async () => {
    const { db, runId, dependencies, posted, resolved, suiteRuns } = await setup({
      comments: [thread("41", "This should be 2.")],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "export const feature = 2;\n");
        return { summary: "Changed it.", threads: [{ thread_id: "41", outcome: "fixed", reply: "Mudei para 2." }], commits: [{ message: "Use 2", files: ["feature.ts"] }] };
      },
    });

    await cycle(db, runId, dependencies);

    const run = getAuthorRun(db, runId)!;
    expect(run.status).toBe("done");
    expect(suiteRuns()).toBe(1);
    expect(run.baseline).toBeNull();
    expect(await show("feature", "feature.ts")).toBe("export const feature = 2;\n");
    expect(run.commits.map((item) => item.message)).toEqual(["Use 2"]);
    expect(posted).toEqual([{ body: `Mudei para 2.\n\n\`${run.resultHead!.slice(0, 8)}\``, inReplyTo: "41" }]);
    expect(resolved).toEqual(["41"]);
    expect(runReplies(db, runId)).toMatchObject([{ status: "posted", externalId: "900" }]);
  });

  it("resolves a conflict with the base through the agent and commits the merge", async () => {
    await commit("app.ts", "export const total = 10;\nexport const name = 'a';\n", "base changes total");
    await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
    await commit("app.ts", "export const total = 2;\nexport const name = 'a';\n", "feature changes total");
    await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    const { db, runId, dependencies, passes } = await setup({
      agent: (pass, cwd) => {
        if (pass === "conflict") writeFileSync(join(cwd, "app.ts"), "export const total = 12;\nexport const name = 'a';\n");
        return { summary: "Kept both.", threads: [], commits: [] };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "done", work: { conflict: true, mergedBase: true } });
    expect(passes).toEqual(["conflict"]);
    expect(await show("feature", "app.ts")).toBe("export const total = 12;\nexport const name = 'a';\n");
    expect((await git(["log", "-1", "--format=%P", "feature"], { cwd: origin })).trim().split(" ")).toHaveLength(2);
  });

  it("refuses to commit a resolution that left conflict markers", async () => {
    await commit("app.ts", "export const total = 10;\n", "base");
    await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
    await commit("app.ts", "export const total = 2;\n", "feature");
    await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    const before = await head("feature");
    const { db, runId, dependencies } = await setup({ agent: () => ({ summary: "", threads: [], commits: [] }) });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "unable", failure: { code: "markers_remain", params: { files: "app.ts" } } });
    expect(await head("feature")).toBe(before);
  });

  it("sends a new failure back to the agent, and pushes once it is fixed", async () => {
    let round = 0;
    const { db, runId, dependencies, passes } = await setup({
      comments: [thread("41", "Make it 2.")],
      suites: [passing(["old › flaky", "feature › works"]), passing(["old › flaky"]), passing(["old › flaky"])],
      agent: (_pass, cwd) => {
        round++;
        writeFileSync(join(cwd, "feature.ts"), `export const feature = ${round + 1};\n`);
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Feito." }], commits: [{ message: `Round ${round}`, files: ["feature.ts"] }] };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.status).toBe("done");
    expect(passes).toEqual(["address", "address", "verify"]);
    expect(authorEvents(db, runId).find((event) => event.kind === "suite_failed")?.detail).toBe("feature › works");
    expect(await show("feature", "feature.ts")).toBe("export const feature = 3;\n");
  });

  it("does not push while the suite keeps failing", async () => {
    const before = await head("feature");
    const { db, runId, dependencies } = await setup({
      comments: [thread("41", "Make it 2.")],
      suites: [passing(["a › b"]), passing(), passing(["a › b"]), passing(["a › b"])],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), `export const feature = ${Math.random()};\n`);
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Feito." }], commits: [{ message: "Try", files: ["feature.ts"] }] };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "unable", failure: { code: "suite_still_fails", params: { rounds: 2, tests: "a › b" } } });
    expect(await head("feature")).toBe(before);
  });

  it("stops for me when it disagrees with a reviewer, and publishes what I approve", async () => {
    const { db, runId, dependencies, posted } = await setup({
      comments: [thread("41", "Make it 2."), thread("42", "This is wrong.")],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "export const feature = 2;\n");
        return {
          summary: "",
          threads: [
            { thread_id: "41", outcome: "fixed", reply: "Mudei." },
            { thread_id: "42", outcome: "disagree", reply: "Não está errado: o valor vem validado." },
          ],
          commits: [{ message: "Use 2", files: ["feature.ts"] }],
        };
      },
    });
    const before = await head("feature");

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.status).toBe("needs_you");
    expect(await head("feature")).toBe(before);
    await expect(publishAuthorRun(db, runId, dependencies)).rejects.toThrow(/Decide every reply/);

    const [fixed, disagree] = runReplies(db, runId);
    chooseReply(db, fixed!.id, "approved", null);
    chooseReply(db, disagree!.id, "rejected", null);
    await publishAuthorRun(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "done" });
    expect(await show("feature", "feature.ts")).toBe("export const feature = 2;\n");
    expect(posted.map((item) => item.inReplyTo)).toEqual(["41"]);
  });

  it("rehearses without pushing, and refuses to apply once the branch moved", async () => {
    const { db, runId, dependencies } = await setup({
      rehearsal: true,
      comments: [thread("41", "Make it 2.")],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "export const feature = 2;\n");
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Mudei." }], commits: [{ message: "Use 2", files: ["feature.ts"] }] };
      },
    });
    const before = await head("feature");

    await cycle(db, runId, dependencies);
    expect(getAuthorRun(db, runId)?.status).toBe("done");
    expect(await head("feature")).toBe(before);

    await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
    await commit("mine.ts", "local\n", "I pushed something");
    await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    chooseReply(db, runReplies(db, runId)[0]!.id, "approved", null);

    await expect(publishAuthorRun(db, runId, dependencies)).rejects.toThrow(/branch moved/);
    expect(getAuthorRun(db, runId)?.status).toBe("stale");
  });

  it("turns the pull request down, saying why, without an environment or without Docker", async () => {
    await commit("main.ts", "x\n", "base moved");
    const missing = await setup({ environment: false });
    await cycle(missing.db, missing.runId, missing.dependencies);
    expect(getAuthorRun(missing.db, missing.runId)).toMatchObject({ status: "unable", failure: { code: "no_environment" } });

    const anonymous = await setup({ identity: false });
    await cycle(anonymous.db, anonymous.runId, anonymous.dependencies);
    expect(getAuthorRun(anonymous.db, anonymous.runId)).toMatchObject({ status: "unable", failure: { code: "no_commit_identity" } });

    const noDocker = await setup({ dockerProblem: "Docker is not responding: pipe not found" });
    await cycle(noDocker.db, noDocker.runId, noDocker.dependencies);
    expect(getAuthorRun(noDocker.db, noDocker.runId)).toMatchObject({
      status: "unable",
      failure: { code: "docker_unavailable", params: { detail: "Docker is not responding: pipe not found" } },
    });
  });

  it("turns the pull request down, saying why, when the suite already fails and there is no JUnit report to tell old failures from new ones", async () => {
    const before = await head("feature");
    const failing = { code: 1, timedOut: false, stopped: false, output: "2 failed", junit: null };
    const { db, runId, dependencies, passes } = await setup({
      comments: [thread("41", "Make it 2.")],
      suites: [failing, failing],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "export const feature = 2;\n");
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Feito." }], commits: [{ message: "Use 2", files: ["feature.ts"] }] };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)).toMatchObject({ status: "unable", failure: { code: "baseline_failing_without_junit", params: {} } });
    expect(passes).toEqual(["address"]);
    expect(await head("feature")).toBe(before);
  });

  it("skips the suite when the agent and the check agree the change only touches a comment", async () => {
    const { db, runId, dependencies, passes, posted, suiteRuns } = await setup({
      comments: [thread("41", "This comment describes a path the screen no longer has.")],
      verify: { checks: [], tests_needed: false },
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "// Clicking outside ends it.\nexport const feature = 1;\n");
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Atualizei o comentário." }], commits: [{ message: "Update the comment", files: ["feature.ts"] }], tests_needed: false };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.status).toBe("done");
    expect(suiteRuns()).toBe(0);
    expect(passes).toEqual(["address", "verify"]);
    expect(authorEvents(db, runId).find((event) => event.kind === "suite_skipped")?.detail).toBe("text only");
    expect(await show("feature", "feature.ts")).toBe("// Clicking outside ends it.\nexport const feature = 1;\n");
    expect(posted).toHaveLength(1);
  });

  it("runs the suite anyway when the check finds the change does more than text", async () => {
    const { db, runId, dependencies, passes, suiteRuns } = await setup({
      comments: [thread("41", "Fix the comment.")],
      verify: { checks: [], tests_needed: true },
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "// Fixed.\nexport const feature = 2;\n");
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Feito." }], commits: [{ message: "Fix", files: ["feature.ts"] }], tests_needed: false };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.status).toBe("done");
    expect(suiteRuns()).toBe(1);
    expect(passes).toEqual(["address", "verify"]);
  });

  it("runs no suite when the agent only answers in the thread", async () => {
    const { db, runId, dependencies, passes, suiteRuns } = await setup({
      comments: [thread("41", "Why not 2?")],
      agent: () => ({ summary: "", threads: [{ thread_id: "41", outcome: "disagree", reply: "Porque 1 é o valor do contrato." }], commits: [] }),
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.status).toBe("needs_you");
    expect(suiteRuns()).toBe(0);
    expect(passes).toEqual(["address", "verify"]);
  });

  it("splits the commits as the agent grouped them, or makes one when the groups do not add up", async () => {
    const { db, runId, dependencies } = await setup({
      comments: [thread("41", "Two things.")],
      agent: (_pass, cwd) => {
        writeFileSync(join(cwd, "feature.ts"), "export const feature = 2;\n");
        writeFileSync(join(cwd, "extra.ts"), "export const extra = 1;\n");
        return { summary: "", threads: [{ thread_id: "41", outcome: "fixed", reply: "Feito." }], commits: [{ message: "Only one", files: ["feature.ts"] }] };
      },
    });

    await cycle(db, runId, dependencies);

    expect(getAuthorRun(db, runId)?.commits.map((item) => item.message)).toEqual(["Only one"]);
    expect(readFileSync(join(root, "data", "author", "1", "app", "work", "extra.ts"), "utf8")).toBe("export const extra = 1;\n");
    expect(await show("feature", "extra.ts")).toBe("export const extra = 1;\n");
  });
});
