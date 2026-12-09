import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository, listQueue, setRepositoryActive, setRepositoryAutonomous } from "../src/db/store.ts";
import { createRun, updateRun } from "../src/agent/runs.ts";
import { authorStore, createAuthorRun, updateAuthorRun } from "../src/author/runs.ts";
import type { QueueSnapshot } from "../src/agent/runQueue.ts";
import { Autonomous, autonomousRepositories, autonomousStatus, readAutonomous, writeAutonomous } from "../src/service/autonomous.ts";
import { Poller } from "../src/service/poller.ts";
import { setPolicy } from "../src/rules/store.ts";

const NOW = "2026-12-03T12:00:00.000Z";

function seed(db: Database): { first: number; second: number } {
  const connectionId = createConnection(
    db,
    {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      label: "Acme",
      identityRef: "account:me",
      identityName: "Me",
      token: "token-1234",
    },
    NOW,
  );
  const first = createRepository(db, { connectionId, name: "app" }, NOW);
  const second = createRepository(db, { connectionId, name: "web" }, NOW);
  for (const id of [first, second]) setPolicy(db, "only_when_requested", id, false, NOW);
  return { first, second };
}

function addPullRequest(
  db: Database,
  repositoryId: number,
  number: number,
  overrides: Partial<{ head: string; createdAt: string; draft: number; authorRef: string }> = {},
): void {
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                               target_branch, head, url, draft, state, created_at, seen_at)
     VALUES (?, ?, 'Title', ?, 'Author', 'feature', 'main', ?, 'http://x', ?, 'open', ?, ?)`,
  ).run(
    repositoryId,
    number,
    overrides.authorRef ?? "account:author",
    overrides.head ?? "aaaa1111",
    overrides.draft ?? 0,
    overrides.createdAt ?? NOW,
    NOW,
  );
}

class FakeQueue {
  readonly enqueued: { repositoryId: number; number: number; rehearsal: boolean }[] = [];
  state: QueueSnapshot = { running: null, queued: [], paused: [] };

  enqueue(repositoryId: number, number: number, rehearsal: boolean): void {
    this.enqueued.push({ repositoryId, number, rehearsal });
  }

  snapshot(): QueueSnapshot {
    return this.state;
  }
}

describe("autonomous mode", () => {
  let db: Database;
  let ids: { first: number; second: number };
  let queue: FakeQueue;
  let autonomous: Autonomous;

  beforeEach(() => {
    db = openDatabase(":memory:");
    ids = seed(db);
    queue = new FakeQueue();
    autonomous = new Autonomous(db, queue, () => true);
  });

  it("starts off, with no repository chosen", () => {
    expect(readAutonomous(db)).toBe(false);
    expect(autonomousStatus(db)).toEqual({ on: false, repositoryIds: [] });
  });

  it("watches only active repositories that were chosen", () => {
    setRepositoryAutonomous(db, ids.first, true);
    setRepositoryAutonomous(db, ids.second, true);
    setRepositoryActive(db, ids.second, false);

    expect(autonomousRepositories(db)).toEqual([ids.first]);
  });

  it("does nothing while the switch is off", () => {
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1);

    expect(autonomous.repositories()).toEqual([]);
    expect(autonomous.enqueue()).toBe(0);
    expect(queue.enqueued).toEqual([]);
  });

  it("sends every pull request waiting for review in the chosen repositories, oldest first", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1, { createdAt: "2026-12-02T10:00:00.000Z" });
    addPullRequest(db, ids.first, 2, { createdAt: "2026-12-01T10:00:00.000Z" });
    addPullRequest(db, ids.first, 3, { draft: 1 });
    addPullRequest(db, ids.first, 4, { authorRef: "account:me" });
    addPullRequest(db, ids.second, 5);

    expect(autonomous.enqueue()).toBe(2);
    expect(queue.enqueued).toEqual([
      { repositoryId: ids.first, number: 2, rehearsal: true },
      { repositoryId: ids.first, number: 1, rehearsal: true },
    ]);
  });

  it("uses the rehearsal setting as it is when the pull request goes in", () => {
    let rehearsal = false;
    autonomous = new Autonomous(db, queue, () => rehearsal);
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1);

    autonomous.enqueue();
    rehearsal = true;
    addPullRequest(db, ids.first, 2);
    autonomous.enqueue();

    expect(queue.enqueued.map((entry) => entry.rehearsal)).toEqual([false, true]);
  });

  it("leaves alone what the agent already holds", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1);
    addPullRequest(db, ids.first, 2);
    addPullRequest(db, ids.first, 3);
    const entry = (number: number) => ({ runId: number, repositoryId: ids.first, number });
    queue.state = { running: entry(1), queued: [entry(2)], paused: [entry(3)] };

    expect(autonomous.enqueue()).toBe(0);
  });

  it("does not review the same head twice, and reviews again after a new commit", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1, { head: "aaaa1111" });
    const runId = createRun(db, ids.first, 1, "review", true, NOW);
    updateRun(db, runId, { status: "done", head: "aaaa1111" });

    expect(autonomous.enqueue()).toBe(0);

    db.prepare("UPDATE pull_request SET head = 'bbbb2222' WHERE repository_id = ? AND number = 1").run(ids.first);
    expect(autonomous.enqueue()).toBe(1);
  });

  it("reviews again, once, when the author answers my request without a commit", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1, { head: "aaaa1111" });
    const runId = createRun(db, ids.first, 1, "review", false, "2026-12-03T12:00:00.000Z");
    updateRun(db, runId, { status: "done", head: "aaaa1111" });
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict) VALUES (?, 1, ?, 'aaaa1111', 'author', 'changes_requested')`,
    ).run(ids.first, "2026-12-03T12:05:00.000Z");
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 1, 'account:me', 'Me', 'changes_requested', ?)`,
    ).run(ids.first, "2026-12-03T12:05:00.000Z");

    expect(autonomous.enqueue()).toBe(0);

    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, 1, 'account:author', 'Author', NULL, ?)`,
    ).run(ids.first, "2026-12-03T13:00:00.000Z");
    expect(listQueue(db).find((item) => item.number === 1)?.classification.rule).toBe("replied_after_review");
    expect(autonomous.enqueue()).toBe(1);
    expect(autonomous.enqueue()).toBe(0);

    const again = createRun(db, ids.first, 1, "rereview", false, "2026-12-03T13:10:00.000Z");
    updateRun(db, again, { status: "done", head: "aaaa1111" });
    expect(new Autonomous(db, queue, () => true).enqueue()).toBe(0);
  });

  it("tries a failed review once more, but not over and over", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1, { head: "aaaa1111" });
    const runId = createRun(db, ids.first, 1, "review", true, NOW);
    updateRun(db, runId, { status: "failed", head: "aaaa1111" });

    expect(autonomous.enqueue()).toBe(1);
    expect(autonomous.enqueue()).toBe(0);
  });

  it("does not bring back a review I stopped until the head changes", () => {
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
    addPullRequest(db, ids.first, 1);

    expect(autonomous.enqueue()).toBe(1);
    expect(autonomous.enqueue()).toBe(0);
    expect(listQueue(db).find((item) => item.number === 1)?.classification.state).toBe("awaiting_review");
  });
});

