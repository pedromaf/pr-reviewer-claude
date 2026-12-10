import type { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Config } from "../src/config.ts";
import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository } from "../src/db/store.ts";
import { setPolicy } from "../src/rules/store.ts";
import type { createProvider } from "../src/providers/factory.ts";
import { ProviderError, type Provider, type PullRequest } from "../src/providers/types.ts";
import { Poller } from "../src/service/poller.ts";
import { syncAllCandidates } from "../src/service/actions.ts";
import type { QueueItem } from "../src/db/store.ts";
import { createApi } from "../src/server/api.ts";
import { Autonomous } from "../src/service/autonomous.ts";
import { AgentQueue } from "../src/agent/queue.ts";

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
    pullRequestDetail: async () => null,
    features: { inlineOutsideDiff: true, requestChangesBody: false, tasks: true, mergeStrategies: ["merge_commit"] },
    submitReview: async () => ({ comments: [], verdictError: null }),
    setVerdict: async () => {},
    merge: async () => {},
    ...overrides,
  };
}

function build(provider: Provider = fakeProvider()): { app: Hono; db: Database; poller: Poller } {
  const db = openDatabase(":memory:");
  const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh: async () => [] });
  const factory = (() => provider) as unknown as typeof createProvider;
  const app = createApi({
    db,
    config: CONFIG,
    poller,
    providerFactory: factory,
    agentModels: async () => {
      throw new Error("no claude in tests");
    },
  });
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

  it("reports the executable running the server, so a launcher can tell its own server apart", async () => {
    const { app } = build();

    const body = (await (await app.request("/health")).json()) as { runtime: string };

    expect(body.runtime).toBe(process.execPath);
  });
});

