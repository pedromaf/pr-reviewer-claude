import { beforeEach, describe, expect, it } from "vitest";

import type { AgentCheck } from "../../src/agent/check.ts";
import { publishRun, reviewCycle, type CycleDependencies } from "../../src/agent/cycle.ts";
import { AgentQueue } from "../../src/agent/queue.ts";
import type { RunOptions, RunOutcome } from "../../src/agent/runner.ts";
import { expireNeedsYou } from "../../src/agent/expiry.ts";
import { chooseComment, conversation, createRun, getRun, publishable, runComments, runEvents, updateRun } from "../../src/agent/runs.ts";
import { writeAgentSettings } from "../../src/agent/settings.ts";
import { setPolicy } from "../../src/rules/store.ts";
import { recordReview } from "../../src/service/records.ts";
import { openDatabase, type Database } from "../../src/db/database.ts";
import { createConnection, createRepository, listQueue } from "../../src/db/store.ts";
import type { createProvider } from "../../src/providers/factory.ts";
import { ProviderError, type Provider, type PullRequestDetail } from "../../src/providers/types.ts";

const NOW = "2026-12-01T12:00:00.000Z";

const ready: AgentCheck = {
  binary: { path: "claude", source: "path" },
  version: "2.1.333",
  auth: { loggedIn: true, method: "claude.ai", subscription: true, organization: null, plan: null, expiresAt: null },
  problems: [],
};

function detail(): PullRequestDetail {
  return {
    pullRequest: {
      number: 7,
      title: "Add search",
      author: { ref: "author", name: "Author" },
      sourceBranch: "feature",
      targetBranch: "main",
      head: "abc123",
      url: "u",
      draft: false,
      fork: false,
      state: "open",
      createdAt: NOW,
      updatedAt: null,
      reviewers: [],
    },
    description: "Adds search.",
    participants: [],
    comments: [],
    tasks: [],
    commits: [],
    builds: [],
    files: [],
    unavailable: [],
  };
}

type Answers = {
  review: unknown;
  verify?: unknown;
  status?: RunOutcome["status"];
  freshHead?: string;
  reviewers?: { user: { ref: string; name: string }; verdict: "approved" | "changes_requested" | null; updatedAt: null }[];
  detailReviewers?: { user: { ref: string; name: string }; verdict: "approved" | "changes_requested" | null; updatedAt: null }[];
  mergeRefused?: boolean;
  comments?: PullRequestDetail["comments"];
  requestChangesBody?: boolean;
};

