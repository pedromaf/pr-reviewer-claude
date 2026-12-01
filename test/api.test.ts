import type { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Config } from "../src/config.ts";
import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository } from "../src/db/store.ts";
import type { createProvider } from "../src/providers/factory.ts";
import { ProviderError, type Provider, type PullRequest } from "../src/providers/types.ts";
import { Poller } from "../src/service/poller.ts";
import { createApi } from "../src/server/api.ts";

const CONFIG: Config = { dataDir: "C:/tmp/data", port: 4319 };
const TOKEN = "super-secret-token-9876";

function fakeProvider(overrides: Partial<Provider> = {}): Provider {
  return {
    kind: "bitbucket",
    cloneUrl: (repository: string) => `https://example.test/acme/${repository}.git`,
    gitCredentials: () => ({ username: "x-token-auth", token: "t" }),
    currentIdentity: async () => ({ ref: "me", name: "Me" }),
    capabilities: async () => ({ scopes: [], credentialType: null, identity: null, identityReason: null }),
    repositoryExists: async () => true,
    listRepositories: async () => [],
    searchBranches: async () => [],
    branchExists: async () => true,
    listOpenPullRequests: async () => [],
    getPullRequest: async () => null,
    listComments: async () => [],
    setVerdict: async () => {},
    merge: async () => {},
    ...overrides,
  };
}

function build(provider: Provider = fakeProvider()): { app: Hono; db: Database; poller: Poller } {
  const db = openDatabase(":memory:");
  const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh: async () => [] });
  const factory = (() => provider) as unknown as typeof createProvider;
  const app = createApi({ db, config: CONFIG, poller, providerFactory: factory });
  return { app, db, poller };
}

function seedConnection(db: Database): number {
  return createConnection(
    db,
    {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      label: "Acme",
      identityRef: "me",
      identityName: "Me",
      token: TOKEN,
    },
    "2026-11-26T12:00:00.000Z",
  );
}

describe("GET /health", () => {
  it("reports the schema version it is running", async () => {
    const { app } = build();

    const body = (await (await app.request("/health")).json()) as { schemaVersion: number };

    expect(body.schemaVersion).toBeGreaterThan(0);
  });
});