describe("needs you", () => {
  let db: Database;
  let repositoryId: number;

  beforeEach(() => {
    db = openDatabase(":memory:");
    repositoryId = seed(db).first;
    addPullRequest(db, repositoryId, 1, { head: "aaaa1111" });
  });

  const needsYou = (): boolean | undefined => listQueue(db).find((item) => item.number === 1)?.needsYou;
  const run = (changes: Parameters<typeof updateRun>[2], rehearsal = false): number => {
    const id = createRun(db, repositoryId, 1, "review", rehearsal, NOW);
    updateRun(db, id, { head: "aaaa1111", ...changes });
    return id;
  };

  it("is false before any review", () => {
    expect(needsYou()).toBe(false);
  });

  it("holds a review the agent handed back, at the head it reviewed", () => {
    run({ status: "needs_you", decision: "needs_you" });
    expect(needsYou()).toBe(true);

    db.prepare("UPDATE pull_request SET head = 'bbbb2222' WHERE repository_id = ? AND number = 1").run(repositoryId);
    expect(needsYou()).toBe(false);
  });

  it("holds a rehearsal until it is applied", () => {
    const id = run({ status: "done", decision: "approve" }, true);
    expect(needsYou()).toBe(true);

    updateRun(db, id, { appliedAt: NOW });
    expect(needsYou()).toBe(false);
  });

  it("leaves failures and runs in progress where they are", () => {
    run({ status: "failed" });
    expect(needsYou()).toBe(false);
    run({ status: "running" });
    expect(needsYou()).toBe(false);
  });

  it("is never set outside awaiting review", () => {
    run({ status: "needs_you", decision: "needs_you" });
    db.prepare("UPDATE pull_request SET draft = 1 WHERE repository_id = ? AND number = 1").run(repositoryId);

    expect(needsYou()).toBe(false);
  });
});

describe("Poller in autonomous mode", () => {
  it("refreshes the autonomous repositories in full and leaves them out of the light check", async () => {
    const db = openDatabase(":memory:");
    const calls: { ids: number[] | undefined; light: boolean | undefined }[] = [];
    const poller = new Poller(db, {
      dataDir: "unused",
      refresh: async (_db, options) => {
        calls.push({ ids: options.repositoryIds, light: options.light });
        return [];
      },
      lightCheck: () => [1, 2, 3, 4],
      autonomous: () => [2, 3],
    });
    poller.setFocus(3);

    await poller.checkAutonomous();
    await poller.checkOthers();

    expect(calls).toEqual([
      { ids: [2], light: undefined },
      { ids: [1, 4], light: true },
    ]);
  });

  it("skips the full refresh when no repository is watched", async () => {
    const db = openDatabase(":memory:");
    let calls = 0;
    const poller = new Poller(db, {
      dataDir: "unused",
      refresh: async () => {
        calls++;
        return [];
      },
    });

    await poller.checkAutonomous();

    expect(calls).toBe(0);
  });
});

