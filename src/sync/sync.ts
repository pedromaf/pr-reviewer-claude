import type { Database } from "../db/database.ts";
import { sameCommit } from "../git/commit.ts";
import type { Provider, PullRequest, PullRequestState } from "../providers/types.ts";

export type RepositoryRef = {
  id: number;
  name: string;
};

export type Departed = {
  number: number;
  title: string;
  state: Exclude<PullRequestState, "open">;
};

export type SyncResult = {
  repositoryId: number;
  open: number;
  discovered: number[];
  pushed: number[];
  departed: Departed[];
  pruned: number[];
};

export type SyncOptions = {
  resolveHead?: (pullRequest: PullRequest) => Promise<string>;
};

export async function syncRepository(
  db: Database,
  provider: Provider,
  repository: RepositoryRef,
  now: string = new Date().toISOString(),
  options: SyncOptions = {},
): Promise<SyncResult> {
  const pruned = prune(db, repository.id);

  const listed = await provider.listOpenPullRequests(repository.name);
  const resolveHead = options.resolveHead;
  const live =
    resolveHead === undefined
      ? listed
      : await Promise.all(listed.map(async (pr) => ({ ...pr, head: await resolveHead(pr) })));
  const known = knownOpen(db, repository.id);

  const discovered: number[] = [];
  const pushed: number[] = [];

  for (const pr of live) {
    const previous = known.get(pr.number);
    if (previous === undefined) {
      discovered.push(pr.number);
    } else if (!sameCommit(previous.head, pr.head)) {
      pushed.push(pr.number);
    }
    known.delete(pr.number);
  }

  const departed = await resolveDeparted(provider, repository, [...known.values()]);

  db.exec("BEGIN");
  try {
    for (const pr of live) {
      writePullRequest(db, repository.id, pr, now);
      writeReviewers(db, repository.id, pr);
    }

    for (const number of discovered) {
      writeEvent(db, repository.id, number, "discovered", now, null);
    }
    for (const number of pushed) {
      writeEvent(db, repository.id, number, "head_changed", now, null);
    }
    for (const item of departed) {
      markDeparted(db, repository.id, item, now);
      writeEvent(db, repository.id, item.number, "departed", now, item.state);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return { repositoryId: repository.id, open: live.length, discovered, pushed, departed, pruned };
}

type KnownRow = { number: number; head: string; title: string };

function knownOpen(db: Database, repositoryId: number): Map<number, KnownRow> {
  const rows = db
    .prepare("SELECT number, head, title FROM pull_request WHERE repository_id = ? AND state = 'open'")
    .all(repositoryId) as KnownRow[];

  return new Map(rows.map((row) => [row.number, row]));
}

function prune(db: Database, repositoryId: number): number[] {
  const rows = db
    .prepare("SELECT number FROM pull_request WHERE repository_id = ? AND state <> 'open'")
    .all(repositoryId) as { number: number }[];

  if (rows.length === 0) return [];

  const numbers = rows.map((row) => row.number);

  db.exec("BEGIN");
  try {
    const deleteEvents = db.prepare("DELETE FROM event WHERE repository_id = ? AND number = ?");
    const deletePr = db.prepare("DELETE FROM pull_request WHERE repository_id = ? AND number = ?");
    for (const number of numbers) {
      deleteEvents.run(repositoryId, number);
      deletePr.run(repositoryId, number);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return numbers;
}

async function resolveDeparted(
  provider: Provider,
  repository: RepositoryRef,
  missing: KnownRow[],
): Promise<Departed[]> {
  const departed: Departed[] = [];

  for (const row of missing) {
    const current = await provider.getPullRequest(repository.name, row.number);
    const state = current === null || current.state === "open" ? "closed" : current.state;
    departed.push({ number: row.number, title: current?.title ?? row.title, state });
  }

  return departed;
}

function writePullRequest(db: Database, repositoryId: number, pr: PullRequest, now: string): void {
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                               target_branch, head, url, draft, state, created_at, updated_at, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       title = excluded.title,
       author_ref = excluded.author_ref,
       author_name = excluded.author_name,
       source_branch = excluded.source_branch,
       target_branch = excluded.target_branch,
       head = excluded.head,
       url = excluded.url,
       draft = excluded.draft,
       state = excluded.state,
       updated_at = excluded.updated_at,
       seen_at = excluded.seen_at`,
  ).run(
    repositoryId,
    pr.number,
    pr.title,
    pr.author.ref,
    pr.author.name,
    pr.sourceBranch,
    pr.targetBranch,
    pr.head,
    pr.url,
    pr.draft ? 1 : 0,
    pr.state,
    pr.createdAt,
    pr.updatedAt,
    now,
  );
}

function writeReviewers(db: Database, repositoryId: number, pr: PullRequest): void {
  db.prepare("DELETE FROM pr_reviewer WHERE repository_id = ? AND number = ?").run(repositoryId, pr.number);

  const insert = db.prepare(
    `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  for (const reviewer of pr.reviewers) {
    if (reviewer.user.ref === "") continue;
    insert.run(repositoryId, pr.number, reviewer.user.ref, reviewer.user.name, reviewer.verdict, reviewer.updatedAt);
  }
}

function markDeparted(db: Database, repositoryId: number, item: Departed, now: string): void {
  db.prepare(
    "UPDATE pull_request SET state = ?, title = ?, seen_at = ? WHERE repository_id = ? AND number = ?",
  ).run(item.state, item.title, now, repositoryId, item.number);
}

function writeEvent(
  db: Database,
  repositoryId: number,
  number: number,
  type: string,
  at: string,
  detail: string | null,
): void {
  db.prepare("INSERT INTO event (repository_id, number, type, at, detail) VALUES (?, ?, ?, ?, ?)").run(
    repositoryId,
    number,
    type,
    at,
    detail,
  );
}
