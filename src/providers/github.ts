import type { MergeStrategy } from "../rules/catalog.ts";
import {
  PROVIDER_FEATURES,
  ProviderError,
  type BuildState,
  type Capabilities,
  type ChangedFile,
  type Credentials,
  type DetailComment,
  type DetailSection,
  type Identity,
  type MergeOptions,
  type Provider,
  type ProviderFeatures,
  type ProviderOptions,
  type PullRequest,
  type PullRequestDetail,
  type PullRequestState,
  type RemoteRepository,
  type ReviewComment,
  type Reviewer,
  type ReviewSubmission,
  type SubmissionResult,
  type UnavailableSection,
  type Verdict,
} from "./types.ts";

const API_VERSION = "2022-11-28";

const REPLY_MARKER = /\n*<!-- prr:reply-to ([icr]\d+) -->\s*$/;

const METHODS: Record<"merge_commit" | "squash" | "rebase", string> = {
  merge_commit: "merge",
  squash: "squash",
  rebase: "rebase",
};

const ACTOR = `__typename login ... on User { databaseId name } ... on Bot { databaseId }`;

const PULL_REQUEST = `
  number title state isDraft isCrossRepository createdAt updatedAt url
  headRefName headRefOid baseRefName
  author { ${ACTOR} }
  mergedBy { ${ACTOR} }
  reviewRequests(first: 50) { nodes { requestedReviewer { ${ACTOR} } } }
  reviews(last: 100) { nodes { state submittedAt author { ${ACTOR} } } }
  comments(last: 100) { nodes { createdAt author { ${ACTOR} } } }
`;

const OPEN_PULL_REQUESTS = `query OpenPullRequests($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PULL_REQUEST} }
    }
  }
}`;

const ONE_PULL_REQUEST = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${PULL_REQUEST} body }
  }
}`;

const REVIEW_THREADS = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id isResolved comments(first: 1) { nodes { databaseId } } }
      }
    }
  }
}`;

const RESOLVE_THREAD = `mutation ResolveThread($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { id } }
}`;

export class GitHubProvider implements Provider {
  readonly kind = "github" as const;

  readonly features: ProviderFeatures = PROVIDER_FEATURES.github;