describe("autonomous mode for my pull requests", () => {
  let db: Database;
  let ids: { first: number; second: number };
  let reviewer: FakeQueue;
  let author: FakeQueue;
  let autonomous: Autonomous;

  const mine = (number: number, head = "aaaa1111", createdAt = NOW): void => addPullRequest(db, ids.first, number, { authorRef: "account:me", head, createdAt });
  const check = (number: number, conflict: "clean" | "conflict", behind: number): void => {
    db.prepare(
      `INSERT INTO merge_check (repository_id, number, conflict, commits_behind, checked_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (repository_id, number) DO UPDATE SET conflict = excluded.conflict, commits_behind = excluded.commits_behind`,
    ).run(ids.first, number, conflict, behind, NOW);
  };
  const changesRequested = (number: number, at: string): void => {
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at) VALUES (?, ?, 'account:reviewer', 'Reviewer', 'changes_requested', ?)
       ON CONFLICT DO UPDATE SET updated_at = excluded.updated_at`,
    ).run(ids.first, number, at);
  };
  const ranOn = (number: number, status: "unable" | "failed" | "done" | "cancelled"): number => {
    const runId = authorStore(db).create(ids.first, number, false);
    updateAuthorRun(db, runId, { status });
    return runId;
  };

  beforeEach(() => {
    db = openDatabase(":memory:");
    ids = seed(db);
    reviewer = new FakeQueue();
    author = new FakeQueue();
    autonomous = new Autonomous(db, reviewer, () => true, { queue: author, rehearsal: () => false });
    writeAutonomous(db, true, NOW);
    setRepositoryAutonomous(db, ids.first, true);
  });

  it("sends my pull requests with changes requested, a conflict or behind a clean base to the author agent, oldest first", () => {
    mine(1, "aaaa1111", "2026-12-02T10:00:00.000Z");
    changesRequested(1, NOW);
    mine(2, "bbbb2222", "2026-12-01T10:00:00.000Z");
    check(2, "conflict", 3);
    mine(3);
    check(3, "clean", 4);
    mine(4);
    check(4, "clean", 0);
    addPullRequest(db, ids.second, 5, { authorRef: "account:me" });

    expect(autonomous.enqueue()).toBe(3);
    expect(author.enqueued).toEqual([
      { repositoryId: ids.first, number: 2, rehearsal: false },
      { repositoryId: ids.first, number: 1, rehearsal: false },
      { repositoryId: ids.first, number: 3, rehearsal: false },
    ]);
    expect(reviewer.enqueued).toEqual([]);
  });

  it("does not sync with the base when the repository switched syncing off", () => {
    setPolicy(db, "base_sync", ids.first, "off", NOW);
    mine(1);
    check(1, "clean", 4);

    expect(autonomous.enqueue()).toBe(0);
  });

  it("skips a run that could not finish until something changes in the pull request", () => {
    mine(1);
    check(1, "conflict", 2);
    ranOn(1, "unable");
    autonomous = new Autonomous(db, reviewer, () => true, { queue: author, rehearsal: () => false });

    expect(autonomous.enqueue()).toBe(0);

    db.prepare("UPDATE pull_request SET head = 'cccc3333' WHERE repository_id = ? AND number = 1").run(ids.first);
    expect(autonomous.enqueue()).toBe(1);
  });

  it("goes back to a pull request when a reviewer asks for something new", () => {
    mine(1);
    changesRequested(1, "2026-12-03T10:00:00.000Z");
    ranOn(1, "done");

    expect(autonomous.enqueue()).toBe(0);

    changesRequested(1, "2026-12-03T13:00:00.000Z");
    expect(autonomous.enqueue()).toBe(1);
  });

  it("tries again what the app stopped by closing", () => {
    mine(1);
    check(1, "conflict", 1);
    ranOn(1, "cancelled");

    expect(autonomous.enqueue()).toBe(1);
  });

  it("treats a run from before work keys by its head", () => {
    mine(1, "aaaa1111");
    check(1, "conflict", 1);
    const runId = createAuthorRun(db, ids.first, 1, false, NOW);
    updateAuthorRun(db, runId, { status: "unable", startHead: "aaaa1111" });

    expect(autonomous.enqueue()).toBe(0);

    db.prepare("UPDATE pull_request SET head = 'bbbb2222' WHERE repository_id = ? AND number = 1").run(ids.first);
    expect(autonomous.enqueue()).toBe(1);
  });

  it("leaves a pull request alone while the author agent holds it", () => {
    mine(1);
    check(1, "conflict", 1);
    author.state = { running: { runId: 9, repositoryId: ids.first, number: 1 }, queued: [], paused: [] };

    expect(autonomous.enqueue()).toBe(0);
  });
});
