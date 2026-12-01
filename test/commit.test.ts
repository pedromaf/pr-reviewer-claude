import { describe, expect, it } from "vitest";

import { sameCommit } from "../src/git/commit.ts";

const FULL = "3f9c2a7b1d4e5f60718293a4b5c6d7e8f9012345";

describe("sameCommit", () => {
  it("matches the short hash a provider reports against the full one git gives", () => {
    expect(sameCommit(FULL, FULL.slice(0, 12))).toBe(true);
    expect(sameCommit(FULL.slice(0, 12), FULL)).toBe(true);
  });

  it("ignores case", () => {
    expect(sameCommit(FULL.toUpperCase(), FULL.slice(0, 12))).toBe(true);
  });

  it("does not trust a prefix too short to identify a commit", () => {
    expect(sameCommit(FULL, FULL.slice(0, 4))).toBe(false);
  });

  it("tells different commits apart", () => {
    expect(sameCommit(FULL, "aaaabbbbcccc")).toBe(false);
  });

  it("treats two missing values as equal, and one missing as different", () => {
    expect(sameCommit(null, null)).toBe(true);
    expect(sameCommit(null, FULL)).toBe(false);
  });
});
