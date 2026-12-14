import type { Database } from "./database.ts";
import type { ConflictState } from "../git/mergeCheck.ts";
import type { ProviderKind, Verdict } from "../providers/types.ts";
import { sameCommit } from "../git/commit.ts";
import { REVIEWABLE_STATES, classify, type Classification, type ReviewerState } from "../queue/classify.ts";
import { countApprovals, gatesFor, type ActionName, type Gate } from "../queue/gates.ts";
import { policiesFor, type Policies } from "../rules/catalog.ts";
import { ensurePolicies, listPolicySettings } from "../rules/store.ts";

export type ConnectionInput = {
  provider: ProviderKind;
  host: string;
  workspace: string;
  label: string;
  identityRef: string;
  identityName: string | null;
  token: string;
};

export type ConnectionRow = {
  id: number;
  provider: ProviderKind;
  host: string;
  workspace: string;
  label: string;
  identityRef: string;
  identityName: string | null;
  tokenHint: string;
  tokenSetAt: string;
};

export type RepositoryInput = {
  connectionId: number;
  name: string;
};

export type RepositoryRow = {
  id: number;
  connectionId: number;
  provider: ProviderKind;
  name: string;
  active: boolean;
  autonomous: boolean;
  policies: Policies;
};

export type QueueItem = {
  repositoryId: number;
  repository: string;
  connectionId: number;
  connectionLabel: string;
  identityRef: string;
  number: number;
  title: string;
  author: string;
  url: string;
  head: string;
  draft: boolean;
  fork: boolean;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string;
  reviewers: ReviewerState[];
  myVerdict: Verdict | null;
  myVerdictAt: string | null;
  reviewedHead: string | null;
  headSource: "author" | "sync" | null;
  headCommittedAt: string | null;
  authoredAt: string | null;
  conflict: ConflictState | null;
  commitsBehind: number | null;
  checkedAt: string | null;
  openComments: number;
  approvals: number;
  policies: Policies;
  classification: Classification;
  needsYou: boolean;
  actions: Record<ActionName, Gate>;
};

export function createConnection(db: Database, input: ConnectionInput, now: string): number {
  db.prepare(
    `INSERT INTO connection (provider, host, workspace, label, identity_ref, identity_name,
                             token, token_set_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.provider,
    input.host,
    input.workspace,
    input.label,
    input.identityRef,
    input.identityName,
    input.token,
    now,
    now,
  );

  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function listConnections(db: Database): ConnectionRow[] {
  const rows = db
    .prepare(
      `SELECT id, provider, host, workspace, label, identity_ref, identity_name, token, token_set_at
       FROM connection ORDER BY label`,
    )
    .all() as RawConnection[];

  return rows.map((row) => toConnection(row));
}

export function getConnectionToken(db: Database, id: number): string | null {
  const row = db.prepare("SELECT token FROM connection WHERE id = ?").get(id) as
    | { token: string }
    | undefined;
  return row?.token ?? null;
}

export function setConnectionToken(db: Database, id: number, token: string, now: string): void {
  db.prepare("UPDATE connection SET token = ?, token_set_at = ? WHERE id = ?").run(token, now, id);
}

export function setConnectionIdentity(
  db: Database,
  id: number,
  identityRef: string,
  identityName: string | null,
): void {
  db.prepare("UPDATE connection SET identity_ref = ?, identity_name = ? WHERE id = ?").run(
    identityRef,
    identityName,
    id,
  );
}

export function deleteConnection(db: Database, id: number): void {
  db.exec("BEGIN");
  try {
    db.prepare(
      `DELETE FROM rule
        WHERE scope = 'repository' AND scope_id IN (SELECT id FROM repository WHERE connection_id = ?)`,
    ).run(id);
    db.prepare("DELETE FROM connection WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function createRepository(db: Database, input: RepositoryInput, now: string): number {
  db.prepare(
    "INSERT INTO repository (connection_id, name, created_at) VALUES (?, ?, ?)",
  ).run(input.connectionId, input.name, now);

  const id = Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
  ensurePolicies(db, now);
  return id;
}

export function findRepository(db: Database, connectionId: number, name: string): RepositoryRow | null {
  return (
    listRepositories(db).find((item) => item.connectionId === connectionId && item.name === name) ?? null
  );
}

export function listRepositories(db: Database): RepositoryRow[] {
  const rows = db
    .prepare(
      `SELECT r.id, r.connection_id, c.provider, r.name, r.active, r.autonomous
       FROM repository r JOIN connection c ON c.id = r.connection_id
       ORDER BY r.name`,
    )
    .all() as {
    id: number;
    connection_id: number;
    provider: ProviderKind;
    name: string;
    active: number;
    autonomous: number;
  }[];
  const settings = listPolicySettings(db);

  return rows.map((row) => ({
    id: row.id,
    connectionId: row.connection_id,
    provider: row.provider,
    name: row.name,
    active: row.active === 1,
    autonomous: row.autonomous === 1,
    policies: policiesFor(settings, row.id),
  }));
}

export function setRepositoryActive(db: Database, id: number, active: boolean): void {
  db.prepare("UPDATE repository SET active = ? WHERE id = ?").run(active ? 1 : 0, id);
}

export function setRepositoryAutonomous(db: Database, id: number, autonomous: boolean): void {
  db.prepare("UPDATE repository SET autonomous = ? WHERE id = ?").run(autonomous ? 1 : 0, id);
}

export function deleteRepository(db: Database, id: number): void {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM rule WHERE scope = 'repository' AND scope_id = ?").run(id);
    db.prepare("DELETE FROM repository WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getSetting(db: Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM setting WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Database, key: string, value: string, now: string): void {
  db.prepare(
    `INSERT INTO setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now);
}

