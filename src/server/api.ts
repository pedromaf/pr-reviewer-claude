import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { checkAgent } from "../agent/check.ts";
import { readCatalog, readiness, refreshCatalog, type ModelInfo } from "../agent/models.ts";
import type { AgentQueue } from "../agent/queue.ts";
import { UI_LOCALE_KEY, type Notifications } from "../service/notifications.ts";
import { autonomousStatus, writeAutonomous, type Autonomous } from "../service/autonomous.ts";
import { usageSummary } from "../service/usage.ts";
import type { AccountUsageReader } from "../service/accountUsage.ts";
import {
  checkoutDirectory,
  composeProblems,
  environmentDirectory,
  projectName,
  resolveCompose,
  writeComposeFile,
} from "../environment/compose.ts";
import { deleteEnvironment, getEnvironment, readEnvironmentInput, saveEnvironment } from "../environment/store.ts";
import { authorRoutes, type AuthorQueue } from "./authorApi.ts";
import { publishRun, PublishError } from "../agent/cycle.ts";
import { chooseComment, commentRun, conversation, getRun, latestRun, publishable, runComments, runEvents, updateRun } from "../agent/runs.ts";
import {
  AUTHOR_TIMEOUT_MAX_MINUTES,
  TEST_TIMEOUT_MAX_MINUTES,
  TIMEOUT_MAX_MINUTES,
  TIMEOUT_MIN_MINUTES,
  readAgentSettings,
  writeAgentSettings,
} from "../agent/settings.ts";
import type { Config } from "../config.ts";
import { currentVersion, type Database } from "../db/database.ts";
import {
  createConnection,
  createRepository,
  deleteConnection,
  getConnectionToken,
  listConnections,
  listEvents,
  countEvents,
  clearEvents,
  listPullRequestEvents,
  listQueue,
  listRepositories,
  deleteRepository,
  findRepository,
  setConnectionIdentity,
  setConnectionToken,
  setRepositoryActive,
  setRepositoryAutonomous,
  setSetting,
} from "../db/store.ts";
import { exists as mirrorExists, mirrorPath, pruneMirrors, removeMirror, type MirrorRef } from "../git/mirror.ts";
import { anchorKey, loadSnippets, type Anchor, type SnippetLine } from "../git/snippet.ts";
import { createProvider } from "../providers/factory.ts";
import { PROVIDER_FEATURES, ProviderError, type Provider, type ProviderKind, type PullRequestState } from "../providers/types.ts";
import type { Poller } from "../service/poller.ts";
import { runAction, syncAllCandidates } from "../service/actions.ts";
import {
  POLL_INTERVAL_MAX_SECONDS,
  POLL_INTERVAL_MIN_SECONDS,
  isPollInterval,
  readSettings,
  writePollInterval,
} from "../service/settings.ts";
import { REVIEWABLE_STATES } from "../queue/classify.ts";
import { ACTION_NAMES, type ActionName } from "../queue/gates.ts";
import { listNotices, markNotices } from "../queue/notices.ts";
import { ANY_BRANCH, POLICY_CATALOG, acceptsValue, policySpec, type MergeStrategy } from "../rules/catalog.ts";
import {
  copyInstructions,
  createInstruction,
  deleteInstruction,
  listInstructions,
  listPolicySettings,
  setPolicy,
  updateInstruction,
} from "../rules/store.ts";

const ACTIONS = new Set<ActionName>(ACTION_NAMES);

const MODELS_FRESH_MS = 10 * 60 * 1000;

export type ApiDependencies = {
  db: Database;
  config: Config;
  poller: Poller;
  providerFactory?: typeof createProvider;
  agentCheck?: typeof checkAgent;
  agentModels?: (binary: string) => Promise<ModelInfo[]>;
  agentQueue?: AgentQueue;
  notifications?: Notifications;
  composeResolver?: typeof resolveCompose;
  authorQueue?: AuthorQueue;
  autonomous?: Autonomous;
  accountUsage?: AccountUsageReader;
  onQuit?: () => void;
};