  readonly #base: string;
  readonly #gitHost: string;
  readonly #owner: string;
  readonly #token: string;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: ProviderOptions) {
    this.#base = `https://${options.host}`;
    this.#gitHost = options.gitHost ?? options.host.replace(/^api\./, "");
    this.#owner = options.workspace;
    this.#token = options.token;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  cloneUrl(repository: string): string {
    return `https://${this.#gitHost}/${this.#owner}/${repository}.git`;
  }

  gitCredentials(): Credentials {
    return { username: "x-access-token", token: this.#token };
  }

  async currentIdentity(): Promise<Identity> {
    const user = await this.#get<RawUser>("/user");
    if (typeof user.id !== "number") throw new ProviderError("The provider did not return an account id.", 500, "/user");
    return toIdentity(user);
  }

  async capabilities(): Promise<Capabilities> {
    const probe = await this.#call("GET", "/user");
    const scopes = (probe.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim())
      .filter((scope) => scope !== "");

    let identity: Identity | null = null;
    let identityReason: string | null = null;
    try {
      identity = toIdentity((await probe.json()) as RawUser);
    } catch (error) {
      identityReason = error instanceof Error ? error.message : String(error);
    }

    return { scopes, credentialType: credentialType(this.#token), identity, identityReason };
  }

  async repositoryExists(repository: string): Promise<boolean> {
    return this.#exists(this.#repo(repository));
  }

  async allowedMergeStrategies(repository: string): Promise<MergeStrategy[] | null> {
    const raw = await this.#get<RawRepository>(this.#repo(repository));
    const flags: [MergeStrategy, boolean | undefined][] = [
      ["merge_commit", raw.allow_merge_commit],
      ["squash", raw.allow_squash_merge],
      ["rebase", raw.allow_rebase_merge],
    ];
    if (flags.some(([, allowed]) => typeof allowed !== "boolean")) return null;
    return flags.filter(([, allowed]) => allowed === true).map(([strategy]) => strategy);
  }

  async listRepositories(): Promise<RemoteRepository[]> {
    const owner = await this.#get<{ login?: string; type?: string }>(`/users/${encodeURIComponent(this.#owner)}`);
    let path: string;
    if (owner.type === "Organization") {
      path = `/orgs/${encodeURIComponent(this.#owner)}/repos?type=all&per_page=100`;
    } else {
      const me = await this.#get<RawUser>("/user");
      path = me.login?.toLowerCase() === this.#owner.toLowerCase()
        ? "/user/repos?affiliation=owner&per_page=100"
        : `/users/${encodeURIComponent(this.#owner)}/repos?per_page=100`;
    }

    const values = await this.#paginate<{ name?: string; full_name?: string }>(path);
    return values
      .filter((value): value is { name: string; full_name?: string } => typeof value.name === "string" && value.name !== "")
      .map((value) => ({ name: value.name, fullName: value.full_name ?? value.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async searchBranches(repository: string, query: string): Promise<string[]> {
    const needle = query.trim().toLowerCase();
    const values = await this.#paginate<{ name?: string }>(`${this.#repo(repository)}/branches?per_page=100`);
    return values
      .map((value) => value.name)
      .filter((name): name is string => typeof name === "string" && name.toLowerCase().includes(needle))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 50);
  }

  async branchExists(repository: string, branch: string): Promise<boolean> {
    const ref = branch.split("/").map(encodeURIComponent).join("/");
    return this.#exists(`${this.#repo(repository)}/git/ref/heads/${ref}`);
  }

  async listOpenPullRequests(repository: string): Promise<PullRequest[]> {
    const pullRequests: PullRequest[] = [];
    let cursor: string | null = null;
    do {
      const data: { repository: { pullRequests: Connection<RawPullRequest> } | null } = await this.#graphql(
        OPEN_PULL_REQUESTS,
        { owner: this.#owner, name: repository, cursor },
      );
      const page: Connection<RawPullRequest> | undefined = data.repository?.pullRequests;
      if (page === undefined) throw new ProviderError(`No repository named ${repository}.`, 404, "/graphql");
      pullRequests.push(...page.nodes.map((node) => toPullRequest(node)));
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    return pullRequests;
  }

  async getPullRequest(repository: string, number: number): Promise<PullRequest | null> {
    const raw = await this.#pullRequest(repository, number);
    return raw === null ? null : toPullRequest(raw);
  }

  async listComments(repository: string, number: number): Promise<ReviewComment[]> {
    const { comments } = await this.#comments(repository, number, new Map());
    return comments.map((comment) => ({
      externalId: comment.id,
      author: comment.author,
      path: comment.inline?.path ?? null,
      line: comment.inline?.to ?? null,
      body: comment.body,
      postedAt: comment.createdAt,
    }));
  }

  async pullRequestDetail(repository: string, number: number): Promise<PullRequestDetail | null> {
    const raw = await this.#pullRequest(repository, number);
    if (raw === null) return null;

    const pullRequest = toPullRequest(raw);
    const unavailable: UnavailableSection[] = [];
    const optional = async <T>(section: DetailSection, load: () => Promise<T[]>): Promise<T[]> => {
      try {
        return await load();
      } catch (error) {
        if (error instanceof ProviderError && (error.isForbidden || error.isUnauthorized)) {
          if (!unavailable.some((entry) => entry.section === section)) {
            unavailable.push({ section, scopes: error.requiredScopes });
          }
          return [];
        }
        throw error;
      }
    };

    const pulls = `${this.#repo(repository)}/pulls/${number}`;
    const commit = `${this.#repo(repository)}/commits/${encodeURIComponent(pullRequest.head)}`;
    const [resolved, commits, builds, files] = await Promise.all([
      optional("comments", async () => [await this.#resolvedThreads(repository, number)]),
      optional("commits", () => this.#paginate<RawCommit>(`${pulls}/commits?per_page=100`)),
      optional("builds", async () => [await this.#builds(commit)]),
      optional("files", () => this.#paginate<RawFile>(`${pulls}/files?per_page=100`)),
    ]);
    const { checks, statuses } = builds[0] ?? { checks: [], statuses: [] };
    const comments = await optional("comments", async () => (await this.#comments(repository, number, resolved[0] ?? new Map())).comments);

    const participants = pullRequest.reviewers.map((reviewer) => ({
      user: reviewer.user,
      role: reviewer.verdict !== null || requested(raw, reviewer.user.ref) ? ("reviewer" as const) : ("participant" as const),
      verdict: reviewer.verdict,
      participatedAt: reviewer.updatedAt,
    }));

    return {
      pullRequest,
      description: raw.body ?? "",
      participants,
      comments,
      tasks: [],
      commits: commits.map((item) => ({
        hash: item.sha ?? "",
        message: item.commit?.message ?? "",
        author: item.commit?.author?.name ?? item.author?.login ?? "",
        date: item.commit?.author?.date ?? "",
      })),
      builds: [
        ...checks.map((check) => ({
          name: check.name ?? "",
          state: checkState(check),
          url: check.html_url ?? null,
          updatedAt: check.completed_at ?? check.started_at ?? null,
        })),
        ...latestStatuses(statuses).map((status) => ({
          name: status.context ?? "",
          state: statusState(status.state),
          url: status.target_url ?? null,
          updatedAt: status.updated_at ?? null,
        })),
      ],
      files: files.map((file) => toChangedFile(file)),
      unavailable,
    };
  }

  async submitReview(repository: string, number: number, submission: ReviewSubmission): Promise<SubmissionResult> {
    const pulls = `${this.#repo(repository)}/pulls/${number}`;
    const results: SubmissionResult["comments"] = submission.comments.map(() => ({ externalId: null, error: null }));
    const settle = (index: number, outcome: Promise<string>): Promise<void> =>
      outcome.then(
        (externalId) => void (results[index] = { externalId, error: null }),
        (error: unknown) => void (results[index] = { externalId: null, error: message(error) }),
      );

    const inline: number[] = [];
    const separate: Promise<void>[] = [];
    submission.comments.forEach((comment, index) => {
      if (comment.inReplyTo !== null) {
        separate.push(settle(index, this.#reply(repository, number, comment.inReplyTo, comment.body)));
      } else if (comment.path !== null && comment.line !== null) {
        inline.push(index);
      } else if (comment.path !== null) {
        separate.push(
          settle(index, this.#post<{ id?: number }>(`${pulls}/comments`, {
            body: comment.body,
            commit_id: submission.head,
            path: comment.path,
            subject_type: "file",
          }).then((created) => `c${created.id ?? ""}`)),
        );
      } else {
        separate.push(
          settle(index, this.#post<{ id?: number }>(`${this.#repo(repository)}/issues/${number}/comments`, { body: comment.body })
            .then((created) => `i${created.id ?? ""}`)),
        );
      }
    });

    let verdictError: string | null = null;
    const event = submission.verdict === "approved" ? "APPROVE" : submission.verdict === "changes_requested" ? "REQUEST_CHANGES" : "COMMENT";
    if (inline.length > 0 || submission.verdict !== null) {
      const body: Record<string, unknown> = { commit_id: submission.head, event };
      if (submission.body !== null && submission.body !== "") body["body"] = submission.body;
      if (inline.length > 0) {
        body["comments"] = inline.map((index) => {
          const comment = submission.comments[index]!;
          return { path: comment.path, line: comment.line, side: "RIGHT", body: comment.body };
        });
      }

      try {
        const review = await this.#post<{ id?: number }>(`${pulls}/reviews`, body);
        const created = await this.#paginate<RawReviewComment>(`${pulls}/reviews/${review.id ?? ""}/comments?per_page=100`);
        const taken = new Set<number>();
        for (const index of inline) {
          const comment = submission.comments[index]!;
          const match = created.find(
            (item) => item.id !== undefined && !taken.has(item.id) && item.path === comment.path && item.body === comment.body,
          );
          if (match?.id !== undefined) taken.add(match.id);
          results[index] = match?.id === undefined
            ? { externalId: null, error: "posted, but the provider did not return its id" }
            : { externalId: `c${match.id}`, error: null };
        }
      } catch (error) {
        if (!(error instanceof ProviderError) || error.status !== 422 || inline.length === 0) {
          for (const index of inline) results[index] = { externalId: null, error: message(error) };
          if (submission.verdict !== null) verdictError = message(error);
        } else {
          for (const index of inline) {
            const comment = submission.comments[index]!;
            await settle(index, this.#post<{ id?: number }>(`${pulls}/comments`, {
              body: comment.body,
              commit_id: submission.head,
              path: comment.path,
              line: comment.line,
              side: "RIGHT",
            }).then((created) => `c${created.id ?? ""}`));
          }
          if (submission.verdict !== null) {
            const verdictBody: Record<string, unknown> = { commit_id: submission.head, event };
            if (submission.body !== null && submission.body !== "") verdictBody["body"] = submission.body;
            await this.#post(`${pulls}/reviews`, verdictBody).catch((cause: unknown) => {
              verdictError = message(cause);
            });
          }
        }
      }
    }

    await Promise.all(separate);
    return { comments: results, verdictError };
  }

  async resolveComment(repository: string, number: number, commentId: string): Promise<void> {
    if (!commentId.startsWith("c")) return;
    const threads = await this.#threads(repository, number);
    const thread = threads.find((item) => String(item.comments.nodes[0]?.databaseId ?? "") === commentId.slice(1));
    if (thread === undefined || thread.isResolved) return;
    await this.#graphql(RESOLVE_THREAD, { thread: thread.id });
  }

  async setVerdict(repository: string, number: number, verdict: Verdict | null): Promise<void> {
    const pulls = `${this.#repo(repository)}/pulls/${number}`;
    if (verdict === "approved") {
      await this.#post(`${pulls}/reviews`, { event: "APPROVE" });
      return;
    }
    if (verdict === "changes_requested") {
      throw new ProviderError("GitHub needs a review text to request changes.", 422, `${pulls}/reviews`);
    }

    const me = await this.currentIdentity();
    const reviews = await this.#paginate<RawReview>(`${pulls}/reviews?per_page=100`);
    const mine = reviews.filter(
      (review) => String(review.user?.id ?? "") === me.ref && (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED"),
    );
    const latest = mine[mine.length - 1];
    if (latest?.id === undefined) return;
    await this.#send("PUT", `${pulls}/reviews/${latest.id}/dismissals`, { message: "Withdrawn.", event: "DISMISS" });
  }

  async merge(repository: string, number: number, options: MergeOptions = {}): Promise<void> {
    const path = `${this.#repo(repository)}/pulls/${number}/merge`;
    const strategy = options.strategy ?? "merge_commit";
    if (strategy === "fast_forward") throw new ProviderError("GitHub has no fast-forward merge.", 400, path);

    const body: Record<string, unknown> = { merge_method: METHODS[strategy] };
    if (options.head !== undefined) body["sha"] = options.head;
    if (options.message !== undefined) body["commit_message"] = options.message;
    await this.#send("PUT", path, body);
  }

  async #reply(repository: string, number: number, target: string, text: string): Promise<string> {
    const id = target.slice(1);
    if (target.startsWith("c")) {
      const created = await this.#post<{ id?: number }>(`${this.#repo(repository)}/pulls/${number}/comments/${id}/replies`, { body: text });
      return `c${created.id ?? ""}`;
    }

    const quoted = await this.#quote(repository, number, target).catch(() => null);
    const body = `${quoted === null ? "" : `${quoted}\n\n`}${text}\n\n<!-- prr:reply-to ${target} -->`;
    const created = await this.#post<{ id?: number }>(`${this.#repo(repository)}/issues/${number}/comments`, { body });
    return `i${created.id ?? ""}`;
  }

  async #quote(repository: string, number: number, target: string): Promise<string | null> {
    const id = target.slice(1);
    const original = target.startsWith("i")
      ? await this.#get<{ body?: string | null; user?: RawUser }>(`${this.#repo(repository)}/issues/comments/${id}`)
      : await this.#get<{ body?: string | null; user?: RawUser }>(`${this.#repo(repository)}/pulls/${number}/reviews/${id}`);
    const first = stripMarker(original.body ?? "").split("\n").find((line) => line.trim() !== "" && !line.startsWith(">"));
    if (first === undefined) return null;
    const author = original.user?.login;
    return `> ${author === undefined ? "" : `@${author}: `}${first.trim()}`;
  }

  async #comments(
    repository: string,
    number: number,
    resolved: ReadonlyMap<string, boolean>,
  ): Promise<{ comments: DetailComment[] }> {
    const base = this.#repo(repository);
    const [general, inline, reviews] = await Promise.all([
      this.#paginate<RawIssueComment>(`${base}/issues/${number}/comments?per_page=100`),
      this.#paginate<RawReviewComment>(`${base}/pulls/${number}/comments?per_page=100`),
      this.#paginate<RawReview>(`${base}/pulls/${number}/reviews?per_page=100`),
    ]);

    const comments: DetailComment[] = [
      ...general.map((item) => {
        const body = item.body ?? "";
        const parent = REPLY_MARKER.exec(body)?.[1] ?? null;
        return {
          id: `i${item.id ?? ""}`,
          parentId: parent,
          author: toIdentity(item.user),
          body: stripMarker(body),
          createdAt: item.created_at ?? "",
          updatedAt: item.updated_at ?? null,
          inline: null,
          resolved: false,
        };
      }),
      ...inline.map((item) => {
        const id = `c${item.id ?? ""}`;
        const root = item.in_reply_to_id === undefined || item.in_reply_to_id === null;
        return {
          id,
          parentId: root ? null : `c${item.in_reply_to_id}`,
          author: toIdentity(item.user),
          body: item.body ?? "",
          createdAt: item.created_at ?? "",
          updatedAt: item.updated_at ?? null,
          inline: toAnchor(item),
          resolved: root && resolved.get(id) === true,
        };
      }),
      ...reviews
        .filter((review) => review.state !== "PENDING" && (review.body ?? "").trim() !== "")
        .map((review) => ({
          id: `r${review.id ?? ""}`,
          parentId: null,
          author: toIdentity(review.user),
          body: review.body ?? "",
          createdAt: review.submitted_at ?? "",
          updatedAt: null,
          inline: null,
          resolved: false,
        })),
    ];
    comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { comments };
  }

  async #builds(commit: string): Promise<{ checks: RawCheckRun[]; statuses: RawStatus[] }> {
    const refused: ProviderError[] = [];
    const readable = async <T>(load: () => Promise<T[]>): Promise<T[]> => {
      try {
        return await load();
      } catch (error) {
        if (error instanceof ProviderError && (error.isForbidden || error.isUnauthorized)) {
          refused.push(error);
          return [];
        }
        throw error;
      }
    };
    const [checks, statuses] = await Promise.all([
      readable(() => this.#paginate<RawCheckRun>(`${commit}/check-runs?per_page=100`, "check_runs")),
      readable(() => this.#paginate<RawStatus>(`${commit}/statuses?per_page=100`)),
    ]);
    if (refused.length === 2) {
      throw new ProviderError(refused[0]!.message, refused[0]!.status, refused[0]!.url, [...new Set(refused.flatMap((error) => error.requiredScopes))]);
    }
    return { checks, statuses };
  }

  async #resolvedThreads(repository: string, number: number): Promise<Map<string, boolean>> {
    const map = new Map<string, boolean>();
    for (const thread of await this.#threads(repository, number)) {
      const first = thread.comments.nodes[0]?.databaseId;
      if (first !== undefined && first !== null) map.set(`c${first}`, thread.isResolved);
    }
    return map;
  }

  async #threads(repository: string, number: number): Promise<RawThread[]> {
    const threads: RawThread[] = [];
    let cursor: string | null = null;
    do {
      const data: { repository: { pullRequest: { reviewThreads: Connection<RawThread> } | null } | null } = await this.#graphql(
        REVIEW_THREADS,
        { owner: this.#owner, name: repository, number, cursor },
      );
      const page: Connection<RawThread> | undefined = data.repository?.pullRequest?.reviewThreads;
      if (page === undefined) return threads;
      threads.push(...page.nodes);
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    return threads;
  }

  async #pullRequest(repository: string, number: number): Promise<(RawPullRequest & { body?: string | null }) | null> {
    const data = await this.#graphql<{ repository: { pullRequest: (RawPullRequest & { body?: string | null }) | null } | null }>(
      ONE_PULL_REQUEST,
      { owner: this.#owner, name: repository, number },
    );
    return data.repository?.pullRequest ?? null;
  }

  async #graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.#call("POST", "/graphql", { query, variables });
    const payload = (await response.json()) as { data?: T | null; errors?: { type?: string; message?: string }[] };
    const errors = payload.errors ?? [];
    const blocking = errors.filter((error) => error.type !== "NOT_FOUND");
    if (blocking.length > 0) {
      const forbidden = blocking.some((error) => error.type === "FORBIDDEN" || error.type === "INSUFFICIENT_SCOPES");
      throw new ProviderError(
        `GitHub GraphQL: ${blocking.map((error) => error.message ?? error.type ?? "error").join("; ")}`,
        forbidden ? 403 : 502,
        "/graphql",
      );
    }
    if (payload.data === undefined || payload.data === null) {
      throw new ProviderError("GitHub GraphQL returned no data.", 502, "/graphql");
    }
    return payload.data;
  }

  #repo(repository: string): string {
    return `/repos/${encodeURIComponent(this.#owner)}/${encodeURIComponent(repository)}`;
  }

  async #exists(path: string): Promise<boolean> {
    try {
      await this.#get(path);
      return true;
    } catch (error) {
      if (error instanceof ProviderError && error.isNotFound) return false;
      throw error;
    }
  }

  async #paginate<T>(path: string, key?: string): Promise<T[]> {
    const collected: T[] = [];
    let url: string | null = this.#url(path);
    while (url !== null) {
      const response = await this.#call("GET", url);
      const page = (await response.json()) as unknown;
      const values = key === undefined ? page : (page as Record<string, unknown>)[key];
      if (Array.isArray(values)) collected.push(...(values as T[]));
      url = nextLink(response.headers.get("link"));
    }
    return collected;
  }

  async #get<T>(path: string): Promise<T> {
    return (await (await this.#call("GET", path)).json()) as T;
  }

  async #post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return (await (await this.#call("POST", path, body)).json()) as T;
  }

  async #send(method: string, path: string, body?: Record<string, unknown>): Promise<void> {
    await this.#call(method, path, body);
  }

  async #call(method: string, path: string, body?: Record<string, unknown>): Promise<Response> {
    const url = this.#url(path);
    const response = await this.#fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.ok) return response;
    throw await failure(response, redact(url));
  }

  #url(path: string): string {
    return path.startsWith("http") ? path : `${this.#base}${path}`;
  }
}