function setup(answers: Answers, overrides: Partial<CycleDependencies> = {}) {
  const db = openDatabase(":memory:");
  const connectionId = createConnection(
    db,
    { provider: "bitbucket", host: "h", workspace: "w", label: "l", identityRef: "me", identityName: "Me", token: "t" },
    NOW,
  );
  const repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, draft, state, created_at, seen_at)
     VALUES (?, 7, 'Add search', 'author', 'feature', 'main', 'abc123', 'u', 0, 'open', ?, ?)`,
  ).run(repositoryId, NOW, NOW);

  const passes: string[] = [];
  const calls: string[] = [];
  const replies: (string | null)[] = [];
  const prepared: unknown[] = [];
  const bodies: (string | null)[] = [];
  const provider = {
    gitCredentials: () => ({ username: "x", token: "t" }),
    cloneUrl: () => "url",
    pullRequestDetail: async () => ({ ...detail(), pullRequest: { ...detail().pullRequest, reviewers: answers.detailReviewers ?? [] }, comments: answers.comments ?? [] }),
    features: { inlineOutsideDiff: true, requestChangesBody: answers.requestChangesBody ?? false, tasks: true, mergeStrategies: ["merge_commit"] },
    getPullRequest: async () => ({ ...detail().pullRequest, head: answers.freshHead ?? "abc123", reviewers: answers.reviewers ?? [] }),
    submitReview: async (_repository: string, _number: number, submission: { comments: unknown[]; verdict: string | null; body: string | null }) => {
      bodies.push(submission.body);
      calls.push(`submit:${submission.comments.length}:${submission.verdict}`);
      replies.push(...(submission.comments as { inReplyTo: string | null }[]).map((comment) => comment.inReplyTo));
      return { comments: submission.comments.map((_c, i) => ({ externalId: String(100 + i), error: null })), verdictError: null };
    },
    merge: async () => {
      calls.push("merge");
      if (answers.mergeRefused) throw new ProviderError("400 Bad Request", 400, "u");
    },
  } as unknown as Provider;
  const dependencies: CycleDependencies = {
    dataDir: "unused",
    providerFactory: (() => provider) as unknown as typeof createProvider,
    check: async () => ready,
    mirror: async () => "mirror",
    head: async (_mirror, head) => head,
    merge: async () => ({ conflict: "clean", commitsBehind: 0 }),
    prepare: async (input) => (prepared.push(input), {
      checkout: "C:/data/worktrees/1/app",
      context: "C:/data/agent-runs/1",
      changedFiles: new Set(["src/app.ts"]),
      lineAt: () => "const first = items[0].name;",
      inDiff: () => true,
      dispose: async () => undefined,
    }),
    run: async (options: RunOptions): Promise<RunOutcome> => {
      const pass = options.args.join(" ").includes('"checks"') ? "verify" : "review";
      passes.push(pass);
      options.onEvent?.({ kind: "limits", fiveHourResetsAt: "2099-01-01T00:00:00.000Z", sevenDayResetsAt: null });
      options.onEvent?.({ kind: "init", tools: [], mcpServers: [], apiKeySource: "none", model: "model-x", sessionId: null });
      options.onEvent?.({ kind: "tool", id: "1", name: "Read", target: "C:/data/worktrees/1/app/src/app.ts" });
      const structured = pass === "verify" ? answers.verify : answers.review;
      return {
        status: answers.status ?? "done",
        error: answers.status === undefined ? null : "boom",
        result: { kind: "result", isError: false, subtype: "success", text: null, structured, costUsd: 0.5, turns: 2, durationMs: 1, models: [{ model: "model-x", inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheCreationTokens: 3, costUsd: 0.5 }] },
      };
    },
    ...overrides,
  };
  const runId = createRun(db, repositoryId, 7, "review", true, NOW);
  return { db, runId, repositoryId, passes, dependencies, calls, replies, prepared, bodies };
}

const blocking = { path: "src/app.ts", line: 3, body: "Breaks on an empty list.", blocking: true, evidence: "const first = items[0].name;" };

function leftForPerson(db: Database, runId: number): void {
  updateRun(db, runId, { status: "needs_you", decision: "needs_you" });
}

async function cycle(db: Database, runId: number, dependencies: CycleDependencies): Promise<void> {
  await reviewCycle(db, runId, dependencies, new AbortController().signal);
}

describe("reviewCycle, in rehearsal", () => {
  it("asks for changes when a checked blocking point stands, and keeps everything for the screen", async () => {
    const { db, runId, passes, dependencies } = setup({
      review: { summary: "One bug.", verdict: "request_changes", reason: "crash", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "true" }] },
    });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "request_changes", summary: "One bug.", model: "model-x", costUsd: 1, mode: "review", head: "abc123" });
    expect(runComments(db, runId)).toMatchObject([{ status: "kept", blocking: true }]);
    expect(passes).toEqual(["review", "verify"]);
    expect(runEvents(db, runId).map((event) => `${event.pass}:${event.kind}:${event.detail ?? ""}`)).toContain("review:Read:src/app.ts");
  });

  it("records what each pass used, and the window Claude Code reported", async () => {
    const { db, runId, dependencies } = setup({
      review: { summary: "One bug.", verdict: "request_changes", reason: "crash", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "true" }] },
    });

    await cycle(db, runId, dependencies);

    expect(db.prepare("SELECT agent, run_id, repository, number, pass, model, cost_usd FROM usage_record ORDER BY id").all()).toEqual([
      { agent: "reviewer", run_id: runId, repository: "app", number: 7, pass: "review", model: "model-x", cost_usd: 0.5 },
      { agent: "reviewer", run_id: runId, repository: "app", number: 7, pass: "verify", model: "model-x", cost_usd: 0.5 },
    ]);
    expect(JSON.parse((db.prepare("SELECT value FROM setting WHERE key = 'usage_windows'").get() as { value: string }).value)).toEqual({
      five_hour: "2099-01-01T00:00:00.000Z",
    });
  });

  it("approves without a second pass when there is nothing to say", async () => {
    const { db, runId, passes, dependencies } = setup({ review: { summary: "Fine.", verdict: "approve", reason: "", comments: [] } });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "approve" });
    expect(passes).toEqual(["review"]);
  });

  it("asks for changes for any comment that stands, even when the agent leaned to approve", async () => {
    const { db, runId, dependencies } = setup({
      review: { summary: "", verdict: "approve", reason: "", comments: [{ ...blocking, blocking: false }] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "request_changes" });
    expect(runComments(db, runId)).toMatchObject([{ blocking: true }]);
  });

  it("leaves a conflicted pull request alone, without asking the agent anything", async () => {
    const { db, runId, passes, dependencies } = setup(
      { review: {} },
      { merge: async () => ({ conflict: "conflict", commitsBehind: 2 }) },
    );

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "review_conflict" } });
    expect(passes).toEqual([]);
  });

  it("posts nothing in rehearsal", async () => {
    const { db, runId, calls, dependencies } = setup({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual([]);
  });

  it("stops when Claude Code is not logged in with the subscription", async () => {
    const { db, runId, dependencies } = setup({ review: {} }, { check: async () => ({ ...ready, problems: ["not_subscription"] }) });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)?.error).toContain("not_subscription");
  });

  it("records a stopped run as cancelled and an unreadable answer as failed", async () => {
    const stopped = setup({ review: {}, status: "stopped" });
    await cycle(stopped.db, stopped.runId, stopped.dependencies);
    expect(getRun(stopped.db, stopped.runId)?.status).toBe("cancelled");

    const garbled = setup({ review: { verdict: "perhaps" } });
    await cycle(garbled.db, garbled.runId, garbled.dependencies);
    expect(getRun(garbled.db, garbled.runId)).toMatchObject({
      status: "failed",
      error: "The agent's answer in the review pass could not be read.",
      failure: { code: "answer_unreadable", params: { pass: "review" } },
    });
  });
});

describe("AgentQueue", () => {
  let db: Database;
  let repositoryId: number;

  beforeEach(() => {
    ({ db, repositoryId } = setup({ review: {} }));
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, 8, 'Other', 'author', 'other', 'main', 'def456', 'u', 0, 'open', ?, ?)`,
    ).run(repositoryId, NOW, NOW);
  });

  it("runs one review at a time, in order, and never queues a pull request twice", async () => {
    const order: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const queue = new AgentQueue(db, { dataDir: "unused" }, async (_db, runId) => {
      order.push(runId);
      if (order.length === 1) await gate;
    });

    const first = queue.enqueue(repositoryId, 7, true);
    const again = queue.enqueue(repositoryId, 7, true);
    const second = queue.enqueue(repositoryId, 8, true);

    expect(again.runId).toBe(first.runId);
    expect(queue.snapshot()).toMatchObject({ running: { runId: first.runId }, queued: [{ runId: second.runId }] });
    release();
    await queue.whenIdle();
    expect(order).toEqual([first.runId, second.runId]);
  });

  it("takes a waiting review out of the queue", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const queue = new AgentQueue(db, { dataDir: "unused" }, async () => gate);
    queue.enqueue(repositoryId, 7, true);
    const waiting = queue.enqueue(repositoryId, 8, true);

    expect(queue.cancel(waiting.runId)).toBe(true);
    expect(getRun(db, waiting.runId)).toBeNull();
    release();
    await queue.whenIdle();
  });
});

