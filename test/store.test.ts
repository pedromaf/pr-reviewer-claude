import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import {
  createConnection,
  createRepository,
  getConnectionToken,
  listConnections,
  listQueue,
  listRepositories,
  recordMergeCheck,
  removeRepository,
  setConnectionToken,
} from "../src/db/store.ts";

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
  const repositoryId = createRepository(db, { connectionId, name: "app", baseBranch: "main" }, NOW);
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

  it("hides a removed repository but keeps its history", () => {
    const { repositoryId } = seed(db);
    addPullRequest(db, repositoryId);

    removeRepository(db, repositoryId, NOW);

    expect(listRepositories(db)).toHaveLength(0);
    expect(listRepositories(db, { includeRemoved: true })).toHaveLength(1);
    expect(listQueue(db)).toHaveLength(0);

    const rows = db.prepare("SELECT COUNT(*) AS n FROM pull_request").get() as { n: number };
    expect(rows.n).toBe(1);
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

  it("counts the comments still open", () => {
    addPullRequest(db, repositoryId, { number: 1 });
    db.prepare(
      `INSERT INTO review_comment (repository_id, number, external_id, body, posted_at, resolved)
       VALUES (?, 1, 'c1', 'open one', ?, NULL), (?, 1, 'c2', 'done', ?, 1)`,
    ).run(repositoryId, NOW, repositoryId, NOW);

    expect(listQueue(db)[0]!.openComments).toBe(1);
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

  it("revives one that was removed instead of failing on the unique name", () => {
    const { connectionId, repositoryId } = seed(db);
    removeRepository(db, repositoryId, NOW);

    const again = createRepository(db, { connectionId, name: "app", baseBranch: "develop" }, NOW);

    expect(again).toBe(repositoryId);
    const [row] = listRepositories(db);
    expect(row).toMatchObject({ name: "app", baseBranch: "develop", active: true });
  });

  it("keeps whatever was recorded about it while it was away", () => {
    const { connectionId, repositoryId } = seed(db);
    addPullRequest(db, repositoryId);
    removeRepository(db, repositoryId, NOW);

    createRepository(db, { connectionId, name: "app", baseBranch: "main" }, NOW);

    expect(listQueue(db)).toHaveLength(1);
  });
});
