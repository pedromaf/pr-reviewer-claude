import { describe, expect, it } from "vitest";

import { BitbucketProvider } from "../../src/providers/bitbucket.ts";
import { ProviderError } from "../../src/providers/types.ts";

type Route = { body?: unknown; status?: number };

function providerWith(routes: Record<string, Route>, seen: string[] = []) {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    const route = routes[url];
    if (route === undefined) {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
    const status = route.status ?? 200;
    if (status >= 400) {
      return new Response("error", { status, statusText: "Error" });
    }
    return new Response(JSON.stringify(route.body ?? {}), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;

  return new BitbucketProvider({
    host: "api.bitbucket.org",
    workspace: "acme",
    token: "secret-token",
    fetch: fetcher,
  });
}

const BASE = "https://api.bitbucket.org/2.0";

describe("git access", () => {
  it("clones from the git host, not the api host", () => {
    const provider = providerWith({});

    expect(provider.cloneUrl("app")).toBe("https://bitbucket.org/acme/app.git");
  });

  it("calls the api with a bearer token, which needs no username", async () => {
    const seen: string[] = [];
    const headers: (string | null)[] = [];
    const provider = new BitbucketProvider({
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "secret-token",
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(String(input));
        headers.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify({ account_id: "a", display_name: null }), {
          headers: { "content-type": "application/json" },
        });
      }) as typeof globalThis.fetch,
    });

    await provider.currentIdentity();

    expect(headers[0]).toBe("Bearer secret-token");
  });

  it("authenticates git as x-token-auth, which is what the git endpoint accepts", () => {
    const provider = providerWith({});

    expect(provider.gitCredentials()).toEqual({ username: "x-token-auth", token: "secret-token" });
  });
});

describe("currentIdentity", () => {
  it("reports the account id the token belongs to", async () => {
    const provider = providerWith({
      [`${BASE}/user`]: { body: { account_id: "abc:123", display_name: "Someone" } },
    });

    expect(await provider.currentIdentity()).toEqual({ ref: "abc:123", name: "Someone" });
  });

  it("refuses a response without an account id instead of inventing one", async () => {
    const provider = providerWith({ [`${BASE}/user`]: { body: { display_name: "Someone" } } });

    await expect(provider.currentIdentity()).rejects.toThrow(/account id/);
  });

  it("tells a rejected credential from one that simply lacks the scope", async () => {
    const rejected = providerWith({ [`${BASE}/user`]: { status: 401 } });
    const unscoped = providerWith({ [`${BASE}/user`]: { status: 403 } });

    const first = (await rejected.currentIdentity().catch((e: unknown) => e)) as ProviderError;
    const second = (await unscoped.currentIdentity().catch((e: unknown) => e)) as ProviderError;

    expect(first).toBeInstanceOf(ProviderError);
    expect(first.isUnauthorized).toBe(true);
    expect(first.isForbidden).toBe(false);

    expect(second.isForbidden).toBe(true);
    expect(second.isUnauthorized).toBe(false);
  });

  it("keeps the token out of the error message", async () => {
    const provider = providerWith({ [`${BASE}/user`]: { status: 500 } });

    const error = (await provider.currentIdentity().catch((e: unknown) => e)) as ProviderError;

    expect(error.message).not.toContain("secret-token");
  });
});

describe("existence checks", () => {
  it("tells a missing repository from a failing request", async () => {
    const provider = providerWith({
      [`${BASE}/repositories/acme/app`]: { body: { name: "app" } },
      [`${BASE}/repositories/acme/broken`]: { status: 500 },
    });

    expect(await provider.repositoryExists("app")).toBe(true);
    expect(await provider.repositoryExists("ghost")).toBe(false);
    await expect(provider.repositoryExists("broken")).rejects.toBeInstanceOf(ProviderError);
  });

  it("escapes a branch name that contains a slash", async () => {
    const seen: string[] = [];
    const provider = providerWith(
      { [`${BASE}/repositories/acme/app/refs/branches/feature%2Flogin`]: { body: {} } },
      seen,
    );

    expect(await provider.branchExists("app", "feature/login")).toBe(true);
    expect(seen[0]).toContain("feature%2Flogin");
  });
});