export function recordMergeCheck(
  db: Database,
  repositoryId: number,
  number: number,
  outcome: { conflict: ConflictState; commitsBehind: number | null },
  checkedAt: string,
): void {
  db.prepare(
    `INSERT INTO merge_check (repository_id, number, conflict, commits_behind, checked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       conflict = excluded.conflict,
       commits_behind = excluded.commits_behind,
       checked_at = excluded.checked_at`,
  ).run(repositoryId, number, outcome.conflict, outcome.commitsBehind, checkedAt);
}

export function listQueue(db: Database): QueueItem[] {
  const rows = db
    .prepare(
      `SELECT p.repository_id, p.number, p.title, p.author_ref, p.author_name, p.url, p.head,
              p.draft, p.fork, p.source_branch, p.target_branch, p.created_at,
              r.name AS repository, r.connection_id,
              c.label AS connection_label, c.identity_ref,
              CASE
                WHEN v.my_verdict = 'approved' AND EXISTS (
                  SELECT 1 FROM pr_reviewer rv
                  WHERE rv.repository_id = p.repository_id AND rv.number = p.number
                    AND rv.user_ref = c.identity_ref AND rv.verdict IS NULL
                ) THEN NULL
                ELSE COALESCE(
                  (SELECT rv.verdict FROM pr_reviewer rv
                    WHERE rv.repository_id = p.repository_id AND rv.number = p.number
                      AND rv.user_ref = c.identity_ref),
                  v.my_verdict
                )
              END AS my_verdict,
              v.reviewed_head, v.head_source, p.head_committed_at, p.authored_at,
              (SELECT rv.updated_at FROM pr_reviewer rv
                WHERE rv.repository_id = p.repository_id AND rv.number = p.number
                  AND rv.user_ref = c.identity_ref) AS my_verdict_at,
              m.conflict, m.commits_behind, m.checked_at,
              (SELECT COUNT(*) FROM review_comment rc
                WHERE rc.repository_id = p.repository_id AND rc.number = p.number
                  AND (rc.resolved IS NULL OR rc.resolved = 0)) AS open_comments,
              (SELECT json_object('status', ar.status, 'head', ar.head, 'rehearsal', ar.rehearsal,
                                  'decision', ar.decision, 'applied', ar.applied_at IS NOT NULL)
                 FROM agent_run ar
                WHERE ar.repository_id = p.repository_id AND ar.number = p.number
                ORDER BY ar.id DESC LIMIT 1) AS agent_run
       FROM pull_request p
       JOIN repository r ON r.id = p.repository_id
       JOIN connection c ON c.id = r.connection_id
       LEFT JOIN review v ON v.repository_id = p.repository_id AND v.number = p.number
       LEFT JOIN merge_check m ON m.repository_id = p.repository_id AND m.number = p.number
       WHERE p.state = 'open' AND r.active = 1
       ORDER BY p.created_at, p.number`,
    )
    .all() as RawQueueRow[];

  const reviewers = reviewersByPullRequest(db);
  const settings = listPolicySettings(db);

  return rows.map((row) => {
    const key = `${row.repository_id}#${row.number}`;
    const list = reviewers.get(key) ?? [];
    const policies = policiesFor(settings, row.repository_id);
    const approvals = countApprovals(list, row.author_ref, row.identity_ref, row.my_verdict);

    const classification = classify({
      identityRef: row.identity_ref,
      authorRef: row.author_ref,
      targetBranch: row.target_branch,
      draft: row.draft === 1,
      head: row.head,
      reviewers: list,
      myVerdict: row.my_verdict,
      myVerdictAt: row.my_verdict_at,
      reviewedHead: row.reviewed_head,
      headSource: row.head_source,
      headCommittedAt: row.head_committed_at,
      authoredAt: row.authored_at,
      conflict: row.conflict,
      policies,
      now: new Date().toISOString(),
    });

    return {
      repositoryId: row.repository_id,
      repository: row.repository,
      connectionId: row.connection_id,
      connectionLabel: row.connection_label,
      identityRef: row.identity_ref,
      number: row.number,
      title: row.title,
      author: row.author_name ?? row.author_ref,
      url: row.url,
      head: row.head,
      draft: row.draft === 1,
      fork: row.fork === 1,
      sourceBranch: row.source_branch,
      targetBranch: row.target_branch,
      createdAt: row.created_at,
      reviewers: list,
      myVerdict: row.my_verdict,
      myVerdictAt: row.my_verdict_at,
      reviewedHead: row.reviewed_head,
      headSource: row.head_source,
      headCommittedAt: row.head_committed_at,
      authoredAt: row.authored_at,
      conflict: row.conflict,
      commitsBehind: row.commits_behind,
      checkedAt: row.checked_at,
      openComments: row.open_comments,
      approvals,
      policies,
      classification,
      needsYou: REVIEWABLE_STATES.includes(classification.state) && awaitsMe(row.agent_run, row.head),
      actions: gatesFor({
        state: classification.state,
        draft: row.draft === 1,
        fork: row.fork === 1,
        conflict: row.conflict,
        commitsBehind: row.commits_behind,
        myVerdict: row.my_verdict,
        targetBranch: row.target_branch,
        approvals,
        policies,
      }),
    };
  });
}