describe("GET /queue", () => {
  it("returns classified items alongside the poller status", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");
    setPolicy(db, "target_branch", repositoryId, "main", "now");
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

  it("leaves draft pull requests out of the list", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");
    const insert = db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch,
                                 head, url, draft, state, created_at, seen_at)
       VALUES (?, ?, 'Title', 'someone', 'feature', 'main', 'aaaa', 'http://x', ?, 'open', 'now', 'now')`,
    );
    insert.run(repositoryId, 1, 1);
    insert.run(repositoryId, 2, 0);

    const body = (await (await app.request("/queue")).json()) as { items: { number: number }[] };

    expect(body.items.map((item) => item.number)).toEqual([2]);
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
      fork: false,
      state: "open",
      createdAt: "now",
      updatedAt: null,
      reviewers: [{ user: { ref: "u:2", name: "Reviewer" }, verdict: null, updatedAt: null }],
    } as PullRequest;

    const { app, db } = build(fakeProvider({ listOpenPullRequests: async () => [pullRequest] }));
    const connectionId = seedConnection(db);
    createRepository(db, { connectionId, name: "app" }, "now");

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

    const response = await post(app, "/repositories", { connectionId, name: "ghost" });

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("No repository named ghost");
  });

  it("accepts one that checks out", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);

    const response = await post(app, "/repositories", { connectionId, name: "app" });

    expect(response.status).toBe(201);
    expect((await (await app.request("/repositories")).json()) as unknown).toMatchObject({
      repositories: [{ name: "app", active: true, policies: { targetBranch: null, maxReviewers: 1 } }],
    });
  });

  it("refuses to add a repository that is already followed", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    createRepository(db, { connectionId, name: "app" }, "now");

    const response = await post(app, "/repositories", { connectionId, name: "app" });

    expect(response.status).toBe(409);
  });

  it("deletes only when the name is typed exactly, case included", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const id = createRepository(db, { connectionId, name: "App" }, "now");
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
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app" }, "now");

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
    const first = createRepository(db, { connectionId, name: "app" }, "now");
    const second = createRepository(db, { connectionId, name: "other" }, "now");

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
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app" }, "now");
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

describe("autonomous mode", () => {
  function setup(): { app: Hono; db: Database; enqueued: number[]; refreshed: number[][] } {
    const db = openDatabase(":memory:");
    const enqueued: number[] = [];
    const refreshed: number[][] = [];
    const autonomous = new Autonomous(
      db,
      {
        enqueue: (_repositoryId, number) => enqueued.push(number),
        snapshot: () => ({ running: null, queued: [], paused: [] }),
      },
      () => true,
    );
    const poller = new Poller(db, {
      dataDir: CONFIG.dataDir,
      refresh: async (_db, options) => {
        refreshed.push(options.repositoryIds ?? []);
        return [];
      },
      autonomous: () => autonomous.repositories(),
    });
    const app = createApi({ db, config: CONFIG, poller, autonomous });
    return { app, db, enqueued, refreshed };
  }

  const send = (app: Hono, method: string, path: string, body: unknown) =>
    app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("starts off and refuses anything but a yes or no", async () => {
    const { app } = setup();

    expect(await (await app.request("/autonomous")).json()).toEqual({ on: false, repositoryIds: [] });
    expect((await send(app, "PUT", "/autonomous", { on: "yes" })).status).toBe(400);
  });

  it("leaves to the ▶ of each one a pull request I was not asked to review", async () => {
    const { app, db, enqueued } = setup();
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app" }, "now");
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                                 target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, 7, 'Title', 'someone', 'Someone', 'feature', 'main', 'abc1234', 'http://x', 0, 'open', 'now', 'now')`,
    ).run(id);
    await send(app, "PATCH", `/repositories/${id}`, { autonomous: true });
    await send(app, "PUT", "/autonomous", { on: true });
    expect(enqueued).toEqual([]);

    const agentQueue = new AgentQueue(db, { dataDir: "unused" }, async () => undefined);
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh: async () => [] });
    const manual = createApi({ db, config: CONFIG, poller, agentQueue });
    const response = await manual.request(`/pull-requests/${id}/7/review`, { method: "POST" });

    expect(response.status).toBe(202);
  });

  it("marks repositories through the repository route and starts on what is waiting", async () => {
    const { app, db, enqueued, refreshed } = setup();
    const id = createRepository(db, { connectionId: seedConnection(db), name: "app" }, "now");
    setPolicy(db, "only_when_requested", id, false, "now");
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                                 target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, 7, 'Title', 'someone', 'Someone', 'feature', 'main', 'abc1234', 'http://x', 0, 'open', 'now', 'now')`,
    ).run(id);

    expect((await send(app, "PATCH", `/repositories/${id}`, { autonomous: true })).status).toBe(200);
    expect(enqueued).toEqual([]);

    const response = await send(app, "PUT", "/autonomous", { on: true });

    expect(await response.json()).toEqual({ on: true, repositoryIds: [id] });
    expect(enqueued).toEqual([7]);
    await vi.waitFor(() => expect(refreshed).toEqual([[id]]));
    expect(await (await app.request("/repositories")).json()).toMatchObject({ repositories: [{ id, autonomous: true }] });

    await send(app, "PUT", "/autonomous", { on: false });
    expect(await (await app.request("/autonomous")).json()).toEqual({ on: false, repositoryIds: [id] });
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

  function withRepository(provider?: Provider): { app: Hono; db: Database; repositoryId: number } {
    const { app, db } = build(provider);
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");
    return { app, db, repositoryId };
  }

  it("gives a new repository every rule, already set to its initial value", async () => {
    const { app, repositoryId } = withRepository();

    const body = (await (await app.request("/rules")).json()) as {
      catalog: { key: string }[];
      policies: { key: string; repositoryId: number; value: unknown }[];
    };

    expect(body.policies.map((item) => item.key).sort()).toEqual(body.catalog.map((spec) => spec.key).sort());
    expect(body.policies.every((item) => item.repositoryId === repositoryId)).toBe(true);
    expect(body.policies.find((item) => item.key === "target_branch")!.value).toBe("");
  });

  it("changes a rule of one repository", async () => {
    const { app, repositoryId } = withRepository();

    const response = await send(app, "PUT", "/rules/policies", { repositoryId, key: "min_approvals", value: 2 });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { policies: { key: string; value: unknown }[] };
    expect(body.policies.find((item) => item.key === "min_approvals")!.value).toBe(2);
  });

  it("checks with the provider that a target branch exists", async () => {
    const missing = withRepository(fakeProvider({ branchExists: async () => false }));
    const refused = await send(missing.app, "PUT", "/rules/policies", {
      repositoryId: missing.repositoryId,
      key: "target_branch",
      value: "nope",
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("no branch named nope");

    const present = withRepository();
    const accepted = await send(present.app, "PUT", "/rules/policies", {
      repositoryId: present.repositoryId,
      key: "target_branch",
      value: "main",
    });
    expect(accepted.status).toBe(200);
  });

  it("offers only the merge methods of the repository's provider", async () => {
    const { app, repositoryId } = withRepository();

    const offered = (await (await app.request(`/repositories/${repositoryId}/merge-strategies`)).json()) as { strategies: string[] };
    expect(offered.strategies).toEqual(["merge_commit", "squash", "fast_forward"]);

    const rebase = await send(app, "PUT", "/rules/policies", { repositoryId, key: "merge_strategy", value: "rebase" });
    expect(rebase.status).toBe(400);
    const squash = await send(app, "PUT", "/rules/policies", { repositoryId, key: "merge_strategy", value: "squash" });
    expect(squash.status).toBe(200);
  });

  it("starts a repository on a merge method it accepts, and refuses the ones it switched off", async () => {
    const { app, db } = build(fakeProvider({ kind: "github", allowedMergeStrategies: async () => ["squash", "rebase"] }));
    const connectionId = createConnection(
      db,
      { provider: "github", host: "api.github.com", workspace: "acme", label: "Acme", identityRef: "1", identityName: "Me", token: TOKEN },
      "now",
    );

    const created = await send(app, "POST", "/repositories", { connectionId, name: "app" });
    const { id } = (await created.json()) as { id: number };

    const rules = (await (await app.request("/rules")).json()) as { policies: { key: string; repositoryId: number; value: unknown }[] };
    expect(rules.policies.find((item) => item.key === "merge_strategy" && item.repositoryId === id)!.value).toBe("squash");
    const offered = (await (await app.request(`/repositories/${id}/merge-strategies`)).json()) as { strategies: string[] };
    expect(offered.strategies).toEqual(["squash", "rebase"]);
    const refused = await send(app, "PUT", "/rules/policies", { repositoryId: id, key: "merge_strategy", value: "merge_commit" });
    expect(refused.status).toBe(400);
  });

  it("refuses an unknown rule, a value outside its range and a repository that does not exist", async () => {
    const { app, repositoryId } = withRepository();

    const unknown = await send(app, "PUT", "/rules/policies", { repositoryId, key: "auto_review", value: true });
    const outside = await send(app, "PUT", "/rules/policies", { repositoryId, key: "min_approvals", value: 0 });
    const wrongType = await send(app, "PUT", "/rules/policies", { repositoryId, key: "merge_after_approval", value: 1 });
    const missing = await send(app, "PUT", "/rules/policies", { repositoryId: 42, key: "min_approvals", value: 2 });

    expect([unknown.status, outside.status, wrongType.status, missing.status]).toEqual([400, 400, 400, 404]);
  });

  it("creates, switches off, edits and deletes an instruction", async () => {
    const { app, repositoryId } = withRepository();

    const created = await send(app, "POST", "/rules/instructions", { repositoryId, body: "  Be brief.  " });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    expect((await send(app, "PATCH", `/rules/instructions/${id}`, { enabled: false })).status).toBe(200);
    expect((await send(app, "PATCH", `/rules/instructions/${id}`, { body: "Be clear." })).status).toBe(200);

    const listed = (await (await app.request("/rules")).json()) as {
      instructions: { body: string; enabled: boolean; repositoryId: number }[];
    };
    expect(listed.instructions).toMatchObject([{ body: "Be clear.", enabled: false, repositoryId }]);

    expect((await app.request(`/rules/instructions/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/rules/instructions/${id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("refuses an empty instruction", async () => {
    const { app, repositoryId } = withRepository();

    expect((await send(app, "POST", "/rules/instructions", { repositoryId, body: "   " })).status).toBe(400);
  });

  it("copies the instructions of another repository", async () => {
    const { app, db, repositoryId } = withRepository();
    const other = createRepository(db, { connectionId: 1, name: "api" }, "now");
    await send(app, "POST", "/rules/instructions", { repositoryId, body: "First." });
    await send(app, "POST", "/rules/instructions", { repositoryId, body: "Second." });

    const response = await send(app, "POST", "/rules/instructions/copy", { from: repositoryId, to: other });

    expect(await response.json()).toEqual({ copied: 2, skipped: 0 });
    expect((await send(app, "POST", "/rules/instructions/copy", { from: other, to: other })).status).toBe(400);
  });
});