describe("reviewCycle, for real", () => {
  function live(answers: Answers) {
    const context = setup(answers);
    writeAgentSettings(context.db, { rehearsal: false }, NOW);
    const runId = createRun(context.db, context.repositoryId, 7, "review", false, NOW);
    return { ...context, runId };
  }

  const keep = { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] };

  it("posts the standing comments with the change request, and remembers them", async () => {
    const { db, runId, calls, dependencies } = live({ review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] }, verify: keep });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual(["submit:1:changes_requested"]);
    expect(runComments(db, runId)).toMatchObject([{ status: "posted" }]);
    expect(db.prepare("SELECT external_id, blocking FROM review_comment").all()).toEqual([{ external_id: "100", blocking: 1 }]);
    expect(db.prepare("SELECT my_verdict, reviewed_head FROM review").get()).toEqual({ my_verdict: "changes_requested", reviewed_head: "abc123" });
    expect(getRun(db, runId)?.status).toBe("done");
  });

  it("sends the summary as the review text only when asking for changes, where the provider needs one", async () => {
    const keepText = { checks: [...keep.checks, { index: 1, outcome: "keep", body: null, reason: "" }] };
    const asking = live({ review: { summary: "One bug.", verdict: "request_changes", reason: "", comments: [blocking] }, verify: keepText, requestChangesBody: true });
    await cycle(asking.db, asking.runId, asking.dependencies);
    expect(asking.bodies).toEqual(["One bug."]);

    const approving = live({ review: { summary: "Fine.", verdict: "approve", reason: "", comments: [] }, requestChangesBody: true });
    await cycle(approving.db, approving.runId, approving.dependencies);
    expect(approving.bodies).toEqual([null]);

    const bitbucket = live({ review: { summary: "One bug.", verdict: "request_changes", reason: "", comments: [blocking] }, verify: keep });
    await cycle(bitbucket.db, bitbucket.runId, bitbucket.dependencies);
    expect(bitbucket.bodies).toEqual([null]);
  });

  it("posts the review text as the second pass corrected it", async () => {
    const verify = { checks: [...keep.checks, { index: 1, outcome: "fix", body: "One crash on an empty list.", reason: "more precise" }] };
    const { db, runId, bodies, dependencies } = live({
      review: { summary: "One bug.", verdict: "request_changes", reason: "", comments: [blocking] },
      verify,
      requestChangesBody: true,
    });

    await cycle(db, runId, dependencies);

    expect(bodies).toEqual(["One crash on an empty list."]);
    expect(getRun(db, runId)?.summary).toBe("One crash on an empty list.");
  });

  it("fails, posting nothing, when the review text does not hold up", async () => {
    const verify = { checks: [...keep.checks, { index: 1, outcome: "drop", body: null, reason: "claims a second bug" }] };
    const { db, runId, calls, dependencies } = live({
      review: { summary: "Two bugs.", verdict: "request_changes", reason: "", comments: [blocking] },
      verify,
      requestChangesBody: true,
    });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual([]);
    expect(getRun(db, runId)).toMatchObject({ status: "failed", failure: { code: "review_text_missing" } });
    expect(runEvents(db, runId).map((event) => event.kind)).toContain("review_text_missing");
  });

  it("refuses to publish a change request without text where the provider needs one", async () => {
    const { db, runId, calls, dependencies } = setup({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: keep,
      requestChangesBody: true,
    });
    await cycle(db, runId, dependencies);
    leftForPerson(db, runId);
    chooseComment(db, runComments(db, runId)[0]!.id, "approved", null);

    await expect(publishRun(db, runId, dependencies)).rejects.toThrow(/review text/);
    expect(calls).toEqual([]);
  });

  it("approves and merges when the repository lets the reviewer merge", async () => {
    const { db, runId, calls, dependencies } = live({ review: { summary: "", verdict: "approve", reason: "", comments: [] } });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual(["submit:0:approved", "merge"]);
    expect(runEvents(db, runId).map((event) => event.kind)).toContain("merged");
  });

  it("takes a merged pull request off the list at once, without waiting for a sync", async () => {
    const { db, runId, dependencies } = live({ review: { summary: "", verdict: "approve", reason: "", comments: [] } });

    await cycle(db, runId, dependencies);

    expect(listQueue(db).map((item) => item.number)).toEqual([]);
  });

  it("moves a pull request to waiting on its author at once, over a stale verdict from the last sync", () => {
    const { db, repositoryId } = live({ review: null });
    db.prepare("INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 7, 'me', 'Me', 'approved', ?)").run(repositoryId, NOW);

    recordReview(db, repositoryId, 7, "abc123", "changes_requested", "2026-12-01T13:00:00.000Z");

    expect(listQueue(db).find((item) => item.number === 7)?.classification.state).toBe("awaiting_author");
  });

  it("approves but holds the merge until the team's approvals are in", async () => {
    const { db, runId, calls, dependencies, repositoryId } = live({ review: { summary: "", verdict: "approve", reason: "", comments: [] } });
    setPolicy(db, "min_approvals", repositoryId, 2, NOW);

    await cycle(db, runId, dependencies);

    expect(calls).toEqual(["submit:0:approved"]);
    expect(runEvents(db, runId).find((event) => event.kind === "merge_held")?.detail).toBe("it needs 2 approvals and has 1");
  });

  it("takes a refused merge as held, not as a failure", async () => {
    const { db, runId, dependencies } = live({ review: { summary: "", verdict: "approve", reason: "", comments: [] }, mergeRefused: true });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)?.status).toBe("done");
    expect(runEvents(db, runId).map((event) => event.kind)).toContain("merge_held");
  });

  it("posts nothing when commits arrived during the review", async () => {
    const { db, runId, calls, dependencies } = live({ review: { summary: "", verdict: "approve", reason: "", comments: [] }, freshHead: "fff999" });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual([]);
    expect(getRun(db, runId)?.status).toBe("stale");
  });

  it("posts nothing when the agent could not finish the review", async () => {
    const { db, runId, calls, dependencies } = live({ review: { summary: "", verdict: "unclear", reason: "Could not read the diff.", comments: [] } });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual([]);
    expect(getRun(db, runId)).toMatchObject({ status: "failed", failure: { code: "review_unclear", params: { reason: "Could not read the diff." } } });
  });

  it("posts a doubt to the author as a change request, without waiting for the person", async () => {
    const { db, runId, calls, dependencies } = live({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [{ ...blocking, body: "Is this intended? If not, guard the empty list.", doubt: "May be intended." }] },
      verify: keep,
    });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual(["submit:1:changes_requested"]);
    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "request_changes" });
  });

  it("approves when the agent leaned to changes but nothing it said held up", async () => {
    const { db, runId, calls, dependencies } = live({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "drop", body: null, reason: "not true" }] },
    });

    await cycle(db, runId, dependencies);

    expect(calls).toEqual(["submit:0:approved", "merge"]);
  });
});