describe("GET /queue", () => {
  it("returns classified items alongside the poller status", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app", baseBranch: "main" }, "now");
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch,
                                 head, url, draft, state, created_at, seen_at)
       VALUES (?, 1, 'Title', 'someone', 'feature', 'qa', 'aaaa', 'http://x', 0, 'open', 'now', 'now')`,
    ).run(repositoryId);

    const body = (await (await app.request("/queue")).json()) as {
      items: { classification: { state: string } }[];
      status: { running: boolean };
    };

    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.classification.state).toBe("stacked");
    expect(body.status.running).toBe(false);
  });
});

describe("connections", () => {
  it("never puts a token in the response", async () => {
    const { app, db } = build();
    seedConnection(db);

    const text = await (await app.request("/connections")).text();

    expect(text).not.toContain(TOKEN);
    expect(text).toContain("****9876");
  });

  it("refuses an incomplete body", async () => {
    const { app } = build();

    const response = await post(app, "/connections", { provider: "bitbucket", host: "h" });

    expect(response.status).toBe(400);
  });

  it("refuses an unknown provider", async () => {
    const { app } = build();

    const response = await post(app, "/connections", {
      provider: "gitlab",
      host: "h",
      workspace: "w",
      token: "t",
    });

    expect(response.status).toBe(400);
  });

  it("stores the identity when the provider will say who the token belongs to", async () => {
    const { app } = build();

    const response = await post(app, "/connections", {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "t",
    });
    const body = (await response.json()) as { identityDiscovered: boolean };

    expect(response.status).toBe(201);
    expect(body.identityDiscovered).toBe(true);
  });

  it("still accepts a token that is not allowed to say who it belongs to", async () => {
    const provider = fakeProvider({
      currentIdentity: async () => {
        throw new ProviderError("forbidden", 403, "/user");
      },
    });
    const { app } = build(provider);

    const response = await post(app, "/connections", {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "t",
      identityRef: "chosen-by-hand",
    });
    const body = (await response.json()) as { identityDiscovered: boolean };

    expect(response.status).toBe(201);
    expect(body.identityDiscovered).toBe(false);
  });

  it("rejects a credential the provider refuses", async () => {
    const provider = fakeProvider({
      currentIdentity: async () => {
        throw new ProviderError("unauthorized", 401, "/user");
      },
    });
    const { app } = build(provider);

    const response = await post(app, "/connections", {
      provider: "bitbucket",
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "t",
    });

    expect(response.status).toBe(401);
  });

  it("offers the people on open pull requests, so an identity can be picked", async () => {
    const pullRequest = {
      number: 1,
      title: "t",
      author: { ref: "u:1", name: "Author" },
      sourceBranch: "f",
      targetBranch: "main",
      head: "a",
      url: "u",
      draft: false,
      state: "open",
      createdAt: "now",
      updatedAt: null,
      reviewers: [{ user: { ref: "u:2", name: "Reviewer" }, verdict: null, updatedAt: null }],
    } as PullRequest;

    const { app, db } = build(fakeProvider({ listOpenPullRequests: async () => [pullRequest] }));
    const connectionId = seedConnection(db);
    createRepository(db, { connectionId, name: "app", baseBranch: "main" }, "now");

    const body = (await (await app.request(`/connections/${connectionId}/participants`)).json()) as {
      participants: { ref: string }[];
    };

    expect(body.participants.map((p) => p.ref).sort()).toEqual(["u:1", "u:2"]);
  });
});

describe("repositories", () => {
  it("refuses a repository the provider does not have", async () => {
    const { app, db } = build(fakeProvider({ repositoryExists: async () => false }));
    const connectionId = seedConnection(db);

    const response = await post(app, "/repositories", {
      connectionId,
      name: "ghost",
      baseBranch: "main",
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("No repository named ghost");
  });

  it("refuses a base branch that is not there", async () => {
    const { app, db } = build(fakeProvider({ branchExists: async () => false }));
    const connectionId = seedConnection(db);

    const response = await post(app, "/repositories", {
      connectionId,
      name: "app",
      baseBranch: "nope",
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("no branch named nope");
  });

  it("accepts one that checks out", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);

    const response = await post(app, "/repositories", {
      connectionId,
      name: "app",
      baseBranch: "main",
    });

    expect(response.status).toBe(201);
    expect((await (await app.request("/repositories")).json()) as unknown).toMatchObject({
      repositories: [{ name: "app", baseBranch: "main", active: true }],
    });
  });

  it("refuses to add a repository that is already followed", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    createRepository(db, { connectionId, name: "app", baseBranch: "main" }, "now");

    const response = await post(app, "/repositories", { connectionId, name: "app", baseBranch: "main" });

    expect(response.status).toBe(409);
  });

  it("deletes only when the name is typed exactly, case included", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const id = createRepository(db, { connectionId, name: "App", baseBranch: "main" }, "now");
    const remove = (confirm?: string) =>
      app.request(`/repositories/${id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(confirm === undefined ? {} : { confirm }),
      });
    const count = async () =>
      ((await (await app.request("/repositories")).json()) as { repositories: unknown[] }).repositories.length;

    expect((await remove()).status).toBe(400);
    expect((await remove("app")).status).toBe(400);
    expect((await remove(" App")).status).toBe(400);
    expect(await count()).toBe(1);

    expect((await remove("App")).status).toBe(200);
    expect(await count()).toBe(0);
  });

  it("answers 404 for a repository that is not there", async () => {
    const { app } = build();

    const response = await app.request("/repositories/999", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "x" }),
    });

    expect(response.status).toBe(404);
  });
});