type Connection<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] };

type RawUser = { id?: number; login?: string; name?: string | null; type?: string };

type RawActor = { __typename?: string; login?: string; databaseId?: number | null; name?: string | null } | null;

type RawPullRequest = {
  number?: number;
  title?: string;
  state?: string;
  isDraft?: boolean;
  isCrossRepository?: boolean;
  createdAt?: string;
  updatedAt?: string | null;
  url?: string;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  author?: RawActor;
  mergedBy?: RawActor | null;
  reviewRequests?: { nodes: { requestedReviewer?: RawActor }[] };
  reviews?: { nodes: { state?: string; submittedAt?: string | null; author?: RawActor }[] };
  comments?: { nodes: { createdAt?: string; author?: RawActor }[] };
};

type RawThread = { id: string; isResolved: boolean; comments: { nodes: { databaseId?: number | null }[] } };

type RawRepository = { allow_merge_commit?: boolean; allow_squash_merge?: boolean; allow_rebase_merge?: boolean };

type RawIssueComment = { id?: number; body?: string | null; user?: RawUser; created_at?: string; updated_at?: string | null };

type RawReviewComment = RawIssueComment & {
  path?: string;
  line?: number | null;
  original_line?: number | null;
  side?: string | null;
  subject_type?: string;
  in_reply_to_id?: number | null;
};

