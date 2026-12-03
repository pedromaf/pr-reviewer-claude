import { EventEmitter } from "node:events";

import type { Database } from "../db/database.ts";
import { refreshAll, type RefreshOutcome } from "./refresh.ts";

export type PollerStatus = {
  running: boolean;
  busy: boolean;
  focus: number | null;
  intervalMs: number;
  lastRunAt: string | null;
  lastError: string | null;
  lastOutcomes: RefreshOutcome[];
};

export type PollerOptions = {
  dataDir: string;
  intervalMs?: number;
  refresh?: typeof refreshAll;
  now?: () => number;
  lightCheck?: () => number[];
  autonomous?: () => number[];
  onSynced?: (outcomes: RefreshOutcome[]) => void;
};

export const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

export class Poller {
  readonly #db: Database;
  readonly #dataDir: string;
  #intervalMs: number;
  readonly #refresh: typeof refreshAll;
  readonly #now: () => number;
  readonly #lightCheck: (() => number[]) | undefined;
  readonly #autonomous: () => number[];
  #autonomousRunning = false;
  readonly #onSynced: ((outcomes: RefreshOutcome[]) => void) | undefined;
  #lightRunning = false;
  readonly #emitter = new EventEmitter();

  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<RefreshOutcome[]> | null = null;
  #followUp: Promise<RefreshOutcome[]> | null = null;
  #focus: number | null = null;
  readonly #lastRunAt = new Map<number, number>();
  #lastError: string | null = null;
  #lastOutcomes: RefreshOutcome[] = [];

  constructor(db: Database, options: PollerOptions) {
    this.#db = db;
    this.#dataDir = options.dataDir;
    this.#intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.#refresh = options.refresh ?? refreshAll;
    this.#now = options.now ?? Date.now;
    this.#lightCheck = options.lightCheck;
    this.#autonomous = options.autonomous ?? (() => []);
    this.#onSynced = options.onSynced;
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

  get focus(): number | null {
    return this.#focus;
  }

  setFocus(repositoryId: number | null): void {
    if (this.#focus === repositoryId) return;
    this.#focus = repositoryId;
    this.#lastError = null;
    this.#lastOutcomes = [];
    this.#emitter.emit("change", this.status);
  }

  isStale(repositoryId: number): boolean {
    const last = this.#lastRunAt.get(repositoryId);
    return last === undefined || this.#now() - last >= this.#intervalMs;
  }

  forget(repositoryId: number): void {
    this.#lastRunAt.delete(repositoryId);
    if (this.#focus === repositoryId) this.setFocus(null);
  }

  refreshNow(): Promise<RefreshOutcome[]> {
    if (this.#focus === null && this.#inFlight === null) return Promise.resolve([]);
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

  onChange(listener: (status: PollerStatus) => void): () => void {
    this.#emitter.on("change", listener);
    return () => this.#emitter.off("change", listener);
  }

  get status(): PollerStatus {
    const last = this.#focus === null ? undefined : this.#lastRunAt.get(this.#focus);
    return {
      running: this.#timer !== null,
      busy: this.#inFlight !== null || this.#followUp !== null,
      focus: this.#focus,
      intervalMs: this.#intervalMs,
      lastRunAt: last === undefined ? null : new Date(last).toISOString(),
      lastError: this.#lastError,
      lastOutcomes: this.#lastOutcomes,
    };
  }

  #tick(): void {
    if (this.#inFlight === null && this.#focus !== null) void this.#begin();
    void this.checkAutonomous();
    void this.checkOthers();
  }

  async checkAutonomous(): Promise<void> {
    if (this.#autonomousRunning) return;
    const repositoryIds = this.#autonomous().filter((id) => id !== this.#focus);
    if (repositoryIds.length === 0) return;
    this.#autonomousRunning = true;
    try {
      const outcomes = await this.#refresh(this.#db, { dataDir: this.#dataDir, repositoryIds });
      this.#onSynced?.(outcomes);
    } catch {
      return;
    } finally {
      this.#autonomousRunning = false;
    }
  }

  async checkOthers(): Promise<void> {
    if (this.#lightCheck === undefined || this.#lightRunning) return;
    const full = new Set(this.#autonomous());
    const repositoryIds = this.#lightCheck().filter((id) => id !== this.#focus && !full.has(id));
    if (repositoryIds.length === 0) return;
    this.#lightRunning = true;
    try {
      const outcomes = await this.#refresh(this.#db, { dataDir: this.#dataDir, repositoryIds, light: true });
      this.#onSynced?.(outcomes);
    } catch {
      return;
    } finally {
      this.#lightRunning = false;
    }
  }

  #begin(): Promise<RefreshOutcome[]> {
    this.#inFlight = this.#run(this.#focus).finally(() => {
      this.#inFlight = null;
      this.#emitter.emit("change", this.status);
    });
    this.#emitter.emit("change", this.status);
    return this.#inFlight;
  }

  async #run(repositoryId: number | null): Promise<RefreshOutcome[]> {
    if (repositoryId === null) return [];

    try {
      const outcomes = await this.#refresh(this.#db, {
        dataDir: this.#dataDir,
        repositoryIds: [repositoryId],
      });
      const failed = outcomes.find((outcome) => outcome.error !== null);
      this.#onSynced?.(outcomes);
      this.#lastOutcomes = outcomes;
      this.#lastError = failed?.error ?? null;
      return outcomes;
    } catch (error) {
      this.#lastError = error instanceof Error ? error.message : String(error);
      this.#lastOutcomes = [];
      return [];
    } finally {
      this.#lastRunAt.set(repositoryId, this.#now());
    }
  }
}
