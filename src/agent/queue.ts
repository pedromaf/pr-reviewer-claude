import { EventEmitter } from "node:events";

import type { Database } from "../db/database.ts";
import { reviewCycle, type CycleDependencies } from "./cycle.ts";
import { createRun, deleteRun, getRun, pausedRuns, updateRun, type RunRow } from "./runs.ts";

export type QueueEntry = { runId: number; repositoryId: number; number: number };

export type QueueSnapshot = { running: QueueEntry | null; queued: QueueEntry[]; paused: QueueEntry[] };

export type QueueHooks = {
  onFinished?: (run: RunRow) => void;
  onDrained?: (runs: RunRow[]) => void;
};

export class AgentQueue {
  readonly #db: Database;
  readonly #dependencies: CycleDependencies;
  readonly #cycle: typeof reviewCycle;
  readonly #hooks: QueueHooks;
  readonly #emitter = new EventEmitter();
  #waiting: QueueEntry[] = [];
  #running: (QueueEntry & { controller: AbortController }) | null = null;
  #idle: Promise<void> = Promise.resolve();

  constructor(db: Database, dependencies: CycleDependencies, cycle: typeof reviewCycle = reviewCycle, hooks: QueueHooks = {}) {
    this.#db = db;
    this.#hooks = hooks;
    this.#dependencies = { ...dependencies, onChange: () => this.#changed() };
    this.#cycle = cycle;
    this.#emitter.setMaxListeners(0);
  }

  enqueue(repositoryId: number, number: number, rehearsal: boolean): QueueEntry {
    const existing = this.#active().find((entry) => entry.repositoryId === repositoryId && entry.number === number);
    if (existing) return { runId: existing.runId, repositoryId, number };

    const paused = this.#paused().find((entry) => entry.repositoryId === repositoryId && entry.number === number);
    if (paused) {
      this.resume(paused.runId);
      return paused;
    }

    const runId = createRun(this.#db, repositoryId, number, "review", rehearsal, new Date().toISOString());
    return this.#push({ runId, repositoryId, number });
  }

  revise(parent: RunRow, message: string): QueueEntry | null {
    const busy = [...this.#active(), ...this.#paused()].some(
      (entry) => entry.repositoryId === parent.repositoryId && entry.number === parent.number,
    );
    if (busy) return null;
    const runId = createRun(this.#db, parent.repositoryId, parent.number, parent.mode, parent.rehearsal, new Date().toISOString(), {
      parentRunId: parent.id,
      personNote: message,
    });
    return this.#push({ runId, repositoryId: parent.repositoryId, number: parent.number });
  }

  cancel(runId: number): boolean {
    if (this.#running?.runId === runId) {
      this.#running.controller.abort("stop");
      return true;
    }
    const index = this.#waiting.findIndex((entry) => entry.runId === runId);
    if (index >= 0) {
      this.#waiting.splice(index, 1);
      deleteRun(this.#db, runId);
      this.#changed();
      return true;
    }
    if (this.#paused().some((entry) => entry.runId === runId)) {
      deleteRun(this.#db, runId);
      this.#changed();
      return true;
    }
    return false;
  }

  stopAll(): void {
    for (const entry of this.#waiting) deleteRun(this.#db, entry.runId);
    this.#waiting = [];
    this.#running?.controller.abort("stop");
    this.#changed();
  }

  pause(runId: number): boolean {
    if (this.#running?.runId !== runId) return false;
    this.#running.controller.abort("pause");
    return true;
  }

  resume(runId: number): boolean {
    const paused = this.#paused().find((entry) => entry.runId === runId);
    if (paused === undefined) return false;
    updateRun(this.#db, runId, { pausedAt: null });
    this.#waiting.unshift(paused);
    this.#changed();
    if (this.#running === null) this.#idle = this.#pump();
    return true;
  }

  reorder(runIds: number[]): void {
    const byId = new Map(this.#waiting.map((entry) => [entry.runId, entry]));
    const ordered = runIds.flatMap((id) => {
      const entry = byId.get(id);
      byId.delete(id);
      return entry === undefined ? [] : [entry];
    });
    this.#waiting = [...ordered, ...byId.values()];
    this.#changed();
  }

  snapshot(): QueueSnapshot {
    const running =
      this.#running === null ? null : { runId: this.#running.runId, repositoryId: this.#running.repositoryId, number: this.#running.number };
    return { running, queued: this.#waiting.map((entry) => ({ ...entry })), paused: this.#paused() };
  }

  onChange(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.#emitter.on("change", listener);
    return () => this.#emitter.off("change", listener);
  }

  whenIdle(): Promise<void> {
    return this.#idle;
  }

  #active(): QueueEntry[] {
    return [...(this.#running === null ? [] : [this.#running]), ...this.#waiting];
  }

  #paused(): QueueEntry[] {
    return pausedRuns(this.#db).map((run) => ({ runId: run.id, repositoryId: run.repositoryId, number: run.number }));
  }

  #push(entry: QueueEntry): QueueEntry {
    this.#waiting.push(entry);
    this.#changed();
    if (this.#running === null) this.#idle = this.#pump();
    return entry;
  }

  async #pump(): Promise<void> {
    const processed: number[] = [];
    while (this.#waiting.length > 0) {
      const entry = this.#waiting.shift()!;
      const controller = new AbortController();
      this.#running = { ...entry, controller };
      this.#changed();
      try {
        await this.#cycle(this.#db, entry.runId, this.#dependencies, controller.signal);
      } finally {
        if (controller.signal.aborted && controller.signal.reason === "stop" && getRun(this.#db, entry.runId) !== null) {
          deleteRun(this.#db, entry.runId);
        }
        this.#running = null;
        this.#changed();
      }
      const finished = getRun(this.#db, entry.runId);
      if (finished !== null && finished.pausedAt === null) {
        processed.push(entry.runId);
        this.#hooks.onFinished?.(finished);
      }
    }
    const runs = processed.flatMap((id) => {
      const run = getRun(this.#db, id);
      return run === null ? [] : [run];
    });
    if (runs.length > 0) this.#hooks.onDrained?.(runs);
  }

  #changed(): void {
    this.#emitter.emit("change", this.snapshot());
  }
}
