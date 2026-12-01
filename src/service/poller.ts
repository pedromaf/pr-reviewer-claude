import { EventEmitter } from "node:events";

import type { Database } from "../db/database.ts";
import { refreshAll, type RefreshOutcome } from "./refresh.ts";

export type PollerStatus = {
  running: boolean;
  busy: boolean;
  intervalMs: number;
  lastRunAt: string | null;
  lastError: string | null;
  lastOutcomes: RefreshOutcome[];
};

export type PollerOptions = {
  dataDir: string;
  intervalMs?: number;
  refresh?: typeof refreshAll;
};

export const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

export class Poller {
  readonly #db: Database;
  readonly #dataDir: string;
  #intervalMs: number;
  readonly #refresh: typeof refreshAll;
  readonly #emitter = new EventEmitter();

  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<RefreshOutcome[]> | null = null;
  #followUp: Promise<RefreshOutcome[]> | null = null;
  #lastRunAt: string | null = null;
  #lastError: string | null = null;
  #lastOutcomes: RefreshOutcome[] = [];

  constructor(db: Database, options: PollerOptions) {
    this.#db = db;
    this.#dataDir = options.dataDir;
    this.#intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.#refresh = options.refresh ?? refreshAll;
    this.#emitter.setMaxListeners(0);
  }

  start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => this.#tick(), this.#intervalMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer === null) return;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  changeInterval(intervalMs: number): void {
    this.#intervalMs = intervalMs;
    if (this.#timer === null) return;
    this.stop();
    this.start();
  }

  refreshNow(): Promise<RefreshOutcome[]> {
    if (this.#inFlight === null) return this.#begin();

    this.#followUp ??= this.#inFlight.then(() => {
      this.#followUp = null;
      return this.#begin();
    });
    return this.#followUp;
  }

  async whenIdle(): Promise<void> {
    while (this.#inFlight !== null || this.#followUp !== null) {
      await (this.#followUp ?? this.#inFlight);
    }
  }

  #tick(): void {
    if (this.#inFlight === null) void this.#begin();
  }

  #begin(): Promise<RefreshOutcome[]> {
    this.#inFlight = this.#run().finally(() => {
      this.#inFlight = null;
      this.#emitter.emit("change", this.status);
    });
    this.#emitter.emit("change", this.status);
    return this.#inFlight;
  }

  onChange(listener: (status: PollerStatus) => void): () => void {
    this.#emitter.on("change", listener);
    return () => this.#emitter.off("change", listener);
  }

  get status(): PollerStatus {
    return {
      running: this.#timer !== null,
      busy: this.#inFlight !== null || this.#followUp !== null,
      intervalMs: this.#intervalMs,
      lastRunAt: this.#lastRunAt,
      lastError: this.#lastError,
      lastOutcomes: this.#lastOutcomes,
    };
  }

  async #run(): Promise<RefreshOutcome[]> {
    try {
      const outcomes = await this.#refresh(this.#db, { dataDir: this.#dataDir });
      this.#lastOutcomes = outcomes;
      this.#lastError = null;
      return outcomes;
    } catch (error) {
      this.#lastError = error instanceof Error ? error.message : String(error);
      this.#lastOutcomes = [];
      return [];
    } finally {
      this.#lastRunAt = new Date().toISOString();
    }
  }
}
