import type { Database } from "../db/database.ts";
import type { Verdict } from "../providers/types.ts";

export function recordReview(
  db: Database,
  repositoryId: number,
  number: number,
  head: string,
  verdict: Verdict | null,
  now: string,
): void {
  db.prepare(
    `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
     VALUES (?, ?, ?, ?, 'author', ?)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       reviewed_at = excluded.reviewed_at,
       reviewed_head = excluded.reviewed_head,
       head_source = 'author',
       my_verdict = excluded.my_verdict`,
  ).run(repositoryId, number, now, head, verdict);

  db.prepare(
    `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict, updated_at)
     SELECT p.repository_id, p.number, c.identity_ref, c.identity_name, ?, ?
       FROM pull_request p
       JOIN repository r ON r.id = p.repository_id
       JOIN connection c ON c.id = r.connection_id
      WHERE p.repository_id = ? AND p.number = ?
     ON CONFLICT (repository_id, number, user_ref) DO UPDATE SET
       verdict = excluded.verdict,
       updated_at = excluded.updated_at`,
  ).run(verdict, now, repositoryId, number);
}

export function recordMerged(db: Database, repositoryId: number, number: number, now: string): void {
  db.prepare("UPDATE pull_request SET state = 'merged', seen_at = ? WHERE repository_id = ? AND number = ?").run(
    now,
    repositoryId,
    number,
  );
}

export function markHeadFromSync(db: Database, repositoryId: number, number: number, commit: string): void {
  db.prepare(
    `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
     VALUES (?, ?, ?, ?, 'sync', NULL)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       reviewed_head = excluded.reviewed_head,
       head_source = 'sync'`,
  ).run(repositoryId, number, new Date().toISOString(), commit);

  db.prepare("UPDATE pull_request SET head = ? WHERE repository_id = ? AND number = ?").run(
    commit,
    repositoryId,
    number,
  );
}

export function markBaseMergedByAuthor(db: Database, repositoryId: number, number: number, commit: string): void {
  db.prepare("UPDATE review SET reviewed_head = ?, head_source = 'sync' WHERE repository_id = ? AND number = ?").run(commit, repositoryId, number);
}

export type EventActor = "me" | "reviewer_agent" | "author_agent" | "sync";

export function writeEvent(
  db: Database,
  repositoryId: number,
  number: number,
  type: string,
  at: string,
  detail: string | null,
  actor: EventActor = "me",
  actorName: string | null = null,
): void {
  db.prepare(
    `INSERT INTO event (repository_id, number, type, at, detail, actor, actor_name, title, author, url, source_branch, target_branch)
     SELECT ?, ?, ?, ?, ?, ?, ?, p.title, COALESCE(p.author_name, p.author_ref), p.url, p.source_branch, p.target_branch
     FROM (SELECT 1) LEFT JOIN pull_request p ON p.repository_id = ? AND p.number = ?`,
  ).run(repositoryId, number, type, at, detail, actor, actorName, repositoryId, number);
}

export function recordPostedComment(
  db: Database,
  repositoryId: number,
  number: number,
  comment: { externalId: string; path: string | null; line: number | null; body: string; blocking: boolean },
  at: string,
): void {
  db.prepare(
    `INSERT INTO review_comment (repository_id, number, external_id, path, line, body, posted_at, resolved, blocking)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (repository_id, external_id) DO NOTHING`,
  ).run(repositoryId, number, comment.externalId, comment.path, comment.line, comment.body, at, comment.blocking ? 1 : 0);
}
