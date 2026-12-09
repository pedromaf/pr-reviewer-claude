import { EventEmitter } from "node:events";

import type { RunRow } from "../agent/runs.ts";
import { NOTHING_TO_DO, type AuthorRun } from "../author/runs.ts";
import type { Database } from "../db/database.ts";
import { unableReason } from "../shared/failures.ts";
import { getSetting, listQueue } from "../db/store.ts";
import type { Notifier, Toast } from "./notifier.ts";
import type { RefreshOutcome } from "./refresh.ts";

export type NotificationKind = "needs_you" | "queue_done" | "to_review" | "author_needs_you" | "author_unable" | "author_done";

export type NotificationRow = {
  id: number;
  kind: NotificationKind;
  repositoryId: number | null;
  number: number | null;
  label: string | null;
  detail: Record<string, string | number>;
  createdAt: string;
  readAt: string | null;
};

export type NotificationInput = Omit<NotificationRow, "id" | "createdAt" | "readAt">;

export const UI_LOCALE_KEY = "ui_locale";

type Raw = {
  id: number;
  kind: NotificationKind;
  repository_id: number | null;
  number: number | null;
  label: string | null;
  detail: string | null;
  created_at: string;
  read_at: string | null;
};

export class Notifications {
  readonly #db: Database;
  readonly #notifier: Notifier;
  readonly #baseUrl: string;
  readonly #emitter = new EventEmitter();

  constructor(db: Database, notifier: Notifier, baseUrl: string) {
    this.#db = db;
    this.#notifier = notifier;
    this.#baseUrl = baseUrl;
    this.#emitter.setMaxListeners(0);
  }