describe("listOpenPullRequests", () => {
  const listUrl = (page = 1) =>
    page === 1
      ? `${BASE}/repositories/acme/app/pullrequests?state=OPEN&pagelen=50&fields=${encodeURIComponent(
          [
            "values.id",
            "values.title",
            "values.state",
            "values.draft",
            "values.created_on",
            "values.updated_on",
            "values.author.account_id",
            "values.author.display_name",
            "values.source.branch.name",
            "values.source.commit.hash",
            "values.destination.branch.name",
            "values.links.html.href",
            "values.participants.user.account_id",
            "values.participants.user.display_name",
            "values.participants.state",
            "values.participants.updated_on",
            "next",
          ].join(","),
        )}`
      : `${BASE}/next-page`;

  const onePullRequest = {
    id: 42,
    title: "Fix the thing",
    state: "OPEN",
    draft: false,
    created_on: "2026-11-20T10:00:00+00:00",
    updated_on: "2026-11-21T10:00:00+00:00",
    author: { account_id: "u:1", display_name: "Author" },
    source: { branch: { name: "feature/thing" }, commit: { hash: "abcdef1234567890" } },
    destination: { branch: { name: "main" } },
    links: { html: { href: "https://bitbucket.org/acme/app/pull-requests/42" } },
    participants: [
      { user: { account_id: "u:2", display_name: "Reviewer" }, state: "approved", updated_on: "2026-11-21T11:00:00+00:00" },
      { user: { account_id: "u:3", display_name: "Other" }, state: null, updated_on: null },
    ],
  };

  it("maps a pull request onto the shared model", async () => {
    const provider = providerWith({ [listUrl()]: { body: { values: [onePullRequest] } } });

    const [pr] = await provider.listOpenPullRequests("app");

    expect(pr).toEqual({
      number: 42,
      title: "Fix the thing",
      author: { ref: "u:1", name: "Author" },
      sourceBranch: "feature/thing",
      targetBranch: "main",
      head: "abcdef1234567890",
      url: "https://bitbucket.org/acme/app/pull-requests/42",
      draft: false,
      state: "open",
      createdAt: "2026-11-20T10:00:00+00:00",
      updatedAt: "2026-11-21T10:00:00+00:00",
      reviewers: [
        { user: { ref: "u:2", name: "Reviewer" }, verdict: "approved", updatedAt: "2026-11-21T11:00:00+00:00" },
        { user: { ref: "u:3", name: "Other" }, verdict: null, updatedAt: null },
      ],
    });
  });

  it("keeps a reviewer who has not decided, with a null verdict", async () => {
    const provider = providerWith({ [listUrl()]: { body: { values: [onePullRequest] } } });

    const [pr] = await provider.listOpenPullRequests("app");

    expect(pr!.reviewers).toHaveLength(2);
    expect(pr!.reviewers[1]!.verdict).toBeNull();
  });

  it("follows pagination", async () => {
    const provider = providerWith({
      [listUrl()]: { body: { values: [onePullRequest], next: `${BASE}/next-page` } },
      [listUrl(2)]: { body: { values: [{ ...onePullRequest, id: 43 }] } },
    });

    const prs = await provider.listOpenPullRequests("app");

    expect(prs.map((p) => p.number)).toEqual([42, 43]);
  });

  it("reports a draft as a draft", async () => {
    const provider = providerWith({
      [listUrl()]: { body: { values: [{ ...onePullRequest, draft: true }] } },
    });

    expect((await provider.listOpenPullRequests("app"))[0]!.draft).toBe(true);
  });

  it.each([
    ["MERGED", "merged"],
    ["DECLINED", "closed"],
    ["SUPERSEDED", "closed"],
    ["OPEN", "open"],
  ])("maps the %s state to %s", async (raw, expected) => {
    const provider = providerWith({
      [listUrl()]: { body: { values: [{ ...onePullRequest, state: raw }] } },
    });

    expect((await provider.listOpenPullRequests("app"))[0]!.state).toBe(expected);
  });

  it("survives a response missing the optional pieces", async () => {
    const provider = providerWith({ [listUrl()]: { body: { values: [{ id: 7 }] } } });

    const [pr] = await provider.listOpenPullRequests("app");

    expect(pr!.number).toBe(7);
    expect(pr!.reviewers).toEqual([]);
    expect(pr!.updatedAt).toBeNull();
  });
});

describe("listComments", () => {
  const url = `${BASE}/repositories/acme/app/pullrequests/42/comments?pagelen=100&fields=${encodeURIComponent(
    [
      "values.id",
      "values.content.raw",
      "values.created_on",
      "values.deleted",
      "values.user.account_id",
      "values.user.display_name",
      "values.inline.path",
      "values.inline.to",
      "next",
    ].join(","),
  )}`;

  it("maps inline and pull-request level comments apart", async () => {
    const provider = providerWith({
      [url]: {
        body: {
          values: [
            {
              id: 1,
              content: { raw: "inline note" },
              created_on: "2026-11-20T10:00:00+00:00",
              user: { account_id: "u:1", display_name: "Someone" },
              inline: { path: "src/app.ts", to: 12 },
            },
            {
              id: 2,
              content: { raw: "general note" },
              created_on: "2026-11-20T11:00:00+00:00",
              user: { account_id: "u:1", display_name: "Someone" },
            },
          ],
        },
      },
    });

    const comments = await provider.listComments("app", 42);

    expect(comments[0]).toMatchObject({ externalId: "1", path: "src/app.ts", line: 12 });
    expect(comments[1]).toMatchObject({ externalId: "2", path: null, line: null });
  });

  it("drops deleted comments", async () => {
    const provider = providerWith({
      [url]: {
        body: {
          values: [
            { id: 1, deleted: true, content: { raw: "gone" }, created_on: "x", user: {} },
            { id: 2, content: { raw: "kept" }, created_on: "x", user: {} },
          ],
        },
      },
    });

    const comments = await provider.listComments("app", 42);

    expect(comments.map((c) => c.externalId)).toEqual(["2"]);
  });

  it("treats an inline comment without a line number as having no line", async () => {
    const provider = providerWith({
      [url]: {
        body: {
          values: [
            { id: 1, content: { raw: "x" }, created_on: "x", user: {}, inline: { path: "a.ts", to: null } },
          ],
        },
      },
    });

    expect((await provider.listComments("app", 42))[0]!.line).toBeNull();
  });
});
