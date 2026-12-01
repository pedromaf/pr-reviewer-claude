import { describe, expect, it } from "vitest";

import type { Instruction, PolicyOverride, PolicySpec, Repository } from "./api.ts";
import { GLOBAL, inheritedInstructions, inheritedValue, parseScope, scopeKey } from "./rules.ts";

const REPOSITORIES: Repository[] = [
  { id: 10, connectionId: 1, name: "app", baseBranch: "main", active: true },
  { id: 20, connectionId: 2, name: "api", baseBranch: "main", active: true },
];

const MIN_APPROVALS: PolicySpec = { key: "min_approvals", type: "gate", kind: "integer", min: 1, max: 10, default: 1 };

function policy(partial: Omit<PolicyOverride, "id" | "key">): PolicyOverride {
  return { id: 0, key: "min_approvals", ...partial };
}

function instruction(partial: Partial<Instruction>): Instruction {
  return {
    id: 0,
    scope: "global",
    scopeId: null,
    body: "text",
    enabled: true,
    createdAt: "now",
    updatedAt: "now",
    ...partial,
  };
}

describe("scope keys", () => {
  it("round-trips every scope", () => {
    for (const scope of [GLOBAL, { scope: "connection", scopeId: 1 }, { scope: "repository", scopeId: 10 }] as const) {
      expect(parseScope(scopeKey(scope))).toEqual(scope);
    }
  });
});

describe("inheritedValue", () => {
  it("says the app default applies when nothing broader was set", () => {
    expect(inheritedValue([], MIN_APPROVALS, { scope: "repository", scopeId: 10 }, REPOSITORIES)).toEqual({
      value: 1,
      from: null,
    });
  });

  it("finds the repository's own connection before global, and ignores its own scope", () => {
    const policies = [
      policy({ scope: "global", scopeId: null, value: 3 }),
      policy({ scope: "connection", scopeId: 1, value: 2 }),
      policy({ scope: "repository", scopeId: 10, value: 5 }),
    ];

    expect(inheritedValue(policies, MIN_APPROVALS, { scope: "repository", scopeId: 10 }, REPOSITORIES)).toEqual({
      value: 2,
      from: { scope: "connection", scopeId: 1 },
    });
    expect(inheritedValue(policies, MIN_APPROVALS, { scope: "repository", scopeId: 20 }, REPOSITORIES).value).toBe(3);
  });
});

describe("inheritedInstructions", () => {
  it("shows what broader scopes add to a repository, switched-off ones left out", () => {
    const instructions = [
      instruction({ id: 1, body: "global" }),
      instruction({ id: 2, scope: "connection", scopeId: 1, body: "own connection" }),
      instruction({ id: 3, scope: "connection", scopeId: 2, body: "other connection" }),
      instruction({ id: 4, scope: "repository", scopeId: 10, body: "itself" }),
      instruction({ id: 5, body: "off", enabled: false }),
    ];

    expect(
      inheritedInstructions(instructions, { scope: "repository", scopeId: 10 }, REPOSITORIES).map((item) => item.body),
    ).toEqual(["global", "own connection"]);
  });
});