describe("reviewCycle, a second review", () => {
  it("hands the agent its earlier threads and others' comments, and answers in the thread", async () => {
    const thread = [
      { id: "c1", parentId: null, author: { ref: "me", name: "Me" }, body: "Crashes on an empty list.", createdAt: "1", updatedAt: null, inline: { path: "src/app.ts", from: null, to: 3, outdated: false }, resolved: false },
      { id: "c2", parentId: "c1", author: { ref: "author", name: "Author" }, body: "It cannot be empty here.", createdAt: "2", updatedAt: null, inline: null, resolved: false },
      { id: "c9", parentId: null, author: { ref: "someone", name: "Someone" }, body: "Rename this.", createdAt: "3", updatedAt: null, inline: null, resolved: false },
    ];
    const context = setup({
      comments: thread,
      review: {
        summary: "",
        verdict: "request_changes",
        reason: "",
        comments: [],
        threads: [{ id: "c1", status: "still_open", blocking: true, reply: "It can: the list comes from a filter on line 3." }],
      },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });
    const { db, repositoryId, dependencies } = context;
    db.prepare("INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 7, 'me', 'Me', 'changes_requested', ?)").run(repositoryId, NOW);
    db.prepare("INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict) VALUES (?, 7, ?, 'old111', 'author', 'changes_requested')").run(repositoryId, NOW);
    writeAgentSettings(db, { rehearsal: false }, NOW);
    const runId = createRun(db, repositoryId, 7, "review", false, NOW);

    await cycle(db, runId, dependencies);

    const input = context.prepared[0] as { previous: { reviewedHead: string; threads: { id: string; replies: { byAuthor: boolean }[] }[] }; others: { id: string }[] };
    expect(getRun(db, runId)).toMatchObject({ mode: "rereview", decision: "request_changes", status: "done" });
    expect(input.previous.reviewedHead).toBe("old111");
    expect(input.previous.threads.map((item) => [item.id, item.replies.map((reply) => reply.byAuthor)])).toEqual([["c1", [true]]]);
    expect(input.others.map((item) => item.id)).toEqual(["c9"]);
    expect(context.replies).toEqual(["c1"]);
    expect(runComments(db, runId)).toMatchObject([{ inReplyTo: "c1", threadStatus: "still_open", status: "posted" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM review_comment").get()).toEqual({ n: 0 });
  });
});

describe("reviewCycle, a second review with only replies", () => {
  it("tells the agent that the code did not change and which threads were answered", async () => {
    const thread = [
      { id: "c1", parentId: null, author: { ref: "me", name: "Me" }, body: "Crashes on an empty list.", createdAt: "1", updatedAt: null, inline: { path: "src/app.ts", from: null, to: 3, outdated: false }, resolved: false },
      { id: "c2", parentId: "c1", author: { ref: "author", name: "Author" }, body: "It cannot be empty here.", createdAt: "2", updatedAt: null, inline: null, resolved: false },
      { id: "c3", parentId: null, author: { ref: "me", name: "Me" }, body: "Leaks the token.", createdAt: "3", updatedAt: null, inline: { path: "src/app.ts", from: null, to: 5, outdated: false }, resolved: false },
    ];
    const context = setup({
      comments: thread,
      review: {
        summary: "",
        verdict: "approve",
        reason: "",
        comments: [],
        threads: [
          { id: "c1", status: "author_right", blocking: true, reply: "Right, it is filtered before." },
          { id: "c3", status: "fixed", blocking: true, reply: null },
        ],
      },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });
    const { db, repositoryId, dependencies } = context;
    db.prepare("INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 7, 'me', 'Me', 'changes_requested', ?)").run(repositoryId, NOW);
    db.prepare("INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict) VALUES (?, 7, ?, 'abc123', 'author', 'changes_requested')").run(repositoryId, NOW);
    db.prepare("INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 7, 'author', 'Author', NULL, '2099-01-01T00:00:00Z')").run(repositoryId);
    const runId = createRun(db, repositoryId, 7, "review", true, NOW);

    await cycle(db, runId, dependencies);

    const input = context.prepared[0] as { previous: { codeChanged: boolean; threads: { id: string; answered: boolean }[] } };
    expect(input.previous.codeChanged).toBe(false);
    expect(input.previous.threads.map((item) => [item.id, item.answered])).toEqual([
      ["c1", true],
      ["c3", false],
    ]);
    expect(runEvents(db, runId).some((event) => event.kind === "replies_only")).toBe(true);
  });
});

describe("publishing what waits for the person", () => {
  const two = {
    summary: "Two points.",
    verdict: "approve",
    reason: "",
    comments: [
      { ...blocking, doubt: "Cannot tell if the rule allows it.", body: "Soft point." },
      { ...blocking, doubt: "May be intended.", body: "Another soft point." },
    ],
  };
  const keepBoth = { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }, { index: 1, outcome: "keep", body: null, reason: "" }] };

  it("waits for a choice on every comment, then posts only the approved ones and asks for changes, never approving or merging", async () => {
    const { db, runId, calls, dependencies } = setup({ review: two, verify: keepBoth });
    await cycle(db, runId, dependencies);
    leftForPerson(db, runId);
    expect(runComments(db, runId).map((comment) => comment.doubt)).toEqual(["Cannot tell if the rule allows it.", "May be intended."]);

    const [first, second] = runComments(db, runId);
    await expect(publishRun(db, runId, dependencies)).rejects.toThrow(/every comment/);

    chooseComment(db, first!.id, "approved", "Soft point, reworded.");
    chooseComment(db, second!.id, "rejected", null);
    await publishRun(db, runId, dependencies);

    expect(calls).toEqual(["submit:1:changes_requested"]);
    expect(runComments(db, runId).map((comment) => [comment.choice, comment.status, comment.body])).toEqual([
      ["approved", "posted", "Soft point, reworded."],
      ["rejected", "kept", "Another soft point."],
    ]);
    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "request_changes" });
    await expect(publishRun(db, runId, dependencies)).rejects.toThrow(/cannot be published/);
  });

  it("approves and merges when every comment is rejected", async () => {
    const { db, runId, calls, dependencies } = setup({ review: two, verify: keepBoth });
    await cycle(db, runId, dependencies);
    for (const comment of runComments(db, runId)) chooseComment(db, comment.id, "rejected", null);

    await publishRun(db, runId, dependencies);

    expect(calls).toEqual(["submit:0:approved", "merge"]);
    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "approve" });
  });

  it("asks for changes when an approved comment is blocking", async () => {
    const { db, runId, calls, dependencies } = setup({ review: { ...two, verdict: "unclear", comments: [blocking] }, verify: { checks: [keepBoth.checks[0]] } });
    await cycle(db, runId, dependencies);
    const status = getRun(db, runId)?.status;
    if (status === "needs_you") chooseComment(db, runComments(db, runId)[0]!.id, "approved", null);

    await publishRun(db, runId, dependencies);

    expect(calls).toEqual(["submit:1:changes_requested"]);
  });

  it("applies a good rehearsal as it stands, without leaving rehearsal", async () => {
    const { db, runId, calls, dependencies } = setup({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });
    await cycle(db, runId, dependencies);
    expect(calls).toEqual([]);

    await publishRun(db, runId, dependencies);

    expect(calls).toEqual(["submit:1:changes_requested"]);
    expect(getRun(db, runId)?.appliedAt).not.toBeNull();
  });

  it("refuses to publish once the pull request moved", async () => {
    const { db, runId, calls, dependencies } = setup({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
      freshHead: "fff999",
    });
    await cycle(db, runId, dependencies);

    await expect(publishRun(db, runId, dependencies)).rejects.toThrow(/New commits arrived/);
    expect(calls).toEqual([]);
  });
});

