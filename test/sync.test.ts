import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import type { Provider, PullRequest, ReviewComment } from "../src/providers/types.ts";
import { syncRepository } from "../src/sync/sync.ts";
import { listEvents } from "../src/db/store.ts";
import { writeEvent } from "../src/service/records.ts";

const REPO = { id: 1, name: "app" };

class FakeProvider implements Provider {
  readonly kind = "bitbucket" as const;
  open: PullRequest[] = [];
  final = new Map<number, PullRequest | null>();
  getCalls: number[] = [];
  comments = new Map<number, ReviewComment[]>();
  commentCalls: number[] = [];

  cloneUrl(repository: string): string {
    return `https://example.test/acme/${repository}.git`;
  }
  gitCredentials() {
    return { username: "x-token-auth", token: "t" };
  }
  async currentIdentity() {
    return { ref: "me", name: "Me" };
  }
  async capabilities() {
    return { scopes: [], credentialType: null, identity: null, identityReason: null };
  }
  async repositoryExists() {
    return true;
  }
  async branchExists() {
    return true;
  }
  async listOpenPullRequests(): Promise<PullRequest[]> {
    return this.open;
  }
  async getPullRequest(_repository: string, number: number): Promise<PullRequest | null> {
    this.getCalls.push(number);
    return this.final.get(number) ?? null;
  }
  async listComments(_repository: string, number: number): Promise<ReviewComment[]> {
    this.commentCalls.push(number);
    return this.comments.get(number) ?? [];
  }
  async setVerdict(): Promise<void> {}
  async merge(): Promise<void> {}

  async pullRequestDetail(): Promise<null> {
    return null;
  }

  readonly features = { inlineOutsideDiff: true, requestChangesBody: false, tasks: true, mergeStrategies: ["merge_commit" as const] };

  async submitReview(): Promise<{ comments: never[]; verdictError: null }> {
    return { comments: [], verdictError: null };
  }
  async listRepositories(): Promise<{ name: string; fullName: string }[]> {
    return [];
  }
  async searchBranches(): Promise<string[]> {
    return [];
  }
}

function pullRequest(overrides: Partial<PullRequest> & { number: number }): PullRequest {
  return {
    title: `PR ${overrides.number}`,
    author: { ref: "u:1", name: "Author" },
    sourceBranch: "feature",
    targetBranch: "main",
    head: "aaaa1111",
    url: `https://example.test/${overrides.number}`,
    draft: false,
    fork: false,
    state: "open",
    createdAt: "2026-11-20T10:00:00Z",
    updatedAt: null,
    reviewers: [],
    ...overrides,
  };
}