type RawReview = { id?: number; state?: string; body?: string | null; user?: RawUser; submitted_at?: string };

type RawCommit = { sha?: string; commit?: { message?: string; author?: { name?: string; date?: string } }; author?: RawUser | null };

type RawCheckRun = {
  name?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
};

type RawStatus = { context?: string; state?: string; target_url?: string | null; updated_at?: string };

type RawFile = { filename?: string; previous_filename?: string; status?: string; additions?: number; deletions?: number };

function isBot(raw: { __typename?: string; type?: string; login?: string } | null | undefined): boolean {
  return raw?.__typename === "Bot" || raw?.type === "Bot" || (raw?.login ?? "").endsWith("[bot]");
}

function toIdentity(raw: RawUser | undefined | null): Identity {
  const identity: Identity = { ref: raw?.id === undefined ? "" : String(raw.id), name: raw?.name ?? raw?.login ?? null };
  return isBot(raw) ? { ...identity, bot: true } : identity;
}

function actorIdentity(raw: RawActor | undefined): Identity {
  const ref = raw?.databaseId === undefined || raw.databaseId === null ? "" : String(raw.databaseId);
  const identity: Identity = { ref, name: raw?.name ?? raw?.login ?? null };
  return isBot(raw) ? { ...identity, bot: true } : identity;
}

