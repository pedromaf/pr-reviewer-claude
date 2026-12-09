import type { Database } from "../db/database.ts";
import { listQueue } from "../db/store.ts";
import { slotTakenBy } from "../queue/classify.ts";
import { failureMessage, type Failure } from "../shared/failures.ts";
import { addRunEvent, updateRun } from "./runs.ts";

export type ExpiredRun = { runId: number; repositoryId: number; number: number };

export function expireNeedsYou(db: Database, now: string): ExpiredRun[] {
  const waiting = db
    .prepare(
      `SELECT a.id, a.repository_id, a.number, p.state, p.author_ref
       FROM agent_run a
       JOIN pull_request p ON p.repository_id = a.repository_id AND p.number = a.number
       JOIN repository r ON r.id = a.repository_id
       WHERE a.status = 'needs_you' AND r.active = 1`,
    )
    .all() as { id: number; repository_id: number; number: number; state: string; author_ref: string }[];
  if (waiting.length === 0) return [];

  const queue = listQueue(db);
  const expired: ExpiredRun[] = [];
  for (const run of waiting) {
    const item = queue.find((candidate) => candidate.repositoryId === run.repository_id && candidate.number === run.number);
    const taken = item === undefined ? null : slotTakenBy({ ...item, authorRef: run.author_ref });
    const failure: Failure | null =
      run.state !== "open" || item === undefined
        ? { code: "pr_not_open", params: {} }
        : taken !== null
          ? { code: "slot_taken", params: { reviewer: taken } }
          : null;
    if (failure === null) continue;
    updateRun(db, run.id, { status: "skipped", error: failureMessage(failure), failure, finishedAt: now });
    addRunEvent(db, run.id, "decide", "expired", failure.code, now);
    expired.push({ runId: run.id, repositoryId: run.repository_id, number: run.number });
  }
  return expired;
}