describe("talking the review over", () => {
  it("revises from the same commit with the person's message, answers them, and never posts by itself", async () => {
    const context = setup({
      review: {
        summary: "Revised.",
        verdict: "approve",
        reason: "",
        comments: [],
        threads: [],
        reply_to_person: "Removed the soft point, as you said it is intended.",
      },
    });
    const { db, repositoryId, dependencies } = context;
    writeAgentSettings(db, { rehearsal: false }, NOW);
    const parentId = createRun(db, repositoryId, 7, "review", false, NOW);
    updateRun(db, parentId, { status: "needs_you", head: "abc123", decision: "needs_you", summary: "Before." });
    const childId = createRun(db, repositoryId, 7, "review", false, NOW, { parentRunId: parentId, personNote: "That is intended." });

    await cycle(db, childId, dependencies);

    const child = getRun(db, childId)!;
    expect(child).toMatchObject({ status: "done", decision: "approve", agentReply: "Removed the soft point, as you said it is intended.", appliedAt: null });
    expect(context.calls).toEqual([]);
    expect((context.prepared[0] as { extraFiles: Record<string, string> }).extraFiles["previous-answer.json"]).toContain("Before.");
    expect(conversation(db, child)).toEqual([{ note: "That is intended.", reply: "Removed the soft point, as you said it is intended.", at: NOW }]);
    expect(publishable(child)).toBe(true);
  });
});

