import type { Database } from "../db/database.ts";
import { reviewCycle, type CycleDependencies } from "./cycle.ts";
import { RunQueue, type QueueEntry, type QueueHooks as Hooks, type RunStore } from "./runQueue.ts";
import { createRun, deleteRun, getRun, pausedRuns, updateRun, type RunRow } from "./runs.ts";

export type { QueueEntry, QueueSnapshot } from "./runQueue.ts";

export type QueueHooks = Hooks<RunRow>;

function reviewStore(db: Database): RunStore<RunRow> {
  return {
    create: (repositoryId, number, rehearsal) => createRun(db, repositoryId, number, "review", rehearsal, new Date().toISOString()),
    get: (id) => getRun(db, id),
    remove: (id) => deleteRun(db, id),
    paused: () => pausedRuns(db),
    unpause: (id) => updateRun(db, id, { pausedAt: null }),
  };
}

export class AgentQueue extends RunQueue<RunRow, CycleDependencies> {
  constructor(db: Database, dependencies: CycleDependencies, cycle: typeof reviewCycle = reviewCycle, hooks: QueueHooks = {}) {
    super(db, reviewStore(db), dependencies, cycle, hooks);
  }

  revise(parent: RunRow, message: string): QueueEntry | null {
    if (this.busyWith(parent.repositoryId, parent.number)) return null;
    const runId = createRun(this.db, parent.repositoryId, parent.number, parent.mode, parent.rehearsal, new Date().toISOString(), {
      parentRunId: parent.id,
      personNote: message,
    });
    return this.push({ runId, repositoryId: parent.repositoryId, number: parent.number });
  }
}
