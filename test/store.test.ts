import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import {
  createConnection,
  createRepository,
  deleteRepository,
  findRepository,
  getConnectionToken,
  listConnections,
  listEvents,
  countEvents,
  clearEvents,
  listQueue,
  listRepositories,
  recordMergeCheck,
  setConnectionToken,
  setRepositoryActive,
} from "../src/db/store.ts";
import { setPolicy } from "../src/rules/store.ts";
import { createRun, updateRun } from "../src/agent/runs.ts";
import { markBaseMergedByAuthor, writeEvent } from "../src/service/records.ts";

const NOW = "2026-11-26T12:00:00.000Z";
const ME = "account:me";

function seed(db: Database): { connectionId: number; repositoryId: number } {
  const connectionId = createConnection(
    db,
    {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      label: "Acme",
      identityRef: ME,
      identityName: "Me",
      token: "super-secret-token-1234",
    },
    NOW,
  );
  const repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
  setPolicy(db, "only_when_requested", repositoryId, false, NOW);
  return { connectionId, repositoryId };
}

function addPullRequest(
  db: Database,
  repositoryId: number,
  overrides: Partial<{
    number: number;
    authorRef: string;
    targetBranch: string;
    draft: number;
    head: string;
    createdAt: string;
  }> = {},
): number {
  const number = overrides.number ?? 1;
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                               target_branch, head, url, draft, state, created_at, seen_at)
     VALUES (?, ?, 'Title', ?, 'Author', 'feature', ?, ?, 'http://x', ?, 'open', ?, ?)`,
  ).run(
    repositoryId,
    number,
    overrides.authorRef ?? "account:author",
    overrides.targetBranch ?? "main",
    overrides.head ?? "aaaa1111",
    overrides.draft ?? 0,
    overrides.createdAt ?? NOW,
    NOW,
  );
  return number;
}

describe("connections", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  it("never hands the token back when listing", () => {
    seed(db);

    const [connection] = listConnections(db);

    expect(connection).toBeDefined();
    expect(JSON.stringify(connection)).not.toContain("super-secret-token-1234");
    expect(connection!.tokenHint).toBe("****1234");
  });

  it("keeps the token readable only through the call that exists to read it", () => {
    const { connectionId } = seed(db);

    expect(getConnectionToken(db, connectionId)).toBe("super-secret-token-1234");
  });

  it("masks a token too short to hint at", () => {
    createConnection(
      db,
      {
        provider: "github",
        host: "api.github.com",
        workspace: "me",
        label: "Mine",
        identityRef: "x",
        identityName: null,
        token: "ab",
      },
      NOW,
    );

    expect(listConnections(db)[0]!.tokenHint).toBe("****");
  });

  it("records when the token was last replaced", () => {
    const { connectionId } = seed(db);

    setConnectionToken(db, connectionId, "a-new-token-5678", "2026-12-01T00:00:00.000Z");
    const [connection] = listConnections(db);

    expect(connection!.tokenHint).toBe("****5678");
    expect(connection!.tokenSetAt).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("repositories", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  it("deletes a repository together with everything recorded about it", () => {
    const { repositoryId } = seed(db);
    addPullRequest(db, repositoryId);
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, verdict) VALUES (?, 1, 'r1', 'approved')`,
    ).run(repositoryId);
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, my_verdict) VALUES (?, 1, ?, 'h', 'approved')`,
    ).run(repositoryId, NOW);
    db.prepare(
      `INSERT INTO review_comment (repository_id, number, external_id, body, posted_at) VALUES (?, 1, 'c1', 'b', ?)`,
    ).run(repositoryId, NOW);
    recordMergeCheck(db, repositoryId, 1, { conflict: "clean", commitsBehind: 0 }, NOW);
    db.prepare("INSERT INTO event (repository_id, number, type, at) VALUES (?, 1, 'discovered', ?)").run(
      repositoryId,
      NOW,
    );
    db.prepare(
      `INSERT INTO rule (type, scope, scope_id, key, created_at, updated_at) VALUES ('filter', 'repository', ?, 'k', ?, ?)`,
    ).run(repositoryId, NOW, NOW);

    deleteRepository(db, repositoryId);

    for (const table of ["repository", "pull_request", "pr_reviewer", "review", "review_comment", "merge_check", "event", "rule"]) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(n, table).toBe(0);
    }
    expect(listConnections(db)).toHaveLength(1);
  });

  it("leaves the other repositories alone", () => {
    const { connectionId, repositoryId } = seed(db);
    const other = createRepository(db, { connectionId, name: "other" }, NOW);
    addPullRequest(db, other);

    deleteRepository(db, repositoryId);

    expect(listRepositories(db).map((item) => item.name)).toEqual(["other"]);
    expect(listQueue(db)).toHaveLength(1);
  });
});

describe("listQueue", () => {
  let db: Database;
  let repositoryId: number;

  beforeEach(() => {
    db = openDatabase(":memory:");
    repositoryId = seed(db).repositoryId;
  });

  it("classifies each pull request and says which rule decided", () => {
    setPolicy(db, "target_branch", repositoryId, "main", NOW);
    addPullRequest(db, repositoryId, { number: 1 });
    addPullRequest(db, repositoryId, { number: 2, targetBranch: "qa" });
    addPullRequest(db, repositoryId, { number: 3, authorRef: ME });
    addPullRequest(db, repositoryId, { number: 4, draft: 1 });

    const queue = listQueue(db);
    const byNumber = new Map(queue.map((item) => [item.number, item.classification]));

    expect(byNumber.get(1)!.state).toBe("awaiting_review");
    expect(byNumber.get(2)!.state).toBe("stacked");
    expect(byNumber.get(3)!.state).toBe("mine");
    expect(byNumber.get(4)!.state).toBe("blocked_draft");
    expect(byNumber.get(2)!.detail).toEqual({ target: "qa", base: "main" });
  });

  it("sets aside a pull request I am not a reviewer on when the repository asks for it", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    addPullRequest(db, repositoryId, { number: 2 });
    db.prepare(
      "INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at, requested) VALUES (?, 2, ?, 'Me', NULL, NULL, 1)",
    ).run(repositoryId, ME);

    const states = (): string[] => listQueue(db).map((item) => item.classification.state);
    expect(states()).toEqual(["awaiting_review", "awaiting_review"]);

    setPolicy(db, "only_when_requested", repositoryId, true, NOW);
    expect(states()).toEqual(["not_requested", "awaiting_review"]);
  });

  it("says a review the agent left for me needs me, also on a pull request I was not asked to review", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    setPolicy(db, "only_when_requested", repositoryId, true, NOW);
    const runId = createRun(db, repositoryId, 1, "review", false, NOW);
    updateRun(db, runId, { status: "needs_you", head: "aaaa1111" });

    expect(listQueue(db)[0]).toMatchObject({ classification: { state: "not_requested" }, needsYou: true });
  });

  it("keeps waiting on the author when all they pushed since my request was a merge of the base", () => {
    addPullRequest(db, repositoryId, { number: 1, head: "bbbb2222" });
    db.prepare(
      "INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict) VALUES (?, 1, ?, 'aaaa1111', 'author', 'changes_requested')",
    ).run(repositoryId, NOW);
    expect(listQueue(db)[0]?.classification).toMatchObject({ state: "awaiting_review", rule: "pushed_after_review" });

    markBaseMergedByAuthor(db, repositoryId, 1, "bbbb2222");

    expect(listQueue(db)[0]?.classification).toMatchObject({ state: "awaiting_author", rule: "changes_requested" });
  });

  it("uses the merge check when one has been recorded", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    recordMergeCheck(db, repositoryId, 1, { conflict: "conflict", commitsBehind: 3 }, NOW);

    const [item] = listQueue(db);

    expect(item!.classification.state).toBe("blocked_conflict");
    expect(item!.commitsBehind).toBe(3);
    expect(item!.checkedAt).toBe(NOW);
  });

  it("replaces a merge check rather than accumulating them", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    recordMergeCheck(db, repositoryId, 1, { conflict: "conflict", commitsBehind: 3 }, NOW);
    recordMergeCheck(db, repositoryId, 1, { conflict: "clean", commitsBehind: 0 }, "later");

    const [item] = listQueue(db);

    expect(item!.conflict).toBe("clean");
    expect(item!.checkedAt).toBe("later");
    expect((db.prepare("SELECT COUNT(*) AS n FROM merge_check").get() as { n: number }).n).toBe(1);
  });

  it("carries the reviewers, including the undecided ones", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict)
       VALUES (?, 1, 'r1', 'Reviewer', 'approved'), (?, 1, 'r2', 'Undecided', NULL)`,
    ).run(repositoryId, repositoryId);

    const [item] = listQueue(db);

    expect(item!.reviewers).toHaveLength(2);
    expect(item!.reviewers.find((r) => r.userRef === "r2")!.verdict).toBeNull();
  });

  it("takes my verdict from what the provider reports, not only from my own record", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict)
       VALUES (?, 1, ?, 'Me', 'changes_requested')`,
    ).run(repositoryId, ME);

    const [item] = listQueue(db);

    expect(item!.myVerdict).toBe("changes_requested");
    expect(item!.classification.state).toBe("awaiting_author");
  });

  it("falls back to my own record when the provider does not list me as a reviewer", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, my_verdict)
       VALUES (?, 1, ?, 'aaaa1111', 'approved')`,
    ).run(repositoryId, NOW);

    expect(listQueue(db)[0]!.classification.state).toBe("ready_to_merge");
  });

  it("lets a dismissed approval go, sending the pull request back to review", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, my_verdict)
       VALUES (?, 1, ?, 'aaaa1111', 'approved')`,
    ).run(repositoryId, NOW);
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict)
       VALUES (?, 1, ?, 'Me', NULL)`,
    ).run(repositoryId, ME);

    const [item] = listQueue(db);

    expect(item!.myVerdict).toBeNull();
    expect(item!.classification.state).not.toBe("ready_to_merge");
  });

  it("keeps my change request when the provider stops showing it, so the next review is a second review", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, my_verdict)
       VALUES (?, 1, ?, 'aaaa1111', 'changes_requested')`,
    ).run(repositoryId, NOW);
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict)
       VALUES (?, 1, ?, 'Me', NULL)`,
    ).run(repositoryId, ME);

    expect(listQueue(db)[0]!.myVerdict).toBe("changes_requested");
  });

  it("counts the comments still open", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO review_comment (repository_id, number, external_id, body, posted_at, resolved)
       VALUES (?, 1, 'c1', 'open one', ?, NULL), (?, 1, 'c2', 'done', ?, 1)`,
    ).run(repositoryId, NOW, repositoryId, NOW);

    expect(listQueue(db)[0]!.openComments).toBe(1);
  });

  it("leaves out a repository that was switched off, and brings it back when switched on", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare("INSERT INTO event (repository_id, number, type, at) VALUES (?, 1, 'discovered', ?)").run(
      repositoryId,
      NOW,
    );

    setRepositoryActive(db, repositoryId, false);
    expect(listQueue(db)).toHaveLength(0);
    expect(listEvents(db)).toHaveLength(0);

    setRepositoryActive(db, repositoryId, true);
    expect(listQueue(db)).toHaveLength(1);
    expect(listEvents(db)).toHaveLength(1);
  });

  it("pages the activity from the newest, with the total", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    const insert = db.prepare("INSERT INTO event (repository_id, number, type, at, detail) VALUES (?, 1, 'synced', ?, ?)");
    for (let index = 1; index <= 5; index++) insert.run(repositoryId, NOW, String(index));

    expect(countEvents(db)).toBe(5);
    expect(listEvents(db, 2, 0).map((event) => event.detail)).toEqual(["5", "4"]);
    expect(listEvents(db, 2, 4).map((event) => event.detail)).toEqual(["1"]);
  });

  it("filters and clears the activity of one repository, leaving the others", () => {
    const owner = db.prepare("SELECT connection_id FROM repository WHERE id = ?").get(repositoryId) as { connection_id: number };
    const otherId = createRepository(db, { connectionId: owner.connection_id, name: "other" }, NOW);
    addPullRequest(db, repositoryId, { number: 1 });
    addPullRequest(db, otherId, { number: 2 });
    writeEvent(db, repositoryId, 1, "synced", NOW, null);
    writeEvent(db, otherId, 2, "merged", NOW, null, "reviewer_agent");

    expect(countEvents(db, otherId)).toBe(1);
    expect(listEvents(db, 10, 0, otherId)).toMatchObject([{ number: 2, type: "merged", actor: "reviewer_agent", title: expect.any(String) }]);

    expect(clearEvents(db, otherId)).toBe(1);
    expect(countEvents(db)).toBe(1);
    expect(clearEvents(db, null)).toBe(1);
    expect(countEvents(db)).toBe(0);
  });

  it("leaves out anything that is no longer open", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare("UPDATE pull_request SET state = 'merged' WHERE number = 1").run();

    expect(listQueue(db)).toHaveLength(0);
  });

  it("orders by age, oldest first", () => {
    addPullRequest(db, repositoryId, { number: 9, createdAt: "2026-11-01T00:00:00Z" });
    addPullRequest(db, repositoryId, { number: 2, createdAt: "2026-11-20T00:00:00Z" });

    expect(listQueue(db).map((item) => item.number)).toEqual([9, 2]);
  });
});

describe("re-adding a repository", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  it("starts from nothing after a delete", () => {
    const { connectionId, repositoryId } = seed(db);
    addPullRequest(db, repositoryId);
    deleteRepository(db, repositoryId);

    createRepository(db, { connectionId, name: "app" }, NOW);

    expect(listRepositories(db)).toMatchObject([{ name: "app", active: true, policies: { targetBranch: null } }]);
    expect(listQueue(db)).toHaveLength(0);
  });

  it("finds one already followed, so it is not added twice", () => {
    const { connectionId } = seed(db);

    expect(findRepository(db, connectionId, "app")).toMatchObject({ name: "app" });
    expect(findRepository(db, connectionId, "App")).toBeNull();
  });
});