describe("controlling the queue", () => {
  let db: Database;
  let repositoryId: number;

  beforeEach(() => {
    ({ db, repositoryId } = setup({ review: {} }));
    for (const number of [8, 9]) {
      db.prepare(
        `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, draft, state, created_at, seen_at)
         VALUES (?, ?, 'Other', 'author', 'other', 'main', 'def456', 'u', 0, 'open', ?, ?)`,
      ).run(repositoryId, number, NOW, NOW);
    }
  });

  const holding = () => {
    const seen: number[] = [];
    const cycle = async (database: Database, runId: number, _deps: CycleDependencies, signal: AbortSignal) => {
      seen.push(runId);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      if (signal.reason === "pause") updateRun(database, runId, { pausedAt: NOW, status: "queued" });
      else updateRun(database, runId, { status: "cancelled" });
    };
    return { seen, cycle };
  };

  it("reorders what waits, stops one by discarding it, and stops everything", async () => {
    const { seen, cycle } = holding();
    const queue = new AgentQueue(db, { dataDir: "unused" }, cycle);
    const first = queue.enqueue(repositoryId, 7, true);
    const second = queue.enqueue(repositoryId, 8, true);
    const third = queue.enqueue(repositoryId, 9, true);

    queue.reorder([third.runId, second.runId]);
    expect(queue.snapshot().queued.map((entry) => entry.runId)).toEqual([third.runId, second.runId]);

    queue.cancel(first.runId);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(getRun(db, first.runId)).toBeNull();
    expect(seen).toEqual([first.runId, third.runId]);

    queue.stopAll();
    await queue.whenIdle();
    expect(queue.snapshot()).toEqual({ running: null, queued: [], paused: [] });
    expect([first, second, third].map((entry) => getRun(db, entry.runId))).toEqual([null, null, null]);
  });

  it("pauses the running review, lets the next one run, and resumes it at the top", async () => {
    const { seen, cycle } = holding();
    const queue = new AgentQueue(db, { dataDir: "unused" }, cycle);
    const urgent = queue.enqueue(repositoryId, 7, true);
    const next = queue.enqueue(repositoryId, 8, true);

    expect(queue.pause(urgent.runId)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(queue.snapshot()).toMatchObject({ running: { runId: next.runId }, paused: [{ runId: urgent.runId }] });

    expect(queue.resume(urgent.runId)).toBe(true);
    expect(queue.snapshot().queued.map((entry) => entry.runId)).toEqual([urgent.runId]);
    queue.cancel(next.runId);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(seen).toEqual([urgent.runId, next.runId, urgent.runId]);
    queue.stopAll();
    await queue.whenIdle();
  });

  it("resumes a paused review instead of starting another when played again", () => {
    const queue = new AgentQueue(db, { dataDir: "unused" }, async () => undefined);
    const runId = createRun(db, repositoryId, 7, "review", true, NOW);
    updateRun(db, runId, { pausedAt: NOW });

    expect(queue.enqueue(repositoryId, 7, true).runId).toBe(runId);
    expect(getRun(db, runId)?.pausedAt).toBeNull();
  });
});

describe("resuming a paused review", () => {
  it("keeps the finished pass, resumes the one in progress with its session, and discards nothing", async () => {
    let verifyCalls = 0;
    const context = setup({
      review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] },
      verify: { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] },
    });
    const { db, runId, dependencies } = context;
    const seenArgs: string[][] = [];
    const run = dependencies.run!;
    dependencies.run = async (options) => {
      seenArgs.push([...options.args]);
      const isVerify = options.args.join(" ").includes('"checks"');
      if (isVerify && verifyCalls++ === 0) {
        return { status: "paused", error: null, result: null };
      }
      return run(options);
    };

    await cycle(db, runId, dependencies);
    const paused = getRun(db, runId)!;
    expect(paused.pausedAt).not.toBeNull();
    expect(Object.keys(paused.sessions).sort()).toEqual(["review", "verify"]);
    expect(Object.keys(paused.outputs)).toEqual(["review"]);

    updateRun(db, runId, { pausedAt: null });
    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "done", decision: "request_changes" });
    expect(context.passes).toEqual(["review", "verify"]);
    const last = seenArgs.at(-1)!;
    expect(last[last.indexOf("--resume") + 1]).toBe(paused.sessions["verify"]);
  });

  it("discards earlier reviews of the pull request when a new one starts, but not a revision's chain", async () => {
    const context = setup({ review: { summary: "", verdict: "approve", reason: "", comments: [] } });
    const { db, repositoryId, dependencies } = context;
    const older = context.runId;
    const newer = createRun(db, repositoryId, 7, "review", true, NOW);

    await cycle(db, newer, dependencies);
    expect(getRun(db, older)).toBeNull();

    const revision = createRun(db, repositoryId, 7, "review", true, NOW, { parentRunId: newer, personNote: "Why?" });
    await cycle(db, revision, { ...dependencies, run: async () => ({
      status: "done",
      error: null,
      result: { kind: "result", isError: false, subtype: "success", text: null, structured: { summary: "", verdict: "approve", reason: "", comments: [], threads: [], reply_to_person: "Because." }, costUsd: 0, turns: 1, durationMs: 1, models: [] },
    }) });
    expect(getRun(db, newer)).not.toBeNull();
  });
});