export function createApi({ db, config, poller, providerFactory, agentCheck, agentModels, agentQueue, notifications, composeResolver, authorQueue, autonomous, accountUsage, onQuit }: ApiDependencies): Hono {
  const api = new Hono();
  const makeProvider = providerFactory ?? createProvider;
  authorRoutes(api, { db, config, queue: authorQueue, ...(providerFactory === undefined ? {} : { providerFactory }) });

  api.onError((error, c) => c.json({ error: describe(error) }, 500));

  api.get("/health", (c) =>
    c.json({
      status: "ok",
      dataDir: config.dataDir,
      node: process.versions.node,
      schemaVersion: currentVersion(db),
    }),
  );

  api.post("/quit", (c) => {
    if (onQuit !== undefined) setTimeout(onQuit, 100);
    return c.json({ ok: true, stopping: onQuit !== undefined });
  });

  const startAutonomous = (): void => {
    if (autonomous === undefined || !autonomous.on) return;
    autonomous.enqueue();
    void poller.checkAutonomous();
  };

  api.get("/autonomous", (c) => c.json(autonomousStatus(db)));

  api.get("/usage", async (c) => {
    const account = accountUsage === undefined ? null : await accountUsage.current(c.req.query("fresh") === "1");
    return c.json({ account, windows: usageSummary(db, Date.now()) });
  });

  api.put("/autonomous", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    if (typeof body["on"] !== "boolean") return c.json({ error: "on must be true or false." }, 400);
    writeAutonomous(db, body["on"], new Date().toISOString());
    startAutonomous();
    return c.json(autonomousStatus(db));
  });

  api.get("/settings", (c) =>
    c.json({
      ...readSettings(db),
      limits: { pollIntervalSeconds: { min: POLL_INTERVAL_MIN_SECONDS, max: POLL_INTERVAL_MAX_SECONDS } },
    }),
  );

  api.put("/settings", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const seconds = body["pollIntervalSeconds"];

    if (!isPollInterval(seconds)) {
      return c.json(
        {
          error: `pollIntervalSeconds must be a whole number between ${POLL_INTERVAL_MIN_SECONDS} and ${POLL_INTERVAL_MAX_SECONDS}.`,
        },
        400,
      );
    }

    writePollInterval(db, seconds, new Date().toISOString());
    poller.changeInterval(seconds * 1000);
    return c.json(readSettings(db));
  });

  const refreshModels = (): ReturnType<typeof refreshCatalog> =>
    agentModels === undefined
      ? refreshCatalog(db, readAgentSettings(db).binary)
      : refreshCatalog(db, readAgentSettings(db).binary, agentModels);

  const agentView = (catalog = readCatalog(db)) => {
    const settings = readAgentSettings(db);
    return {
      settings,
      catalog,
      readiness: readiness(settings, catalog),
      limits: {
        timeoutMinutes: { min: TIMEOUT_MIN_MINUTES, max: TIMEOUT_MAX_MINUTES },
        authorTimeoutMinutes: { min: TIMEOUT_MIN_MINUTES, max: AUTHOR_TIMEOUT_MAX_MINUTES },
        testTimeoutMinutes: { min: TIMEOUT_MIN_MINUTES, max: TEST_TIMEOUT_MAX_MINUTES },
      },
    };
  };

  api.get("/agent", async (c) => {
    const cached = readCatalog(db);
    const stale = cached === null || Date.now() - Date.parse(cached.checkedAt) > MODELS_FRESH_MS;
    return c.json(agentView(stale ? await refreshModels() : cached));
  });

  api.get("/agent/status", (c) => {
    const settings = readAgentSettings(db);
    return c.json({ model: settings.model, effort: settings.effort, readiness: readiness(settings, readCatalog(db)) });
  });

  api.put("/agent", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const catalog = readCatalog(db);
    if (catalog !== null && (body["model"] !== undefined || body["effort"] !== undefined)) {
      const current = readAgentSettings(db);
      const choice = {
        model: typeof body["model"] === "string" ? body["model"] : current.model,
        effort: typeof body["effort"] === "string" ? body["effort"] : current.effort,
      };
      const problems = readiness(choice, catalog);
      if (problems.includes("model_unavailable")) return c.json({ error: `${choice.model} is not an available model.` }, 400);
      if (problems.includes("effort_unavailable")) {
        return c.json({ error: `${choice.model} does not accept the ${choice.effort} effort.` }, 400);
      }
    }
    const outcome = writeAgentSettings(db, body, new Date().toISOString());
    return "error" in outcome ? c.json({ error: outcome.error }, 400) : c.json(agentView());
  });

  api.get("/agent/check", async (c) => {
    const [check, catalog] = await Promise.all([(agentCheck ?? checkAgent)(readAgentSettings(db).binary), refreshModels()]);
    return c.json({ ...check, agent: agentView(catalog) });
  });

  api.get("/notifications", (c) => c.json({ items: notifications?.list() ?? [], unread: notifications?.unread() ?? 0 }));

  api.post("/notifications/:id/read", (c) => {
    notifications?.read(Number(c.req.param("id")));
    return c.json({ ok: true });
  });

  api.post("/notifications/read-all", (c) => {
    notifications?.readAll();
    return c.json({ ok: true });
  });

  api.delete("/notifications", (c) => {
    notifications?.clear();
    return c.json({ ok: true });
  });

  api.get("/notices", (c) => c.json({ notices: listNotices(db, listQueue(db)) }));

  api.put("/notices/sent", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const keys = body["keys"];
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string") || typeof body["sent"] !== "boolean") {
      return c.json({ error: "keys must be a list of strings and sent a boolean." }, 400);
    }
    markNotices(db, keys as string[], body["sent"], new Date().toISOString());
    return c.json({ notices: listNotices(db, listQueue(db)) });
  });

  api.put("/ui-locale", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    if (body["locale"] !== "en" && body["locale"] !== "pt-BR") return c.json({ error: "locale must be en or pt-BR." }, 400);
    setSetting(db, UI_LOCALE_KEY, body["locale"], new Date().toISOString());
    return c.json({ ok: true });
  });

  api.get("/agent/queue", (c) => c.json(agentQueue?.snapshot() ?? { running: null, queued: [], paused: [] }));

  api.post("/pull-requests/:repositoryId/:number/review", (c) => {
    if (agentQueue === undefined) return c.json({ error: "The agent is not available." }, 503);
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const item = listQueue(db).find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
    if (item === undefined) return c.json({ error: "Unknown pull request." }, 404);
    if (!REVIEWABLE_STATES.includes(item.classification.state)) return c.json({ error: "This pull request is not waiting for review." }, 409);
    return c.json(agentQueue.enqueue(repositoryId, number, readAgentSettings(db).rehearsal), 202);
  });

  api.patch("/agent/comments/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json()) as Record<string, unknown>;
    const choice = body["choice"];
    const text = body["body"];
    if (choice !== "pending" && choice !== "approved" && choice !== "rejected") return c.json({ error: "choice must be pending, approved or rejected." }, 400);
    if (text !== undefined && !isText(text)) return c.json({ error: "body cannot be empty." }, 400);

    const runId = commentRun(db, id);
    const run = runId === null ? null : getRun(db, runId);
    if (run === null) return c.json({ error: "Unknown comment." }, 404);
    if (!publishable(run)) return c.json({ error: "This review can no longer be changed." }, 409);
    return chooseComment(db, id, choice, typeof text === "string" ? text.trim() : null)
      ? c.json({ ok: true })
      : c.json({ error: "A dropped comment cannot be chosen." }, 409);
  });

  api.patch("/agent/runs/:id", async (c) => {
    const run = getRun(db, Number(c.req.param("id")));
    const body = (await c.req.json()) as Record<string, unknown>;
    if (run === null) return c.json({ error: "Unknown review." }, 404);
    const summary = body["summary"];
    if (!isText(summary)) return c.json({ error: "summary cannot be empty." }, 400);
    if (!publishable(run)) return c.json({ error: "This review can no longer be changed." }, 409);
    updateRun(db, run.id, { summary: summary.trim() });
    return c.json({ ok: true });
  });

  api.post("/agent/runs/:id/publish", async (c) => {
    try {
      await publishRun(db, Number(c.req.param("id")), {
        dataDir: config.dataDir,
        ...(providerFactory === undefined ? {} : { providerFactory }),
      });
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof PublishError) return c.json({ error: error.message, failure: error.failure }, error.status);
      throw error;
    }
  });

  api.post("/agent/runs/:id/revise", async (c) => {
    if (agentQueue === undefined) return c.json({ error: "The agent is not available." }, 503);
    const run = getRun(db, Number(c.req.param("id")));
    const body = (await c.req.json()) as Record<string, unknown>;
    if (run === null) return c.json({ error: "Unknown review." }, 404);
    if (run.status !== "needs_you" || run.appliedAt !== null) return c.json({ error: "Only a review waiting for you can be talked over." }, 409);
    if (!isText(body["message"])) return c.json({ error: "message is required." }, 400);
    const entry = agentQueue.revise(run, body["message"].trim());
    return entry === null ? c.json({ error: "This pull request already has a review queued or running." }, 409) : c.json(entry, 202);
  });

  api.post("/agent/queue/stop-all", (c) => {
    agentQueue?.stopAll();
    return c.json({ ok: true });
  });

  api.put("/agent/queue/order", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const ids = body["runIds"];
    if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id))) return c.json({ error: "runIds must be a list of run ids." }, 400);
    agentQueue?.reorder(ids as number[]);
    return c.json(agentQueue?.snapshot() ?? { running: null, queued: [], paused: [] });
  });

  api.post("/agent/runs/:id/pause", (c) =>
    agentQueue?.pause(Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "Only the review running now can be paused." }, 409),
  );

  api.post("/agent/runs/:id/resume", (c) =>
    agentQueue?.resume(Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "That review is not paused." }, 409),
  );

  api.post("/agent/runs/:id/cancel", (c) =>
    agentQueue?.cancel(Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "Nothing to cancel." }, 404),
  );

  api.get("/pull-requests/:repositoryId/:number/agent", async (c) => {
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const run = latestRun(db, repositoryId, number);
    const comments = run === null ? [] : runComments(db, run.id);

    const anchors = new Map<number, Anchor>();
    for (const comment of comments) {
      if (comment.path !== null && comment.line !== null) anchors.set(comment.id, { path: comment.path, line: comment.line, side: "new" });
    }
    let snippets = new Map<string, SnippetLine[] | null>();
    const item = listQueue(db).find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
    if (run?.head != null && item !== undefined && anchors.size > 0) {
      const mirror = mirrorPath(config.dataDir, { connectionId: item.connectionId, repository: item.repository });
      if (mirrorExists(mirror)) {
        snippets = await loadSnippets(mirror, item.targetBranch, run.head, [...anchors.values()]).catch(() => snippets);
      }
    }

    return c.json({
      run: run === null ? null : { ...run, publishable: publishable(run) },
      conversation: run === null ? [] : conversation(db, run),
      events: run === null ? [] : runEvents(db, run.id),
      comments: comments.map((comment) => {
        const anchor = anchors.get(comment.id);
        return { ...comment, snippet: anchor === undefined ? null : (snippets.get(anchorKey(anchor)) ?? null) };
      }),
      queue: agentQueue?.snapshot() ?? { running: null, queued: [], paused: [] },
    });
  });

  api.get("/queue", (c) => c.json({ items: listQueue(db).filter((item) => !item.draft), status: poller.status }));

  const eventScope = (value: string | undefined): number | null | undefined => {
    if (value === undefined || value === "") return null;
    const id = Number.parseInt(value, 10);
    return Number.isNaN(id) ? undefined : id;
  };

  api.get("/events", (c) => {
    const repositoryId = eventScope(c.req.query("repositoryId"));
    if (repositoryId === undefined) return c.json({ error: "Unknown repository." }, 400);
    const limit = Number.parseInt(c.req.query("limit") ?? "100", 10);
    const offset = Number.parseInt(c.req.query("offset") ?? "0", 10);
    return c.json({
      events: listEvents(
        db,
        Number.isNaN(limit) ? 100 : Math.min(Math.max(limit, 1), 200),
        Number.isNaN(offset) ? 0 : Math.max(offset, 0),
        repositoryId,
      ),
      total: countEvents(db, repositoryId),
    });
  });

  api.delete("/events", (c) => {
    const repositoryId = eventScope(c.req.query("repositoryId"));
    if (repositoryId === undefined) return c.json({ error: "Unknown repository." }, 400);
    return c.json({ deleted: clearEvents(db, repositoryId) });
  });

  api.put("/focus", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const repositoryId = body["repositoryId"];

    if (repositoryId === null) {
      poller.setFocus(null);
      return c.json({ status: poller.status });
    }

    const repository = listRepositories(db).find((item) => item.id === repositoryId);
    if (repository === undefined || !repository.active) {
      return c.json({ error: "Pick an active repository." }, 400);
    }

    poller.setFocus(repository.id);
    if (poller.isStale(repository.id)) void poller.refreshNow();
    return c.json({ status: poller.status });
  });

  api.post("/refresh", async (c) => {
    if (poller.focus === null) return c.json({ error: "Pick a repository first." }, 400);

    const outcomes = await poller.refreshNow();
    return c.json({ outcomes, status: poller.status });
  });

  let openStreams = 0;

  api.get("/stream", (c) =>
    streamSSE(c, async (stream) => {
      let open = true;
      openStreams++;
      const send = async (): Promise<void> => {
        if (!open) return;
        await stream.writeSSE({ event: "queue", data: JSON.stringify({ status: poller.status }) });
      };

      const unsubscribe = poller.onChange(() => void send());
      const unsubscribeAgent =
        agentQueue?.onChange((snapshot) => {
          if (open) void stream.writeSSE({ event: "agent", data: JSON.stringify(snapshot) });
        }) ?? (() => undefined);
      const unsubscribeAuthor =
        authorQueue?.onChange((snapshot) => {
          if (open) void stream.writeSSE({ event: "author", data: JSON.stringify(snapshot) });
        }) ?? (() => undefined);
      const unsubscribeNotifications =
        notifications?.onChange((unread) => {
          if (open) void stream.writeSSE({ event: "notifications", data: JSON.stringify({ unread }) });
        }) ?? (() => undefined);
      stream.onAbort(() => {
        open = false;
        unsubscribe();
        unsubscribeAgent();
        unsubscribeAuthor();
        unsubscribeNotifications();
        openStreams--;
        if (openStreams === 0) poller.setFocus(null);
      });

      await send();
      while (open) {
        await stream.sleep(25_000);
        if (open) await stream.writeSSE({ event: "ping", data: "" });
      }
    }),
  );

  api.get("/pull-requests/:repositoryId/:number/state", (c) => {
    const row = db
      .prepare("SELECT state FROM pull_request WHERE repository_id = ? AND number = ?")
      .get(Number(c.req.param("repositoryId")), Number(c.req.param("number"))) as { state: PullRequestState } | undefined;
    return c.json({ state: row?.state ?? null });
  });

  api.get("/pull-requests/:repositoryId/:number", async (c) => {
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const item = listQueue(db).find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
    if (item === undefined) return c.json({ error: "Unknown pull request.", gone: closedState(db, repositoryId, number) }, 404);

    const found = connectionWithToken(db, item.connectionId);
    if (found === null) return c.json({ error: "Unknown connection." }, 404);

    let detail;
    try {
      detail = await makeProvider(found.connection, found.token).pullRequestDetail(item.repository, number);
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }
    if (detail === null) return c.json({ error: "The provider no longer has this pull request.", gone: null }, 404);

    const anchors = new Map<string, Anchor>();
    for (const comment of detail.comments) {
      const anchor = commentAnchor(comment.inline);
      if (anchor !== null) anchors.set(comment.id, anchor);
    }

    const mirror = mirrorPath(config.dataDir, { connectionId: item.connectionId, repository: item.repository });
    let snippets = new Map<string, SnippetLine[] | null>();
    if (mirrorExists(mirror)) {
      snippets = await loadSnippets(mirror, item.targetBranch, item.head, [...anchors.values()]).catch(() => snippets);
    }

    return c.json({
      item,
      features: PROVIDER_FEATURES[found.connection.provider],
      detail: {
        ...detail,
        comments: detail.comments.map((comment) => {
          const anchor = anchors.get(comment.id);
          return { ...comment, snippet: anchor === undefined ? null : (snippets.get(anchorKey(anchor)) ?? null) };
        }),
      },
      events: listPullRequestEvents(db, repositoryId, number),
    });
  });

  api.post("/pull-requests/:repositoryId/:number/:action", async (c) => {
    const repositoryId = Number(c.req.param("repositoryId"));
    const number = Number(c.req.param("number"));
    const action = c.req.param("action") as ActionName;

    if (!ACTIONS.has(action)) return c.json({ error: "Unknown action." }, 400);

    const result = await runAction(db, action, repositoryId, number, {
      dataDir: config.dataDir,
      ...(providerFactory === undefined ? {} : { providerFactory }),
    });

    if (!result.ok) return c.json({ error: result.error }, result.status as 400);

    poller.setFocus(repositoryId);
    await poller.refreshNow();
    return c.json({ ok: true, detail: result.detail });
  });

  const environmentFor = (repositoryId: number) => {
    const repository = listRepositories(db).find((candidate) => candidate.id === repositoryId);
    if (repository === undefined) return null;
    const directory = environmentDirectory(config.dataDir, repository.connectionId, repository.name);
    return {
      repository,
      directory,
      compose: (file: string) => ({
        project: projectName(repository.connectionId, repository.id),
        file,
        checkout: checkoutDirectory(config.dataDir, repository.connectionId, repository.name),
      }),
    };
  };

  api.get("/repositories/:id/environment", (c) => {
    const id = Number(c.req.param("id"));
    if (environmentFor(id) === null) return c.json({ error: "Unknown repository." }, 404);
    return c.json({ environment: getEnvironment(db, id) });
  });

  api.put("/repositories/:id/environment", async (c) => {
    const id = Number(c.req.param("id"));
    const target = environmentFor(id);
    if (target === null) return c.json({ error: "Unknown repository." }, 404);
    const input = readEnvironmentInput((await c.req.json()) as Record<string, unknown>);
    if (typeof input === "string") return c.json({ error: input }, 400);

    const compose = target.compose(writeComposeFile(target.directory, "compose.check.yml", input.compose));
    const resolved = await (composeResolver ?? resolveCompose)(compose);
    if (resolved.error !== null) return c.json({ error: resolved.error, problems: [] }, 422);
    const problems = composeProblems(input.compose, resolved.config, compose, input.service);
    if (problems.length > 0) return c.json({ error: "The environment was not saved.", problems }, 422);

    return c.json({ environment: saveEnvironment(db, id, input, new Date().toISOString()) });
  });

  api.delete("/repositories/:id/environment", (c) => {
    const id = Number(c.req.param("id"));
    if (environmentFor(id) === null) return c.json({ error: "Unknown repository." }, 404);
    deleteEnvironment(db, id);
    return c.json({ ok: true });
  });

  api.get("/rules", (c) =>
    c.json({
      catalog: POLICY_CATALOG,
      policies: listPolicySettings(db),
      instructions: listInstructions(db),
    }),
  );

  api.put("/rules/policies", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const spec = policySpec(body["key"]);
    const repository = repositoryById(db, body["repositoryId"]);
    const value = body["value"];

    if (spec === null) return c.json({ error: "Unknown policy." }, 400);
    if (repository === null) return c.json({ error: "Unknown repository." }, 404);
    if (!acceptsValue(spec, value)) return c.json({ error: `That value is not valid for ${spec.key}.` }, 400);

    if (spec.kind === "branch" && value !== ANY_BRANCH) {
      const found = connectionWithToken(db, repository.connectionId);
      if (found === null) return c.json({ error: "Unknown connection." }, 404);
      try {
        if (!(await makeProvider(found.connection, found.token).branchExists(repository.name, String(value)))) {
          return c.json({ error: `The repository has no branch named ${String(value)}.` }, 400);
        }
      } catch (error) {
        return c.json({ error: describe(error) }, 502);
      }
    }

    if (spec.key === "merge_strategy") {
      const found = connectionWithToken(db, repository.connectionId);
      if (found === null) return c.json({ error: "Unknown connection." }, 404);
      const strategies = await mergeStrategiesFor(makeProvider(found.connection, found.token), found.connection.provider, repository.name);
      if (!strategies.includes(value as MergeStrategy)) {
        return c.json({ error: `This repository does not accept the ${String(value)} merge method.` }, 400);
      }
    }

    setPolicy(db, spec.key, repository.id, value, new Date().toISOString());
    return c.json({ policies: listPolicySettings(db) });
  });

  api.post("/rules/instructions", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const repository = repositoryById(db, body["repositoryId"]);
    const text = body["body"];

    if (repository === null) return c.json({ error: "Unknown repository." }, 404);
    if (!isText(text)) return c.json({ error: "body is required." }, 400);

    const id = createInstruction(db, repository.id, text.trim(), new Date().toISOString());
    return c.json({ id }, 201);
  });

  api.post("/rules/instructions/copy", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const from = repositoryById(db, body["from"]);
    const to = repositoryById(db, body["to"]);

    if (from === null || to === null) return c.json({ error: "Unknown repository." }, 404);
    if (from.id === to.id) return c.json({ error: "Pick a different repository to copy from." }, 400);

    return c.json(copyInstructions(db, from.id, to.id, new Date().toISOString()));
  });

  api.patch("/rules/instructions/:id", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const changes: { body?: string; enabled?: boolean } = {};

    if (body["body"] !== undefined) {
      if (!isText(body["body"])) return c.json({ error: "body cannot be empty." }, 400);
      changes.body = body["body"].trim();
    }
    if (body["enabled"] !== undefined) {
      if (typeof body["enabled"] !== "boolean") return c.json({ error: "enabled must be true or false." }, 400);
      changes.enabled = body["enabled"];
    }

    const found = updateInstruction(db, Number(c.req.param("id")), changes, new Date().toISOString());
    return found ? c.json({ ok: true }) : c.json({ error: "Unknown instruction." }, 404);
  });

  api.delete("/rules/instructions/:id", (c) =>
    deleteInstruction(db, Number(c.req.param("id")))
      ? c.json({ ok: true })
      : c.json({ error: "Unknown instruction." }, 404),
  );

  api.get("/connections", (c) => c.json({ connections: listConnections(db) }));

  api.post("/connections", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const provider = body["provider"];
    const host = body["host"];
    const workspace = body["workspace"];
    const token = body["token"];

    if (!isProviderKind(provider) || !isText(host) || !isText(workspace) || !isText(token)) {
      return c.json({ error: "provider, host, workspace and token are required." }, 400);
    }

    const probe = await identify(makeProvider, { provider, host, workspace, token });
    if (probe.error !== null) return c.json({ error: probe.error }, probe.status);

    const id = createConnection(
      db,
      {
        provider,
        host,
        workspace,
        label: isText(body["label"]) ? body["label"] : `${provider}/${workspace}`,
        identityRef: probe.identityRef ?? (isText(body["identityRef"]) ? body["identityRef"] : ""),
        identityName: probe.identityName,
        token,
      },
      new Date().toISOString(),
    );

    return c.json({ id, identityDiscovered: probe.identityRef !== null }, 201);
  });

  api.put("/connections/:id/token", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json()) as Record<string, unknown>;
    if (!isText(body["token"])) return c.json({ error: "token is required." }, 400);

    setConnectionToken(db, id, body["token"], new Date().toISOString());
    return c.json({ ok: true });
  });

  api.put("/connections/:id/identity", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json()) as Record<string, unknown>;
    if (!isText(body["identityRef"])) return c.json({ error: "identityRef is required." }, 400);

    setConnectionIdentity(db, id, body["identityRef"], isText(body["identityName"]) ? body["identityName"] : null);
    return c.json({ ok: true });
  });

  api.get("/connections/:id/participants", async (c) => {
    const id = Number(c.req.param("id"));
    const connection = listConnections(db).find((item) => item.id === id);
    const token = getConnectionToken(db, id);
    if (connection === undefined || token === null) return c.json({ error: "Unknown connection." }, 404);

    const provider = makeProvider(connection, token);
    const people = new Map<string, string | null>();

    const registered = listRepositories(db)
      .filter((item) => item.connectionId === id)
      .map((item) => item.name);

    let names = registered;
    if (names.length === 0) {
      try {
        names = (await provider.listRepositories()).map((item) => item.name).slice(0, 12);
      } catch (error) {
        return c.json({ error: describe(error) }, 502);
      }
    }

    for (const name of names) {
      try {
        for (const pullRequest of await provider.listOpenPullRequests(name)) {
          people.set(pullRequest.author.ref, pullRequest.author.name);
          for (const reviewer of pullRequest.reviewers) {
            people.set(reviewer.user.ref, reviewer.user.name);
          }
        }
      } catch {
        continue;
      }
      if (registered.length === 0 && people.size >= 25) break;
    }

    return c.json({
      participants: [...people].map(([ref, name]) => ({ ref, name })).filter((item) => item.ref !== ""),
    });
  });

  api.get("/connections/:id/capabilities", async (c) => {
    const found = connectionWithToken(db, Number(c.req.param("id")));
    if (found === null) return c.json({ error: "Unknown connection." }, 404);

    try {
      return c.json(await makeProvider(found.connection, found.token).capabilities());
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }
  });

  api.get("/connections/:id/repositories", async (c) => {
    const found = connectionWithToken(db, Number(c.req.param("id")));
    if (found === null) return c.json({ error: "Unknown connection." }, 404);

    try {
      const remote = await makeProvider(found.connection, found.token).listRepositories();
      const known = new Set(listRepositories(db).map((item) => item.name));
      return c.json({ repositories: remote.map((item) => ({ ...item, added: known.has(item.name) })) });
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }
  });

  api.get("/connections/:id/repositories/:name/branches", async (c) => {
    const found = connectionWithToken(db, Number(c.req.param("id")));
    if (found === null) return c.json({ error: "Unknown connection." }, 404);

    try {
      const branches = await makeProvider(found.connection, found.token).searchBranches(
        c.req.param("name"),
        c.req.query("q") ?? "",
      );
      return c.json({ branches });
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }
  });

  api.delete("/connections/:id", async (c) => {
    await poller.whenIdle();
    const removing = listRepositories(db).filter((item) => item.connectionId === Number(c.req.param("id")));
    deleteConnection(db, Number(c.req.param("id")));
    for (const item of removing) poller.forget(item.id);
    await pruneMirrors(config.dataDir, mirrorsInUse(db));
    return c.json({ ok: true });
  });

  api.get("/repositories", (c) => c.json({ repositories: listRepositories(db) }));

  api.get("/repositories/:id/merge-strategies", async (c) => {
    const repository = repositoryById(db, Number(c.req.param("id")));
    if (repository === null) return c.json({ error: "Unknown repository." }, 404);
    const found = connectionWithToken(db, repository.connectionId);
    if (found === null) return c.json({ error: "Unknown connection." }, 404);
    return c.json({
      strategies: await mergeStrategiesFor(makeProvider(found.connection, found.token), found.connection.provider, repository.name),
    });
  });

  api.post("/repositories", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const connectionId = Number(body["connectionId"]);
    const name = body["name"];

    if (!Number.isInteger(connectionId) || !isText(name)) {
      return c.json({ error: "connectionId and name are required." }, 400);
    }

    const connection = listConnections(db).find((item) => item.id === connectionId);
    const token = getConnectionToken(db, connectionId);
    if (connection === undefined || token === null) return c.json({ error: "Unknown connection." }, 404);

    const provider = makeProvider(connection, token);
    try {
      if (!(await provider.repositoryExists(name))) {
        return c.json({ error: `No repository named ${name} in ${connection.workspace}.` }, 400);
      }
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }

    if (findRepository(db, connectionId, name) !== null) {
      return c.json({ error: `${name} is already being followed.` }, 409);
    }

    const now = new Date().toISOString();
    const id = createRepository(db, { connectionId, name }, now);
    const strategies = await mergeStrategiesFor(provider, connection.provider, name);
    const seeded = listRepositories(db).find((item) => item.id === id)?.policies.mergeStrategy;
    if (seeded !== undefined && !strategies.includes(seeded)) setPolicy(db, "merge_strategy", id, strategies[0]!, now);
    return c.json({ id }, 201);
  });

  api.patch("/repositories/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json()) as Record<string, unknown>;

    if (typeof body["active"] === "boolean") {
      setRepositoryActive(db, id, body["active"]);
      if (!body["active"]) poller.forget(id);
    }
    if (typeof body["autonomous"] === "boolean") {
      setRepositoryAutonomous(db, id, body["autonomous"]);
      if (body["autonomous"]) startAutonomous();
    }
    return c.json({ ok: true });
  });

  api.post("/repositories/:id/sync-all", async (c) => {
    const repository = repositoryById(db, Number(c.req.param("id")));
    if (repository === null) return c.json({ error: "Unknown repository." }, 404);
    if (repository.policies.baseSync !== "batch") {
      return c.json({ error: "Syncing every pull request at once is switched off for this repository." }, 409);
    }

    const scope = c.req.query("scope") ?? "others";
    if (scope !== "mine" && scope !== "others") return c.json({ error: "Unknown scope." }, 400);

    const candidates = syncAllCandidates(listQueue(db), repository.id, scope);
    const results: { number: number; ok: boolean; detail: string }[] = [];
    for (const item of candidates) {
      const result = await runAction(db, "sync_with_base", repository.id, item.number, {
        dataDir: config.dataDir,
        ...(providerFactory === undefined ? {} : { providerFactory }),
      });
      results.push({ number: item.number, ok: result.ok, detail: result.ok ? result.detail : result.error });
    }

    poller.setFocus(repository.id);
    await poller.refreshNow();
    return c.json({ results });
  });

  api.delete("/repositories/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const repository = listRepositories(db).find((item) => item.id === id);
    if (repository === undefined) return c.json({ error: "Unknown repository." }, 404);

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body["confirm"] !== repository.name) {
      return c.json({ error: "Type the repository name exactly to delete it." }, 400);
    }

    await poller.whenIdle();
    deleteRepository(db, id);
    poller.forget(id);
    await removeMirror(config.dataDir, { connectionId: repository.connectionId, repository: repository.name });
    return c.json({ ok: true });
  });

  return api;
}