describe("POST /refresh", () => {
  it("runs the poller on demand", async () => {
    const db = openDatabase(":memory:");
    const refresh = vi.fn(async () => []);
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh });
    const app = createApi({ db, config: CONFIG, poller });

    poller.setFocus(1);
    const response = await app.request("/refresh", { method: "POST" });

    expect(response.status).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("refuses without a repository in focus", async () => {
    const db = openDatabase(":memory:");
    const refresh = vi.fn(async () => []);
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh });
    const app = createApi({ db, config: CONFIG, poller });

    const response = await app.request("/refresh", { method: "POST" });

    expect(response.status).toBe(400);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("PUT /focus", () => {
  async function focus(app: Hono, repositoryId: number | null): Promise<Response> {
    return app.request("/focus", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repositoryId }),
    });
  }

  it("focuses an active repository and refreshes it when it is stale", async () => {
    const db = openDatabase(":memory:");
    const refresh = vi.fn(async () => []);
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh });
    const app = createApi({ db, config: CONFIG, poller });
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app", baseBranch: "main" }, "now");

    expect((await focus(app, id)).status).toBe(200);
    await poller.whenIdle();

    expect(poller.focus).toBe(id);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("does not refresh again when the repository was refreshed recently", async () => {
    const db = openDatabase(":memory:");
    const refresh = vi.fn(async () => []);
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh });
    const app = createApi({ db, config: CONFIG, poller });
    const connectionId = seedConnection(db);
    const first = createRepository(db, { connectionId, name: "app", baseBranch: "main" }, "now");
    const second = createRepository(db, { connectionId, name: "other", baseBranch: "main" }, "now");

    await focus(app, first);
    await poller.whenIdle();
    await focus(app, second);
    await poller.whenIdle();
    await focus(app, first);
    await poller.whenIdle();

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("refuses a repository that is switched off", async () => {
    const { app, db } = build();
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app", baseBranch: "main" }, "now");
    await app.request(`/repositories/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ active: false }),
    });

    expect((await focus(app, id)).status).toBe(400);
  });

  it("clears the focus", async () => {
    const { app, poller } = build();
    poller.setFocus(9);

    await focus(app, null);

    expect(poller.focus).toBeNull();
  });
});

async function post(app: Hono, path: string, body: unknown): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("settings", () => {
  it("starts with a refresh every five minutes", async () => {
    const { app } = build();

    const body = (await (await app.request("/settings")).json()) as { pollIntervalSeconds: number };

    expect(body.pollIntervalSeconds).toBe(300);
  });

  it("stores a new interval and hands it to the poller", async () => {
    const { app, poller } = build();

    const response = await app.request("/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pollIntervalSeconds: 90 }),
    });

    expect(response.status).toBe(200);
    expect(poller.status.intervalMs).toBe(90_000);
    const body = (await (await app.request("/settings")).json()) as { pollIntervalSeconds: number };
    expect(body.pollIntervalSeconds).toBe(90);
  });

  it("refuses an interval short enough to hammer the provider", async () => {
    const { app, poller } = build();

    const response = await app.request("/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pollIntervalSeconds: 2 }),
    });

    expect(response.status).toBe(400);
    expect(poller.status.intervalMs).toBe(300_000);
  });
});

describe("rules", () => {
  function send(app: Hono, method: string, path: string, body: unknown): Promise<Response> {
    return Promise.resolve(
      app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
  }

  it("lists the catalog with today's defaults and nothing overridden", async () => {
    const { app } = build();

    const body = (await (await app.request("/rules")).json()) as {
      catalog: { key: string; default: unknown }[];
      policies: unknown[];
      instructions: unknown[];
    };

    expect(body.catalog.map((spec) => spec.key)).toEqual([
      "target_is_base",
      "one_reviewer",
      "min_approvals",
      "merge_strategy",
    ]);
    expect(body.policies).toEqual([]);
    expect(body.instructions).toEqual([]);
  });

  it("overrides a policy for one repository and clears it again", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app", baseBranch: "main" }, "now");

    const set = await send(app, "PUT", "/rules/policies", {
      key: "min_approvals",
      scope: "repository",
      scopeId: repositoryId,
      value: 2,
    });
    expect(set.status).toBe(200);
    expect(((await set.json()) as { policies: { value: unknown }[] }).policies).toMatchObject([{ value: 2 }]);

    const cleared = await send(app, "PUT", "/rules/policies", {
      key: "min_approvals",
      scope: "repository",
      scopeId: repositoryId,
      value: null,
    });
    expect(((await cleared.json()) as { policies: unknown[] }).policies).toEqual([]);
  });

  it("refuses an unknown policy, a value outside its range and a scope that does not exist", async () => {
    const { app } = build();

    const unknown = await send(app, "PUT", "/rules/policies", { key: "auto_merge", scope: "global", value: true });
    const outside = await send(app, "PUT", "/rules/policies", { key: "min_approvals", scope: "global", value: 0 });
    const wrongType = await send(app, "PUT", "/rules/policies", { key: "one_reviewer", scope: "global", value: 1 });
    const missing = await send(app, "PUT", "/rules/policies", {
      key: "one_reviewer",
      scope: "repository",
      scopeId: 42,
      value: false,
    });

    expect([unknown.status, outside.status, wrongType.status, missing.status]).toEqual([400, 400, 400, 400]);
  });

  it("creates, switches off, edits and deletes an instruction", async () => {
    const { app } = build();

    const created = await send(app, "POST", "/rules/instructions", { scope: "global", body: "  Be brief.  " });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    expect((await send(app, "PATCH", `/rules/instructions/${id}`, { enabled: false })).status).toBe(200);
    expect((await send(app, "PATCH", `/rules/instructions/${id}`, { body: "Be clear." })).status).toBe(200);

    const listed = (await (await app.request("/rules")).json()) as {
      instructions: { body: string; enabled: boolean }[];
    };
    expect(listed.instructions).toMatchObject([{ body: "Be clear.", enabled: false }]);

    expect((await app.request(`/rules/instructions/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/rules/instructions/${id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("refuses an empty instruction", async () => {
    const { app } = build();

    expect((await send(app, "POST", "/rules/instructions", { scope: "global", body: "   " })).status).toBe(400);
  });
});
