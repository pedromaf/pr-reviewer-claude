export type QueueState =
  | "mine"
  | "stacked"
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

export type Gate = { allowed: boolean; reason: string | null };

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
  sourceBranch: string;
  targetBranch: string;
  baseBranch: string;
  createdAt: string;
  reviewers: Reviewer[];
  conflict: "clean" | "conflict" | "unknown" | null;
  commitsBehind: number | null;
  checkedAt: string | null;
  openComments: number;
  classification: Classification;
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

export type Repository = {
  id: number;
  connectionId: number;
  name: string;
  baseBranch: string;
  active: boolean;
};

export type ActivityEvent = {
  id: number;
  repository: string;
  number: number | null;
  type: string;
  at: string;
  detail: string | null;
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

export type RuleScope = "global" | "connection" | "repository";

export type PolicyKey = "target_is_base" | "one_reviewer" | "min_approvals" | "merge_strategy";

export type PolicyValue = boolean | number | string;

export type PolicySpec = {
  key: PolicyKey;
  type: "filter" | "gate";
  kind: "boolean" | "integer" | "choice";
  default: PolicyValue;
  min?: number;
  max?: number;
  choices?: string[];
};

export type PolicyOverride = {
  id: number;
  key: PolicyKey;
  scope: RuleScope;
  scopeId: number | null;
  value: PolicyValue;
};

export type Instruction = {
  id: number;
  scope: RuleScope;
  scopeId: number | null;
  body: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Rules = {
  catalog: PolicySpec[];
  policies: PolicyOverride[];
  instructions: Instruction[];
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
  });

  const text = await response.text();
  const body: unknown = text === "" ? {} : JSON.parse(text);

  if (!response.ok) {
    const error = (body as { error?: string }).error;
    throw new Error(error ?? `Request failed with ${response.status}`);
  }

  return body as T;
}

export const api = {
  queue: () => request<{ items: QueueItem[]; status: PollerStatus }>("/queue"),
  events: () => request<{ events: ActivityEvent[] }>("/events"),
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
  createRepository: (body: Record<string, unknown>) =>
    request<{ id: number }>("/repositories", { method: "POST", body: JSON.stringify(body) }),
  updateRepository: (id: number, body: Record<string, unknown>) =>
    request<unknown>(`/repositories/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteRepository: (id: number, confirm: string) =>
    request<unknown>(`/repositories/${id}`, { method: "DELETE", body: JSON.stringify({ confirm }) }),
  rules: () => request<Rules>("/rules"),
  setPolicy: (body: { key: PolicyKey; scope: RuleScope; scopeId: number | null; value: PolicyValue | null }) =>
    request<{ policies: PolicyOverride[] }>("/rules/policies", { method: "PUT", body: JSON.stringify(body) }),
  createInstruction: (scope: RuleScope, scopeId: number | null, body: string) =>
    request<{ id: number }>("/rules/instructions", {
      method: "POST",
      body: JSON.stringify({ scope, scopeId, body }),
    }),
  updateInstruction: (id: number, changes: { body?: string; enabled?: boolean }) =>
    request<unknown>(`/rules/instructions/${id}`, { method: "PATCH", body: JSON.stringify(changes) }),
  deleteInstruction: (id: number) => request<unknown>(`/rules/instructions/${id}`, { method: "DELETE" }),
};
