import type { Instruction, PolicyKey, PolicyOverride, PolicySpec, PolicyValue, Repository, RuleScope } from "./api.ts";

export type Scope = { scope: RuleScope; scopeId: number | null };

export const GLOBAL: Scope = { scope: "global", scopeId: null };

export function scopeKey(scope: Scope): string {
  return scope.scope === "global" ? "global" : `${scope.scope}:${scope.scopeId}`;
}

export function parseScope(key: string): Scope {
  const [scope, id] = key.split(":");
  if (scope === "connection" || scope === "repository") return { scope, scopeId: Number(id) };
  return GLOBAL;
}

export function sameScope(a: Scope, b: Scope): boolean {
  return a.scope === b.scope && a.scopeId === b.scopeId;
}

export function broaderScopes(scope: Scope, repositories: readonly Repository[]): Scope[] {
  if (scope.scope === "global") return [];
  if (scope.scope === "connection") return [GLOBAL];

  const repository = repositories.find((item) => item.id === scope.scopeId);
  return repository === undefined
    ? [GLOBAL]
    : [{ scope: "connection", scopeId: repository.connectionId }, GLOBAL];
}

export function overrideAt(policies: readonly PolicyOverride[], key: PolicyKey, scope: Scope): PolicyOverride | undefined {
  return policies.find((item) => item.key === key && sameScope(item, scope));
}

export type Inherited = { value: PolicyValue; from: Scope | null };

export function inheritedValue(
  policies: readonly PolicyOverride[],
  spec: PolicySpec,
  scope: Scope,
  repositories: readonly Repository[],
): Inherited {
  for (const broader of broaderScopes(scope, repositories)) {
    const found = overrideAt(policies, spec.key, broader);
    if (found !== undefined) return { value: found.value, from: broader };
  }
  return { value: spec.default, from: null };
}

export function instructionsAt(instructions: readonly Instruction[], scope: Scope): Instruction[] {
  return instructions.filter((item) => sameScope(item, scope));
}

export function inheritedInstructions(
  instructions: readonly Instruction[],
  scope: Scope,
  repositories: readonly Repository[],
): Instruction[] {
  const broader = broaderScopes(scope, repositories);
  return instructions.filter((item) => item.enabled && broader.some((candidate) => sameScope(item, candidate)));
}
