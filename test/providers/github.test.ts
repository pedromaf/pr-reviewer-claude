import { describe, expect, it } from "vitest";

import { GitHubProvider } from "../../src/providers/github.ts";
import { ProviderError } from "../../src/providers/types.ts";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Call = { method: string; path: string; body: Record<string, unknown> | null; headers: Record<string, string> };
type Handler = (call: Call) => Reply | undefined;

const API = "https://api.github.com";

function providerWith(handler: Handler, calls: Call[] = [], token = "secret-token") {
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.startsWith(API) ? url.slice(API.length) : url,
      body: init?.body === undefined ? null : (JSON.parse(String(init.body)) as Record<string, unknown>),
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const reply = handler(call);
    if (reply === undefined) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404, statusText: "Not Found" });
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      statusText: (reply.status ?? 200) >= 400 ? "Error" : "OK",
      headers: { "content-type": "application/json", ...(reply.headers ?? {}) },
    });
  }) as typeof globalThis.fetch;

  return new GitHubProvider({ host: "api.github.com", workspace: "acme", token, fetch: fetcher });
}

function operation(call: Call): string | null {
  if (call.path !== "/graphql") return null;
  return /^(?:query|mutation) (\w+)/.exec(String(call.body?.["query"] ?? ""))?.[1] ?? null;
}

const user = (id: number, login: string, name: string | null = null) => ({ __typename: "User", databaseId: id, login, name });
const bot = (id: number, login: string) => ({ __typename: "Bot", databaseId: id, login });

const RAW_PULL_REQUEST = {
  number: 42,
  title: "Fix the thing",
  state: "OPEN",
  isDraft: false,
  isCrossRepository: false,
  createdAt: "2026-11-20T10:00:00Z",
  updatedAt: "2026-11-21T10:00:00Z",
  url: "https://github.com/acme/app/pull/42",
  headRefName: "feature/thing",
  headRefOid: "abcdef1234567890abcdef1234567890abcdef12",
  baseRefName: "main",
  author: user(1, "author", "The Author"),
  reviewRequests: { nodes: [{ requestedReviewer: user(5, "waiting") }, { requestedReviewer: { __typename: "Team", login: "core" } }] },
  reviews: {
    nodes: [
      { state: "APPROVED", submittedAt: "2026-11-20T11:00:00Z", author: user(2, "ana", "Ana") },
      { state: "COMMENTED", submittedAt: "2026-11-20T12:00:00Z", author: user(2, "ana", "Ana") },
      { state: "DISMISSED", submittedAt: "2026-11-20T13:00:00Z", author: user(3, "bruno") },
      { state: "COMMENTED", submittedAt: "2026-11-20T14:00:00Z", author: bot(90, "copilot-pull-request-reviewer[bot]") },
      { state: "COMMENTED", submittedAt: "2026-11-20T15:00:00Z", author: user(1, "author", "The Author") },
      { state: "PENDING", submittedAt: null, author: user(6, "drafting") },
    ],
  },
  comments: { nodes: [{ createdAt: "2026-11-20T16:00:00Z", author: user(4, "carla") }, { createdAt: "2026-11-20T17:00:00Z", author: bot(91, "github-actions[bot]") }] },
};