function toPullRequest(raw: RawPullRequest): PullRequest {
  const author = actorIdentity(raw.author);
  return {
    number: raw.number ?? 0,
    title: raw.title ?? "",
    author,
    sourceBranch: raw.headRefName ?? "",
    targetBranch: raw.baseRefName ?? "",
    head: raw.headRefOid ?? "",
    url: raw.url ?? "",
    draft: raw.isDraft === true,
    fork: raw.isCrossRepository === true,
    state: toState(raw.state),
    createdAt: raw.createdAt ?? "",
    updatedAt: raw.updatedAt ?? null,
    reviewers: toReviewers(raw, author.ref),
    ...(raw.mergedBy == null ? {} : { closedBy: actorIdentity(raw.mergedBy) }),
  };
}

function toReviewers(raw: RawPullRequest, authorRef: string): Reviewer[] {
  const people = new Map<string, Reviewer>();
  const person = (actor: RawActor | undefined): Reviewer | null => {
    const user = actorIdentity(actor);
    if (user.ref === "" || user.bot === true || user.ref === authorRef) return null;
    const known = people.get(user.ref);
    if (known !== undefined) return known;
    const created: Reviewer = { user, verdict: null, updatedAt: null };
    people.set(user.ref, created);
    return created;
  };
  const touch = (reviewer: Reviewer, at: string | null | undefined): void => {
    if (typeof at === "string" && at !== "" && (reviewer.updatedAt === null || at > reviewer.updatedAt)) reviewer.updatedAt = at;
  };
  const author: { reviewer: Reviewer | null } = { reviewer: null };
  const byAuthor = (actor: RawActor | undefined, at: string | null | undefined): void => {
    const user = actorIdentity(actor);
    if (authorRef === "" || user.ref !== authorRef) return;
    author.reviewer ??= { user, verdict: null, updatedAt: null };
    touch(author.reviewer, at);
  };

  const reviews = [...(raw.reviews?.nodes ?? [])].sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
  for (const review of reviews) {
    if (review.state === "PENDING") continue;
    byAuthor(review.author, review.submittedAt);
    const reviewer = person(review.author);
    if (reviewer === null) continue;
    reviewer.requested = true;
    if (review.state === "APPROVED") reviewer.verdict = "approved";
    else if (review.state === "CHANGES_REQUESTED") reviewer.verdict = "changes_requested";
    else if (review.state === "DISMISSED") reviewer.verdict = null;
    touch(reviewer, review.submittedAt);
  }
  for (const comment of raw.comments?.nodes ?? []) {
    byAuthor(comment.author, comment.createdAt);
    const reviewer = person(comment.author);
    if (reviewer !== null) touch(reviewer, comment.createdAt);
  }
  for (const request of raw.reviewRequests?.nodes ?? []) {
    if (request.requestedReviewer?.__typename !== "User") continue;
    const reviewer = person(request.requestedReviewer);
    if (reviewer !== null) reviewer.requested = true;
  }
  return [...people.values(), ...(author.reviewer === null || author.reviewer.updatedAt === null ? [] : [author.reviewer])];
}