type Probe = {
  identityRef: string | null;
  identityName: string | null;
  error: string | null;
  status: 400 | 401 | 502;
};

async function identify(
  makeProvider: typeof createProvider,
  input: {
  provider: ProviderKind;
  host: string;
  workspace: string;
    token: string;
  },
): Promise<Probe> {
  const provider = makeProvider(
    { provider: input.provider, host: input.host, workspace: input.workspace, identityRef: "" },
    input.token,
  );

  try {
    const identity = await provider.currentIdentity();
    return { identityRef: identity.ref, identityName: identity.name, error: null, status: 400 };
  } catch (error) {
    if (error instanceof ProviderError && error.isForbidden) {
      return { identityRef: null, identityName: null, error: null, status: 400 };
    }
    if (error instanceof ProviderError && error.isUnauthorized) {
      return {
        identityRef: null,
        identityName: null,
        error: "The provider rejected this credential.",
        status: 401,
      };
    }
    return { identityRef: null, identityName: null, error: describe(error), status: 502 };
  }
}

export function mirrorsInUse(db: Database): MirrorRef[] {
  return listRepositories(db).map((item) => ({ connectionId: item.connectionId, repository: item.name }));
}

function connectionWithToken(
  db: Database,
  id: number,
): { connection: ReturnType<typeof listConnections>[number]; token: string } | null {
  const connection = listConnections(db).find((item) => item.id === id);
  const token = connection === undefined ? null : getConnectionToken(db, id);
  if (connection === undefined || token === null) return null;
  return { connection, token };
}