describe("git access and authentication", () => {
  it("clones from github.com with the token as an access token", () => {
    const provider = providerWith(() => undefined);
    expect(provider.cloneUrl("app")).toBe("https://github.com/acme/app.git");
    expect(provider.gitCredentials()).toEqual({ username: "x-access-token", token: "secret-token" });
  });

  it("sends a bearer token and the API version, and takes the numeric id as the identity", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => (call.path === "/user" ? { body: { id: 77, login: "me", name: null } } : undefined), calls);

    expect(await provider.currentIdentity()).toEqual({ ref: "77", name: "me" });
    expect(calls[0]!.headers).toMatchObject({ Authorization: "Bearer secret-token", "X-GitHub-Api-Version": "2022-11-28" });
  });

  it("says when the rate limit ran out, and when the organisation wants the token authorised for SSO", async () => {
    const limited = providerWith(() => ({ status: 403, body: { message: "API rate limit exceeded" }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" } }));
    await expect(limited.currentIdentity()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/rate limit/) });

    const sso = providerWith(() => ({ status: 403, body: { message: "Resource protected by SAML" }, headers: { "x-github-sso": "required; url=https://example.test" } }));
    await expect(sso.repositoryExists("app")).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/single sign-on/) });
  });

  it("tells the kind of token by its prefix, never by its value", async () => {
    const provider = providerWith(() => ({ body: { id: 1, login: "me" }, headers: { "x-oauth-scopes": "repo, read:org" } }), [], "ghp_abc");
    expect(await provider.capabilities()).toEqual({
      scopes: ["repo", "read:org"],
      credentialType: "classic",
      identity: { ref: "1", name: "me" },
      identityReason: null,
    });
  });
});

describe("repositories and branches", () => {
  it("lists an organisation's repositories, following the Link header", async () => {
    const provider = providerWith((call) => {
      if (call.path === "/users/acme") return { body: { login: "acme", type: "Organization" } };
      if (call.path === "/orgs/acme/repos?type=all&per_page=100") {
        return { body: [{ name: "web", full_name: "acme/web" }], headers: { link: `<${API}/orgs/acme/repos?page=2>; rel="next"` } };
      }
      if (call.path === "/orgs/acme/repos?page=2") return { body: [{ name: "app", full_name: "acme/app" }] };
      return undefined;
    });

    expect(await provider.listRepositories()).toEqual([
      { name: "app", fullName: "acme/app" },
      { name: "web", fullName: "acme/web" },
    ]);
  });

  it("lists my own repositories, private ones included, when the owner is me", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => {
      if (call.path === "/users/acme") return { body: { login: "acme", type: "User" } };
      if (call.path === "/user") return { body: { id: 1, login: "Acme" } };
      if (call.path === "/user/repos?affiliation=owner&per_page=100") return { body: [{ name: "secret" }] };
      return undefined;
    }, calls);

    expect(await provider.listRepositories()).toEqual([{ name: "secret", fullName: "secret" }]);
  });

  it("finds a branch whose name has a slash, and searches branches by any part of the name", async () => {
    const provider = providerWith((call) => {
      if (call.path === "/repos/acme/app/git/ref/heads/feature/thing") return { body: { ref: "refs/heads/feature/thing" } };
      if (call.path === "/repos/acme/app/branches?per_page=100") return { body: [{ name: "main" }, { name: "feature/thing" }, { name: "Other-Thing" }] };
      return undefined;
    });

    expect(await provider.branchExists("app", "feature/thing")).toBe(true);
    expect(await provider.branchExists("app", "nope")).toBe(false);
    expect(await provider.searchBranches("app", "thing")).toEqual(["feature/thing", "Other-Thing"]);
  });

  it("reports the merge methods a repository accepts, or nothing when it cannot tell", async () => {
    const told = providerWith(() => ({ body: { allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: true } }));
    expect(await told.allowedMergeStrategies("app")).toEqual(["squash", "rebase"]);

    const silent = providerWith(() => ({ body: { name: "app" } }));
    expect(await silent.allowedMergeStrategies("app")).toBeNull();
  });
});

