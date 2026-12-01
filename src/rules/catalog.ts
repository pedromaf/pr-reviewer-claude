export type RuleScope = "global" | "connection" | "repository";

export const RULE_SCOPES: readonly RuleScope[] = ["global", "connection", "repository"];

export type MergeStrategy = "merge_commit" | "squash" | "fast_forward";

export const MERGE_STRATEGIES: readonly MergeStrategy[] = ["merge_commit", "squash", "fast_forward"];

export type Policies = {
  targetIsBase: boolean;
  oneReviewer: boolean;
  minApprovals: number;
  mergeStrategy: MergeStrategy;
};

export type PolicyKey = "target_is_base" | "one_reviewer" | "min_approvals" | "merge_strategy";

export type PolicyValue = boolean | number | string;

export type PolicySpec =
  | { key: PolicyKey; type: "filter" | "gate"; kind: "boolean"; default: boolean }
  | { key: PolicyKey; type: "filter" | "gate"; kind: "integer"; min: number; max: number; default: number }
  | { key: PolicyKey; type: "filter" | "gate"; kind: "choice"; choices: readonly string[]; default: string };

export const POLICY_CATALOG: readonly PolicySpec[] = [
  { key: "target_is_base", type: "filter", kind: "boolean", default: true },
  { key: "one_reviewer", type: "filter", kind: "boolean", default: true },
  { key: "min_approvals", type: "gate", kind: "integer", min: 1, max: 10, default: 1 },
  { key: "merge_strategy", type: "gate", kind: "choice", choices: MERGE_STRATEGIES, default: "merge_commit" },
];

export type PolicyOverride = {
  id: number;
  key: PolicyKey;
  scope: RuleScope;
  scopeId: number | null;
  value: PolicyValue;
};

export type ScopeTarget = {
  connectionId: number;
  repositoryId: number;
};

export function policySpec(key: unknown): PolicySpec | null {
  return POLICY_CATALOG.find((spec) => spec.key === key) ?? null;
}

export function isRuleScope(value: unknown): value is RuleScope {
  return RULE_SCOPES.includes(value as RuleScope);
}

export function acceptsValue(spec: PolicySpec, value: unknown): value is PolicyValue {
  switch (spec.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value) && (value as number) >= spec.min && (value as number) <= spec.max;
    case "choice":
      return typeof value === "string" && spec.choices.includes(value);
  }
}

export function resolvePolicies(overrides: readonly PolicyOverride[], target: ScopeTarget): Policies {
  return {
    targetIsBase: resolve(overrides, target, "target_is_base") as boolean,
    oneReviewer: resolve(overrides, target, "one_reviewer") as boolean,
    minApprovals: resolve(overrides, target, "min_approvals") as number,
    mergeStrategy: resolve(overrides, target, "merge_strategy") as MergeStrategy,
  };
}

export function resolve(
  overrides: readonly PolicyOverride[],
  target: ScopeTarget,
  key: PolicyKey,
): PolicyValue {
  const spec = policySpec(key);
  if (spec === null) throw new Error(`Unknown policy ${key}`);

  for (const [scope, id] of scopesFromNarrowest(target)) {
    const found = overrides.find(
      (override) => override.key === key && override.scope === scope && override.scopeId === id,
    );
    if (found !== undefined && acceptsValue(spec, found.value)) return found.value;
  }

  return spec.default;
}

export function scopesFromNarrowest(target: ScopeTarget): [RuleScope, number | null][] {
  return [
    ["repository", target.repositoryId],
    ["connection", target.connectionId],
    ["global", null],
  ];
}

export function appliesTo(scope: RuleScope, scopeId: number | null, target: ScopeTarget): boolean {
  if (scope === "global") return true;
  if (scope === "connection") return scopeId === target.connectionId;
  return scopeId === target.repositoryId;
}
