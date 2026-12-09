import { describe, expect, it } from "vitest";

import { BitbucketProvider } from "../../src/providers/bitbucket.ts";
import { ProviderError } from "../../src/providers/types.ts";

type Route = { body?: unknown; status?: number };

function providerWith(routes: Record<string, Route>, seen: string[] = []) {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    const route = routes[withoutFields(url)];
    if (route === undefined) {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
    const status = route.status ?? 200;
    if (status >= 400) {
      const body = route.body === undefined ? "error" : JSON.stringify(route.body);
      return new Response(body, { status, statusText: "Error" });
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

function withoutFields(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("fields");
  const query = parsed.searchParams.toString();
  return parsed.origin + parsed.pathname + (query === "" ? "" : "?" + query);
}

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
      ? `${BASE}/repositories/acme/app/pullrequests?state=OPEN&pagelen=50`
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
      { user: { account_id: "u:2", display_name: "Reviewer" }, state: "approved", participated_on: "2026-11-21T11:00:00+00:00" },
      { user: { account_id: "u:3", display_name: "Other" }, state: null, participated_on: null },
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
      fork: false,
      state: "open",
      createdAt: "2026-11-20T10:00:00+00:00",
      updatedAt: "2026-11-21T10:00:00+00:00",
      reviewers: [
        { user: { ref: "u:2", name: "Reviewer" }, verdict: "approved", updatedAt: "2026-11-21T11:00:00+00:00" },
        { user: { ref: "u:3", name: "Other" }, verdict: null, updatedAt: null },
      ],
    });
  });

  it("tells who was added as a reviewer, including one who has not taken part yet", async () => {
    const provider = providerWith({
      [listUrl()]: {
        body: {
          values: [
            {
              ...onePullRequest,
              participants: [
                { user: { account_id: "u:2", display_name: "Reviewer" }, role: "REVIEWER", state: null, participated_on: null },
                { user: { account_id: "u:3", display_name: "Other" }, role: "PARTICIPANT", state: null, participated_on: "2026-11-21T11:00:00+00:00" },
              ],
              reviewers: [{ account_id: "u:2", display_name: "Reviewer" }, { account_id: "u:4", display_name: "Added" }],
            },
          ],
        },
      },
    });

    const [pr] = await provider.listOpenPullRequests("app");

    expect(pr!.reviewers).toEqual([
      { user: { ref: "u:2", name: "Reviewer" }, verdict: null, updatedAt: null, requested: true },
      { user: { ref: "u:3", name: "Other" }, verdict: null, updatedAt: "2026-11-21T11:00:00+00:00" },
      { user: { ref: "u:4", name: "Added" }, verdict: null, updatedAt: null, requested: true },
    ]);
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

  it("tells a pull request from a fork apart", async () => {
    const from = (source: string) => ({
      ...onePullRequest,
      source: { ...onePullRequest.source, repository: { full_name: source } },
      destination: { ...onePullRequest.destination, repository: { full_name: "acme/app" } },
    });
    const provider = providerWith({
      [listUrl()]: { body: { values: [from("someone/app"), { ...from("Acme/App"), id: 43 }] } },
    });

    expect((await provider.listOpenPullRequests("app")).map((pr) => pr.fork)).toEqual([true, false]);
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

  it("asks for who closed a pull request when it reads one", async () => {
    const seen: string[] = [];
    const provider = new BitbucketProvider({
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "secret-token",
      fetch: (async (input: string | URL | Request) => {
        seen.push(String(input));
        return new Response(JSON.stringify({ ...onePullRequest, state: "MERGED", closed_by: { account_id: "acc-9", display_name: "Some Reviewer" } }), { status: 200 });
      }) as typeof globalThis.fetch,
    });

    expect((await provider.getPullRequest("app", 42))!.closedBy).toEqual({ ref: "acc-9", name: "Some Reviewer" });
    expect(new URL(seen[0]!).searchParams.get("fields")?.split(",")).toEqual(expect.arrayContaining(["closed_by.account_id", "closed_by.display_name"]));
  });

  it("tells who merged or declined a pull request", async () => {
    const provider = providerWith({
      [listUrl()]: { body: { values: [{ ...onePullRequest, state: "MERGED", closed_by: { account_id: "acc-9", display_name: "Some Reviewer" } }] } },
    });

    expect((await provider.listOpenPullRequests("app"))[0]!.closedBy).toEqual({ ref: "acc-9", name: "Some Reviewer" });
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
  const url = `${BASE}/repositories/acme/app/pullrequests/42/comments?pagelen=100`;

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

describe("pullRequestDetail", () => {
  const pr = `${BASE}/repositories/acme/app/pullrequests/42`;

  function full(): Record<string, Route> {
    return {
      [pr]: {
        body: {
          id: 42,
          title: "Add search",
          state: "OPEN",
          description: "Adds **search**.",
          source: { branch: { name: "feature/search" }, commit: { hash: "abc123" } },
          destination: { branch: { name: "main" } },
          author: { account_id: "u:author", display_name: "Author" },
          participants: [
            { user: { account_id: "u:r", display_name: "Reviewer" }, role: "REVIEWER", state: "approved", participated_on: "2026-12-01T10:00:00Z" },
            { user: { account_id: "u:p", display_name: "Passer-by" }, role: "PARTICIPANT", state: null, participated_on: "2026-12-01T09:00:00Z" },
          ],
        },
      },
      [`${pr}/comments?pagelen=100`]: {
        body: {
          values: [
            { id: 1, content: { raw: "Why?" }, user: { account_id: "u:r" }, created_on: "c1", inline: { path: "src/a.ts", to: 7, from: null }, resolution: { type: "resolved" } },
            { id: 2, content: { raw: "Because." }, user: { account_id: "u:author" }, created_on: "c2", parent: { id: 1 } },
            { id: 3, deleted: true, content: { raw: "" }, created_on: "c3" },
          ],
        },
      },
      [`${pr}/tasks?pagelen=100`]: {
        body: { values: [{ id: 9, content: { raw: "Rename it" }, state: "RESOLVED", creator: { account_id: "u:r" } }] },
      },
      [`${pr}/commits?pagelen=100`]: {
        body: { values: [{ hash: "abc123", message: "Add search\n\nDetails", date: "d1", author: { raw: "Author <a@example.test>" } }] },
      },
      [`${pr}/statuses?pagelen=100`]: {
        body: { values: [{ key: "ci", name: "Pipeline", state: "FAILED", url: "https://ci.example.test/1" }] },
      },
      [`${pr}/diffstat?pagelen=500`]: {
        body: {
          values: [
            { status: "modified", lines_added: 3, lines_removed: 1, old: { path: "src/a.ts" }, new: { path: "src/a.ts" } },
            { status: "renamed", lines_added: 0, lines_removed: 0, old: { path: "src/b.ts" }, new: { path: "src/c.ts" } },
            { status: "removed", lines_added: 0, lines_removed: 9, old: { path: "src/d.ts" }, new: null },
          ],
        },
      },
    };
  }

  it("gathers what the pull request page shows", async () => {
    const detail = (await providerWith(full()).pullRequestDetail("app", 42))!;

    expect(detail.description).toBe("Adds **search**.");
    expect(detail.participants.map((p) => [p.user.name, p.role, p.verdict])).toEqual([
      ["Reviewer", "reviewer", "approved"],
      ["Passer-by", "participant", null],
    ]);
    expect(detail.comments).toHaveLength(2);
    expect(detail.comments[0]).toMatchObject({
      id: "1",
      parentId: null,
      resolved: true,
      inline: { path: "src/a.ts", to: 7, from: null, outdated: false },
    });
    expect(detail.comments[1]).toMatchObject({ id: "2", parentId: "1", inline: null, resolved: false });
    expect(detail.tasks).toEqual([{ id: "9", body: "Rename it", resolved: true, author: { ref: "u:r", name: null } }]);
    expect(detail.commits[0]).toMatchObject({ hash: "abc123", author: "Author" });
    expect(detail.builds).toEqual([{ name: "Pipeline", state: "failed", url: "https://ci.example.test/1", updatedAt: null }]);
    expect(detail.files).toEqual([
      { path: "src/a.ts", oldPath: null, status: "modified", linesAdded: 3, linesRemoved: 1 },
      { path: "src/c.ts", oldPath: "src/b.ts", status: "renamed", linesAdded: 0, linesRemoved: 0 },
      { path: "src/d.ts", oldPath: null, status: "removed", linesAdded: 0, linesRemoved: 9 },
    ]);
  });

  it("reports a pull request the provider no longer has", async () => {
    expect(await providerWith({}).pullRequestDetail("app", 42)).toBeNull();
  });

  it("leaves out what the token may not read, and says which scopes it would need", async () => {
    const routes = full();
    routes[`${pr}/statuses?pagelen=100`] = {
      status: 403,
      body: { type: "error", error: { message: "lacks scopes", detail: { required: ["read:pipeline:bitbucket"] } } },
    };

    const detail = (await providerWith(routes).pullRequestDetail("app", 42))!;

    expect(detail.builds).toEqual([]);
    expect(detail.unavailable).toEqual([{ section: "builds", scopes: ["read:pipeline:bitbucket"] }]);
    expect(detail.comments).toHaveLength(2);
  });

  it("still fails on an error that is not about scopes", async () => {
    const routes = full();
    routes[`${pr}/commits?pagelen=100`] = { status: 500 };

    await expect(providerWith(routes).pullRequestDetail("app", 42)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("mentions", () => {
  const pr = `${BASE}/repositories/acme/app/pullrequests/42`;

  it("names the people a pull request mentions, asking the provider only for strangers", async () => {
    const seen: string[] = [];
    const provider = providerWith(
      {
        [pr]: {
          body: {
            id: 42,
            description: "Thanks @{u:reviewer} and @{u:stranger}.",
            author: { account_id: "u:author", display_name: "Author" },
            participants: [{ user: { account_id: "u:reviewer", display_name: "Reviewer" }, role: "REVIEWER" }],
          },
        },
        [`${pr}/comments?pagelen=100`]: {
          body: { values: [{ id: 1, content: { raw: "@{u:author} done, ask @{u:ghost}" }, user: { account_id: "u:reviewer" } }] },
        },
        [`${pr}/tasks?pagelen=100`]: { body: { values: [] } },
        [`${pr}/commits?pagelen=100`]: { body: { values: [] } },
        [`${pr}/statuses?pagelen=100`]: { body: { values: [] } },
        [`${pr}/diffstat?pagelen=500`]: { body: { values: [] } },
        [`${BASE}/users/u%3Astranger`]: { body: { account_id: "u:stranger", display_name: "Stranger" } },
        [`${BASE}/users/u%3Aghost`]: { status: 403 },
      },
      seen,
    );

    const detail = (await provider.pullRequestDetail("app", 42))!;

    expect(detail.description).toBe("Thanks @Reviewer and @Stranger.");
    expect(detail.comments[0]!.body).toBe("@Author done, ask @…");
    expect(seen.filter((url) => url.includes("/users/"))).toHaveLength(2);
  });
});

describe("submitReview", () => {
  const comments = `${BASE}/repositories/acme/app/pullrequests/42/comments`;

  it("posts each comment inline or general, then the verdict, and reports what failed", async () => {
    const seen: string[] = [];
    let posted = 0;
    const provider = new BitbucketProvider({
      host: "api.bitbucket.org",
      workspace: "acme",
      token: "t",
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(`${init?.method ?? "GET"} ${String(input).replace(BASE, "")} ${String(init?.body ?? "")}`);
        if (String(input) === comments) {
          posted++;
          return posted === 2
            ? new Response("no", { status: 500, statusText: "Error" })
            : new Response(JSON.stringify({ id: 70 + posted }), { status: 201 });
        }
        return new Response("", { status: 200 });
      }) as typeof globalThis.fetch,
    });

    const result = await provider.submitReview("app", 42, {
      head: "abc",
      verdict: "changes_requested",
      body: null,
      comments: [
        { path: "src/a.ts", line: 3, body: "Inline.", inReplyTo: null },
        { path: null, line: null, body: "General.", inReplyTo: "55" },
      ],
    });

    expect(result).toEqual({
      comments: [
        { externalId: "71", error: null },
        { externalId: null, error: expect.stringContaining("500") },
      ],
      verdictError: null,
    });
    expect(seen[0]).toContain('"inline":{"path":"src/a.ts","to":3}');
    expect(seen[1]).not.toContain("inline");
    expect(seen[1]).toContain('"parent":{"id":55}');
    expect(seen.at(-1)).toContain("POST /repositories/acme/app/pullrequests/42/request-changes");
  });
});
