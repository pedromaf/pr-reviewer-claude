import {
  PROVIDER_FEATURES,
  ProviderError,
  type BuildState,
  type ChangedFile,
  type Credentials,
  type DetailComment,
  type DetailSection,
  type Identity,
  type ProviderFeatures,
  type PullRequestDetail,
  type ReviewSubmission,
  type SubmissionResult,
  type UnavailableSection,
  type MergeOptions,
  type Provider,
  type ProviderOptions,
  type PullRequest,
  type PullRequestState,
  type Capabilities,
  type RemoteRepository,
  type ReviewComment,
  type Reviewer,
  type Verdict,
} from "./types.ts";

const PULL_REQUEST_FIELDS = [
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
  "values.source.repository.full_name",
  "values.destination.branch.name",
  "values.destination.repository.full_name",
  "values.links.html.href",
  "values.participants.user.account_id",
  "values.participants.user.display_name",
  "values.participants.state",
  "values.participants.participated_on",
  "values.participants.role",
  "values.reviewers.account_id",
  "values.reviewers.display_name",
  "next",
].join(",");

const COMMENT_FIELDS = [
  "values.id",
  "values.content.raw",
  "values.created_on",
  "values.deleted",
  "values.user.account_id",
  "values.user.display_name",
  "values.inline.path",
  "values.inline.to",
  "next",
].join(",");

export class BitbucketProvider implements Provider {
  readonly kind = "bitbucket" as const;

  readonly features: ProviderFeatures = PROVIDER_FEATURES.bitbucket;