function commentAnchor(inline: { path: string; from: number | null; to: number | null } | null): Anchor | null {
  if (inline === null) return null;
  if (inline.to !== null) return { path: inline.path, line: inline.to, side: "new" };
  if (inline.from !== null) return { path: inline.path, line: inline.from, side: "old" };
  return null;
}

function closedState(db: Database, repositoryId: number, number: number): Exclude<PullRequestState, "open"> | null {
  const row = db.prepare("SELECT state FROM pull_request WHERE repository_id = ? AND number = ?").get(repositoryId, number) as
    | { state: PullRequestState }
    | undefined;
  return row === undefined || row.state === "open" ? null : row.state;
}

async function mergeStrategiesFor(provider: Provider, kind: ProviderKind, repository: string): Promise<MergeStrategy[]> {
  const known = PROVIDER_FEATURES[kind].mergeStrategies;
  const allowed = provider.allowedMergeStrategies === undefined
    ? null
    : await provider.allowedMergeStrategies(repository).catch(() => null);
  const accepted = allowed === null ? known : known.filter((strategy) => allowed.includes(strategy));
  return [...(accepted.length === 0 ? known : accepted)];
}

function repositoryById(db: Database, id: unknown): ReturnType<typeof listRepositories>[number] | null {
  return listRepositories(db).find((item) => item.id === id) ?? null;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isProviderKind(value: unknown): value is ProviderKind {
  return value === "bitbucket" || value === "github";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
