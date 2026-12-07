import type { Hono } from "hono";

import type { RunQueue } from "../agent/runQueue.ts";
import { readAgentSettings } from "../agent/settings.ts";
import { publishAuthorRun, PublishError, type AuthorDependencies } from "../author/cycle.ts";
import { authorEvents, chooseReply, getAuthorRun, latestAuthorRun, runReplies, type AuthorRun } from "../author/runs.ts";
import type { Config } from "../config.ts";
import type { Database } from "../db/database.ts";
import { listQueue } from "../db/store.ts";
import { getEnvironment } from "../environment/store.ts";
import type { createProvider } from "../providers/factory.ts";

export type AuthorQueue = RunQueue<AuthorRun, AuthorDependencies>;

export function authorRoutes(
  api: Hono,
  { db, config, queue, providerFactory }: { db: Database; config: Config; queue: AuthorQueue | undefined; providerFactory?: typeof createProvider },
): void {
  const unavailable = { error: "The author agent is not available." };

  api.get("/author/queue", (c) => c.json(queue?.snapshot() ?? { running: null, queued: [], paused: [] }));

  api.post("/pull-requests/:repositoryId/:number/author", (c) => {
    if (queue === undefined) return c.json(unavailable, 503);
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const item = listQueue(db).find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
    if (item === undefined) return c.json({ error: "Unknown pull request." }, 404);
    if (item.classification.state !== "mine") return c.json({ error: "Only my own pull requests can be worked on." }, 409);
    if (item.draft) return c.json({ error: "A draft is left alone." }, 409);
    return c.json(queue.enqueue(repositoryId, number, readAgentSettings(db).authorRehearsal), 202);
  });

  api.get("/pull-requests/:repositoryId/:number/author", (c) => {
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const run = latestAuthorRun(db, repositoryId, number);
    const snapshot = queue?.snapshot();
    const position =
      snapshot === undefined || run === null
        ? null
        : snapshot.running?.runId === run.id
          ? "running"
          : snapshot.paused.some((entry) => entry.runId === run.id)
            ? "paused"
            : snapshot.queued.findIndex((entry) => entry.runId === run.id) >= 0
              ? snapshot.queued.findIndex((entry) => entry.runId === run.id) + 1
              : null;
    return c.json({
      environment: getEnvironment(db, repositoryId) !== null,
      run,
      position,
      events: run === null ? [] : authorEvents(db, run.id),
      replies: run === null ? [] : runReplies(db, run.id),
    });
  });

  api.patch("/author/replies/:id", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const choice = body["choice"];
    if (choice !== "pending" && choice !== "approved" && choice !== "rejected") return c.json({ error: "choice must be pending, approved or rejected." }, 400);
    const text = typeof body["body"] === "string" && body["body"].trim() !== "" ? body["body"].trim() : null;
    const reply = chooseReply(db, Number(c.req.param("id")), choice, text);
    return reply === null ? c.json({ error: "Unknown reply." }, 404) : c.json({ reply });
  });

  api.post("/author/runs/:id/publish", async (c) => {
    try {
      await publishAuthorRun(db, Number(c.req.param("id")), {
        dataDir: config.dataDir,
        ...(providerFactory === undefined ? {} : { providerFactory }),
        onChange: () => undefined,
      });
      return c.json({ run: getAuthorRun(db, Number(c.req.param("id"))) });
    } catch (error) {
      if (error instanceof PublishError) return c.json({ error: error.message, failure: error.failure }, error.status);
      throw error;
    }
  });

  api.post("/author/queue/stop-all", (c) => {
    if (queue === undefined) return c.json(unavailable, 503);
    queue.stopAll();
    return c.json(queue.snapshot());
  });

  api.put("/author/queue/order", async (c) => {
    if (queue === undefined) return c.json(unavailable, 503);
    const body = (await c.req.json()) as { runIds?: unknown };
    if (!Array.isArray(body.runIds) || !body.runIds.every((id) => Number.isInteger(id))) return c.json({ error: "runIds must be a list of ids." }, 400);
    queue.reorder(body.runIds as number[]);
    return c.json(queue.snapshot());
  });

  for (const [action, run] of [
    ["pause", (id: number) => queue?.pause(id) ?? false],
    ["resume", (id: number) => queue?.resume(id) ?? false],
    ["cancel", (id: number) => queue?.cancel(id) ?? false],
  ] as const) {
    api.post(`/author/runs/:id/${action}`, (c) => (run(Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: `Nothing to ${action}.` }, 409)));
  }
}