  readonly #base: string;
  readonly #gitHost: string;
  readonly #workspace: string;
  readonly #token: string;
  readonly #authorization: string;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: ProviderOptions) {
    this.#base = `https://${options.host}/2.0`;
    this.#gitHost = options.gitHost ?? options.host.replace(/^api\./, "");
    this.#workspace = options.workspace;
    this.#token = options.token;
    this.#authorization = `Bearer ${options.token}`;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  cloneUrl(repository: string): string {
    return `https://${this.#gitHost}/${this.#workspace}/${repository}.git`;
  }

  gitCredentials(): Credentials {
    return { username: "x-token-auth", token: this.#token };
  }

  async currentIdentity(): Promise<Identity> {
    const user = await this.#get<{ account_id?: string; display_name?: string }>("/user");
    if (typeof user.account_id !== "string" || user.account_id === "") {
      throw new ProviderError("The provider did not return an account id.", 500, "/user");
    }
    return { ref: user.account_id, name: user.display_name ?? null };
  }

  async repositoryExists(repository: string): Promise<boolean> {
    return this.#exists(`/repositories/${this.#workspace}/${repository}`);
  }

  async capabilities(): Promise<Capabilities> {
    const probe = await this.#fetch(this.#url(`/repositories/${this.#workspace}?pagelen=1`), {
      headers: { Authorization: this.#authorization, Accept: "application/json" },
    });

    const scopes = (probe.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim())
      .filter((scope) => scope !== "");

    let identity: Identity | null = null;
    let identityReason: string | null = null;

    try {
      identity = await this.currentIdentity();
    } catch (error) {
      identityReason =
        error instanceof ProviderError && error.isForbidden
          ? "the token has no account scope"
          : error instanceof Error
            ? error.message
            : String(error);
    }

    return {
      scopes,
      credentialType: probe.headers.get("x-credential-type"),
      identity,
      identityReason,
    };
  }

  async listRepositories(): Promise<RemoteRepository[]> {
    const path = `/repositories/${this.#workspace}?pagelen=100&fields=${encodeURIComponent("values.slug,values.full_name,next")}&sort=slug`;
    const values = await this.#paginate<{ slug?: string; full_name?: string }>(path);

    return values
      .filter((value) => typeof value.slug === "string" && value.slug !== "")
      .map((value) => ({ name: value.slug as string, fullName: value.full_name ?? (value.slug as string) }));
  }

  async searchBranches(repository: string, query: string): Promise<string[]> {
    const trimmed = query.trim();
    const filter = trimmed === "" ? "" : `&q=${encodeURIComponent(`name~"${trimmed.replaceAll('"', "")}"`)}`;
    const path =
      `/repositories/${this.#workspace}/${repository}/refs/branches` +
      `?pagelen=50&fields=${encodeURIComponent("values.name")}&sort=name${filter}`;

    const values = await this.#paginate<{ name?: string }>(path);
    return values.map((value) => value.name).filter((name): name is string => typeof name === "string");
  }

  async branchExists(repository: string, branch: string): Promise<boolean> {
    const path = `/repositories/${this.#workspace}/${repository}/refs/branches/${encodeURIComponent(branch)}`;
    return this.#exists(path);
  }

  async listOpenPullRequests(repository: string): Promise<PullRequest[]> {
    const path =
      `/repositories/${this.#workspace}/${repository}/pullrequests` +
      `?state=OPEN&pagelen=50&fields=${encodeURIComponent(PULL_REQUEST_FIELDS)}`;

    const values = await this.#paginate<RawPullRequest>(path);
    return values.map((value) => toPullRequest(value));
  }

  async getPullRequest(repository: string, number: number): Promise<PullRequest | null> {
    const fields = `${PULL_REQUEST_FIELDS.replaceAll("values.", "").replace(",next", "")},closed_by.account_id,closed_by.display_name`;
    const path =
      `/repositories/${this.#workspace}/${repository}/pullrequests/${number}` +
      `?fields=${encodeURIComponent(fields)}`;

    try {
      return toPullRequest(await this.#get<RawPullRequest>(path));
    } catch (error) {
      if (error instanceof ProviderError && error.isNotFound) return null;
      throw error;
    }
  }

  async listComments(repository: string, number: number): Promise<ReviewComment[]> {
    const path =
      `/repositories/${this.#workspace}/${repository}/pullrequests/${number}/comments` +
      `?pagelen=100&fields=${encodeURIComponent(COMMENT_FIELDS)}`;

    const values = await this.#paginate<RawComment>(path);
    return values.filter((value) => value.deleted !== true).map((value) => toComment(value));
  }

  async pullRequestDetail(repository: string, number: number): Promise<PullRequestDetail | null> {
    const base = `/repositories/${this.#workspace}/${repository}/pullrequests/${number}`;

    let raw: RawPullRequestDetail;
    try {
      raw = await this.#get<RawPullRequestDetail>(base);
    } catch (error) {
      if (error instanceof ProviderError && error.isNotFound) return null;
      throw error;
    }

    const unavailable: UnavailableSection[] = [];
    const optional = async <T>(section: DetailSection, path: string): Promise<T[]> => {
      try {
        return await this.#paginate<T>(path);
      } catch (error) {
        if (error instanceof ProviderError && (error.isForbidden || error.isUnauthorized)) {
          unavailable.push({ section, scopes: error.requiredScopes });
          return [];
        }
        throw error;
      }
    };

    const [comments, tasks, commits, builds, files] = await Promise.all([
      optional<RawDetailComment>("comments", `${base}/comments?pagelen=100`),
      optional<RawTask>("tasks", `${base}/tasks?pagelen=100`),
      optional<RawCommit>("commits", `${base}/commits?pagelen=100`),
      optional<RawStatus>("builds", `${base}/statuses?pagelen=100`),
      optional<RawDiffStat>("files", `${base}/diffstat?pagelen=500`),
    ]);

    const known = new Map<string, string>();
    for (const user of [
      raw.author,
      ...(raw.participants ?? []).map((participant) => participant.user),
      ...comments.map((comment) => comment.user),
      ...tasks.map((task) => task.creator),
    ]) {
      if (user?.account_id !== undefined && user.display_name !== undefined) {
        known.set(user.account_id, user.display_name);
      }
    }

    const description = raw.description ?? raw.summary?.raw ?? "";
    const visible = comments.filter((comment) => comment.deleted !== true);
    const texts = [description, ...visible.map((comment) => comment.content?.raw ?? ""), ...tasks.map((task) => task.content?.raw ?? "")];
    await this.#resolveMentions(texts, known);
    const named = (text: string): string => replaceMentions(text, known);

    return {
      pullRequest: toPullRequest(raw),
      description: named(description),
      participants: (raw.participants ?? []).map((participant) => ({
        user: toIdentity(participant.user),
        role: participant.role === "REVIEWER" ? "reviewer" : "participant",
        verdict: toVerdict(participant.state),
        participatedAt: participant.participated_on ?? null,
      })),
      comments: visible.map((comment) => {
        const mapped = toDetailComment(comment);
        return { ...mapped, body: named(mapped.body) };
      }),
      tasks: tasks.map((task) => ({
        id: String(task.id ?? ""),
        body: named(task.content?.raw ?? ""),
        resolved: task.state === "RESOLVED",
        author: toIdentity(task.creator),
      })),
      commits: commits.map((commit) => ({
        hash: commit.hash ?? "",
        message: commit.message ?? "",
        author: commit.author?.user?.display_name ?? authorName(commit.author?.raw),
        date: commit.date ?? "",
      })),
      builds: builds.map((status) => ({
        name: status.name ?? status.key ?? "",
        state: toBuildState(status.state),
        url: status.url ?? null,
        updatedAt: status.updated_on ?? null,
      })),
      files: files.map((file) => toChangedFile(file)),
      unavailable,
    };
  }

  async #resolveMentions(texts: readonly string[], known: Map<string, string>): Promise<void> {
    const unknown = new Set<string>();
    for (const text of texts) {
      for (const match of text.matchAll(MENTION)) {
        if (!known.has(match[1]!)) unknown.add(match[1]!);
      }
    }

    await Promise.all(
      [...unknown].map(async (accountId) => {
        try {
          const user = await this.#get<RawUser>(`/users/${encodeURIComponent(accountId)}`);
          if (user.display_name !== undefined) known.set(accountId, user.display_name);
        } catch {
          return;
        }
      }),
    );
  }

  async submitReview(repository: string, number: number, submission: ReviewSubmission): Promise<SubmissionResult> {
    const path = `/repositories/${this.#workspace}/${repository}/pullrequests/${number}/comments`;
    const comments: SubmissionResult["comments"] = [];
    for (const comment of submission.comments) {
      const body: Record<string, unknown> = { content: { raw: comment.body } };
      if (comment.inReplyTo !== null) {
        body["parent"] = { id: Number(comment.inReplyTo) };
      } else if (comment.path !== null) {
        body["inline"] = comment.line === null ? { path: comment.path } : { path: comment.path, to: comment.line };
      }
      try {
        const created = await this.#post<{ id?: number }>(path, body);
        comments.push({ externalId: created.id === undefined ? null : String(created.id), error: null });
      } catch (error) {
        comments.push({ externalId: null, error: error instanceof Error ? error.message : String(error) });
      }
    }

    let verdictError: string | null = null;
    if (submission.verdict !== null) {
      try {
        await this.setVerdict(repository, number, submission.verdict);
      } catch (error) {
        verdictError = error instanceof Error ? error.message : String(error);
      }
    }
    return { comments, verdictError };
  }

  async resolveComment(repository: string, number: number, commentId: string): Promise<void> {
    await this.#send("POST", `/repositories/${this.#workspace}/${repository}/pullrequests/${number}/comments/${commentId}/resolve`);
  }

  async setVerdict(repository: string, number: number, verdict: Verdict | null): Promise<void> {
    const base = `/repositories/${this.#workspace}/${repository}/pullrequests/${number}`;

    await this.#send("DELETE", `${base}/approve`, true);
    await this.#send("DELETE", `${base}/request-changes`, true);

    if (verdict === "approved") {
      await this.#send("POST", `${base}/approve`);
    } else if (verdict === "changes_requested") {
      await this.#send("POST", `${base}/request-changes`);
    }
  }

  async merge(repository: string, number: number, options: MergeOptions = {}): Promise<void> {
    const path = `/repositories/${this.#workspace}/${repository}/pullrequests/${number}/merge`;
    const body: Record<string, unknown> = { merge_strategy: options.strategy ?? "merge_commit" };
    if (options.message !== undefined) body["message"] = options.message;

    await this.#send("POST", path, false, body);
  }

  async #send(
    method: string,
    path: string,
    tolerateMissing = false,
    body?: Record<string, unknown>,
  ): Promise<void> {
    const url = this.#url(path);
    const response = await this.#fetch(url, {
      method,
      headers: {
        Authorization: this.#authorization,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    if (response.ok) return;
    if (tolerateMissing && (response.status === 404 || response.status === 409)) return;

    throw new ProviderError(
      `${response.status} ${response.statusText} for ${redact(url)}`,
      response.status,
      redact(url),
    );
  }

  async #post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const url = this.#url(path);
    const response = await this.#fetch(url, {
      method: "POST",
      headers: { Authorization: this.#authorization, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new ProviderError(`${response.status} ${response.statusText} for ${redact(url)}`, response.status, redact(url), await requiredScopes(response));
    }
    return (await response.json()) as T;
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

  async #paginate<T>(path: string): Promise<T[]> {
    const collected: T[] = [];
    let url: string | undefined = this.#url(path);

    while (url !== undefined) {
      const page: { values?: T[]; next?: string } = await this.#request(url);
      collected.push(...(page.values ?? []));
      url = typeof page.next === "string" && page.next !== "" ? page.next : undefined;
    }

    return collected;
  }

  async #get<T>(path: string): Promise<T> {
    return this.#request<T>(this.#url(path));
  }

  async #request<T>(url: string): Promise<T> {
    const response = await this.#fetch(url, {
      headers: { Authorization: this.#authorization, Accept: "application/json" },
    });

    if (!response.ok) {
      throw new ProviderError(
        `${response.status} ${response.statusText} for ${redact(url)}`,
        response.status,
        redact(url),
        await requiredScopes(response),
      );
    }

    return (await response.json()) as T;
  }

  #url(path: string): string {
    return path.startsWith("http") ? path : `${this.#base}${path}`;
  }
}

