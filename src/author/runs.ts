import type { Database } from "../db/database.ts";
import type { RunStore } from "../agent/runQueue.ts";
import type { Failure } from "../shared/failures.ts";
import { listQueue } from "../db/store.ts";
import { authorWorkKey } from "./work.ts";

export type AuthorStatus = "queued" | "running" | "needs_you" | "done" | "unable" | "stale" | "failed" | "cancelled";

export type AuthorPass = "prepare" | "tests" | "conflict" | "address" | "fix" | "verify" | "decide" | "publish";

export type SuiteRecord = { code: number; timedOut: boolean; failing: string[] | null; total: number | null; output: string };

export type CommitRecord = { sha: string; message: string };

export type AuthorWork = { mergedBase: boolean; conflict: boolean; threads: number };

export const NOTHING_TO_DO = "nothing_to_do";

export type AuthorRun = {
  id: number;
  repositoryId: number;
  number: number;
  status: AuthorStatus;
  rehearsal: boolean;
  workKey: string | null;
  startHead: string | null;
  resultHead: string | null;
  branch: string | null;
  work: AuthorWork | null;
  baseline: SuiteRecord | null;
  final: SuiteRecord | null;
  commits: CommitRecord[];
  summary: string | null;
  reason: string | null;
  error: string | null;
  failure: Failure | null;
  model: string | null;
  costUsd: number | null;
  sessions: Record<string, string>;
  outputs: Record<string, unknown>;
  pausedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  appliedAt: string | null;
};

export type ReplyOutcome = "fixed" | "disagree" | "question";

export type ReplyChoice = "pending" | "approved" | "rejected";

export type AuthorReply = {
  id: number;
  threadId: string;
  path: string | null;
  line: number | null;
  outcome: ReplyOutcome;
  body: string;
  status: "draft" | "dropped" | "posted" | "failed";
  choice: ReplyChoice;
  note: string | null;
  externalId: string | null;
};

export type AuthorEvent = { id: number; at: string; pass: AuthorPass; kind: string; detail: string | null };

type Raw = Record<string, unknown>;

const json = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

function toRun(raw: Raw): AuthorRun {
  return {
    id: raw["id"] as number,
    repositoryId: raw["repository_id"] as number,
    number: raw["number"] as number,
    status: raw["status"] as AuthorStatus,
    rehearsal: raw["rehearsal"] === 1,
    workKey: (raw["work_key"] as string | null) ?? null,
    startHead: (raw["start_head"] as string | null) ?? null,
    resultHead: (raw["result_head"] as string | null) ?? null,
    branch: (raw["branch"] as string | null) ?? null,
    work: json<AuthorWork | null>(raw["work"], null),
    baseline: json<SuiteRecord | null>(raw["baseline"], null),
    final: json<SuiteRecord | null>(raw["final"], null),
    commits: json<CommitRecord[]>(raw["commits"], []),
    summary: (raw["summary"] as string | null) ?? null,
    reason: (raw["reason"] as string | null) ?? null,
    error: (raw["error"] as string | null) ?? null,
    failure: json<Failure | null>(raw["failure"], null),
    model: (raw["model"] as string | null) ?? null,
    costUsd: (raw["cost_usd"] as number | null) ?? null,
    sessions: json<Record<string, string>>(raw["sessions"], {}),
    outputs: json<Record<string, unknown>>(raw["outputs"], {}),
    pausedAt: (raw["paused_at"] as string | null) ?? null,
    createdAt: raw["created_at"] as string,
    startedAt: (raw["started_at"] as string | null) ?? null,
    finishedAt: (raw["finished_at"] as string | null) ?? null,
    appliedAt: (raw["applied_at"] as string | null) ?? null,
  };
}