describe("pull requests", () => {
  it("lists every open pull request in one query per page, mapped onto the shared model", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => {
      if (operation(call) !== "OpenPullRequests") return undefined;
      const second = call.body?.["variables"] !== undefined && (call.body["variables"] as { cursor: string | null }).cursor === "c1";
      return {
        body: {
          data: {
            repository: {
              pullRequests: second
                ? { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ ...RAW_PULL_REQUEST, number: 43, isDraft: true, isCrossRepository: true, reviews: { nodes: [] }, comments: { nodes: [] }, reviewRequests: { nodes: [] } }] }
                : { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [RAW_PULL_REQUEST] },
            },
          },
        },
      };
    }, calls);

    const [first, second] = await provider.listOpenPullRequests("app");

    expect(calls).toHaveLength(2);
    expect(first).toMatchObject({
      number: 42,
      title: "Fix the thing",
      author: { ref: "1", name: "The Author" },
      sourceBranch: "feature/thing",
      targetBranch: "main",
      head: "abcdef1234567890abcdef1234567890abcdef12",
      url: "https://github.com/acme/app/pull/42",
      draft: false,
      fork: false,
      state: "open",
    });
    expect(first!.reviewers).toEqual([
      { user: { ref: "2", name: "Ana" }, verdict: "approved", updatedAt: "2026-11-20T12:00:00Z", requested: true },
      { user: { ref: "3", name: "bruno" }, verdict: null, updatedAt: "2026-11-20T13:00:00Z", requested: true },
      { user: { ref: "4", name: "carla" }, verdict: null, updatedAt: "2026-11-20T16:00:00Z" },
      { user: { ref: "5", name: "waiting" }, verdict: null, updatedAt: null, requested: true },
      { user: { ref: "1", name: "The Author" }, verdict: null, updatedAt: "2026-11-20T15:00:00Z" },
    ]);
    expect(second).toMatchObject({ number: 43, draft: true, fork: true, reviewers: [] });
  });

  it("returns nothing for a pull request the provider does not have", async () => {
    const provider = providerWith((call) =>
      operation(call) === "PullRequest"
        ? { body: { data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", message: "Could not resolve" }] } }
        : undefined,
    );
    expect(await provider.getPullRequest("app", 9)).toBeNull();
  });

  it("reads a merged pull request as merged", async () => {
    const provider = providerWith((call) =>
      operation(call) === "PullRequest" ? { body: { data: { repository: { pullRequest: { ...RAW_PULL_REQUEST, state: "MERGED" } } } } } : undefined,
    );
    expect((await provider.getPullRequest("app", 42))!.state).toBe("merged");
  });

  it("tells who merged a pull request", async () => {
    const mergedBy = { __typename: "User", login: "someone", databaseId: 9, name: "Some Reviewer" };
    const provider = providerWith((call) =>
      operation(call) === "PullRequest" ? { body: { data: { repository: { pullRequest: { ...RAW_PULL_REQUEST, state: "MERGED", mergedBy } } } } } : undefined,
    );
    expect((await provider.getPullRequest("app", 42))!.closedBy).toEqual({ ref: "9", name: "Some Reviewer" });
  });
});