type RawUser = { account_id?: string; display_name?: string };

type RawParticipant = {
  user?: RawUser;
  state?: string | null;
  participated_on?: string | null;
  role?: string;
};

type RawPullRequest = {
  id?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  created_on?: string;
  updated_on?: string | null;
  author?: RawUser;
  source?: { branch?: { name?: string }; commit?: { hash?: string }; repository?: { full_name?: string } };
  destination?: { branch?: { name?: string }; repository?: { full_name?: string } };
  links?: { html?: { href?: string } };
  participants?: RawParticipant[];
  reviewers?: RawUser[];
  closed_by?: RawUser | null;
};

type RawPullRequestDetail = Omit<RawPullRequest, "participants"> & {
  description?: string;
  summary?: { raw?: string };
  participants?: (RawParticipant & { role?: string })[];
};

type RawDetailComment = {
  id?: number;
  deleted?: boolean;
  content?: { raw?: string };
  created_on?: string;
  updated_on?: string | null;
  user?: RawUser;
  parent?: { id?: number };
  inline?: { path?: string; from?: number | null; to?: number | null; outdated?: boolean };
  resolution?: unknown;
};

type RawTask = {
  id?: number;
  content?: { raw?: string };
  state?: string;
  creator?: RawUser;
};

type RawCommit = {
  hash?: string;
  message?: string;
  date?: string;
  author?: { raw?: string; user?: RawUser };
};