export type EventRow = {
  id: number;
  repositoryId: number;
  repository: string;
  number: number | null;
  type: string;
  at: string;
  detail: string | null;
  actor: string | null;
  actorName: string | null;
  title: string | null;
  author: string | null;
  url: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
};

const EVENT_COLUMNS = `e.id, e.repository_id AS repositoryId, r.name AS repository, e.number, e.type, e.at, e.detail,
       e.actor, e.actor_name AS actorName, e.title, e.author, e.url, e.source_branch AS sourceBranch, e.target_branch AS targetBranch`;

export function listEvents(db: Database, limit = 100, offset = 0, repositoryId: number | null = null): EventRow[] {
  return db
    .prepare(
      `SELECT ${EVENT_COLUMNS}
       FROM event e JOIN repository r ON r.id = e.repository_id
       WHERE r.active = 1 AND (? IS NULL OR e.repository_id = ?)
       ORDER BY e.at DESC, e.id DESC LIMIT ? OFFSET ?`,
    )
    .all(repositoryId, repositoryId, limit, offset) as EventRow[];
}

export function countEvents(db: Database, repositoryId: number | null = null): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM event e JOIN repository r ON r.id = e.repository_id
       WHERE r.active = 1 AND (? IS NULL OR e.repository_id = ?)`,
    )
    .get(repositoryId, repositoryId) as { total: number };
  return row.total;
}

export function clearEvents(db: Database, repositoryId: number | null): number {
  const result = db
    .prepare(
      `DELETE FROM event WHERE (? IS NULL OR repository_id = ?)
         AND repository_id IN (SELECT id FROM repository WHERE active = 1)`,
    )
    .run(repositoryId, repositoryId);
  return Number(result.changes);
}

export function listPullRequestEvents(db: Database, repositoryId: number, number: number): EventRow[] {
  return db
    .prepare(
      `SELECT ${EVENT_COLUMNS}
       FROM event e JOIN repository r ON r.id = e.repository_id
       WHERE e.repository_id = ? AND e.number = ?
       ORDER BY e.at DESC, e.id DESC`,
    )
    .all(repositoryId, number) as EventRow[];
}

function reviewersByPullRequest(db: Database): Map<string, ReviewerState[]> {
  const rows = db
    .prepare(
      `SELECT repository_id, number, user_ref, user_name, verdict, updated_at, requested, commented_at
       FROM pr_reviewer ORDER BY user_name, user_ref`,
    )
    .all() as {
    repository_id: number;
    number: number;
    user_ref: string;
    user_name: string | null;
    verdict: Verdict | null;
    updated_at: string | null;
    requested: number;
    commented_at: string | null;
  }[];

  const grouped = new Map<string, ReviewerState[]>();
  for (const row of rows) {
    const key = `${row.repository_id}#${row.number}`;
    const list = grouped.get(key) ?? [];
    list.push({
      userRef: row.user_ref,
      name: row.user_name,
      verdict: row.verdict,
      participatedAt: row.updated_at,
      commentedAt: row.commented_at,
      ...(row.requested === 1 ? { requested: true as const } : {}),
    });
    grouped.set(key, list);
  }
  return grouped;
}

