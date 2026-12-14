import type { Database } from "../db/database.ts";
import { sameCommit } from "../git/commit.ts";
import { writeEvent } from "../service/records.ts";
import type { Provider, PullRequest, PullRequestState, Reviewer, Verdict } from "../providers/types.ts";

export type RepositoryRef = {
  id: number;
  name: string;
};

export type Departed = {
  number: number;
  title: string;
  state: Exclude<PullRequestState, "open">;
  by: string | null;
};

export type SyncResult = {
  repositoryId: number;
  open: number;
  discovered: number[];
  pushed: number[];
  requested: number[];
  departed: Departed[];
  pruned: number[];
};

export type ObservedAction = {
  number: number;
  type: "approve" | "request_changes" | "clear_verdict" | "commented";
  at: string;
  by: string;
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
  const identity = identityOf(db, repository.id);
  const alreadyRequested = requestedOf(db, repository.id, identity);
  const participation = participationOf(db, repository.id);
  const comments = new Map(
    await Promise.all(live.map(async (pr) => [pr.number, await commentsOf(provider, repository.name, pr, participation.get(pr.number))] as const)),
  );

  const discovered: number[] = [];
  const pushed: number[] = [];
  const requested: number[] = [];
  const observed: ObservedAction[] = [];

  for (const pr of live) {
    const previous = known.get(pr.number);
    if (previous !== undefined) {
      const headMoved = !sameCommit(previous.head, pr.head);
      observed.push(...observedActions(pr, participation.get(pr.number), comments.get(pr.number)!, identity, headMoved, now));
    }
    if (previous === undefined) {
      discovered.push(pr.number);
    } else if (!sameCommit(previous.head, pr.head)) {
      pushed.push(pr.number);
    } else if (
      !alreadyRequested.has(pr.number) &&
      pr.reviewers.some((reviewer) => reviewer.user.ref === identity && reviewer.requested === true)
    ) {
      requested.push(pr.number);
    }
    known.delete(pr.number);
  }

  const departed = await resolveDeparted(provider, repository, [...known.values()]);

  db.exec("BEGIN");
  try {
    for (const pr of live) {
      writePullRequest(db, repository.id, pr, now);
      writeReviewers(db, repository.id, pr, comments.get(pr.number)!);
    }

    for (const number of discovered) {
      const author = live.find((pr) => pr.number === number)?.author;
      writeEvent(db, repository.id, number, "discovered", now, null, "sync", author?.name ?? null);
    }
    for (const number of pushed) {
      const head = live.find((pr) => pr.number === number)?.head ?? null;
      writeEvent(db, repository.id, number, "head_changed", now, head === null ? null : JSON.stringify({ head: head.slice(0, 8) }), "sync");
    }
    for (const action of observed) {
      writeEvent(db, repository.id, action.number, action.type, action.at, action.type === "commented" ? JSON.stringify({ observed: true }) : null, "sync", action.by);
    }
    for (const item of departed) {
      markDeparted(db, repository.id, item, now);
      writeEvent(db, repository.id, item.number, "departed", now, item.state, "sync", item.by);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return { repositoryId: repository.id, open: live.length, discovered, pushed, requested, departed, pruned };
}

type StoredParticipation = { verdict: Verdict | null; updatedAt: string | null } & CommentState;

export type CommentState = { commentedAt: string | null; checkedOn: string | null };

function participationOf(db: Database, repositoryId: number): Map<number, Map<string, StoredParticipation>> {
  const rows = db
    .prepare("SELECT number, user_ref, verdict, updated_at, commented_at, comments_checked_on FROM pr_reviewer WHERE repository_id = ?")
    .all(repositoryId) as {
    number: number;
    user_ref: string;
    verdict: Verdict | null;
    updated_at: string | null;
    commented_at: string | null;
    comments_checked_on: string | null;
  }[];
  const byPullRequest = new Map<number, Map<string, StoredParticipation>>();
  for (const row of rows) {
    const people = byPullRequest.get(row.number) ?? new Map<string, StoredParticipation>();
    people.set(row.user_ref, { verdict: row.verdict, updatedAt: row.updated_at, commentedAt: row.commented_at, checkedOn: row.comments_checked_on });
    byPullRequest.set(row.number, people);
  }
  return byPullRequest;
}

async function commentsOf(
  provider: Provider,
  repository: string,
  pr: PullRequest,
  before: Map<string, StoredParticipation> | undefined,
): Promise<Map<string, CommentState>> {
  const kept = new Map(
    pr.reviewers.map((reviewer) => {
      const stored = before?.get(reviewer.user.ref);
      return [reviewer.user.ref, { commentedAt: stored?.commentedAt ?? null, checkedOn: stored?.checkedOn ?? null }] as const;
    }),
  );
  const moved = pr.reviewers.some(
    (reviewer) => reviewer.user.ref !== "" && reviewer.updatedAt !== null && instant(reviewer.updatedAt) !== instant(before?.get(reviewer.user.ref)?.checkedOn ?? null),
  );
  if (!moved) return kept;

  let listed: Awaited<ReturnType<Provider["listComments"]>>;
  try {
    listed = await provider.listComments(repository, pr.number);
  } catch {
    return kept;
  }
  const latest = new Map<string, string>();
  for (const comment of listed) {
    const at = instant(comment.postedAt);
    const current = latest.get(comment.author.ref);
    if (at !== null && (current === undefined || at > current)) latest.set(comment.author.ref, at);
  }
  return new Map(pr.reviewers.map((reviewer) => [reviewer.user.ref, { commentedAt: latest.get(reviewer.user.ref) ?? null, checkedOn: reviewer.updatedAt }] as const));
}

export function observedActions(
  pr: PullRequest,
  before: Map<string, StoredParticipation> | undefined,
  comments: Map<string, CommentState>,
  identity: string,
  headMoved: boolean,
  now: string,
): ObservedAction[] {
  const actions: ObservedAction[] = [];
  for (const reviewer of pr.reviewers) {
    if (reviewer.user.ref === "" || reviewer.user.ref === identity || reviewer.user.bot === true) continue;
    const stored = before?.get(reviewer.user.ref);
    const change = changeOf(reviewer, stored, comments.get(reviewer.user.ref) ?? null, headMoved);
    if (change === null) continue;
    actions.push({ number: pr.number, type: change.type, at: change.at ?? now, by: reviewer.user.name || reviewer.user.ref });
  }
  return actions;
}

function changeOf(
  reviewer: Reviewer,
  stored: StoredParticipation | undefined,
  comments: CommentState | null,
  headMoved: boolean,
): { type: ObservedAction["type"]; at: string | null } | null {
  const verdictBefore = stored?.verdict ?? null;
  if (reviewer.verdict !== verdictBefore) {
    const at = instant(reviewer.updatedAt);
    if (reviewer.verdict === "approved") return { type: "approve", at };
    if (reviewer.verdict === "changes_requested") return { type: "request_changes", at };
    return headMoved ? null : { type: "clear_verdict", at };
  }
  const commented = instant(comments?.commentedAt ?? null);
  if (commented === null) return null;
  if (stored !== undefined && stored.updatedAt !== null && stored.checkedOn === null) return null;
  const previously = instant(stored?.commentedAt ?? null);
  return previously === null || commented > previously ? { type: "commented", at: commented } : null;
}

function instant(value: string | null): string | null {
  if (value === null) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function identityOf(db: Database, repositoryId: number): string {
  const row = db
    .prepare("SELECT c.identity_ref FROM repository r JOIN connection c ON c.id = r.connection_id WHERE r.id = ?")
    .get(repositoryId) as { identity_ref: string } | undefined;
  return row?.identity_ref ?? "";
}

function requestedOf(db: Database, repositoryId: number, identity: string): Set<number> {
  const rows = db
    .prepare("SELECT number FROM pr_reviewer WHERE repository_id = ? AND user_ref = ? AND requested = 1")
    .all(repositoryId, identity) as { number: number }[];
  return new Set(rows.map((row) => row.number));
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
    const deletePr = db.prepare("DELETE FROM pull_request WHERE repository_id = ? AND number = ?");
    for (const number of numbers) {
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
    const by = current?.closedBy;
    departed.push({ number: row.number, title: current?.title ?? row.title, state, by: by === undefined ? null : (by.name ?? null) });
  }

  return departed;
}

function writePullRequest(db: Database, repositoryId: number, pr: PullRequest, now: string): void {
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                               target_branch, head, url, draft, fork, state, created_at, updated_at, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       title = excluded.title,
       author_ref = excluded.author_ref,
       author_name = excluded.author_name,
       source_branch = excluded.source_branch,
       target_branch = excluded.target_branch,
       head = excluded.head,
       url = excluded.url,
       draft = excluded.draft,
       fork = excluded.fork,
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
    pr.fork ? 1 : 0,
    pr.state,
    pr.createdAt,
    pr.updatedAt,
    now,
  );
}

function writeReviewers(db: Database, repositoryId: number, pr: PullRequest, comments: Map<string, CommentState>): void {
  db.prepare("DELETE FROM pr_reviewer WHERE repository_id = ? AND number = ?").run(repositoryId, pr.number);

  const insert = db.prepare(
    `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at, requested, commented_at, comments_checked_on)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const reviewer of pr.reviewers) {
    if (reviewer.user.ref === "") continue;
    insert.run(
      repositoryId,
      pr.number,
      reviewer.user.ref,
      reviewer.user.name,
      reviewer.verdict,
      reviewer.updatedAt,
      reviewer.requested === true ? 1 : 0,
      comments.get(reviewer.user.ref)?.commentedAt ?? null,
      comments.get(reviewer.user.ref)?.checkedOn ?? null,
    );
  }
}

function markDeparted(db: Database, repositoryId: number, item: Departed, now: string): void {
  db.prepare(
    "UPDATE pull_request SET state = ?, title = ?, seen_at = ? WHERE repository_id = ? AND number = ?",
  ).run(item.state, item.title, now, repositoryId, item.number);
}