type RawStatus = {
  key?: string;
  name?: string;
  state?: string;
  url?: string;
  updated_on?: string;
};

type RawDiffStat = {
  status?: string;
  lines_added?: number;
  lines_removed?: number;
  old?: { path?: string } | null;
  new?: { path?: string } | null;
};

type RawComment = {
  id?: number;
  deleted?: boolean;
  content?: { raw?: string };
  created_on?: string;
  user?: RawUser;
  inline?: { path?: string; to?: number | null };
};

function toPullRequest(raw: RawPullRequest): PullRequest {
  return {
    number: raw.id ?? 0,
    title: raw.title ?? "",
    author: toIdentity(raw.author),
    sourceBranch: raw.source?.branch?.name ?? "",
    targetBranch: raw.destination?.branch?.name ?? "",
    head: raw.source?.commit?.hash ?? "",
    url: raw.links?.html?.href ?? "",
    draft: raw.draft === true,
    fork: isFork(raw),
    state: toState(raw.state),
    createdAt: raw.created_on ?? "",
    updatedAt: raw.updated_on ?? null,
    reviewers: toReviewers(raw),
    ...(raw.closed_by == null ? {} : { closedBy: toIdentity(raw.closed_by) }),
  };
}

function toReviewers(raw: RawPullRequest): Reviewer[] {
  const marked = new Set((raw.reviewers ?? []).map((user) => toIdentity(user).ref).filter((ref) => ref !== ""));
  const reviewers = (raw.participants ?? []).map((participant) => toReviewer(participant, marked));
  const listed = new Set(reviewers.map((reviewer) => reviewer.user.ref));
  for (const user of raw.reviewers ?? []) {
    const identity = toIdentity(user);
    if (identity.ref === "" || listed.has(identity.ref)) continue;
    reviewers.push({ user: identity, verdict: null, updatedAt: null, requested: true });
  }
  return reviewers;
}