describe("losing the pull request to another reviewer", () => {
  const jefferson = [{ user: { ref: "other", name: "Other Reviewer" }, verdict: "approved" as const, updatedAt: null }];
  const doubtful = {
    summary: "",
    verdict: "approve",
    reason: "",
    comments: [{ ...blocking, doubt: "May be intended." }],
  };
  const keep = { checks: [{ index: 0, outcome: "keep", body: null, reason: "" }] };

  it("does not start when another reviewer already filled the slot", async () => {
    const { db, runId, passes, dependencies } = setup({ review: {}, detailReviewers: jefferson });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "slot_taken", params: { reviewer: "Other Reviewer" } } });
    expect(passes).toEqual([]);
  });

  it("stops before the second pass when the slot was taken during the first", async () => {
    const { db, runId, passes, dependencies } = setup({ review: { summary: "", verdict: "request_changes", reason: "", comments: [blocking] }, verify: keep, reviewers: jefferson });

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "slot_taken" } });
    expect(passes).toEqual(["review"]);
  });

  it("posts nothing when the slot was taken right before acting", async () => {
    const { db, repositoryId, dependencies, calls } = setup({ review: { summary: "Fine.", verdict: "approve", reason: "", comments: [] }, reviewers: jefferson });
    writeAgentSettings(db, { rehearsal: false }, NOW);
    const runId = createRun(db, repositoryId, 7, "review", false, NOW);

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "slot_taken" } });
    expect(calls).toEqual([]);
  });

  it("refuses to publish what waited for the person once the slot was taken, and closes it", async () => {
    const answers: Answers = { review: doubtful, verify: keep };
    const { db, runId, calls, dependencies } = setup(answers);
    await cycle(db, runId, dependencies);
    leftForPerson(db, runId);
    chooseComment(db, runComments(db, runId)[0]!.id, "approved", null);
    answers.reviewers = jefferson;

    await expect(publishRun(db, runId, dependencies)).rejects.toThrow(/Other Reviewer reviewed this pull request first/);

    expect(calls).toEqual([]);
    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "slot_taken" } });
  });

  it("keeps a second review going, since the pull request stays mine once I asked for changes", async () => {
    const { db, repositoryId, dependencies, calls } = setup({ review: { summary: "Fixed.", verdict: "approve", reason: "", comments: [], threads: [] }, reviewers: jefferson, detailReviewers: jefferson, freshHead: "abc123" });
    writeAgentSettings(db, { rehearsal: false }, NOW);
    recordReview(db, repositoryId, 7, "old999", "changes_requested", "2026-11-30T12:00:00.000Z");
    const runId = createRun(db, repositoryId, 7, "review", false, NOW);

    await cycle(db, runId, dependencies);

    expect(getRun(db, runId)?.status).toBe("done");
    expect(calls[0]).toBe("submit:0:approved");
  });

  it("lets what waits for the person expire when another reviewer takes the slot or the pull request closes", async () => {
    const { db, runId, repositoryId, dependencies } = setup({ review: doubtful, verify: keep });
    await cycle(db, runId, dependencies);
    leftForPerson(db, runId);

    expect(expireNeedsYou(db, NOW)).toEqual([]);
    expect(getRun(db, runId)?.status).toBe("needs_you");

    db.prepare("INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 7, 'other', 'Other Reviewer', 'approved', ?)").run(repositoryId, NOW);
    expect(expireNeedsYou(db, NOW)).toEqual([{ runId, repositoryId, number: 7 }]);
    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "slot_taken", params: { reviewer: "Other Reviewer" } } });
    expect(publishable(getRun(db, runId)!)).toBe(false);
  });

  it("lets it expire when the pull request was merged", async () => {
    const { db, runId, repositoryId, dependencies } = setup({ review: doubtful, verify: keep });
    await cycle(db, runId, dependencies);
    leftForPerson(db, runId);
    db.prepare("UPDATE pull_request SET state = 'merged' WHERE repository_id = ? AND number = 7").run(repositoryId);

    expect(expireNeedsYou(db, NOW)).toHaveLength(1);
    expect(getRun(db, runId)).toMatchObject({ status: "skipped", failure: { code: "pr_not_open" } });
  });
});