describe("pull request page", () => {
  const pulls = "/repos/acme/app/pulls/42";
  const commit = "/repos/acme/app/commits/abcdef1234567890abcdef1234567890abcdef12";

  function detailRoutes(overrides: Record<string, Reply> = {}): Handler {
    return (call) => {
      if (operation(call) === "PullRequest") return { body: { data: { repository: { pullRequest: { ...RAW_PULL_REQUEST, body: "Description." } } } } };
      if (operation(call) === "ReviewThreads") {
        return {
          body: {
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      { id: "T1", isResolved: true, comments: { nodes: [{ databaseId: 10 }] } },
                      { id: "T2", isResolved: false, comments: { nodes: [{ databaseId: 12 }] } },
                    ],
                  },
                },
              },
            },
          },
        };
      }
      const routes: Record<string, Reply> = {
        "/repos/acme/app/issues/42/comments?per_page=100": {
          body: [
            { id: 30, body: "General note.", user: { id: 4, login: "carla" }, created_at: "2026-11-20T09:00:00Z" },
            { id: 31, body: "> @ana: Why?\n\nBecause.\n\n<!-- prr:reply-to r40 -->", user: { id: 1, login: "author" }, created_at: "2026-11-20T18:00:00Z" },
          ],
        },
        [`${pulls}/comments?per_page=100`]: {
          body: [
            { id: 10, body: "Rename.", user: { id: 2, login: "ana" }, path: "a.ts", line: 3, side: "RIGHT", created_at: "2026-11-20T10:00:00Z" },
            { id: 11, body: "Done.", user: { id: 1, login: "author" }, path: "a.ts", line: 3, side: "RIGHT", in_reply_to_id: 10, created_at: "2026-11-20T10:30:00Z" },
            { id: 12, body: "Old side.", user: { id: 2, login: "ana" }, path: "b.ts", line: 7, side: "LEFT", created_at: "2026-11-20T10:40:00Z" },
            { id: 13, body: "Moved away.", user: { id: 2, login: "ana" }, path: "c.ts", line: null, original_line: 9, side: "RIGHT", created_at: "2026-11-20T10:50:00Z" },
            { id: 14, body: "Whole file.", user: { id: 2, login: "ana" }, path: "d.ts", line: null, subject_type: "file", created_at: "2026-11-20T10:55:00Z" },
          ],
        },
        [`${pulls}/reviews?per_page=100`]: {
          body: [
            { id: 40, state: "CHANGES_REQUESTED", body: "Why?", user: { id: 2, login: "ana" }, submitted_at: "2026-11-20T11:00:00Z" },
            { id: 41, state: "APPROVED", body: "", user: { id: 3, login: "bruno" }, submitted_at: "2026-11-20T11:30:00Z" },
          ],
        },
        [`${pulls}/commits?per_page=100`]: { body: [{ sha: "abc", commit: { message: "Fix", author: { name: "The Author", date: "2026-11-20T08:00:00Z" } } }] },
        [`${commit}/check-runs?per_page=100`]: {
          body: { check_runs: [{ name: "tests", status: "completed", conclusion: "failure", html_url: "https://ci.test/1", completed_at: "2026-11-20T08:30:00Z" }, { name: "lint", status: "in_progress" }] },
        },
        [`${commit}/statuses?per_page=100`]: {
          body: [
            { context: "deploy", state: "pending", updated_at: "2026-11-20T08:00:00Z" },
            { context: "deploy", state: "success", updated_at: "2026-11-20T09:00:00Z", target_url: "https://deploy.test" },
          ],
        },
        [`${pulls}/files?per_page=100`]: {
          body: [
            { filename: "a.ts", status: "modified", additions: 3, deletions: 1 },
            { filename: "new.ts", previous_filename: "old.ts", status: "renamed", additions: 0, deletions: 0 },
          ],
        },
        ...overrides,
      };
      return routes[call.path];
    };
  }

  it("brings every kind of comment with its own id, threads and resolution", async () => {
    const detail = (await providerWith(detailRoutes()).pullRequestDetail("app", 42))!;

    expect(detail.description).toBe("Description.");
    expect(detail.tasks).toEqual([]);
    expect(detail.comments.map((comment) => [comment.id, comment.parentId, comment.resolved])).toEqual([
      ["i30", null, false],
      ["c10", null, true],
      ["c11", "c10", false],
      ["c12", null, false],
      ["c13", null, false],
      ["c14", null, false],
      ["r40", null, false],
      ["i31", "r40", false],
    ]);
    const byId = new Map(detail.comments.map((comment) => [comment.id, comment]));
    expect(byId.get("i31")!.body).toBe("> @ana: Why?\n\nBecause.");
    expect(byId.get("c10")!.inline).toEqual({ path: "a.ts", from: null, to: 3, outdated: false });
    expect(byId.get("c12")!.inline).toEqual({ path: "b.ts", from: 7, to: null, outdated: false });
    expect(byId.get("c13")!.inline).toEqual({ path: "c.ts", from: null, to: 9, outdated: true });
    expect(byId.get("c14")!.inline).toEqual({ path: "d.ts", from: null, to: null, outdated: false });
  });

  it("brings builds, commits and files, keeping only the latest of each status", async () => {
    const detail = (await providerWith(detailRoutes()).pullRequestDetail("app", 42))!;

    expect(detail.builds).toEqual([
      { name: "tests", state: "failed", url: "https://ci.test/1", updatedAt: "2026-11-20T08:30:00Z" },
      { name: "lint", state: "in_progress", url: null, updatedAt: null },
      { name: "deploy", state: "successful", url: "https://deploy.test", updatedAt: "2026-11-20T09:00:00Z" },
    ]);
    expect(detail.commits).toEqual([{ hash: "abc", message: "Fix", author: "The Author", date: "2026-11-20T08:00:00Z" }]);
    expect(detail.files).toEqual([
      { path: "a.ts", oldPath: null, status: "modified", linesAdded: 3, linesRemoved: 1 },
      { path: "new.ts", oldPath: "old.ts", status: "renamed", linesAdded: 0, linesRemoved: 0 },
    ]);
    expect(detail.participants.map((person) => [person.user.ref, person.role])).toEqual([
      ["2", "reviewer"],
      ["3", "participant"],
      ["4", "participant"],
      ["5", "reviewer"],
      ["1", "participant"],
    ]);
  });

  it("marks a section unavailable when the token may not read it, naming the permission", async () => {
    const refused = (permission: string): Reply => ({ status: 403, body: { message: "Resource not accessible" }, headers: { "x-accepted-github-permissions": permission } });
    const detail = (await providerWith(
      detailRoutes({
        [`${commit}/check-runs?per_page=100`]: refused("checks=read"),
        [`${commit}/statuses?per_page=100`]: refused("statuses=read"),
      }),
    ).pullRequestDetail("app", 42))!;

    expect(detail.unavailable).toEqual([{ section: "builds", scopes: ["checks=read", "statuses=read"] }]);
    expect(detail.builds).toEqual([]);
    expect(detail.comments).toHaveLength(8);
  });

  it("still shows the statuses it can read when only the checks are out of reach", async () => {
    const detail = (await providerWith(
      detailRoutes({ [`${commit}/check-runs?per_page=100`]: { status: 403, body: { message: "Resource not accessible" } } }),
    ).pullRequestDetail("app", 42))!;

    expect(detail.unavailable).toEqual([]);
    expect(detail.builds.map((build) => build.name)).toEqual(["deploy"]);
  });
});