function requested(raw: RawPullRequest, ref: string): boolean {
  return (raw.reviewRequests?.nodes ?? []).some((request) => actorIdentity(request.requestedReviewer).ref === ref);
}

function toState(raw: string | undefined): PullRequestState {
  switch (raw) {
    case "MERGED":
      return "merged";
    case "CLOSED":
      return "closed";
    default:
      return "open";
  }
}

function toAnchor(raw: RawReviewComment): DetailComment["inline"] {
  if (raw.path === undefined) return null;
  const file = raw.subject_type === "file";
  const line = raw.line ?? raw.original_line ?? null;
  const left = raw.side === "LEFT";
  return {
    path: raw.path,
    from: file || !left ? null : line,
    to: file || left ? null : line,
    outdated: !file && (raw.line === null || raw.line === undefined),
  };
}

function checkState(raw: RawCheckRun): BuildState {
  if (raw.status !== "completed") return "in_progress";
  switch (raw.conclusion) {
    case "success":
    case "neutral":
    case "skipped":
      return "successful";
    case "cancelled":
    case "stale":
      return "stopped";
    default:
      return "failed";
  }
}

function statusState(raw: string | undefined): BuildState {
  switch (raw) {
    case "success":
      return "successful";
    case "failure":
    case "error":
      return "failed";
    default:
      return "in_progress";
  }
}