describe("POST /repositories/:id/sync-all", () => {
  it("refuses when the repository only allows syncing one pull request at a time", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");
    await app.request("/rules/policies", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repositoryId, key: "base_sync", value: "single" }),
    });

    const response = await app.request(`/repositories/${repositoryId}/sync-all`, { method: "POST" });

    expect(response.status).toBe(409);
  });

  it("syncs nothing when no pull request is behind", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");

    const response = await app.request(`/repositories/${repositoryId}/sync-all`, { method: "POST" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ results: [] });
  });

  it("refuses an unknown scope", async () => {
    const { app, db } = build();
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");

    const response = await app.request(`/repositories/${repositoryId}/sync-all?scope=all`, { method: "POST" });

    expect(response.status).toBe(400);
  });

  it("syncs my pull requests from My pull requests and the others' from Reviews", () => {
    const item = (number: number, state: string, allowed: boolean, repositoryId = 1) =>
      ({ repositoryId, number, classification: { state }, actions: { sync_with_base: { allowed } } }) as unknown as QueueItem;
    const items = [item(1, "mine", true), item(2, "awaiting_review", true), item(3, "mine", false), item(4, "mine", true, 2)];

    expect(syncAllCandidates(items, 1, "mine").map((candidate) => candidate.number)).toEqual([1]);
    expect(syncAllCandidates(items, 1, "others").map((candidate) => candidate.number)).toEqual([2]);
  });
});