  add(input: NotificationInput, now = new Date().toISOString()): NotificationRow | null {
    if (input.kind !== "queue_done") {
      const pending = this.#db
        .prepare("SELECT 1 FROM notification WHERE kind = ? AND repository_id IS ? AND number IS ? AND read_at IS NULL")
        .get(input.kind, input.repositoryId, input.number);
      if (pending !== undefined) return null;
    }

    this.#db
      .prepare("INSERT INTO notification (kind, repository_id, number, label, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(input.kind, input.repositoryId, input.number, input.label, JSON.stringify(input.detail), now);
    const id = Number((this.#db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
    const row = this.list(1).find((item) => item.id === id) ?? null;

    if (row !== null) this.#notifier.show(toastFor(row, this.#locale(), this.#baseUrl));
    this.#changed();
    return row;
  }

  fromSync(outcomes: readonly RefreshOutcome[]): void {
    const queue = listQueue(this.#db);
    for (const outcome of outcomes) {
      if (outcome.sync === null) continue;
      if (outcome.sync.open > 1 && outcome.sync.discovered.length === outcome.sync.open) continue;
      const reasons = new Map<number, string>([
        ...outcome.sync.requested.map((number) => [number, "new"] as const),
        ...outcome.sync.pushed.map((number) => [number, "updated"] as const),
        ...outcome.sync.discovered.map((number) => [number, "new"] as const),
      ]);
      for (const item of queue) {
        const reason = reasons.get(item.number);
        if (item.repositoryId !== outcome.repositoryId || reason === undefined) continue;
        if (item.classification.state !== "awaiting_review") continue;
        this.add({
          kind: "to_review",
          repositoryId: item.repositoryId,
          number: item.number,
          label: `${item.repository} #${item.number} — ${item.title}`,
          detail: { reason },
        });
      }
    }
  }

  fromRun(run: RunRow): void {
    if (run.status !== "needs_you") return;
    const item = listQueue(this.#db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
    this.add({
      kind: "needs_you",
      repositoryId: run.repositoryId,
      number: run.number,
      label: item === undefined ? `#${run.number}` : `${item.repository} #${item.number} — ${item.title}`,
      detail: {},
    });
  }

  fromAuthorRun(run: AuthorRun): void {
    const kind = run.status === "needs_you" ? "author_needs_you" : run.status === "unable" || run.status === "failed" ? "author_unable" : run.status === "done" ? "author_done" : null;
    if (kind === null || (kind === "author_done" && run.reason === NOTHING_TO_DO)) return;
    const item = listQueue(this.#db).find((candidate) => candidate.repositoryId === run.repositoryId && candidate.number === run.number);
    this.add({
      kind,
      repositoryId: run.repositoryId,
      number: run.number,
      label: item === undefined ? `#${run.number}` : `${item.repository} #${item.number} — ${item.title}`,
      detail:
        kind === "author_unable"
          ? {
              reason: (run.error ?? "").slice(0, 300),
              ...(run.failure === null ? {} : { code: run.failure.code, params: JSON.stringify(run.failure.params) }),
            }
          : { rehearsal: run.rehearsal ? 1 : 0 },
    });
  }

  queueDone(runs: readonly RunRow[]): void {
    if (runs.length === 0) return;
    const count = (status: RunRow["status"]) => runs.filter((run) => run.status === status).length;
    this.add({
      kind: "queue_done",
      repositoryId: null,
      number: null,
      label: null,
      detail: { total: runs.length, needsYou: count("needs_you"), done: count("done"), failed: count("failed") },
    });
  }

  list(limit = 30): NotificationRow[] {
    return (this.#db.prepare("SELECT * FROM notification ORDER BY id DESC LIMIT ?").all(limit) as Raw[]).map(toRow);
  }

  unread(): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM notification WHERE read_at IS NULL").get() as { n: number }).n;
  }

  read(id: number, now = new Date().toISOString()): void {
    this.#db.prepare("UPDATE notification SET read_at = ? WHERE id = ? AND read_at IS NULL").run(now, id);
    this.#changed();
  }

  readAll(now = new Date().toISOString()): void {
    this.#db.prepare("UPDATE notification SET read_at = ? WHERE read_at IS NULL").run(now);
    this.#changed();
  }

  dismiss(kind: NotificationKind, repositoryId: number, number: number): void {
    this.#db.prepare("DELETE FROM notification WHERE kind = ? AND repository_id = ? AND number = ? AND read_at IS NULL").run(kind, repositoryId, number);
    this.#changed();
  }

  clear(): void {
    this.#db.prepare("DELETE FROM notification").run();
    this.#changed();
  }

  onChange(listener: (unread: number) => void): () => void {
    this.#emitter.on("change", listener);
    return () => this.#emitter.off("change", listener);
  }

  #locale(): "pt-BR" | "en" {
    return getSetting(this.#db, UI_LOCALE_KEY) === "en" ? "en" : "pt-BR";
  }

  #changed(): void {
    this.#emitter.emit("change", this.unread());
  }
}

export function toastFor(row: NotificationRow, locale: "pt-BR" | "en", baseUrl: string): Toast {
  const pt = locale === "pt-BR";
  const target = row.repositoryId === null || row.number === null ? `${baseUrl}/?view=agent` : `${baseUrl}/?pr=${row.repositoryId}:${row.number}`;
  switch (row.kind) {
    case "needs_you":
      return { title: pt ? "O agente revisor precisa de você" : "The reviewer agent needs you", body: row.label ?? "", url: target };
    case "to_review":
      return {
        title:
          row.detail["reason"] === "updated"
            ? pt
              ? "PR atualizado para revisar"
              : "Pull request updated, to review"
            : pt
              ? "Novo PR para revisar"
              : "New pull request to review",
        body: row.label ?? "",
        url: target,
      };
    case "author_needs_you":
      return { title: pt ? "Meu PR: o agente autor precisa de você" : "My pull request: the author agent needs you", body: row.label ?? "", url: target };
    case "author_unable": {
      const reason = unableReason(row.detail, locale);
      return {
        title: pt ? "Meu PR: o agente autor não conseguiu" : "My pull request: the author agent could not do it",
        body: `${row.label ?? ""}${reason === "" ? "" : ` — ${reason}`}`,
        url: target,
      };
    }
    case "author_done":
      return {
        title: row.detail["rehearsal"] === 1 ? (pt ? "Meu PR: ensaio pronto" : "My pull request: rehearsal ready") : pt ? "Meu PR: atualizado pelo agente autor" : "My pull request: updated by the author agent",
        body: row.label ?? "",
        url: target,
      };
    case "queue_done": {
      const { total = 0, needsYou = 0 } = row.detail as Record<string, number>;
      return {
        title: pt ? "A fila do agente revisor acabou" : "The reviewer agent's queue is done",
        body: pt ? `${total} revisado(s), ${needsYou} precisa(m) de você` : `${total} reviewed, ${needsYou} need you`,
        url: target,
      };
    }
  }
}

function toRow(raw: Raw): NotificationRow {
  let detail: Record<string, string | number> = {};
  try {
    detail = raw.detail === null ? {} : (JSON.parse(raw.detail) as Record<string, string | number>);
  } catch {
    detail = {};
  }
  return {
    id: raw.id,
    kind: raw.kind,
    repositoryId: raw.repository_id,
    number: raw.number,
    label: raw.label,
    detail,
    createdAt: raw.created_at,
    readAt: raw.read_at,
  };
}