describe("syncRepository", () => {
  let db: Database;
  let provider: FakeProvider;

  beforeEach(() => {
    db = openDatabase(":memory:");
    db.prepare(
      `INSERT INTO connection (provider, host, workspace, label, identity_ref, token, token_set_at, created_at)
       VALUES ('bitbucket', 'h', 'w', 'l', 'me', 't', 'now', 'now')`,
    ).run();
    db.prepare(
      "INSERT INTO repository (connection_id, name, created_at) VALUES (1, 'app', 'now')",
    ).run();
    provider = new FakeProvider();
  });

  it("stores what it finds and reports it as newly discovered", async () => {
    provider.open = [pullRequest({ number: 1 }), pullRequest({ number: 2 })];

    const result = await syncRepository(db, provider, REPO, "t1");

    expect(result.discovered).toEqual([1, 2]);
    expect(result.open).toBe(2);
    expect(count(db, "pull_request")).toBe(2);
  });

  it("remembers which pull requests come from a fork", async () => {
    provider.open = [pullRequest({ number: 1, fork: true }), pullRequest({ number: 2 })];

    await syncRepository(db, provider, REPO, "t1");

    expect(db.prepare("SELECT number, fork FROM pull_request ORDER BY number").all()).toEqual([
      { number: 1, fork: 1 },
      { number: 2, fork: 0 },
    ]);
  });

  it("reports a new head as a push, and only once", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [pullRequest({ number: 1, head: "bbbb2222", title: "Renamed" })];
    const second = await syncRepository(db, provider, REPO, "t2");
    const third = await syncRepository(db, provider, REPO, "t3");

    expect(second.pushed).toEqual([1]);
    expect(second.discovered).toEqual([]);
    expect(third.pushed).toEqual([]);
    expect(row(db, "SELECT head, title FROM pull_request WHERE number = 1")).toEqual({
      head: "bbbb2222",
      title: "Renamed",
    });
  });

  it("keeps the review when the author pushes, instead of cascading it away", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
       VALUES (1, 1, 't1', 'aaaa1111', 'author', 'changes_requested')`,
    ).run();

    provider.open = [pullRequest({ number: 1, head: "bbbb2222" })];
    await syncRepository(db, provider, REPO, "t2");

    expect(row(db, "SELECT my_verdict, reviewed_head FROM review WHERE number = 1")).toEqual({
      my_verdict: "changes_requested",
      reviewed_head: "aaaa1111",
    });
  });

  it("replaces reviewers so a removed one disappears", async () => {
    provider.open = [
      pullRequest({
        number: 1,
        reviewers: [
          { user: { ref: "u:2", name: "A" }, verdict: "approved", updatedAt: null },
          { user: { ref: "u:3", name: "B" }, verdict: null, updatedAt: null },
        ],
      }),
    ];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [
      pullRequest({
        number: 1,
        reviewers: [{ user: { ref: "u:3", name: "B" }, verdict: "changes_requested", updatedAt: null }],
      }),
    ];
    await syncRepository(db, provider, REPO, "t2");

    const reviewers = db
      .prepare("SELECT user_ref, verdict FROM pr_reviewer WHERE number = 1 ORDER BY user_ref")
      .all() as { user_ref: string; verdict: string | null }[];

    expect(reviewers).toEqual([{ user_ref: "u:3", verdict: "changes_requested" }]);
  });

  it("keeps a reviewer who has not decided", async () => {
    provider.open = [
      pullRequest({
        number: 1,
        reviewers: [{ user: { ref: "u:3", name: "B" }, verdict: null, updatedAt: null }],
      }),
    ];

    await syncRepository(db, provider, REPO, "t1");

    expect(count(db, "pr_reviewer")).toBe(1);
  });

  it("remembers who was added as a reviewer", async () => {
    provider.open = [
      pullRequest({
        number: 1,
        reviewers: [
          { user: { ref: "u:3", name: "B" }, verdict: null, updatedAt: null, requested: true },
          { user: { ref: "u:4", name: "C" }, verdict: null, updatedAt: "2026-11-21T10:00:00Z" },
        ],
      }),
    ];

    await syncRepository(db, provider, REPO, "t1");

    expect(db.prepare("SELECT user_ref, requested FROM pr_reviewer ORDER BY user_ref").all()).toEqual([
      { user_ref: "u:3", requested: 1 },
      { user_ref: "u:4", requested: 0 },
    ]);
  });

  it("reports a pull request I was just asked to review, once, and not on its first sight", async () => {
    const me = { user: { ref: "me", name: "Me" }, verdict: null, updatedAt: null, requested: true as const };
    provider.open = [pullRequest({ number: 1 }), pullRequest({ number: 2, reviewers: [me] })];
    expect((await syncRepository(db, provider, REPO, "t1")).requested).toEqual([]);

    provider.open = [pullRequest({ number: 1, reviewers: [me] }), pullRequest({ number: 2, reviewers: [me] })];
    expect((await syncRepository(db, provider, REPO, "t2")).requested).toEqual([1]);
    expect((await syncRepository(db, provider, REPO, "t3")).requested).toEqual([]);
  });

  it("asks the provider what became of a pull request that left the open set", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [];
    provider.final.set(1, pullRequest({ number: 1, state: "merged", title: "Done" }));
    const result = await syncRepository(db, provider, REPO, "t2");

    expect(provider.getCalls).toEqual([1]);
    expect(result.departed).toEqual([{ number: 1, title: "Done", state: "merged", by: null }]);
  });

  it("names who opened a pull request and who merged it, as the provider tells", async () => {
    provider.open = [pullRequest({ number: 1, author: { ref: "u:1", name: "Some Author" } })];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [];
    provider.final.set(1, pullRequest({ number: 1, state: "merged", closedBy: { ref: "u:2", name: "Some Reviewer" } }));
    await syncRepository(db, provider, REPO, "t2");

    expect(db.prepare("SELECT type, detail, actor, actor_name FROM event ORDER BY id").all()).toEqual([
      { type: "discovered", detail: null, actor: "sync", actor_name: "Some Author" },
      { type: "departed", detail: "merged", actor: "sync", actor_name: "Some Reviewer" },
    ]);
  });

  it("treats a pull request the provider no longer returns as closed", async () => {
    provider.open = [pullRequest({ number: 1, title: "Gone" })];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [];
    const result = await syncRepository(db, provider, REPO, "t2");

    expect(result.departed).toEqual([{ number: 1, title: "Gone", state: "closed", by: null }]);
  });

  it("reports a departure once, then drops it on the next run", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");

    provider.open = [];
    provider.final.set(1, pullRequest({ number: 1, state: "merged" }));
    const reporting = await syncRepository(db, provider, REPO, "t2");

    expect(reporting.departed).toHaveLength(1);
    expect(count(db, "pull_request")).toBe(1);

    const next = await syncRepository(db, provider, REPO, "t3");

    expect(next.pruned).toEqual([1]);
    expect(next.departed).toEqual([]);
    expect(count(db, "pull_request")).toBe(0);
    expect(count(db, "event")).toBe(2);
  });

  it("does not report a departure twice if the pull request stays gone", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");
    provider.open = [];
    provider.final.set(1, pullRequest({ number: 1, state: "merged" }));
    await syncRepository(db, provider, REPO, "t2");

    const third = await syncRepository(db, provider, REPO, "t3");

    expect(third.departed).toEqual([]);
    expect(provider.getCalls).toEqual([1]);
  });

  it("records events for what happened, and keeps them after the pull request is gone", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");
    provider.open = [pullRequest({ number: 1, head: "bbbb2222" })];
    await syncRepository(db, provider, REPO, "t2");

    expect(types(db)).toEqual(["discovered", "head_changed"]);

    provider.open = [];
    provider.final.set(1, pullRequest({ number: 1, state: "merged" }));
    await syncRepository(db, provider, REPO, "t3");

    expect(types(db)).toEqual(["discovered", "head_changed", "departed"]);

    await syncRepository(db, provider, REPO, "t4");

    expect(count(db, "pull_request")).toBe(0);
    expect(types(db)).toEqual(["discovered", "head_changed", "departed"]);
    expect(db.prepare("SELECT DISTINCT actor, title, url FROM event").all()).toEqual([
      { actor: "sync", title: pullRequest({ number: 1 }).title, url: pullRequest({ number: 1 }).url },
    ]);
  });

  describe("what other people do on the provider", () => {
    const person = (verdict: "approved" | "changes_requested" | null, updatedAt: string | null) => ({
      user: { ref: "u:2", name: "Reviewer" },
      verdict,
      updatedAt,
    });
    const said = (...at: string[]) =>
      provider.comments.set(1, at.map((postedAt, index) => ({ externalId: String(index), author: { ref: "u:2", name: "Reviewer" }, path: null, line: null, body: "x", postedAt })));
    const observed = () =>
      db.prepare("SELECT type, at, actor, actor_name AS actorName, detail FROM event WHERE type <> 'discovered' AND type <> 'head_changed' ORDER BY id").all();

    it("logs a comment or reply as the person who made it, at the time the provider gives", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [{ ...person(null, null), requested: true }] })];
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T10:00:00.123456+00:00")] })];
      said("2026-11-21T10:00:00.123456+00:00");
      await syncRepository(db, provider, REPO, "t2");
      await syncRepository(db, provider, REPO, "t3");
      expect(provider.commentCalls).toEqual([1]);

      expect(observed()).toEqual([
        { type: "commented", at: "2026-11-21T10:00:00.123Z", actor: "sync", actorName: "Reviewer", detail: JSON.stringify({ observed: true }) },
      ]);
    });

    it("logs each new participation, not only the first", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T10:00:00Z")] })];
      said("2026-11-21T10:00:00Z");
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T11:00:00Z")] })];
      said("2026-11-21T10:00:00Z", "2026-11-21T11:00:00Z");
      await syncRepository(db, provider, REPO, "t2");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T12:00:00Z")] })];
      said("2026-11-21T10:00:00Z", "2026-11-21T11:00:00Z", "2026-11-21T12:00:00Z");
      await syncRepository(db, provider, REPO, "t3");

      expect(observed()).toEqual([
        expect.objectContaining({ type: "commented", at: "2026-11-21T11:00:00.000Z" }),
        expect.objectContaining({ type: "commented", at: "2026-11-21T12:00:00.000Z" }),
      ]);
    });

    it("does not log a comment when the participation moved without one, as when a thread of theirs is resolved", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T10:00:00Z")] })];
      said("2026-11-21T10:00:00Z");
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T11:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t2");

      expect(observed()).toEqual([]);
      expect(db.prepare("SELECT commented_at AS commentedAt FROM pr_reviewer WHERE user_ref = 'u:2'").get()).toEqual({ commentedAt: "2026-11-21T10:00:00.000Z" });
    });

    it("does not replay old comments when it first reads them for rows stored before it did", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T10:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t1");
      db.exec("UPDATE pr_reviewer SET commented_at = NULL, comments_checked_on = NULL");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T11:00:00Z")] })];
      said("2026-11-21T11:00:00Z");
      await syncRepository(db, provider, REPO, "t2");

      expect(observed()).toEqual([]);
      expect(db.prepare("SELECT commented_at AS commentedAt FROM pr_reviewer WHERE user_ref = 'u:2'").get()).toEqual({ commentedAt: "2026-11-21T11:00:00.000Z" });
    });

    it("logs a verdict given, changed or taken back, and not a comment on top of it", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T10:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [pullRequest({ number: 1, reviewers: [person("changes_requested", "2026-11-21T11:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t2");
      provider.open = [pullRequest({ number: 1, reviewers: [person("approved", "2026-11-21T12:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t3");
      provider.open = [pullRequest({ number: 1, reviewers: [person(null, "2026-11-21T13:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t4");

      expect(observed()).toEqual([
        { type: "request_changes", at: "2026-11-21T11:00:00.000Z", actor: "sync", actorName: "Reviewer", detail: null },
        { type: "approve", at: "2026-11-21T12:00:00.000Z", actor: "sync", actorName: "Reviewer", detail: null },
        { type: "clear_verdict", at: "2026-11-21T13:00:00.000Z", actor: "sync", actorName: "Reviewer", detail: null },
      ]);
    });

    it("does not blame the reviewer when a push resets the approval", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person("approved", "2026-11-21T10:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [pullRequest({ number: 1, head: "bbbb2222", reviewers: [person(null, "2026-11-21T10:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t2");

      expect(observed()).toEqual([]);
      expect(types(db)).toEqual(["discovered", "head_changed"]);
    });

    it("does not replay what was already there when a pull request is first seen", async () => {
      provider.open = [pullRequest({ number: 1, reviewers: [person("approved", "2026-11-21T10:00:00Z")] })];
      await syncRepository(db, provider, REPO, "t1");

      expect(types(db)).toEqual(["discovered"]);
    });

    it("leaves out my own actions, which the app logs when it takes them, and bots", async () => {
      provider.open = [
        pullRequest({
          number: 1,
          reviewers: [
            { user: { ref: "me", name: "Me" }, verdict: null, updatedAt: null },
            { user: { ref: "u:9", name: "Build bot", bot: true }, verdict: null, updatedAt: null },
          ],
        }),
      ];
      await syncRepository(db, provider, REPO, "t1");
      provider.open = [
        pullRequest({
          number: 1,
          reviewers: [
            { user: { ref: "me", name: "Me" }, verdict: "approved", updatedAt: "2026-11-21T10:00:00Z" },
            { user: { ref: "u:9", name: "Build bot", bot: true }, verdict: null, updatedAt: "2026-11-21T10:00:00Z" },
          ],
        }),
      ];
      await syncRepository(db, provider, REPO, "t2");

      expect(observed()).toEqual([]);
    });

    it("lists the log by when things happened, so a reply seen late still sits before what followed it", () => {
      writeEvent(db, 1, 1, "approve", "2026-11-21T12:00:00.000Z", null, "reviewer_agent");
      writeEvent(db, 1, 1, "commented", "2026-11-21T11:00:00.000Z", JSON.stringify({ observed: true }), "sync", "Reviewer");

      expect(listEvents(db).map((event) => event.type)).toEqual(["approve", "commented"]);
    });
  });

  it("stores a pull request that targets something other than the base branch", async () => {
    provider.open = [pullRequest({ number: 1, targetBranch: "qa" })];

    await syncRepository(db, provider, REPO, "t1");

    expect(row(db, "SELECT target_branch FROM pull_request WHERE number = 1")).toEqual({
      target_branch: "qa",
    });
  });

  it("leaves the database untouched when the provider fails mid-run", async () => {
    provider.open = [pullRequest({ number: 1 })];
    await syncRepository(db, provider, REPO, "t1");

    provider.listOpenPullRequests = async () => {
      throw new Error("network down");
    };

    await expect(syncRepository(db, provider, REPO, "t2")).rejects.toThrow("network down");
    expect(count(db, "pull_request")).toBe(1);
  });
});

function count(db: Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function row(db: Database, sql: string): unknown {
  return db.prepare(sql).get();
}

function types(db: Database): string[] {
  const rows = db.prepare("SELECT type FROM event ORDER BY id").all() as { type: string }[];
  return rows.map((r) => r.type);
}

describe("syncRepository with a head resolver", () => {
  const full = "3f9c2a7b1d4e5f60718293a4b5c6d7e8f9012345";

  it("stores the head the resolver settles on instead of the one the provider reported", async () => {
    const db = openDatabase(":memory:");
    db.prepare("INSERT INTO connection (id, provider, host, workspace, label, identity_ref, token, token_set_at, created_at) VALUES (1, 'bitbucket', 'h', 'w', 'l', 'me', 't', 'n', 'n')").run();
    db.prepare("INSERT INTO repository (id, connection_id, name, created_at) VALUES (1, 1, 'app', 'n')").run();
    const provider = new FakeProvider();
    provider.open = [pullRequest({ number: 1, head: "aaaa1111bbbb" })];

    await syncRepository(db, provider, REPO, "t1", { resolveHead: async () => full });

    expect(db.prepare("SELECT head FROM pull_request WHERE number = 1").get()).toEqual({ head: full });
  });

  it("does not report a push when only the length of the hash changed", async () => {
    const db = openDatabase(":memory:");
    db.prepare("INSERT INTO connection (id, provider, host, workspace, label, identity_ref, token, token_set_at, created_at) VALUES (1, 'bitbucket', 'h', 'w', 'l', 'me', 't', 'n', 'n')").run();
    db.prepare("INSERT INTO repository (id, connection_id, name, created_at) VALUES (1, 1, 'app', 'n')").run();
    const provider = new FakeProvider();

    provider.open = [pullRequest({ number: 1, head: full })];
    await syncRepository(db, provider, REPO, "t1");
    provider.open = [pullRequest({ number: 1, head: full.slice(0, 12) })];
    const second = await syncRepository(db, provider, REPO, "t2");

    expect(second.pushed).toEqual([]);
  });
});
