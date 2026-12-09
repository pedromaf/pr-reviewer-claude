import type { MergeStrategy } from "../rules/catalog.ts";

export type ProviderKind = "bitbucket" | "github";

export type Verdict = "approved" | "changes_requested";

export type PullRequestState = "open" | "merged" | "closed";

export type Identity = {
  ref: string;
  name: string | null;
  bot?: boolean;
};

export type Reviewer = {
  user: Identity;
  verdict: Verdict | null;
  updatedAt: string | null;
  requested?: true;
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
  fork: boolean;
  state: PullRequestState;
  createdAt: string;
  updatedAt: string | null;
  reviewers: Reviewer[];
  closedBy?: Identity;
};

export type ReviewComment = {
  externalId: string;
  author: Identity;
  path: string | null;
  line: number | null;
  body: string;
  postedAt: string;
};

export type Participant = {
  user: Identity;
  role: "reviewer" | "participant";
  verdict: Verdict | null;
  participatedAt: string | null;
};

export type InlineAnchor = {
  path: string;
  from: number | null;
  to: number | null;
  outdated: boolean;
};

export type DetailComment = {
  id: string;
  parentId: string | null;
  author: Identity;
  body: string;
  createdAt: string;
  updatedAt: string | null;
  inline: InlineAnchor | null;
  resolved: boolean;
};

export type BuildState = "successful" | "failed" | "in_progress" | "stopped";

export type BuildStatus = {
  name: string;
  state: BuildState;
  url: string | null;
  updatedAt: string | null;
};

export type Task = {
  id: string;
  body: string;
  resolved: boolean;
  author: Identity;
};

export type Commit = {
  hash: string;
  message: string;
  author: string;
  date: string;
};

export type ChangedFile = {
  path: string;
  oldPath: string | null;
  status: "added" | "removed" | "modified" | "renamed";
  linesAdded: number;
  linesRemoved: number;
};

export type DetailSection = "comments" | "tasks" | "commits" | "builds" | "files";

export type UnavailableSection = {
  section: DetailSection;
  scopes: string[];
};

export type PullRequestDetail = {
  pullRequest: PullRequest;
  description: string;
  participants: Participant[];
  comments: DetailComment[];
  tasks: Task[];
  commits: Commit[];
  builds: BuildStatus[];
  files: ChangedFile[];
  unavailable: UnavailableSection[];
};

export type MergeOptions = {
  strategy?: MergeStrategy;
  message?: string;
  head?: string;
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
  pullRequestDetail(repository: string, number: number): Promise<PullRequestDetail | null>;
  setVerdict(repository: string, number: number, verdict: Verdict | null): Promise<void>;
  merge(repository: string, number: number, options?: MergeOptions): Promise<void>;
  readonly features: ProviderFeatures;
  allowedMergeStrategies?(repository: string): Promise<MergeStrategy[] | null>;
  submitReview(repository: string, number: number, submission: ReviewSubmission): Promise<SubmissionResult>;
  resolveComment?(repository: string, number: number, commentId: string): Promise<void>;
}

export type ProviderFeatures = {
  inlineOutsideDiff: boolean;
  requestChangesBody: boolean;
  tasks: boolean;
  mergeStrategies: readonly MergeStrategy[];
};

export const PROVIDER_FEATURES: Record<ProviderKind, ProviderFeatures> = {
  bitbucket: {
    inlineOutsideDiff: true,
    requestChangesBody: false,
    tasks: true,
    mergeStrategies: ["merge_commit", "squash", "fast_forward"],
  },
  github: {
    inlineOutsideDiff: false,
    requestChangesBody: true,
    tasks: false,
    mergeStrategies: ["merge_commit", "squash", "rebase"],
  },
};

export type ReviewSubmission = {
  head: string;
  comments: { path: string | null; line: number | null; body: string; inReplyTo: string | null }[];
  verdict: Verdict | null;
  body: string | null;
};

export type SubmissionResult = {
  comments: { externalId: string | null; error: string | null }[];
  verdictError: string | null;
};

export class ProviderError extends Error {
  readonly status: number;
  readonly url: string;
  readonly requiredScopes: string[];

  constructor(message: string, status: number, url: string, requiredScopes: string[] = []) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.url = url;
    this.requiredScopes = requiredScopes;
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