type RawConnection = {
  id: number;
  provider: ProviderKind;
  host: string;
  workspace: string;
  label: string;
  identity_ref: string;
  identity_name: string | null;
  token: string;
  token_set_at: string;
};

type RawQueueRow = {
  repository_id: number;
  number: number;
  title: string;
  author_ref: string;
  author_name: string | null;
  url: string;
  head: string;
  draft: number;
  fork: number;
  source_branch: string;
  target_branch: string;
  created_at: string;
  repository: string;
  connection_id: number;
  connection_label: string;
  identity_ref: string;
  my_verdict: Verdict | null;
  my_verdict_at: string | null;
  reviewed_head: string | null;
  head_source: "author" | "sync" | null;
  head_committed_at: string | null;
  authored_at: string | null;
  conflict: ConflictState | null;
  commits_behind: number | null;
  checked_at: string | null;
  open_comments: number;
  agent_run: string | null;
};

type LatestRun = { status: string; head: string | null; rehearsal: number; decision: string | null; applied: number };

function awaitsMe(raw: string | null, head: string): boolean {
  if (raw === null) return false;
  const run = JSON.parse(raw) as LatestRun;
  if (run.head === null || !sameCommit(run.head, head)) return false;
  if (run.status === "needs_you") return true;
  return run.status === "done" && run.rehearsal === 1 && run.decision !== null && run.applied === 0;
}

function toConnection(row: RawConnection): ConnectionRow {
  return {
    id: row.id,
    provider: row.provider,
    host: row.host,
    workspace: row.workspace,
    label: row.label,
    identityRef: row.identity_ref,
    identityName: row.identity_name,
    tokenHint: row.token.length <= 4 ? "****" : `****${row.token.slice(-4)}`,
    tokenSetAt: row.token_set_at,
  };
}
