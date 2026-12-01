import { EventEmitter } from "node:events";

import type { Database } from "../db/database.ts";
import { reviewCycle, type CycleDependencies } from "./cycle.ts";
import { createRun, getRun, updateRun } from "./runs.ts";

export type QueueEntry = { runId: number; repositoryId: number; number: number };

export type QueueSnapshot = { running: QueueEntry | null; queued: QueueEntry[] };

export class AgentQueue {
  readonly #db: Database;
  readonly #dependencies: CycleDependencies;
  readonly #cycle: typeof reviewCycle;
  readonly #emitter = new EventEmitter();
  readonly #waiting: QueueEntry[] = [];
  #running: (QueueEntry & { controller: AbortController }) | null = null;
  #idle: Promise<void> = Promise.resolve();

  constructor(db: Database, dependencies: CycleDependencies, cycle: typeof reviewCycle = reviewCycle) {
    this.#db = db;
    this.#dependencies = { ...dependencies, onChange: () => this.#changed() };
    this.#cycle = cycle;
    this.#emitter.setMaxListeners(0);
  }

  enqueue(repositoryId: number, number: number, rehearsal: boolean): QueueEntry {
    const existing = [this.#running, ...this.#waiting].find(
      (entry) => entry !== null && entry.repositoryId === repositoryId && entry.number === number,
    );
    if (existing) return { runId: existing.runId, repositoryId, number };

    const runId = createRun(this.#db, repositoryId, number, "review", rehearsal, new Date().toISOString());
    const entry = { runId, repositoryId, number };
    this.#waiting.push(entry);
    this.#changed();
    if (this.#running === null) this.#idle = this.#pump();
    return entry;
  }

  cancel(runId: number): boolean {
    if (this.#running?.runId === runId) {
      this.#running.controller.abort();
      return true;
    }
    const index = this.#waiting.findIndex((entry) => entry.runId === runId);
    if (index < 0) return false;
    this.#waiting.splice(index, 1);
    if (getRun(this.#db, runId)?.status === "queued") {
      updateRun(this.#db, runId, { status: "cancelled", error: "taken out of the queue", finishedAt: new Date().toISOString() });
    }
    this.#changed();
    return true;
  }

  snapshot(): QueueSnapshot {
    const running = this.#running === null ? null : { runId: this.#running.runId, repositoryId: this.#running.repositoryId, number: this.#running.number };
    return { running, queued: this.#waiting.map((entry) => ({ ...entry })) };
  }

  onChange(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.#emitter.on("change", listener);
    return () => this.#emitter.off("change", listener);
  }

  whenIdle(): Promise<void> {
    return this.#idle;
  }

  async #pump(): Promise<void> {
    while (this.#waiting.length > 0) {
      const entry = this.#waiting.shift()!;
      const controller = new AbortController();
      this.#running = { ...entry, controller };
      this.#changed();
      try {
        await this.#cycle(this.#db, entry.runId, this.#dependencies, controller.signal);
      } finally {
        this.#running = null;
        this.#changed();
      }
    }
  }

  #changed(): void {
    this.#emitter.emit("change", this.snapshot());
  }
}
