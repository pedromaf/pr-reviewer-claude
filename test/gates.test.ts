import { describe, expect, it } from "vitest";

import { countApprovals, explain, gateFor, gatesFor, type GateInput } from "../src/queue/gates.ts";

const POLICIES: GateInput["policies"] = { targetBranch: "main", minApprovals: 1, baseSync: "batch" };

function input(overrides: Partial<GateInput> = {}): GateInput {
  return {
    state: "awaiting_review",
    draft: false,
    fork: false,
    conflict: "clean",
    commitsBehind: 3,
    myVerdict: null,
    targetBranch: "main",
    approvals: 1,
    policies: POLICIES,
    ...overrides,
  };
}

describe("merge", () => {
  it("is refused on a conflict", () => {
    expect(gateFor("merge", input({ conflict: "conflict", myVerdict: "approved" }))).toMatchObject({
      allowed: false,
    });
  });

  it("is refused while the merge check has no answer", () => {
    for (const conflict of ["unknown", null] as const) {
      expect(gateFor("merge", input({ conflict, myVerdict: "approved" })).allowed).toBe(false);
    }
  });

  it("is refused on a draft", () => {
    expect(gateFor("merge", input({ draft: true, myVerdict: "approved" })).allowed).toBe(false);
  });

  it("is refused before an approval", () => {
    expect(gateFor("merge", input()).allowed).toBe(false);
  });

  it("is allowed once approved and clean", () => {
    expect(gateFor("merge", input({ myVerdict: "approved" })).allowed).toBe(true);
  });

  it("is allowed on my own pull request without my approval, which I cannot give", () => {
    expect(gateFor("merge", input({ state: "mine" })).allowed).toBe(true);
  });

  it("waits for as many approvals as the team asks, even when mine is in", () => {
    const gate = gateFor("merge", input({ myVerdict: "approved", approvals: 1, policies: { ...POLICIES, minApprovals: 2 } }));

    expect(gate).toEqual({ allowed: false, reason: "needs_approvals", values: { min: 2, n: 1 } });
    expect(explain(gate)).toBe("it needs 2 approvals and has 1");
    expect(gateFor("merge", input({ myVerdict: "approved", approvals: 2, policies: { ...POLICIES, minApprovals: 2 } })).allowed).toBe(true);
  });

  it("does not merge my own pull request that nobody approved", () => {
    expect(gateFor("merge", input({ state: "mine", approvals: 0 })).allowed).toBe(false);
  });
});

describe("countApprovals", () => {
  it("counts distinct approvers, mine included, and never the author", () => {
    const reviewers = [
      { userRef: "me", verdict: "approved" as const },
      { userRef: "r1", verdict: "approved" as const },
      { userRef: "r2", verdict: "changes_requested" as const },
      { userRef: "author", verdict: "approved" as const },
    ];

    expect(countApprovals(reviewers, "author", "me", "approved")).toBe(2);
  });

  it("counts my approval before the provider lists it", () => {
    expect(countApprovals([], "author", "me", "approved")).toBe(1);
  });

  it("does not count me on my own pull request", () => {
    expect(countApprovals([{ userRef: "r1", verdict: "approved" }], "me", "me", "approved")).toBe(1);
  });
});

describe("verdicts", () => {
  it("are refused on my own pull request", () => {
    for (const action of ["approve", "request_changes", "clear_verdict"] as const) {
      expect(gateFor(action, input({ state: "mine" })).allowed).toBe(false);
    }
  });

  it("are refused on a draft", () => {
    expect(gateFor("approve", input({ draft: true })).allowed).toBe(false);
  });
});

describe("sync with base", () => {
  it("is allowed on my own pull request when it merges cleanly", () => {
    expect(gateFor("sync_with_base", input({ state: "mine" })).allowed).toBe(true);
    expect(gateFor("sync_with_base", input({ state: "mine", conflict: "conflict" })).allowed).toBe(false);
  });

  it("is refused on a conflict, because resolving one belongs to the author", () => {
    expect(gateFor("sync_with_base", input({ conflict: "conflict" })).allowed).toBe(false);
  });

  it("is refused on a fork, whose branch lives in another repository", () => {
    expect(gateFor("sync_with_base", input({ fork: true }))).toMatchObject({ allowed: false, reason: "fork_not_synced" });
    expect(gateFor("sync_with_base", input({ state: "mine", fork: true })).allowed).toBe(false);
  });

  it("is refused on a draft", () => {
    expect(gateFor("sync_with_base", input({ draft: true })).allowed).toBe(false);
  });

  it("is refused when the branch does not target the base", () => {
    expect(gateFor("sync_with_base", input({ targetBranch: "qa" })).allowed).toBe(false);
  });

  it("is refused when there is nothing to bring in", () => {
    expect(gateFor("sync_with_base", input({ commitsBehind: 0 })).allowed).toBe(false);
  });

  it("is allowed when it is behind, clean and not mine", () => {
    expect(gateFor("sync_with_base", input()).allowed).toBe(true);
  });
});

describe("gatesFor", () => {
  it("gives a verdict on every action, each refusal carrying a reason", () => {
    const gates = gatesFor(input({ draft: true }));

    expect(Object.keys(gates)).toHaveLength(5);
    for (const gate of Object.values(gates)) {
      if (!gate.allowed) expect(gate.reason).toBeTruthy();
    }
  });
});

describe("sync with base, as the repository allows", () => {
  it("is refused when the repository switched it off", () => {
    expect(gateFor("sync_with_base", input({ policies: { ...POLICIES, baseSync: "off" } }))).toEqual({
      allowed: false,
      reason: "sync_off",
      values: null,
    });
  });

  it("is allowed one pull request at a time too", () => {
    expect(gateFor("sync_with_base", input({ policies: { ...POLICIES, baseSync: "single" } })).allowed).toBe(true);
  });

  it("follows any target when the repository accepts every branch", () => {
    const anyTarget = { ...POLICIES, targetBranch: null };

    expect(gateFor("sync_with_base", input({ targetBranch: "qa", policies: anyTarget })).allowed).toBe(true);
    expect(gateFor("sync_with_base", input({ targetBranch: "qa" }))).toMatchObject({
      reason: "other_target",
      values: { branch: "main" },
    });
  });
});