describe("writing", () => {
  const pulls = "/repos/acme/app/pulls/42";

  it("sends the inline comments, the verdict and its text as one review, and replies apart", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => {
      if (call.method === "POST" && call.path === `${pulls}/reviews`) return { body: { id: 500 } };
      if (call.path === `${pulls}/reviews/500/comments?per_page=100`) {
        return { body: [{ id: 601, path: "b.ts", body: "Second." }, { id: 600, path: "a.ts", body: "First." }] };
      }
      if (call.method === "POST" && call.path === `${pulls}/comments/10/replies`) return { body: { id: 700 } };
      if (call.path === "/repos/acme/app/issues/comments/30") return { body: { body: "Please explain.\nMore.", user: { login: "carla" } } };
      if (call.method === "POST" && call.path === "/repos/acme/app/issues/42/comments") return { body: { id: 800 + calls.length } };
      return undefined;
    }, calls);

    const result = await provider.submitReview("app", 42, {
      head: "abc",
      verdict: "changes_requested",
      body: "Two problems.",
      comments: [
        { path: "a.ts", line: 3, body: "First.", inReplyTo: null },
        { path: null, line: null, body: "I fixed it.", inReplyTo: "c10" },
        { path: "b.ts", line: 8, body: "Second.", inReplyTo: null },
        { path: null, line: null, body: "Here is why.", inReplyTo: "i30" },
      ],
    });

    expect(result.verdictError).toBeNull();
    expect(result.comments.map((comment) => comment.externalId?.[0] ?? null)).toEqual(["c", "c", "c", "i"]);
    expect(result.comments.slice(0, 3).map((comment) => comment.externalId)).toEqual(["c600", "c700", "c601"]);

    const review = calls.find((call) => call.method === "POST" && call.path === `${pulls}/reviews`)!;
    expect(review.body).toEqual({
      commit_id: "abc",
      event: "REQUEST_CHANGES",
      body: "Two problems.",
      comments: [
        { path: "a.ts", line: 3, side: "RIGHT", body: "First." },
        { path: "b.ts", line: 8, side: "RIGHT", body: "Second." },
      ],
    });
    const general = calls.find((call) => call.method === "POST" && call.path === "/repos/acme/app/issues/42/comments")!;
    expect(general.body).toEqual({ body: "> @carla: Please explain.\n\nHere is why.\n\n<!-- prr:reply-to i30 -->" });
  });

  it("posts the comments one by one and then the verdict when the provider refuses the review as a whole", async () => {
    const calls: Call[] = [];
    let reviews = 0;
    const provider = providerWith((call) => {
      if (call.method === "POST" && call.path === `${pulls}/reviews`) {
        reviews++;
        return reviews === 1 ? { status: 422, body: { message: "Line could not be resolved" } } : { body: { id: 501 } };
      }
      if (call.method === "POST" && call.path === `${pulls}/comments`) {
        return call.body?.["line"] === 99 ? { status: 422, body: { message: "Line could not be resolved" } } : { body: { id: 610 } };
      }
      return undefined;
    }, calls);

    const result = await provider.submitReview("app", 42, {
      head: "abc",
      verdict: "approved",
      body: null,
      comments: [
        { path: "a.ts", line: 3, body: "Fine.", inReplyTo: null },
        { path: "a.ts", line: 99, body: "Gone.", inReplyTo: null },
      ],
    });

    expect(result.comments[0]).toEqual({ externalId: "c610", error: null });
    expect(result.comments[1]).toMatchObject({ externalId: null, error: expect.stringMatching(/422/) });
    expect(result.verdictError).toBeNull();
    expect(calls.filter((call) => call.path === `${pulls}/reviews`).at(-1)!.body).toEqual({ commit_id: "abc", event: "APPROVE" });
  });

  it("merges with the chosen method only if the head is still the reviewed one", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => (call.method === "PUT" && call.path === `${pulls}/merge` ? { body: { merged: true } } : undefined), calls);

    await provider.merge("app", 42, { strategy: "squash", head: "abc" });
    expect(calls[0]!.body).toEqual({ merge_method: "squash", sha: "abc" });

    await expect(provider.merge("app", 42, { strategy: "fast_forward" })).rejects.toBeInstanceOf(ProviderError);
  });

  it("refuses a change request with no text, which GitHub would refuse too", async () => {
    await expect(providerWith(() => undefined).setVerdict("app", 42, "changes_requested")).rejects.toMatchObject({ status: 422 });
  });

  it("resolves the thread an inline comment opened, and leaves general comments alone", async () => {
    const calls: Call[] = [];
    const provider = providerWith((call) => {
      if (operation(call) === "ReviewThreads") {
        return {
          body: {
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ id: "T9", isResolved: false, comments: { nodes: [{ databaseId: 10 }] } }],
                  },
                },
              },
            },
          },
        };
      }
      if (operation(call) === "ResolveThread") return { body: { data: { resolveReviewThread: { thread: { id: "T9" } } } } };
      return undefined;
    }, calls);

    await provider.resolveComment("app", 42, "c10");
    await provider.resolveComment("app", 42, "i30");

    expect(calls.map((call) => operation(call))).toEqual(["ReviewThreads", "ResolveThread"]);
    expect(calls[1]!.body?.["variables"]).toEqual({ thread: "T9" });
  });
});
