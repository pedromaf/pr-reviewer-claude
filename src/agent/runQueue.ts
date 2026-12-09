import { EventEmitter } from "node:events";

import type { Database } from "../db/database.ts";

export type QueueEntry = { runId: number; repositoryId: number; number: number };

export type QueueSnapshot = { running: QueueEntry | null; queued: QueueEntry[]; paused: QueueEntry[] };

export type QueuedRun = { id: number; repositoryId: number; number: number; pausedAt: string | null };

export type RunStore<R extends QueuedRun> = {
  create: (repositoryId: number, number: number, rehearsal: boolean) => number;
  get: (id: number) => R | null;
  remove: (id: number) => void;
  paused: () => R[];
  unpause: (id: number) => void;
};

export type QueueHooks<R> = {
  onFinished?: (run: R) => void;
  onDrained?: (runs: R[]) => void;
};

export type Cycle<D> = (db: Database, runId: number, dependencies: D, signal: AbortSignal) => Promise<void>;

export class RunQueue<R extends QueuedRun, D extends { onChange?: () => void }> {
  protected readonly db: Database;
  protected readonly store: RunStore<R>;
  readonly #dependencies: D;
  readonly #cycle: Cycle<D>;
  readonly #hooks: QueueHooks<R>;
  readonly #emitter = new EventEmitter();
  #waiting: QueueEntry[] = [];
  #running: (QueueEntry & { controller: AbortController }) | null = null;
  #idle: Promise<void> = Promise.resolve();

  constructor(db: Database, store: RunStore<R>, dependencies: D, cycle: Cycle<D>, hooks: QueueHooks<R> = {}) {
    this.db = db;
    this.store = store;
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

    const runId = this.store.create(repositoryId, number, rehearsal);
    return this.push({ runId, repositoryId, number });
  }

  cancel(runId: number): boolean {
    if (this.#running?.runId === runId) {
      this.#running.controller.abort("stop");
      return true;
    }
    const index = this.#waiting.findIndex((entry) => entry.runId === runId);
    if (index >= 0) {
      this.#waiting.splice(index, 1);
      this.store.remove(runId);
      this.#changed();
      return true;
    }
    if (this.#paused().some((entry) => entry.runId === runId)) {
      this.store.remove(runId);
      this.#changed();
      return true;
    }
    return false;
  }

  stopAll(): void {
    for (const entry of this.#waiting) this.store.remove(entry.runId);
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
    this.store.unpause(runId);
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

  announce(): void {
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

  protected busyWith(repositoryId: number, number: number): boolean {
    return [...this.#active(), ...this.#paused()].some((entry) => entry.repositoryId === repositoryId && entry.number === number);
  }

  protected push(entry: QueueEntry): QueueEntry {
    this.#waiting.push(entry);
    this.#changed();
    if (this.#running === null) this.#idle = this.#pump();
    return entry;
  }

  #active(): QueueEntry[] {
    return [...(this.#running === null ? [] : [this.#running]), ...this.#waiting];
  }

  #paused(): QueueEntry[] {
    return this.store.paused().map((run) => ({ runId: run.id, repositoryId: run.repositoryId, number: run.number }));
  }

  async #pump(): Promise<void> {
    const processed: number[] = [];
    while (this.#waiting.length > 0) {
      const entry = this.#waiting.shift()!;
      const controller = new AbortController();
      this.#running = { ...entry, controller };
      this.#changed();
      try {
        await this.#cycle(this.db, entry.runId, this.#dependencies, controller.signal);
      } finally {
        if (controller.signal.aborted && controller.signal.reason === "stop" && this.store.get(entry.runId) !== null) {
          this.store.remove(entry.runId);
        }
        this.#running = null;
        this.#changed();
      }
      const finished = this.store.get(entry.runId);
      if (finished !== null && finished.pausedAt === null) {
        processed.push(entry.runId);
        this.#hooks.onFinished?.(finished);
      }
    }
    const runs = processed.flatMap((id) => {
      const run = this.store.get(id);
      return run === null ? [] : [run];
    });
    if (runs.length > 0) this.#hooks.onDrained?.(runs);
  }

  #changed(): void {
    this.#emitter.emit("change", this.snapshot());
  }
}
