import { failureText } from "../../src/shared/failures.ts";
import { storedLocale } from "./i18n.ts";

export type QueueState =
  | "mine"
  | "stacked"
  | "not_requested"
  | "blocked_draft"
  | "blocked_conflict"
  | "awaiting_author"
  | "ready_to_merge"
  | "other_reviewer"
  | "awaiting_review";

export type WaitingOn = "me" | "author" | "other_reviewer" | "base_pull_request";

export type ActionName =
  | "approve"
  | "request_changes"
  | "clear_verdict"
  | "merge"
  | "sync_with_base";

export type GateReason =
  | "draft_not_reviewed"
  | "own_pull_request"
  | "draft_not_merged"
  | "conflict"
  | "merge_check_pending"
  | "approve_first"
  | "needs_approvals"
  | "sync_off"
  | "draft_left_alone"
  | "fork_not_synced"
  | "conflict_is_authors"
  | "other_target"
  | "up_to_date"
  | "unknown_action";

export type Gate = { allowed: boolean; reason: GateReason | null; values: Record<string, string | number> | null };

export type Classification = {
  state: QueueState;
  waitingOn: WaitingOn;
  rule: string;
  detail: Record<string, string> | null;
};

export type Reviewer = {
  userRef: string;
  name: string | null;
  verdict: "approved" | "changes_requested" | null;
};

export type QueueItem = {
  repositoryId: number;
  repository: string;
  connectionLabel: string;
  number: number;
  title: string;
  author: string;
  url: string;
  head: string;
  draft: boolean;
  fork: boolean;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string;
  reviewers: Reviewer[];
  conflict: "clean" | "conflict" | "unknown" | null;
  commitsBehind: number | null;
  checkedAt: string | null;
  openComments: number;
  approvals: number;
  policies: Policies;
  classification: Classification;
  needsYou: boolean;
  actions: Record<ActionName, Gate>;
};

export type PollerStatus = {
  running: boolean;
  busy: boolean;
  focus: number | null;
  intervalMs: number;
  lastRunAt: string | null;
  lastError: string | null;
};

export type Connection = {
  id: number;
  provider: "bitbucket" | "github";
  host: string;
  workspace: string;
  label: string;
  identityRef: string;
  identityName: string | null;
  tokenHint: string;
  tokenSetAt: string;
};

export type MergeStrategy = "merge_commit" | "squash" | "fast_forward" | "rebase";

export type ProviderFeatures = {
  inlineOutsideDiff: boolean;
  requestChangesBody: boolean;
  tasks: boolean;
  mergeStrategies: MergeStrategy[];
};

export type Policies = {
  targetBranch: string | null;
  maxReviewers: number;
  reviewCounts: "verdict" | "verdict_or_comment";
  minApprovals: number;
  mergeStrategy: MergeStrategy;
  mergeAfterApproval: boolean;
  baseSync: "off" | "single" | "batch";
};

export type Repository = {
  id: number;
  connectionId: number;
  provider: "bitbucket" | "github";
  name: string;
  active: boolean;
  autonomous: boolean;
  policies: Policies;
};

export type UsageTokens = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  costUsd: number;
};

export type UsageAgent = "reviewer" | "author";

export type AccountLimit = { kind: string; group: string; percent: number; resetsAt: string | null };

export type AccountUsage = { checkedAt: string; limits: AccountLimit[]; error: string | null };

export type UsageWindow = {
  kind: "five_hour" | "seven_day";
  start: string;
  resetsAt: string | null;
  totals: UsageTokens & { runs: number };
  byModel: (UsageTokens & { model: string })[];
  byAgent: (UsageTokens & { agent: UsageAgent; runs: number })[];
  byPullRequest: (UsageTokens & { agent: UsageAgent; repository: string; number: number; lastAt: string })[];
};

