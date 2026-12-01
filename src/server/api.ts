import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import type { Config } from "../config.ts";
import { currentVersion, type Database } from "../db/database.ts";
import {
  createConnection,
  createRepository,
  deleteConnection,
  getConnectionToken,
  listConnections,
  listEvents,
  listQueue,
  listRepositories,
  deleteRepository,
  findRepository,
  setConnectionIdentity,
  setConnectionToken,
  setRepositoryActive,
  setRepositoryBaseBranch,
} from "../db/store.ts";
import { pruneMirrors, removeMirror, type MirrorRef } from "../git/mirror.ts";
import { createProvider } from "../providers/factory.ts";
import { ProviderError, type ProviderKind } from "../providers/types.ts";
import type { Poller } from "../service/poller.ts";
import { runAction } from "../service/actions.ts";
import {
  POLL_INTERVAL_MAX_SECONDS,
  POLL_INTERVAL_MIN_SECONDS,
  isPollInterval,
  readSettings,
  writePollInterval,
} from "../service/settings.ts";
import { ACTION_NAMES, type ActionName } from "../queue/gates.ts";
import { POLICY_CATALOG, acceptsValue, isRuleScope, policySpec, type RuleScope } from "../rules/catalog.ts";
import {
  createInstruction,
  deleteInstruction,
  listInstructions,
  listPolicyOverrides,
  scopeExists,
  setPolicy,
  updateInstruction,
} from "../rules/store.ts";

const ACTIONS = new Set<ActionName>(ACTION_NAMES);

export type ApiDependencies = {
  db: Database;
  config: Config;
  poller: Poller;
  providerFactory?: typeof createProvider;
  onQuit?: () => void;
};

export function createApi({ db, config, poller, providerFactory, onQuit }: ApiDependencies): Hono {
  const api = new Hono();
  const makeProvider = providerFactory ?? createProvider;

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

  api.get("/queue", (c) => c.json({ items: listQueue(db), status: poller.status }));

  api.get("/events", (c) => {
    const limit = Number.parseInt(c.req.query("limit") ?? "100", 10);
    return c.json({ events: listEvents(db, Number.isNaN(limit) ? 100 : limit) });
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
      stream.onAbort(() => {
        open = false;
        unsubscribe();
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

  api.get("/rules", (c) =>
    c.json({
      catalog: POLICY_CATALOG,
      policies: listPolicyOverrides(db),
      instructions: listInstructions(db),
    }),
  );

  api.put("/rules/policies", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const spec = policySpec(body["key"]);
    const target = readScope(db, body);
    const value = body["value"] ?? null;

    if (spec === null) return c.json({ error: "Unknown policy." }, 400);
    if (target === null) return c.json({ error: UNKNOWN_SCOPE }, 400);
    if (value !== null && !acceptsValue(spec, value)) {
      return c.json({ error: `That value is not valid for ${spec.key}.` }, 400);
    }

    setPolicy(db, spec.key, target.scope, target.scopeId, value, new Date().toISOString());
    return c.json({ policies: listPolicyOverrides(db) });
  });

  api.post("/rules/instructions", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const target = readScope(db, body);
    const text = body["body"];

    if (target === null) return c.json({ error: UNKNOWN_SCOPE }, 400);
    if (!isText(text)) return c.json({ error: "body is required." }, 400);

    const id = createInstruction(db, target.scope, target.scopeId, text.trim(), new Date().toISOString());
    return c.json({ id }, 201);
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

  api.post("/repositories", async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const connectionId = Number(body["connectionId"]);
    const name = body["name"];
    const baseBranch = body["baseBranch"];

    if (!Number.isInteger(connectionId) || !isText(name) || !isText(baseBranch)) {
      return c.json({ error: "connectionId, name and baseBranch are required." }, 400);
    }

    const connection = listConnections(db).find((item) => item.id === connectionId);
    const token = getConnectionToken(db, connectionId);
    if (connection === undefined || token === null) return c.json({ error: "Unknown connection." }, 404);

    const provider = makeProvider(connection, token);
    try {
      if (!(await provider.repositoryExists(name))) {
        return c.json({ error: `No repository named ${name} in ${connection.workspace}.` }, 400);
      }
      if (!(await provider.branchExists(name, baseBranch))) {
        return c.json({ error: `The repository has no branch named ${baseBranch}.` }, 400);
      }
    } catch (error) {
      return c.json({ error: describe(error) }, 502);
    }

    if (findRepository(db, connectionId, name) !== null) {
      return c.json({ error: `${name} is already being followed.` }, 409);
    }

    const id = createRepository(db, { connectionId, name, baseBranch }, new Date().toISOString());
    return c.json({ id }, 201);
  });

  api.patch("/repositories/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json()) as Record<string, unknown>;

    if (typeof body["active"] === "boolean") {
      setRepositoryActive(db, id, body["active"]);
      if (!body["active"]) poller.forget(id);
    }
    if (isText(body["baseBranch"])) setRepositoryBaseBranch(db, id, body["baseBranch"]);

    return c.json({ ok: true });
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

const UNKNOWN_SCOPE = "scope and scopeId do not name a known scope.";

function readScope(db: Database, body: Record<string, unknown>): { scope: RuleScope; scopeId: number | null } | null {
  const scope = body["scope"];
  const scopeId = body["scopeId"] ?? null;
  if (!isRuleScope(scope)) return null;
  if (scopeId !== null && typeof scopeId !== "number") return null;
  return scopeExists(db, scope, scopeId) ? { scope, scopeId } : null;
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
