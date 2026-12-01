import type { MergeStrategy } from "../rules/catalog.ts";

export type ProviderKind = "bitbucket" | "github";

export type Verdict = "approved" | "changes_requested";

export type PullRequestState = "open" | "merged" | "closed";

export type Identity = {
  ref: string;
  name: string | null;
};

export type Reviewer = {
  user: Identity;
  verdict: Verdict | null;
  updatedAt: string | null;
};

export type PullRequest = {
  number: number;
  title: string;
  author: Identity;
  sourceBranch: string;
  targetBranch: string;
  head: string;
  url: string;
  draft: boolean;
  state: PullRequestState;
  createdAt: string;
  updatedAt: string | null;
  reviewers: Reviewer[];
};

export type ReviewComment = {
  externalId: string;
  author: Identity;
  path: string | null;
  line: number | null;
  body: string;
  postedAt: string;
};

export type MergeOptions = {
  strategy?: MergeStrategy;
  message?: string;
};

export type Credentials = {
  username: string;
  token: string;
};

export type ProviderOptions = {
  host: string;
  gitHost?: string;
  workspace: string;
  token: string;
  fetch?: typeof globalThis.fetch;
};

export type RemoteRepository = { name: string; fullName: string };

export type Capabilities = {
  scopes: string[];
  credentialType: string | null;
  identity: Identity | null;
  identityReason: string | null;
};

export interface Provider {
  readonly kind: ProviderKind;
  cloneUrl(repository: string): string;
  gitCredentials(): Credentials;
  currentIdentity(): Promise<Identity>;
  capabilities(): Promise<Capabilities>;
  repositoryExists(repository: string): Promise<boolean>;
  listRepositories(): Promise<RemoteRepository[]>;
  searchBranches(repository: string, query: string): Promise<string[]>;
  branchExists(repository: string, branch: string): Promise<boolean>;
  listOpenPullRequests(repository: string): Promise<PullRequest[]>;
  getPullRequest(repository: string, number: number): Promise<PullRequest | null>;
  listComments(repository: string, number: number): Promise<ReviewComment[]>;
  setVerdict(repository: string, number: number, verdict: Verdict | null): Promise<void>;
  merge(repository: string, number: number, options?: MergeOptions): Promise<void>;
}

export class ProviderError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.url = url;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}