export type NoticeLine = {
  key: string;
  repositoryId: number;
  repository: string;
  number: number;
  title: string;
  url: string;
  message: "noticeChangesRequested" | "noticeConflict" | "noticeReviewRequested" | "noticeChangesSent";
  sentAt: string | null;
};

export type Notice = {
  person: string;
  lines: NoticeLine[];
};

export type ActivityEvent = {
  id: number;
  repositoryId: number;
  repository: string;
  number: number | null;
  type: string;
  at: string;
  detail: string | null;
  actor: string | null;
  actorName: string | null;
  title: string | null;
  author: string | null;
  url: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
};

export type Participant = { ref: string; name: string | null };

export type RemoteRepository = { name: string; fullName: string; added: boolean };

export type Capabilities = {
  scopes: string[];
  credentialType: string | null;
  identity: { ref: string; name: string | null } | null;
  identityReason: string | null;
};

export type AppSettings = {
  pollIntervalSeconds: number;
  limits: { pollIntervalSeconds: { min: number; max: number } };
};

export type PolicyKey =
  | "target_branch"
  | "only_when_requested"
  | "max_reviewers"
  | "review_counts"
  | "min_approvals"
  | "merge_strategy"
  | "merge_after_approval"
  | "base_sync"
  | "author_quiet_minutes";

export type PolicyValue = boolean | number | string;

export type PolicySpec = {
  key: PolicyKey;
  type: "filter" | "gate";
  kind: "boolean" | "integer" | "choice" | "branch";
  initial: PolicyValue;
  min?: number;
  max?: number;
  choices?: string[];
};

export type PolicySetting = {
  id: number;
  key: PolicyKey;
  repositoryId: number;
  value: PolicyValue;
};

