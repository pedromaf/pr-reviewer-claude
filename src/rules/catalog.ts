export type MergeStrategy = "merge_commit" | "squash" | "fast_forward" | "rebase";

export const MERGE_STRATEGIES: readonly MergeStrategy[] = ["merge_commit", "squash", "fast_forward", "rebase"];

export type ReviewCounts = "verdict" | "verdict_or_comment";

export const REVIEW_COUNTS: readonly ReviewCounts[] = ["verdict", "verdict_or_comment"];

export type BaseSync = "off" | "single" | "batch";

export const BASE_SYNC: readonly BaseSync[] = ["off", "single", "batch"];

export type Policies = {
  targetBranch: string | null;
  onlyWhenRequested: boolean;
  maxReviewers: number;
  reviewCounts: ReviewCounts;
  minApprovals: number;
  mergeStrategy: MergeStrategy;
  mergeAfterApproval: boolean;
  baseSync: BaseSync;
  authorQuietMinutes: number;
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

type SpecBase = { key: PolicyKey; type: "filter" | "gate" };

export type PolicySpec =
  | (SpecBase & { kind: "boolean"; initial: boolean })
  | (SpecBase & { kind: "integer"; min: number; max: number; initial: number })
  | (SpecBase & { kind: "choice"; choices: readonly string[]; initial: string })
  | (SpecBase & { kind: "branch"; initial: string });

export const ANY_BRANCH = "";

export const NO_REVIEWER_LIMIT = 0;

export const POLICY_CATALOG: readonly PolicySpec[] = [
  { key: "target_branch", type: "filter", kind: "branch", initial: ANY_BRANCH },
  { key: "only_when_requested", type: "filter", kind: "boolean", initial: true },
  { key: "max_reviewers", type: "filter", kind: "integer", min: NO_REVIEWER_LIMIT, max: 10, initial: 1 },
  { key: "author_quiet_minutes", type: "filter", kind: "integer", min: 0, max: 240, initial: 0 },
  { key: "review_counts", type: "filter", kind: "choice", choices: REVIEW_COUNTS, initial: "verdict_or_comment" },
  { key: "min_approvals", type: "gate", kind: "integer", min: 1, max: 10, initial: 1 },
  { key: "merge_strategy", type: "gate", kind: "choice", choices: MERGE_STRATEGIES, initial: "merge_commit" },
  { key: "merge_after_approval", type: "gate", kind: "boolean", initial: true },
  { key: "base_sync", type: "gate", kind: "choice", choices: BASE_SYNC, initial: "batch" },
];

export type PolicySetting = {
  id: number;
  key: PolicyKey;
  repositoryId: number;
  value: PolicyValue;
};

export function policySpec(key: unknown): PolicySpec | null {
  return POLICY_CATALOG.find((spec) => spec.key === key) ?? null;
}

export function acceptsValue(spec: PolicySpec, value: unknown): value is PolicyValue {
  switch (spec.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value) && (value as number) >= spec.min && (value as number) <= spec.max;
    case "choice":
      return typeof value === "string" && spec.choices.includes(value);
    case "branch":
      return typeof value === "string" && value === value.trim() && value.length <= 255;
  }
}

export function policiesFor(settings: readonly PolicySetting[], repositoryId: number): Policies {
  const value = (key: PolicyKey): PolicyValue => valueOf(settings, repositoryId, key);
  const target = value("target_branch") as string;

  return {
    targetBranch: target === ANY_BRANCH ? null : target,
    onlyWhenRequested: value("only_when_requested") as boolean,
    maxReviewers: value("max_reviewers") as number,
    reviewCounts: value("review_counts") as ReviewCounts,
    minApprovals: value("min_approvals") as number,
    mergeStrategy: value("merge_strategy") as MergeStrategy,
    mergeAfterApproval: value("merge_after_approval") as boolean,
    baseSync: value("base_sync") as BaseSync,
    authorQuietMinutes: value("author_quiet_minutes") as number,
  };
}

function valueOf(settings: readonly PolicySetting[], repositoryId: number, key: PolicyKey): PolicyValue {
  const spec = policySpec(key);
  if (spec === null) throw new Error(`Unknown policy ${key}`);

  const found = settings.find((setting) => setting.key === key && setting.repositoryId === repositoryId);
  return found !== undefined && acceptsValue(spec, found.value) ? found.value : spec.initial;
}
