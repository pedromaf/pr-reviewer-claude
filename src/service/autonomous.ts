import type { Database } from "../db/database.ts";
import { getSetting, listQueue, listRepositories, setSetting, type QueueItem } from "../db/store.ts";
import { sameCommit } from "../git/commit.ts";
import { latestRun, type RunRow } from "../agent/runs.ts";
import { latestAuthorRun, type AuthorRun } from "../author/runs.ts";
import { authorWorkKey, hasAuthorWork } from "../author/work.ts";
import type { QueueSnapshot } from "../agent/runQueue.ts";

export const AUTONOMOUS_KEY = "autonomous_mode";

export type AutonomousQueue = {
  enqueue(repositoryId: number, number: number, rehearsal: boolean): unknown;
  snapshot(): QueueSnapshot;
};

export type AutonomousStatus = { on: boolean; repositoryIds: number[] };

export function readAutonomous(db: Database): boolean {
  return getSetting(db, AUTONOMOUS_KEY) === "1";
}

export function writeAutonomous(db: Database, on: boolean, now: string): void {
  setSetting(db, AUTONOMOUS_KEY, on ? "1" : "0", now);
}

export function autonomousRepositories(db: Database): number[] {
  return listRepositories(db)
    .filter((repository) => repository.active && repository.autonomous)
    .map((repository) => repository.id);
}

export function autonomousStatus(db: Database): AutonomousStatus {
  return { on: readAutonomous(db), repositoryIds: autonomousRepositories(db) };
}

function repliedAt(item: QueueItem): string | null {
  return item.classification.rule === "replied_after_review" ? (item.classification.detail?.["repliedAt"] ?? null) : null;
}

function busyKeys(snapshot: QueueSnapshot): Set<string> {
  return new Set(
    [snapshot.running, ...snapshot.queued, ...snapshot.paused].filter((entry) => entry !== null).map((entry) => `${entry.repositoryId}#${entry.number}`),
  );
}

export function candidates(
  items: readonly QueueItem[],
  repositoryIds: readonly number[],
  latest: (repositoryId: number, number: number) => RunRow | null,
  skip: (item: QueueItem) => boolean,
): QueueItem[] {
  const watched = new Set(repositoryIds);
  return items
    .filter((item) => watched.has(item.repositoryId) && item.classification.state === "awaiting_review" && !skip(item))
    .filter((item) => {
      const run = latest(item.repositoryId, item.number);
      if (run === null || run.head === null || !sameCommit(run.head, item.head)) return true;
      const replied = repliedAt(item);
      if (replied !== null && Date.parse(run.createdAt) < Date.parse(replied)) return true;
      return run.status === "failed" || run.status === "cancelled";
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
}

export function authorCandidates(
  items: readonly QueueItem[],
  repositoryIds: readonly number[],
  latest: (repositoryId: number, number: number) => AuthorRun | null,
  skip: (item: QueueItem) => boolean,
): QueueItem[] {
  const watched = new Set(repositoryIds);
  return items
    .filter((item) => watched.has(item.repositoryId) && hasAuthorWork(item) && !skip(item))
    .filter((item) => {
      const run = latest(item.repositoryId, item.number);
      if (run === null || run.status === "cancelled") return true;
      if (run.workKey === null) return run.startHead === null || !sameCommit(run.startHead, item.head);
      return run.workKey !== authorWorkKey(item);
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
}

export type AuthorSide = { queue: AutonomousQueue; rehearsal: () => boolean };

export class Autonomous {
  readonly #db: Database;
  readonly #queue: AutonomousQueue;
  readonly #rehearsal: () => boolean;
  readonly #author: AuthorSide | null;
  readonly #attempted = new Set<string>();
  readonly #authorAttempted = new Set<string>();

  constructor(db: Database, queue: AutonomousQueue, rehearsal: () => boolean, author: AuthorSide | null = null) {
    this.#db = db;
    this.#queue = queue;
    this.#rehearsal = rehearsal;
    this.#author = author;
  }

  get on(): boolean {
    return readAutonomous(this.#db);
  }

  repositories(): number[] {
    return this.on ? autonomousRepositories(this.#db) : [];
  }

  enqueue(): number {
    const repositoryIds = this.repositories();
    if (repositoryIds.length === 0) return 0;

    const busy = busyKeys(this.#queue.snapshot());
    const key = (item: QueueItem): string => `${item.repositoryId}#${item.number}@${item.head}|${repliedAt(item) ?? ""}`;
    const chosen = candidates(
      listQueue(this.#db),
      repositoryIds,
      (repositoryId, number) => latestRun(this.#db, repositoryId, number),
      (item) => busy.has(`${item.repositoryId}#${item.number}`) || this.#attempted.has(key(item)),
    );

    const rehearsal = this.#rehearsal();
    for (const item of chosen) {
      this.#attempted.add(key(item));
      this.#queue.enqueue(item.repositoryId, item.number, rehearsal);
    }
    return chosen.length + this.#enqueueAuthor(repositoryIds);
  }

  #enqueueAuthor(repositoryIds: readonly number[]): number {
    if (this.#author === null) return 0;
    const { queue } = this.#author;
    const busy = busyKeys(queue.snapshot());
    const key = (item: QueueItem): string => `${item.repositoryId}#${item.number}@${authorWorkKey(item)}`;
    const chosen = authorCandidates(
      listQueue(this.#db),
      repositoryIds,
      (repositoryId, number) => latestAuthorRun(this.#db, repositoryId, number),
      (item) => busy.has(`${item.repositoryId}#${item.number}`) || this.#authorAttempted.has(key(item)),
    );

    const rehearsal = this.#author.rehearsal();
    for (const item of chosen) {
      this.#authorAttempted.add(key(item));
      queue.enqueue(item.repositoryId, item.number, rehearsal);
    }
    return chosen.length;
  }
}