describe("GET /pull-requests/:repositoryId/:number", () => {
  function seedPullRequest(db: Database): number {
    const connectionId = seedConnection(db);
    const repositoryId = createRepository(db, { connectionId, name: "app" }, "now");
    setPolicy(db, "only_when_requested", repositoryId, false, "now");
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch,
                                 head, url, draft, state, created_at, seen_at)
       VALUES (?, 7, 'Title', 'someone', 'feature', 'main', 'aaaa', 'http://x', 0, 'open', 'now', 'now')`,
    ).run(repositoryId);
    db.prepare("INSERT INTO event (repository_id, number, type, at, detail) VALUES (?, 7, 'synced', 'now', NULL)").run(
      repositoryId,
    );
    return repositoryId;
  }

  const detail = (pullRequest: PullRequest) => ({
    pullRequest,
    description: "Body",
    participants: [],
    comments: [
      {
        id: "1",
        parentId: null,
        author: { ref: "r", name: "R" },
        body: "Here",
        createdAt: "now",
        updatedAt: null,
        inline: { path: "a.ts", from: null, to: 3, outdated: false },
        resolved: false,
      },
    ],
    tasks: [],
    commits: [],
    builds: [],
    files: [],
    unavailable: [],
  });

  it("joins what the app knows with what the provider says", async () => {
    const pullRequest = { number: 7 } as PullRequest;
    const { app, db } = build(fakeProvider({ pullRequestDetail: async () => detail(pullRequest) }));
    const repositoryId = seedPullRequest(db);

    const response = await app.request(`/pull-requests/${repositoryId}/7`);
    const body = (await response.json()) as {
      item: { number: number; classification: { state: string } };
      detail: { description: string; comments: { snippet: unknown }[] };
      events: { type: string }[];
    };

    expect(response.status).toBe(200);
    expect(body.item).toMatchObject({ number: 7, classification: { state: "awaiting_review" } });
    expect(body.detail.description).toBe("Body");
    expect(body.detail.comments[0]!.snippet).toBeNull();
    expect(body.events.map((event) => event.type)).toEqual(["synced"]);
  });

  it("says so when the app does not know the pull request", async () => {
    const { app } = build();

    const response = await app.request("/pull-requests/1/7");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ gone: null });
  });

  it("says how a pull request left the list once it is merged or closed", async () => {
    const { app, db } = build();
    const repositoryId = seedPullRequest(db);

    db.prepare("UPDATE pull_request SET state = 'merged' WHERE repository_id = ? AND number = 7").run(repositoryId);
    const merged = await app.request(`/pull-requests/${repositoryId}/7`);
    expect(merged.status).toBe(404);
    expect(await merged.json()).toMatchObject({ gone: "merged" });

    db.prepare("UPDATE pull_request SET state = 'closed' WHERE repository_id = ? AND number = 7").run(repositoryId);
    expect(await (await app.request(`/pull-requests/${repositoryId}/7`)).json()).toMatchObject({ gone: "closed" });
  });

  it("tells the state of a pull request from the app's own record, without asking the provider", async () => {
    const pullRequestDetail = vi.fn(async () => null);
    const { app, db } = build(fakeProvider({ pullRequestDetail }));
    const repositoryId = seedPullRequest(db);
    const state = async (number: number): Promise<unknown> => (await app.request(`/pull-requests/${repositoryId}/${number}/state`)).json();

    expect(await state(7)).toEqual({ state: "open" });
    db.prepare("UPDATE pull_request SET state = 'merged' WHERE repository_id = ? AND number = 7").run(repositoryId);
    expect(await state(7)).toEqual({ state: "merged" });
    expect(await state(99)).toEqual({ state: null });
    expect(pullRequestDetail).not.toHaveBeenCalled();
  });

  it("says so when the provider no longer has it", async () => {
    const { app, db } = build(fakeProvider({ pullRequestDetail: async () => null }));
    const repositoryId = seedPullRequest(db);

    const response = await app.request(`/pull-requests/${repositoryId}/7`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ gone: null });
  });

  it("reports a provider failure as such", async () => {
    const { app, db } = build(
      fakeProvider({
        pullRequestDetail: async () => {
          throw new ProviderError("boom", 500, "u");
        },
      }),
    );
    const repositoryId = seedPullRequest(db);

    expect((await app.request(`/pull-requests/${repositoryId}/7`)).status).toBe(502);
  });
});

describe("agent settings", () => {
  function put(app: Hono, body: unknown): Promise<Response> {
    return Promise.resolve(
      app.request("/agent", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
  }

  it("starts in rehearsal, with a strong model and a time limit", async () => {
    const { app } = build();

    const body = (await (await app.request("/agent")).json()) as { settings: Record<string, unknown> };

    expect(body.settings).toEqual({
      binary: "",
      model: "opus",
      effort: "high",
      timeoutMinutes: 15,
      rehearsal: true,
      authorRehearsal: true,
      authorTimeoutMinutes: 45,
      testTimeoutMinutes: 20,
    });
  });

  it("stores valid changes and refuses the rest whole", async () => {
    const { app } = build();

    expect((await put(app, { model: "sonnet", rehearsal: false, binary: "  C:/tools/claude.exe " })).status).toBe(200);
    expect((await put(app, { model: "sonnet", effort: "Extreme!" })).status).toBe(400);
    expect((await put(app, { timeoutMinutes: 0 })).status).toBe(400);
    expect((await put(app, { surprise: true })).status).toBe(400);

    const body = (await (await app.request("/agent")).json()) as { settings: Record<string, unknown> };
    expect(body.settings).toMatchObject({ model: "sonnet", effort: "high", rehearsal: false, binary: "C:/tools/claude.exe" });
  });

  it("checks the agent with the configured binary", async () => {
    const db = openDatabase(":memory:");
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh: async () => [] });
    const seen: string[] = [];
    const app = createApi({
      db,
      config: CONFIG,
      poller,
      agentModels: async () => [],
      agentCheck: async (binary) => {
        seen.push(binary);
        return { binary: null, version: null, auth: null, problems: ["binary_missing"] };
      },
    });

    const body = (await (await app.request("/agent/check")).json()) as { problems: string[] };

    expect(body.problems).toEqual(["binary_missing"]);
    expect(seen).toEqual([""]);
  });
});

describe("agent models", () => {
  const listed = [
    { value: "big", resolved: "model-big-2-0", name: "Big 2.0", description: "", efforts: ["low", "high", "max"] },
    { value: "small-1", resolved: "model-small-1", name: "Small 1", description: "", efforts: [] },
  ];

  function withModels(models: typeof listed | Error = listed) {
    const db = openDatabase(":memory:");
    const poller = new Poller(db, { dataDir: CONFIG.dataDir, refresh: async () => [] });
    let calls = 0;
    const app = createApi({
      db,
      config: CONFIG,
      poller,
      agentModels: async () => {
        calls++;
        if (models instanceof Error) throw models;
        return models;
      },
    });
    return { app, db, calls: () => calls };
  }

  const put = (app: Hono, body: unknown) =>
    app.request("/agent", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("lists the models the CLI offers, and only asks again once they are stale", async () => {
    const { app, calls } = withModels();

    const first = (await (await app.request("/agent")).json()) as { catalog: { models: { value: string }[] } };
    await app.request("/agent");

    expect(first.catalog.models.map((model) => model.value)).toEqual(["big", "small-1"]);
    expect(calls()).toBe(1);
  });

  it("refuses a model or an effort the CLI does not offer", async () => {
    const { app } = withModels();
    await app.request("/agent");

    expect((await put(app, { model: "medium" })).status).toBe(400);
    expect((await put(app, { model: "big", effort: "medium" })).status).toBe(400);
    expect((await put(app, { model: "big", effort: "max" })).status).toBe(200);
    expect((await put(app, { model: "small-1" })).status).toBe(200);
  });

  it("warns everywhere when the chosen model is gone, and keeps it instead of picking another", async () => {
    const { app, db } = withModels();
    await app.request("/agent");
    await put(app, { model: "big", effort: "high" });
    db.prepare("UPDATE setting SET value = ? WHERE key = 'agent_models'").run(
      JSON.stringify({ checkedAt: new Date().toISOString(), models: [listed[1]] }),
    );

    const status = (await (await app.request("/agent/status")).json()) as { model: string; readiness: string[] };

    expect(status).toEqual({ model: "big", effort: "high", readiness: ["model_unavailable"] });
  });

  it("keeps the last list when the CLI cannot be asked", async () => {
    const { app } = withModels(new Error("no claude"));

    const body = (await (await app.request("/agent")).json()) as { catalog: unknown; readiness: string[] };

    expect(body.catalog).toBeNull();
    expect(body.readiness).toEqual([]);
  });
});

describe("agent decisions", () => {
  it("refuses a bad choice, an unknown comment, and talking over a review that does not wait for you", async () => {
    const { app } = build();
    const send = (method: string, path: string, body: unknown) =>
      app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    expect((await send("PATCH", "/agent/comments/1", { choice: "maybe" })).status).toBe(400);
    expect((await send("PATCH", "/agent/comments/999", { choice: "approved" })).status).toBe(404);
    expect((await send("POST", "/agent/runs/999/publish", {})).status).toBe(404);
    expect((await send("POST", "/agent/runs/999/revise", { message: "hi" })).status).toBe(503);
  });
});