function latestStatuses(statuses: readonly RawStatus[]): RawStatus[] {
  const latest = new Map<string, RawStatus>();
  for (const status of statuses) {
    const key = status.context ?? "";
    const known = latest.get(key);
    if (known === undefined || (status.updated_at ?? "") > (known.updated_at ?? "")) latest.set(key, status);
  }
  return [...latest.values()];
}

function toChangedFile(raw: RawFile): ChangedFile {
  const status = raw.status === "added" || raw.status === "removed" || raw.status === "renamed" ? raw.status : "modified";
  return {
    path: raw.filename ?? "",
    oldPath: status === "renamed" ? (raw.previous_filename ?? null) : null,
    status,
    linesAdded: raw.additions ?? 0,
    linesRemoved: raw.deletions ?? 0,
  };
}

function stripMarker(body: string): string {
  return body.replace(REPLY_MARKER, "");
}

function credentialType(token: string): string | null {
  if (token.startsWith("github_pat_")) return "fine-grained";
  if (token.startsWith("ghp_")) return "classic";
  if (token.startsWith("gho_")) return "oauth";
  if (token.startsWith("ghu_") || token.startsWith("ghs_")) return "app";
  return null;
}

function nextLink(header: string | null): string | null {
  if (header === null) return null;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (match !== null) return match[1]!;
  }
  return null;
}

async function failure(response: Response, url: string): Promise<ProviderError> {
  const scopes = [
    ...(response.headers.get("x-accepted-github-permissions") ?? "").split(/[;,]/),
    ...(response.headers.get("x-accepted-oauth-scopes") ?? "").split(","),
  ]
    .map((scope) => scope.trim())
    .filter((scope) => scope !== "");

  let detail = "";
  try {
    const body = (await response.json()) as { message?: string };
    if (typeof body.message === "string") detail = body.message;
  } catch {
    detail = "";
  }

  if ((response.status === 403 || response.status === 429) && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"))) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const until = Number.isFinite(reset) && reset > 0 ? ` until ${new Date(reset * 1000).toISOString()}` : "";
    return new ProviderError(`GitHub rate limit reached${until}.`, 429, url);
  }
  if (response.status === 403 && response.headers.has("x-github-sso")) {
    return new ProviderError("The token must be authorized for this organization's single sign-on (SSO) on GitHub.", 403, url, scopes);
  }

  const suffix = detail === "" ? "" : `: ${detail}`;
  return new ProviderError(`${response.status} ${response.statusText}${suffix} for ${url}`, response.status, url, scopes);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redact(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
}
