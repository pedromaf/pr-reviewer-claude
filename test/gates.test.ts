import { describe, expect, it } from "vitest";

import { gateFor, gatesFor, type GateInput } from "../src/queue/gates.ts";

function input(overrides: Partial<GateInput> = {}): GateInput {
  return {
    state: "awaiting_review",
    draft: false,
    conflict: "clean",
    commitsBehind: 3,
    myVerdict: null,
    targetBranch: "main",
    baseBranch: "main",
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
  it("is refused on my own branch, which may hold work that was never pushed", () => {
    expect(gateFor("sync_with_base", input({ state: "mine" })).allowed).toBe(false);
  });

  it("is refused on a conflict, because resolving one belongs to the author", () => {
    expect(gateFor("sync_with_base", input({ conflict: "conflict" })).allowed).toBe(false);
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
