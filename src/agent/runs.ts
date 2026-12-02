import type { Database } from "../db/database.ts";
import type { Decision, JudgedComment, Mode } from "./review.ts";

export type RunStatus = "queued" | "running" | "done" | "needs_you" | "skipped" | "stale" | "failed" | "cancelled";

export type Pass = "prepare" | "review" | "verify" | "decide";

export type RunRow = {
  id: number;
  repositoryId: number;
  number: number;
  mode: Mode;
  head: string | null;
  status: RunStatus;
  rehearsal: boolean;
  decision: Decision | null;
  summary: string | null;
  reason: string | null;
  error: string | null;
  model: string | null;
  costUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RunEvent = { seq: number; at: string; pass: Pass; kind: string; detail: string | null };

export type RunComment = JudgedComment & { id: number };

type RawRun = {
  id: number;
  repository_id: number;
  number: number;
  mode: Mode;
  head: string | null;
  status: RunStatus;
  rehearsal: number;
  decision: Decision | null;
  summary: string | null;
  reason: string | null;
  error: string | null;
  model: string | null;
  cost_usd: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export function createRun(db: Database, repositoryId: number, number: number, mode: Mode, rehearsal: boolean, now: string): number {
  db.prepare(
    `INSERT INTO agent_run (repository_id, number, mode, status, rehearsal, created_at)
     VALUES (?, ?, ?, 'queued', ?, ?)`,
  ).run(repositoryId, number, mode, rehearsal ? 1 : 0, now);
  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function updateRun(
  db: Database,
  id: number,
  changes: Partial<Pick<RunRow, "status" | "head" | "decision" | "summary" | "reason" | "error" | "model" | "costUsd" | "startedAt" | "finishedAt" | "mode">>,
): void {
  const columns: Record<string, string> = {
    status: "status",
    head: "head",
    decision: "decision",
    summary: "summary",
    reason: "reason",
    error: "error",
    model: "model",
    costUsd: "cost_usd",
    startedAt: "started_at",
    finishedAt: "finished_at",
    mode: "mode",
  };
  const entries = Object.entries(changes).filter(([key]) => key in columns);
  if (entries.length === 0) return;
  db.prepare(`UPDATE agent_run SET ${entries.map(([key]) => `${columns[key]} = ?`).join(", ")} WHERE id = ?`).run(
    ...entries.map(([, value]) => (value === undefined ? null : (value as string | number | null))),
    id,
  );
}

export function addRunEvent(db: Database, runId: number, pass: Pass, kind: string, detail: string | null, now: string): void {
  const next = (db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM agent_run_event WHERE run_id = ?").get(runId) as { seq: number }).seq;
  db.prepare("INSERT INTO agent_run_event (run_id, seq, at, pass, kind, detail) VALUES (?, ?, ?, ?, ?, ?)").run(
    runId,
    next,
    now,
    pass,
    kind,
    detail === null ? null : detail.slice(0, 2000),
  );
}

export function saveComments(db: Database, runId: number, comments: JudgedComment[]): void {
  const insert = db.prepare(
    `INSERT INTO agent_comment (run_id, path, line, body, blocking, evidence, status, note, in_reply_to, thread_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const comment of comments) {
    insert.run(
      runId,
      comment.path,
      comment.line,
      comment.body,
      comment.blocking ? 1 : 0,
      comment.evidence,
      comment.status,
      comment.note,
      comment.inReplyTo,
      comment.threadStatus,
    );
  }
}

export function markComment(db: Database, id: number, status: "posted" | "failed", externalId: string | null, note: string | null): void {
  db.prepare("UPDATE agent_comment SET status = ?, external_id = ?, note = COALESCE(?, note) WHERE id = ?").run(status, externalId, note, id);
}

export function getRun(db: Database, id: number): RunRow | null {
  const row = db.prepare("SELECT * FROM agent_run WHERE id = ?").get(id) as RawRun | undefined;
  return row === undefined ? null : toRun(row);
}

export function latestRun(db: Database, repositoryId: number, number: number): RunRow | null {
  const row = db
    .prepare("SELECT * FROM agent_run WHERE repository_id = ? AND number = ? ORDER BY id DESC LIMIT 1")
    .get(repositoryId, number) as RawRun | undefined;
  return row === undefined ? null : toRun(row);
}

export function runEvents(db: Database, runId: number): RunEvent[] {
  return db
    .prepare("SELECT seq, at, pass, kind, detail FROM agent_run_event WHERE run_id = ? ORDER BY seq")
    .all(runId) as RunEvent[];
}

export function runComments(db: Database, runId: number): RunComment[] {
  const rows = db.prepare("SELECT * FROM agent_comment WHERE run_id = ? ORDER BY id").all(runId) as {
    id: number;
    path: string | null;
    line: number | null;
    body: string;
    blocking: number;
    evidence: string | null;
    status: JudgedComment["status"];
    note: string | null;
    in_reply_to: string | null;
    thread_status: JudgedComment["threadStatus"];
  }[];
  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    line: row.line,
    body: row.body,
    blocking: row.blocking === 1,
    evidence: row.evidence ?? "",
    status: row.status,
    note: row.note,
    inReplyTo: row.in_reply_to,
    threadStatus: row.thread_status,
  }));
}

export function cancelUnfinished(db: Database, now: string): number {
  const result = db
    .prepare("UPDATE agent_run SET status = 'cancelled', finished_at = ?, error = 'the app stopped' WHERE status IN ('queued', 'running')")
    .run(now);
  return Number(result.changes);
}

function toRun(row: RawRun): RunRow {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    number: row.number,
    mode: row.mode,
    head: row.head,
    status: row.status,
    rehearsal: row.rehearsal === 1,
    decision: row.decision,
    summary: row.summary,
    reason: row.reason,
    error: row.error,
    model: row.model,
    costUsd: row.cost_usd,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}