export type Instruction = {
  id: number;
  repositoryId: number;
  body: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Rules = {
  catalog: PolicySpec[];
  policies: PolicySetting[];
  instructions: Instruction[];
};

export type Identity = { ref: string; name: string | null };

export type SnippetLine = {
  kind: "context" | "added" | "removed";
  oldLine: number | null;
  newLine: number | null;
  text: string;
};

export type PageComment = {
  id: string;
  parentId: string | null;
  author: Identity;
  body: string;
  createdAt: string;
  updatedAt: string | null;
  inline: { path: string; from: number | null; to: number | null; outdated: boolean } | null;
  resolved: boolean;
  snippet: SnippetLine[] | null;
};

export type PullRequestPage = {
  item: QueueItem;
  features: ProviderFeatures;
  detail: {
    description: string;
    participants: {
      user: Identity;
      role: "reviewer" | "participant";
      verdict: "approved" | "changes_requested" | null;
      participatedAt: string | null;
    }[];
    comments: PageComment[];
    tasks: { id: string; body: string; resolved: boolean; author: Identity }[];
    commits: { hash: string; message: string; author: string; date: string }[];
    builds: { name: string; state: "successful" | "failed" | "in_progress" | "stopped"; url: string | null; updatedAt: string | null }[];
    files: {
      path: string;
      oldPath: string | null;
      status: "added" | "removed" | "modified" | "renamed";
      linesAdded: number;
      linesRemoved: number;
    }[];
    unavailable: { section: "comments" | "tasks" | "commits" | "builds" | "files"; scopes: string[] }[];
  };
  events: ActivityEvent[];
};

export type AgentSettings = {
  binary: string;
  model: string;
  effort: string;
  timeoutMinutes: number;
  rehearsal: boolean;
  authorRehearsal: boolean;
  authorTimeoutMinutes: number;
  testTimeoutMinutes: number;
};

export type ModelInfo = {
  value: string;
  resolved: string | null;
  name: string;
  description: string;
  efforts: string[];
};

export type AgentReadiness = "model_unavailable" | "effort_unavailable";

export type AgentView = {
  settings: AgentSettings;
  catalog: { models: ModelInfo[]; checkedAt: string } | null;
  readiness: AgentReadiness[];
  limits: {
    timeoutMinutes: { min: number; max: number };
    authorTimeoutMinutes: { min: number; max: number };
    testTimeoutMinutes: { min: number; max: number };
  };
};

export type AgentProblem = "binary_missing" | "binary_unusable" | "not_logged_in" | "not_subscription" | "login_expiring";

export type AgentCheck = {
  binary: { path: string; source: "setting" | "path" | "vscode" } | null;
  version: string | null;
  auth: {
    loggedIn: boolean;
    method: string | null;
    subscription: boolean;
    organization: string | null;
    plan: string | null;
    expiresAt: string | null;
  } | null;
  problems: AgentProblem[];
  agent: AgentView;
};

export type QueueEntry = { runId: number; repositoryId: number; number: number };

export type AgentQueueSnapshot = { running: QueueEntry | null; queued: QueueEntry[]; paused: QueueEntry[] };

export type AgentRun = {
  id: number;
  mode: "review" | "rereview";
  head: string | null;
  status: "queued" | "running" | "done" | "needs_you" | "skipped" | "stale" | "failed" | "cancelled";
  rehearsal: boolean;
  decision: "request_changes" | "approve" | "needs_you" | null;
  summary: string | null;
  reason: string | null;
  error: string | null;
  failure: { code: string; params: Record<string, string | number> } | null;
  model: string | null;
  costUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  parentRunId: number | null;
  personNote: string | null;
  agentReply: string | null;
  threads: { id: string; status: "fixed" | "author_right" | "still_open"; blocking: boolean; reply: string | null }[];
  appliedAt: string | null;
  publishable: boolean;
};

export type AgentRunEvent = { seq: number; at: string; pass: "prepare" | "review" | "verify" | "decide"; kind: string; detail: string | null };

export type AgentComment = {
  id: number;
  path: string | null;
  line: number | null;
  body: string;
  blocking: boolean;
  doubt: string | null;
  evidence: string;
  status: "kept" | "dropped" | "fixed" | "posted" | "failed";
  note: string | null;
  snippet: SnippetLine[] | null;
  inReplyTo: string | null;
  threadStatus: "fixed" | "author_right" | "still_open" | null;
  choice: "pending" | "approved" | "rejected";
};

export type PullRequestAgent = {
  run: AgentRun | null;
  conversation: { note: string; reply: string | null; at: string }[];
  events: AgentRunEvent[];
  comments: AgentComment[];
  queue: AgentQueueSnapshot;
};

export type EnvironmentInput = {
  compose: string;
  service: string;
  setupCommand: string | null;
  setupTriggers: string[];
  testCommand: string;
  focusedCommand: string | null;
  junitPath: string | null;
  instructions: string | null;
  commitName: string | null;
  commitEmail: string | null;
};

export type AgentEnvironment = EnvironmentInput & { repositoryId: number; updatedAt: string };

export type AuthorStatus = "queued" | "running" | "needs_you" | "done" | "unable" | "stale" | "failed" | "cancelled";

export type SuiteRecord = { code: number; timedOut: boolean; failing: string[] | null; total: number | null; output: string };

export type AuthorRun = {
  id: number;
  repositoryId: number;
  number: number;
  status: AuthorStatus;
  rehearsal: boolean;
  startHead: string | null;
  resultHead: string | null;
  branch: string | null;
  work: { mergedBase: boolean; conflict: boolean; threads: number } | null;
  baseline: SuiteRecord | null;
  final: SuiteRecord | null;
  commits: { sha: string; message: string }[];
  summary: string | null;
  reason: string | null;
  error: string | null;
  failure: { code: string; params: Record<string, string | number> } | null;
  model: string | null;
  costUsd: number | null;
  pausedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  appliedAt: string | null;
};

export type AuthorReply = {
  id: number;
  threadId: string;
  path: string | null;
  line: number | null;
  outcome: "fixed" | "disagree" | "question";
  body: string;
  status: "draft" | "dropped" | "posted" | "failed";
  choice: "pending" | "approved" | "rejected";
  note: string | null;
  externalId: string | null;
};

export type AuthorEvent = { id: number; at: string; pass: string; kind: string; detail: string | null };

export type AuthorView = {
  environment: boolean;
  run: AuthorRun | null;
  position: "running" | "paused" | number | null;
  events: AuthorEvent[];
  replies: AuthorReply[];
};

export type QueueKind = "agent" | "author";

export type NotificationItem = {
  id: number;
  kind: "needs_you" | "queue_done" | "to_review" | "author_needs_you" | "author_unable" | "author_done";
  repositoryId: number | null;
  number: number | null;
  label: string | null;
  detail: Record<string, string | number>;
  createdAt: string;
  readAt: string | null;
};

export type SyncResult = { number: number; ok: boolean; detail: string };

export class PullRequestGone extends Error {
  readonly state: "merged" | "closed" | null;

  constructor(state: "merged" | "closed" | null, message: string) {
    super(message);
    this.state = state;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
  });

  const text = await response.text();
  const body: unknown = text === "" ? {} : JSON.parse(text);

  if (!response.ok) {
    const { error, gone, failure } = body as { error?: string; gone?: "merged" | "closed" | null; failure?: { code: string; params: Record<string, string | number> } };
    const message = (failure === undefined ? null : failureText(failure, storedLocale())) ?? error ?? `Request failed with ${response.status}`;
    if (gone !== undefined) throw new PullRequestGone(gone, message);
    throw new Error(message);
  }

  return body as T;
}

