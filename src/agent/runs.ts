import type { Database } from "../db/database.ts";
import type { Failure } from "../shared/failures.ts";
import type { Decision, JudgedComment, Mode, ThreadVerdict } from "./review.ts";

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
  failure: Failure | null;
  model: string | null;
  costUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  parentRunId: number | null;
  personNote: string | null;
  agentReply: string | null;
  threads: ThreadVerdict[];
  appliedAt: string | null;
  pausedAt: string | null;
  sessions: Record<string, string>;
  outputs: Record<string, unknown>;
};

export type RunEvent = { seq: number; at: string; pass: Pass; kind: string; detail: string | null };

export type Choice = "pending" | "approved" | "rejected";

export type RunComment = JudgedComment & { id: number; choice: Choice };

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
  failure: string | null;
  model: string | null;
  cost_usd: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  parent_run_id: number | null;
  person_note: string | null;
  agent_reply: string | null;
  threads: string | null;
  applied_at: string | null;
  paused_at: string | null;
  sessions: string | null;
  outputs: string | null;
};

export function createRun(
  db: Database,
  repositoryId: number,
  number: number,
  mode: Mode,
  rehearsal: boolean,
  now: string,
  revision: { parentRunId: number; personNote: string } | null = null,
): number {
  db.prepare(
    `INSERT INTO agent_run (repository_id, number, mode, status, rehearsal, created_at, parent_run_id, person_note)
     VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)`,
  ).run(repositoryId, number, mode, rehearsal ? 1 : 0, now, revision?.parentRunId ?? null, revision?.personNote ?? null);
  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function updateRun(
  db: Database,
  id: number,
  changes: Partial<
    Pick<
      RunRow,
      | "status"
      | "head"
      | "decision"
      | "summary"
      | "reason"
      | "error"
      | "model"
      | "costUsd"
      | "startedAt"
      | "finishedAt"
      | "mode"
      | "agentReply"
      | "appliedAt"
      | "pausedAt"
    > & { threads: ThreadVerdict[]; sessions: Record<string, string>; outputs: Record<string, unknown>; failure: Failure | null }
  >,
): void {
  const columns: Record<string, string> = {
    status: "status",
    head: "head",
    decision: "decision",
    summary: "summary",
    reason: "reason",
    error: "error",
    failure: "failure",
    model: "model",
    costUsd: "cost_usd",
    startedAt: "started_at",
    finishedAt: "finished_at",
    mode: "mode",
    agentReply: "agent_reply",
    appliedAt: "applied_at",
    threads: "threads",
    pausedAt: "paused_at",
    sessions: "sessions",
    outputs: "outputs",
  };
  const entries = Object.entries(changes).filter(([key]) => key in columns);
  if (entries.length === 0) return;
  db.prepare(`UPDATE agent_run SET ${entries.map(([key]) => `${columns[key]} = ?`).join(", ")} WHERE id = ?`).run(
    ...entries.map(([key, value]) =>
      value === undefined ? null : ["threads", "sessions", "outputs", "failure"].includes(key) ? (value === null ? null : JSON.stringify(value)) : (value as string | number | null),
    ),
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
    `INSERT INTO agent_comment (run_id, path, line, body, blocking, evidence, status, note, in_reply_to, thread_status, doubt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      comment.doubt ?? null,
    );
  }
}

export function chooseComment(db: Database, id: number, choice: Choice, body: string | null): boolean {
  const result = db
    .prepare("UPDATE agent_comment SET choice = ?, body = COALESCE(?, body) WHERE id = ? AND status <> 'dropped'")
    .run(choice, body, id);
  return Number(result.changes) > 0;
}

export function commentRun(db: Database, id: number): number | null {
  const row = db.prepare("SELECT run_id FROM agent_comment WHERE id = ?").get(id) as { run_id: number } | undefined;
  return row?.run_id ?? null;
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
    choice: Choice;
    doubt: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    line: row.line,
    body: row.body,
    blocking: row.blocking === 1,
    doubt: row.doubt,
    evidence: row.evidence ?? "",
    status: row.status,
    note: row.note,
    inReplyTo: row.in_reply_to,
    threadStatus: row.thread_status,
    choice: row.choice,
  }));
}

export function cancelUnfinished(db: Database, now: string): number {
  const result = db
    .prepare(
      "UPDATE agent_run SET status = 'cancelled', finished_at = ?, error = 'the app stopped', failure = '{\"code\":\"app_stopped\",\"params\":{}}' WHERE status IN ('queued', 'running') AND paused_at IS NULL",
    )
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
    failure: readFailure(row.failure),
    model: row.model,
    costUsd: row.cost_usd,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    parentRunId: row.parent_run_id,
    personNote: row.person_note,
    agentReply: row.agent_reply,
    threads: readThreads(row.threads),
    appliedAt: row.applied_at,
    pausedAt: row.paused_at,
    sessions: readObject(row.sessions) as Record<string, string>,
    outputs: readObject(row.outputs),
  };
}

function readFailure(raw: string | null): Failure | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as Failure;
  } catch {
    return null;
  }
}

function readObject(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function deleteRun(db: Database, id: number): void {
  db.prepare("DELETE FROM agent_run WHERE id = ?").run(id);
}

export function discardOtherRuns(db: Database, run: RunRow): void {
  db.prepare("DELETE FROM agent_run WHERE repository_id = ? AND number = ? AND id <> ?").run(run.repositoryId, run.number, run.id);
}

export function pausedRuns(db: Database): RunRow[] {
  return (db.prepare("SELECT * FROM agent_run WHERE paused_at IS NOT NULL ORDER BY paused_at").all() as RawRun[]).map(toRun);
}

function readThreads(raw: string | null): ThreadVerdict[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ThreadVerdict[]) : [];
  } catch {
    return [];
  }
}

export function conversation(db: Database, run: RunRow): { note: string; reply: string | null; at: string }[] {
  const chain: RunRow[] = [];
  let current: RunRow | null = run;
  while (current !== null && chain.length < 50) {
    chain.unshift(current);
    current = current.parentRunId === null ? null : getRun(db, current.parentRunId);
  }
  return chain.filter((item) => item.personNote !== null).map((item) => ({ note: item.personNote!, reply: item.agentReply, at: item.createdAt }));
}

export function publishable(run: RunRow): boolean {
  if (run.appliedAt !== null || run.head === null) return false;
  if (run.status === "needs_you") return true;
  return run.status === "done" && run.decision !== null && run.decision !== "needs_you" && (run.rehearsal || run.parentRunId !== null);
}