function isFork(raw: RawPullRequest): boolean {
  const source = raw.source?.repository?.full_name;
  const destination = raw.destination?.repository?.full_name;
  return source !== undefined && destination !== undefined && source.toLowerCase() !== destination.toLowerCase();
}

function toReviewer(raw: RawParticipant, marked: ReadonlySet<string>): Reviewer {
  const user = toIdentity(raw.user);
  return {
    user,
    verdict: toVerdict(raw.state),
    updatedAt: raw.participated_on ?? null,
    ...(raw.role === "REVIEWER" || marked.has(user.ref) ? { requested: true as const } : {}),
  };
}

function toComment(raw: RawComment): ReviewComment {
  const line = raw.inline?.to;
  return {
    externalId: String(raw.id ?? ""),
    author: toIdentity(raw.user),
    path: raw.inline?.path ?? null,
    line: typeof line === "number" ? line : null,
    body: raw.content?.raw ?? "",
    postedAt: raw.created_on ?? "",
  };
}

function toDetailComment(raw: RawDetailComment): DetailComment {
  const inline = raw.inline;
  return {
    id: String(raw.id ?? ""),
    parentId: raw.parent?.id === undefined ? null : String(raw.parent.id),
    author: toIdentity(raw.user),
    body: raw.content?.raw ?? "",
    createdAt: raw.created_on ?? "",
    updatedAt: raw.updated_on ?? null,
    inline:
      inline?.path === undefined
        ? null
        : {
            path: inline.path,
            from: typeof inline.from === "number" ? inline.from : null,
            to: typeof inline.to === "number" ? inline.to : null,
            outdated: inline.outdated === true,
          },
    resolved: raw.resolution !== undefined && raw.resolution !== null,
  };
}

function toBuildState(raw: string | undefined): BuildState {
  switch (raw) {
    case "SUCCESSFUL":
      return "successful";
    case "FAILED":
      return "failed";
    case "STOPPED":
      return "stopped";
    default:
      return "in_progress";
  }
}

function toChangedFile(raw: RawDiffStat): ChangedFile {
  const status =
    raw.status === "added" || raw.status === "removed" || raw.status === "renamed" ? raw.status : "modified";
  const path = raw.new?.path ?? raw.old?.path ?? "";
  const oldPath = raw.old?.path ?? null;
  return {
    path,
    oldPath: status === "renamed" && oldPath !== path ? oldPath : null,
    status,
    linesAdded: raw.lines_added ?? 0,
    linesRemoved: raw.lines_removed ?? 0,
  };
}

function authorName(raw: string | undefined): string {
  if (raw === undefined) return "";
  const bracket = raw.indexOf("<");
  return (bracket < 0 ? raw : raw.slice(0, bracket)).trim();
}

function toIdentity(raw: RawUser | undefined): Identity {
  return { ref: raw?.account_id ?? "", name: raw?.display_name ?? null };
}

function toState(raw: string | undefined): PullRequestState {
  switch (raw) {
    case "MERGED":
      return "merged";
    case "DECLINED":
    case "SUPERSEDED":
      return "closed";
    default:
      return "open";
  }
}

function toVerdict(raw: string | null | undefined): Verdict | null {
  switch (raw) {
    case "approved":
      return "approved";
    case "changes_requested":
      return "changes_requested";
    default:
      return null;
  }
}

const MENTION = /@\{([^{}\s]+)\}/g;

export function replaceMentions(text: string, known: ReadonlyMap<string, string>, unknown = "…"): string {
  return text.replace(MENTION, (_match, accountId: string) => `@${known.get(accountId) ?? unknown}`);
}

async function requiredScopes(response: Response): Promise<string[]> {
  if (response.status !== 401 && response.status !== 403) return [];
  try {
    const body = (await response.json()) as { error?: { detail?: { required?: unknown } } };
    const required = body.error?.detail?.required;
    return Array.isArray(required) ? required.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    return [];
  }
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