export const api = {
  queue: () => request<{ items: QueueItem[]; status: PollerStatus }>("/queue"),
  pullRequest: (repositoryId: number, number: number) =>
    request<PullRequestPage>(`/pull-requests/${repositoryId}/${number}`),
  pullRequestState: (repositoryId: number, number: number) =>
    request<{ state: "open" | "merged" | "closed" | null }>(`/pull-requests/${repositoryId}/${number}/state`),
  events: (limit: number, offset: number, repositoryId: number | null) =>
    request<{ events: ActivityEvent[]; total: number }>(
      `/events?limit=${limit}&offset=${offset}${repositoryId === null ? "" : `&repositoryId=${repositoryId}`}`,
    ),
  clearEvents: (repositoryId: number | null) =>
    request<{ deleted: number }>(`/events${repositoryId === null ? "" : `?repositoryId=${repositoryId}`}`, { method: "DELETE" }),
  refresh: () => request<{ status: PollerStatus }>("/refresh", { method: "POST" }),
  focus: (repositoryId: number | null) =>
    request<{ status: PollerStatus }>("/focus", { method: "PUT", body: JSON.stringify({ repositoryId }) }),
  act: (repositoryId: number, number: number, action: ActionName) =>
    request<{ ok: true; detail: string }>(`/pull-requests/${repositoryId}/${number}/${action}`, {
      method: "POST",
    }),
  connections: () => request<{ connections: Connection[] }>("/connections"),
  createConnection: (body: Record<string, unknown>) =>
    request<{ id: number; identityDiscovered: boolean }>("/connections", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteConnection: (id: number) => request<unknown>(`/connections/${id}`, { method: "DELETE" }),
  quit: () => request<{ ok: true }>("/quit", { method: "POST" }),
  settings: () => request<AppSettings>("/settings"),
  saveSettings: (body: { pollIntervalSeconds: number }) =>
    request<{ pollIntervalSeconds: number }>("/settings", { method: "PUT", body: JSON.stringify(body) }),
  capabilities: (id: number) => request<Capabilities>(`/connections/${id}/capabilities`),
  remoteRepositories: (id: number) =>
    request<{ repositories: RemoteRepository[] }>(`/connections/${id}/repositories`),
  branches: (id: number, repository: string, q: string) =>
    request<{ branches: string[] }>(
      `/connections/${id}/repositories/${encodeURIComponent(repository)}/branches?q=${encodeURIComponent(q)}`,
    ),
  participants: (id: number) => request<{ participants: Participant[] }>(`/connections/${id}/participants`),
  setIdentity: (id: number, identityRef: string, identityName: string | null) =>
    request<unknown>(`/connections/${id}/identity`, {
      method: "PUT",
      body: JSON.stringify({ identityRef, identityName }),
    }),
  repositories: () => request<{ repositories: Repository[] }>("/repositories"),
  autonomous: () => request<{ on: boolean; repositoryIds: number[] }>("/autonomous"),
  usage: () => request<{ account: AccountUsage | null; windows: UsageWindow[] }>("/usage?fresh=1"),
  setAutonomous: (on: boolean) =>
    request<{ on: boolean; repositoryIds: number[] }>("/autonomous", { method: "PUT", body: JSON.stringify({ on }) }),
  mergeStrategies: (id: number) => request<{ strategies: MergeStrategy[] }>(`/repositories/${id}/merge-strategies`),
  createRepository: (body: Record<string, unknown>) =>
    request<{ id: number }>("/repositories", { method: "POST", body: JSON.stringify(body) }),
  updateRepository: (id: number, body: Record<string, unknown>) =>
    request<unknown>(`/repositories/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteRepository: (id: number, confirm: string) =>
    request<unknown>(`/repositories/${id}`, { method: "DELETE", body: JSON.stringify({ confirm }) }),
  rules: () => request<Rules>("/rules"),
  agent: () => request<AgentView>("/agent"),
  agentStatus: () => request<{ model: string; effort: string; readiness: AgentReadiness[] }>("/agent/status"),
  saveAgent: (changes: Partial<AgentSettings>) =>
    request<AgentView>("/agent", { method: "PUT", body: JSON.stringify(changes) }),
  checkAgent: () => request<AgentCheck>("/agent/check"),
  pullRequestAgent: (repositoryId: number, number: number) =>
    request<PullRequestAgent>(`/pull-requests/${repositoryId}/${number}/agent`),
  agentQueue: () => request<AgentQueueSnapshot>("/agent/queue"),
  notifications: () => request<{ items: NotificationItem[]; unread: number }>("/notifications"),
  notices: () => request<{ notices: Notice[] }>("/notices"),
  markNotices: (keys: string[], sent: boolean) =>
    request<{ notices: Notice[] }>("/notices/sent", { method: "PUT", body: JSON.stringify({ keys, sent }) }),
  readNotification: (id: number) => request<unknown>(`/notifications/${id}/read`, { method: "POST" }),
  readAllNotifications: () => request<unknown>("/notifications/read-all", { method: "POST" }),
  clearNotifications: () => request<unknown>("/notifications", { method: "DELETE" }),
  environment: (repositoryId: number) => request<{ environment: AgentEnvironment | null }>(`/repositories/${repositoryId}/environment`),
  deleteEnvironment: (repositoryId: number) => request<unknown>(`/repositories/${repositoryId}/environment`, { method: "DELETE" }),
  saveEnvironment: async (
    repositoryId: number,
    input: EnvironmentInput,
  ): Promise<{ environment: AgentEnvironment | null; error: string | null; problems: string[] }> => {
    const response = await fetch(`/api/repositories/${repositoryId}/environment`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = (await response.json().catch(() => ({}))) as { environment?: AgentEnvironment; error?: string; problems?: string[] };
    if (response.status === 422) return { environment: null, error: body.error ?? null, problems: body.problems ?? [] };
    if (!response.ok) throw new Error(body.error ?? `Request failed with ${response.status}`);
    return { environment: body.environment ?? null, error: null, problems: [] };
  },
  setUiLocale: (locale: "en" | "pt-BR") => request<unknown>("/ui-locale", { method: "PUT", body: JSON.stringify({ locale }) }),
  review: (repositoryId: number, number: number) =>
    request<QueueEntry>(`/pull-requests/${repositoryId}/${number}/review`, { method: "POST" }),
  setRunSummary: (id: number, summary: string) =>
    request<unknown>(`/agent/runs/${id}`, { method: "PATCH", body: JSON.stringify({ summary }) }),
  chooseComment: (id: number, choice: "pending" | "approved" | "rejected", body: string | null) =>
    request<unknown>(`/agent/comments/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body === null ? { choice } : { choice, body }),
    }),
  publishRun: (runId: number) => request<unknown>(`/agent/runs/${runId}/publish`, { method: "POST" }),
  reviseRun: (runId: number, message: string) =>
    request<unknown>(`/agent/runs/${runId}/revise`, { method: "POST", body: JSON.stringify({ message }) }),
  pauseRun: (runId: number) => request<unknown>(`/agent/runs/${runId}/pause`, { method: "POST" }),
  resumeRun: (runId: number) => request<unknown>(`/agent/runs/${runId}/resume`, { method: "POST" }),
  stopAllAgent: () => request<unknown>("/agent/queue/stop-all", { method: "POST" }),
  reorderQueue: (runIds: number[]) => request<unknown>("/agent/queue/order", { method: "PUT", body: JSON.stringify({ runIds }) }),
  cancelRun: (runId: number) => request<unknown>(`/agent/runs/${runId}/cancel`, { method: "POST" }),
  queueControls: (kind: QueueKind) => ({
    pause: (runId: number) => request<unknown>(`/${kind}/runs/${runId}/pause`, { method: "POST" }),
    resume: (runId: number) => request<unknown>(`/${kind}/runs/${runId}/resume`, { method: "POST" }),
    cancel: (runId: number) => request<unknown>(`/${kind}/runs/${runId}/cancel`, { method: "POST" }),
    stopAll: () => request<unknown>(`/${kind}/queue/stop-all`, { method: "POST" }),
    reorder: (runIds: number[]) => request<unknown>(`/${kind}/queue/order`, { method: "PUT", body: JSON.stringify({ runIds }) }),
  }),
  authorQueue: () => request<AgentQueueSnapshot>("/author/queue"),
  startAuthor: (repositoryId: number, number: number) => request<unknown>(`/pull-requests/${repositoryId}/${number}/author`, { method: "POST" }),
  authorView: (repositoryId: number, number: number) => request<AuthorView>(`/pull-requests/${repositoryId}/${number}/author`),
  chooseAuthorReply: (id: number, choice: AuthorReply["choice"], body: string | null) =>
    request<{ reply: AuthorReply }>(`/author/replies/${id}`, { method: "PATCH", body: JSON.stringify({ choice, body }) }),
  publishAuthor: (runId: number) => request<unknown>(`/author/runs/${runId}/publish`, { method: "POST" }),
  setPolicy: (repositoryId: number, key: PolicyKey, value: PolicyValue) =>
    request<{ policies: PolicySetting[] }>("/rules/policies", {
      method: "PUT",
      body: JSON.stringify({ repositoryId, key, value }),
    }),
  createInstruction: (repositoryId: number, body: string) =>
    request<{ id: number }>("/rules/instructions", { method: "POST", body: JSON.stringify({ repositoryId, body }) }),
  copyInstructions: (from: number, to: number) =>
    request<{ copied: number; skipped: number }>("/rules/instructions/copy", { method: "POST", body: JSON.stringify({ from, to }) }),
  syncAll: (repositoryId: number, scope: "mine" | "others") =>
    request<{ results: SyncResult[] }>(`/repositories/${repositoryId}/sync-all?scope=${scope}`, { method: "POST" }),
  updateInstruction: (id: number, changes: { body?: string; enabled?: boolean }) =>
    request<unknown>(`/rules/instructions/${id}`, { method: "PATCH", body: JSON.stringify(changes) }),
  deleteInstruction: (id: number) => request<unknown>(`/rules/instructions/${id}`, { method: "DELETE" }),
};