export function createAuthorRun(db: Database, repositoryId: number, number: number, rehearsal: boolean, now: string, workKey: string | null = null): number {
  db.prepare("INSERT INTO author_run (repository_id, number, status, rehearsal, created_at, work_key) VALUES (?, ?, 'queued', ?, ?, ?)").run(
    repositoryId,
    number,
    rehearsal ? 1 : 0,
    now,
    workKey,
  );
  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function getAuthorRun(db: Database, id: number): AuthorRun | null {
  const raw = db.prepare("SELECT * FROM author_run WHERE id = ?").get(id) as Raw | undefined;
  return raw === undefined ? null : toRun(raw);
}

export function latestAuthorRun(db: Database, repositoryId: number, number: number): AuthorRun | null {
  const raw = db.prepare("SELECT * FROM author_run WHERE repository_id = ? AND number = ? ORDER BY id DESC LIMIT 1").get(repositoryId, number) as
    | Raw
    | undefined;
  return raw === undefined ? null : toRun(raw);
}

export function deleteAuthorRun(db: Database, id: number): void {
  db.prepare("DELETE FROM author_run WHERE id = ?").run(id);
}

export function discardOtherAuthorRuns(db: Database, run: AuthorRun): void {
  db.prepare("DELETE FROM author_run WHERE repository_id = ? AND number = ? AND id <> ?").run(run.repositoryId, run.number, run.id);
}

export function pausedAuthorRuns(db: Database): AuthorRun[] {
  return (db.prepare("SELECT * FROM author_run WHERE paused_at IS NOT NULL ORDER BY paused_at").all() as Raw[]).map(toRun);
}

export function cancelUnfinishedAuthorRuns(db: Database, now: string): void {
  db.prepare(
    "UPDATE author_run SET status = 'cancelled', finished_at = ?, error = 'the app stopped', failure = '{\"code\":\"app_stopped\",\"params\":{}}' WHERE status IN ('queued', 'running') AND paused_at IS NULL",
  ).run(now);
}

const COLUMNS: Record<string, string> = {
  status: "status",
  startHead: "start_head",
  resultHead: "result_head",
  branch: "branch",
  work: "work",
  baseline: "baseline",
  final: "final",
  commits: "commits",
  summary: "summary",
  reason: "reason",
  error: "error",
  failure: "failure",
  model: "model",
  costUsd: "cost_usd",
  sessions: "sessions",
  outputs: "outputs",
  pausedAt: "paused_at",
  startedAt: "started_at",
  finishedAt: "finished_at",
  appliedAt: "applied_at",
};

const JSON_FIELDS = new Set(["work", "baseline", "final", "commits", "sessions", "outputs", "failure"]);

export function updateAuthorRun(db: Database, id: number, changes: Partial<Omit<AuthorRun, "id" | "repositoryId" | "number" | "rehearsal" | "createdAt">>): void {
  const entries = Object.entries(changes).filter(([key]) => key in COLUMNS);
  if (entries.length === 0) return;
  const sets = entries.map(([key]) => `${COLUMNS[key]} = ?`).join(", ");
  const values = entries.map(([key, value]) =>
    JSON_FIELDS.has(key) ? (value === null ? null : JSON.stringify(value)) : (value as string | number | null),
  );
  db.prepare(`UPDATE author_run SET ${sets} WHERE id = ?`).run(...(values as (string | number | null)[]), id);
}

export function addAuthorEvent(db: Database, runId: number, pass: AuthorPass, kind: string, detail: string | null, now: string): void {
  db.prepare("INSERT INTO author_run_event (run_id, at, pass, kind, detail) VALUES (?, ?, ?, ?, ?)").run(
    runId,
    now,
    pass,
    kind,
    detail === null ? null : detail.slice(0, 2000),
  );
}

export function authorEvents(db: Database, runId: number): AuthorEvent[] {
  return (db.prepare("SELECT id, at, pass, kind, detail FROM author_run_event WHERE run_id = ? ORDER BY id").all(runId) as AuthorEvent[]).map(
    (event) => ({ ...event }),
  );
}

export function saveReplies(db: Database, runId: number, replies: Omit<AuthorReply, "id" | "choice" | "externalId">[]): void {
  db.prepare("DELETE FROM author_reply WHERE run_id = ?").run(runId);
  const insert = db.prepare(
    "INSERT INTO author_reply (run_id, thread_id, path, line, outcome, body, status, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const reply of replies) {
    insert.run(runId, reply.threadId, reply.path, reply.line, reply.outcome, reply.body, reply.status, reply.note);
  }
}

export function runReplies(db: Database, runId: number): AuthorReply[] {
  return (
    db
      .prepare(
        "SELECT id, thread_id, path, line, outcome, body, status, choice, note, external_id FROM author_reply WHERE run_id = ? ORDER BY id",
      )
      .all(runId) as Raw[]
  ).map((raw) => ({
    id: raw["id"] as number,
    threadId: raw["thread_id"] as string,
    path: (raw["path"] as string | null) ?? null,
    line: (raw["line"] as number | null) ?? null,
    outcome: raw["outcome"] as ReplyOutcome,
    body: raw["body"] as string,
    status: raw["status"] as AuthorReply["status"],
    choice: raw["choice"] as ReplyChoice,
    note: (raw["note"] as string | null) ?? null,
    externalId: (raw["external_id"] as string | null) ?? null,
  }));
}

export function chooseReply(db: Database, replyId: number, choice: ReplyChoice, body: string | null): AuthorReply | null {
  const row = db.prepare("SELECT run_id FROM author_reply WHERE id = ?").get(replyId) as { run_id: number } | undefined;
  if (row === undefined) return null;
  if (body !== null) db.prepare("UPDATE author_reply SET body = ? WHERE id = ?").run(body, replyId);
  db.prepare("UPDATE author_reply SET choice = ? WHERE id = ?").run(choice, replyId);
  return runReplies(db, row.run_id).find((reply) => reply.id === replyId) ?? null;
}

export function markReply(db: Database, replyId: number, status: AuthorReply["status"], externalId: string | null, note: string | null): void {
  db.prepare("UPDATE author_reply SET status = ?, external_id = ?, note = COALESCE(?, note) WHERE id = ?").run(status, externalId, note, replyId);
}

export function authorStore(db: Database): RunStore<AuthorRun> {
  return {
    create: (repositoryId, number, rehearsal) => {
      const item = listQueue(db).find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
      return createAuthorRun(db, repositoryId, number, rehearsal, new Date().toISOString(), item === undefined ? null : authorWorkKey(item));
    },
    get: (id) => getAuthorRun(db, id),
    remove: (id) => deleteAuthorRun(db, id),
    paused: () => pausedAuthorRuns(db),
    unpause: (id) => updateAuthorRun(db, id, { pausedAt: null }),
  };
}
